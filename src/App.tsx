import { Settings2, Store } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { AppSettings, usePreferences } from './AppSettings';
import { demoDataset, selectDimension } from './demo';
import { loadDatasets, saveDataset } from './datasetStorage';
import { allFilters, canonicalChannel, datasetOptions, metricVersion, dimensionKeys, isDate, makeContext, metricKeys, queryMetrics, sceneKeys, timeSlots, type Context, type Dataset, type Dimension, type Filters, type Metric, type Period, type Scene, type TimeSlot } from './orders';
import { emptyStoreDataset, profileRules, type AnalysisStores, type SemanticWorkspace } from './semantics';
import { bindDataset, getAnalysisStores, getWorkspace } from './semanticsApi';
import { useAnalysis } from './useAnalysis';
import { piStatus, type PiStatus, type UpdatePi } from './piApi';
import { isThinkingLevel, supportsThinkingLevel, type ThinkingLevel } from './modelOptions';
import { boardLibraryKey, boardOwner, defaultBoard, linkBoardDataset, readBoardLibrary, storeBoards, type BoardLibrary, type SavedBoard } from './boardLibrary';
import { planPeriod, type DashboardPlan } from './dashboardPlan';
import { GlobalAssistant } from './GlobalAssistant';
import type { HelpTarget } from './assistantProtocol';
import type { SemanticSelection } from './SemanticsWorkspace';
import type { SemanticStore } from './semantics';

const ImportOrders = lazy(() => import('./ImportOrders'));
const Analysis = lazy(() => import('./Analysis'));
const Dashboard = lazy(() => import('./Dashboard'));
const StoreEditor = lazy(() => import('./SemanticsWorkspace').then(({ StoreEditor }) => ({ default: StoreEditor })));
const selectableScenes = sceneKeys;
const modelPreference = 'shop-advisor.selected-model';
const emptyBindings: Record<string, string> = {};
const thinkingPreference = 'shop-advisor.thinking-levels';
type View = 'dashboard' | 'analysis';
type Location = { view: View; scene: Scene; store: string; dataset: string; board: string; period: Period; filters: Filters; metric: Metric; dimension?: Dimension };
type ImportTarget = { boardId?: string; store: SemanticStore };

function readLocation(): Location {
  const params = new URLSearchParams(window.location.search);
  const start = params.get('from') ?? '';
  const end = params.get('to') ?? '';
  return {
    view: params.get('view') === 'analysis' ? 'analysis' : 'dashboard',
    scene: selectableScenes.find((key) => key === params.get('scene')) ?? 'orders',
    store: params.get('store') ?? '',
    dataset: params.get('dataset') ?? '',
    board: params.get('board') || defaultBoard,
    period: isDate(start) && isDate(end) && start <= end ? { start, end } : params.get('days') === '14' ? 14 : 7,
    filters: { channel: params.get('channel') ?? '', timeSlot: Object.keys(timeSlots).find((slot) => slot === params.get('time')) as TimeSlot | undefined ?? '' },
    metric: metricKeys.find((key) => key === params.get('metric')) ?? 'revenue',
    dimension: dimensionKeys.find((key) => key === params.get('dimension')),
  };
}

function hrefFor(location: Location) {
  const params = new URLSearchParams();
  if (location.view === 'analysis') params.set('view', 'analysis');
  if (location.scene !== 'orders') params.set('scene', location.scene);
  if (location.store) params.set('store', location.store);
  if (location.dataset) params.set('dataset', location.dataset);
  if (location.board !== defaultBoard) params.set('board', location.board);
  if (location.period === 14) params.set('days', '14');
  if (typeof location.period !== 'number') { params.set('from', location.period.start); params.set('to', location.period.end); }
  if (location.filters.channel) params.set('channel', location.filters.channel);
  if (location.filters.timeSlot) params.set('time', location.filters.timeSlot);
  if (location.metric !== 'revenue') params.set('metric', location.metric);
  if (location.dimension) params.set('dimension', location.dimension);
  return `${window.location.pathname}${params.size ? `?${params}` : ''}`;
}

function sortImports(items: Dataset[]) {
  return items.sort((a, b) => (b.source.kind === 'import' ? b.source.importedAt : '').localeCompare(a.source.kind === 'import' ? a.source.importedAt : ''));
}

function boardLocation(board: string, plan?: DashboardPlan): Partial<Location> {
  return { board, dataset: '', period: plan ? planPeriod(plan, 7) : 7,
    filters: { channel: plan?.channel ?? '', timeSlot: plan?.timeSlot ?? '' }, dimension: undefined };
}

function readThinkingLevels(): Record<string, ThinkingLevel> {
  try {
    const entries = Object.entries(JSON.parse(sessionStorage.getItem(thinkingPreference) ?? '{}'));
    return Object.fromEntries(entries.filter((entry): entry is [string, ThinkingLevel] => isThinkingLevel(entry[1])));
  } catch { return {}; }
}

export function App() {
  const [semantics, setSemantics] = useState<SemanticWorkspace>();
  const [semanticsRevision, setSemanticsRevision] = useState(0);
  const [storeDirectory, setStoreDirectory] = useState<AnalysisStores>();
  const [storeLoadError, setStoreLoadError] = useState(false);
  const [location, setLocation] = useState(readLocation);
  const [imports, setImports] = useState<Dataset[]>([]);
  const [library, setLibrary] = useState<BoardLibrary>({ boards: [] });
  const [loading, setLoading] = useState(true);
  const [storageError, setStorageError] = useState(false);
  const [importing, setImporting] = useState<ImportTarget>();
  const [creatingStore, setCreatingStore] = useState(false);
  const importTrigger = useRef<HTMLElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [semanticSelection, setSemanticSelection] = useState<SemanticSelection>();
  const [maintenanceStore, setMaintenanceStore] = useState<SemanticStore>();
  const [assistantReturn, setAssistantReturn] = useState<View>();
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [dashboardHelp, setDashboardHelp] = useState<{ target: 'import' | 'period' | 'filters' | 'boards'; id: string }>();
  const [pi, setPi] = useState<PiStatus>({ models: [], skills: [] });
  const [modelId, setModelId] = useState<string | null>(() => {
    try { return localStorage.getItem(modelPreference); } catch { return null; }
  });
  const [thinkingLevels, setThinkingLevels] = useState(readThinkingLevels);
  const settingsTrigger = useRef<HTMLElement | null>(null);
  const focusNextHeading = useRef(false);
  const headingRef = useCallback((heading: HTMLHeadingElement | null) => {
    if (!heading || !focusNextHeading.current) return;
    focusNextHeading.current = false;
    heading.focus({ preventScroll: true });
  }, []);
  const settings = usePreferences();
  const { view, scene, metric } = location;
  const demo = demoDataset(scene);
  const bindings = storeDirectory?.bindings ?? emptyBindings;
  const stores = storeDirectory?.stores ?? [];
  const legacyBoard = library.boards.find(({ id }) => id === location.board);
  const legacyPreset = library.presetDatasetId && bindings[library.presetDatasetId];
  const legacyOwner = legacyBoard ? boardOwner(legacyBoard, bindings, demo.store.id) : bindings[location.dataset] || legacyPreset;
  const selectedStore = stores.find(({ id }) => id === (location.store || legacyOwner || demo.store.id));
  const storeId = selectedStore?.id;
  const scopedLibrary = storeId ? storeBoards(library, storeId, bindings, demo.store.id) : { boards: [], presetDatasetId: undefined };
  const activeBoard = scopedLibrary.boards.find(({ id }) => id === location.board);
  const activeBoardId = activeBoard?.id ?? defaultBoard;
  const storeImports = storeId ? imports.filter(({ id }) => bindings[id] === storeId) : [];
  const presetDatasetId = location.dataset && storeId && bindings[location.dataset] === storeId
    ? location.dataset : scopedLibrary.presetDatasetId;
  const scopedLocation = (location.board === defaultBoard || Boolean(activeBoard))
    && (!location.dataset || Boolean(storeId && bindings[location.dataset] === storeId));
  const requestedDatasetId = activeBoard ? activeBoard.datasetId : presetDatasetId;
  const imported = storeImports.find((item) => item.id === requestedDatasetId);
  const missingDataset = Boolean(requestedDatasetId && !imported);
  const emptyDataset = useMemo(() => selectedStore && emptyStoreDataset(selectedStore), [selectedStore]);
  const dataset = imported ?? (storeId === demo.store.id && !missingDataset ? demo : emptyDataset ?? demo);
  const workspace = storeId && semantics?.store?.id === storeId ? semantics : undefined;
  const period = scopedLocation && (typeof location.period === 'number' || (location.period.start >= dataset.range.start && location.period.end <= dataset.range.end)) ? location.period : 7;
  const rulesFor = useCallback((range: Period) => profileRules(workspace?.entries ?? [], makeContext(dataset, range, metric).current), [workspace, dataset, metric]);
  const rules = useMemo(() => rulesFor(period), [rulesFor, period]);
  const base = useMemo(() => ({ ...makeContext(dataset, period, metric), rules }), [dataset, period, metric, rules]);
  const options = useMemo(() => datasetOptions(dataset, base), [dataset, base]);
  const filters = useMemo<Filters>(() => scopedLocation ? ({
    ...location.filters, timeSlot: options.slots.includes(location.filters.timeSlot as TimeSlot) ? location.filters.timeSlot : '', channel: canonicalChannel(location.filters.channel, rules) ?? '',
  }) : allFilters, [scopedLocation, rules, location.filters, options.slots]);
  const context = useMemo(() => ({ ...base, storeId: storeId ?? base.storeId, storeName: selectedStore?.name ?? base.storeName,
    analysisStoreId: storeId, filters, metricVersion }), [base, filters, selectedStore, storeId]);
  const summary = useMemo(() => queryMetrics(dataset, context), [dataset, context]);
  const suggested = selectDimension({ ...context, metric: 'revenue' }, summary);
  const defaultDimension = options.dimensions.includes(suggested) ? suggested : options.dimensions[0];
  const dimension = scopedLocation && location.dimension && options.dimensions.includes(location.dimension) ? location.dimension : defaultDimension;
  const model = modelId === null ? pi.models[0] ?? null : pi.models.find((item) => item.id === modelId) ?? null;
  const quickLevel = model ? thinkingLevels[model.id] : undefined;
  const thinkingLevel = quickLevel && model && supportsThinkingLevel(model, quickLevel) ? quickLevel : undefined;
  const flow = useAnalysis(dataset, context, storeImports, model, thinkingLevel, workspace?.entries, bindings);

  useEffect(() => {
    if (!selectedStore) return;
    let valid = true;
    void getWorkspace(selectedStore.scope, undefined, selectedStore.id).then((workspace) => {
      if (valid) setSemantics(workspace);
    }).catch(() => {});
    return () => { valid = false; };
  }, [selectedStore, semanticsRevision]);

  const refreshSemantics = useCallback(() => setSemanticsRevision((value) => value + 1), []);

  useEffect(() => {
    let valid = true;
    void getAnalysisStores().then((directory) => {
      if (valid) { setStoreDirectory(directory); setStoreLoadError(false); }
    }).catch(() => { if (valid) { setStoreDirectory(undefined); setStoreLoadError(true); } });
    return () => { valid = false; };
  }, [semanticsRevision]);

  useEffect(() => { void piStatus().then(setPi).catch(() => {}); }, []);

  const updatePi: UpdatePi = async (action, body) => {
    const status = await piStatus(action, body);
    setPi(status);
    return status;
  };

  function selectModel(id: string) {
    setModelId(id);
    try { localStorage.setItem(modelPreference, id); } catch { /* Selection is still available in this tab. */ }
  }

  function selectThinkingLevel(level?: ThinkingLevel) {
    if (!model) return;
    const next = { ...thinkingLevels };
    if (level !== undefined) next[model.id] = level;
    else delete next[model.id];
    setThinkingLevels(next);
    try { sessionStorage.setItem(thinkingPreference, JSON.stringify(next)); } catch { /* Keep the choice while this page is open. */ }
  }

  useEffect(() => {
    let mounted = true;
    loadDatasets().catch(() => {
      if (mounted) setStorageError(true);
      return [];
    }).then((saved) => {
      if (!mounted) return;
      const sorted = sortImports(saved);
      setImports(sorted);
      try {
        const current = readLocation();
        const { legacyActive, ...savedLibrary } = readBoardLibrary(localStorage, sorted, current.store ? '' : current.dataset, demoDataset(current.scene).store.id);
        setLibrary(savedLibrary);
        if (localStorage.getItem(boardLibraryKey) === null && (savedLibrary.boards.length || savedLibrary.presetDatasetId)) {
          localStorage.setItem(boardLibraryKey, JSON.stringify(savedLibrary));
        }
        const restored = !current.store && !new URLSearchParams(window.location.search).has('board') && savedLibrary.boards.find(({ id }) => id === legacyActive);
        if (restored) {
          const next = { ...current, board: restored.id, dataset: '' };
          window.history.replaceState(null, '', hrefFor(next));
          setLocation(next);
        }
      }
      catch { setStorageError(true); }
      setLoading(false);
    });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    const read = () => {
      setSemanticSelection(undefined);
      setMaintenanceStore(undefined);
      setAssistantReturn(undefined);
      setDashboardHelp(undefined);
      setLocation(readLocation());
    };
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, []);

  function update(change: Partial<Location>) {
    const next = { ...location, ...change };
    const href = hrefFor(next);
    if (href !== window.location.pathname + window.location.search + window.location.hash) window.history.pushState(null, '', href);
    if (next.view !== view) {
      focusNextHeading.current = true;
      window.scrollTo(0, 0);
    }
    setLocation(next);
  }

  const openSemantics = useCallback((selection?: SemanticSelection) => {
    if (!selection) setAssistantReturn(undefined);
    setMaintenanceStore(undefined);
    setSemanticSelection(selection);
  }, []);

  function navigate(event: MouseEvent<HTMLAnchorElement>, destination: View) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (destination !== view) openSemantics();
    update({ view: destination });
  }

  function fromDashboard(context: Context) {
    if (!storeId || missingDataset) return;
    flow.begin(context.metric, undefined, { ...context, storeId, analysisStoreId: storeId }, dataset);
    update({ view: 'analysis', store: storeId, metric: context.metric });
  }

  function chooseStore(id: string) {
    if (id === storeId) return;
    focusNextHeading.current = view === 'analysis';
    setDashboardHelp(undefined);
    openSemantics();
    update({ ...boardLocation(defaultBoard), store: id, scene: 'orders', metric: 'revenue' });
  }

  function closeStoreEditor() {
    setCreatingStore(false);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.dashboard-store .picker-trigger')?.focus());
  }

  function persistLibrary(next: BoardLibrary) {
    try { localStorage.setItem(boardLibraryKey, JSON.stringify(next)); }
    catch { throw new Error('无法保存看板，请检查本机存储空间。'); }
    setLibrary(next);
  }

  function selectBoard(boardId: string, plan = scopedLibrary.boards.find(({ id }) => id === boardId)?.plan) {
    if (!storeId) return;
    update({ ...boardLocation(boardId, plan), store: storeId, dataset: presetDatasetId ?? '' });
  }

  function createBoard(name: string, preset?: DashboardPlan) {
    if (!storeId) throw new Error('请先选择门店。');
    const board: SavedBoard = { id: crypto.randomUUID(), name, storeId, plan: preset && { ...preset, title: name },
      datasetId: preset ? presetDatasetId : undefined };
    persistLibrary({ ...library, boards: [...library.boards, board] });
    selectBoard(board.id, board.plan);
    return board.id;
  }

  function saveBoard(id: string, plan: DashboardPlan) {
    if (!storeId || !scopedLibrary.boards.some((board) => board.id === id)) throw new Error('找不到要保存的看板。');
    persistLibrary({ ...library, boards: library.boards.map((board) => board.id === id ? { ...board, storeId, plan } : board) });
    selectBoard(id, plan);
  }

  function deleteBoard(id: string) {
    if (!scopedLibrary.boards.some((board) => board.id === id)) throw new Error('找不到要删除的看板。');
    persistLibrary({ ...library, boards: library.boards.filter((board) => board.id !== id) });
    if (location.board === id) selectBoard(defaultBoard);
  }

  function openImport(boardId: string | undefined, trigger: HTMLElement) {
    if (!selectedStore || selectedStore.scope !== 'business') return;
    if (boardId && boardId !== defaultBoard && !scopedLibrary.boards.some(({ id }) => id === boardId)) return;
    importTrigger.current = trigger;
    setImporting({ boardId, store: selectedStore });
  }

  function closeImport() {
    setImporting(undefined);
    requestAnimationFrame(() => importTrigger.current?.focus({ preventScroll: true }));
  }

  async function finishImport(item: Dataset) {
    if (!importing || item.store.id !== importing.store.id) throw new Error('订单必须导入到当前门店。');
    await bindDataset(item, importing.store.id);
    const saved = await saveDataset(item);
    setImports((current) => sortImports([saved, ...current.filter(({ id }) => id !== saved.id)]));
    setStorageError(false);
    activateImport(saved);
  }

  function activateImport(item: Dataset) {
    if (!importing || item.store.id !== importing.store.id || (bindings[item.id] && bindings[item.id] !== importing.store.id)) {
      throw new Error('该订单版本不属于导入目标门店。');
    }
    const { boardId, store } = importing;
    const nextBindings = { ...bindings, [item.id]: store.id };
    if (boardId) persistLibrary(linkBoardDataset(library, boardId, item.id, store.id, nextBindings, demo.store.id));
    setStoreDirectory((directory) => directory && { ...directory, bindings: { ...directory.bindings, [item.id]: store.id } });
    refreshSemantics();
    const current = readLocation();
    if (boardId === activeBoardId && store.id === storeId && current.board === location.board && current.store === location.store) {
      update({ ...current, store: store.id, dataset: boardId === defaultBoard ? '' : current.dataset,
        period: requestedDatasetId === item.id ? period : 7,
        filters: requestedDatasetId === item.id ? filters : allFilters, dimension: undefined });
    }
    closeImport();
  }

  function openSettings(trigger?: HTMLElement) {
    settingsTrigger.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setSettingsOpen(true);
  }

  function closeSettings() {
    setSettingsOpen(false);
    window.requestAnimationFrame(() => settingsTrigger.current?.focus({ preventScroll: true }));
  }

  const pageStore = view === 'analysis' && semanticSelection ? maintenanceStore ?? selectedStore : selectedStore;

  function chooseAssistantStore(id: string) {
    if (semanticSelection && view === 'analysis') {
      const store = stores.find((item) => item.id === id);
      if (store) {
        setMaintenanceStore(store);
        setSemanticSelection({ tab: semanticSelection.tab, storeId: id, scope: store.scope });
      }
    } else chooseStore(id);
  }

  function assistantNavigate(target: HelpTarget | SemanticSelection, trigger: HTMLElement) {
    if (target === 'settings') { openSettings(trigger); return; }
    if (target === 'import' || target === 'period' || target === 'filters' || target === 'boards') {
      openSemantics();
      update({ view: 'dashboard' });
      setDashboardHelp({ target, id: crypto.randomUUID() });
      return;
    }
    if (target === 'analysis') {
      openSemantics();
      update({ view: 'analysis' });
      if (view === 'analysis' && !semanticSelection) requestAnimationFrame(() => document.getElementById('page-title')?.focus());
      return;
    }
    const locate: SemanticSelection = typeof target === 'object' ? target : {
      tab: target === 'slots' || target === 'profile' ? 'profile' : target,
      kind: target === 'slots' ? 'slot' : undefined, scope: pageStore?.scope, storeId: pageStore?.id,
    };
    if (!assistantReturn) setAssistantReturn(view);
    openSemantics({ ...locate, navigationId: crypto.randomUUID() });
    update({ view: 'analysis' });
  }

  function returnFromSemantics() {
    openSemantics();
    if (assistantReturn && assistantReturn !== view) {
      update({ view: assistantReturn });
      requestAnimationFrame(() => document.getElementById('page-title')?.focus());
    }
  }

  return (
    <>
      <a className="skip-link" href="#workspace">跳到工作区</a>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href={hrefFor({ ...location, view: 'dashboard' })} onClick={(event) => navigate(event, 'dashboard')} aria-label="小店参谋首页">
            <span className="brand-mark"><Store size={19} strokeWidth={1.75} aria-hidden="true" /></span>小店参谋
          </a>
          <nav className="main-nav" aria-label="主导航">
            <a href={hrefFor({ ...location, view: 'dashboard' })} aria-current={view === 'dashboard' ? 'page' : undefined} onClick={(event) => navigate(event, 'dashboard')}>看经营</a>
            <a href={hrefFor({ ...location, view: 'analysis' })} aria-current={view === 'analysis' ? 'page' : undefined} onClick={(event) => navigate(event, 'analysis')}>分析与建议</a>
          </nav>
          <button type="button" className="button button-outline settings-toggle" aria-haspopup="dialog" aria-expanded={settingsOpen}
            aria-controls={settingsOpen ? 'app-settings' : undefined} onClick={(event) => openSettings(event.currentTarget)}><Settings2 size={15} aria-hidden="true" />设置</button>
        </div>
      </header>
      {loading || (!storeDirectory && !storeLoadError) ? (
        <main id="workspace" className="workspace source-unavailable">
          <h1 id="page-title" tabIndex={-1} ref={headingRef}>正在读取门店和订单</h1>
        </main>
      ) : (
        <Suspense fallback={<main id="workspace" className="workspace" role="status">{view === 'dashboard' ? '正在打开经营看板…' : '正在打开分析…'}</main>}>
          {(view === 'dashboard' || assistantReturn === 'dashboard') && (
            <div hidden={view !== 'dashboard'}>
            <Dashboard key={storeId ?? 'no-store'} headingRef={headingRef} active={view === 'dashboard'} help={dashboardHelp}
              stores={stores} store={selectedStore} storeError={storeLoadError} chooseStore={chooseStore} createStore={() => setCreatingStore(true)} reloadStores={refreshSemantics}
              dataset={dataset} onImport={openImport} context={context} summary={summary} dimension={dimension} available={options.dimensions} pickDimension={(dimension) => update({ dimension })}
              period={period} pickPeriod={(period) => update({ period })}
              pickMetric={(metric) => update({ metric })} onAnalyze={fromDashboard}
              composerModels={{ models: pi.models, model, onSelect: selectModel, thinkingLevel, selectThinkingLevel, openSettings }}
              rulesFor={rulesFor} boards={scopedLibrary.boards} activeBoard={activeBoard} imports={storeImports} presetDatasetId={presetDatasetId}
              missingDataset={missingDataset} storageError={storageError}
              onSelect={selectBoard} onCreate={createBoard} onDelete={deleteBoard} onSave={saveBoard} />
            </div>
          )}
          {view === 'analysis' && (
            <Analysis key={storeId ?? 'no-store'} headingRef={headingRef} flow={flow} dataset={dataset} context={context}
              stores={stores} storeId={storeId} selectStore={chooseStore}
              storeLoading={!storeDirectory && !storeLoadError} storeError={storeLoadError} skills={pi.skills} models={pi.models}
              selectModel={selectModel} thinkingLevel={thinkingLevel} selectThinkingLevel={selectThinkingLevel}
              updatePi={updatePi} refreshSemantics={refreshSemantics} openSettings={openSettings} importOrders={(trigger) => openImport(undefined, trigger)}
              semantics={semanticSelection} onSemantics={openSemantics} onSemanticsReturn={returnFromSemantics}
              onMaintenanceStore={setMaintenanceStore} returnLabel={assistantReturn === 'dashboard' ? '返回看经营' : undefined}
              semanticsRevision={semanticsRevision} />
          )}
        </Suspense>
      )}
      <GlobalAssistant key={pageStore?.id ?? 'no-store'} context={{ page: view === 'analysis' && semanticSelection ? semanticSelection.tab === 'experience' ? 'experience' : 'semantics' : view,
        storeName: pageStore?.name, hasOrders: Boolean(pageStore && pageStore.id === storeId
          && (view === 'dashboard' ? !missingDataset && dataset.orders.length : flow.analysisDataset?.orders.length)),
        periods: view === 'dashboard' && selectedStore && !missingDataset && dataset.completeDates.length ? { current: context.current, previous: context.previous } : undefined }}
        model={model} thinkingLevel={thinkingLevel} pageStore={pageStore} stores={stores} navigate={assistantNavigate} changed={refreshSemantics}
        open={assistantOpen} setOpen={setAssistantOpen} chooseStore={chooseAssistantStore} />
      {settingsOpen && <AppSettings {...settings} models={pi.models} selectedModel={model?.id} updatePi={updatePi} onClose={closeSettings} />}
      {creatingStore && <Suspense fallback={null}><StoreEditor scope="business" close={closeStoreEditor} onSaved={(store) => {
        setStoreDirectory((directory) => ({ bindings: directory?.bindings ?? {}, stores: [...(directory?.stores ?? []), store] }));
        closeStoreEditor();
        chooseStore(store.id);
        refreshSemantics();
      }} /></Suspense>}
      {importing && <Suspense fallback={null}><ImportOrders store={importing.store} datasets={imports.filter(({ id, store }) => store.id === importing.store.id && (!bindings[id] || bindings[id] === store.id))}
        targetName={importing.boardId ? library.boards.find(({ id }) => id === importing.boardId)?.name ?? '默认预设' : '行动回看'}
        onClose={closeImport} onActivate={activateImport} onSave={finishImport} /></Suspense>}
    </>
  );
}
