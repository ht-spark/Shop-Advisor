import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { analyze, demoDataset, selectDimension, type Confirmation } from './src/demo';
import { actionHistorySchema, createEvolution, evolutionSchema } from './businessEvolution';
import type { ActionRecord, ExperienceDraft, Feedback, RecallCandidate } from './src/evolution';
import { datasetOptions, dateCount, isComparable, isDate, metricKeys, metricVersion, percentChange, queryMetrics, sceneKeys, slotBounds, type Context, type Dataset, type Summary, type TimeSlot } from './src/orders';
import { dayApplies, entryKinds, entryStatuses, experienceKinds, experienceStatus, industryEntries, matchingMetricDefinitions, matchingMetrics, memoryMatches, minuteOf, normalizationVersion, normalizeTerm, profileKinds, profileRules, type DatasetBinding, type DataScope, type EntryInput, type EntrySource, type SemanticEntry, type SemanticSnapshot, type SemanticStore, type SemanticWorkspace } from './src/semantics';

export class SemanticError extends Error {
  constructor(message: string, readonly status = 400, readonly latest?: SemanticEntry | SemanticStore | Feedback | ExperienceDraft | ActionRecord) { super(message); }
}

type DraftSource = EntrySource & { contextId: string };
type ResolveInput = { taskId: string; dataset: Dataset; context: Context; expression?: string; explicit?: boolean; reuse?: string };
const directions = ['down', 'up'];
const explicitTime = /(\d{1,2}:\d{2})(?:–|—|-|~|至|到)(\d{1,2}:\d{2})/;
const timeTextHasExplicitRange = (text: string) => explicitTime.test(text);
const dimensions = ['time_slot', 'channel', 'product_mix', 'day'];

function decode<T>(row: { value?: unknown } | undefined): T | undefined {
  return typeof row?.value === 'string' ? JSON.parse(row.value) as T : undefined;
}

function checkText(value: unknown, name: string, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new SemanticError(`请填写有效的${name}。`);
  return value.trim();
}

function cleanEntry(input: EntryInput): EntryInput {
  if (!input || !Object.hasOwn(entryKinds, input.kind) || !Object.hasOwn(entryStatuses, input.status)) throw new SemanticError('条目类型或状态无效。');
  const entry: EntryInput = {
    kind: input.kind, title: checkText(input.title, '名称', 120), description: checkText(input.description, '说明', 2000), status: input.status,
    verified: input.verified === true, completed: input.completed === true, positive: input.positive === true,
  };
  if (entry.kind === 'metric_definition') {
    if (entry.status === 'pending') throw new SemanticError('指标口径仅支持启用或停用。');
    entry.unit = checkText(input.unit, '指标单位', 40);
    entry.dataFields = checkText(input.dataFields, '所需数据', 300);
    return entry;
  }
  for (const key of ['start', 'end', 'startTime', 'endTime', 'target', 'alias', 'channel', 'metric', 'direction', 'dimension', 'exception', 'actionKey'] as const) {
    const value = input[key];
    if (value) Object.assign(entry, { [key]: checkText(value, '条目条件', 300) });
  }
  if ((entry.start && !isDate(entry.start)) || (entry.end && !isDate(entry.end)) || (entry.start && entry.end && entry.start > entry.end)) throw new SemanticError('生效日期无效。');
  if (entry.startTime || entry.endTime || entry.kind === 'slot') {
    if (!(minuteOf(entry.startTime) < minuteOf(entry.endTime))) throw new SemanticError('请输入有效的时段起止时间。');
  }
  if (entry.kind === 'slot' && (!entry.target || !Object.hasOwn(slotBounds, entry.target))) throw new SemanticError('请选择对应的标准时段。');
  if (['channel', 'product'].includes(entry.kind) && (!entry.alias || !entry.target)) throw new SemanticError('请填写别名和标准名称。');
  if (entry.kind === 'event' && (!entry.start || !entry.end || !entry.target || !entry.channel || !entry.startTime || !entry.endTime)) throw new SemanticError('临时事件需要具体事项、日期、时段和渠道（全渠道可填写「全部」）。');
  if (entry.metric && !metricKeys.includes(entry.metric)) throw new SemanticError('指标无效。');
  if (entry.dimension && !dimensions.includes(entry.dimension)) throw new SemanticError('查询维度无效。');
  if (entry.direction && !directions.includes(entry.direction)) throw new SemanticError('变化方向无效。');
  if (entry.kind === 'action' && input.constraints !== undefined) {
    if (!Array.isArray(input.constraints) || input.constraints.length > 20) throw new SemanticError('行动约束无效。');
    entry.constraints = [...new Set(input.constraints.map((value) => checkText(value, '经营约束', 120)))].sort();
  }
  if (entry.kind === 'action' && (!entry.metric || !entry.target || !entry.alias)) throw new SemanticError('行动经验需要适用指标、已核实原因和可复用行动。');
  if (entry.kind === 'diagnosis' && (!entry.metric || !entry.dimension || !entry.direction)) throw new SemanticError('诊断经验需要指标、变化方向和优先查询维度。');
  return entry;
}

export function createSemantics(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  const schema = Number(db.prepare('PRAGMA user_version').get()?.user_version);
  if (schema > 3) throw new SemanticError('本机业务语义数据库版本较新。');
  function transaction<T>(write: () => T) {
    db.exec('BEGIN IMMEDIATE');
    try { const value = write(); db.exec('COMMIT'); return value; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (schema === 0) transaction(() => db.exec(`
    CREATE TABLE stores (id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK(scope IN ('demo', 'business')), value TEXT NOT NULL);
    CREATE TABLE dataset_store_bindings (id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), value TEXT NOT NULL);
    CREATE TABLE industry_entries (id TEXT PRIMARY KEY, store_id TEXT REFERENCES stores(id), value TEXT NOT NULL);
    CREATE TABLE store_profile_items (id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), value TEXT NOT NULL);
    CREATE TABLE agent_memories (id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), value TEXT NOT NULL);
    CREATE TABLE semantic_revisions (id TEXT NOT NULL, version INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(id, version));
    CREATE TABLE task_semantic_contexts (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, store_id TEXT NOT NULL REFERENCES stores(id), dataset_id TEXT NOT NULL, value TEXT NOT NULL);
    PRAGMA user_version = 1;
  `));

  if (schema < 2) transaction(() => db.exec(evolutionSchema + 'PRAGMA user_version = 2;'));

  if (schema < 3) transaction(() => db.exec(actionHistorySchema + 'PRAGMA user_version = 3;'));

  const tableFor = (kind: EntryInput['kind']) => kind === 'knowledge' || kind === 'metric_definition'
    ? 'industry_entries' : profileKinds.includes(kind) ? 'store_profile_items' : 'agent_memories';
  const getStore = (id: string) => decode<SemanticStore>(db.prepare('SELECT value FROM stores WHERE id = ?').get(id));
  const getBinding = (id: string) => decode<DatasetBinding>(db.prepare('SELECT value FROM dataset_store_bindings WHERE id = ?').get(id));
  const getSnapshot = (id: string) => decode<SemanticSnapshot>(db.prepare('SELECT value FROM task_semantic_contexts WHERE id = ?').get(id));
  const getRevision = (id: string, version: number) => decode<SemanticEntry>(db.prepare('SELECT value FROM semantic_revisions WHERE id = ? AND version = ?').get(id, version));
  const revision = (item: SemanticStore | SemanticEntry) => db.prepare('INSERT INTO semantic_revisions VALUES (?, ?, ?)').run(item.id, item.version, JSON.stringify(item));
  function entries(storeId: string) {
    return ['industry_entries', 'store_profile_items', 'agent_memories'].flatMap((table) => db.prepare(`SELECT value FROM ${table} WHERE store_id = ?`).all(storeId).map((row) => decode<SemanticEntry>(row)!));
  }
  function writeEntry(item: SemanticEntry) {
    db.prepare(`INSERT INTO ${tableFor(item.kind)} VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value`).run(item.id, item.storeId, JSON.stringify(item));
    revision(item);
    return item;
  }
  function saveStore(input: { id?: string; version?: number; scope: DataScope; name: string; timeZone: string }) {
    return transaction(() => {
      if (!['demo', 'business'].includes(input.scope)) throw new SemanticError('数据范围无效。');
      const current = input.id ? getStore(input.id) : undefined;
      if (input.id && (!current || current.scope !== input.scope)) throw new SemanticError('找不到该门店。', 404);
      if (current && current.version !== input.version) throw new SemanticError('门店档案已有新版，请核对后重试。', 409, current);
      const name = checkText(input.name, '门店名称', 120);
      const timeZone = checkText(input.timeZone, '时区', 80);
      try { new Intl.DateTimeFormat('zh-CN', { timeZone }); } catch { throw new SemanticError('请输入有效的时区，例如 Asia/Shanghai。'); }
      const item = { id: current?.id ?? randomUUID(), name, timeZone, scope: input.scope, version: (current?.version ?? 0) + 1, updatedAt: new Date().toISOString() };
      db.prepare('INSERT INTO stores VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value').run(item.id, item.scope, JSON.stringify(item));
      revision(item);
      return item;
    });
  }
  function bind(input: { datasetId: string; storeId: string; label: string; normalizationVersion?: string; scope: DataScope }) {
    const store = getStore(checkText(input.storeId, '门店', 200));
    const datasetId = checkText(input.datasetId, '数据版本', 600);
    if (!store || store.scope !== input.scope || (input.scope === 'business' && datasetId.startsWith('demo-'))) throw new SemanticError('数据来源和门店范围不匹配。');
    const existing = getBinding(datasetId);
    if (existing) {
      if (existing.storeId !== store.id) throw new SemanticError('该数据版本已绑定到另一家门店。', 409);
      return existing;
    }
    const binding = { datasetId, storeId: store.id, label: checkText(input.label, '数据来源', 300), normalizationVersion: input.normalizationVersion || 'orders-v1', boundAt: new Date().toISOString() };
    db.prepare('INSERT INTO dataset_store_bindings VALUES (?, ?, ?)').run(datasetId, store.id, JSON.stringify(binding));
    return binding;
  }
  const demo = demoDataset('orders');
  transaction(() => {
    if (!getStore(demo.store.id)) {
      const store: SemanticStore = { ...demo.store, timeZone: 'Asia/Shanghai', scope: 'demo', version: 1, updatedAt: new Date().toISOString() };
      db.prepare('INSERT INTO stores VALUES (?, ?, ?)').run(store.id, store.scope, JSON.stringify(store));
      revision(store);
      const defaults: EntryInput[] = [
        { kind: 'schedule', title: '日常营业', description: '每日 08:00–20:00。', startTime: '08:00', endTime: '20:00', status: 'enabled' },
        { kind: 'slot', title: '下午茶时段', alias: '下午', target: 'afternoon', description: '本店下午茶订单统计时段。', startTime: '14:00', endTime: '17:00', status: 'enabled' },
        { kind: 'channel', title: '平台外送', alias: '平台外送', target: '外卖', description: '收银表中的平台外送归入外卖渠道。', status: 'enabled' },
        { kind: 'constraint', title: '每日补货一次', description: '店内每天只能安排一次补货。', status: 'enabled' },
      ];
      for (const [index, item] of defaults.entries()) writeEntry({ ...item, id: `demo-profile-${index}`, storeId: store.id, version: 1, updatedAt: store.updatedAt, origin: 'demo' });
    }
    for (const scene of sceneKeys) bind({ datasetId: `demo-${scene}`, storeId: demo.store.id, label: '咖啡店演示数据', normalizationVersion, scope: 'demo' });
    for (const item of industryEntries) db.prepare('INSERT INTO industry_entries VALUES (?, NULL, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value').run(item.id, JSON.stringify(item));
  });

  function workspace(scope: DataScope, datasetId?: string, storeId?: string): SemanticWorkspace {
    if (!['demo', 'business'].includes(scope)) throw new SemanticError('数据范围无效。');
    const binding = datasetId ? getBinding(datasetId) : undefined;
    const stores = db.prepare('SELECT value FROM stores WHERE scope = ? ORDER BY id').all(scope).map((row) => decode<SemanticStore>(row)!);
    const store = stores.find((item) => item.id === (storeId || binding?.storeId));
    return { stores, store, binding: stores.some((item) => item.id === binding?.storeId) ? binding : undefined, entries: store ? [...entries(store.id), ...evolution.visibleDrafts(store.id)] : [] };
  }
  function saveEntry(storeId: string, input: EntryInput, id?: string, originalVersion?: number, restoreVersion?: number, source?: EntrySource) {
    return transaction(() => {
      if (!getStore(storeId)) throw new SemanticError('请先选择门店。');
      const items = entries(storeId);
      const current = id ? items.find((item) => item.id === id) : undefined;
      if (id && !current) throw new SemanticError('找不到该条目。', 404);
      if (current && current.version !== originalVersion) throw new SemanticError('条目已有新版，请核对后重试。', 409, current);
      if (current?.deletedAt || current?.rejectedAt) throw new SemanticError('请先从经验库恢复或重新审核该经验。', 409);
      const restore = current && restoreVersion ? getRevision(current.id, restoreVersion) : undefined;
      if (restoreVersion && !restore) throw new SemanticError('找不到所选历史版本。', 404);
      if (restore?.deletedAt || restore?.rejectedAt) throw new SemanticError('该历史版本记录的是删除或驳回操作。', 409);
      const update = cleanEntry(restore ?? input);
      if (current && current.kind !== update.kind) throw new SemanticError('条目类型不能修改。');
      if (update.kind === 'metric_definition') {
        const name = normalizeTerm(update.title);
        if (industryEntries.some((item) => 'metric' in item && normalizeTerm(item.title) === name)) {
          throw new SemanticError('该名称已用于内置指标，请改用其他名称。');
        }
        if (items.some((item) => item.kind === update.kind && item.id !== id && normalizeTerm(item.title) === name)) {
          throw new SemanticError('本店已有同名指标口径，请编辑已有条目。', 409);
        }
      }
      const provenance = source ?? current?.source;
      if (experienceKinds.includes(update.kind) && update.status === 'enabled' && (!provenance?.evidence.length || !update.verified)) throw new SemanticError('启用经验前，请核实内容并关联来源任务证据。');
      const saved = writeEntry({ ...update, id: current?.id ?? randomUUID(), storeId, version: (current?.version ?? 0) + 1,
        updatedAt: new Date().toISOString(), source: restore?.source ?? provenance, origin: provenance ? 'task' : 'owner' });
      if (current) evolution.preserveSupport(current, saved, restore);
      return saved;
    });
  }
  function history(storeId: string, id: string) {
    if (!entries(storeId).some((item) => item.id === id)) throw new SemanticError('找不到该条目。', 404);
    return db.prepare('SELECT value FROM semantic_revisions WHERE id = ? ORDER BY version DESC').all(id).map((row) => decode<SemanticEntry>(row)!);
  }
  function propose(input: EntryInput, source: DraftSource) {
    const row = db.prepare('SELECT task_id, value FROM task_semantic_contexts WHERE id = ?').get(source.contextId);
    const context = decode<SemanticSnapshot>(row)?.context;
    if (!context || row?.task_id !== source.taskId || context.datasetId !== source.datasetId) throw new SemanticError('找不到草稿对应的任务和查询记录。');
    if (!Array.isArray(source.evidence) || !source.evidence.length || source.evidence.some((item) => typeof item !== 'string' || !item.trim() || item.length > 1000)) throw new SemanticError('草稿需要引用当前任务的证据。');
    const current = entries(context.storeId).find((item) => item.kind === input.kind && item.source?.taskId === source.taskId
      && !item.source.feedbackId && item.source.datasetId === source.datasetId && (input.kind === 'diagnosis' || input.kind === 'action' || normalizeTerm(item.title) === normalizeTerm(input.title)));
    if (current && current.status !== 'pending') {
      const next = cleanEntry({ ...input, status: 'pending' });
      if (JSON.stringify(cleanEntry({ ...current, status: 'pending' })) === JSON.stringify(next)) return current;
      if (current.status === 'enabled') throw new SemanticError('已有生效经验，请通过本轮反馈生成待确认新版。', 409);
      if (current.status === 'disabled') throw new SemanticError('这条记忆已停用，请在维护页修正或恢复。');
    }
    const { contextId: _contextId, ...provenance } = source;
    return saveEntry(context.storeId, { ...input, status: 'pending' }, current?.id, current?.version, undefined, provenance);
  }
  function resolve({ taskId, dataset, context, expression = '', explicit, reuse }: ResolveInput): SemanticSnapshot {
    checkText(taskId, '任务标识', 200);
    if (!dataset || !context || !Array.isArray(dataset.orders) || !Array.isArray(dataset.completeDates) || context.datasetId !== dataset.id || !metricKeys.includes(context.metric)) throw new SemanticError('查询范围无效。');
    for (const range of [context.current, context.previous]) {
      if (!range || !isDate(range.start) || !isDate(range.end) || dateCount(range) < 1 || dateCount(range) > 366) throw new SemanticError('查询日期范围无效，最长 366 天。');
    }
    if (dateCount(context.current) !== dateCount(context.previous)) throw new SemanticError('两期应使用等长的查询周期。');
    const saved = reuse ? getSnapshot(reuse) : undefined;
    if (saved?.context.datasetId === dataset.id && db.prepare('SELECT task_id FROM task_semantic_contexts WHERE id = ?').get(reuse!)?.task_id === taskId) return saved;
    const scope = dataset.source.kind === 'demo' ? 'demo' : 'business';
    const workspaceData = workspace(scope, dataset.id);
    const store = workspaceData.store;
    const [earlier, later] = [context.previous.start < context.current.start ? context.previous.start : context.current.start, context.previous.end > context.current.end ? context.previous.end : context.current.end];
    const items = workspaceData.entries.filter((item) => item.status === 'enabled');
    const rules = profileRules(items, context.current);
    const previousRules = profileRules(items, context.previous);
    const spanItems = items.filter((item) => (!item.start || item.start <= later) && (!item.end || item.end >= earlier));
    const issues: SemanticSnapshot['issues'] = [];
    const text = normalizeTerm(expression);
    const has = (term?: string) => Boolean(term && text.includes(normalizeTerm(term)));
    const metricMatches = explicit ? [] : matchingMetrics(expression, spanItems);
    if (metricMatches.length > 1) issues.push({ field: 'metric', message: '提问涉及多项指标，请选择要先看的指标。', options: metricMatches });
    const matchingSlots = spanItems.filter((item) => item.kind === 'slot' && (has(item.title) || has(item.alias)));
    const selectedSlots = [...new Set(matchingSlots.map((item) => item.target as TimeSlot))];
    const channelAliases = spanItems.filter((item) => item.kind === 'channel' && has(item.alias));
    const availableChannels = datasetOptions(dataset, { ...context, rules }).channels;
    const termChannels = [...new Set([...channelAliases.map((item) => item.target!), ...availableChannels.filter((channel) => has(channel) && !channelAliases.some((item) => normalizeTerm(item.alias!).includes(normalizeTerm(channel))))])];
    const defaults = /下午/.test(text) ? 'afternoon' : /上午/.test(text) ? 'morning' : /午间/.test(text) ? 'midday' : /晚间/.test(text) ? 'evening' : '';
    const { filters } = context;
    if (selectedSlots.length > 1 && !timeTextHasExplicitRange(text)) issues.push({ field: 'time', message: '匹配到多个常用时段，请确认。', options: matchingSlots.map((item) => item.title) });
    if (termChannels.length > 1) issues.push({ field: 'channel', message: '匹配到多个渠道，请确认。', options: termChannels });
    const slot = timeTextHasExplicitRange(text) ? filters.timeSlot : selectedSlots[0] ?? (defaults || filters.timeSlot);
    const channel = termChannels[0] ?? (rules.channels.find((item) => item.raw === normalizeTerm(filters.channel))?.canonical || filters.channel);
    const time = text.match(explicitTime);
    const timeRange = time ? { start: minuteOf(time[1].padStart(5, '0')), end: minuteOf(time[2].padStart(5, '0')) } : filters.timeRange;
    if (timeRange && !(timeRange.start >= 0 && timeRange.end <= 1440 && timeRange.start < timeRange.end)) throw new SemanticError('时段起止无效。');
    const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;
    const slotItems = spanItems.filter((item) => item.kind === 'slot' && item.target === slot);
    const mappings = new Map<string, Set<string>>();
    for (const item of spanItems.filter((item) => item.kind === 'channel')) {
      const raw = normalizeTerm(item.alias!);
      const targets = mappings.get(raw) ?? new Set<string>();
      targets.add(item.target!);
      mappings.set(raw, targets);
    }
    for (const [raw, targets] of mappings) {
      if (targets.size > 1) {
        rules.channels = rules.channels.filter((item) => item.raw !== raw);
        if (channel && targets.has(channel)) issues.push({ field: 'channel', message: '渠道映射在所选期间有多个指向，请核对门店档案。', options: [...targets] });
      }
    }
    if (slot && slot !== 'other' && !timeRange) {
      const a = rules.slots[slot] ?? slotBounds[slot];
      const b = previousRules.slots[slot] ?? slotBounds[slot];
      if (a.start !== b.start || a.end !== b.end || slotItems.some((item) => !dayApplies(item, context.current.start) || !dayApplies(item, context.previous.end))) {
        issues.push({ field: 'schedule', message: '两期常用时段安排有变化，请明确指定用于两期比较的同一个时段。', options: slotItems.map((item) => `${item.title} ${item.startTime}–${item.endTime}`) });
      }
      if (slotItems.some((item) => slotItems.some((other) => other.id !== item.id && (other.startTime !== item.startTime || other.endTime !== item.endTime) && overlaps(a, b)))) {
        issues.push({ field: 'time', message: '该时段有多项配置，请明确起止时间。', options: slotItems.map((item) => `${item.startTime}–${item.endTime}`) });
      }
    }
    const schedule = spanItems.filter((item) => item.kind === 'schedule');
    const scheduleFor = (range: Context['current']) => schedule.filter((item) => dayApplies(item, range.start) || dayApplies(item, range.end)).map((item) => `${item.title} ${item.startTime ?? ''}–${item.endTime ?? ''}`);
    const currentSchedule = scheduleFor(context.current);
    const previousSchedule = scheduleFor(context.previous);
    if (slot && !timeRange && JSON.stringify(currentSchedule) !== JSON.stringify(previousSchedule)) {
      issues.push({ field: 'schedule', message: '两期营业安排有变化，请确认两期共同的比较时段。', options: [`本期 ${currentSchedule.join('、') || '未登记'}`, `对比期 ${previousSchedule.join('、') || '未登记'}`] });
    }
    const id = store ? randomUUID() : '';
    const resolved: Context = { ...context, storeId: store?.id ?? dataset.store.id, storeName: store?.name ?? dataset.store.name,
      metric: metricMatches.length === 1 ? metricMatches[0] : context.metric, filters: { channel, timeSlot: slot, timeRange }, rules, metricVersion, semanticContextId: id || undefined };
    const available = datasetOptions(dataset, resolved).dimensions;
    const customMetrics = matchingMetricDefinitions(expression, spanItems);
    const matched = spanItems.flatMap((item) => {
      if (profileKinds.includes(item.kind) || item.kind === 'knowledge') return [{ entry: item }];
      const result = memoryMatches(item, resolved, dataset.source.kind === 'demo' ? dataset.source.scene : undefined);
      return result ? [result] : [];
    }).sort((a, b) => b.entry.updatedAt.localeCompare(a.entry.updatedAt));
    const snapshot: SemanticSnapshot = { id, storeVersion: store?.version, context: resolved,
      entries: [...customMetrics.map((entry) => ({ entry })), ...matched.filter(({ entry }) => entry.kind !== 'diagnosis' && entry.kind !== 'action')],
      issues, available, metricVersion };
    if (id && store) db.prepare('INSERT INTO task_semantic_contexts VALUES (?, ?, ?, ?, ?)').run(id, taskId, store.id, dataset.id, JSON.stringify(snapshot));
    return snapshot;
  }
  function specificity(entry: SemanticEntry) {
    return Number(Boolean(entry.channel && entry.channel !== '全部')) + Number(Boolean(entry.startTime))
      + Number(Boolean(entry.start || entry.end)) + (entry.constraints?.length ?? 0);
  }
  function rankRecall(a: RecallCandidate, b: RecallCandidate) {
    return specificity(b.entry) - specificity(a.entry) || b.entry.updatedAt.localeCompare(a.entry.updatedAt) || a.entry.id.localeCompare(b.entry.id);
  }
  function scopeSkip(entry: SemanticEntry, context: Context) {
    if (entry.channel && entry.channel !== '全部' && !context.filters.channel) return '当前查询未限定适用渠道。';
    if (entry.startTime && !(context.filters.timeSlot || context.filters.timeRange)) return '当前查询未限定适用时段。';
    if (entry.startTime && entry.endTime) {
      const slot = context.filters.timeSlot;
      const range = context.filters.timeRange ?? (slot && slot !== 'other' ? context.rules?.slots[slot] ?? slotBounds[slot] : undefined);
      if (!range || range.start < minuteOf(entry.startTime) || range.end > minuteOf(entry.endTime)) return '当前时段超出经验的适用范围。';
    }
    if (!memoryMatches(entry, context)) return '当前日期或渠道不在适用范围。';
  }
  function prioritize(snapshot: SemanticSnapshot, summary: Summary) {
    if (!snapshot.id || !isComparable(summary)) return snapshot;
    const { context } = snapshot;
    const value = percentChange(summary.current[context.metric], summary.previous[context.metric]);
    const direction = value === null || value === 0 ? undefined : value < 0 ? 'down' : 'up';
    const fallback = selectDimension(context, summary);
    const considered = entries(context.storeId).filter((entry) => entry.kind === 'diagnosis' && experienceStatus(entry) === 'enabled' && entry.verified && entry.metric === context.metric)
      .map((entry): RecallCandidate => {
        const exclusion = entry.direction !== direction ? '本次指标的变化方向不符。' : !entry.dimension || !snapshot.available.includes(entry.dimension) ? '数据缺少所需的查询字段。'
          : entry.exception && normalizeTerm(context.filters.channel) === normalizeTerm(entry.exception) ? '当前渠道属于经验例外。' : scopeSkip(entry, context);
        return { entry, status: exclusion ? 'skipped' : 'matched', reason: exclusion ?? '指标、方向和范围符合。' };
      }).sort(rankRecall);
    const matched = considered.filter((item) => item.status === 'matched').slice(0, 3);
    const selected = matched[0]?.entry;
    const firstDimension = selected?.dimension ?? fallback;
    const updated = { ...snapshot, firstDimension, diagnosisRecall: [...matched, ...considered.filter((item) => item.status === 'skipped').slice(0, 8)],
      entries: [...snapshot.entries.filter(({ entry }) => entry.kind !== 'diagnosis'), ...(selected ? [{ entry: selected }] : [])] };
    db.prepare('UPDATE task_semantic_contexts SET value = ? WHERE id = ?').run(JSON.stringify(updated), snapshot.id);
    return updated;
  }
  function actionCandidates(snapshot: SemanticSnapshot, confirmed: Confirmation) {
    const reason = confirmed === 'stockout' ? '提前售罄' : '库存正常';
    const constraints = snapshot.entries.filter(({ entry }) => entry.kind === 'constraint').map(({ entry }) => normalizeTerm(entry.title));
    return entries(snapshot.context.storeId).filter((entry) => entry.kind === 'action' && experienceStatus(entry) === 'enabled' && entry.verified && entry.metric === snapshot.context.metric)
      .map((entry): RecallCandidate => {
        const exclusion = normalizeTerm(entry.target ?? '') !== reason ? '已核实原因不同。'
          : entry.constraints?.some((constraint) => !constraints.includes(normalizeTerm(constraint))) ? '缺少该行动所需的门店约束。'
          : entry.exception && constraints.includes(normalizeTerm(entry.exception)) ? '当前经营条件属于经验例外。' : scopeSkip(entry, snapshot.context);
        return { entry, status: exclusion ? 'skipped' : 'matched', reason: exclusion ?? '符合已核实原因和门店约束。' };
      }).sort(rankRecall);
  }
  function matchAction(contextId: string, taskId: string, confirmed: Confirmation) {
    const row = db.prepare('SELECT task_id, value FROM task_semantic_contexts WHERE id = ?').get(contextId);
    const snapshot = decode<SemanticSnapshot>(row);
    if (!snapshot || row?.task_id !== taskId || !['stockout', 'stock-ok'].includes(confirmed)) throw new SemanticError('找不到本轮行动的业务上下文。');
    const found = actionCandidates(snapshot, confirmed).find(({ status }) => status === 'matched');
    return { ...snapshot, entries: [...snapshot.entries.filter(({ entry }) => entry.kind !== 'action'), ...(found ? [{ entry: found.entry }] : [])] };
  }
  function resolveDemo(input: ResolveInput) {
    const snapshot = resolve(input);
    return snapshot.issues.length || input.reuse ? snapshot : prioritize(snapshot, queryMetrics(input.dataset, snapshot.context));
  }
  const evolution = createEvolution(db, { transaction, getStore, getBinding, getSnapshot, entries, cleanEntry, writeEntry, actionCandidates });
  function analyzeRound(input: ResolveInput & { roundId: string; title: string; retryRoundId?: string }) {
    const retry = input.retryRoundId ? evolution.retryReport(input.taskId, input.retryRoundId, input.dataset.id) : undefined;
    const snapshot = retry?.semantics ?? resolveDemo({ ...input, explicit: true });
    if (snapshot.issues.length) return { snapshot };
    const report = analyze(input.dataset, snapshot.context, retry, snapshot);
    const newCalls = report.calls.slice(retry?.calls.length ?? 0).map((call) => evolution.trackCall(input.taskId, input.roundId, {
      ...call, id: randomUUID(), ...(retry && call.tool === 'query_breakdown' ? { retryOf: retry.calls.find(({ tool, status }) => tool === 'query_breakdown' && status === 'error')?.id } : {}),
    }, snapshot));
    report.calls = [...(retry?.calls ?? []), ...newCalls];
    evolution.registerRound(input.taskId, input.roundId, input.title, report);
    return { snapshot, report, newCalls };
  }
  return { close: () => db.close(), evolution, analyzeRound, workspace, saveStore, bind, saveEntry, history, propose, resolve, resolveDemo, prioritize, matchAction, getSnapshot };
}
export type BusinessSemantics = ReturnType<typeof createSemantics>;
