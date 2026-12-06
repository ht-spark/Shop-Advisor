import { dateCount, dimensionKeys, dimensions, isDate, makeContext, metricKeys, metrics, timeSlots, type Context, type Dataset, type DateRange, type Dimension, type Metric, type Period, type TimeSlot } from './orders';

export const boardMetrics = { ...metrics, bundle_share: '组合订单占比' } as const;
export const boardKinds = { metric: '指标卡', trend: '趋势图', bar: '柱状图', table: '明细表', insight: '经营提示', comparison: '分项对比' } as const;
export const boardWidths = ['third', 'half', 'full'] as const;
export const boardThemes = { warm: '浅蓝青柠', lake: '湖蓝', pine: '松绿', plum: '暮紫' } as const;
export const boardDensities = { comfortable: '舒展', compact: '紧凑' } as const;
export const boardChartStyles = { line: '折线图', area: '面积图', columns: '分组柱状图', horizontal: '横向条形图' } as const;
export type BoardMetric = keyof typeof boardMetrics;
export type BoardTheme = keyof typeof boardThemes;
export type BoardDensity = keyof typeof boardDensities;
export type BoardChartStyle = keyof typeof boardChartStyles;
export type BoardComparisonTab = { dimension: Dimension; metric?: Metric };
export type BoardWidget = {
  kind: keyof typeof boardKinds;
  metric: BoardMetric;
  title?: string;
  dimension?: Dimension;
  channels?: string[];
  tabs?: BoardComparisonTab[];
  chartStyle?: BoardChartStyle;
  width: typeof boardWidths[number];
};
export const dataWidgetKinds = ['metric', 'line', 'bar', 'table'] as const;
export type DataWidget = {
  kind: typeof dataWidgetKinds[number];
  title: string;
  width: typeof boardWidths[number];
  file: string;
  sheet: string;
  columns: string[];
  rows: (string | number | null)[][];
  totalRows: number;
};
export type DashboardPlan = {
  title: string;
  widgets: BoardWidget[];
  data?: DataWidget[];
  numberFormat?: 'integer';
  theme?: BoardTheme;
  density?: BoardDensity;
  days?: 7 | 14;
  dates?: DateRange;
  channel?: string;
  timeSlot?: TimeSlot | '';
};
export type BoardOptions = {
  dimensions: Dimension[]; channels: string[]; slots: TimeSlot[]; slotLabels: Partial<Record<TimeSlot, string>>;
  channelAliases?: { raw: string; canonical: string }[];
};
export type DashboardCatalog = {
  current: BoardOptions;
  7: BoardOptions;
  14: BoardOptions;
  range: DateRange;
};

export function defaultPlan(metric: Metric, dimension: Dimension): DashboardPlan {
  return { title: '经营概览', widgets: [
    ...metricKeys.map((metric): BoardWidget => ({ kind: 'metric', metric, width: 'third' })),
    { kind: 'trend', metric, width: 'half' },
    { kind: 'insight', metric: 'revenue', width: 'half' },
    { kind: 'comparison', metric: 'orders', dimension, tabs: dimensionKeys.map((dimension) =>
      dimension === 'day' ? { dimension, metric } : { dimension }), width: 'full' },
  ] };
}

const includes = <T extends string>(values: readonly T[], value: unknown): value is T => values.some((item) => item === value);
const slotKeys = Object.keys(timeSlots) as TimeSlot[];
const dataNumber = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 15 });
const integerNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });

export function formatDataValue(value: string | number | null, format?: DashboardPlan['numberFormat']) {
  if (typeof value !== 'number') return value ?? '—';
  return format === 'integer' ? integerNumber.format(Math.abs(value) < 0.5 ? 0 : value) : dataNumber.format(value);
}

export function dataFormatCommand(text: string): 'integer' | 'auto' | undefined {
  const command = text.trim().replace(/[。！!]+$/, '');
  if (/^(?:请)?(?:保留整数|只显示整数|四舍五入到整数|保留\s*0\s*位小数)$/.test(command)) return 'integer';
  if (/^(?:请)?(?:恢复小数|恢复原精度)$/.test(command)) return 'auto';
}

function parseComparisonTabs(tabs: BoardComparisonTab[]) {
  if (!Array.isArray(tabs) || tabs.length < 1 || tabs.length > dimensionKeys.length) {
    throw new Error('分项对比可以选择 1 到 4 个维度标签。');
  }
  const dimensionsSeen = new Set<Dimension>();
  return tabs.map((tab) => {
    if (!tab || !includes(dimensionKeys, tab.dimension) || (tab.metric !== undefined && !includes(metricKeys, tab.metric))) {
      throw new Error('分项对比的标签维度或指标无效。');
    }
    if (dimensionsSeen.has(tab.dimension)) throw new Error('分项对比的维度标签不能重复。');
    dimensionsSeen.add(tab.dimension);
    return { dimension: tab.dimension, ...(tab.metric === undefined ? {} : { metric: tab.metric }) };
  });
}

export function parseDashboardPlan(value: unknown): DashboardPlan {
  if (!value || typeof value !== 'object') throw new Error('没有收到有效的看板配置。');
  const { title, widgets, data, theme, density, days, dates, channel, timeSlot, numberFormat } = value as Partial<DashboardPlan>;
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 40) throw new Error('请为看板填写 1 到 40 个字的名称。');
  if (theme !== undefined && !includes(Object.keys(boardThemes), theme)) throw new Error('请选择可用的看板配色。');
  if (density !== undefined && !includes(Object.keys(boardDensities), density)) throw new Error('请选择可用的看板版式。');
  if (data !== undefined) {
    if (!Array.isArray(data) || data.length < 1 || data.length > 12) throw new Error('看板可包含 1 到 12 个组件。');
    if (numberFormat !== undefined && numberFormat !== 'integer') throw new Error('数值显示格式无效。');
    return { title: title.trim(), widgets: [], theme, density, data: data.map(parseDataWidget), ...(numberFormat && { numberFormat }) };
  }
  if (!Array.isArray(widgets) || widgets.length < 1 || widgets.length > 12) throw new Error('看板可包含 1 到 12 个组件。');
  if (days !== undefined && days !== 7 && days !== 14) throw new Error('请选择近 7 天或近 14 天。');
  if (dates && (days !== undefined || typeof dates.start !== 'string' || typeof dates.end !== 'string' || !isDate(dates.start) || !isDate(dates.end) || dates.start > dates.end || dateCount(dates) > 366)) throw new Error('请提供有效的日期范围，最长 366 天。');
  if (dates !== undefined && !dates) throw new Error('自定义日期无效。');
  if (channel !== undefined && (typeof channel !== 'string' || channel.length > 120)) throw new Error('渠道筛选无效。');
  if (timeSlot !== undefined && timeSlot !== '' && !includes(slotKeys, timeSlot)) throw new Error('时段筛选无效。');
  const parsed = widgets.map((widget): BoardWidget => {
    if (!widget || !includes(Object.keys(boardKinds), widget.kind) || !includes(Object.keys(boardMetrics), widget.metric) || !includes(boardWidths, widget.width)) {
      throw new Error('组件类型、指标或宽度无效。');
    }
    const { kind, metric, title, dimension, width, channels, tabs, chartStyle } = widget;
    if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.trim().length > 40)) throw new Error('组件标题须为 1 到 40 个字。');
    if ((kind === 'bar' || kind === 'table') && !includes(dimensionKeys, dimension)) throw new Error('柱状图和明细表需要选择分组维度。');
    if (kind === 'comparison' && dimension !== undefined && !includes(dimensionKeys, dimension)) throw new Error('默认维度标签无效。');
    if (metric === 'bundle_share' && kind !== 'metric') throw new Error('组合订单占比可用指标卡展示。用订单类型分组可查看组合单和单品单的占比。');
    if (channels !== undefined && (kind !== 'trend' || !Array.isArray(channels) || channels.length < 2 || channels.length > 6
      || channels.some((channel) => typeof channel !== 'string' || !channel.trim() || channel.length > 120) || new Set(channels).size !== channels.length)) {
      throw new Error('渠道趋势图需要选择 2 到 6 个不同的渠道。');
    }
    if (tabs !== undefined && kind !== 'comparison') throw new Error('维度标签适用于分项对比组件。');
    if (chartStyle !== undefined) {
      const allowed = kind === 'trend' ? ['line', 'area'] : kind === 'bar' || kind === 'comparison' ? ['columns', 'horizontal'] : [];
      if (!includes(allowed, chartStyle)) throw new Error('图表样式与组件类型不匹配。');
    }
    const options = tabs === undefined ? undefined : parseComparisonTabs(tabs);
    if (kind === 'comparison' && dimension && options && !options.some((tab) => tab.dimension === dimension)) {
      throw new Error('默认维度需包含在标签列表中。');
    }
    return { kind, metric, width, ...(title ? { title: title.trim() } : {}),
      ...((kind === 'bar' || kind === 'table' || kind === 'comparison') && dimension ? { dimension } : {}),
      ...(channels ? { channels: channels.map((channel) => channel.trim()) } : {}),
      ...(options ? { tabs: options } : {}), ...(chartStyle ? { chartStyle } : {}) };
  });
  return { title: title.trim(), widgets: parsed, days, dates: dates && { start: dates.start, end: dates.end }, channel, timeSlot,
    ...(theme ? { theme } : {}), ...(density ? { density } : {}) };
}

function parseDataWidget(widget: DataWidget): DataWidget {
  if (!widget || !includes(dataWidgetKinds, widget.kind) || !includes(boardWidths, widget.width)
    || typeof widget.title !== 'string' || !widget.title.trim() || widget.title.length > 40
    || typeof widget.file !== 'string' || !widget.file || widget.file.length > 255
    || typeof widget.sheet !== 'string' || !widget.sheet || widget.sheet.length > 255
    || !Array.isArray(widget.columns) || !widget.columns.length || widget.columns.length > 8
    || widget.columns.some((label) => typeof label !== 'string' || label.length > 120)
    || !Array.isArray(widget.rows) || !widget.rows.length || widget.rows.length > 48
    || !Number.isSafeInteger(widget.totalRows) || widget.totalRows < widget.rows.length
    || widget.rows.some((row) => !Array.isArray(row) || row.length !== widget.columns.length || row.some((cell) =>
      cell !== null && !(typeof cell === 'string' && cell.length <= 220) && !(typeof cell === 'number' && Number.isFinite(cell))))) {
    throw new Error('无法显示上传数据的看板组件。');
  }
  if (widget.kind === 'metric' && (widget.rows.length !== 1 || widget.columns.length !== 1 || typeof widget.rows[0][0] !== 'number')) {
    throw new Error('指标卡需要一个数值。');
  }
  if ((widget.kind === 'line' || widget.kind === 'bar') && !widget.rows.some((row) => row.slice(1).some((cell) => typeof cell === 'number'))) {
    throw new Error('图表需要横轴和数值列。');
  }
  return widget;
}

function widgetDimension(widget: BoardWidget) {
  if (widget.kind === 'comparison') return undefined;
  return widget.channels ? 'channel' : widget.metric === 'bundle_share' ? 'product_mix' : widget.dimension;
}

export function normalizePlanChannels(plan: DashboardPlan, options: BoardOptions): DashboardPlan {
  function normalize(channel: string) {
    const key = channel.normalize('NFKC').toLowerCase().replace(/\s/g, '');
    if (options.channels.includes(channel)) return channel;
    return options.channelAliases?.find(({ raw }) => raw === key)?.canonical ?? channel;
  }
  return { ...plan, channel: plan.channel ? normalize(plan.channel) : plan.channel,
    widgets: plan.widgets.map((widget) => widget.channels ? { ...widget, channels: widget.channels.map(normalize) } : widget) };
}

export function validatePlanOptions(plan: DashboardPlan, options: BoardOptions) {
  if (plan.channel && !options.channels.includes(plan.channel)) throw new Error('所选日期范围没有可用的这个渠道。');
  if (plan.timeSlot && !options.slots.includes(plan.timeSlot)) throw new Error('所选日期范围没有可用的这个时段。');
  for (const widget of plan.widgets) {
    if (widget.kind === 'comparison' && widget.tabs && !widget.tabs.some(({ dimension }) => options.dimensions.includes(dimension))) {
      throw new Error('当前订单缺少分项对比所选的维度数据，可以改用「按日」。');
    }
    const dimension = widgetDimension(widget);
    if (dimension && !options.dimensions.includes(dimension)) throw new Error(`所选日期范围缺少完整的${dimensions[dimension]}数据，请调整组件或日期。`);
    if (widget.channels) {
      const missing = widget.channels.filter((channel) => !options.channels.includes(channel));
      if (missing.length) throw new Error(`当前订单没有「${missing.join('、')}」渠道。可用渠道：${options.channels.join('、') || '无'}。`);
      if (new Set(widget.channels).size !== widget.channels.length) throw new Error('所选名称指向同一个渠道，请选择不同渠道。');
    }
  }
}

export function planPeriod(plan: Pick<DashboardPlan, 'dates' | 'days'>, fallback: Period): Period {
  return plan.dates ?? plan.days ?? fallback;
}

export function planContext(plan: Pick<DashboardPlan, 'dates' | 'days' | 'channel' | 'timeSlot'>, dataset: Dataset, fallback: Context, rules: Context['rules']): Context {
  const period = planPeriod(plan, fallback.current);
  return {
    ...fallback,
    ...makeContext(dataset, period, fallback.metric, {
      channel: plan.channel ?? fallback.filters.channel,
      timeSlot: plan.timeSlot ?? fallback.filters.timeSlot,
      timeRange: plan.timeSlot === undefined ? fallback.filters.timeRange : undefined,
    }),
    storeName: fallback.storeName,
    storeId: fallback.storeId,
    rules,
  };
}
