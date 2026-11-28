import { useEffect, useRef } from 'react';
import { init, use, type ComposeOption, type EChartsType } from 'echarts/core';
import { BarChart, LineChart, type BarSeriesOption, type LineSeriesOption } from 'echarts/charts';
import { GridComponent, TooltipComponent, type GridComponentOption, type TooltipComponentOption } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { formatDate, formatMetric, metrics, type DetailRow, type Metric, type Summary } from './orders';

use([LineChart, BarChart, GridComponent, TooltipComponent, CanvasRenderer]);
type ChartOptions = ComposeOption<BarSeriesOption | LineSeriesOption | GridComponentOption | TooltipComponentOption>;
type Daily = Summary['daily'];

const compactNumber = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });

function axisValue(metric: Metric, value: number) {
  const unit = metric === 'orders' ? '' : '¥';
  return `${unit}${compactNumber.format(value)}`;
}

function useChart(options: (token: (name: string) => string, fontScale: number) => ChartOptions) {
  const target = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);

  useEffect(() => {
    const element = target.current;
    if (!element) return;
    const instance = init(element);
    chart.current = instance;
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(element);
    return () => { observer.disconnect(); instance.dispose(); chart.current = null; };
  }, []);

  useEffect(() => {
    if (!chart.current || !target.current) return;
    const style = getComputedStyle(target.current);
    const token = (name: string) => style.getPropertyValue(name).trim();
    const rootSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    chart.current.setOption(options(token, rootSize / 16), true);
  }, [options]);
  return target;
}

function chartTheme(token: (name: string) => string, fontScale: number) {
  const fontFamily = token('--font-body');
  const muted = token('--color-muted');
  const line = token('--color-chart-line');
  const previous = token('--color-chart-previous');
  const plate = token('--color-paper-raised');
  const fontSize = 12 * fontScale;
  return {
    line, previous, plate,
    common: { animation: false, textStyle: { fontFamily, color: muted }, grid: { left: 46 * fontScale, right: 14, top: 16, bottom: 42 * fontScale } },
    tooltip: { trigger: 'axis' as const, confine: true, renderMode: 'richText' as const, transitionDuration: 0, backgroundColor: plate, borderColor: token('--color-rule'),
      borderWidth: 1, padding: [9, 12], textStyle: { color: token('--color-ink'), fontFamily, fontSize, lineHeight: 22 * fontScale } },
    xStyle: { axisLine: { lineStyle: { color: token('--color-rule') } }, axisTick: { show: false }, axisLabel: { color: muted, fontSize, margin: 12, hideOverlap: true } },
    yStyle: { axisLabel: { color: muted, fontSize, margin: 9 }, splitLine: { lineStyle: { color: token('--color-chart-grid') } } },
  };
}

export function TrendChart({ metric, daily }: { metric: Metric; daily: Daily }) {
  const target = useChart((token, scale) => {
    const theme = chartTheme(token, scale);
    const largeRange = daily.current.length > 14;
    const amount = (value: number | null) => value === null ? '无数据' : `${formatMetric(metric, value, true)}${metric === 'orders' ? ' 单' : ''}`;
    return {
      ...theme.common,
      tooltip: {
        ...theme.tooltip,
        axisPointer: { type: 'line', lineStyle: { type: 'dashed', color: theme.previous } },
        formatter(params) {
          const index = (Array.isArray(params) ? params[0] : params)?.dataIndex;
          if (index === undefined) return '';
          const { current, previous } = daily;
          return `本期 ${current[index].date}   ${amount(current[index][metric])}\n对比期 ${previous[index].date}   ${amount(previous[index][metric])}`;
        },
      },
      xAxis: { ...theme.xStyle, type: 'category', boundaryGap: daily.current.length === 1, data: daily.current.map((day) => formatDate(day.date, true)) },
      yAxis: { ...theme.yStyle, type: 'value', scale: true, minInterval: metric === 'orders' ? 1 : 0.01,
        axisLabel: { ...theme.yStyle.axisLabel, formatter: (value: number) => axisValue(metric, value) } },
      series: [
        { name: '对比期', type: 'line', data: daily.previous.map((day) => day[metric]), connectNulls: false, symbol: 'circle', symbolSize: 4, showSymbol: !largeRange,
          lineStyle: { color: theme.previous, width: 1.5, type: 'dashed' }, itemStyle: { color: theme.previous } },
        { name: '本期', type: 'line', data: daily.current.map((day) => day[metric]), connectNulls: false, symbol: 'circle', symbolSize: 6, showSymbol: !largeRange, z: 3,
          lineStyle: { color: theme.line, width: 2.5 }, itemStyle: { color: theme.plate, borderColor: theme.line, borderWidth: 2 } },
      ],
    };
  });
  return <div ref={target} className="trend-chart" role="img" aria-label={`${metrics[metric]}趋势图，本期实线和对比期虚线。可切换至数据表查看每日数值。`} />;
}

export function BreakdownChart({ rows, metric }: { rows: DetailRow[]; metric: Metric }) {
  const target = useChart((token, scale) => {
    const theme = chartTheme(token, scale);
    const format = (value: number | null, share?: number | null) => `${formatMetric(metric, value, true)}${value !== null && metric === 'orders' ? ' 单' : ''}${share == null ? '' : `（${share.toFixed(1)}%）`}`;
    return {
      ...theme.common,
      tooltip: { ...theme.tooltip, axisPointer: { type: 'shadow' }, formatter(params) {
        const index = (Array.isArray(params) ? params[0] : params)?.dataIndex;
        if (index === undefined) return '';
        const row = rows[index];
        return `${row.label.replace(/[{}|]/g, '')}\n本期   ${format(row.current, row.currentShare)}\n对比期   ${format(row.previous, row.previousShare)}`;
      } },
      xAxis: { ...theme.xStyle, type: 'category', data: rows.map((row) => row.label), axisLabel: { ...theme.xStyle.axisLabel, width: 110, overflow: 'truncate',
        formatter: (name: string) => name.replace(/ (\d\d:\d\d 至 \d\d:\d\d)$/, '\n$1').replace(' / ', '\n') } },
      yAxis: { ...theme.yStyle, type: 'value', min: 0, minInterval: metric === 'orders' ? 1 : 0.01,
        axisLabel: { ...theme.yStyle.axisLabel, formatter: (value: number) => axisValue(metric, value) } },
      series: [
        { name: '本期', type: 'bar', barMaxWidth: 34, data: rows.map((row) => row.current), itemStyle: { color: theme.line } },
        { name: '对比期', type: 'bar', barMaxWidth: 34, data: rows.map((row) => row.previous), itemStyle: { color: theme.previous } },
      ],
    };
  });
  return <div ref={target} className="breakdown-chart" role="img" aria-label={`分组柱状图，对比两期${metrics[metric]}。下方表格列出各项数值。`} />;
}

export function TrendTable({ metric, daily }: { metric: Metric; daily: Daily }) {
  return (
    <div className="trend-table-scroll table-scroll" tabIndex={0} role="region" aria-label={`${metrics[metric]}每日数据`}>
      <table className="result-table">
        <thead><tr><th scope="col">本期日期</th><th scope="col">本期</th><th scope="col">对比期日期</th><th scope="col">对比期</th></tr></thead>
        <tbody>{daily.current.map((day, index) => (
          <tr key={day.date}>
            <th scope="row">{formatDate(day.date, true)}</th><td>{formatMetric(metric, day[metric], true)}</td>
            <td>{formatDate(daily.previous[index].date, true)}</td><td>{formatMetric(metric, daily.previous[index][metric], true)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}
