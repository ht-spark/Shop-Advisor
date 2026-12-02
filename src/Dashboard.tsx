import { ArrowRight, ChevronDown, Info, LayoutDashboard, Settings2, Store, Upload } from 'lucide-react';
import { useRef, useState, type ComponentProps, type Ref } from 'react';
import { Breakdown, ChartLegend } from './Breakdown';
import { dashboardInsight } from './demo';
import { datasetOptions, formatDifference, formatMetric, incompleteNotice, isComparable, metricDefinitions, metricKeys, metrics, percentChange, slotLabel, type Context, type Dataset, type Dimension, type Metric, type Period, type Summary } from './orders';
import { Delta } from './ui';
import { TrendChart, TrendTable } from './TrendChart';
import { DateControls } from './WorkspaceControls';
import { DashboardDesigner } from './DashboardDesigner';
import { GeneratedDashboard } from './GeneratedDashboard';
import { defaultPlan, planContext, planPeriod, validatePlanOptions, type DashboardPlan } from './dashboardPlan';
import { OptionPicker } from './OptionPicker';
import type { ComposerModels } from './ComposerModels';
import { defaultBoard, type SavedBoard } from './boardLibrary';
import { DashboardLibrary } from './DashboardLibrary';

type Props = {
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

export default function Dashboard({ summary, headingRef, pickMetric, onAnalyze, period, pickPeriod, composerModels, rulesFor,
  dataset, context, dimension, available, pickDimension, onImport, boards, activeBoard, imports, presetDatasetId,
  missingDataset, storageError, onSelect, onCreate, onDelete, onSave }: Props) {
  const [showTable, setShowTable] = useState(false);
  const [mode, setMode] = useState<'view' | 'library' | 'editor'>('view');
  const [editorId, setEditorId] = useState<string>();
  const [hasUnsavedEdits, setHasUnsavedEdits] = useState(false);
  const manageTrigger = useRef<HTMLButtonElement>(null);
  const activeId = activeBoard?.id ?? defaultBoard;
  const editing = mode === 'editor' && editorId === activeId
    ? activeBoard ?? { id: defaultBoard, name: '默认预设', datasetId: presetDatasetId }
    : undefined;
  const preset = defaultPlan(context.metric, dimension);
  const { metric, filters } = context;
  const comparable = isComparable(summary);
  const missing = incompleteNotice(summary);
  const insight = mode === 'view' && !activeBoard && !missingDataset ? dashboardInsight(dataset, context, summary) : undefined;
  const series = insight?.series;
  const scale = series ? Math.max(series.current, series.previous, 1) : 1;

  function closeDesigner() {
    setHasUnsavedEdits(false);
    setMode('library');
  }

  function canDiscardDraft() {
    return !hasUnsavedEdits || window.confirm('当前修改尚未保存。要放弃修改吗？');
  }

  function openEditor(id: string) {
    onSelect(id);
    setEditorId(id);
    setMode('editor');
  }

  function savePlan(plan: DashboardPlan) {
    if (!activeBoard || !editing) return '找不到要保存的看板。';
    try {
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

  if (mode === 'library' || (mode === 'editor' && !editing)) {
    return <DashboardLibrary boards={boards} active={activeId} imports={imports} presetDatasetId={presetDatasetId}
      close={() => { setMode('view'); requestAnimationFrame(() => manageTrigger.current?.focus()); }}
      create={(name, copyPreset) => {
        setEditorId(onCreate(name, copyPreset ? activeBoard ? defaultPlan('revenue', 'day') : preset : undefined));
        setMode('editor');
      }}
      edit={openEditor} remove={onDelete} />;
  }

  if (editing) {
    return <main id="workspace" className="workspace dashboard-workspace">
      {editing.id === defaultBoard || missingDataset ? <section className="board-designer" aria-labelledby="page-title">
        <header className="analysis-header board-designer-header">
          <div className="board-editor-source">
            <h1 id="page-title" ref={headingRef} tabIndex={-1}>{editing.name}</h1>
            <p>{missingDataset ? '找不到这张看板的订单文件，请重新导入。' : dataset.source.kind === 'import' ? dataset.source.filename : '演示数据'}</p>
          </div>
          <div className="board-card-actions">
            <button type="button" className="button button-outline" onClick={(event) => onImport(editing.id, event.currentTarget)}>
              <Upload size={15} aria-hidden="true" />导入文件
            </button>
            <button type="button" className="text-button" onClick={closeDesigner}>返回智能看板</button>
          </div>
        </header>
      </section> : <DashboardDesigner key={`${dataset.id}:${editing.id}`} boardName={editing.name} dataset={dataset} context={context} rulesFor={rulesFor}
        preset={preset} initial={editing.plan} composerModels={composerModels} onSave={savePlan} onUnsavedChange={setHasUnsavedEdits}
        onImport={(trigger) => { if (canDiscardDraft()) onImport(editing.id, trigger); }}
        close={() => { if (canDiscardDraft()) closeDesigner(); }} />}
    </main>;
  }

  return (
    <main id="workspace" className="workspace dashboard-workspace">
      <div className="dashboard-header">
        <div className="dashboard-heading">
          <h1 id="page-title" tabIndex={-1} ref={headingRef}>{activeBoard?.name ?? '经营概览'}</h1>
          {!missingDataset && <p className="store-caption"><Store size={16} aria-hidden="true" />{context.storeName}</p>}
        </div>
      </div>
      <div className="board-toolbar board-toolbar-sticky">
        <div className="board-management" role="group" aria-label="看板管理">
          <OptionPicker label="选择看板" showLabel={false} value={activeId}
            icon={<LayoutDashboard size={16} aria-hidden="true" />} onChange={(id) => { if (id !== activeId) onSelect(id); }}
            options={[{ value: defaultBoard, label: '默认预设' }, ...boards.map(({ id, name }) => ({ value: id, label: name }))]} />
          <button ref={manageTrigger} className="button button-primary" type="button" onClick={() => setMode('library')}>
            <Settings2 size={16} aria-hidden="true" />智能看板</button>
        </div>
        {!missingDataset && <DateControls dataset={dataset} context={context} period={period} pickPeriod={pickPeriod} />}
      </div>
      {missingDataset ? <p role="status">{storageError ? '无法读取本机订单。' : '找不到这张看板的订单文件。'}请在智能看板中编辑当前看板并重新导入。</p> :
        activeBoard && !activeBoard.plan ? <p role="status">这张看板还没有图表，可在智能看板中编辑。</p> : <>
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
            <button type="button" className="text-button chart-data-toggle" aria-pressed={showTable} aria-controls="trend-visual" onClick={() => setShowTable(!showTable)}>数据表</button>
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
      </div></>}
    </main>
  );
}
