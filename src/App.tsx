import { Settings2, Store } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { AppSettings, usePreferences, type SettingsSection } from './AppSettings';
import { demoDataset, selectDimension } from './demo';
import { deleteStoreDatasets, loadDatasets, saveDataset } from './datasetStorage';
import { allFilters, canonicalChannel, datasetOptions, metricVersion, dimensionKeys, isDate, makeContext, metricKeys, queryMetrics, sceneKeys, timeSlots, type Context, type Dataset, type Dimension, type Filters, type Metric, type Period, type Scene, type TimeSlot } from './orders';
import { emptyStoreDataset, profileRules, type AnalysisStores, type SemanticWorkspace } from './semantics';
import { bindDataset, getAnalysisStores, getWorkspace, purgeStore, syncProgressDataset } from './semanticsApi';
import { useAnalysis } from './useAnalysis';
import { piStatus, type PiStatus, type UpdatePi } from './piApi';
import { isThinkingLevel, supportsThinkingLevel, type ThinkingLevel } from './modelOptions';
import { boardLibraryKey, boardOwner, defaultBoard, linkBoardDataset, readBoardLibrary, storeBoards, type BoardLibrary, type SavedBoard } from './boardLibrary';
import { planPeriod, type DashboardPlan } from './dashboardPlan';
import { GlobalAssistant } from './GlobalAssistant';
import type { AssistantPage } from './assistantProtocol';
import type { HelpDestination } from './assistantHelp';
import type { SemanticSelection } from './SemanticsWorkspace';
import type { SemanticStore, StoreDeletion } from './semantics';
import { purgeStoreStorage, storeDirectoryChangeKey } from './storeStorage';
import { removeBoardDrafts } from './boardDraft';
import { cleanEdition } from './buildEdition';
import { Onboarding, storeSetupHash } from './Onboarding';

const ImportOrders = lazy(() => import('./ImportOrders'));
const StoreManager = lazy(() => import('./SemanticsWorkspace').then(({ StoreManager }) => ({ default: StoreManager })));
const Analysis = lazy(() => import('./Analysis'));
const Dashboard = lazy(() => import('./Dashboard'));
const selectableScenes = sceneKeys;
const modelPreference = 'shop-advisor.selected-model';
const onboardingPreference = 'shop-advisor.onboarding-completed';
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
    scene: (!cleanEdition && selectableScenes.find((key) => key === params.get('scene'))) || 'orders',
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
  if (!cleanEdition && location.scene !== 'orders') params.set('scene', location.scene);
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

function onboardingStorage() {
  const protocol = window.location.protocol;
  return protocol === 'shop-advisor:' || protocol === 'shop-advisor-workspace:' ? sessionStorage : localStorage;
}

function initialEntry(): 'welcome' | 'workspace' {
  const params = new URLSearchParams(window.location.search);
  if (['view', 'scene', 'store', 'dataset', 'board', 'days', 'from', 'to', 'channel', 'time', 'metric', 'dimension']
    .some((key) => params.has(key))) return 'workspace';
  try { return onboardingStorage().getItem(onboardingPreference) === '1' ? 'workspace' : 'welcome'; }
  catch { return 'welcome'; }
}

export function App() {
  const [entry, setEntry] = useState<'welcome' | 'workspace' | 'entered'>(initialEntry);

  function enterWorkspace(store?: SemanticStore) {
    const url = new URL(window.location.href);
    if (!url.hash || url.hash === storeSetupHash) url.hash = '';
    if (store) url.searchParams.set('store', store.id);
    window.history.replaceState(null, '', url);
    try { onboardingStorage().setItem(onboardingPreference, '1'); } catch { /* Continue in this tab. */ }
    setEntry('entered');
  }

  return entry === 'welcome' ? <Onboarding onEnter={enterWorkspace} /> : <Workspace focusOnEntry={entry === 'entered'} />;
}

function Workspace({ focusOnEntry }: { focusOnEntry: boolean }) {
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
  const importTrigger = useRef<HTMLElement | null>(null);
  const [storeManagerOpen, setStoreManagerOpen] = useState(false);
  const storeManagerTrigger = useRef<HTMLElement | null>(null);
  const storeManagerButton = useRef<HTMLButtonElement>(null);
  const storeCleanup = useRef(new Map<string, Promise<void>>());
  const [settingsOpen, setSettingsOpen] = useState<false | 'general' | SettingsSection>(false);
  const [semanticSelection, setSemanticSelection] = useState<SemanticSelection>();
  const [progress, setProgress] = useState<{ id?: string; actionId?: string }>();
  const [assistantReturn, setAssistantReturn] = useState<View>();
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [dashboardHelp, setDashboardHelp] = useState<{ target: 'overview' | 'import' | 'period' | 'boards'; id: string }>();
  const [pi, setPi] = useState<PiStatus>({ models: [], skills: [], webSearch: { enabled: false, hasKey: false } });
  const [modelId, setModelId] = useState<string | null>(() => {
    try { return localStorage.getItem(modelPreference); } catch { return null; }
  });
  const [thinkingLevels, setThinkingLevels] = useState(readThinkingLevels);
  const settingsTrigger = useRef<HTMLElement | null>(null);
  const focusNextHeading = useRef(focusOnEntry);
  const headingRef = useCallback((heading: HTMLHeadingElement | null) => {
    if (!heading || !focusNextHeading.current) return;
    focusNextHeading.current = false;
    heading.focus({ preventScroll: true });
  }, []);
  const settings = usePreferences();
  const { view, scene, metric } = location;
  const demo = useMemo(() => cleanEdition ? undefined : demoDataset(scene), [scene]);
  const demoStoreId = demo?.store.id ?? '';
  const bindings = storeDirectory?.bindings ?? emptyBindings;
  const stores = storeDirectory?.stores ?? [];
  const legacyBoard = library.boards.find(({ id }) => id === location.board);
  const legacyPreset = library.presetDatasetId && bindings[library.presetDatasetId];
  const legacyOwner = legacyBoard ? boardOwner(legacyBoard, bindings, demoStoreId) : bindings[location.dataset] || legacyPreset;
  const preferredStore = location.store || legacyOwner || demo?.store.id;
  const selectedStore = stores.find(({ id }) => id === preferredStore) ?? stores[0];
  const storeId = selectedStore?.id;
  const scopedLibrary = storeId ? storeBoards(library, storeId, bindings, demoStoreId) : { boards: [], presetDatasetId: undefined };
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
  const emptyDataset = useMemo(() => emptyStoreDataset(selectedStore), [selectedStore]);
  const dataset = imported ?? (demo && storeId === demoStoreId && !missingDataset ? demo : emptyDataset);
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

  useEffect(() => {
    const changed = (event: StorageEvent) => { if (event.key === storeDirectoryChangeKey) refreshSemantics(); };
    window.addEventListener('storage', changed);
    window.addEventListener('focus', refreshSemantics);
    return () => {
      window.removeEventListener('storage', changed);
      window.removeEventListener('focus', refreshSemantics);
    };
  }, [refreshSemantics]);

  useEffect(() => {
    if (loading) return;
    for (const deletion of storeDirectory?.deletions ?? []) {
      void cleanDeletedStore(deletion).catch(() => setStorageError(true));
    }
  }, [storeDirectory, loading]);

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
        const { legacyActive, ...savedLibrary } = readBoardLibrary(localStorage, sorted, current.store ? '' : current.dataset,
          cleanEdition ? '' : demoDataset(current.scene).store.id);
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
      setProgress(undefined);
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
    setProgress(undefined);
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
    if (cleanEdition && !model) { openSettings(); return; }
    flow.begin(context.metric, undefined, { ...context, storeId, analysisStoreId: storeId }, dataset);
    update({ view: 'analysis', store: storeId, metric: context.metric });
  }

  function openStoreManager(trigger?: HTMLElement) {
    storeManagerTrigger.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setStoreManagerOpen(true);
  }

  function closeStoreManager() {
    setStoreManagerOpen(false);
    requestAnimationFrame(() => {
      const trigger = storeManagerTrigger.current;
      (trigger?.isConnected ? trigger : storeManagerButton.current)?.focus({ preventScroll: true });
    });
  }

  function notifyStoreChange() {
    refreshSemantics();
    try { localStorage.setItem(storeDirectoryChangeKey, crypto.randomUUID()); } catch { /* Refresh the directory on window focus. */ }
  }

  function saveStoreChange(store: SemanticStore) {
    const newStore = !stores.some(({ id }) => id === store.id);
    setStoreDirectory((current) => ({ ...current, bindings: current?.bindings ?? {},
      stores: newStore ? [...current?.stores ?? [], store] : (current?.stores ?? []).map((item) => item.id === store.id ? store : item),
      archived: current?.archived?.filter(({ id }) => id !== store.id) }));
    if (!storeId) chooseStore(store.id);
    notifyStoreChange();
  }

  function cleanDeletedStore(deletion: StoreDeletion) {
    const existing = storeCleanup.current.get(deletion.storeId);
    if (existing) return existing;
    const work = (async () => {
      flow.purgeTasks(deletion);
      purgeStoreStorage(deletion);
      const datasetIds = new Set(deletion.datasetIds);
      const owner = (item: Dataset) => item.store.id === deletion.storeId || datasetIds.has(item.id);
      setImports((current) => current.filter((item) => !owner(item)));
      setLibrary(readBoardLibrary(localStorage, imports.filter((item) => !owner(item)), '', demoStoreId));
      if (location.store === deletion.storeId || storeId === deletion.storeId || datasetIds.has(location.dataset)) {
        setImporting(undefined);
        setDashboardHelp(undefined);
        if (progress) setProgress({});
        if (semanticSelection) setSemanticSelection({ tab: semanticSelection.tab, scope: selectedStore?.id === deletion.storeId ? undefined : selectedStore?.scope });
        const next = { ...location, ...boardLocation(defaultBoard), store: '', scene: 'orders' as const, metric: 'revenue' as const };
        window.history.replaceState(null, '', hrefFor(next));
        setLocation(next);
      }
      await deleteStoreDatasets(new Set([deletion.storeId]), datasetIds);
    })().catch((reason) => { storeCleanup.current.delete(deletion.storeId); throw reason; });
    storeCleanup.current.set(deletion.storeId, work);
    return work;
  }

  async function deleteStore(store: SemanticStore) {
    const directory = await purgeStore(store);
    setStoreDirectory(directory);
    notifyStoreChange();
    const deletion = directory.deletions?.find(({ storeId }) => storeId === store.id);
    if (!deletion) throw new Error('无法确认店铺删除结果，请重试。');
    try { await cleanDeletedStore(deletion); }
    catch { throw new Error('店铺已从服务中移除，但浏览器数据清理失败。请重试。'); }
  }

  function chooseStore(id: string) {
    if (id === storeId) return;
    setDashboardHelp(undefined);
    setImporting(undefined);
    if (progress) setProgress({});
    if (semanticSelection) {
      const store = stores.find((item) => item.id === id);
      setSemanticSelection({ tab: semanticSelection.tab, storeId: id, scope: store?.scope });
    }
    focusNextHeading.current = view === 'dashboard' ? !assistantOpen : !progress && !semanticSelection;
    update({ ...boardLocation(defaultBoard), store: id, scene: 'orders', metric: 'revenue' });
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
    if (!storeId || !scopedLibrary.boards.some((board) => board.id === id)) throw new Error('找不到要删除的看板。');
    persistLibrary({ ...library, boards: library.boards.filter((board) => board.id !== id) });
    removeBoardDrafts(storeId, id);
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

  const syncedProgressDatasets = useRef(new Set<string>());
  useEffect(() => {
    for (const dataset of imports) {
      if (bindings[dataset.id] !== dataset.store.id || syncedProgressDatasets.current.has(dataset.id)) continue;
      syncedProgressDatasets.current.add(dataset.id);
      void syncProgressDataset(dataset).catch(() => syncedProgressDatasets.current.delete(dataset.id));
    }
  }, [imports, bindings]);

  async function finishImport(item: Dataset) {
    if (!importing || item.store.id !== importing.store.id) throw new Error('订单必须导入到当前门店。');
    await bindDataset(item, importing.store.id);
    const saved = await saveDataset(item);
    try { await syncProgressDataset(saved); }
    catch (reason) {
      const directory = await getAnalysisStores().catch(() => undefined);
      if (directory?.deletions?.some(({ storeId }) => storeId === saved.store.id)) {
        await deleteStoreDatasets(new Set([saved.store.id]), new Set([saved.id]));
        setStoreDirectory(directory);
      }
      throw reason;
    }
    syncedProgressDatasets.current.add(saved.id);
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
    if (boardId) persistLibrary(linkBoardDataset(library, boardId, item.id, store.id, nextBindings, demoStoreId));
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

  function openSettings(trigger?: HTMLElement, section?: SettingsSection) {
    settingsTrigger.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setSettingsOpen(section ?? 'general');
  }

  function closeSettings() {
    setSettingsOpen(false);
    window.requestAnimationFrame(() => settingsTrigger.current?.focus({ preventScroll: true }));
  }

  const pageStore = selectedStore;
  let assistantPage: AssistantPage = view;
  if (view === 'analysis') {
    if (progress) assistantPage = 'progress';
    else if (semanticSelection) assistantPage = semanticSelection.tab === 'experience' || semanticSelection.tab === 'memory' ? semanticSelection.tab : 'semantics';
  }

  function assistantNavigate(target: HelpDestination | SemanticSelection, trigger: HTMLElement) {
    if (target === 'stores') { openStoreManager(trigger); return; }
    if (target === 'settings' || target === 'appearance' || target === 'web-search') { openSettings(trigger, target); return; }
    if (target === 'overview' || target === 'import' || target === 'period' || target === 'boards') {
      openSemantics();
      update({ view: 'dashboard' });
      setDashboardHelp({ target, id: crypto.randomUUID() });
      return;
    }
    if (target === 'progress') {
      openSemantics();
      update({ view: 'analysis' });
      setProgress({});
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
    const targetStore = stores.find(({ id }) => id === locate.storeId) ?? selectedStore;
    const switched = targetStore && targetStore.id !== storeId;
    if (locate.manageStore) openStoreManager(trigger);
    openSemantics({ ...locate, storeId: targetStore?.id, scope: targetStore?.scope ?? locate.scope, navigationId: crypto.randomUUID() });
    update(switched ? { ...boardLocation(defaultBoard), view: 'analysis', store: targetStore.id, scene: 'orders', metric: 'revenue' }
      : { view: 'analysis' });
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
          <div className="topbar-actions">
            <button type="button" className="button button-outline settings-toggle" ref={storeManagerButton} aria-haspopup="dialog"
              aria-expanded={storeManagerOpen} aria-controls={storeManagerOpen ? 'store-management' : undefined}
              onClick={(event) => openStoreManager(event.currentTarget)}><Store size={15} aria-hidden="true" />店铺管理</button>
          <button type="button" className="button button-outline settings-toggle" aria-haspopup="dialog" aria-expanded={Boolean(settingsOpen)}
              aria-controls={settingsOpen ? 'app-settings' : undefined} onClick={(event) => openSettings(event.currentTarget)}><Settings2 size={15} aria-hidden="true" />设置</button>
            <GlobalAssistant key={(pageStore?.id ?? 'no-store') + ":" + (storeDirectory?.deletions?.length ?? 0)} context={{ page: assistantPage,
              storeName: pageStore?.name, hasOrders: Boolean(pageStore && pageStore.id === storeId
                && (view === 'dashboard' ? !missingDataset && dataset.orders.length : flow.analysisDataset?.orders.length)),
              periods: view === 'dashboard' && selectedStore && !missingDataset && dataset.completeDates.length ? { current: context.current, previous: context.previous } : undefined }}
              model={model} thinkingLevel={thinkingLevel} pageStore={pageStore} stores={stores} navigate={assistantNavigate} changed={notifyStoreChange}
              open={assistantOpen} setOpen={setAssistantOpen} chooseStore={chooseStore} deletions={storeDirectory?.deletions} />
          </div>
        </div>
      </header>
      {loading || (!storeDirectory && !storeLoadError) ? (
        <main id="workspace" className="workspace source-unavailable">
          <h1 id="page-title">正在读取门店和订单</h1>
        </main>
      ) : (
        <Suspense fallback={<main id="workspace" className="workspace" role="status">{view === 'dashboard' ? '正在打开经营看板…' : '正在打开分析…'}</main>}>
          {(view === 'dashboard' || assistantReturn === 'dashboard') && (
            <div hidden={view !== 'dashboard'}>
            <Dashboard key={storeId ?? 'no-store'} headingRef={headingRef} active={view === 'dashboard'} help={dashboardHelp}
              store={selectedStore} stores={stores} onSelectStore={chooseStore} storeError={storeLoadError} onAddFirstStore={openStoreManager}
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
              progress={progress} onProgress={setProgress} returnLabel={assistantReturn === 'dashboard' ? '返回看经营' : undefined}
              semanticsRevision={semanticsRevision} openStoreManager={openStoreManager} />
          )}
        </Suspense>
      )}
      {storeManagerOpen && <Suspense fallback={null}><StoreManager stores={stores} deletedStores={storeDirectory?.archived ?? []}
        storeId={storeId} close={closeStoreManager} changed={saveStoreChange} refresh={refreshSemantics} purge={deleteStore} loadError={storeLoadError} /></Suspense>}
      {settingsOpen && <AppSettings {...settings} section={settingsOpen === 'general' ? undefined : settingsOpen}
        models={pi.models} selectedModel={model?.id} webSearch={pi.webSearch} updatePi={updatePi} onClose={closeSettings} />}
      {importing && <Suspense fallback={null}><ImportOrders store={importing.store} datasets={imports.filter(({ id, store }) => store.id === importing.store.id && (!bindings[id] || bindings[id] === store.id))}
        targetName={importing.boardId ? library.boards.find(({ id }) => id === importing.boardId)?.name ?? '默认预设' : '行动回看'}
        onClose={closeImport} onActivate={activateImport} onSave={finishImport} /></Suspense>}
    </>
  );
}
