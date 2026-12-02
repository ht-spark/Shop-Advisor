import { Settings2, Store } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { AppSettings, usePreferences } from './AppSettings';
import { demoDataset, selectDimension } from './demo';
import { loadDatasets, saveDataset } from './datasetStorage';
import { allFilters, canonicalChannel, datasetOptions, metricVersion, dimensionKeys, isDate, makeContext, metricKeys, queryMetrics, sceneKeys, timeSlots, type Context, type Dataset, type Dimension, type Filters, type Metric, type Period, type Scene, type TimeSlot } from './orders';
import { profileRules, type SemanticWorkspace } from './semantics';
import { bindDataset, getWorkspace, scopeFor } from './semanticsApi';
import { useAnalysis } from './useAnalysis';
import { piStatus, type PiStatus, type UpdatePi } from './piApi';
import { isThinkingLevel, supportsThinkingLevel, type ThinkingLevel } from './modelOptions';
import { boardLibraryKey, defaultBoard, linkBoardDataset, readBoardLibrary, type BoardLibrary, type SavedBoard } from './boardLibrary';
import { planPeriod, type DashboardPlan } from './dashboardPlan';

const ImportOrders = lazy(() => import('./ImportOrders'));
const Analysis = lazy(() => import('./Analysis'));
const Dashboard = lazy(() => import('./Dashboard'));
const selectableScenes = sceneKeys;
const modelPreference = 'shop-advisor.selected-model';
const thinkingPreference = 'shop-advisor.thinking-levels';
type View = 'dashboard' | 'analysis';
type Location = { view: View; scene: Scene; dataset: string; board: string; period: Period; filters: Filters; metric: Metric; dimension?: Dimension };

function readLocation(): Location {
  const params = new URLSearchParams(window.location.search);
  const start = params.get('from') ?? '';
  const end = params.get('to') ?? '';
  return {
    view: params.get('view') === 'analysis' ? 'analysis' : 'dashboard',
    scene: selectableScenes.find((key) => key === params.get('scene')) ?? 'orders',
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
  const [semantics, setSemantics] = useState<{ datasetId: string; workspace: SemanticWorkspace }>();
  const [semanticsRevision, setSemanticsRevision] = useState(0);
  const [location, setLocation] = useState(readLocation);
  const [imports, setImports] = useState<Dataset[]>([]);
  const [library, setLibrary] = useState<BoardLibrary>({ boards: [] });
  const [loading, setLoading] = useState(true);
  const [storageError, setStorageError] = useState(false);
  const reviewImport = 'action-review';
  const [importing, setImporting] = useState<string>();
  const importTrigger = useRef<HTMLElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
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
  const activeBoard = library.boards.find(({ id }) => id === location.board);
  const activeBoardId = activeBoard?.id ?? defaultBoard;
  const presetDatasetId = location.dataset || library.presetDatasetId;
  const requestedDatasetId = activeBoard ? activeBoard.datasetId : presetDatasetId;
  const imported = imports.find((item) => item.id === requestedDatasetId);
  const missingDataset = Boolean(requestedDatasetId && !imported);
  const dataset = imported ?? demoDataset(activeBoard ? 'orders' : scene);
  const workspace = semantics?.datasetId === dataset.id ? semantics.workspace : undefined;
  const period = typeof location.period === 'number' || (location.period.start >= dataset.range.start && location.period.end <= dataset.range.end) ? location.period : 7;
  const rulesFor = useCallback((range: Period) => profileRules(workspace?.entries ?? [], makeContext(dataset, range, metric).current), [workspace, dataset, metric]);
  const rules = useMemo(() => rulesFor(period), [rulesFor, period]);
  const base = useMemo(() => ({ ...makeContext(dataset, period, metric), rules }), [dataset, period, metric, rules]);
  const options = useMemo(() => datasetOptions(dataset, base), [dataset, base]);
  const filters = useMemo<Filters>(() => ({
    ...location.filters, channel: canonicalChannel(location.filters.channel, rules) ?? '',
  }), [rules, location.filters]);
  const context = useMemo(() => ({ ...base, storeId: workspace?.store?.id ?? base.storeId, storeName: workspace?.store?.name ?? base.storeName, filters, metricVersion }),
    [base, filters, workspace?.store]);
  const summary = useMemo(() => queryMetrics(dataset, context), [dataset, context]);
  const suggested = selectDimension({ ...context, metric: 'revenue' }, summary);
  const defaultDimension = options.dimensions.includes(suggested) ? suggested : options.dimensions[0];
  const dimension = location.dimension && options.dimensions.includes(location.dimension) ? location.dimension : defaultDimension;
  const model = modelId === null ? pi.models[0] ?? null : pi.models.find((item) => item.id === modelId) ?? null;
  const quickLevel = model ? thinkingLevels[model.id] : undefined;
  const thinkingLevel = quickLevel && model && supportsThinkingLevel(model, quickLevel) ? quickLevel : undefined;
  const flow = useAnalysis(dataset, period, filters, imports, model, thinkingLevel, rules, workspace?.entries);

  useEffect(() => {
    let valid = true;
    void getWorkspace(scopeFor(dataset), dataset.id).then((workspace) => {
      if (valid) setSemantics({ datasetId: dataset.id, workspace });
    }).catch(() => {});
    return () => { valid = false; };
  }, [dataset, semanticsRevision]);

  const refreshSemantics = useCallback(() => setSemanticsRevision((value) => value + 1), []);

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
        const { legacyActive, ...savedLibrary } = readBoardLibrary(localStorage, sorted, current.dataset, demoDataset(current.scene).store.id);
        setLibrary(savedLibrary);
        if (localStorage.getItem(boardLibraryKey) === null && (savedLibrary.boards.length || savedLibrary.presetDatasetId)) {
          localStorage.setItem(boardLibraryKey, JSON.stringify(savedLibrary));
        }
        const restored = !new URLSearchParams(window.location.search).has('board') && savedLibrary.boards.find(({ id }) => id === legacyActive);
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
    const read = () => setLocation(readLocation());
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

  function navigate(event: MouseEvent<HTMLAnchorElement>, destination: View) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    update({ view: destination });
  }

  function fromDashboard(context: Context) {
    flow.begin(context.metric, undefined, context);
    update({ view: 'analysis', metric: context.metric });
  }

  function persistLibrary(next: BoardLibrary) {
    try { localStorage.setItem(boardLibraryKey, JSON.stringify(next)); }
    catch { throw new Error('无法保存看板，请检查本机存储空间。'); }
    setLibrary(next);
  }

  function selectBoard(boardId: string, plan = library.boards.find(({ id }) => id === boardId)?.plan) {
    update({ ...boardLocation(boardId, plan), dataset: boardId === defaultBoard ? presetDatasetId ?? '' : location.dataset });
  }

  function createBoard(name: string, preset?: DashboardPlan) {
    const board: SavedBoard = { id: crypto.randomUUID(), name, plan: preset && { ...preset, title: name },
      datasetId: preset ? presetDatasetId : undefined };
    persistLibrary({ ...library, presetDatasetId, boards: [...library.boards, board] });
    selectBoard(board.id, board.plan);
    return board.id;
  }

  function saveBoard(id: string, plan: DashboardPlan) {
    if (!library.boards.some((board) => board.id === id)) throw new Error('找不到要保存的看板。');
    persistLibrary({ ...library, boards: library.boards.map((board) => board.id === id ? { ...board, plan } : board) });
    selectBoard(id, plan);
  }

  function deleteBoard(id: string) {
    persistLibrary({ ...library, boards: library.boards.filter((board) => board.id !== id) });
    if (location.board === id) selectBoard(defaultBoard);
  }

  function openImport(boardId: string, trigger: HTMLElement) {
    importTrigger.current = trigger;
    setImporting(boardId);
  }

  function closeImport() {
    setImporting(undefined);
    requestAnimationFrame(() => importTrigger.current?.focus({ preventScroll: true }));
  }

  async function finishImport(item: Dataset) {
    const saved = await saveDataset(item);
    await bindDataset(saved, saved.store.id);
    setImports((current) => sortImports([saved, ...current.filter(({ id }) => id !== saved.id)]));
    setStorageError(false);
    activateImport(saved);
  }

  function activateImport(item: Dataset) {
    if (!importing) return;
    if (importing === reviewImport) { closeImport(); return; }
    const next = linkBoardDataset(library, importing, item.id);
    persistLibrary(next);
    if (importing === activeBoardId && (requestedDatasetId !== item.id || location.dataset)) {
      update({ dataset: importing === defaultBoard ? '' : location.dataset, period: requestedDatasetId === item.id ? period : 7,
        filters: requestedDatasetId === item.id ? filters : allFilters, dimension: undefined });
    } else if (importing === defaultBoard && location.dataset) update({ dataset: '' });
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

  const blocked = loading || (view === 'analysis' && missingDataset);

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
      {blocked ? (
        <main id="workspace" className="workspace source-unavailable">
          <h1 id="page-title" tabIndex={-1} ref={headingRef}>{loading ? '正在加载本机订单' : '找不到该数据版本'}</h1>
          {!loading && <><p>{storageError ? '浏览器暂时无法读取本机存储。' : '该版本可能保存在另一台设备或另一个浏览器中。'}</p><button className="button button-outline" type="button" onClick={() => update({ view: 'dashboard' })}>回到看经营</button></>}
        </main>
      ) : (
        <Suspense fallback={<main id="workspace" className="workspace" role="status">{view === 'dashboard' ? '正在打开经营看板…' : '正在打开分析…'}</main>}>
          {view === 'dashboard' ? (
            <Dashboard headingRef={headingRef} dataset={dataset} onImport={openImport} context={context} summary={summary} dimension={dimension} available={options.dimensions} pickDimension={(dimension) => update({ dimension })}
              period={period} pickPeriod={(period) => update({ period })}
              pickMetric={(metric) => update({ metric })} onAnalyze={fromDashboard}
              composerModels={{ models: pi.models, model, onSelect: selectModel, thinkingLevel, selectThinkingLevel, openSettings }}
              rulesFor={rulesFor} boards={library.boards} activeBoard={activeBoard} imports={imports} presetDatasetId={presetDatasetId}
              missingDataset={missingDataset} storageError={storageError}
              onSelect={selectBoard} onCreate={createBoard} onDelete={deleteBoard} onSave={saveBoard} />
          ) : (
            <Analysis headingRef={headingRef} flow={flow} dataset={dataset} context={context} skills={pi.skills} models={pi.models}
              selectModel={selectModel} thinkingLevel={thinkingLevel} selectThinkingLevel={selectThinkingLevel}
              updatePi={updatePi} refreshSemantics={refreshSemantics} openSettings={openSettings} importOrders={(trigger) => openImport(reviewImport, trigger)} />
          )}
        </Suspense>
      )}
      {settingsOpen && <AppSettings {...settings} models={pi.models} selectedModel={model?.id} updatePi={updatePi} onClose={closeSettings} />}
      {importing && <Suspense fallback={null}><ImportOrders datasets={imports} targetName={importing === reviewImport ? '行动回看' : library.boards.find(({ id }) => id === importing)?.name ?? '默认预设'}
        onClose={closeImport} onActivate={activateImport} onSave={finishImport} /></Suspense>}
    </>
  );
}
