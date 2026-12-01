import { useCallback, useEffect, useRef } from 'react';
import { init, use, type ComposeOption, type EChartsType } from 'echarts/core';
import { BarChart, LineChart, type BarSeriesOption, type LineSeriesOption } from 'echarts/charts';
import { GridComponent, TooltipComponent, type GridComponentOption, type TooltipComponentOption } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { formatDate, formatMetric, metrics, type DetailRow, type Metric, type Summary } from './orders';
import type { BoardTheme } from './dashboardPlan';

use([LineChart, BarChart, GridComponent, TooltipComponent, CanvasRenderer]);
type ChartOptions = ComposeOption<BarSeriesOption | LineSeriesOption | GridComponentOption | TooltipComponentOption>;
type Daily = Summary['daily'];

const compactNumber = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });

function axisValue(metric: Metric, value: number) {
  const unit = metric === 'orders' ? '' : '¥';
  return `${unit}${compactNumber.format(value)}`;
}

function useChart(options: (token: (name: string) => string, fontScale: number) => ChartOptions, theme?: BoardTheme) {
  const target = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);

  useEffect(() => {
    const element = target.current;
    if (!element) return;
    const instance = init(element);
    chart.current = instance;
    const observer = new ResizeObserver(() => {
      if (!element.clientWidth || !element.clientHeight) return;
      if (instance.getWidth() !== element.clientWidth || instance.getHeight() !== element.clientHeight) instance.resize();
    });
    observer.observe(element);
    return () => { observer.disconnect(); instance.dispose(); chart.current = null; };
  }, []);

  useEffect(() => {
    const element = target.current;
    const instance = chart.current;
    if (!instance || !element) return;
    const root = document.documentElement;
    const draw = () => {
      const style = getComputedStyle(element);
      const token = (name: string) => style.getPropertyValue(name).trim();
      const rootSize = Number.parseFloat(getComputedStyle(root).fontSize);
      instance.setOption(options(token, rootSize / 16), true);
    };
    draw();
    const observer = new MutationObserver(draw);
    observer.observe(root, { attributes: true, attributeFilter: ['data-app-font', 'data-app-size'] });
    return () => observer.disconnect();
  }, [options, theme]);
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

export function TrendChart({ metric, daily, area = false, theme }: { metric: Metric; daily: Daily; area?: boolean; theme?: BoardTheme }) {
  const target = useChart(useCallback((token, scale) => {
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
      yAxis: { ...theme.yStyle, type: 'value', scale: !area, minInterval: metric === 'orders' ? 1 : 0.01,
        axisLabel: { ...theme.yStyle.axisLabel, formatter: (value: number) => axisValue(metric, value) } },
      series: [
        { name: '对比期', type: 'line', data: daily.previous.map((day) => day[metric]), connectNulls: false, symbol: 'circle', symbolSize: 4, showSymbol: !largeRange,
          lineStyle: { color: theme.previous, width: 1.5, type: 'dashed' }, itemStyle: { color: theme.previous } },
        { name: '本期', type: 'line', data: daily.current.map((day) => day[metric]), connectNulls: false, symbol: 'circle', symbolSize: 6, showSymbol: !largeRange, z: 3,
          lineStyle: { color: theme.line, width: 2.5 }, itemStyle: { color: theme.plate, borderColor: theme.line, borderWidth: 2 },
          ...(area ? { areaStyle: { color: theme.line, opacity: 0.16 } } : {}) },
      ],
    };
  }, [metric, daily, area]), theme);
  return <div ref={target} className="trend-chart" role="img" aria-label={`${metrics[metric]}${area ? '面积图' : '趋势图'}，本期实线和对比期虚线。可切换至数据表查看每日数值。`} />;
}

type ChannelSeries = { channel: string; values: (number | null)[] };

export function ChannelTrend({ dates, series, metric, showTable, area = false, theme }: {
  dates: string[]; series: ChannelSeries[]; metric: Metric; showTable: boolean; area?: boolean; theme?: BoardTheme;
}) {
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
    <ChannelTrendPlot dates={dates} series={series} metric={metric} label={label} area={area} theme={theme} />
  </>;
}

const channelColors = ['--color-chart-line', '--color-chart-previous', '--color-success', '--color-negative', '--color-focus', '--color-muted'];

function ChannelTrendPlot({ dates, series, metric, label, area, theme }: {
  dates: string[]; series: ChannelSeries[]; metric: Metric; label: string; area: boolean; theme?: BoardTheme;
}) {
  const target = useChart(useCallback((token, scale) => {
    const theme = chartTheme(token, scale);
    return {
      ...theme.common,
      tooltip: { ...theme.tooltip, axisPointer: { type: 'line' }, formatter(params) {
        const index = (Array.isArray(params) ? params[0] : params)?.dataIndex;
        if (index === undefined) return '';
        return [dates[index], ...series.map(({ channel, values }) => `${channel.replace(/[{}|]/g, '')}  ${formatMetric(metric, values[index], true)}`)].join('\n');
      } },
      xAxis: { ...theme.xStyle, type: 'category', boundaryGap: dates.length === 1, data: dates.map((date) => formatDate(date, true)) },
      yAxis: { ...theme.yStyle, type: 'value', scale: !area, minInterval: metric === 'orders' ? 1 : 0.01,
        axisLabel: { ...theme.yStyle.axisLabel, formatter: (value: number) => axisValue(metric, value) } },
      series: series.map(({ channel, values }, index): LineSeriesOption => {
        const color = token(channelColors[index]);
        return { name: channel, type: 'line', data: values, connectNulls: false, showSymbol: dates.length <= 14,
          symbol: index % 2 ? 'diamond' : 'circle', symbolSize: 5, lineStyle: { color, width: 2, type: index % 2 ? 'dashed' : 'solid' }, itemStyle: { color },
          ...(area ? { areaStyle: { color, opacity: 0.12 } } : {}) };
      }),
    };
  }, [metric, dates, series, area]), theme);
  return <div ref={target} className="trend-chart" role="img" aria-label={`${label}${area ? '面积图' : '趋势图'}，${series.map(({ channel }) => channel).join('、')}`} />;
}

export function BreakdownChart({ rows, metric, horizontal = false, theme }: { rows: DetailRow[]; metric: Metric; horizontal?: boolean; theme?: BoardTheme }) {
  const target = useChart(useCallback((token, scale) => {
    const theme = chartTheme(token, scale);
    const format = (value: number | null, share?: number | null) => `${formatMetric(metric, value, true)}${value !== null && metric === 'orders' ? ' 单' : ''}${share == null ? '' : `（${share.toFixed(1)}%）`}`;
    const categoryAxis = { ...theme.xStyle, type: 'category' as const, inverse: horizontal, data: rows.map((row) => row.label),
      axisLabel: { ...theme.xStyle.axisLabel, width: horizontal ? 92 : 110, overflow: 'truncate' as const,
        formatter: (name: string) => name.replace(/ (\d\d:\d\d 至 \d\d:\d\d)$/, horizontal ? '' : '\n$1').replace(' / ', horizontal ? ' / ' : '\n') } };
    const valueAxis = { ...theme.yStyle, type: 'value' as const, min: 0, minInterval: metric === 'orders' ? 1 : 0.01,
      axisLabel: { ...theme.yStyle.axisLabel, hideOverlap: horizontal, formatter: (value: number) => axisValue(metric, value) } };
    return {
      ...theme.common,
      grid: horizontal ? { ...theme.common.grid, left: 120 * scale, right: 24 * scale, bottom: 32 * scale } : theme.common.grid,
      tooltip: { ...theme.tooltip, axisPointer: { type: 'shadow' }, formatter(params) {
        const index = (Array.isArray(params) ? params[0] : params)?.dataIndex;
        if (index === undefined) return '';
        const row = rows[index];
        return `${row.label.replace(/[{}|]/g, '')}\n本期   ${format(row.current, row.currentShare)}\n对比期   ${format(row.previous, row.previousShare)}`;
      } },
      xAxis: horizontal ? valueAxis : categoryAxis,
      yAxis: horizontal ? categoryAxis : valueAxis,
      series: [
        { name: '本期', type: 'bar', barMaxWidth: 34, data: rows.map((row) => row.current), itemStyle: { color: theme.line } },
        { name: '对比期', type: 'bar', barMaxWidth: 34, data: rows.map((row) => row.previous), itemStyle: { color: theme.previous } },
      ],
    };
  }, [rows, metric, horizontal]), theme);
  return <div ref={target} className="breakdown-chart" role="img" aria-label={`${horizontal ? '横向条形图' : '分组柱状图'}，对比两期${metrics[metric]}。`} />;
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
