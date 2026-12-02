import type { RecallCandidate } from './evolution';
import { includesDate, metricDefinitions, slotBounds, type Context, type DateRange, type Dimension, type Metric, type Scene, type SemanticRules, type TimeSlot } from './orders';

export type DataScope = 'demo' | 'business';
export type SemanticStore = { id: string; name: string; timeZone: string; scope: DataScope; version: number; updatedAt: string };
export type EntryKind = 'knowledge' | 'metric_definition' | 'schedule' | 'slot' | 'channel' | 'product' | 'constraint' | 'fact' | 'event' | 'follow_up' | 'diagnosis' | 'action';
export type EntryStatus = 'pending' | 'enabled' | 'disabled';
export type EntryInput = {
  kind: EntryKind; title: string; description: string; status: EntryStatus;
  unit?: string; dataFields?: string;
  verified?: boolean; start?: string; end?: string; startTime?: string; endTime?: string;
  target?: string; alias?: string; channel?: string; metric?: Metric; direction?: 'down' | 'up';
  dimension?: Dimension; exception?: string; positive?: boolean; completed?: boolean; constraints?: string[]; actionKey?: string;
};
export type EntrySource = { taskId: string; datasetId: string; title: string; evidence: string[]; roundId?: string; feedbackId?: string; feedbackVersion?: number };
export type SemanticEntry = EntryInput & {
  id: string; storeId: string; version: number; updatedAt: string; source?: EntrySource; origin?: 'demo' | 'owner' | 'task'; draftState?: 'pending' | 'review';
  deletedAt?: string; rejectedAt?: string;
};
export type DatasetBinding = { datasetId: string; storeId: string; label: string; normalizationVersion: string; boundAt: string };
export type SemanticWorkspace = { stores: SemanticStore[]; store?: SemanticStore; binding?: DatasetBinding; entries: SemanticEntry[] };
export type SemanticMatch = { entry: SemanticEntry; intersections?: { current?: DateRange; previous?: DateRange } };
export type SemanticSnapshot = {
  id: string; context: Context; metricVersion: string; storeVersion?: number; available: Dimension[]; entries: SemanticMatch[];
  issues: { field: 'metric' | 'channel' | 'time' | 'schedule'; message: string; options: string[] }[];
  firstDimension?: Dimension; diagnosisRecall?: RecallCandidate[];
};
export const entryKinds: Record<EntryKind, string> = {
  knowledge: '门店术语', metric_definition: '门店指标口径', schedule: '营业安排', slot: '常用时段', channel: '渠道别名', product: '商品别名',
  constraint: '经营约束', fact: '经营事实', event: '临时事件', follow_up: '待跟进事项', diagnosis: '诊断经验', action: '行动经验',
};
export const entryStatuses: Record<EntryStatus, string> = { pending: '待确认', enabled: '已启用', disabled: '已停用' };
export const profileKinds: EntryKind[] = ['schedule', 'slot', 'channel', 'product', 'constraint'];
export const memoryKinds: EntryKind[] = ['fact', 'event', 'follow_up', 'diagnosis', 'action'];
export const experienceKinds: EntryKind[] = ['diagnosis', 'action'];
export const experienceStatuses = { ...entryStatuses, pending: '待审核', review: '待复核', rejected: '已驳回', deleted: '已删除' };
export const normalizationVersion = 'orders-v2';

export function experienceStatus(entry: SemanticEntry) {
  if (entry.deletedAt) return 'deleted';
  if (entry.rejectedAt) return 'rejected';
  return entry.draftState ?? entry.status;
}

export const industryEntries = [
  { id: 'coffee', title: '咖啡店经营', description: '观察订单量和客单价的变化，再检查时段、渠道和组合单结构。营业安排、售罄或推广变化需要结合门店记录核实。' },
  { id: 'terms', title: '常用术语', description: '单量、单子对应订单量。流水、营收、销售额对应营业额。每单、均价对应客单价。' },
  { id: 'channels', title: '销售渠道', description: '常见渠道包括门店和外卖。源表名称可以在门店档案映射到统一渠道。' },
  { id: 'products', title: '商品和订单分类', description: '咖啡、非咖啡饮品、烘焙和套餐是常见商品分类。订单按组合单和单品单比较。' },
  ...Object.entries(metricDefinitions).map(([id, metric]) => ({ id, title: metric.label, description: metric.definition, metric })),
];

export function normalizeTerm(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/\s/g, '');
}

export function matchingMetricDefinitions(expression: string, entries: SemanticEntry[]) {
  const text = normalizeTerm(expression);
  return entries.filter((entry) => entry.kind === 'metric_definition' && entry.status === 'enabled' && text.includes(normalizeTerm(entry.title)));
}

const metricTerms: Record<Metric, string[]> = {
  revenue: ['营业额', '销售额', '营收', '收入', '流水'],
  orders: ['订单量', '订单', '单量', '单子'],
  ticket: ['客单价', '每单', '均价'],
};

export function matchingMetrics(expression: string, entries: SemanticEntry[] = []): Metric[] {
  const text = normalizeTerm(expression);
  const local = entries.flatMap((item) => item.kind === 'knowledge' && item.status === 'enabled' && item.target && Object.hasOwn(metricTerms, item.target) && text.includes(normalizeTerm(item.title))
    ? [item.target as Metric] : []);
  if (local.length) return [...new Set(local)];
  return (Object.keys(metricTerms) as Metric[]).filter((metric) => metricTerms[metric].some((word) => text.includes(word)));
}

export function minuteOf(value: string | undefined) {
  if (!value || !/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(value)) return NaN;
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

export function intersection(a: DateRange, b: DateRange): DateRange | undefined {
  const start = a.start > b.start ? a.start : b.start;
  const end = a.end < b.end ? a.end : b.end;
  if (start <= end) return { start, end };
}

export function profileRules(entries: SemanticEntry[], range: DateRange): SemanticRules {
  const rules: SemanticRules = { channels: [], slots: {} };
  for (const item of entries) {
    if (item.status !== 'enabled' || (item.start && item.start > range.end) || (item.end && item.end < range.start)) continue;
    if (item.kind === 'channel' && item.alias && item.target) rules.channels.push({ raw: normalizeTerm(item.alias), canonical: item.target });
    if (item.kind === 'slot' && item.target && item.target !== 'other') {
      rules.slots[item.target as TimeSlot] = { label: item.title, start: minuteOf(item.startTime), end: minuteOf(item.endTime) };
    }
  }
  rules.channels = rules.channels.filter((item, index, channels) => channels.findIndex((candidate) => candidate.raw === item.raw) === index
    && !channels.some((candidate) => candidate.raw === item.raw && candidate.canonical !== item.canonical));
  return rules;
}

export function dayApplies(item: EntryInput, date: string) {
  return includesDate({ start: item.start ?? '0001-01-01', end: item.end ?? '9999-12-31' }, date);
}

export function memoryMatches(item: SemanticEntry, context: Context, scene?: Scene): SemanticMatch | undefined {
  if (!memoryKinds.includes(item.kind) || item.status !== 'enabled' || item.completed) return;
  if (item.metric && item.metric !== context.metric) return;
  const channel = item.channel && (context.rules?.channels.find(({ raw }) => raw === normalizeTerm(item.channel!))?.canonical ?? item.channel);
  if (channel && channel !== '全部' && context.filters.channel && normalizeTerm(channel) !== normalizeTerm(context.filters.channel)) return;
  if (item.kind === 'event' && item.source && scene && item.source.datasetId !== context.datasetId) return;
  if (item.startTime && item.endTime && (context.filters.timeSlot || context.filters.timeRange)) {
    const name = context.filters.timeSlot;
    const slot = name && (context.rules?.slots[name] ?? (name === 'other' ? undefined : slotBounds[name]));
    const range = context.filters.timeRange ?? slot;
    if (range && (minuteOf(item.endTime) <= range.start || minuteOf(item.startTime) >= range.end)) return;
  }
  if (item.start || item.end) {
    const range = { start: item.start ?? '0001-01-01', end: item.end ?? '9999-12-31' };
    const current = intersection(range, context.current);
    const previous = intersection(range, context.previous);
    if (!current && !previous) return;
    return { entry: item, intersections: { current, previous } };
  }
  return { entry: item };
}
