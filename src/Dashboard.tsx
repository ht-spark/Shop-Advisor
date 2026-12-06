import { ArrowRight, ChevronDown, Info, LayoutDashboard, Settings2, Store, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentProps, type Ref } from 'react';
import { Breakdown, ChartLegend } from './Breakdown';
import { dashboardInsight } from './demo';
import { datasetOptions, formatDifference, formatMetric, incompleteNotice, isComparable, metricDefinitions, metricKeys, metrics, percentChange, slotLabel, type Context, type Dataset, type Dimension, type Metric, type Period, type Summary } from './orders';
import { Delta } from './ui';
import { TrendChart, TrendTable } from './DashboardCharts';
import { DateControls } from './WorkspaceControls';
import { DashboardDesigner } from './DashboardDesigner';
import { GeneratedDashboard } from './GeneratedDashboard';
import { DataDashboard } from './DataDashboard';
import { defaultPlan, planContext, planPeriod, validatePlanOptions, type DashboardPlan } from './dashboardPlan';
import { OptionPicker } from './OptionPicker';
import type { ComposerModels } from './ComposerModels';
import { defaultBoard, type SavedBoard } from './boardLibrary';
import { DashboardLibrary } from './DashboardLibrary';
import { isEmptyStoreDataset, type SemanticStore } from './semantics';
import { boardDraftKey } from './boardDraft';
import { cleanEdition } from './buildEdition';

type Props = {
  active: boolean; help?: { target: 'overview' | 'import' | 'period' | 'boards'; id: string };
  store?: SemanticStore; stores: SemanticStore[]; onSelectStore: (id: string) => void; storeError: boolean; onAddFirstStore: () => void;
  summary: Summary; headingRef: Ref<HTMLHeadingElement>; pickMetric: (metric: Metric) => void;
  dataset: Dataset; context: Context; onImport: (id: string, trigger: HTMLElement) => void;
  period: Period; pickPeriod: (period: Period) => void;
  dimension: Dimension; available: Dimension[]; pickDimension: (dimension: Dimension) => void;
  onAnalyze: (context: Context) => void;
  composerModels: ComponentProps<typeof ComposerModels>;
  rulesFor: (period: Period) => Context['rules'];
  boards: SavedBoard[]; activeBoard?: SavedBoard; imports: Dataset[]; presetDatasetId?: string;
  missingDataset: boolean; storageError: boolean;
  onSelect: (id: string) => void; onCreate: (name: string, preset?: DashboardPlan) => string;
  onDelete: (id: string) => void; onSave: (id: string, plan: DashboardPlan) => void;
};

export default function Dashboard({ active, help, summary, headingRef, pickMetric, onAnalyze, period, pickPeriod, composerModels, rulesFor,
  store, stores, onSelectStore, storeError, onAddFirstStore, dataset, context, dimension, available, pickDimension, onImport, boards, activeBoard, imports, presetDatasetId,
  missingDataset, storageError, onSelect, onCreate, onDelete, onSave }: Props) {
  const [showTable, setShowTable] = useState(false);
  const [mode, setMode] = useState<'view' | 'library' | 'editor'>('view');
  const [editorId, setEditorId] = useState<string>();
  const manageTrigger = useRef<HTMLButtonElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const focusImport = useRef(false);
  const openedHelp = useRef<string>(undefined);
  const titleId = active ? 'page-title' : 'dashboard-page-title';
  const workspaceId = active ? 'workspace' : 'dashboard-workspace';
  const activeId = activeBoard?.id ?? defaultBoard;
  const noOrders = isEmptyStoreDataset(dataset.id);
  const canImport = store?.scope === 'business';
  const editing = mode === 'editor' && editorId === activeId
    ? activeBoard ?? { id: defaultBoard, name: '默认预设', datasetId: presetDatasetId }
    : undefined;
  const preset = defaultPlan(context.metric, dimension);
  const { metric, filters } = context;
  const comparable = isComparable(summary);
  const missing = incompleteNotice(summary);
  const insight = mode === 'view' && store && !activeBoard && !missingDataset && !noOrders ? dashboardInsight(dataset, context, summary) : undefined;
  const series = insight?.series;
  const scale = series ? Math.max(series.current, series.previous, 1) : 1;

  function closeDesigner() {
    setMode('library');
  }

  useEffect(() => {
    if (!active || !help || openedHelp.current === help.id) return;
    openedHelp.current = help.id;
    setMode(help.target === 'period' || help.target === 'overview' || !store || (help.target === 'import' && !canImport)
      ? 'view' : help.target === 'import' ? 'editor' : 'library');
    if (help.target === 'import') {
      if (canImport && activeId !== defaultBoard) onSelect(defaultBoard);
      setEditorId(defaultBoard);
      focusImport.current = canImport;
    }
    requestAnimationFrame(() => {
      if (help.target === 'import' && canImport) return;
      const target = document.getElementById(help.target === 'period' ? 'range-settings' : 'page-title') ?? document.getElementById('page-title');
      if (!target) return;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
    });
  }, [active, help, store, canImport, activeId, onSelect]);

  function openEditor(id: string, forImport = false) {
    focusImport.current = forImport;
    onSelect(id);
    setEditorId(id);
    setMode('editor');
  }

  useEffect(() => {
    if (!active || !editing || !focusImport.current) return;
    focusImport.current = false;
    importButton.current?.focus();
  }, [active, editing, help]);

  function savePlan(plan: DashboardPlan) {
    if (!activeBoard || !editing) return '找不到要保存的看板。';
    try {
      if (plan.data) {
        onSave(editing.id, { ...plan, title: editing.name });
        closeDesigner();
        return;
      }
      const nextPeriod = planPeriod(plan, period);
      if (plan.dates && (plan.dates.start < dataset.range.start || plan.dates.end > dataset.range.end)) throw new Error('所选日期超出当前订单范围。');
      const next = planContext(plan, dataset, context, rulesFor(nextPeriod));
      const resolved = typeof nextPeriod === 'number' ? { days: nextPeriod, dates: undefined } : { days: undefined, dates: nextPeriod };
      const normalized = { ...plan, ...resolved, title: editing.name, channel: next.filters.channel, timeSlot: next.filters.timeSlot };
      validatePlanOptions(normalized, { ...datasetOptions(dataset, next), slotLabels: {} });
      onSave(editing.id, normalized);
      closeDesigner();
    } catch (error) {
      return error instanceof Error ? error.message : '无法保存看板。';
    }
  }

  function emptyPreset() {
    return <>
      <section className="panel dashboard-empty" aria-labelledby="dashboard-empty-title">
        <h2 id="dashboard-empty-title">默认预设</h2>
        <p>{storeError ? '无法读取门店，请重试。' : missingDataset ? '已绑定的订单文件不可用，请重新导入。' : '导入订单后，营业额、订单量和客单价会显示在这里。'}</p>
        {!storeError && (store ? <button type="button" className="button button-primary" onClick={(event) => onImport(defaultBoard, event.currentTarget)}>
          <Upload size={15} aria-hidden="true" />导入订单</button>
          : <button type="button" className="button button-primary" onClick={onAddFirstStore}>新增门店</button>)}
      </section>
      <section className="metric-grid" aria-label="经营指标">
        {metricKeys.map((key) => <article className="metric-card" key={key}>
          <h2>{metrics[key]}</h2><div className="metric-value">—</div>
        </article>)}
      </section>
      <div className="overview-grid">
        <section className="panel chart-panel"><div className="chart-header"><h2>经营趋势</h2></div><p className="form-caption">暂无趋势数据</p></section>
        <section className="panel insight-panel"><div className="insight-header"><h2>经营提示</h2></div><p className="insight-content">暂无经营提示</p></section>
      </div>
      <section className="panel chart-panel"><div className="chart-header"><h2>分项对比</h2></div><p className="form-caption">暂无分项数据</p></section>
    </>;
  }

  if (store && (mode === 'library' || (mode === 'editor' && !editing))) {
    return <DashboardLibrary workspaceId={workspaceId} titleId={titleId} boards={boards} active={activeId} imports={imports} presetDatasetId={presetDatasetId}
      store={store}
      close={() => { setMode('view'); requestAnimationFrame(() => manageTrigger.current?.focus()); }}
      create={(name, copyPreset) => {
        setEditorId(onCreate(name, copyPreset ? activeBoard ? defaultPlan('revenue', 'day') : preset : undefined));
        setMode('editor');
      }}
      edit={openEditor} remove={onDelete} />;
  }

  if (store && editing) {
    return <main id={workspaceId} className="workspace dashboard-workspace">
      {editing.id === defaultBoard ? <section className="board-designer" aria-labelledby={titleId}>
        <header className="analysis-header board-designer-header">
          <div className="board-editor-source">
            <h1 id={titleId} ref={headingRef} tabIndex={-1}>{editing.name}</h1>
            <p>{store.name} · {missingDataset ? '订单文件不可用' : dataset.source.kind === 'import' ? dataset.source.filename : '演示数据'}</p>
          </div>
          <div className="board-card-actions">
            {canImport && <button ref={importButton} type="button" className="button button-primary" onClick={(event) => onImport(editing.id, event.currentTarget)}>
              <Upload size={15} aria-hidden="true" />导入订单
            </button>}
            <button type="button" className="text-button" onClick={closeDesigner}>返回智能看板</button>
          </div>
        </header>
        {!canImport && <p className="form-caption">导入经营订单前，请在经营概览中选择经营门店，或通过顶栏「店铺管理」新增店铺。</p>}
      </section> : <DashboardDesigner key={`${dataset.id}:${editing.id}`} draftKey={boardDraftKey(store.id, editing.id, dataset.id)}
        titleId={titleId} boardName={editing.name} dataset={dataset} context={context} rulesFor={rulesFor}
        preset={preset} initial={editing.plan} composerModels={composerModels} onSave={savePlan} importButton={importButton}
        close={closeDesigner} />}
    </main>;
  }

  return (
    <main id={workspaceId} className="workspace dashboard-workspace">
      <div className="dashboard-header">
        <div className="dashboard-heading">
          <h1 id={titleId} tabIndex={-1} ref={headingRef}>{activeBoard?.name ?? '经营概览'}</h1>
          {store && <p className="store-caption">{store.scope === 'demo' ? '演示数据' : '经营数据'}</p>}
        </div>
        {stores.length > 0 && <div className="board-store-picker">
          <OptionPicker label="选择门店" showLabel={false} value={store?.id ?? ''} summary={store?.name ?? '选择门店'}
            icon={<Store size={16} aria-hidden="true" />} onChange={onSelectStore}
            options={stores.map((item) => ({ value: item.id, label: item.name,
              description: [item.scope === 'demo' ? '演示数据' : '经营数据',
                stores.some((other) => other.id !== item.id && other.name === item.name && other.scope === item.scope) ? item.id.slice(0, 8) : undefined].filter(Boolean).join(' · '),
            }))} />
        </div>}
      </div>
      {store ? <>
      <div className="board-toolbar board-toolbar-sticky">
        <div className="board-management" role="group" aria-label="看板管理">
          <OptionPicker label="选择看板" showLabel={false} value={activeId}
            icon={<LayoutDashboard size={16} aria-hidden="true" />} onChange={(id) => { if (id !== activeId) onSelect(id); }}
            options={[{ value: defaultBoard, label: '默认预设' }, ...boards.map(({ id, name }) => ({ value: id, label: name }))]} />
          <button ref={manageTrigger} className="button button-outline" type="button" onClick={() => setMode('library')}>
            <Settings2 size={16} aria-hidden="true" />智能看板</button>
        </div>
        {!activeBoard?.plan?.data && !missingDataset && !noOrders && <DateControls dataset={dataset} context={context} period={period} pickPeriod={pickPeriod} />}
      </div>
      {activeBoard?.plan?.data ? <DataDashboard plan={activeBoard.plan} widgets={activeBoard.plan.data} />
        : (missingDataset || noOrders) && !activeBoard ? cleanEdition ? emptyPreset() : <section className="panel dashboard-empty" aria-labelledby="dashboard-empty-title">
        <h2 id="dashboard-empty-title">{missingDataset ? '订单文件不可用' : '这张看板暂无订单'}</h2>
        <p>{missingDataset && storageError ? '暂时无法读取本机订单。' : canImport ? '导入本店的 CSV 或 Excel 订单，即可查看营业额、订单量和客单价。' : '请选择经营门店查看订单。'}</p>
        {canImport && <button type="button" className="button button-primary" onClick={() => openEditor(activeId, true)}>
          前往看板编辑 <ArrowRight size={15} aria-hidden="true" />
        </button>}
      </section> : activeBoard && (missingDataset || noOrders || !activeBoard.plan) ? <section className="panel dashboard-empty">
        <h2>{activeBoard.name}</h2><p>进入编辑页导入数据并生成看板。</p>
        <button type="button" className="button button-primary" onClick={() => openEditor(activeId, true)}>前往看板编辑 <ArrowRight size={15} aria-hidden="true" /></button>
      </section> : <>
      {(filters.channel || filters.timeSlot || missing) && <div className="scope-strip" aria-label="当前统计条件">
        {filters.channel && <span className="scope-filter">{filters.channel}</span>}
        {filters.timeSlot && <span className="scope-filter">{slotLabel(filters.timeSlot, context.rules)}</span>}
        {missing && <span className="coverage-warning" role="status"><Info size={14} aria-hidden="true" />{missing}</span>}
      </div>}

      {activeBoard?.plan ? <GeneratedDashboard plan={activeBoard.plan} dataset={dataset} context={context} summary={summary} onAnalyze={onAnalyze} /> : <>
      <section className="metric-grid" aria-label="经营指标">
        {metricKeys.map((key) => {
          const current = summary.current[key];
          const previous = summary.previous[key];
          return <article className={`metric-card${key === metric ? ' metric-card-current' : ''}`} key={key}>
            <h2><button type="button" className="metric-select text-button" aria-pressed={key === metric} onClick={() => pickMetric(key)}>{metrics[key]}</button></h2>
            <div className="metric-value">{formatMetric(key, current)}{current !== null && key !== 'revenue' && <span className="metric-unit">{key === 'orders' ? '单' : '元/单'}</span>}</div>
            <div className="metric-foot">
              <div className="metric-comparison">
                <Delta value={comparable ? percentChange(current, previous) : null} label={!comparable ? '覆盖不足' : previous === 0 ? '基数为 0' : undefined} />
                <span className="comparison-word">较上期 {formatDifference(key, current, previous, comparable)}</span>
              </div>
              <button type="button" className="text-button metric-action" aria-label={`分析${metrics[key]}变化原因`} onClick={() => onAnalyze({ ...context, metric: key })}>分析原因 <ArrowRight size={15} aria-hidden="true" /></button>
            </div>
          </article>;
        })}
      </section>

      <div className="overview-grid">
        <section className="panel chart-panel" aria-labelledby="trend-heading">
          <div className="chart-header">
            <h2 id="trend-heading">经营趋势</h2>
            <div className="segmented" role="group" aria-label="趋势指标">
              {metricKeys.map((key) => <button type="button" key={key} aria-pressed={key === metric} onClick={() => pickMetric(key)}>{metrics[key]}</button>)}
            </div>
          </div>
          <div className="chart-meta">
            <ChartLegend />
            <button type="button" className="text-button chart-data-toggle" aria-controls="trend-visual" onClick={() => setShowTable(!showTable)}>
              {showTable ? '返回趋势图' : '数据表'}
            </button>
          </div>
          <div id="trend-visual">{showTable ? <TrendTable metric={metric} daily={summary.daily} /> : <TrendChart metric={metric} daily={summary.daily} />}</div>
        </section>

        {insight && <section className="panel insight-panel" aria-labelledby="insight-heading">
          <div className="insight-header"><h2 id="insight-heading">经营提示</h2></div>
          <div className="insight-content">
            <h3>{insight.title}</h3>
            <p>{insight.body}</p>
            {series && <figure className="mini-comparison">
              <figcaption>{series.label}</figcaption>
              {(['current', 'previous'] as const).map((key) => <div className={`comparison-row${key === 'previous' ? ' comparison-past' : ''}`} key={key}>
                <span>{key === 'current' ? '本期' : '对比期'}</span>
                <span className="comparison-bar" aria-hidden="true"><span style={{ width: `${series[key] / scale * 100}%` }} /></span>
                <strong>{series[key]}{series.unit === '单' ? ' 单' : '%'}</strong>
              </div>)}
            </figure>}
          </div>
          <button type="button" className="button button-primary insight-action" onClick={() => onAnalyze({ ...context, metric: 'revenue' })}>分析营业额变化 <ArrowRight size={17} aria-hidden="true" /></button>
        </section>}
      </div>

      <Breakdown dataset={dataset} context={context} summary={summary} dimension={dimension} available={available} pickDimension={pickDimension} />
      </>}

      <div className="dashboard-footer">
        <p><Info size={15} aria-hidden="true" />{dataset.source.kind === 'demo' ? '数据来自本地模拟经营记录' : '只统计当前版本中确认完整的日期'}</p>
        <details className="data-method">
          <summary>指标口径 <ChevronDown size={14} aria-hidden="true" /></summary>
          <p>{metricKeys.map((key) => `${metricDefinitions[key].label}：${metricDefinitions[key].definition}`).join(' ')}</p>
        </details>
      </div></>}</> : cleanEdition ? emptyPreset() : <p role="status">{storeError ? '无法读取门店，请重试。' : '请选择一家门店查看经营数据。'}</p>}
    </main>
  );
}
