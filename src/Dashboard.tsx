import { ArrowRight, ChevronDown, Info, Store } from 'lucide-react';
import { useState, type Ref } from 'react';
import { Breakdown, ChartLegend } from './Breakdown';
import { dashboardInsight } from './demo';
import { formatDifference, formatMetric, incompleteNotice, isComparable, metricDefinitions, metricKeys, metrics, percentChange, slotLabel, type Metric, type Summary } from './orders';
import { Delta } from './ui';
import { TrendChart, TrendTable } from './TrendChart';
import { DateControls, WorkspaceControls, type ControlsProps } from './WorkspaceControls';

type Props = ControlsProps & { summary: Summary; headingRef: Ref<HTMLHeadingElement>; pickMetric: (metric: Metric) => void; onAnalyze: (metric: Metric) => void };

export default function Dashboard({ summary, headingRef, pickMetric, onAnalyze, period, pickPeriod, ...controls }: Props) {
  const { dataset, context, dimension, available, pickDimension } = controls;
  const [showTable, setShowTable] = useState(false);
  const { metric, filters } = context;
  const comparable = isComparable(summary);
  const missing = incompleteNotice(summary);
  const insight = dashboardInsight(dataset, context, summary);
  const series = insight.series;
  const scale = series ? Math.max(series.current, series.previous, 1) : 1;

  return (
    <main id="workspace" className="workspace dashboard-workspace">
      <div className="dashboard-header">
        <div className="dashboard-heading">
          <h1 id="page-title" tabIndex={-1} ref={headingRef}>经营概览</h1>
          <p className="store-caption"><Store size={16} aria-hidden="true" />{context.storeName}</p>
        </div>
        <DateControls dataset={dataset} context={context} period={period} pickPeriod={pickPeriod} />
      </div>
      <WorkspaceControls {...controls} rules={context.rules} />

      {(filters.channel || filters.timeSlot || missing) && <div className="scope-strip" aria-label="当前统计条件">
        {filters.channel && <span className="scope-filter">{filters.channel}</span>}
        {filters.timeSlot && <span className="scope-filter">{slotLabel(filters.timeSlot, context.rules)}</span>}
        {missing && <span className="coverage-warning" role="status"><Info size={14} aria-hidden="true" />{missing}</span>}
      </div>}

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
              <button type="button" className="text-button metric-action" aria-label={`分析${metrics[key]}变化原因`} onClick={() => onAnalyze(key)}>分析原因 <ArrowRight size={15} aria-hidden="true" /></button>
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

        <section className="panel insight-panel" aria-labelledby="insight-heading">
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
          <button type="button" className="button button-primary insight-action" onClick={() => onAnalyze('revenue')}>分析营业额变化 <ArrowRight size={17} aria-hidden="true" /></button>
        </section>
      </div>

      <Breakdown dataset={dataset} context={context} summary={summary} dimension={dimension} available={available} pickDimension={pickDimension} />

      <div className="dashboard-footer">
        <p><Info size={15} aria-hidden="true" />{dataset.source.kind === 'demo' ? '数据来自本地模拟经营记录' : '只统计当前版本中确认完整的日期'}</p>
        <details className="data-method">
          <summary>指标口径 <ChevronDown size={14} aria-hidden="true" /></summary>
          <p>{metricKeys.map((key) => `${metricDefinitions[key].label}：${metricDefinitions[key].definition}`).join(' ')}</p>
        </details>
      </div>
    </main>
  );
}
