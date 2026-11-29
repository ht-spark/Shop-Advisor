import { Settings2, Store } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { AppSettings, usePreferences } from './AppSettings';
import { demoDataset, selectDimension } from './demo';
import { loadDatasets, saveDataset } from './datasetStorage';
import { allFilters, canonicalChannel, datasetOptions, metricVersion, dimensionKeys, isDate, makeContext, metricKeys, queryMetrics, sceneKeys, timeSlots, type Dataset, type Dimension, type Filters, type Metric, type Period, type Scene, type TimeSlot } from './orders';
import { profileRules, type SemanticWorkspace } from './semantics';
import { bindDataset, getWorkspace, scopeFor } from './semanticsApi';
import { useAnalysis } from './useAnalysis';
import { piStatus, type PiStatus, type UpdatePi } from './piApi';
import { isThinkingLevel, supportsThinkingLevel, type ThinkingLevel } from './modelOptions';

const ImportOrders = lazy(() => import('./ImportOrders'));
const Analysis = lazy(() => import('./Analysis'));
const Dashboard = lazy(() => import('./Dashboard'));
const selectableScenes = sceneKeys;
const modelPreference = 'shop-advisor.selected-model';
const thinkingPreference = 'shop-advisor.thinking-levels';
type View = 'dashboard' | 'analysis';
type Location = { view: View; scene: Scene; dataset: string; period: Period; filters: Filters; metric: Metric; dimension?: Dimension };

function readLocation(): Location {
  const params = new URLSearchParams(window.location.search);
  const start = params.get('from') ?? '';
  const end = params.get('to') ?? '';
  return {
    view: params.get('view') === 'analysis' ? 'analysis' : 'dashboard',
    scene: selectableScenes.find((key) => key === params.get('scene')) ?? 'orders',
    dataset: params.get('dataset') ?? '',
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
  const [loading, setLoading] = useState(true);
  const [storageError, setStorageError] = useState(false);
  const [importing, setImporting] = useState(false);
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
  const imported = imports.find((item) => item.id === location.dataset);
  const dataset = imported ?? demoDataset(scene);
  const workspace = semantics?.datasetId === dataset.id ? semantics.workspace : undefined;
  const period = typeof location.period === 'number' || (location.period.start >= dataset.range.start && location.period.end <= dataset.range.end) ? location.period : 7;
  const rules = useMemo(() => profileRules(workspace?.entries ?? [], makeContext(dataset, period, metric).current), [workspace, dataset, period, metric]);
  const base = useMemo(() => ({ ...makeContext(dataset, period, metric), rules }), [dataset, period, metric, rules]);
  const options = useMemo(() => datasetOptions(dataset, base), [dataset, base]);
  const { channels, slots } = options;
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
    loadDatasets().then((saved) => { if (mounted) setImports(sortImports(saved)); })
      .catch(() => { if (mounted) setStorageError(true); })
      .finally(() => { if (mounted) setLoading(false); });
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

  function fromDashboard(key: Metric) {
    flow.begin(key);
    update({ view: 'analysis', metric: key });
  }

  async function finishImport(item: Dataset) {
    const saved = await saveDataset(item);
    await bindDataset(saved, saved.store.id);
    setImports((current) => sortImports([saved, ...current.filter(({ id }) => id !== saved.id)]));
    setStorageError(false);
    activateImport(saved);
  }

  function activateImport(item: Dataset) {
    setImporting(false);
    update({ view: 'dashboard', dataset: item.id, period: 7, filters: allFilters, dimension: undefined });
  }

  function openSettings(trigger?: HTMLElement) {
    settingsTrigger.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setSettingsOpen(true);
  }

  function closeSettings() {
    setSettingsOpen(false);
    window.requestAnimationFrame(() => settingsTrigger.current?.focus({ preventScroll: true }));
  }

  const blocked = Boolean(location.dataset && !imported);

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
          {!loading && <><p>{storageError ? '浏览器暂时无法读取本机存储。' : '该版本可能保存在另一台设备或另一个浏览器中。'}</p><button className="button button-outline" type="button" onClick={() => update({ dataset: '', period: 7, filters: allFilters, dimension: undefined })}>打开演示数据</button></>}
        </main>
      ) : (
        <Suspense fallback={<main id="workspace" className="workspace" role="status">{view === 'dashboard' ? '正在打开经营看板…' : '正在打开分析…'}</main>}>
          {view === 'dashboard' ? (
            <Dashboard headingRef={headingRef} dataset={dataset} onImport={() => setImporting(true)} context={context} summary={summary} dimension={dimension} available={options.dimensions} pickDimension={(dimension) => update({ dimension })}
              period={period} filters={filters} channelOptions={channels} timeOptions={slots} pickPeriod={(period) => update({ period })} pickFilters={(filters) => update({ filters })}
              pickScene={(scene) => update({ scene, dataset: '', filters: allFilters, dimension: undefined })} pickMetric={(metric) => update({ metric })} onAnalyze={fromDashboard} />
          ) : (
            <Analysis headingRef={headingRef} flow={flow} dataset={dataset} context={context} skills={pi.skills} models={pi.models}
              selectModel={selectModel} thinkingLevel={thinkingLevel} selectThinkingLevel={selectThinkingLevel}
              updatePi={updatePi} refreshSemantics={refreshSemantics} openSettings={openSettings} onImport={() => setImporting(true)} />
          )}
        </Suspense>
      )}
      {settingsOpen && <AppSettings {...settings} models={pi.models} selectedModel={model?.id} updatePi={updatePi} onClose={closeSettings} />}
      {importing && <Suspense fallback={null}><ImportOrders datasets={imports} onClose={() => setImporting(false)} onActivate={activateImport} onSave={finishImport} /></Suspense>}
    </>
  );
}
