import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isConversationPreference, memoryMatches, normalizeTerm, type EntryInput, type EntrySource, type MemoryReference, type SemanticEntry, type SemanticStore } from '../src/semantics';
import type { Context, Scene } from '../src/orders';

export const memoryFolders = { fact: 'facts', event: 'events', follow_up: 'follow-ups' } as const;
export const isStoreMemory = (kind: EntryInput['kind']): kind is keyof typeof memoryFolders => Object.hasOwn(memoryFolders, kind);
export const memorySchema = `
  CREATE TABLE IF NOT EXISTS memory_versions (
    entry_id TEXT NOT NULL, version INTEGER NOT NULL, store_id TEXT NOT NULL, scope TEXT NOT NULL,
    path TEXT NOT NULL, checksum TEXT NOT NULL, topic TEXT NOT NULL, state TEXT NOT NULL,
    start_date TEXT, end_date TEXT, PRIMARY KEY(entry_id, version)
  );
  CREATE TABLE IF NOT EXISTS memory_inbox (
    id TEXT PRIMARY KEY, store_id TEXT NOT NULL, scope TEXT NOT NULL, input TEXT NOT NULL,
    revision TEXT NOT NULL, processed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS memory_inbox_store ON memory_inbox(store_id, processed, created_at);
`;

export type MemoryInput = EntrySource & { roundId: string; message: string; modelId?: string; evidence: string[]; question?: string };
export type MemoryCandidate = { input: EntryInput; quote: string; confirmed?: boolean };
export type MemoryBatch = MemoryInput & { id: string; storeId: string; scope: SemanticStore['scope']; revision: string };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const memoryTopic = (entry: Pick<EntryInput, 'title' | 'target'>) => normalizeTerm(entry.target || entry.title);
export const sameMemoryScope = (a: EntryInput, b: EntryInput) =>
  a.kind === b.kind && memoryTopic(a) === memoryTopic(b)
  && normalizeTerm(a.channel ?? '') === normalizeTerm(b.channel ?? '')
  && (a.start ?? '0001-01-01') <= (b.end ?? '9999-12-31') && (b.start ?? '0001-01-01') <= (a.end ?? '9999-12-31')
  && (a.startTime ?? '00:00') < (b.endTime ?? '24:00') && (b.startTime ?? '00:00') < (a.endTime ?? '24:00');

export function extractExplicitMemory(message: string, question?: string): MemoryCandidate[] {
  const clean = message.trim();
  const weekends = /^(?:请|确认|以后|今后|分析时|每次分析时|我希望|我习惯|要|都)*\s*周末.{0,10}(?:单独|分开).{0,6}(?:对比|比较|分析)[。！!\s]*$/.test(clean)
    || /^(?:是|对|确认|没错|是的)[。！!，,\s]*$/.test(clean)
      && /(?:以后|今后|每次|始终|默认|固定).{0,15}周末.{0,12}(?:单独|分开).{0,6}(?:对比|比较|分析)/.test(question ?? '');
  const recurring = /^(?:请)?(?:以后|今后|平时|通常|每次分析时)(?:都|请|先)?\s*(?:优先看|关注|重点看)[^。！？；\n]{1,60}[。！!\s]*$/.test(clean);
  if ((!weekends && !recurring) || /可能|大概|待核实|不确定|本次|今天|这次/.test(clean)) return [];
  const content = weekends ? '分析时周末单独比较。' : clean;
  return [{ quote: clean, confirmed: true, input: { kind: 'fact', title: weekends ? '周末单独比较' : content.slice(0, 36),
    description: content, preference: true, verified: true, status: 'enabled' } }];
}

export function preferenceEvidence(message: string, question?: string) {
  const clean = message.trim();
  if (extractExplicitMemory(clean, question).length) return true;
  return !/可能|大概|待核实|不确定|本次|今天|这次|\d{4}-\d{2}-\d{2}/.test(clean)
    && /以后|今后|平时|通常|每次|默认|一直|习惯|偏好|总是/.test(clean)
    && /分析|报告|看板|报表|比较|对比|优先|重点|关注|展示|汇总|分组|排序|列出/.test(clean);
}

export function createMemoryFiles(db: DatabaseSync, root?: string) {
  const ephemeral = new Map<string, string>();
  const segment = (value: string) => {
    if (!/^[a-zA-Z0-9_-]{1,200}$/.test(value)) throw new Error('记忆文件标识无效。');
    return value;
  };
  const storePath = (store: Pick<SemanticStore, 'scope' | 'id'>) => `${store.scope}/${segment(store.id)}`;
  function removeStore(store: Pick<SemanticStore, 'scope' | 'id'>) {
    const path = storePath(store);
    if (root) rmSync(join(root, path), { recursive: true, force: true });
    else for (const key of ephemeral.keys()) if (key.startsWith(path + '/')) ephemeral.delete(key);
  }
  const entryPath = (store: SemanticStore, entry: SemanticEntry) => {
    if (!isStoreMemory(entry.kind) || !Number.isSafeInteger(entry.version) || entry.version < 1) throw new Error('记忆版本无效。');
    return `${storePath(store)}/${memoryFolders[entry.kind]}/${segment(entry.id)}/v${entry.version}.md`;
  };
  function read(path: string) {
    return root ? readFileSync(join(root, path), 'utf8') : ephemeral.get(path);
  }
  function publish(path: string, text: string) {
    if (!root) { ephemeral.set(path, text); return; }
    const slash = path.lastIndexOf('/');
    const directory = join(root, path.slice(0, slash));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stage = join(directory, `.tmp-${randomUUID()}`);
    writeFileSync(stage, text, { mode: 0o600, flag: 'wx' });
    renameSync(stage, join(root, path));
  }
  const heading = (entry: SemanticEntry) => '# ' + entry.title.replace(/[\r\n]+/g, ' ') + '\n\n';
  function write(store: SemanticStore, entry: SemanticEntry) {
    const path = entryPath(store, entry);
    const value = heading(entry) + entry.description + '\n';
    const checksum = digest(value);
    if (db.prepare('SELECT 1 FROM memory_versions WHERE entry_id = ? AND version = ?').get(entry.id, entry.version)) throw new Error('该记忆版本已存在。');
    publish(path, value);
    db.prepare('INSERT INTO memory_versions VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(entry.id, entry.version, store.id, store.scope, path, checksum, memoryTopic(entry), entry.status, entry.start ?? null, entry.end ?? null);
  }
  function hydrate(store: SemanticStore, entry: SemanticEntry): SemanticEntry {
    if (!isStoreMemory(entry.kind)) return entry;
    try {
      const path = entryPath(store, entry);
      const row = db.prepare('SELECT path, checksum FROM memory_versions WHERE entry_id = ? AND version = ? AND store_id = ? AND scope = ?')
        .get(entry.id, entry.version, store.id, store.scope);
      if (row?.path === path) {
        const text = read(path);
        if (text && digest(text) === row.checksum && text.startsWith(heading(entry))) return { ...entry, description: text.slice(heading(entry).length, -1) };
      }
    } catch { /* The list stays available when a single version is unreadable. */ }
    return { ...entry, description: '', unavailable: true };
  }
  function core(items: SemanticEntry[], date: string): MemoryReference[] {
    const result: MemoryReference[] = [];
    let remaining = 1200;
    const stable = items.filter((entry) => isConversationPreference(entry) && entry.status === 'enabled' && entry.verified && !entry.deletedAt && !entry.unavailable
      && !entry.channel && !entry.startTime && !entry.end && (!entry.start || date >= entry.start))
      .sort((a, b) => Number(Boolean(b.preference)) - Number(Boolean(a.preference)) || b.updatedAt.localeCompare(a.updatedAt));
    for (const entry of stable) {
      const size = Math.min(180, remaining - entry.title.length - 55);
      if (size < 32) break;
      const excerpt = entry.description.length > size ? entry.description.slice(0, size - 1) + '…' : entry.description;
      result.push({ entry: { ...entry, description: excerpt }, purpose: 'background', core: true });
      remaining -= excerpt.length + entry.title.length + 55;
    }
    return result;
  }
  function summary(store: SemanticStore, items: SemanticEntry[], date: string) {
    const references = core(items, date);
    const text = '# 门店核心记忆\n\n' + references.map(({ entry }) => `- ${entry.title} · ${entry.description} [${entry.id}@v${entry.version}]`).join('\n');
    const topics = items.filter((entry) => isConversationPreference(entry) && entry.status === 'enabled' && !entry.unavailable && !entry.deletedAt)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 30);
    const file = text + '\n\n## 主题索引\n' + topics.map((entry) => `- [${entry.title.replace(/[\[\]\r\n]/g, ' ')}](${entryPath(store, entry).slice(storePath(store).length + 1)})`).join('\n') + '\n';
    try {
      if (read(`${storePath(store)}/MEMORY.md`) === file) return references;
    } catch { /* A missing summary is rebuilt from the registered entries. */ }
    try { publish(`${storePath(store)}/MEMORY.md`, file); } catch { /* The summary remains available from its registered entries. */ }
    return references;
  }
  function recall(store: SemanticStore, items: SemanticEntry[], context: Context, expression: string, scene?: Scene) {
    const primary = summary(store, items, context.current.end);
    const text = normalizeTerm(expression);
    const extras = items.flatMap((entry) => {
      if (!isConversationPreference(entry) || entry.deletedAt || entry.unavailable || primary.some((item) => item.entry.id === entry.id)) return [];
      const match = entry.status === 'pending' && entry.organized ? memoryMatches({ ...entry, status: 'enabled' }, context, scene) : memoryMatches(entry, context, scene);
      if (!match) return [];
      const terms = [entry.title, entry.target, ...(entry.tags ?? [])].filter((term): term is string => Boolean(term));
      const topic = terms.reduce((score, term) => score + Number(text.includes(normalizeTerm(term))), 0);
      if (!topic && entry.kind === 'fact' && !entry.start && !entry.end) return [];
      return [{ match: { ...match, entry: { ...entry, description: entry.description.slice(0, 320) },
        purpose: entry.kind === 'follow_up' || !entry.verified || entry.status === 'pending' ? 'verify' as const : 'background' as const }, score: topic * 3 + Number(entry.kind === 'event') }];
    }).sort((a, b) => b.score - a.score || b.match.entry.updatedAt.localeCompare(a.match.entry.updatedAt));
    return [...primary, ...extras.slice(0, 5).map(({ match }) => match)];
  }
  function cleanOrphans(store: SemanticStore) {
    if (!root) return;
    const base = storePath(store);
    const olderThan = Date.now() - 86_400_000;
    function scan(directory: string, depth: number) {
      try {
        for (const item of readdirSync(join(root!, directory), { withFileTypes: true })) {
          const path = `${directory}/${item.name}`;
          if (item.isDirectory() && depth > 0 && /^[a-zA-Z0-9_-]+$/.test(item.name)) scan(path, depth - 1);
          if (!item.isFile() || !/^(?:v[1-9]\d*\.md|\.tmp-[a-z0-9-]+)$/.test(item.name)) continue;
          if (statSync(join(root!, path)).mtimeMs < olderThan && !db.prepare('SELECT 1 FROM memory_versions WHERE path = ?').get(path)) {
            unlinkSync(join(root!, path));
          }
        }
      } catch { /* Cleanup can be retried later and never affects registered files. */ }
    }
    scan(base, 0);
    for (const folder of Object.values(memoryFolders)) scan(`${base}/${folder}`, 1);
  }
  function enqueue(store: SemanticStore, input: MemoryInput) {
    if (!input.message.trim() && !input.evidence.length) return;
    const revision = digest(JSON.stringify([input.message, input.question, input.evidence]));
    const id = digest(JSON.stringify([store.scope, store.id, input.taskId, input.roundId, revision]));
    db.prepare('INSERT OR IGNORE INTO memory_inbox VALUES (?, ?, ?, ?, ?, 0, ?)')
      .run(id, store.id, store.scope, JSON.stringify(input), revision, new Date().toISOString());
    return id;
  }
  function pending(store: SemanticStore) {
    return db.prepare('SELECT * FROM memory_inbox WHERE store_id = ? AND scope = ? AND processed = 0 ORDER BY created_at, id LIMIT 10')
      .all(store.id, store.scope).map((row): MemoryBatch => ({ ...JSON.parse(String(row.input)), id: String(row.id),
        storeId: store.id, scope: store.scope, revision: String(row.revision) }));
  }
  const processed = (id: string) => Boolean(db.prepare('SELECT processed FROM memory_inbox WHERE id = ?').get(id)?.processed);
  const finish = (id: string) => db.prepare('UPDATE memory_inbox SET processed = 1 WHERE id = ?').run(id);
  const queueStores = () => db.prepare('SELECT DISTINCT store_id FROM memory_inbox WHERE processed = 0').all().map((row) => String(row.store_id));
  const pendingCount = (storeId: string) => Number(db.prepare('SELECT COUNT(*) AS count FROM memory_inbox WHERE store_id = ? AND processed = 0').get(storeId)?.count);
  return { write, hydrate, summary, recall, cleanOrphans, removeStore, enqueue, pending, processed, finish, queueStores, pendingCount };
}
