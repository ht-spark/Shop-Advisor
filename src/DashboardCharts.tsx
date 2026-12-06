import { Component, lazy, Suspense, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { formatDate, formatMetric, metrics, type Metric, type Summary } from './orders';

const TrendPlot = lazy(() => import('./TrendChart').then(({ TrendChart }) => ({ default: TrendChart })));
const ComparisonPlot = lazy(() => import('./TrendChart').then(({ BreakdownChart }) => ({ default: BreakdownChart })));
const ChannelPlot = lazy(() => import('./TrendChart').then(({ ChannelTrendPlot }) => ({ default: ChannelTrendPlot })));
const DataPlot = lazy(() => import('./TrendChart').then(({ DataPlot }) => ({ default: DataPlot })));

function ChartPlaceholder({ kind, children }: { kind: string; children: ReactNode }) {
  return <div className={`${kind} chart-placeholder`} role="status">{children}</div>;
}

class ChartBoundary extends Component<{ kind: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (!this.state.failed) return this.props.children;
    return <ChartPlaceholder kind={this.props.kind}>图表暂时无法加载。可以查看数据表，或刷新页面后重试。</ChartPlaceholder>;
  }
}

function ChartSlot({ kind, children }: { kind: string; children: ReactNode }) {
  const anchor = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const node = anchor.current;
    if (!node || visible) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      setVisible(true);
      observer.disconnect();
    }, { rootMargin: '96px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);

  const placeholder = <ChartPlaceholder kind={kind}>{visible ? '正在加载图表…' : null}</ChartPlaceholder>;
  return <div ref={anchor} className="chart-slot">
    {visible ? <ChartBoundary kind={kind}><Suspense fallback={placeholder}>{children}</Suspense></ChartBoundary> : placeholder}
  </div>;
}

export function TrendChart(props: ComponentProps<typeof TrendPlot>) {
  return <ChartSlot kind="trend-chart"><TrendPlot {...props} /></ChartSlot>;
}

export function BreakdownChart(props: ComponentProps<typeof ComparisonPlot>) {
  return <ChartSlot kind="breakdown-chart"><ComparisonPlot {...props} /></ChartSlot>;
}

export function DataChart(props: ComponentProps<typeof DataPlot>) {
  return <ChartSlot kind="trend-chart"><DataPlot {...props} /></ChartSlot>;
}

export function ChannelTrend({ dates, series, metric, showTable, ...plot }: Omit<ComponentProps<typeof ChannelPlot>, 'label'> & { showTable: boolean }) {
  const label = `本期各渠道${metrics[metric]}`;
  if (showTable) return <div className="trend-table-scroll table-scroll" tabIndex={0} role="region" aria-label={`${label}每日数据`}>
    <table className="result-table">
      <thead><tr><th scope="col">日期</th>{series.map(({ channel }) => <th scope="col" key={channel}>{channel}</th>)}</tr></thead>
      <tbody>{dates.map((date, index) => <tr key={date}>
        <th scope="row">{formatDate(date, true)}</th>
        {series.map(({ channel, values }) => <td key={channel}>{formatMetric(metric, values[index], true)}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
  return <>
    <div className="chart-meta board-channel-legend"><span>本期</span>{series.map(({ channel }, index) => <span key={channel} data-series={index}>
      <i aria-hidden="true" />{channel}
    </span>)}</div>
    <ChartSlot kind="trend-chart"><ChannelPlot {...plot} dates={dates} series={series} metric={metric} label={label} /></ChartSlot>
  </>;
}

export function TrendTable({ metric, daily }: { metric: Metric; daily: Summary['daily'] }) {
  return <div className="trend-table-scroll table-scroll" tabIndex={0} role="region" aria-label={`${metrics[metric]}每日数据`}>
    <table className="result-table">
      <thead><tr><th scope="col">本期日期</th><th scope="col">本期</th><th scope="col">对比期日期</th><th scope="col">对比期</th></tr></thead>
      <tbody>{daily.current.map((day, index) => (
        <tr key={day.date}>
          <th scope="row">{formatDate(day.date, true)}</th><td>{formatMetric(metric, day[metric], true)}</td>
          <td>{formatDate(daily.previous[index].date, true)}</td><td>{formatMetric(metric, daily.previous[index][metric], true)}</td>
        </tr>
      ))}</tbody>
    </table>
  </div>;
}
