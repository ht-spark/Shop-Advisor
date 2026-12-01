import { useId, useState, type KeyboardEvent } from 'react';
import { BreakdownResults } from './Breakdown';
import type { BoardComparisonTab, BoardTheme, BoardWidget } from './dashboardPlan';
import { dimensionKeys, dimensions, metrics, type DetailRow, type Dimension, type Metric, type Summary } from './orders';

const defaultTabs: BoardComparisonTab[] = dimensionKeys.map((dimension) => ({ dimension }));

export function BoardComparison({ widget, metric, available, summary, theme, rowsFor }: {
  widget: BoardWidget; metric: Metric; available: Dimension[]; summary: Summary; theme: BoardTheme;
  rowsFor: (dimension: Dimension, metric: Metric) => DetailRow[];
}) {
  const id = useId();
  const [preferred, setPreferred] = useState(widget.dimension);
  const requested = widget.tabs ?? defaultTabs;
  const enabled = requested.filter(({ dimension }) => available.includes(dimension));
  const unavailable = requested.filter(({ dimension }) => !available.includes(dimension));
  const selected = enabled.find(({ dimension }) => dimension === preferred) ?? enabled[0];
  const active = selected?.dimension;
  const measure = selected?.metric ?? metric;
  const rows = active && rowsFor(active, measure);
  const tabId = (dimension: Dimension) => `${id}-tab-${dimension}`;
  const panelId = (dimension: Dimension) => `${id}-panel-${dimension}`;
  const title = widget.title ?? '分项对比';

  function move(event: KeyboardEvent<HTMLDivElement>) {
    const index = enabled.findIndex(({ dimension }) => tabId(dimension) === (event.target as HTMLElement).id);
    if (index < 0) return;
    const last = enabled.length - 1;
    const next = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const { dimension } = enabled[next];
    setPreferred(dimension);
    document.getElementById(tabId(dimension))?.focus();
  }

  return <section className="generated-widget panel chart-panel" data-width={widget.width} aria-labelledby={`${id}-title`}>
    <header className="chart-header board-comparison-header">
      <div>
        <h2 id={`${id}-title`}>{title}</h2>
        {active && <p className="section-caption">{active === 'day' ? '按日' : `按${dimensions[active]}`}{metrics[measure]}</p>}
      </div>
      {enabled.length > 1 && <div className="segmented board-comparison-tabs" role="tablist" aria-label={`${title}维度`} onKeyDown={move}>
        {enabled.map(({ dimension }) => <button key={dimension} type="button" role="tab" id={tabId(dimension)}
          aria-selected={active === dimension} aria-controls={panelId(dimension)} tabIndex={active === dimension ? 0 : -1}
          onClick={() => setPreferred(dimension)}>{dimensions[dimension]}</button>)}
      </div>}
    </header>
    {unavailable.length > 0 && widget.tabs && <p className="board-comparison-notice">当前订单缺少{unavailable.map(({ dimension }) => dimensions[dimension]).join('、')}数据。</p>}
    {enabled.length > 1 && enabled.filter(({ dimension }) => dimension !== active).map(({ dimension }) =>
      <div key={dimension} hidden role="tabpanel" id={panelId(dimension)} aria-labelledby={tabId(dimension)} />)}
    {active && <div key="active" role={enabled.length > 1 ? 'tabpanel' : undefined} id={panelId(active)}
      aria-labelledby={enabled.length > 1 ? tabId(active) : undefined} tabIndex={enabled.length > 1 ? 0 : undefined}>
      {rows && rows.length > 0 ? <BreakdownResults rows={rows} metric={measure} dimension={active} summary={summary}
        horizontal={widget.chartStyle === 'horizontal'} theme={theme} /> :
        <p className="board-comparison-notice">当前范围没有可展示的分项。</p>}
    </div>}
  </section>;
}
