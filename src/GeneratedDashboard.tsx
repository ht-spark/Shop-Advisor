import { memo, useMemo, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { ChartLegend, DetailTable } from './Breakdown';
import { BoardComparison } from './BoardComparison';
import { boardMetrics, type BoardTheme, type BoardWidget, type DashboardPlan } from './dashboardPlan';
import { dashboardInsight } from './demo';
import { datasetOptions, dimensions, formatDifference, formatMetric, isComparable, percentChange, queryBreakdown, queryMetrics, type Context, type Dataset, type DetailRow, type Dimension, type Metric, type Summary } from './orders';
import { BreakdownChart, ChannelTrend, TrendChart, TrendTable } from './DashboardCharts';
import { Delta } from './ui';

type BoardData = {
  options: ReturnType<typeof datasetOptions>;
  dates: string[];
  rowsFor: (dimension: Dimension, metric: Metric) => DetailRow[];
  channelSummary: (channel: string) => Summary;
};

export const GeneratedDashboard = memo(function GeneratedDashboard({ plan, dataset, context, summary, onAnalyze }: {
  plan: DashboardPlan; dataset: Dataset; context: Context; summary: Summary; onAnalyze?: (context: Context) => void;
}) {
  const theme = plan.theme ?? 'warm';
  const data = useMemo<BoardData>(() => {
    const options = datasetOptions(dataset, context);
    const breakdowns = new Map<string, DetailRow[]>();
    const channelSummaries = new Map<string, Summary>();
    return {
      options,
      dates: summary.daily.current.map(({ date }) => date),
      rowsFor(dimension: Dimension, metric: Metric) {
        const key = `${dimension}:${metric}`;
        const rows = breakdowns.get(key) ?? queryBreakdown(dataset, context, summary, dimension, metric, options);
        breakdowns.set(key, rows);
        return rows;
      },
      channelSummary(channel: string) {
        const stats = channelSummaries.get(channel) ?? queryMetrics(dataset, { ...context, filters: { ...context.filters, channel } });
        channelSummaries.set(channel, stats);
        return stats;
      },
    };
  }, [dataset, context, summary]);
  return <div className="generated-board" aria-label={plan.title} data-board-theme={theme} data-board-density={plan.density ?? 'comfortable'}>
    {plan.widgets.map((widget, index) => widget.kind === 'comparison' && widget.metric !== 'bundle_share' ?
      <BoardComparison key={`${index}-comparison-${widget.dimension}`} widget={widget} metric={widget.metric} available={data.options.dimensions}
        summary={summary} theme={theme} rowsFor={data.rowsFor} /> :
      <GeneratedWidget key={`${index}-${widget.kind}-${widget.metric}-${widget.dimension}-${widget.channels?.join('|')}`}
        widget={widget} dataset={dataset} context={context} summary={summary} theme={theme} onAnalyze={onAnalyze}
        data={data} />)}
  </div>;
});

const GeneratedWidget = memo(function GeneratedWidget({ widget, dataset, context, summary, theme, data, onAnalyze }: {
  widget: BoardWidget; dataset: Dataset; context: Context; summary: Summary; theme: BoardTheme;
  data: BoardData; onAnalyze?: (context: Context) => void;
}) {
  const { width, dimension, kind, metric, channels, chartStyle } = widget;
  const metricLabel = boardMetrics[metric];
  const [showData, setShowData] = useState(false);
  const breakdown = metric === 'bundle_share' ? 'product_mix' : dimension;
  const rows = breakdown ? data.rowsFor(breakdown, metric === 'bundle_share' ? 'orders' : metric) : [];
  const comparable = isComparable(summary);
  const [current, previous] = metric === 'bundle_share' ? [rows[0]?.currentShare ?? null, rows[0]?.previousShare ?? null] : [summary.current[metric], summary.previous[metric]];

  if (kind === 'metric') {
    const figure = metric === 'bundle_share' ? current === null ? '—' : `${current.toFixed(1)}%` : formatMetric(metric, current);
    const shareChange = comparable && current !== null && previous !== null ? current - previous : null;
    return <section className="generated-widget panel metric-card" data-width={width}>
      <h2>{widget.title ?? metricLabel}</h2><div className="metric-value">{figure}
        {current !== null && (metric === 'orders' || metric === 'ticket') && <span className="metric-unit">{metric === 'orders' ? '单' : '元/单'}</span>}</div>
      <div className="metric-foot">
        <div className="metric-comparison">
          {metric === 'bundle_share' ? <span className="comparison-word">{!rows.length ? '缺少完整订单类型数据' : shareChange === null ? '暂无可比占比' : `较上期 ${shareChange > 0 ? '+' : ''}${shareChange.toFixed(1)} 个百分点`}</span>
            : <><Delta value={comparable ? percentChange(current, previous) : null} label={!comparable ? '覆盖不足' : previous === 0 ? '基数为 0' : undefined} />
              <span className="comparison-word">较上期 {formatDifference(metric, current, previous, comparable)}</span></>}
        </div>
        {onAnalyze && metric !== 'bundle_share' && <button type="button" className="text-button metric-action" aria-label={`分析${metricLabel}变化原因`}
          onClick={() => onAnalyze({ ...context, metric })}>分析原因 <ArrowRight size={14} aria-hidden="true" /></button>}
      </div>
    </section>;
  }

  if (kind === 'insight') {
    const insight = dashboardInsight(dataset, context, summary);
    return <section className="generated-widget panel chart-panel" data-width={width}>
      <h2>{widget.title ?? '经营提示'}</h2><div className="generated-insight"><h3>{insight.title}</h3><p>{insight.body}</p></div>
    </section>;
  }
  if (metric === 'bundle_share') return null;
  if (kind === 'trend') {
    if (channels) return <ChannelTrendWidget widget={widget} data={data} metric={metric} channels={channels} theme={theme} />;
    return <section className="generated-widget panel chart-panel" data-width={width}>
      <div className="chart-header"><h2>{widget.title ?? `${metricLabel}趋势`}</h2><button type="button" className="text-button chart-data-toggle"
        aria-pressed={showData} onClick={() => setShowData(!showData)}>{showData ? '趋势图' : '数据表'}</button></div>
      <div className="chart-meta"><ChartLegend /></div>
      {showData ? <TrendTable metric={metric} daily={summary.daily} /> : <TrendChart metric={metric} daily={summary.daily} area={chartStyle === 'area'} theme={theme} />}
    </section>;
  }
  const group = dimension === 'day' ? '每日' : dimension ? `按${dimensions[dimension]}` : '';
  const table = <DetailTable rows={rows} metric={metric} comparable={comparable} product={dimension === 'product_mix'} />;
  return <section className="generated-widget panel chart-panel" data-width={width}>
    <div className="chart-header"><h2>{widget.title ?? `${group}${metricLabel}${kind === 'table' ? '明细' : '对比'}`}</h2>
      {kind === 'bar' && rows.length > 0 && <button type="button" className="text-button chart-data-toggle" aria-pressed={showData}
        onClick={() => setShowData(!showData)}>{showData ? '图表' : '数据表'}</button>}</div>
    {!rows.length ? <p className="generated-insight">当前范围缺少完整的{dimension && dimensions[dimension]}数据。</p> :
      kind === 'table' || showData ? table : <><div className="chart-meta"><ChartLegend bars /></div>
        <BreakdownChart rows={rows} metric={metric} horizontal={chartStyle === 'horizontal'} theme={theme} /></>}
  </section>;
});

function ChannelTrendWidget({ widget, data, metric, channels, theme }: {
  widget: BoardWidget; data: BoardData; metric: Metric; channels: string[]; theme: BoardTheme;
}) {
  const [showTable, setShowTable] = useState(false);
  const { series, missing } = useMemo(() => {
    const available = new Set(data.options.channels);
    return {
      series: channels.filter((channel) => available.has(channel)).map((channel) => ({
        channel, values: data.channelSummary(channel).daily.current.map((day) => day[metric]),
      })),
      missing: channels.filter((channel) => !available.has(channel)),
    };
  }, [data, channels, metric]);

  return <section className="generated-widget panel chart-panel" data-width={widget.width}>
    <div className="chart-header">
      <h2>{widget.title ?? `各渠道${boardMetrics[metric]}趋势`}</h2>
      {series.length > 0 && <button type="button" className="text-button chart-data-toggle" aria-pressed={showTable} onClick={() => setShowTable(!showTable)}>
        {showTable ? '趋势图' : '数据表'}
      </button>}
    </div>
    {missing.length > 0 && <p className="generated-insight">当前范围缺少「{missing.join('、')}」的完整渠道数据。</p>}
    {series.length > 0 && <ChannelTrend dates={data.dates} series={series} metric={metric} showTable={showTable} area={widget.chartStyle === 'area'} theme={theme} />}
  </section>;
}
