export const metrics = { revenue: '营业额', orders: '订单量', ticket: '客单价' } as const;
export type Metric = keyof typeof metrics;
export const metricKeys: Metric[] = ['revenue', 'orders', 'ticket'];
export type Days = 7 | 14;
export const dayOptions: Days[] = [7, 14];
export type DateRange = { start: string; end: string };
export type Period = Days | DateRange;

export const dimensions = { time_slot: '时段', channel: '渠道', product_mix: '订单类型', day: '按日' } as const;
export type Dimension = keyof typeof dimensions;
export const dimensionKeys: Dimension[] = ['time_slot', 'channel', 'product_mix', 'day'];
export const timeSlots = {
  morning: '上午 08:00 至 11:00', midday: '午间 11:00 至 14:00', afternoon: '下午 14:00 至 17:00',
  evening: '晚间 17:00 至 20:00', other: '其他时段',
} as const;
export type TimeSlot = keyof typeof timeSlots;
export type OrderType = 'single' | 'bundle';
export type Order = {
  id: string;
  date: string;
  minute: number | null;
  revenueCents: number;
  channel: string | null;
  type: OrderType | null;
};
export const scenes = {
  orders: { label: '订单量下滑', description: '营业额下降，客单价基本持平' },
  ticket: { label: '客单价下滑', description: '营业额下降，订单量基本持平' },
  missing: { label: '明细数据不足', description: '部分订单缺少支付时分' },
  failure: { label: '明细查询失败', description: '首次明细查询失败，可重试' },
} as const;
export type Scene = keyof typeof scenes;
export const sceneKeys: Scene[] = ['orders', 'ticket', 'missing', 'failure'];
type Source = { kind: 'demo'; scene: Scene } | { kind: 'import'; filename: string; hash: string; sheet: string; importedAt: string };
export type Dataset = {
  id: string;
  store: { id: string; name: string };
  source: Source;
  range: DateRange;
  completeDates: string[];
  orders: Order[];
};

export type Filters = { channel: string; timeSlot: TimeSlot | '' };
export const allFilters: Filters = { channel: '', timeSlot: '' };
export type Context = {
  datasetId: string;
  sourceLabel: string;
  sourceKind: Source['kind'];
  storeId: string;
  storeName: string;
  metric: Metric;
  current: DateRange;
  previous: DateRange;
  filters: Filters;
};
type Totals = Record<Metric, number | null>;
type Day = Totals & { date: string; complete: boolean };
type Coverage = { covered: number; total: number };
export type Summary = { current: Totals; previous: Totals; daily: { current: Day[]; previous: Day[] }; coverage: { current: Coverage; previous: Coverage } };
export type DetailRow = {
  label: string;
  current: number | null;
  previous: number | null;
  currentShare?: number | null;
  previousShare?: number | null;
};

const dayInMs = 86_400_000;

export function isDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const time = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === date;
}

export function shiftDate(date: string, amount: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + amount * dayInMs).toISOString().slice(0, 10);
}

export function dateCount({ start, end }: DateRange) {
  return 1 + (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / dayInMs;
}

export function datesIn(range: DateRange) {
  return Array.from({ length: dateCount(range) }, (_, index) => shiftDate(range.start, index));
}

export function includesDate(range: DateRange, date: string) {
  return date >= range.start && date <= range.end;
}

export function lastCompleteDate(dataset: Dataset) {
  return dataset.completeDates.at(-1)!;
}

export function sourceLabel(dataset: Dataset) {
  return dataset.source.kind === 'import' ? dataset.source.filename : scenes[dataset.source.scene].label;
}

export function makeContext(dataset: Dataset, period: Period, metric: Metric, filters: Filters = allFilters): Context {
  const end = lastCompleteDate(dataset);
  const current = typeof period === 'number' ? { start: shiftDate(end, 1 - period), end } : period;
  return {
    datasetId: dataset.id, sourceLabel: sourceLabel(dataset), sourceKind: dataset.source.kind,
    storeId: dataset.store.id, storeName: dataset.store.name, metric,
    current, previous: { start: shiftDate(current.start, -dateCount(current)), end: shiftDate(current.start, -1) }, filters,
  };
}

export function orderSlot(minute: number): TimeSlot {
  if (minute >= 480 && minute < 660) return 'morning';
  if (minute >= 660 && minute < 840) return 'midday';
  if (minute >= 840 && minute < 1020) return 'afternoon';
  if (minute >= 1020 && minute < 1200) return 'evening';
  return 'other';
}

export function datasetOptions(dataset: Dataset) {
  const dates = new Set(dataset.completeDates);
  const orders = dataset.orders.filter(({ date }) => dates.has(date));
  const channelComplete = orders.length > 0 && orders.every(({ channel }) => channel !== null);
  const timeComplete = orders.length > 0 && orders.every(({ minute }) => minute !== null);
  const typeComplete = orders.length > 0 && orders.every(({ type }) => type !== null);
  const available: Dimension[] = [];
  if (timeComplete) available.push('time_slot');
  if (channelComplete) available.push('channel');
  if (typeComplete) available.push('product_mix');
  available.push('day');
  return {
    dimensions: available,
    channels: channelComplete ? [...new Set(orders.map(({ channel }) => channel!))].sort((a, b) => a.localeCompare(b, 'zh-CN')) : [],
    slots: timeComplete ? Object.keys(timeSlots).filter((slot): slot is TimeSlot => slot !== 'other' || orders.some(({ minute }) => orderSlot(minute!) === 'other')) : [],
  };
}

function filteredOrders(dataset: Dataset, context: Context) {
  const covered = new Set(dataset.completeDates);
  const { channel, timeSlot } = context.filters;
  return dataset.orders.filter((order) => covered.has(order.date)
    && (!channel || order.channel === channel)
    && (!timeSlot || (order.minute !== null && orderSlot(order.minute) === timeSlot)));
}

function groupBy<T>(rows: Order[], key: (row: Order) => T) {
  const groups = new Map<T, Order[]>();
  for (const row of rows) {
    const name = key(row);
    const existing = groups.get(name);
    if (existing) existing.push(row);
    else groups.set(name, [row]);
  }
  return groups;
}

function summarize(rows: Order[], completeDays: number): Totals {
  if (!completeDays) return { revenue: null, orders: null, ticket: null };
  const revenueCents = rows.reduce((total, order) => total + order.revenueCents, 0);
  return { revenue: revenueCents / 100, orders: rows.length, ticket: rows.length ? Math.round(revenueCents / rows.length) / 100 : null };
}

export function queryMetrics(dataset: Dataset, context: Context): Summary {
  const dates = new Set(dataset.completeDates);
  const orders = filteredOrders(dataset, context);
  const byDate = groupBy(orders, (order) => order.date);

  function forRange(range: DateRange) {
    const daily = datesIn(range).map((date) => ({ date, complete: dates.has(date), ...summarize(byDate.get(date) ?? [], Number(dates.has(date))) }));
    const covered = daily.filter((day) => day.complete).length;
    return { daily, coverage: { covered, total: daily.length }, totals: summarize(orders.filter(({ date }) => includesDate(range, date)), covered) };
  }

  const current = forRange(context.current);
  const previous = forRange(context.previous);
  return { current: current.totals, previous: previous.totals, daily: { current: current.daily, previous: previous.daily }, coverage: { current: current.coverage, previous: previous.coverage } };
}

export function queryBreakdown(dataset: Dataset, context: Context, summary: Summary, dimension: Dimension, measure: Metric = 'orders'): DetailRow[] {
  if (dimension === 'day') {
    return summary.daily.current.map((day, index) => {
      const previous = summary.daily.previous[index];
      return { label: `${formatDate(day.date, true)} / ${formatDate(previous.date, true)}`, current: day[measure], previous: previous[measure] };
    });
  }
  const options = datasetOptions(dataset);
  if (!options.dimensions.includes(dimension)) return [];

  const filtered = filteredOrders(dataset, context);
  const byCategory = (range: DateRange) => groupBy(filtered.filter(({ date }) => includesDate(range, date)), (order) => {
    if (dimension === 'product_mix') return order.type;
    if (dimension === 'channel') return order.channel;
    return orderSlot(order.minute!);
  });
  const current = byCategory(context.current);
  const previous = byCategory(context.previous);
  const slotKeys = context.filters.timeSlot ? [context.filters.timeSlot] : options.slots;
  const channels = context.filters.channel ? [context.filters.channel] : options.channels;
  const categories = dimension === 'time_slot' ? slotKeys.map((key) => ({ key, label: timeSlots[key] }))
    : dimension === 'channel' ? channels.map((key) => ({ key, label: key }))
      : [{ key: 'bundle', label: '组合单' }, { key: 'single', label: '单品单' }];

  return categories.map(({ key, label }) => {
    const a = summarize(current.get(key) ?? [], summary.coverage.current.covered)[measure];
    const b = summarize(previous.get(key) ?? [], summary.coverage.previous.covered)[measure];
    return dimension === 'product_mix'
      ? { label, current: a, previous: b, currentShare: a !== null && summary.current.orders ? a / summary.current.orders * 100 : null,
        previousShare: b !== null && summary.previous.orders ? b / summary.previous.orders * 100 : null }
      : { label, current: a, previous: b };
  });
}

export function isComparable({ coverage }: Summary) {
  return coverage.current.covered === coverage.current.total && coverage.previous.covered === coverage.previous.total;
}

export function percentChange(current: number | null, previous: number | null) {
  return current === null || previous === null || previous === 0 ? null : (current - previous) / previous * 100;
}

const integer = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function formatMetric(metric: Metric, value: number | null, exact = false) {
  if (value === null) return '—';
  if (metric === 'orders') return integer.format(value);
  return `¥${(metric === 'ticket' || exact || !Number.isInteger(value) ? money : integer).format(value)}`;
}

export function formatDifference(metric: Metric, current: number | null, previous: number | null, comparable: boolean) {
  if (!comparable || current === null || previous === null) return '—';
  const value = Math.round((current - previous) * 100) / 100;
  return `${value < 0 ? '−' : value > 0 ? '+' : ''}${formatMetric(metric, Math.abs(value))}${metric === 'orders' ? ' 单' : ''}`;
}

export function trendLabel(change: number | null) {
  if (change === null) return '无可比数据';
  if (Math.abs(change) < 0.05) return '持平';
  return `${change > 0 ? '+' : ''}${change.toFixed(1)}%`;
}

export function formatDate(date: string, compact = false) {
  const [, month, day] = date.split('-').map(Number);
  return compact ? `${month}/${day}` : `${month}月${day}日`;
}

export function formatRange(range: DateRange, compact = false) {
  if (range.start.slice(0, 4) !== range.end.slice(0, 4)) return `${range.start} 至 ${range.end}`;
  return `${formatDate(range.start, compact)} 至 ${formatDate(range.end, compact)}`;
}

export function incompleteNotice({ coverage }: Summary) {
  return (['current', 'previous'] as const).flatMap((key) => {
    const { covered, total } = coverage[key];
    return covered === total ? [] : [`${key === 'current' ? '本期' : '对比期'}仅覆盖 ${covered}/${total} 天`];
  }).join('，');
}
