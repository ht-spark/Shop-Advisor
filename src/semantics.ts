import type { RecallCandidate } from './evolution';
import type { AssistantSource } from './assistantProtocol';
import { includesDate, slotBounds, type Context, type DateRange, type Dataset, type Dimension, type Metric, type Scene, type SemanticRules, type TimeSlot } from './orders';

export type DataScope = 'demo' | 'business';
export type SemanticStore = { id: string; name: string; timeZone: string; scope: DataScope; version: number; updatedAt: string; deletedAt?: string; assistantSources?: AssistantSource[] };
export type StoreDeletion = { storeId: string; datasetIds: string[]; taskIds: string[]; sessionIds: string[] };
export type AnalysisStores = { stores: SemanticStore[]; bindings: Record<string, string>; archived?: SemanticStore[]; deletions?: StoreDeletion[] };
const emptyDatasetPrefix = 'store-empty-';
export const emptyStoreDatasetId = (storeId: string) => emptyDatasetPrefix + storeId;
export const isEmptyStoreDataset = (datasetId: string) => datasetId.startsWith(emptyDatasetPrefix);

export function emptyStoreDataset(store?: SemanticStore): Dataset {
  const end = new Intl.DateTimeFormat('sv-SE', { timeZone: store?.timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format();
  return {
    id: emptyStoreDatasetId(store?.id ?? ''), store: store ?? { id: '', name: '' },
    source: store?.scope === 'demo' ? { kind: 'demo', scene: 'orders' }
      : { kind: 'import', filename: '暂无订单', hash: '', sheet: '', importedAt: '', timeZone: store?.timeZone },
    range: { start: end, end }, completeDates: [], orders: [],
  };
}

export type EntryKind = 'knowledge' | 'metric_definition' | 'schedule' | 'slot' | 'channel' | 'product' | 'constraint' | 'fact' | 'event' | 'follow_up' | 'diagnosis' | 'action';
export type EntryStatus = 'pending' | 'enabled' | 'disabled';
export type EntryInput = {
  kind: EntryKind; title: string; description: string; status: EntryStatus;
  unit?: string; dataFields?: string;
  preference?: boolean; tags?: string[]; experienceId?: string; verified?: boolean; start?: string; end?: string; startTime?: string; endTime?: string;
  target?: string; alias?: string; channel?: string; metric?: Metric; direction?: 'down' | 'up';
  dimension?: Dimension; exception?: string; positive?: boolean; completed?: boolean; constraints?: string[]; actionKey?: string;
};
export type EntrySource = { taskId: string; datasetId: string; title: string; evidence: string[]; roundId?: string; messageId?: string; toolCallIds?: string[]; feedbackId?: string; feedbackVersion?: number; progressId?: string; actionId?: string };
export type SemanticEntry = EntryInput & {
  id: string; storeId: string; version: number; updatedAt: string; source?: EntrySource; assistantSources?: AssistantSource[];
  origin?: 'demo' | 'owner' | 'task' | 'assistant'; draftState?: 'pending' | 'review';
  deletedAt?: string; rejectedAt?: string; unavailable?: boolean; organized?: boolean; sources?: EntrySource[]; conflicts?: string[];
};
export type DatasetBinding = { datasetId: string; storeId: string; label: string; normalizationVersion: string; boundAt: string };
export type SemanticWorkspace = {
  stores: SemanticStore[]; deletedStores: SemanticStore[]; store?: SemanticStore; binding?: DatasetBinding; deletedBinding?: boolean; entries: SemanticEntry[];
};
export type SemanticMatch = { entry: SemanticEntry; intersections?: { current?: DateRange; previous?: DateRange } };
export type MemoryReference = SemanticMatch & { purpose: 'background' | 'verify'; core?: boolean };
export type MemoryOverview = { core: MemoryReference[]; recent: SemanticEntry[]; pending: number };
export type SemanticSnapshot = {
  id: string; context: Context; metricVersion: string; storeVersion?: number; available: Dimension[]; entries: SemanticMatch[];
  issues: { field: 'metric' | 'channel' | 'time' | 'schedule'; message: string; options: string[] }[];
  memories?: MemoryReference[];
  firstDimension?: Dimension; diagnosisRecall?: RecallCandidate[];
};
export const entryKinds: Record<EntryKind, string> = {
  knowledge: '门店术语', metric_definition: '门店指标口径', schedule: '营业安排', slot: '常用时段', channel: '渠道别名', product: '商品别名',
  constraint: '经营约束', fact: '经营事实', event: '临时事件', follow_up: '待跟进事项', diagnosis: '诊断经验', action: '行动经验',
};
export const entryStatuses: Record<EntryStatus, string> = { pending: '待确认', enabled: '已启用', disabled: '已停用' };
export const profileKinds: EntryKind[] = ['schedule', 'slot', 'channel', 'product', 'constraint'];
export const memoryKinds: EntryKind[] = ['fact', 'event', 'follow_up', 'diagnosis', 'action'];
export function isConversationPreference(entry: SemanticEntry) {
  return entry.kind === 'fact' && entry.preference === true && entry.origin === 'task'
    && entry.organized === true && Boolean(entry.source?.roundId) && !entry.source?.feedbackId
    && !entry.assistantSources?.length;
}
export const experienceKinds: EntryKind[] = ['diagnosis', 'action'];
export const experienceStatuses = { ...entryStatuses, pending: '待审核', review: '待复核', rejected: '已驳回', deleted: '已删除' };
export const normalizationVersion = 'orders-v2';

export function experienceStatus(entry: SemanticEntry) {
  if (entry.deletedAt) return 'deleted';
  if (entry.rejectedAt) return 'rejected';
  return entry.draftState ?? entry.status;
}

export function normalizeTerm(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/\s/g, '');
}

export function matchingMetricDefinitions(expression: string, entries: SemanticEntry[]) {
  const text = normalizeTerm(expression);
  return entries.filter((entry) => entry.kind === 'metric_definition' && !entry.deletedAt && entry.status === 'enabled' && text.includes(normalizeTerm(entry.title)));
}

const metricTerms: Record<Metric, string[]> = {
  revenue: ['营业额', '销售额', '营收', '收入', '流水'],
  orders: ['订单量', '订单', '单量', '单子'],
  ticket: ['客单价', '每单', '均价'],
};

export function matchingMetrics(expression: string, entries: SemanticEntry[] = []): Metric[] {
  const text = normalizeTerm(expression);
  const local = entries.flatMap((item) => item.kind === 'knowledge' && !item.deletedAt && item.status === 'enabled' && item.target && Object.hasOwn(metricTerms, item.target) && text.includes(normalizeTerm(item.title))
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
  const rules: SemanticRules = { channels: [], slots: {}, ownerConfigured: true };
  for (const item of entries) {
    if (item.deletedAt || item.status !== 'enabled' || (item.start && item.start > range.end) || (item.end && item.end < range.start)) continue;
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
  if (!memoryKinds.includes(item.kind) || item.status !== 'enabled' || item.completed || item.deletedAt) return;
  if (item.metric && item.metric !== context.metric) return;
  const channel = item.channel && (context.rules?.channels.find(({ raw }) => raw === normalizeTerm(item.channel!))?.canonical ?? item.channel);
  if (channel && channel !== '全部' && context.filters.channel && normalizeTerm(channel) !== normalizeTerm(context.filters.channel)) return;
  if (item.kind === 'event' && item.source && scene && item.source.datasetId !== context.datasetId) return;
  if (item.startTime && item.endTime && (context.filters.timeSlot || context.filters.timeRange)) {
    const name = context.filters.timeSlot;
    const slot = name && (context.rules?.slots[name] ?? (name === 'other' || context.rules?.ownerConfigured ? undefined : slotBounds[name]));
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
