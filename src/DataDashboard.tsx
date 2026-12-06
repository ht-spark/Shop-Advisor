import { useState } from 'react';
import { DataChart } from './DashboardCharts';
import { formatDataValue, type BoardTheme, type DashboardPlan, type DataWidget } from './dashboardPlan';

export function DataDashboard({ plan, widgets }: { plan: DashboardPlan; widgets: DataWidget[] }) {
  const theme = plan.theme ?? 'warm';
  return <div className="generated-board" aria-label={plan.title} data-board-theme={theme} data-board-density={plan.density ?? 'comfortable'}>
    {widgets.map((widget, index) => <DataCard key={`${index}-${widget.kind}-${widget.title}`} widget={widget} theme={theme} numberFormat={plan.numberFormat} />)}
  </div>;
}

function DataCard({ widget, theme, numberFormat }: { widget: DataWidget; theme: BoardTheme; numberFormat?: DashboardPlan['numberFormat'] }) {
  const [showTable, setShowTable] = useState(false);
  const { kind, width, title, file, sheet, rows, columns, totalRows } = widget;
  const source = <p className="form-caption">{file} · {sheet}</p>;
  if (kind === 'metric') return <section className="generated-widget panel metric-card" data-width={width}>
    <h2>{title}</h2><div className="metric-value">{formatDataValue(rows[0][0], numberFormat)}</div>{source}
  </section>;
  return <section className="generated-widget panel chart-panel" data-width={width}>
    <div className="chart-header"><h2>{title}</h2>
      {kind !== 'table' && <button type="button" className="text-button chart-data-toggle" aria-pressed={showTable}
        onClick={() => setShowTable(!showTable)}>{showTable ? '图表' : '数据表'}</button>}</div>
    {source}
    {kind === 'table' || showTable ? <div className="trend-table-scroll table-scroll" tabIndex={0} role="region" aria-label={title}>
      <table className="result-table">
        <thead><tr>{columns.map((column, index) => <th scope="col" key={index}>{column}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, index) => <td key={index}>
          {formatDataValue(cell, index === 0 && kind !== 'table' ? undefined : numberFormat)}
        </td>)}</tr>)}</tbody>
      </table>
    </div> : <DataChart widget={widget} theme={theme} numberFormat={numberFormat} />}
    {totalRows > rows.length && <p className="form-caption">显示 {rows.length} 条，共 {totalRows} 条。</p>}
  </section>;
}
