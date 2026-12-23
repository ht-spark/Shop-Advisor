import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { analyze, demoDataset, selectDimension, type Confirmation } from '../src/demo';
import { createMemoryFiles, extractExplicitMemory, isStoreMemory, memorySchema, preferenceEvidence, sameMemoryScope, type MemoryBatch, type MemoryCandidate, type MemoryInput } from './businessMemory';
import { actionHistorySchema, createEvolution, evolutionSchema, progressSchema } from './businessEvolution';
import { createWiki, wikiSchema } from './businessWiki';
import type { ActionRecord, ExperienceDraft, Feedback, RecallCandidate } from '../src/evolution';
import { fillKinds, type AssistantSource, type AssistantTarget, type FillCandidate, type FillConfirm, type FillDraft, type FillEdit, type FillIdentity, type FillInput, type FillProposal, type FillReceipt, type FillState, type StoreFill, type StoreFillEdit, type StoreFillProposal } from '../src/assistantProtocol';
import { datasetOptions, dateCount, isComparable, isDate, metricKeys, metricVersion, percentChange, queryMetrics, sceneKeys, shiftDate, slotBounds, type Context, type Dataset, type Summary, type TimeSlot } from '../src/orders';
import { dayApplies, emptyStoreDatasetId, isEmptyStoreDataset, entryKinds, entryStatuses, experienceKinds, experienceStatus, isConversationPreference, matchingMetricDefinitions, matchingMetrics, memoryKinds, memoryMatches, minuteOf, normalizationVersion, normalizeTerm, profileKinds, profileRules, type AnalysisStores, type DatasetBinding, type DataScope, type EntryInput, type EntrySource, type MemoryOverview, type SemanticEntry, type SemanticSnapshot, type SemanticStore, type SemanticWorkspace } from '../src/semantics';
import { cleanEdition } from '../src/buildEdition';
import type { StoreDeletion } from '../src/semantics';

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
  if (fillKinds.some((kind) => kind === entry.kind)) {
    delete entry.verified;
    if (entry.status === 'pending') entry.status = 'disabled';
  }
  if (entry.kind === 'metric_definition') {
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
  if (isStoreMemory(entry.kind)) {
    entry.preference = entry.kind === 'fact' && input.preference === true;
    if (input.tags !== undefined) {
      if (!Array.isArray(input.tags) || input.tags.length > 8) throw new SemanticError('主题标签最多八个。');
      entry.tags = [...new Set(input.tags.map((tag) => checkText(tag, '主题标签', 48)))];
    }
    if (input.experienceId) entry.experienceId = checkText(input.experienceId, '经验引用', 200);
  }
  return entry;
}

export function createSemantics(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000; PRAGMA secure_delete = ON;');
  const schema = Number(db.prepare('PRAGMA user_version').get()?.user_version);
  if (schema > 10) throw new SemanticError('本机业务语义数据库版本较新。');
  const memory = createMemoryFiles(db, path === ':memory:' ? undefined : join(dirname(path), 'memory'));
  const dirtySummaries = new Set<string>();
  function transaction<T>(write: () => T) {
    db.exec('BEGIN IMMEDIATE');
    let value: T;
    try { value = write(); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); dirtySummaries.clear(); throw error; }
    const pending = [...dirtySummaries];
    dirtySummaries.clear();
    for (const id of pending) {
      const store = getStore(id);
      if (store) memory.summary(store, entries(id).filter((entry) => isStoreMemory(entry.kind)), todayFor(store));
    }
    return value;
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
  const readStore = (id: string) => decode<SemanticStore>(db.prepare('SELECT value FROM stores WHERE id = ?').get(id));
  const getStore = (id: string) => {
    const store = readStore(id);
    return store?.deletedAt ? undefined : store;
  };
  const getBinding = (id: string) => decode<DatasetBinding>(db.prepare('SELECT value FROM dataset_store_bindings WHERE id = ?').get(id));
  function assertDatasetStoreActive(datasetId: string) {
    if (db.prepare("SELECT 1 FROM store_deletions, json_each(store_deletions.value, '$.datasetIds') AS dataset WHERE dataset.value = ? LIMIT 1").get(datasetId)) {
      throw new SemanticError('该订单版本已随门店永久删除。', 409);
    }
    const binding = getBinding(datasetId);
    if (binding && !getStore(binding.storeId)) throw new SemanticError('当前订单所属门店已删除。恢复门店后可继续分析。', 409);
  }
  const getSnapshot = (id: string) => decode<SemanticSnapshot>(db.prepare('SELECT value FROM task_semantic_contexts WHERE id = ?').get(id));
  const getRevision = (id: string, version: number) => materialize(decode<SemanticEntry>(db.prepare('SELECT value FROM semantic_revisions WHERE id = ? AND version = ?').get(id, version)));
  const revision = (item: SemanticStore | SemanticEntry) => db.prepare('INSERT INTO semantic_revisions VALUES (?, ?, ?)').run(item.id, item.version, JSON.stringify(item));
  function materialize(entry?: SemanticEntry) {
    if (!entry || !isStoreMemory(entry.kind)) return entry;
    const store = readStore(entry.storeId);
    return store && memory.hydrate(store, entry);
  }
  function entries(storeId: string): SemanticEntry[] {
    if (!getStore(storeId)) return [];
    return ['industry_entries', 'store_profile_items', 'agent_memories'].flatMap((table) => db.prepare(`SELECT value FROM ${table} WHERE store_id = ?`).all(storeId)
      .map((row) => materialize(decode<SemanticEntry>(row))!).filter(Boolean).map((entry): SemanticEntry => {
        if (!fillKinds.some((kind) => kind === entry.kind)) return entry;
        const { verified: _verified, conflicts: _conflicts, ...background } = entry;
        return background.status === 'pending' ? { ...background, status: 'disabled' } : background;
      }));
  }
  function todayFor(store: SemanticStore) {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: store.timeZone || 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format();
  }
  function writeEntry(item: SemanticEntry) {
    let indexed = item;
    if (isStoreMemory(item.kind)) {
      const store = getStore(item.storeId);
      if (!store) throw new SemanticError('该门店已不可用。', 409);
      memory.write(store, item);
      indexed = { ...item, description: '' };
      dirtySummaries.add(store.id);
    }
    db.prepare(`INSERT INTO ${tableFor(item.kind)} VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value`).run(item.id, item.storeId, JSON.stringify(indexed));
    revision(indexed);
    return item;
  }
  function storeDetails(input: { scope: DataScope; name: string; timeZone: string }) {
    if (!['demo', 'business'].includes(input.scope) || (cleanEdition && input.scope !== 'business')) throw new SemanticError('数据范围无效。');
    const name = checkText(input.name, '门店名称', 120);
    const timeZone = input.timeZone === '' && input.scope === 'demo' ? '' : checkText(input.timeZone, '时区', 80);
    try { new Intl.DateTimeFormat('zh-CN', { timeZone: timeZone || undefined }); } catch { throw new SemanticError('请输入有效的时区，例如 Asia/Shanghai。'); }
    return { name, timeZone, scope: input.scope };
  }
  function writeStore(input: { id?: string; version?: number; scope: DataScope; name: string; timeZone: string }, assistantSources?: AssistantSource[]) {
    const details = storeDetails(input);
    const current = input.id ? getStore(input.id) : undefined;
    if (input.id && (!current || current.scope !== input.scope)) throw new SemanticError('找不到该门店。', 404);
    if (current && current.version !== input.version) throw new SemanticError('门店档案已有新版，请核对后重试。', 409, current);
    const sources = assistantSources ?? current?.assistantSources;
    const item = { ...details, id: current?.id ?? randomUUID(), version: (current?.version ?? 0) + 1, updatedAt: new Date().toISOString(),
      ...(sources ? { assistantSources: sources } : {}) };
    db.prepare('INSERT INTO stores VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value').run(item.id, item.scope, JSON.stringify(item));
    revision(item);
    return item;
  }
  const saveStore = (input: Parameters<typeof writeStore>[0]) => transaction(() => writeStore(input));
  function changeStoreStatus(input: { id: string; version: number; scope: DataScope; operation: 'delete' | 'restore' }) {
    return transaction(() => {
      if (input.operation !== 'delete' && input.operation !== 'restore') throw new SemanticError('门店操作无效。');
      const store = readStore(checkText(input.id, '门店', 200));
      if (!store || store.scope !== input.scope) throw new SemanticError('找不到该门店。', 404);
      const deleted = input.operation === 'delete';
      if (store.version !== input.version) throw new SemanticError('门店已有变更，请刷新列表后重试。', 409, store);
      if (Boolean(store.deletedAt) === deleted) return store;
      const updatedAt = new Date().toISOString();
      const updated = { ...store, version: store.version + 1, updatedAt, deletedAt: deleted ? updatedAt : undefined };
      db.prepare('UPDATE stores SET value = ? WHERE id = ?').run(JSON.stringify(updated), store.id);
      revision(updated);
      return updated;
    });
  }
  function bind(input: { datasetId: string; storeId: string; label: string; normalizationVersion?: string; scope: DataScope }) {
    const store = getStore(checkText(input.storeId, '门店', 200));
    const datasetId = checkText(input.datasetId, '数据版本', 600);
    if (isEmptyStoreDataset(datasetId)) throw new SemanticError('请选择本店导入的订单文件。');
    if (!store || store.scope !== input.scope || (input.scope === 'business' && datasetId.startsWith('demo-'))) throw new SemanticError('数据来源和门店范围不匹配。');
    const existing = getBinding(datasetId);
    if (existing) {
      if (existing.storeId !== store.id) throw new SemanticError('该数据版本已绑定到另一家门店。', 409);
      return existing;
    }
    assertDatasetStoreActive(datasetId);
    const binding = { datasetId, storeId: store.id, label: checkText(input.label, '数据来源', 300), normalizationVersion: input.normalizationVersion || 'orders-v1', boundAt: new Date().toISOString() };
    db.prepare('INSERT INTO dataset_store_bindings VALUES (?, ?, ?)').run(datasetId, store.id, JSON.stringify(binding));
    return binding;
  }
  if (schema < 4) transaction(() => {
    db.exec(`
      DELETE FROM industry_entries WHERE store_id IS NULL;
      DELETE FROM store_profile_items
        WHERE json_extract(value, '$.origin') = 'demo'
           OR (json_extract(value, '$.status') = 'pending' AND json_extract(value, '$.origin') = 'task');
      PRAGMA user_version = 4;
    `);
    const seeded = cleanEdition ? undefined : getStore(demoDataset('orders').store.id);
    if (seeded?.version === 1 && seeded.timeZone === 'Asia/Shanghai') {
      const updated = { ...seeded, timeZone: '', version: 2, updatedAt: new Date().toISOString() };
      db.prepare('UPDATE stores SET value = ? WHERE id = ?').run(JSON.stringify(updated), updated.id);
      revision(updated);
    }
  });

  if (schema < 5) transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS analysis_task_stores (task_id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id));
    CREATE INDEX IF NOT EXISTS semantic_contexts_by_task ON task_semantic_contexts(task_id);
    PRAGMA user_version = 5;
  `));

  if (schema < 6) transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_drafts (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, session_id TEXT NOT NULL, value TEXT NOT NULL, UNIQUE(client_id, session_id));
    CREATE TABLE IF NOT EXISTS assistant_receipts (draft_id TEXT NOT NULL REFERENCES assistant_drafts(id), request_id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(draft_id, request_id));
    PRAGMA user_version = 6;
  `));

  if (schema < 7) transaction(() => {
    db.exec(memorySchema);
    const versions = db.prepare("SELECT value FROM semantic_revisions WHERE json_extract(value, '$.kind') IN ('fact', 'event', 'follow_up') ORDER BY id, version").all();
    for (const row of versions) {
      const entry = decode<SemanticEntry>(row)!;
      const store = readStore(entry.storeId);
      if (!store || typeof entry.description !== 'string') throw new SemanticError('旧记忆缺少正文或门店，无法迁移。');
      if (!db.prepare('SELECT 1 FROM memory_versions WHERE entry_id = ? AND version = ?').get(entry.id, entry.version)) {
        memory.write(store, entry);
        if (memory.hydrate(store, entry).unavailable) throw new SemanticError('记忆文件迁移校验失败。');
      }
      const indexed = JSON.stringify({ ...entry, description: '' });
      db.prepare('UPDATE semantic_revisions SET value = ? WHERE id = ? AND version = ?').run(indexed, entry.id, entry.version);
      db.prepare("UPDATE agent_memories SET value = ? WHERE id = ? AND json_extract(value, '$.version') = ?").run(indexed, entry.id, entry.version);
      dirtySummaries.add(store.id);
    }
    db.exec('PRAGMA user_version = 7;');
  });

  if (schema < 8) transaction(() => db.exec(progressSchema + 'PRAGMA user_version = 8;'));
  if (schema < 9) transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS store_deletions (id TEXT PRIMARY KEY, scope TEXT NOT NULL, value TEXT NOT NULL);
    PRAGMA user_version = 9;
  `));
  if (schema < 10) transaction(() => db.exec(wikiSchema + 'PRAGMA user_version = 10;'));

  function purgeStore(input: { id: string; version: number; scope: DataScope }) {
    const id = checkText(input.id, '门店', 200);
    if (!/^[a-zA-Z0-9_-]{1,200}$/.test(id)) throw new SemanticError('门店标识无效。');
    return transaction(() => {
      const prior = decode<StoreDeletion>(db.prepare('SELECT value FROM store_deletions WHERE id = ? AND scope = ?').get(id, input.scope));
      if (prior) return prior;
      const store = readStore(id);
      if (!store || store.scope !== input.scope) throw new SemanticError('找不到该门店。', 404);
      if (store.version !== input.version) throw new SemanticError('门店已有变更，请重新核对。', 409, store);

      const ids = (sql: string, ...args: string[]) => db.prepare(sql).all(...args).map((row) => String(row.id));
      const datasetIds = ids('SELECT id FROM dataset_store_bindings WHERE store_id = ? UNION SELECT id FROM progress_order_datasets WHERE store_id = ?', id, id);
      const taskIds = ids(`
        SELECT task_id AS id FROM analysis_task_stores WHERE store_id = ?
        UNION SELECT task_id FROM task_semantic_contexts WHERE store_id = ?
        UNION SELECT task_id FROM evolution_rounds WHERE json_extract(value, '$.context.storeId') = ?
        UNION SELECT json_extract(value, '$.taskId') FROM action_progress WHERE store_id = ?
      `, id, id, id, id);
      const entryIds = ids(`
        SELECT id FROM industry_entries WHERE store_id = ? UNION SELECT id FROM store_profile_items WHERE store_id = ?
        UNION SELECT id FROM agent_memories WHERE store_id = ? UNION SELECT id FROM evolution_drafts WHERE store_id = ?
      `, id, id, id, id);
      const roundIds = JSON.stringify(ids(`
        SELECT id FROM evolution_rounds WHERE task_id IN (SELECT value FROM json_each(?))
        UNION SELECT round_id FROM evolution_uses WHERE json_extract(value, '$.taskId') IN (SELECT value FROM json_each(?))
      `, JSON.stringify(taskIds), JSON.stringify(taskIds)));
      const feedbackIds = JSON.stringify(ids("SELECT id FROM evolution_feedback WHERE round_id IN (SELECT value FROM json_each(?)) OR json_extract(value, '$.storeId') = ?", roundIds, id));
      const actionIds = JSON.stringify(ids('SELECT id FROM evolution_actions WHERE round_id IN (SELECT value FROM json_each(?))', roundIds));
      const drafts = ids(`
        SELECT id FROM assistant_drafts WHERE json_extract(value, '$.target.storeId') = ? OR json_extract(value, '$.store.id') = ?
        UNION SELECT draft_id FROM assistant_receipts WHERE json_extract(value, '$.store.id') = ?
      `, id, id, id);
      const draftIds = JSON.stringify(drafts);
      const sessionIds = ids('SELECT DISTINCT session_id AS id FROM assistant_drafts WHERE id IN (SELECT value FROM json_each(?))', draftIds);
      const entries = JSON.stringify(entryIds);
      const wikiIds = JSON.stringify(ids('SELECT id FROM wiki_articles WHERE store_id = ? UNION SELECT id FROM wiki_drafts WHERE store_id = ?', id, id));
      db.prepare('DELETE FROM wiki_revisions WHERE id IN (SELECT value FROM json_each(?))').run(wikiIds);
      db.prepare("DELETE FROM wiki_requests WHERE json_extract(signature, '$.storeId') = ?").run(id);
      db.prepare(`
        DELETE FROM evolution_requests WHERE json_extract(value, '$.storeId') = ? OR json_extract(signature, '$.storeId') = ?
          OR json_extract(signature, '$.taskId') IN (SELECT value FROM json_each(?))
          OR json_extract(signature, '$.roundId') IN (SELECT value FROM json_each(?))
      `).run(id, id, JSON.stringify(taskIds), roundIds);
      db.prepare('DELETE FROM evolution_support WHERE memory_id IN (SELECT value FROM json_each(?)) OR feedback_id IN (SELECT value FROM json_each(?))').run(entries, feedbackIds);
      db.prepare('DELETE FROM evolution_uses WHERE round_id IN (SELECT value FROM json_each(?)) OR memory_id IN (SELECT value FROM json_each(?))').run(roundIds, entries);
      db.prepare('DELETE FROM evolution_feedback_versions WHERE id IN (SELECT value FROM json_each(?))').run(feedbackIds);
      db.prepare('DELETE FROM evolution_feedback WHERE id IN (SELECT value FROM json_each(?))').run(feedbackIds);
      db.prepare('DELETE FROM evolution_action_revisions WHERE id IN (SELECT value FROM json_each(?))').run(actionIds);
      db.prepare('DELETE FROM evolution_actions WHERE id IN (SELECT value FROM json_each(?))').run(actionIds);
      db.prepare('DELETE FROM evolution_rounds WHERE id IN (SELECT value FROM json_each(?))').run(roundIds);
      db.prepare('DELETE FROM assistant_receipts WHERE draft_id IN (SELECT value FROM json_each(?))').run(draftIds);
      db.prepare('DELETE FROM assistant_drafts WHERE id IN (SELECT value FROM json_each(?))').run(draftIds);
      db.prepare("DELETE FROM semantic_revisions WHERE id = ? OR json_extract(value, '$.storeId') = ? OR id IN (SELECT value FROM json_each(?))").run(id, id, entries);
      for (const table of ['evolution_drafts', 'action_progress', 'progress_order_datasets', 'memory_inbox', 'memory_versions',
        'task_semantic_contexts', 'analysis_task_stores', 'industry_entries', 'store_profile_items', 'agent_memories', 'dataset_store_bindings',
        'wiki_articles', 'wiki_drafts', 'wiki_topics', 'wiki_log', 'wiki_ingested']) {
        db.prepare(`DELETE FROM ${table} WHERE store_id = ?`).run(id);
      }
      db.prepare('DELETE FROM stores WHERE id = ?').run(id);
      const deleted = { storeId: id, datasetIds, taskIds, sessionIds };
      db.prepare('INSERT INTO store_deletions VALUES (?, ?, ?)').run(id, store.scope, JSON.stringify(deleted));
      return deleted;
    });
  }

  function clearStoreFiles(id: string, nativeRoot: string, analysisRoot: string) {
    const row = db.prepare('SELECT scope FROM store_deletions WHERE id = ?').get(id);
    if (!row) return;
    memory.removeStore({ id, scope: row.scope as DataScope });
    rmSync(join(analysisRoot, encodeURIComponent(id)), { recursive: true, force: true });
    rmSync(join(nativeRoot, 'stores', id), { recursive: true, force: true });
  }

  if (!cleanEdition) transaction(() => {
    const demo = demoDataset('orders');
    if (db.prepare('SELECT 1 FROM store_deletions WHERE id = ?').get(demo.store.id)) return;
    if (!readStore(demo.store.id)) {
      const store: SemanticStore = { ...demo.store, timeZone: '', scope: 'demo', version: 1, updatedAt: new Date().toISOString() };
      db.prepare('INSERT INTO stores VALUES (?, ?, ?)').run(store.id, store.scope, JSON.stringify(store));
      revision(store);
    }
    if (getStore(demo.store.id)) {
      for (const scene of sceneKeys) bind({ datasetId: `demo-${scene}`, storeId: demo.store.id, label: '咖啡店演示数据', normalizationVersion, scope: 'demo' });
    }
  });

  function analysisStores(): AnalysisStores {
    const all = db.prepare('SELECT value FROM stores ORDER BY id').all().map((row) => decode<SemanticStore>(row)!);
    const stores = all.filter((store) => !store.deletedAt);
    const active = new Set(stores.map(({ id }) => id));
    const bindings = db.prepare('SELECT id, store_id FROM dataset_store_bindings').all()
      .flatMap(({ id, store_id }) => typeof id === 'string' && typeof store_id === 'string' && active.has(store_id) ? [[id, store_id]] : []);
    const archived = all.filter((store) => store.deletedAt);
    const deletions = db.prepare('SELECT value FROM store_deletions').all().map((row) => decode<StoreDeletion>(row)!);
    return { stores, bindings: Object.fromEntries(bindings), ...(archived.length ? { archived } : {}), ...(deletions.length ? { deletions } : {}) };
  }

  function requireActiveStore(id: string) {
    const store = getStore(id);
    if (!store) throw new SemanticError('当前门店不可用，请重新选择门店。', 409);
    return store;
  }

  function analysisStore(dataset: Dataset, requested?: string) {
    if (cleanEdition && dataset.source.kind !== 'import') throw new SemanticError('请选择本店导入的订单文件。');
    assertDatasetStoreActive(dataset.id);
    const owner = getBinding(dataset.id)?.storeId;
    if (!requested) return owner ? getStore(owner) : undefined;
    const store = requireActiveStore(requested);
    if (store.scope !== (dataset.source.kind === 'demo' ? 'demo' : 'business')) throw new SemanticError('当前门店不可用，请重新选择门店。', 409);
    const empty = dataset.id === emptyStoreDatasetId(store.id) && dataset.orders.length === 0 && dataset.completeDates.length === 0;
    if (owner !== store.id && (owner || !empty)) throw new SemanticError('当前订单不属于所选门店。', 409);
    return store;
  }

  function lockAnalysisTask(taskId: string, dataset: Dataset, context: Context) {
    if (!dataset || !context || context.datasetId !== dataset.id || !Array.isArray(dataset.orders) || !Array.isArray(dataset.completeDates)) {
      throw new SemanticError('查询范围无效。');
    }
    const store = analysisStore(dataset, context.analysisStoreId);
    const lock = db.prepare('SELECT store_id FROM analysis_task_stores WHERE task_id = ?').get(taskId);
    if (!store && !lock) return;
    if (!store) throw new SemanticError('该任务需要使用所属门店的订单。', 409);
    transaction(() => {
      if (lock && lock.store_id !== store.id) throw new SemanticError('该任务属于其他门店，请新建分析。', 409);
      const previousStore = db.prepare('SELECT 1 FROM task_semantic_contexts WHERE task_id = ? AND store_id <> ? LIMIT 1').get(taskId, store.id);
      if (previousStore) throw new SemanticError('该任务属于其他门店，请新建分析。', 409);
      if (!lock) db.prepare('INSERT INTO analysis_task_stores VALUES (?, ?)').run(taskId, store.id);
    });
    return store;
  }

  function workspace(scope: DataScope, datasetId?: string, storeId?: string, view?: 'background' | 'memory' | 'experience'): SemanticWorkspace {
    if (!['demo', 'business'].includes(scope)) throw new SemanticError('数据范围无效。');
    const binding = datasetId ? getBinding(datasetId) : undefined;
    const all = db.prepare('SELECT value FROM stores WHERE scope = ? ORDER BY id').all(scope).map((row) => decode<SemanticStore>(row)!);
    const stores = all.filter((item) => !item.deletedAt);
    const deletedStores = all.filter((item) => item.deletedAt);
    const selected = storeId || binding?.storeId;
    const store = selected ? stores.find((item) => item.id === selected)
      : stores.find((item) => emptyStoreDatasetId(item.id) === datasetId);
    const items = store ? entries(store.id) : [];
    const visible = view === 'memory' ? items.filter(isConversationPreference)
      : view === 'background' ? items.filter((entry) => !memoryKinds.includes(entry.kind))
        : view === 'experience' ? items.filter((entry) => experienceKinds.includes(entry.kind)) : items;
    const matchingBinding = !storeId || binding?.storeId === storeId ? binding : undefined;
    return { stores, deletedStores, store, binding: stores.some((item) => item.id === matchingBinding?.storeId) ? matchingBinding : undefined,
      deletedBinding: deletedStores.some((item) => item.id === matchingBinding?.storeId) || undefined,
      entries: store && (!view || view === 'experience') ? [...visible, ...evolution.visibleDrafts(store.id)] : visible };
  }
  function saveEntryInTransaction(storeId: string, input: EntryInput, id?: string, originalVersion?: number, restoreVersion?: number, source?: EntrySource, assistantSources?: AssistantSource[]) {
    if (!getStore(storeId)) throw new SemanticError('请先选择门店。');
    const items = entries(storeId);
    const current = id ? items.find((item) => item.id === id) : undefined;
    if (id && !current) throw new SemanticError('找不到该条目。', 404);
    if (current && current.version !== originalVersion) throw new SemanticError('条目已有新版，请核对后重试。', 409, current);
    if (current?.deletedAt || current?.rejectedAt) {
      throw new SemanticError(experienceKinds.includes(current.kind) ? '请先从经验库恢复或重新审核该经验。' : '请先从「已删除」列表恢复该条目。', 409, current);
    }
    const restore = current && restoreVersion ? getRevision(current.id, restoreVersion) : undefined;
    if (restoreVersion && !restore) throw new SemanticError('找不到所选历史版本。', 404);
    if (restore?.deletedAt || restore?.rejectedAt) throw new SemanticError('该历史版本记录的是删除或驳回操作。', 409);
    if (restore?.unavailable) throw new SemanticError('该版本的记忆文件不可用，请选择其他版本。');
    if (current?.unavailable && !restore && !input.description?.trim()) throw new SemanticError('请填写正文或从历史版本恢复。');
    const update = cleanEntry(restore ?? input);
    if (current && current.kind !== update.kind) throw new SemanticError('条目类型不能修改。');
    if (update.experienceId && !items.some((item) => item.id === update.experienceId && experienceKinds.includes(item.kind) && experienceStatus(item) === 'enabled')) {
      throw new SemanticError('请选择本店已启用的经验。');
    }
    if (update.kind === 'metric_definition' && hasMetricName(items, update.title, id)) {
      throw new SemanticError('本店已有同名指标口径，请编辑已有条目。', 409);
    }
    const provenance = source ?? current?.source;
    if (experienceKinds.includes(update.kind) && update.status === 'enabled' && (!provenance?.evidence.length || !update.verified)) throw new SemanticError('启用经验前，请核实内容并关联来源任务证据。');
    if (current?.conflicts?.length && update.status === 'enabled') {
      if (!update.verified) throw new SemanticError('请核实冲突信息后再启用。');
      for (const previous of items.filter((entry) => current.conflicts!.includes(entry.id) && entry.status === 'enabled' && !entry.unavailable && sameMemoryScope(update, entry))) {
        const start = update.end && (!previous.end || update.end < previous.end) ? shiftDate(update.end, 1) : undefined;
        const end = update.start && (!previous.start || update.start > previous.start) ? shiftDate(update.start, -1) : undefined;
        const updatedAt = new Date().toISOString();
        writeEntry({ ...previous, ...(end ? { end } : start ? { start } : { status: 'disabled' }), version: previous.version + 1, updatedAt });
        if (start && end) writeEntry({ ...previous, id: randomUUID(), version: 1, start, updatedAt });
      }
    }
    const saved = writeEntry({ ...update, id: current?.id ?? randomUUID(), storeId, version: (current?.version ?? 0) + 1,
      updatedAt: new Date().toISOString(), source: restore?.source ?? provenance,
      sources: (restore ?? current)?.sources, organized: (restore ?? current)?.organized,
      conflicts: update.status === 'pending' ? (restore ?? current)?.conflicts : undefined,
      assistantSources: assistantSources ?? (restore ?? current)?.assistantSources,
      origin: assistantSources ? 'assistant' : (restore ?? current)?.origin === 'assistant' ? 'assistant' : provenance ? 'task' : 'owner' });
    if (current) evolution.preserveSupport(current, saved, restore);
    return saved;
  }
  const saveEntry = (...args: Parameters<typeof saveEntryInTransaction>) => transaction(() => saveEntryInTransaction(...args));
  function saveWorkspaceEntry(storeId: string, input: EntryInput, id?: string, version?: number, restoreVersion?: number) {
    if (!input || !isStoreMemory(input.kind)) return saveEntry(storeId, input, id, version, restoreVersion);
    return transaction(() => {
      const current = entries(storeId).find((entry) => entry.id === id && isConversationPreference(entry));
      if (!current || current.deletedAt || restoreVersion !== undefined || (input.status !== 'disabled' && input.status !== 'enabled')) {
        throw new SemanticError('分析偏好由分析会话自动生成。');
      }
      if (current.version !== version) throw new SemanticError('偏好已有新版，请刷新后重试。', 409, current);
      if (current.status === input.status) return current;
      return writeEntry({ ...current, status: input.status, updatedAt: new Date().toISOString(), version: current.version + 1 });
    });
  }

  function assistantTarget(target: AssistantTarget) {
    if (!target || !['demo', 'business'].includes(target.scope)) throw new SemanticError('请先锁定门店和数据范围。');
    if (!('storeId' in target)) return { target: storeDetails(target), store: undefined };
    const store = requireActiveStore(checkText(target.storeId, '门店', 200));
    if (store.scope !== target.scope) throw new SemanticError('门店与数据范围不匹配。');
    return { target: { storeId: store.id, scope: store.scope }, store };
  }

  function filledEntry(input: FillInput): EntryInput {
    if (!fillKinds.some((kind) => kind === input.kind)) throw new SemanticError('请在对应的分析任务中整理经验。');
    const cleaned = cleanEntry({ ...input, description: input.description ?? '', status: 'enabled' });
    if (cleaned.kind === 'knowledge' && cleaned.target && !metricKeys.includes(cleaned.target as Context['metric'])) throw new SemanticError('请选择对应的内置指标。');
    return cleaned;
  }

  function sameFillEntry(input: FillInput, item: FillInput) {
    if (input.kind !== item.kind) return false;
    const overlaps = (input.start ?? '0001-01-01') <= (item.end ?? '9999-12-31') && (item.start ?? '0001-01-01') <= (input.end ?? '9999-12-31');
    const same = (a?: string, b?: string) => Boolean(a && b && normalizeTerm(a) === normalizeTerm(b));
    if (input.kind === 'channel' || input.kind === 'product') return overlaps && same(input.alias, item.alias);
    if (input.kind === 'slot') return overlaps && (same(input.target, item.target) || same(input.title, item.title));
    if (input.kind === 'event') return overlaps && same(input.target, item.target) && same(input.channel, item.channel)
      && input.start === item.start && input.end === item.end
      && (input.startTime ?? '') < (item.endTime ?? '') && (input.endTime ?? '') > (item.startTime ?? '');
    return same(input.title, item.title);
  }

  function previewFill(item: FillCandidate, all: SemanticEntry[], matchId = item.current?.id): FillCandidate {
    const matches = all.filter((entry) => !entry.deletedAt && !entry.rejectedAt && sameFillEntry(item.input, entry));
    const current = matchId ? all.find((entry) => entry.id === matchId && entry.kind === item.input.kind) : matches.length === 1 ? matches[0] : undefined;
    let issue: string | undefined;
    let unchanged = false;
    try {
      const input = filledEntry(item.input);
      if (matchId && !current) issue = '原条目已不可用，请重新核对。';
      else if (matches.length > 1 && !current) issue = '有多个可能的条目，请选择要更新的版本。';
      else if (matches.some((entry) => entry.id !== current?.id && (
        entry.kind === 'metric_definition'
        || (['channel', 'product', 'slot'].includes(entry.kind) && (entry.target !== input.target || (entry.kind === 'slot' && (entry.startTime !== input.startTime || entry.endTime !== input.endTime))))
      ))) issue = '与其他现有配置冲突，请调整内容或生效日期。';
      else if (current) unchanged = JSON.stringify(input) === JSON.stringify(cleanEntry(current));
    } catch (error) { issue = error instanceof Error ? error.message : '请核对条目。'; }
    return { ...item, current, matches, issue, unchanged };
  }

  function assistantState(client: string, sessionId: string): FillState {
    const draft = getFill(client, sessionId);
    if (!draft) return { draft: null, receipt: null };
    const receipt = decode<FillReceipt>(db.prepare('SELECT value FROM assistant_receipts WHERE draft_id = ? ORDER BY rowid DESC LIMIT 1').get(draft.id));
    return { draft: draft.items.length || draft.storeFill ? draft : null, receipt: receipt ?? null };
  }

  function deleteAssistantSession(client: string, sessionId: string) {
    return transaction(() => {
      const draft = getFill(client, sessionId);
      if (!draft) return;
      db.prepare('DELETE FROM assistant_receipts WHERE draft_id = ?').run(draft.id);
      db.prepare('DELETE FROM assistant_drafts WHERE id = ?').run(draft.id);
    });
  }
  const getFill = (client: string, sessionId: string) => decode<FillDraft>(db.prepare('SELECT value FROM assistant_drafts WHERE client_id = ? AND session_id = ?')
    .get(client, checkText(sessionId, '会话', 100)));

  function requireFill(client: string, input: FillIdentity) {
    const draft = decode<FillDraft>(db.prepare('SELECT value FROM assistant_drafts WHERE id = ? AND client_id = ? AND session_id = ?')
      .get(checkText(input.id, '草稿', 100), client, checkText(input.sessionId, '会话', 100)));
    if (!draft) throw new SemanticError('找不到当前会话的填写草稿。', 404);
    return draft;
  }

  function expectFillVersion(draft: FillDraft, version: number) {
    if (draft.version !== version) throw new SemanticError('草稿已有新版，请重新核对。', 409);
  }

  function writeFill(draft: FillDraft, client: string) {
    db.prepare('INSERT INTO assistant_drafts VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value')
      .run(draft.id, client, draft.sessionId, JSON.stringify(draft));
    return draft;
  }

  function lockFill(client: string, sessionId: string, targetInput: AssistantTarget) {
    return transaction(() => {
      const resolved = assistantTarget(targetInput);
      const existing = getFill(client, sessionId);
      if (existing && JSON.stringify(existing.target) !== JSON.stringify(resolved.target)) {
        throw new SemanticError('此会话已锁定门店。请开启新的填写会话。', 409);
      }
      if (!existing) writeFill({ ...resolved, id: randomUUID(), sessionId, items: [], version: 0 }, client);
      else if (!existing.items.length && !existing.storeFill && existing.store?.version !== resolved.store?.version) {
        writeFill({ ...existing, ...resolved, version: existing.version + 1 }, client);
      }
      return resolved;
    });
  }

  function readAssistantTarget(client: string, sessionId: string, target: AssistantTarget) {
    const resolved = assistantTarget(target);
    const existing = getFill(client, sessionId);
    if (existing && JSON.stringify(existing.target) !== JSON.stringify(resolved.target)) {
      throw new SemanticError('此会话已锁定门店。请切换到对应门店的会话。', 409);
    }
    return resolved;
  }

  function previewStoreFill(item: StoreFill, store: SemanticStore) {
    try {
      const values = storeDetails({ scope: store.scope, name: item.name ?? store.name, timeZone: item.timeZone ?? store.timeZone });
      return { ...item, issue: undefined, unchanged: values.name === store.name && values.timeZone === store.timeZone };
    } catch (error) { return { ...item, unchanged: false, issue: error instanceof Error ? error.message : '门店信息需要核对。' }; }
  }

  function proposeFill(client: string, sessionId: string, targetInput: AssistantTarget, proposals: FillProposal[], draftId?: string, storeProposal?: StoreFillProposal) {
    return transaction(() => {
      const { target, store } = assistantTarget(targetInput);
      const previous = draftId ? requireFill(client, { id: draftId, sessionId }) : getFill(client, sessionId);
      if (previous && JSON.stringify(previous.target) !== JSON.stringify(target)) throw new SemanticError('草稿已锁定门店。请开启新的填写会话。', 409);
      if (previous && (previous.store?.version !== store?.version || previous.storeIssue)) throw new SemanticError('门店已有变更，请先重新核对草稿。', 409);
      if (!Array.isArray(proposals) || (!proposals.length && !storeProposal) || proposals.length > 12) throw new SemanticError('一次可整理 1 至 12 个条目。');
      if (storeProposal && (!store || !storeProposal.sources.length)) throw new SemanticError('请先选择已有门店并引用修改依据。新门店名称和时区由店主在锁定目标时设置。');
      const storeFill = storeProposal && store ? previewStoreFill({ ...storeProposal, id: previous?.storeFill?.id ?? randomUUID(),
        name: storeProposal.name ?? previous?.storeFill?.name, timeZone: storeProposal.timeZone ?? previous?.storeFill?.timeZone,
        sources: [...(previous?.storeFill?.sources ?? []), ...storeProposal.sources].slice(-8) }, store) : previous?.storeFill;
      const all = store ? entries(store.id) : [];
      const items = [...(previous?.items ?? [])];
      for (const proposal of proposals) {
        if (!proposal.input || !fillKinds.some((kind) => kind === proposal.input.kind)) throw new SemanticError('草稿条目类型无效。');
        checkText(proposal.input.title, '条目名称', 120);
        if (!proposal.sources.length) throw new SemanticError('条目需要引用店主的描述或本次上传的资料。');
        const index = items.findIndex(({ input }) => sameFillEntry(proposal.input, input)
          || (input.kind === proposal.input.kind && normalizeTerm(input.title) === normalizeTerm(proposal.input.title)));
        const old = items[index];
        if (old?.current && !all.some((entry) => entry.id === old.current!.id && entry.version === old.current!.version)) {
          throw new SemanticError(`「${old.input.title}」已有新版，请先重新核对草稿。`, 409);
        }
        const sources = [...(old?.sources ?? []), ...proposal.sources].filter((source, i, list) =>
          list.findIndex((other) => JSON.stringify(source) === JSON.stringify(other)) === i).slice(-8);
        const candidate = previewFill({ id: old?.id ?? randomUUID(), input: proposal.input, sources, questions: proposal.questions }, all, old?.current?.id);
        if (index >= 0) items[index] = candidate;
        else items.push(candidate);
      }
      if (items.length > 24) throw new SemanticError('草稿最多保留 24 项，请先核对此前整理的条目。');
      return writeFill({ id: previous?.id ?? randomUUID(), sessionId, target, store, storeFill, version: (previous?.version ?? 0) + 1, items }, client);
    });
  }

  function editStoreFill(client: string, input: StoreFillEdit) {
    return transaction(() => {
      const draft = requireFill(client, input);
      expectFillVersion(draft, input.version);
      const { store } = assistantTarget(draft.target);
      if (!store || !draft.storeFill || store.version !== draft.store?.version) throw new SemanticError('门店已有变更，请先重新核对草稿。', 409);
      const values = storeDetails({ scope: store.scope, name: input.name, timeZone: input.timeZone });
      const storeFill = previewStoreFill({ ...draft.storeFill, name: values.name, timeZone: values.timeZone, questions: undefined }, store);
      return writeFill({ ...draft, version: draft.version + 1, storeFill }, client);
    });
  }

  function editFill(client: string, input: FillEdit) {
    return transaction(() => {
      const draft = requireFill(client, input);
      expectFillVersion(draft, input.version);
      const { store } = assistantTarget(draft.target);
      if (draft.store?.version !== store?.version) throw new SemanticError('门店已有变更，请先重新核对草稿。', 409);
      const all = store ? entries(store.id) : [];
      const item = draft.items.find(({ id }) => id === input.itemId);
      if (!item || input.input?.kind !== item.input.kind) throw new SemanticError('草稿条目或类型无效。');
      const chosen = input.matchId ? item.matches?.find(({ id }) => id === input.matchId) : undefined;
      if (input.matchId && !chosen && input.matchId !== item.current?.id) throw new SemanticError('请选择预览列出的条目。');
      const baseline = chosen ?? item.current;
      if (baseline && !all.some((entry) => entry.id === baseline.id && entry.version === baseline.version)) {
        throw new SemanticError('条目已有新版，请先重新核对草稿。', 409);
      }
      const clean = filledEntry(input.input);
      const updated = previewFill({ ...item, input: clean, questions: undefined }, all, input.matchId ?? item.current?.id);
      return writeFill({ ...draft, version: draft.version + 1, items: draft.items.map((item) => item.id === updated.id ? updated : item) }, client);
    });
  }

  function refreshFill(client: string, input: FillIdentity & { version: number }) {
    return transaction(() => {
      const draft = requireFill(client, input);
      expectFillVersion(draft, input.version);
      const store = 'storeId' in draft.target ? getStore(draft.target.storeId) : undefined;
      if ('storeId' in draft.target && (!store || store.scope !== draft.target.scope)) {
        return writeFill({ ...draft, storeIssue: '原门店当前不可用。恢复门店或开启新的填写会话。', version: draft.version + 1 }, client);
      }
      const all = store ? entries(store.id) : [];
      const storeFill = store && draft.storeFill ? previewStoreFill(draft.storeFill, store) : undefined;
      return writeFill({ ...draft, store, storeFill, storeIssue: undefined, version: draft.version + 1, items: draft.items.map((item) => previewFill(item, all)) }, client);
    });
  }

  function confirmFill(client: string, input: FillConfirm): FillReceipt {
    return transaction(() => {
      const draft = requireFill(client, input);
      const requestId = checkText(input.requestId, '确认请求', 100);
      const prior = decode<FillReceipt>(db.prepare('SELECT value FROM assistant_receipts WHERE draft_id = ? AND request_id = ?').get(draft.id, requestId));
      if (prior) return prior;
      expectFillVersion(draft, input.version);
      const { store: existing } = assistantTarget(draft.target);
      if (draft.store?.version !== existing?.version || draft.storeIssue) throw new SemanticError('门店已有变更，请重新核对门店和草稿。', 409);
      if (!Array.isArray(input.selected) || !input.selected.length || new Set(input.selected).size !== input.selected.length) throw new SemanticError('请勾选要填写的条目。');
      const selected = draft.items.filter((item) => input.selected.includes(item.id));
      const storeFill = draft.storeFill && input.selected.includes(draft.storeFill.id) ? draft.storeFill : undefined;
      if (selected.length + Number(Boolean(storeFill)) !== input.selected.length) throw new SemanticError('选择的条目已发生变化，请重新核对。', 409);
      if (storeFill && (!existing || storeFill.issue || storeFill.questions?.length || storeFill.unchanged)) throw new SemanticError('门店信息需要先核对。');
      const all = existing ? entries(existing.id) : [];
      for (const item of selected) {
        if (item.issue || item.unchanged || item.questions?.length) throw new SemanticError(`「${item.input.title}」需要先核对。`);
        const latest = previewFill(item, all);
        const matchVersions = (value: FillCandidate) => JSON.stringify(value.matches?.map(({ id, version }) => [id, version]).sort());
        if (latest.current?.id !== item.current?.id || latest.current?.version !== item.current?.version || latest.issue || matchVersions(latest) !== matchVersions(item)) {
          throw new SemanticError(`「${item.input.title}」的当前配置已变化，请重新预览。`, 409);
        }
        if (selected.some((other) => other !== item && (item.current && other.current?.id === item.current.id || sameFillEntry(item.input, other.input)))) {
          throw new SemanticError(`「${item.input.title}」与另一项勾选变更重复，请核对后仅选择一项。`);
        }
      }
      const store = existing && storeFill ? writeStore({ ...existing, name: storeFill.name ?? existing.name, timeZone: storeFill.timeZone ?? existing.timeZone }, storeFill.sources)
        : existing ?? writeStore(draft.target as Exclude<AssistantTarget, { storeId: string }>);
      const items = selected.map(({ input, current, sources }) => {
        const saved = saveEntryInTransaction(store.id, filledEntry(input), current?.id, current?.version, undefined, undefined, sources);
        return { id: saved.id, kind: saved.kind, title: saved.title, operation: current ? 'updated' as const : 'created' as const };
      });
      const receipt = { draftId: draft.id, requestId, store, createdStore: !existing, ...(storeFill ? { updatedStore: true } : {}), items };
      db.prepare('INSERT INTO assistant_receipts VALUES (?, ?, ?)').run(draft.id, requestId, JSON.stringify(receipt));
      writeFill({ ...draft, target: { storeId: store.id, scope: store.scope }, store, storeFill: storeFill ? undefined : draft.storeFill, version: draft.version + 1,
        items: draft.items.filter((item) => !input.selected.includes(item.id)) }, client);
      return receipt;
    });
  }
  function history(storeId: string, id: string) {
    if (!entries(storeId).some((item) => item.id === id)) throw new SemanticError('找不到该条目。', 404);
    return db.prepare('SELECT value FROM semantic_revisions WHERE id = ? ORDER BY version DESC').all(id).map((row) => materialize(decode<SemanticEntry>(row))!);
  }
  function hasMetricName(items: SemanticEntry[], title: string, id?: string) {
    const name = normalizeTerm(title);
    return items.some((item) => item.kind === 'metric_definition' && !item.deletedAt && item.id !== id && normalizeTerm(item.title) === name);
  }
  type StatusChange = { storeId: string; id: string; version: number; operation: 'delete' | 'restore' };
  function changeEntryStatus(input: StatusChange, memoryEntry: boolean) {
    const label = memoryEntry ? '记忆' : '业务背景';
    if (input.operation !== 'delete' && input.operation !== 'restore') throw new SemanticError(label + '操作无效。');
    return transaction(() => {
      const items = entries(input.storeId);
      const entry = items.find((item) => item.id === input.id && (memoryEntry ? isConversationPreference(item)
        : profileKinds.includes(item.kind) || item.kind === 'knowledge' || item.kind === 'metric_definition'));
      if (!entry) throw new SemanticError('找不到本店的' + label + '条目。', 404);
      if (entry.version !== input.version) throw new SemanticError(label + '已有新版，请刷新后重试。', 409, entry);
      const deleting = input.operation === 'delete';
      if (Boolean(entry.deletedAt) === deleting) return entry;
      if (!deleting && entry.kind === 'metric_definition' && hasMetricName(items, entry.title, entry.id)) {
        throw new SemanticError('本店已有同名指标口径，请先调整现有口径的名称后再恢复。', 409);
      }
      const updatedAt = new Date().toISOString();
      return writeEntry({ ...entry, version: entry.version + 1, updatedAt, deletedAt: deleting ? updatedAt : undefined });
    });
  }
  const changeMemoryStatus = (input: StatusChange) => changeEntryStatus(input, true);
  const changeBackgroundStatus = (input: StatusChange) => changeEntryStatus(input, false);
  function propose(input: EntryInput, source: DraftSource) {
    if (!input || !memoryKinds.includes(input.kind)) throw new SemanticError('请由店主在业务背景页设置该条目。');
    const row = db.prepare('SELECT task_id, value FROM task_semantic_contexts WHERE id = ?').get(source.contextId);
    const context = decode<SemanticSnapshot>(row)?.context;
    if (!context || row?.task_id !== source.taskId || context.datasetId !== source.datasetId) throw new SemanticError('找不到草稿对应的任务和查询记录。');
    if (!Array.isArray(source.evidence) || !source.evidence.length || source.evidence.some((item) => typeof item !== 'string' || !item.trim() || item.length > 1000)) throw new SemanticError('草稿需要引用当前任务的证据。');
    const current = entries(context.storeId).find((item) => item.kind === input.kind && item.source?.taskId === source.taskId
      && !item.source.feedbackId && item.source.datasetId === source.datasetId && (input.kind === 'diagnosis' || input.kind === 'action' || normalizeTerm(item.title) === normalizeTerm(input.title)));
    if (current?.deletedAt) throw new SemanticError('这条记忆已删除。可在记忆管理中恢复。', 409, current);
    if (current && !current.unavailable && JSON.stringify(cleanEntry({ ...current, status: 'pending' })) === JSON.stringify(cleanEntry({ ...input, status: 'pending' }))) return current;
    if (current && current.status !== 'pending') {
      if (current.status === 'enabled') throw new SemanticError('已有生效经验，请通过本轮反馈生成待确认新版。', 409);
      if (current.status === 'disabled') throw new SemanticError('这条记忆已停用，请在维护页修正或恢复。');
    }
    const { contextId: _contextId, ...provenance } = source;
    return saveEntry(context.storeId, { ...input, status: 'pending' }, current?.id, current?.version, undefined, provenance);
  }
  function rememberReply(input: EntryInput, source: DraftSource) {
    if (!isStoreMemory(input.kind)) throw new SemanticError('请选择经营事实、事件或待跟进事项。');
    const row = db.prepare('SELECT task_id, value FROM task_semantic_contexts WHERE id = ?').get(source.contextId);
    const context = decode<SemanticSnapshot>(row)?.context;
    if (!context || row?.task_id !== source.taskId || context.datasetId !== source.datasetId || !source.roundId || !source.evidence?.length) {
      throw new SemanticError('找不到该次澄清的门店和来源。');
    }
    return transaction(() => {
      const value = cleanEntry({ ...input, status: 'enabled' });
      const items = entries(context.storeId).filter((entry) => !entry.deletedAt && !entry.unavailable && sameMemoryScope(value, entry));
      const existing = items.find((entry) => entry.description === value.description && ['start', 'end', 'startTime', 'endTime', 'channel'].every((key) =>
        entry[key as keyof EntryInput] === value[key as keyof EntryInput]));
      if (!getStore(context.storeId)) throw new SemanticError('该门店已不可用。', 409);
      const { contextId: _contextId, ...provenance } = source;
      const sources = existing?.sources ?? (existing?.source ? [existing.source] : []);
      if (existing && sources.some((item) => item.taskId === source.taskId && item.roundId === source.roundId)) return existing;
      const conflicts = items.filter((entry) => entry.id !== existing?.id && entry.status === 'enabled' && entry.verified).map(({ id }) => id);
      return writeEntry({ ...value, id: existing?.id ?? randomUUID(), storeId: context.storeId,
        version: (existing?.version ?? 0) + 1, updatedAt: new Date().toISOString(), origin: 'task', source: existing?.source ?? provenance,
        sources: [...sources, provenance], conflicts: conflicts.length ? conflicts : undefined,
        status: conflicts.length ? 'pending' : existing?.status === 'disabled' ? 'disabled' : 'enabled', organized: existing?.organized });
    });
  }
  function memoryOverview(scope: DataScope, id: string): MemoryOverview {
    const store = requireActiveStore(id);
    if (store.scope !== scope) throw new SemanticError('门店与数据范围不匹配。', 409);
    const items = entries(id).filter((entry) => isConversationPreference(entry) && !entry.deletedAt);
    return { core: memory.summary(store, items, todayFor(store)),
      recent: items.filter((entry) => entry.organized).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8), pending: memory.pendingCount(id) };
  }
  function queueMemory(taskId: string, dataset: Dataset, context: Context, input: Omit<MemoryInput, 'taskId' | 'datasetId'>) {
    if (!preferenceEvidence(input.message, input.question)) return;
    const store = lockAnalysisTask(taskId, dataset, context);
    if (!store) return;
    return memory.enqueue(store, { ...input, taskId, datasetId: dataset.id, message: input.message.slice(0, 1500), evidence: [] });
  }
  function publishMemory(batch: MemoryBatch, candidates: MemoryCandidate[]) {
    return transaction(() => {
      const store = getStore(batch.storeId);
      if (!store || store.scope !== batch.scope || memory.processed(batch.id)) return;
      for (const candidate of candidates.slice(0, 5)) {
        if (!candidate?.input || candidate.input.kind !== 'fact' || candidate.input.preference !== true || candidate.confirmed !== true
          || typeof candidate.quote !== 'string' || candidate.quote.trim().length < 1) continue;
        const quote = candidate.quote.trim().slice(0, 800);
        if (!batch.message.includes(quote) || !preferenceEvidence(quote, batch.question)) continue;
        let value: EntryInput;
        try {
          const { title, description } = candidate.input;
          value = cleanEntry({ kind: 'fact', title, description, preference: true, verified: true, status: 'enabled' });
        } catch (error) { if (error instanceof SemanticError) continue; throw error; }
        const scoped = entries(store.id).filter((entry) => isConversationPreference(entry) && sameMemoryScope(value, entry));
        const sameContent = (entry: SemanticEntry) => ['description', 'start', 'end', 'startTime', 'endTime'].every((key) =>
          normalizeTerm(String(entry[key as keyof EntryInput] ?? '')) === normalizeTerm(String(value[key as keyof EntryInput] ?? '')));
        const related = scoped.filter((entry) => !entry.deletedAt && !entry.unavailable);
        const identical = related.find(sameContent);
        if (!identical && scoped.some((entry) => entry.deletedAt && (entry.unavailable || sameContent(entry)))) continue;
        if (identical?.status === 'disabled') continue;
        const source: EntrySource = { taskId: batch.taskId, datasetId: batch.datasetId, title: batch.title, roundId: batch.roundId, messageId: batch.messageId,
          toolCallIds: batch.toolCallIds, evidence: [quote] };
        const sources = identical?.sources ?? (identical?.source ? [identical.source] : []);
        if (sources.some((item) => item.taskId === source.taskId && item.roundId === source.roundId && item.evidence.includes(quote))) continue;
        const conflicts = related.filter((entry) => entry.status === 'enabled' && entry.verified && entry.id !== identical?.id).map(({ id }) => id);
        const verified = Boolean(identical?.verified || value.verified) && !conflicts.length;
        const status = verified ? 'enabled' : 'pending';
        writeEntry({ ...(identical ? cleanEntry(identical) : value), verified, status, id: identical?.id ?? randomUUID(),
          storeId: store.id, version: (identical?.version ?? 0) + 1, updatedAt: new Date().toISOString(), origin: 'task',
          source: identical?.source ?? source, sources: [...sources, source].slice(-20), organized: true, conflicts: conflicts.length ? conflicts : undefined });
      }
      memory.finish(batch.id);
    });
  }
  function organizeExplicit(id: string) {
    const store = getStore(id);
    if (!store) return;
    memory.cleanOrphans(store);
    for (const batch of memory.pending(store)) {
      const candidates = extractExplicitMemory(batch.message, batch.question);
      if (candidates.length || !preferenceEvidence(batch.message, batch.question)) publishMemory(batch, candidates);
    }
  }
  function memoryPending(id: string) {
    const store = getStore(id);
    return store ? memory.pending(store) : [];
  }

  function resolve({ taskId, dataset, context, expression = '', explicit, reuse }: ResolveInput): SemanticSnapshot {
    checkText(taskId, '任务标识', 200);
    if (!dataset || !context || !Array.isArray(dataset.orders) || !Array.isArray(dataset.completeDates) || context.datasetId !== dataset.id || !metricKeys.includes(context.metric)) throw new SemanticError('查询范围无效。');
    assertDatasetStoreActive(dataset.id);
    for (const range of [context.current, context.previous]) {
      if (!range || !isDate(range.start) || !isDate(range.end) || dateCount(range) < 1 || dateCount(range) > 366) throw new SemanticError('查询日期范围无效，最长 366 天。');
    }
    if (dateCount(context.current) !== dateCount(context.previous)) throw new SemanticError('两期应使用等长的查询周期。');
    const store = analysisStore(dataset, context.analysisStoreId);
    const saved = reuse ? getSnapshot(reuse) : undefined;
    if (store && saved?.context.storeId === store.id && saved.context.datasetId === dataset.id
      && db.prepare('SELECT task_id FROM task_semantic_contexts WHERE id = ?').get(reuse!)?.task_id === taskId) return saved;
    const [earlier, later] = [context.previous.start < context.current.start ? context.previous.start : context.current.start, context.previous.end > context.current.end ? context.previous.end : context.current.end];
    const allEntries = store ? entries(store.id) : [];
    const items = allEntries.filter((item) => item.status === 'enabled' && !item.deletedAt);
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
    const knownSlot = /下午/.test(text) ? 'afternoon' : /上午/.test(text) ? 'morning' : /午间/.test(text) ? 'midday' : /晚间/.test(text) ? 'evening' : '';
    const { filters } = context;
    if (selectedSlots.length > 1 && !timeTextHasExplicitRange(text)) issues.push({ field: 'time', message: '匹配到多个常用时段，请确认。', options: matchingSlots.map((item) => item.title) });
    if (termChannels.length > 1) issues.push({ field: 'channel', message: '匹配到多个渠道，请确认。', options: termChannels });
    const slot = timeTextHasExplicitRange(text) ? '' : selectedSlots[0] ?? (knownSlot && rules.slots[knownSlot] ? knownSlot : filters.timeSlot);
    if (!timeTextHasExplicitRange(text) && !filters.timeRange
      && ((knownSlot && !selectedSlots.length && !rules.slots[knownSlot]) || (slot && slot !== 'other' && !rules.slots[slot] && !previousRules.slots[slot]))) {
      issues.push({ field: 'time', message: '本店尚未设置这个时段，请提供具体的开始和结束时间。', options: [] });
    }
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
      const a = rules.slots[slot];
      const b = previousRules.slots[slot];
      if (a?.start !== b?.start || a?.end !== b?.end || slotItems.some((item) => !dayApplies(item, context.current.start) || !dayApplies(item, context.previous.end))) {
        issues.push({ field: 'schedule', message: '两期常用时段安排有变化，请明确指定用于两期比较的同一个时段。', options: slotItems.map((item) => `${item.title} ${item.startTime}–${item.endTime}`) });
      }
      if (slotItems.some((item) => slotItems.some((other) => other.id !== item.id && (other.startTime !== item.startTime || other.endTime !== item.endTime) && a && b && overlaps(a, b)))) {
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
      return [];
    }).sort((a, b) => b.entry.updatedAt.localeCompare(a.entry.updatedAt));
    const memories = store ? memory.recall(store, allEntries.filter((entry) => isStoreMemory(entry.kind)), resolved, expression,
      dataset.source.kind === 'demo' ? dataset.source.scene : undefined) : [];
    const snapshot: SemanticSnapshot = { id, storeVersion: store?.version, context: resolved, memories,
      entries: [...customMetrics.map((entry) => ({ entry })), ...matched],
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
  function attachmentExperience(storeId: string, expression: string) {
    requireActiveStore(storeId);
    const items = entries(storeId);
    const metrics = matchingMetrics(expression, items);
    const candidates = items.filter((entry) => experienceKinds.includes(entry.kind) && experienceStatus(entry) === 'enabled'
      && entry.verified && (!metrics.length || entry.metric && metrics.includes(entry.metric)))
      .map((entry): RecallCandidate => ({ entry, status: 'matched', reason: '已提供给智能体，供核对附件数据和适用条件。' }))
      .sort((a, b) => b.entry.updatedAt.localeCompare(a.entry.updatedAt) || a.entry.id.localeCompare(b.entry.id));
    return { metrics, candidates: ['diagnosis', 'action'].flatMap((kind) => candidates.filter(({ entry }) => entry.kind === kind).slice(0, 3)) };
  }
  function scopeSkip(entry: SemanticEntry, context: Context) {
    if (entry.channel && entry.channel !== '全部' && !context.filters.channel) return '当前查询未限定适用渠道。';
    if (entry.startTime && !(context.filters.timeSlot || context.filters.timeRange)) return '当前查询未限定适用时段。';
    if (entry.startTime && entry.endTime) {
      const slot = context.filters.timeSlot;
      const range = context.filters.timeRange ?? (slot && slot !== 'other' ? context.rules?.slots[slot] ?? (context.rules?.ownerConfigured ? undefined : slotBounds[slot]) : undefined);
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
  function actionCandidates(snapshot: SemanticSnapshot, confirmed?: Confirmation, proposalTitle?: string) {
    const reason = confirmed === 'stockout' ? '提前售罄' : confirmed === 'stock-ok' ? '库存正常' : '同类方案已确认有效';
    const constraints = snapshot.entries.filter(({ entry }) => entry.kind === 'constraint').map(({ entry }) => normalizeTerm(entry.title));
    return entries(snapshot.context.storeId).filter((entry) => entry.kind === 'action' && experienceStatus(entry) === 'enabled' && entry.verified && entry.metric === snapshot.context.metric)
      .map((entry): RecallCandidate => {
        const exclusion = normalizeTerm(entry.target ?? '') !== reason ? '已核实原因不同。'
          : !confirmed && (!proposalTitle || normalizeTerm(entry.actionKey ?? '') !== normalizeTerm(proposalTitle)) ? '本轮没有匹配的试做方案。'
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
  const wiki = createWiki(db, { transaction, getStore, entries });
  function analyzeRound(input: ResolveInput & { roundId: string; title: string; retryRoundId?: string; userMessage?: string; question?: string }) {
    checkText(input.taskId, '任务标识', 200);
    lockAnalysisTask(input.taskId, input.dataset, input.context);
    const retry = input.retryRoundId ? evolution.retryReport(input.taskId, input.retryRoundId, input.dataset.id) : undefined;
    const snapshot = retry?.semantics ?? resolveDemo({ ...input, explicit: true });
    if (snapshot.issues.length) {
      if (input.userMessage?.trim()) {
        queueMemory(input.taskId, input.dataset, snapshot.context, { roundId: input.roundId, messageId: input.roundId,
          title: input.title, message: input.userMessage, question: input.question, evidence: [] });
        organizeExplicit(snapshot.context.storeId);
      }
      return { snapshot };
    }
    const report = analyze(input.dataset, snapshot.context, retry, snapshot);
    const newCalls = report.calls.slice(retry?.calls.length ?? 0).map((call) => evolution.trackCall(input.taskId, input.roundId, {
      ...call, id: randomUUID(), ...(retry && call.tool === 'query_breakdown' ? { retryOf: retry.calls.find(({ tool, status }) => tool === 'query_breakdown' && status === 'error')?.id } : {}),
    }, snapshot));
    report.calls = [...(retry?.calls ?? []), ...newCalls];
    evolution.registerRound(input.taskId, input.roundId, input.title, report);
    if (!retry && input.userMessage?.trim()) {
      queueMemory(input.taskId, input.dataset, report.context, { roundId: input.roundId, messageId: input.roundId,
        title: input.title, message: input.userMessage, question: input.question, evidence: [], toolCallIds: newCalls.flatMap((call) => call.status === 'ok' && call.id ? [call.id] : []) });
      organizeExplicit(report.context.storeId);
    }
    return { snapshot, report, newCalls };
  }
  return { close: () => db.close(), evolution, wiki, analyzeRound, analysisStores, lockAnalysisTask, requireActiveStore, workspace, saveStore, changeStoreStatus, purgeStore, clearStoreFiles, assertDatasetStoreActive, bind, saveEntry, saveWorkspaceEntry, history, propose, resolve, resolveDemo, prioritize, attachmentExperience, matchAction, getSnapshot, rememberReply, changeMemoryStatus, changeBackgroundStatus, memoryOverview, queueMemory, memoryPending, publishMemory, organizeExplicit, memoryQueueStores: memory.queueStores,
    assistant: { lock: lockFill, target: readAssistantTarget, state: assistantState, deleteSession: deleteAssistantSession,
      propose: proposeFill, edit: editFill, editStore: editStoreFill, refresh: refreshFill, confirm: confirmFill } };
}
export type BusinessSemantics = ReturnType<typeof createSemantics>;
