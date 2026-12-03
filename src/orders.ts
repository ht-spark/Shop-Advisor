export const metrics = { revenue: '营业额', orders: '订单量', ticket: '客单价' } as const;
export type Metric = keyof typeof metrics;
export const metricVersion = 'coffee-metrics-v1';
export const metricDefinitions = {
  revenue: { label: metrics.revenue, definition: '汇总有效订单的实付金额减退款。取消、未支付及全额退款订单不计入。按所选渠道汇总。', unit: '元', fields: '支付日期、有效订单、退款后金额', version: metricVersion },
  orders: { label: metrics.orders, definition: '每笔有效订单计 1 单。部分退款订单仍计 1 单。按所选渠道汇总。', unit: '单', fields: '支付日期、订单编号、订单状态和退款', version: metricVersion },
  ticket: { label: metrics.ticket, definition: '同一范围内的营业额除以有效订单量，保留两位小数。零订单时显示「—」。', unit: '元/单', fields: '同范围营业额与订单量', version: metricVersion },
  units: { label: '商品销量', definition: '汇总有效订单的商品数量，需要商品级明细及退款数量。', unit: '件', fields: '订单商品、数量、商品级退款明细', version: metricVersion },
} as const;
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
  channel: { label: '门店渠道下滑', description: '复验渠道纠偏经验，外卖持平、门店订单减少' },
  missing: { label: '明细数据不足', description: '部分订单缺少支付时分' },
  failure: { label: '明细查询失败', description: '首次明细查询失败，可重试' },
} as const;
export type Scene = keyof typeof scenes;
export const sceneKeys: Scene[] = ['orders', 'ticket', 'channel', 'missing', 'failure'];
type Source = { kind: 'demo'; scene: Scene } | { kind: 'import'; filename: string; hash: string; sheet: string; importedAt: string; normalizationVersion?: string; timeZone?: string };
export type Dataset = {
  id: string;
  store: { id: string; name: string };
  source: Source;
  range: DateRange;
  completeDates: string[];
  orders: Order[];
};

export type MinuteRange = { start: number; end: number };
export type SemanticRules = { ownerConfigured?: boolean; channels: { raw: string; canonical: string }[]; slots: Partial<Record<TimeSlot, MinuteRange & { label: string }>> };
export type Filters = { channel: string; timeSlot: TimeSlot | ''; timeRange?: MinuteRange };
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
  rules?: SemanticRules;
  analysisStoreId?: string;
  semanticContextId?: string;
  metricVersion?: string;
};
type Totals = Record<Metric, number | null>;
type Day = Totals & { date: string; complete: boolean };
type Coverage = { covered: number; total: number };
type MissingField = 'channel' | 'payment_time';
export type Summary = { missingFields?: { current: MissingField[]; previous: MissingField[] }; current: Totals; previous: Totals; daily: { current: Day[]; previous: Day[] }; coverage: { current: Coverage; previous: Coverage } };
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
  const end = lastCompleteDate(dataset) ?? dataset.range.end;
  const current = typeof period === 'number' ? { start: shiftDate(end, 1 - period), end } : period;
  return {
    datasetId: dataset.id, sourceLabel: sourceLabel(dataset), sourceKind: dataset.source.kind,
    storeId: dataset.store.id, storeName: dataset.store.name, metric,
    current, previous: { start: shiftDate(current.start, -dateCount(current)), end: shiftDate(current.start, -1) }, filters,
  };
}

export const slotBounds = {
  morning: { start: 480, end: 660 }, midday: { start: 660, end: 840 },
  afternoon: { start: 840, end: 1020 }, evening: { start: 1020, end: 1200 },
} as const;
export function orderSlot(minute: number, rules?: SemanticRules): TimeSlot {
  const keys = Object.keys(slotBounds) as (keyof typeof slotBounds)[];
  for (const key of keys) {
    const range = rules?.slots[key];
    if (range && minute >= range.start && minute < range.end) return key;
  }
  if (rules?.ownerConfigured) return 'other';
  for (const key of keys) {
    const range = slotBounds[key];
    if (minute >= range.start && minute < range.end) return key;
  }
  return 'other';
}

export function formatMinuteRange(range: MinuteRange) {
  const time = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  return `${time(range.start)} 至 ${time(range.end)}`;
}

export function slotLabel(slot: TimeSlot, rules?: SemanticRules) {
  const range = rules?.slots[slot];
  if (!range) return rules?.ownerConfigured && slot !== 'other' ? timeSlots[slot].split(' ')[0] : timeSlots[slot];
  return `${range.label} ${formatMinuteRange(range)}`;
}

export function canonicalChannel(channel: string | null, rules?: SemanticRules) {
  return channel === null ? null : rules?.channels.find(({ raw }) => raw === channel.normalize('NFKC').toLowerCase().replace(/\s/g, ''))?.canonical ?? channel;
}

export function datasetOptions(dataset: Dataset, context?: Context) {
  const dates = new Set(dataset.completeDates);
  const orders = dataset.orders.filter(({ date }) => dates.has(date) && (!context || includesDate(context.current, date) || includesDate(context.previous, date)));
  const channelComplete = orders.every(({ channel }) => channel !== null);
  const timeComplete = orders.every(({ minute }) => minute !== null);
  const typeComplete = orders.every(({ type }) => type !== null);
  const available: Dimension[] = [];
  const rules = context?.rules;
  const hasSlots = !rules?.ownerConfigured || Object.keys(rules.slots).length > 0;
  if (timeComplete && hasSlots) available.push('time_slot');
  if (channelComplete) available.push('channel');
  if (typeComplete) available.push('product_mix');
  available.push('day');
  return {
    dimensions: available,
    channels: channelComplete ? [...new Set(orders.map(({ channel }) => canonicalChannel(channel, context?.rules)!))].sort((a, b) => a.localeCompare(b, 'zh-CN')) : [],
    slots: timeComplete && hasSlots ? (Object.keys(timeSlots) as TimeSlot[]).filter((slot) => slot === 'other'
      ? orders.some(({ minute }) => orderSlot(minute!, rules) === 'other')
      : !rules?.ownerConfigured || Boolean(rules.slots[slot])) : [],
  };
}

function matchesFilter(order: Order, { filters, rules }: Context) {
  const { channel, timeSlot, timeRange } = filters;
  if (channel && canonicalChannel(order.channel, rules) !== channel) return false;
  if (!timeSlot && !timeRange) return true;
  if (order.minute === null) return false;
  return timeRange ? order.minute >= timeRange.start && order.minute < timeRange.end : orderSlot(order.minute, rules) === timeSlot;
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
  const byDate = groupBy(dataset.orders.filter((order) => dates.has(order.date)), (order) => order.date);

  function forRange(range: DateRange) {
    const orders: Order[] = [];
    const missingFields = new Set<MissingField>();
    const daily = datesIn(range).map((date) => {
      const rows = byDate.get(date) ?? [];
      const channelMissing = Boolean(context.filters.channel) && rows.some((order) => order.channel === null);
      const timeMissing = Boolean(context.filters.timeSlot || context.filters.timeRange) && rows.some((order) =>
        order.minute === null && (!context.filters.channel || canonicalChannel(order.channel, context.rules) === context.filters.channel));
      if (channelMissing) missingFields.add('channel');
      if (timeMissing) missingFields.add('payment_time');
      const complete = dates.has(date) && !channelMissing && !timeMissing;
      const matches = complete ? rows.filter((order) => matchesFilter(order, context)) : [];
      orders.push(...matches);
      return { date, complete, ...summarize(matches, Number(complete)) };
    });
    const covered = daily.filter((day) => day.complete).length;
    return { daily, coverage: { covered, total: daily.length }, totals: summarize(orders, covered), missingFields: [...missingFields] };
  }

  const current = forRange(context.current);
  const previous = forRange(context.previous);
  return { missingFields: { current: current.missingFields, previous: previous.missingFields }, current: current.totals, previous: previous.totals, daily: { current: current.daily, previous: previous.daily }, coverage: { current: current.coverage, previous: previous.coverage } };
}

export function queryBreakdown(dataset: Dataset, context: Context, summary: Summary, dimension: Dimension, measure: Metric = 'orders', available?: ReturnType<typeof datasetOptions>): DetailRow[] {
  if (dimension === 'day') {
    return summary.daily.current.map((day, index) => {
      const previous = summary.daily.previous[index];
      return { label: `${formatDate(day.date, true)} / ${formatDate(previous.date, true)}`, current: day[measure], previous: previous[measure] };
    });
  }
  const options = available ?? datasetOptions(dataset, context);
  if (!options.dimensions.includes(dimension)) return [];

  const covered = new Set([...summary.daily.current, ...summary.daily.previous].filter((day) => day.complete).map((day) => day.date));
  const filtered = dataset.orders.filter((order) => covered.has(order.date) && matchesFilter(order, context));
  const byCategory = (range: DateRange) => groupBy(filtered.filter(({ date }) => includesDate(range, date)), (order) => {
    if (dimension === 'product_mix') return order.type;
    if (dimension === 'channel') return canonicalChannel(order.channel, context.rules);
    return orderSlot(order.minute!, context.rules);
  });
  const current = byCategory(context.current);
  const previous = byCategory(context.previous);
  const slotKeys = context.filters.timeSlot ? [context.filters.timeSlot] : options.slots;
  const channels = context.filters.channel ? [context.filters.channel] : options.channels;
  const categories = dimension === 'time_slot' ? slotKeys.map((key) => ({ key, label: slotLabel(key, context.rules) }))
    : dimension === 'channel' ? channels.map((key) => ({ key, label: key }))
      : [{ key: 'bundle', label: '组合单' }, { key: 'single', label: '单品单' }];

  return categories.map(({ key, label }) => {
    const a = summarize(current.get(key) ?? [], summary.coverage.current.covered)[measure];
    const b = summarize(previous.get(key) ?? [], summary.coverage.previous.covered)[measure];
    return dimension === 'product_mix'
      ? { label, current: a, previous: b, currentShare: a !== null && summary.current.orders ? (current.get(key)?.length ?? 0) / summary.current.orders * 100 : null,
        previousShare: b !== null && summary.previous.orders ? (previous.get(key)?.length ?? 0) / summary.previous.orders * 100 : null }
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

export function incompleteNotice({ coverage, missingFields }: Pick<Summary, 'coverage' | 'missingFields'>) {
  return (['current', 'previous'] as const).flatMap((key) => {
    const { covered, total } = coverage[key];
    const fields = missingFields?.[key].map((field) => field === 'channel' ? '渠道' : '支付时分');
    return covered === total ? [] : [`${key === 'current' ? '本期' : '对比期'}仅覆盖 ${covered}/${total} 天${fields?.length ? `，缺少${fields.join('、')}` : ''}`];
  }).join('，');
}
