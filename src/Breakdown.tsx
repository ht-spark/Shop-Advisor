import { ArrowDown, ArrowDownUp, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { dimensions, formatDifference, formatMetric, incompleteNotice, isComparable, metrics, percentChange, queryBreakdown, trendLabel, type Context, type Dataset, type DetailRow, type Dimension, type Metric, type Summary } from './orders';
import { BreakdownChart } from './TrendChart';

const columns = { label: '分项', current: '本期', previous: '对比期', difference: '差值', change: '变化率' } as const;
type Column = keyof typeof columns;

export function ChartLegend({ bars = false }: { bars?: boolean }) {
  return <div className={`chart-legend${bars ? ' chart-legend-bars' : ''}`} aria-hidden="true">
    <span><i className="legend-line" />本期</span><span><i className="legend-line legend-previous" />对比期</span>
  </div>;
}

function DetailTable({ rows, metric, comparable, product }: { rows: DetailRow[]; metric: Metric; comparable: boolean; product: boolean }) {
  const [sort, setSort] = useState<{ column: Column; descending: boolean } | null>(null);

  function value(row: DetailRow, col: Column) {
    if (col === 'difference') return comparable && row.current !== null && row.previous !== null ? row.current - row.previous : null;
    if (col === 'change') return comparable ? percentChange(row.current, row.previous) : null;
    return row[col];
  }

  const ordered = sort ? [...rows].sort((a, b) => {
    const left = value(a, sort.column);
    const right = value(b, sort.column);
    if (left === null) return right === null ? 0 : 1;
    if (right === null) return -1;
    const compare = typeof left === 'string' && typeof right === 'string' ? left.localeCompare(right, 'zh-CN', { numeric: true }) : Number(left) - Number(right);
    return sort.descending ? -compare : compare;
  }) : rows;

  return <div className="table-scroll breakdown-table" tabIndex={0} role="region" aria-label="明细数据表">
    <table className="result-table">
      <thead><tr>{(Object.entries(columns) as [Column, string][]).map(([column, name]) => {
        const active = sort?.column === column;
        const Icon = !active ? ArrowDownUp : sort.descending ? ArrowDown : ArrowUp;
        return <th key={column} scope="col" aria-sort={active ? sort.descending ? 'descending' : 'ascending' : undefined}>
          <button className="text-button table-sort" type="button" onClick={() => setSort({ column, descending: active ? !sort.descending : column !== 'label' })}>{name}<Icon size={13} aria-hidden="true" /></button>
        </th>;
      })}</tr></thead>
      <tbody>{ordered.map((row) => <tr key={row.label}>
        <th scope="row">{row.label}</th>
        <td>{formatMetric(metric, row.current, true)}{product && <span className="table-share">{row.currentShare == null ? '—' : `${row.currentShare.toFixed(1)}%`}</span>}</td>
        <td>{formatMetric(metric, row.previous, true)}{product && <span className="table-share">{row.previousShare == null ? '—' : `${row.previousShare.toFixed(1)}%`}</span>}</td>
        <td>{formatDifference(metric, row.current, row.previous, comparable)}</td>
        <td>{!comparable || row.current === null || row.previous === null ? '—' : row.previous === 0 ? '基数为 0' : trendLabel(percentChange(row.current, row.previous))}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export function Breakdown({ dataset, context, summary, dimension, available, pickDimension }: {
  dataset: Dataset; context: Context; summary: Summary; dimension: Dimension; available: Dimension[]; pickDimension: (dimension: Dimension) => void;
}) {
  const measure: Metric = dimension === 'day' ? context.metric : 'orders';
  const rows = queryBreakdown(dataset, context, summary, dimension, measure);
  return <section className="panel breakdown-panel" aria-labelledby="breakdown-heading">
    <div className="chart-header breakdown-header">
      <div><h2 id="breakdown-heading">分项对比</h2><p className="section-caption">{dimension === 'product_mix' ? '按订单类型查看数量与占比' : `${dimensions[dimension]}${metrics[measure]}`}</p></div>
      <div className="segmented" role="group" aria-label="分项对比维度">
        {available.map((key) => <button type="button" key={key} aria-pressed={key === dimension} onClick={() => pickDimension(key)}>{dimensions[key]}</button>)}
      </div>
    </div>
    <div className="breakdown-meta"><ChartLegend bars />{!isComparable(summary) && <span>{incompleteNotice(summary)}</span>}</div>
    <BreakdownChart rows={rows} metric={measure} />
    <div className="breakdown-details"><h3>明细数据</h3><DetailTable key={dimension} rows={rows} metric={measure} comparable={isComparable(summary)} product={dimension === 'product_mix'} /></div>
  </section>;
}
