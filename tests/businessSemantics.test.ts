import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { createSemantics, SemanticError } from '../businessSemantics';
import { createPiHandler } from '../piServer';
import type { ExperienceOperation, FeedbackContent, ReviewInput } from '../src/evolution';
import type { NativeEvent } from '../nativeWorkspace';
import { analyze, demoDataset, demoReviewDataset, describeInsight, type Report } from '../src/demo';
import { taskBelongsToStore, type AnalysisTask } from '../src/analysisTasks';
import { allFilters, datasetOptions, isComparable, makeContext, queryBreakdown, queryMetrics, type Dataset } from '../src/orders';
import { emptyStoreDataset, experienceStatus, matchingMetrics, normalizationVersion, profileRules, type EntryInput, type SemanticEntry, type SemanticSnapshot } from '../src/semantics';
import { readDashboardAttachment, type DashboardAttachment, type DashboardEvent, type PiEvent } from '../src/piApi';
import { defaultPlan, normalizePlanChannels, parseDashboardPlan, validatePlanOptions, type DashboardPlan } from '../src/dashboardPlan';
import { boardLibraryKey, defaultBoard, linkBoardDataset, readBoardLibrary, storeBoards } from '../src/boardLibrary';

test('看板库恢复旧版名称和订单来源，分别绑定每张看板的文件', () => {
  const demo = demoDataset('orders');
  const imported: Dataset = { ...demo, id: 'file-a', store: { id: 'store-a', name: '门店 A' },
    source: { kind: 'import', filename: 'a.csv', sheet: 'CSV', importedAt: '2026-11-30', hash: 'a' } };
  const plan = { ...defaultPlan('orders', 'channel'), title: '经营看板 A', channel: '外卖' };
  const entries = new Map([
    ['shop-advisor.boards.v1.import.store-a', JSON.stringify({ active: 'a', boards: [{ id: 'a', plan }] })],
    [`shop-advisor.boards.v1.demo.${demo.store.id}`, JSON.stringify({ active: 'b', boards: [{ id: 'b', plan: { ...plan, title: '经营看板 B' } }] })],
  ]);
  const storage = { length: entries.size, key: (index: number) => [...entries.keys()][index], getItem: (key: string) => entries.get(key) ?? null } as Storage;
  const { legacyActive, ...library } = readBoardLibrary(storage, [imported], imported.id, demo.store.id);
  assert.equal(legacyActive, 'a');
  assert.deepEqual(library.boards.map(({ name, datasetId }) => [name, datasetId]), [['经营看板 A', 'file-a'], ['经营看板 B', undefined]]);
  const bindings = { 'file-a': 'store-a', 'file-new-a': 'store-a', 'file-preset-b': 'store-b' };
  const link = (board: string, dataset: string, store: string, saved = library) =>
    linkBoardDataset(saved, board, dataset, store, bindings, demo.store.id);
  assert.equal(storeBoards(library, 'store-a', bindings, demo.store.id).presetDatasetId, 'file-a');
  assert.equal(storeBoards(library, 'store-b', bindings, demo.store.id).presetDatasetId, undefined);
  const next = link(defaultBoard, 'file-preset-b', 'store-b', link('a', 'file-new-a', 'store-a'));
  assert.equal(next.boards[0].datasetId, 'file-new-a');
  assert.equal(next.boards[0].plan?.channel, '');
  assert.equal(next.boards[1].datasetId, undefined);
  assert.equal(next.boards[1].plan?.channel, '外卖');
  assert.deepEqual(storeBoards(next, 'store-b', bindings, demo.store.id), { presetDatasetId: 'file-preset-b', boards: [] });
  const mixed = { ...next, presetsByStore: { 'store-b': 'file-a' }, boards: [...next.boards, { id: 'mixed', name: 'B 店看板', storeId: 'store-b', datasetId: 'file-a' }] };
  assert.deepEqual(storeBoards(mixed, 'store-b', bindings, demo.store.id), {
    presetDatasetId: undefined, boards: [{ id: 'mixed', name: 'B 店看板', storeId: 'store-b', datasetId: undefined }],
  });
  assert.deepEqual(storeBoards(next, demo.store.id, bindings, demo.store.id).boards.map(({ id }) => id), ['b']);
  assert.throws(() => link('a', 'file-preset-b', 'store-b'), /不属于当前门店/);
  assert.throws(() => link(defaultBoard, 'file-a', 'store-b'), /不属于当前门店/);
  assert.throws(() => link('removed', 'file-a', 'store-a'), /已删除/);
  entries.set(boardLibraryKey, JSON.stringify({ ...next, boards: next.boards.filter(({ id }) => id !== 'a') }));
  const restored = readBoardLibrary(storage, [imported], imported.id, demo.store.id);
  assert.deepEqual(restored.boards.map(({ id }) => id), ['b']);
  assert.equal(storeBoards(restored, 'store-b', bindings, demo.store.id).presetDatasetId, 'file-preset-b');
  entries.set(boardLibraryKey, JSON.stringify({ boards: [{ id: 'old-business', name: '旧看板', datasetId: 'file-a' }, { id: 'old-demo', name: '旧演示看板' }] }));
  const legacyV2 = readBoardLibrary(storage, [imported], imported.id, demo.store.id);
  assert.deepEqual(storeBoards(legacyV2, 'store-a', bindings, demo.store.id).boards.map(({ id }) => id), ['old-business']);
  assert.deepEqual(storeBoards(legacyV2, demo.store.id, bindings, demo.store.id).boards.map(({ id }) => id), ['old-demo']);
});

test('多渠道趋势配置保留渠道，使用门店别名并提示缺失渠道', () => {
  const plan = parseDashboardPlan({ title: '渠道趋势', widgets: [
    { kind: 'trend', metric: 'orders', width: 'full', channels: ['外卖', '堂食'] },
  ] });
  const options = { dimensions: ['channel'] as const, channels: ['外卖', '门店'], slots: [], slotLabels: {},
    channelAliases: [{ raw: '堂食', canonical: '门店' }] };
  const catalog = { ...options, dimensions: [...options.dimensions] };
  const normalized = normalizePlanChannels(plan, catalog);
  assert.deepEqual(normalized.widgets[0].channels, ['外卖', '门店']);
  assert.doesNotThrow(() => validatePlanOptions(normalized, catalog));
  assert.throws(() => validatePlanOptions(plan, { ...catalog, channelAliases: [] }), /没有「堂食」渠道/);
  assert.throws(() => validatePlanOptions(normalized, { ...catalog, dimensions: [] }), /缺少完整的渠道数据/);
  assert.deepEqual(parseDashboardPlan(JSON.parse(JSON.stringify(normalized))).widgets[0], normalized.widgets[0]);
});

test('分项对比保留标签指标和样式，并容许部分维度不可用', () => {
  const widget = { kind: 'comparison', width: 'full', metric: 'orders', dimension: 'day', chartStyle: 'horizontal', tabs: [
    { dimension: 'channel' }, { dimension: 'day', metric: 'ticket' },
  ] };
  const draft = { title: '经营日报', theme: 'lake', density: 'compact', widgets: [widget] };
  const saved = parseDashboardPlan(JSON.parse(JSON.stringify(draft)));
  assert.equal(saved.theme, 'lake');
  assert.equal(saved.density, 'compact');
  assert.deepEqual(saved.widgets, [widget]);
  const options = { dimensions: ['day' as const], channels: [], slots: [], slotLabels: {} };
  assert.doesNotThrow(() => validatePlanOptions(saved, options));
  assert.throws(() => validatePlanOptions(saved, { ...options, dimensions: [] }), /缺少分项对比/);
  assert.throws(() => parseDashboardPlan({ ...draft, widgets: [{ ...widget, tabs: [...widget.tabs, widget.tabs[0]] }] }), /不能重复/);
  assert.throws(() => parseDashboardPlan({ ...draft, widgets: [{ ...widget, chartStyle: 'area' }] }), /图表样式与组件类型/);
  assert.equal(parseDashboardPlan({ title: '旧看板', widgets: [{ kind: 'bar', width: 'half', metric: 'orders', dimension: 'day' }] }).theme, undefined);
});

async function testDirectory(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'shop-semantics-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const ownerSlots: EntryInput[] = [
  { kind: 'slot', title: '上午', target: 'morning', startTime: '08:00', endTime: '11:00', description: '测试门店上午时段', status: 'enabled' },
  { kind: 'slot', title: '午间', target: 'midday', startTime: '11:00', endTime: '14:00', description: '测试门店午间时段', status: 'enabled' },
  { kind: 'slot', title: '下午茶时段', target: 'afternoon', startTime: '14:00', endTime: '17:00', description: '测试门店下午茶时段', status: 'enabled' },
  { kind: 'slot', title: '晚间', target: 'evening', startTime: '17:00', endTime: '20:00', description: '测试门店晚间时段', status: 'enabled' },
];
const ownerChannel: EntryInput = { kind: 'channel', title: '平台外送', alias: '平台外送', target: '外卖', description: '测试门店渠道', status: 'enabled' };
function configureTestStore(db: ReturnType<typeof createSemantics>, storeId = demoDataset('orders').store.id) {
  for (const entry of [...ownerSlots, ownerChannel]) db.saveEntry(storeId, entry);
}

function openDatabase(t: TestContext, configured = true) {
  const db = createSemantics(':memory:');
  t.after(() => db.close());
  if (configured) configureTestStore(db);
  return db;
}
function eventInput(): EntryInput {
  return { kind: 'event', title: '下午茶推广暂停', description: '店主核对了平台推广记录。', target: '下午茶推广',
    start: '2026-11-21', end: '2026-11-22', startTime: '14:00', endTime: '17:00', channel: '外卖', status: 'pending', verified: true };
}
function evidence(taskId: string, snapshot: SemanticSnapshot) {
  return { taskId, contextId: snapshot.id, datasetId: snapshot.context.datasetId, title: '营收下滑复核', evidence: ['店主确认库存正常，并核对过平台停单记录。'] };
}

test('记忆管理：旧条目迁移、版本校验和恢复', async (t) => {
  const root = await testDirectory(t);
  const path = join(root, 'business-semantics.sqlite');
  const dataset = demoDataset('orders');
  const original = createSemantics(path);
  const store = original.workspace('demo', dataset.id).store!;
  original.close();
  const legacy = new DatabaseSync(path);
  const entry = { id: randomUUID(), storeId: store.id, version: 1, updatedAt: '2026-11-20T01:00:00Z',
    kind: 'fact', title: '招牌产品', description: '主打产品为蜜桃拿铁。', status: 'enabled', verified: true };
  legacy.prepare('INSERT INTO agent_memories VALUES (?, ?, ?)').run(entry.id, store.id, JSON.stringify(entry));
  legacy.prepare('INSERT INTO semantic_revisions VALUES (?, ?, ?)').run(entry.id, 1, JSON.stringify(entry));
  legacy.exec('PRAGMA user_version = 6');
  legacy.close();

  const db = createSemantics(path);
  t.after(() => db.close());
  const directory = join(root, 'memory', 'demo', store.id);
  const first = db.workspace('demo', dataset.id).entries.find(({ id }) => id === entry.id)!;
  assert.equal(first.description, entry.description);
  assert.doesNotMatch(await readFile(join(directory, 'MEMORY.md'), 'utf8'), /蜜桃拿铁/);
  const next = db.saveEntry(store.id, { ...first, description: '主打产品为橙香拿铁。' }, first.id, first.version);
  await writeFile(join(directory, 'facts', entry.id, 'v2.md'), '损坏文件');
  assert.equal(db.workspace('demo', dataset.id).entries.find(({ id }) => id === entry.id)?.unavailable, true);
  const restored = db.saveEntry(store.id, next, next.id, next.version, 1);
  assert.equal(restored.description, entry.description);
  assert.match(await readFile(join(directory, 'facts', entry.id, 'v3.md'), 'utf8'), /蜜桃拿铁/);
});

test('业务背景条目删除：停止匹配，保留历史并按门店恢复', (t) => {
  const db = openDatabase(t, false);
  const dataset = demoDataset('orders');
  const store = db.workspace('demo', dataset.id).store!;
  const other = db.saveStore({ name: store.name, scope: 'demo', timeZone: 'Asia/Shanghai' });
  const knowledge: EntryInput = { kind: 'knowledge', title: '会员表现', description: '本店用会员表现指订单量。', target: 'orders', status: 'enabled' };
  const metric: EntryInput = { kind: 'metric_definition', title: '会员占比', description: '会员有效订单数除以总订单数。', unit: '%', dataFields: '会员标记、订单号', status: 'enabled' };
  const channel: EntryInput = { ...ownerChannel, title: '蓝标渠道', alias: '蓝标渠道' };
  const entries = [channel, knowledge, metric].map((entry) => db.saveEntry(store.id, entry));
  const otherEntries = [channel, knowledge, metric].map((entry) => db.saveEntry(other.id, entry));
  const context = makeContext(dataset, 7, 'revenue');
  const resolve = () => db.resolve({ taskId: randomUUID(), dataset, context, expression: '会员表现、会员占比、蓝标渠道', explicit: false });
  const before = resolve();
  assert.equal(before.context.metric, 'orders');
  assert.equal(before.context.filters.channel, '外卖');
  assert.deepEqual(new Set(before.entries.map(({ entry }) => entry.id)), new Set(entries.map(({ id }) => id)));
  const deleted = entries.map((entry) => {
    const remove = { storeId: store.id, id: entry.id, version: entry.version, operation: 'delete' as const };
    assert.throws(() => db.changeBackgroundStatus({ ...remove, storeId: other.id }), /找不到本店/);
    const updated = db.changeBackgroundStatus(remove);
    assert.ok(updated.deletedAt);
    assert.throws(() => db.changeBackgroundStatus(remove), /已有新版/);
    assert.equal(db.history(store.id, entry.id).at(-1)?.description, entry.description);
    return updated;
  });
  const after = resolve();
  assert.equal(after.context.metric, 'revenue');
  assert.equal(after.context.filters.channel, context.filters.channel);
  assert.deepEqual(after.entries, []);
  assert.deepEqual(profileRules(deleted, context.current).channels, []);
  assert.equal(db.workspace('demo', undefined, other.id).entries.filter(({ deletedAt }) => !deletedAt).length, otherEntries.length);
  const replacement = db.saveEntry(store.id, metric);
  const restore = (entry: SemanticEntry) => db.changeBackgroundStatus({ storeId: store.id, id: entry.id, version: entry.version, operation: 'restore' });
  assert.throws(() => restore(deleted[2]), /同名指标口径/);
  db.changeBackgroundStatus({ storeId: store.id, id: replacement.id, version: replacement.version, operation: 'delete' });
  for (const entry of deleted) assert.equal(restore(entry).deletedAt, undefined);
  assert.deepEqual(new Set(resolve().entries.map(({ entry }) => entry.id)), new Set(entries.map(({ id }) => id)));
});

test('记忆管理：删除后停止召回，保留历史并可恢复', (t) => {
  const db = openDatabase(t, false);
  const dataset = demoDataset('orders');
  const store = db.workspace('demo', dataset.id).store!;
  const other = db.saveStore({ name: store.name, scope: 'demo', timeZone: 'Asia/Shanghai' });
  const context = makeContext(dataset, 7, 'revenue');
  const input = { roundId: randomUUID(), title: '分析偏好', message: '确认周末要单独比较。', evidence: [] };
  db.queueMemory(randomUUID(), dataset, context, input);
  db.organizeExplicit(store.id);
  const original = db.memoryOverview('demo', store.id).core[0].entry;
  const remove = { storeId: store.id, id: original.id, version: original.version, operation: 'delete' as const };
  assert.throws(() => db.changeMemoryStatus({ ...remove, storeId: other.id }), /找不到本店/);
  const deleted = db.changeMemoryStatus(remove);
  assert.ok(deleted.deletedAt);
  assert.throws(() => db.changeMemoryStatus(remove), /已有新版/);
  db.queueMemory(randomUUID(), dataset, context, { ...input, roundId: randomUUID() });
  db.organizeExplicit(store.id);
  assert.equal(db.memoryOverview('demo', store.id).recent.length, 0);
  assert.deepEqual(db.resolve({ taskId: randomUUID(), dataset, context }).memories, []);
  assert.equal(db.history(store.id, original.id).at(-1)?.description, original.description);
  const restored = db.changeMemoryStatus({ ...remove, version: deleted.version, operation: 'restore' });
  assert.equal(restored.deletedAt, undefined);
  assert.equal(db.memoryOverview('demo', store.id).core[0].entry.id, original.id);
});

test('记忆管理：仅总结会话偏好，跨会话去重并按门店隔离', async (t) => {
  const path = join(await testDirectory(t), 'business-semantics.sqlite');
  let db = createSemantics(path);
  const dataset = demoDataset('orders');
  const store = db.workspace('demo', dataset.id).store!;
  const another = db.saveStore({ name: store.name, scope: 'demo', timeZone: 'Asia/Shanghai' });
  const business = db.saveStore({ name: store.name, scope: 'business', timeZone: 'Asia/Shanghai' });
  const context = makeContext(dataset, 7, 'revenue', { channel: '外卖', timeSlot: '' });
  const pref = { roundId: randomUUID(), title: '分析偏好', message: '确认周末要单独比较。', evidence: [] };
  const taskId = randomUUID();
  assert.equal(db.queueMemory(taskId, dataset, context, pref), db.queueMemory(taskId, dataset, context, pref));
  db.close();
  db = createSemantics(path);
  t.after(() => db.close());
  db.organizeExplicit(store.id);
  db.queueMemory(randomUUID(), dataset, context, { ...pref, roundId: randomUUID() });
  db.organizeExplicit(store.id);
  const core = db.memoryOverview('demo', store.id).core;
  assert.equal(core.length, 1);
  assert.equal(core[0].entry.sources?.length, 2);
  const fact: EntryInput = { kind: 'fact', title: '主打产品', description: '轻轻茉莉', status: 'enabled', verified: true };
  db.saveEntry(store.id, fact);
  db.saveEntry(store.id, { ...fact, kind: 'constraint' });
  for (const message of ['确认本店主打产品是轻轻茉莉。', '请记住本店主打产品是轻轻茉莉。', '今天分析外卖订单。']) {
    assert.equal(db.queueMemory(randomUUID(), dataset, context, { ...pref, roundId: randomUUID(), message }), undefined);
  }
  assert.throws(() => db.saveWorkspaceEntry(store.id, fact), /自动生成/);
  const quote = '以后每次报告先展示渠道对比。';
  db.queueMemory(randomUUID(), dataset, context, { ...pref, roundId: randomUUID(), message: quote });
  const [pending] = db.memoryPending(store.id);
  db.publishMemory(pending, [
    { input: { ...fact, preference: true }, quote: fact.description, confirmed: true },
    { input: { ...fact, kind: 'event', preference: true }, quote, confirmed: true },
    { input: { ...fact, title: '优先展示渠道对比', description: quote, preference: true }, quote, confirmed: true },
  ]);
  const query = () => db.resolve({ taskId: randomUUID(), dataset, context, expression: '这段时间的营业额' });
  const used = query().memories!;
  assert.deepEqual(new Set(used.map(({ entry }) => entry.title)), new Set(['周末单独比较', '优先展示渠道对比']));
  assert.ok(query().entries.some(({ entry }) => entry.kind === 'constraint' && entry.title === '主打产品'));
  for (const other of [another, business]) assert.deepEqual(db.memoryOverview(other.scope, other.id).core, []);
  const preferred = core[0].entry;
  db.saveEntry(store.id, { ...preferred, status: 'disabled', description: db.history(store.id, preferred.id)[0].description }, preferred.id, preferred.version);
  assert.ok(!query().memories!.some(({ entry }) => entry.id === preferred.id));
  assert.ok(used.some(({ entry }) => entry.id === preferred.id && entry.version === preferred.version));
});

test('门店自定义指标口径可保存、修订和停用，按门店与提问召回', (t) => {
  const db = openDatabase(t);
  const dataset = demoDataset('orders');
  const context = makeContext(dataset, 7, 'revenue');
  const storeId = db.workspace('demo', dataset.id).store!.id;
  const input: EntryInput = { kind: 'metric_definition', status: 'enabled', title: '会员订单占比',
    description: '会员有效订单数除以有效订单总数。', unit: '%', dataFields: '订单编号、会员标记、订单状态' };
  const resolve = (expression: string) => db.resolve({ taskId: randomUUID(), dataset, context, expression });
  assert.throws(() => db.saveEntry(storeId, { ...input, unit: '' }), /指标单位/);
  const namedByOwner = db.saveEntry(storeId, { ...input, title: '营业额' });
  assert.equal(namedByOwner.title, '营业额');
  const saved = db.saveEntry(storeId, input);
  assert.throws(() => db.saveEntry(storeId, { ...input, title: '会员 订单占比' }), /同名/);
  const anotherStore = db.saveStore({ name: '另一家门店', timeZone: 'Asia/Shanghai', scope: 'demo' });
  assert.deepEqual(db.workspace('demo', undefined, anotherStore.id).entries, []);
  assert.equal(resolve('最近营业额').entries.some(({ entry }) => entry.id === saved.id), false);
  assert.equal(resolve('会员订单占比怎么算？').entries.find(({ entry }) => entry.id === saved.id)?.entry.dataFields, input.dataFields);
  const edited = db.saveEntry(storeId, { ...saved, unit: '百分比' }, saved.id, saved.version);
  const disabled = db.saveEntry(storeId, { ...edited, status: 'disabled' }, edited.id, edited.version);
  assert.equal(resolve(input.title).entries.some(({ entry }) => entry.id === saved.id), false);
  assert.deepEqual(db.history(storeId, saved.id).map((entry) => entry.unit), ['百分比', '百分比', '%']);
  const restored = db.saveEntry(storeId, disabled, disabled.id, disabled.version, saved.version);
  assert.equal(restored.unit, '%');
  assert.equal(resolve(input.title).entries.find(({ entry }) => entry.id === saved.id)?.entry.version, restored.version);
});

test('空门店只使用店主设置，同名门店的档案、知识与口径各自生效', (t) => {
  const db = openDatabase(t, false);
  const dataset = demoDataset('orders');
  const first = db.workspace('demo', dataset.id);
  assert.deepEqual(first.entries, []);
  assert.equal(first.store?.timeZone, '');
  const context = makeContext(dataset, 7, 'revenue');
  const early = db.resolveDemo({ taskId: randomUUID(), dataset, context, expression: '下午茶时段平台外送' });
  assert.equal(early.context.filters.channel, '平台外送');
  assert.equal(early.context.filters.timeSlot, '');
  assert.equal(early.issues[0]?.field, 'time');
  assert.equal(early.available.includes('time_slot'), false);
  const explicit = db.resolveDemo({ taskId: randomUUID(), dataset, context, expression: '下午 14:00-17:00 的营业额' });
  assert.deepEqual(explicit.issues, []);
  assert.deepEqual(explicit.context.filters.timeRange, { start: 840, end: 1020 });

  const other = db.saveStore({ name: first.store!.name, scope: 'demo', timeZone: 'Asia/Shanghai' });
  const otherDataset = { ...dataset, id: 'demo-other', store: other };
  db.bind({ datasetId: otherDataset.id, storeId: other.id, scope: 'demo', label: '另一家同名门店订单' });
  db.saveEntry(first.store!.id, ownerSlots[2]);
  db.saveEntry(first.store!.id, ownerChannel);
  db.saveEntry(first.store!.id, { kind: 'knowledge', title: '杯数', target: 'orders', status: 'enabled', description: '本店指有效订单量。' });
  db.saveEntry(first.store!.id, { kind: 'metric_definition', title: '会员转化', description: '会员有效订单数除以总订单数。', unit: '%', dataFields: '会员标记、订单号', status: 'enabled' });
  assert.deepEqual(db.workspace('demo', otherDataset.id).entries, []);
  const otherWorkspace = db.workspace('demo', dataset.id, other.id, 'background');
  assert.equal(otherWorkspace.store?.id, other.id);
  assert.equal(otherWorkspace.binding, undefined);
  assert.deepEqual(otherWorkspace.entries, []);
  const expression = '下午茶时段平台外送的杯数和会员转化';
  const taskId = randomUUID();
  const local = db.resolve({ taskId, dataset, context, expression });
  assert.equal(local.context.metric, 'orders');
  assert.equal(local.context.filters.channel, '外卖');
  assert.equal(local.context.filters.timeSlot, 'afternoon');
  assert.ok(local.entries.some(({ entry }) => entry.title === '会员转化'));
  const isolated = db.resolve({ taskId, dataset: otherDataset, context: makeContext(otherDataset, 7, 'revenue'), expression, reuse: local.id });
  assert.equal(isolated.context.storeId, other.id);
  assert.equal(isolated.context.metric, 'revenue');
  assert.equal(isolated.context.filters.channel, '平台外送');
  assert.deepEqual(isolated.entries, []);
});

test('升级移除旧预置，保留店主录入和已修改的档案', async (t) => {
  const path = join(await testDirectory(t), 'business-semantics.sqlite');
  const dataset = demoDataset('orders');
  const first = createSemantics(path);
  const initial = first.workspace('demo', dataset.id).store!;
  const seed = { ...ownerSlots[2], id: 'demo-profile-1', storeId: initial.id, version: 1, updatedAt: initial.updatedAt, origin: 'demo' };
  const edited = { ...ownerChannel, id: 'demo-profile-2', storeId: initial.id, version: 2, updatedAt: initial.updatedAt, origin: 'owner' };
  const own = first.saveEntry(initial.id, { kind: 'knowledge', title: '常客', description: '本店按签名记录。', status: 'enabled' });
  first.close();
  const legacy = new DatabaseSync(path);
  legacy.prepare('UPDATE stores SET value = ? WHERE id = ?').run(JSON.stringify({ ...initial, timeZone: 'Asia/Shanghai' }), initial.id);
  legacy.prepare('INSERT INTO industry_entries VALUES (?, NULL, ?)').run('terms', JSON.stringify({ title: '预置术语' }));
  for (const item of [seed, edited]) legacy.prepare('INSERT INTO store_profile_items VALUES (?, ?, ?)').run(item.id, item.storeId, JSON.stringify(item));
  legacy.exec('PRAGMA user_version = 3');
  legacy.close();
  const upgraded = createSemantics(path);
  const migrated = upgraded.workspace('demo', dataset.id);
  assert.equal(migrated.store?.timeZone, '');
  assert.deepEqual(new Set(migrated.entries.map(({ id }) => id)), new Set([own.id, edited.id]));
  upgraded.close();
  const reopened = createSemantics(path);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.workspace('demo', dataset.id), migrated);
});

test('删除门店只移除本店并暂停分析，重启后仍可恢复原绑定与档案', async (t) => {
  const path = join(await testDirectory(t), 'business-semantics.sqlite');
  const dataset = demoDataset('orders');
  const context = makeContext(dataset, 7, 'revenue');
  const first = createSemantics(path);
  const store = first.workspace('demo', dataset.id).store!;
  const other = first.saveStore({ name: store.name, scope: 'demo', timeZone: 'Asia/Shanghai' });
  const entry = first.saveEntry(store.id, ownerSlots[2]);
  const otherEntry = first.saveEntry(other.id, ownerChannel);
  const deleted = first.changeStoreStatus({ ...store, operation: 'delete' });
  assert.throws(() => first.changeStoreStatus({ ...store, operation: 'restore' }), /已有变更/);
  assert.throws(() => first.changeStoreStatus({ ...deleted, scope: 'business', operation: 'restore' }), /找不到该门店/);
  first.close();

  const db = createSemantics(path);
  t.after(() => db.close());
  const archived = db.workspace('demo', dataset.id);
  assert.equal(archived.store, undefined);
  assert.equal(archived.deletedBinding, true);
  assert.deepEqual(archived.stores.map(({ id }) => id), [other.id]);
  assert.deepEqual(archived.deletedStores.map(({ id }) => id), [store.id]);
  assert.deepEqual(db.workspace('demo', undefined, other.id).entries.map(({ id }) => id), [otherEntry.id]);
  assert.throws(() => db.resolve({ taskId: randomUUID(), dataset, context }), /恢复门店后可继续分析/);
  assert.throws(() => db.bind({ datasetId: dataset.id, storeId: other.id, scope: 'demo', label: '另一家门店' }), /已绑定到另一家门店/);

  const restored = db.changeStoreStatus({ ...deleted, operation: 'restore' });
  assert.equal(restored.id, store.id);
  assert.equal(db.workspace('demo', dataset.id).binding?.storeId, store.id);
  assert.deepEqual(db.workspace('demo', dataset.id).entries.map(({ id }) => id), [entry.id]);
  assert.equal(db.resolve({ taskId: randomUUID(), dataset, context }).context.storeId, store.id);
});

test('选择门店后分析按真实订单归属锁定，空门店可读取档案且不会查到其他店的订单', (t) => {
  const db = openDatabase(t, false);
  const demo = demoDataset('orders');
  const first = db.workspace('demo', demo.id).store!;
  const second = db.saveStore({ name: first.name, scope: 'demo', timeZone: 'Asia/Shanghai' });
  const { bindings } = db.analysisStores();
  assert.equal(bindings[demo.id], first.id);
  const empty = emptyStoreDataset(second);
  db.saveEntry(first.id, { kind: 'knowledge', title: '一店术语', description: '一店资料', status: 'enabled' });
  db.saveEntry(second.id, { kind: 'knowledge', title: '二店术语', description: '二店资料', status: 'enabled' });
  const firstContext = { ...makeContext(demo, 7, 'revenue'), analysisStoreId: first.id };
  const secondContext = { ...makeContext(empty, 7, 'revenue'), analysisStoreId: second.id };
  const taskId = randomUUID();
  const analyze = (dataset: Dataset, context: typeof firstContext, id = taskId) =>
    db.analyzeRound({ taskId: id, roundId: randomUUID(), title: '查看营业额', dataset, context });
  assert.throws(() => analyze(demo, { ...firstContext, analysisStoreId: second.id }), /不属于所选门店/);
  assert.ok(analyze(demo, firstContext).snapshot.entries.some(({ entry }) => entry.title === '一店术语'));
  assert.throws(() => analyze(empty, secondContext), /该任务属于其他门店/);
  assert.throws(() => analyze({ ...empty, orders: demo.orders }, secondContext, randomUUID()), /不属于所选门店/);
  const other = analyze(empty, secondContext, randomUUID());
  assert.deepEqual(other.snapshot.entries.map(({ entry }) => entry.title), ['二店术语']);
  assert.equal(other.report?.summary.current.orders, null);
  assert.equal(other.report?.context.storeId, second.id);
  const task: AnalysisTask = { id: taskId, prompt: '查看营业额', context: firstContext, storeId: first.id, messages: [] };
  assert.ok(taskBelongsToStore(task, first.id, bindings));
  assert.ok(!taskBelongsToStore(task, second.id, bindings));
  assert.ok(!taskBelongsToStore({ ...task, context: secondContext }, first.id, bindings));
});

test('模糊诉求与门店词汇可区分，别名与时段冲突需要澄清', (t) => {
  const db = openDatabase(t);
  const dataset = demoDataset('orders');
  const context = makeContext(dataset, 7, 'revenue');
  assert.deepEqual(matchingMetrics('最近生意变差了'), []);
  assert.deepEqual(matchingMetrics('最近单子少了'), ['orders']);
  const resolved = db.resolve({ taskId: randomUUID(), dataset, context, expression: '下午茶时段 平台 外送 的单子少了' });
  assert.deepEqual(resolved.context.filters, { channel: '外卖', timeSlot: 'afternoon', timeRange: undefined });
  assert.equal(resolved.context.metric, 'orders');
  assert.deepEqual(resolved.issues, []);
  assert.equal(queryMetrics(dataset, resolved.context).current.orders, 42);
  const storeId = resolved.context.storeId;
  db.saveEntry(storeId, { kind: 'channel', title: '重复映射', description: '复核用', alias: '平台外送', target: '门店', status: 'enabled' });
  const conflict = db.resolve({ taskId: randomUUID(), dataset, context, expression: '平台外送订单' });
  assert.equal(conflict.issues[0]?.field, 'channel');
  assert.deepEqual(new Set(conflict.issues[0]?.options), new Set(['外卖', '门店']));
});

test('缺少支付时分保留完整汇总，确认完整且没有订单返回真实零值', (t) => {
  const db = openDatabase(t);
  const dataset = demoDataset('missing');
  const context = makeContext(dataset, 7, 'revenue');
  const overall = queryMetrics(dataset, context);
  assert.ok(isComparable(overall));
  assert.equal(overall.current.orders, 426);
  assert.equal(datasetOptions(dataset, context).dimensions.includes('time_slot'), false);
  const snapshot = db.resolveDemo({ taskId: randomUUID(), dataset, context, expression: '下午茶时段' });
  const incomplete = queryMetrics(dataset, snapshot.context);
  assert.equal(incomplete.current.orders, null);
  assert.equal(incomplete.coverage.current.covered, 0);
  assert.ok((incomplete.previous.orders ?? 0) > 0);
  const zero = queryMetrics({ ...dataset, orders: [] }, snapshot.context);
  assert.deepEqual(zero.current, { revenue: 0, orders: 0, ticket: null });
  assert.ok(isComparable(zero));
});

test('模拟工具失败保留汇总，重试沿用原条件和原版本', (t) => {
  const db = openDatabase(t);
  const dataset = demoDataset('failure');
  const base = makeContext(dataset, 7, 'revenue', allFilters);
  const snapshot = db.resolveDemo({ taskId: randomUUID(), dataset, context: base });
  const report = analyze(dataset, snapshot.context, undefined, snapshot);
  assert.equal(report.detailStatus, 'error');
  assert.equal(report.calls.at(-1)?.status, 'error');
  assert.equal(report.calls.find((call) => call.tool === 'query_metrics')?.status, 'ok');
  const retried = analyze(dataset, report.context, report, snapshot);
  assert.equal(retried.detailStatus, 'ok');
  assert.equal(retried.calls.at(-1)?.input.semanticContextId, snapshot.id);
  assert.deepEqual(retried.summary, report.summary);
});

test('旧事件历史跨重启保留，退出记忆管理和新分析', async (t) => {
  const path = join(await testDirectory(t), 'business-semantics.sqlite');
  const dataset = demoDataset('orders');
  const context = makeContext(dataset, 7, 'revenue');
  const taskId = randomUUID();
  const first = createSemantics(path);
  const snapshot = first.resolveDemo({ taskId, dataset, context });
  const draft = first.propose(eventInput(), evidence(taskId, snapshot));
  assert.equal(first.propose(eventInput(), evidence(taskId, snapshot)).id, draft.id);
  assert.equal(first.resolveDemo({ taskId: randomUUID(), dataset, context }).entries.some(({ entry }) => entry.id === draft.id), false);
  const pending = first.workspace('demo', dataset.id).entries.find(({ id }) => id === draft.id)!;
  const active = first.saveEntry(draft.storeId, { ...pending, status: 'enabled' }, pending.id, pending.version);
  const sameName = first.saveStore({ name: dataset.store.name, timeZone: 'Asia/Shanghai', scope: 'demo' });
  const otherScope = first.saveStore({ name: dataset.store.name, timeZone: 'Asia/Shanghai', scope: 'business' });
  first.bind({ datasetId: 'legacy-import', storeId: otherScope.id, label: '旧订单', scope: 'business' });
  assert.equal(first.workspace('demo', 'legacy-import').binding, undefined);
  assert.equal(first.workspace('demo', dataset.id, sameName.id).entries.length, 0);
  assert.throws(() => first.bind({ datasetId: 'business-file', storeId: sameName.id, label: '错误归属', scope: 'business' }), SemanticError);
  first.close();

  const db = createSemantics(path);
  t.after(() => db.close());
  const snapshotAfter = db.resolveDemo({ taskId: randomUUID(), dataset, context });
  assert.ok(!snapshotAfter.entries.some(({ entry }) => entry.id === draft.id));
  assert.ok(!snapshotAfter.memories?.some(({ entry }) => entry.id === draft.id));
  assert.ok(!db.workspace('demo', dataset.id, draft.storeId, 'memory').entries.some(({ id }) => id === draft.id));
  assert.ok(!db.workspace('demo', dataset.id, draft.storeId, 'background').entries.some(({ id }) => id === draft.id));
  assert.equal(db.history(draft.storeId, draft.id)[0].version, active.version);
  assert.equal(db.history(draft.storeId, draft.id).at(-1)?.description, pending.description);
});

async function listen(server: Server, t: TestContext) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}
type ToolRequest = { name: string; args: object };

test('业务背景删除接口可删除并恢复已停用的门店术语', async (t) => {
  const root = await testDirectory(t);
  const handler = createPiHandler(undefined, root);
  const host = await listen(createServer((request, response) => {
    void handler(request, response, () => response.writeHead(404).end());
  }), t);
  const headers = { 'Content-Type': 'application/json', 'X-Shop-Client': randomUUID() };
  async function post(action: string, body: object) {
    const response = await fetch(host + '/api/semantics/' + action, {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, action);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
    return (await response.json()).value;
  }
  const store = await post('store', { scope: 'demo', name: '删除接口测试门店', timeZone: 'Asia/Shanghai' });
  const entry: SemanticEntry = await post('entry', { storeId: store.id, input: {
    kind: 'knowledge', title: '主打产品', description: '测试术语', status: 'disabled',
  } });
  const key = { storeId: store.id, id: entry.id };
  const deleted: SemanticEntry = await post('background-status', { ...key, version: entry.version, operation: 'delete' });
  assert.ok(deleted.deletedAt);
  const workspace = await post('workspace', { scope: 'demo', storeId: store.id, view: 'background' });
  assert.equal(workspace.entries.find((item: SemanticEntry) => item.id === entry.id)?.deletedAt, deleted.deletedAt);
  const restored: SemanticEntry = await post('background-status', { ...key, version: deleted.version, operation: 'restore' });
  assert.equal(restored.deletedAt, undefined);
  assert.equal(restored.status, 'disabled');
});

function assistantChunks(id: string, content: string | ToolRequest | ToolRequest[]) {
  const delta = typeof content === 'string' ? { content }
    : { tool_calls: [content].flat().map(({ name, args }, index) => ({
      index, id: `call_${id}_${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) },
    })) };
  return [{ delta: { role: 'assistant', ...delta }, finish_reason: null }, { delta: {}, finish_reason: typeof content === 'string' ? 'stop' : 'tool_calls' }]
    .map((choice) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1795870000, model: 'test-local', choices: [{ index: 0, ...choice }] })}\n\n`)
    .join('') + 'data: [DONE]\n\n';
}

test('分析输入框同时提供经营工具和原生工具，并恢复工具记录', async (t) => {
  const root = await testDirectory(t);
  let sawIntegratedTools = false;
  let sawRestoredResult = false;
  let nextTool = true;
  const endpoint = await listen(createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    const names = new Set(payload.tools?.map((tool: { function: { name: string } }) => tool.function.name));
    sawIntegratedTools ||= ['read', 'write', 'ask_user', 'query_metrics', 'codemode', 'tool_search'].every((name) => names.has(name));
    let reply: string | ToolRequest = '读取完成。';
    if (nextTool) {
      nextTool = false;
      const user = payload.messages.findLast((message: { role: string }) => message.role === 'user');
      const path = JSON.stringify(user?.content ?? '').match(/uploads\/[a-f0-9-]+\/1-fixture\.txt/)?.[0] ?? '';
      reply = { name: 'read', args: { path } };
    } else if (JSON.stringify(payload.messages).includes('在重启后继续')) {
      sawRestoredResult = payload.messages.some((message: { role: string; content: unknown }) =>
        message.role === 'tool' && JSON.stringify(message.content).includes('fixture-native-result'));
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(assistantChunks(randomUUID(), reply));
  }), t);
  async function service() {
    const handler = createPiHandler(undefined, root);
    const host = await listen(createServer((req, res) => { void handler(req, res, () => res.writeHead(404).end()); }), t);
    const headers = { 'Content-Type': 'application/json', 'X-Shop-Client': randomUUID() };
    return (action: string, body: object) => fetch(host + '/api/pi/' + action, { method: 'POST', headers, body: JSON.stringify(body) });
  }
  const post = await service();
  const saved = await post('save-model', { endpoint, model: 'test-local', protocol: 'openai-completions' });
  const { models } = await saved.json();
  const modelId = models.find((entry: { endpoint: string }) => entry.endpoint === endpoint).id;
  const dataset = demoDataset('orders');
  const body = { id: randomUUID(), taskId: randomUUID(), modelId, dataset, context: makeContext(dataset, 7, 'revenue') };
  const first = await post('chat', { ...body, prompt: '读取上传的测试文件', attachments: [{ name: 'fixture.txt', text: 'fixture-native-result' }] });
  const events: PiEvent[] = (await first.text()).trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(sawIntegratedTools);
  assert.ok(events.some((event) => event.type === 'call' && event.call.tool === 'read' && event.call.status === 'ok'
    && JSON.stringify(event.call.output).includes('fixture-native-result')), JSON.stringify(events));
  const reopened = await service();
  const second = await reopened('chat', { ...body, prompt: '在重启后继续', attachments: [] });
  assert.match(await second.text(), /读取完成/);
  assert.ok(sawRestoredResult);
  const help = await reopened('chat', { ...body, prompt: '/help', attachments: [] });
  assert.ok((await help.text()).includes('/compact'));
});

test('Pi 只收到所选门店的背景，并拒绝另一门店上传的 Excel', async (t) => {
  const root = await testDirectory(t);
  const received: string[] = [];
  const model = await listen(createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    received.push(Buffer.concat(chunks).toString());
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(assistantChunks(randomUUID(), '已查看当前门店资料。'));
  }), t);
  const handler = createPiHandler(undefined, root);
  const host = await listen(createServer((request, response) => { void handler(request, response, () => response.writeHead(404).end()); }), t);
  const client = randomUUID();
  const post = (path: string, body: object) => fetch(host + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shop-Client': client }, body: JSON.stringify(body) });
  const seed = await post('/api/semantics/analysis-stores', {});
  const { value: { stores: [first] } } = await seed.json();
  const second = (await (await post('/api/semantics/store', { scope: 'demo', name: first.name, timeZone: 'Asia/Shanghai' })).json()).value;
  for (const [store, description] of [[first, 'only-store-A'], [second, 'only-store-B']]) {
    assert.ok((await post('/api/semantics/entry', { storeId: store.id, input: { kind: 'knowledge', title: '内部术语', description, status: 'enabled', verified: false } })).ok);
  }
  const pending = await post('/api/semantics/entry', { storeId: second.id, input: {
    kind: 'constraint', title: '尚未启用的配置', description: 'inactive-background', status: 'pending',
  } });
  assert.ok(pending.ok);
  assert.equal((await pending.json()).value.status, 'disabled');
  const config = await post('/api/pi/save-model', { endpoint: model, model: 'test-local', protocol: 'openai-completions' });
  const { models } = await config.json();
  const modelId = models.find((item: { endpoint: string }) => item.endpoint === model).id;
  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['订单量'], [42]]), '当期订单');
  const upload = await fetch(`${host}/api/pi/attachment?format=xlsx&storeId=${encodeURIComponent(first.id)}`, { method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Shop-Client': client }, body: write(workbook, { type: 'buffer', bookType: 'xlsx' }) });
  assert.ok(upload.ok);
  const { workbookId } = await upload.json();
  const dataset = emptyStoreDataset(second);
  const request = { id: randomUUID(), taskId: randomUUID(), modelId, dataset, prompt: '本店有哪些经营资料？',
    context: { ...makeContext(dataset, 7, 'revenue'), analysisStoreId: second.id } };
  const crossStore = await post('/api/pi/chat', { ...request, attachments: [{ workbookId, name: '订单.xlsx' }] });
  assert.equal(crossStore.ok, false);
  assert.match((await crossStore.json()).message, /工作表不属于当前门店/);
  assert.equal(received.length, 0);
  const sameStore = await post('/api/pi/chat', { ...request, attachments: [] });
  assert.ok(sameStore.ok);
  assert.match(await sameStore.text(), /已查看当前门店资料/);
  assert.equal(received.length, 1);
  assert.match(received[0], /only-store-B/);
  assert.match(received[0], /直接用于回答和分析/);
  assert.doesNotMatch(received[0], /only-store-A|inactive-background|verified/);
});

test('原生工作区启动官方界面，调用模型和内置文件工具并保存会话', { timeout: 15_000 }, async (t) => {
  const root = await testDirectory(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
  let filePath = '';
  let authorization: string | undefined;
  let toolResult = '';
  const model = await listen(createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    authorization = request.headers.authorization;
    const { messages } = JSON.parse(Buffer.concat(chunks).toString());
    toolResult = messages.find((message: { role: string }) => message.role === 'tool')?.content ?? '';
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(assistantChunks(randomUUID(), toolResult ? 'Native model response' : { name: 'read', args: { path: filePath } }));
  }), t);
  const handler = createPiHandler(undefined, process.cwd(), root);
  const host = await listen(createServer((req, res) => { void handler(req, res, () => res.writeHead(404).end()); }), t);
  const headers = { 'Content-Type': 'application/json', 'X-Shop-Client': randomUUID(), Origin: host };
  const post = (action: string, body: object, changes?: Record<string, string>) => fetch(`${host}/api/pi/${action}`, {
    method: 'POST', headers: { ...headers, ...changes }, body: JSON.stringify(body), signal,
  });
  const saved = await post('save-model', { endpoint: model, model: 'test-local', protocol: 'openai-completions', apiKey: '!fixture$token' });
  assert.ok(saved.ok, await saved.clone().text());
  const { models } = await saved.json();
  const modelId = models.find((item: { endpoint: string }) => item.endpoint === model).id;
  const options = { cols: 110, rows: 30, modelId };
  const rejected = await post('native-start', options, { Origin: 'https://unrelated.example' });
  assert.equal(rejected.status, 403);

  const started = await post('native-start', options);
  assert.ok(started.ok, started.ok ? undefined : await started.text());
  const lines = started.body!.pipeThrough(new TextDecoderStream()).getReader();
  const events: NativeEvent[] = [];
  let partial = '';
  let terminal = '';
  async function readUntil(stage: string, matches: () => boolean) {
    while (!matches()) {
      const { done, value } = await lines.read().catch((error) => {
        throw new Error(`${stage}: ${stripVTControlCharacters(terminal).slice(-1000)}`, { cause: error });
      });
      assert.equal(done, false, terminal.slice(-1000));
      const batch = (partial + value).split('\n');
      partial = batch.pop() ?? '';
      for (const line of batch) {
        const item: NativeEvent = JSON.parse(line);
        events.push(item);
        if (item.type === 'output') terminal += item.data;
      }
    }
  }
  await readUntil('startup', () => /\x1b\]0;[^\x07]+ - workspace\x07/.test(terminal));
  const ready = events[0];
  assert.ok(ready?.type === 'ready');
  const id = ready.id;
  assert.equal((await post('native-input', { id, data: '/exit\r' }, { 'X-Shop-Client': randomUUID() })).status, 400);
  assert.equal((await post('native-resize', { id, cols: 96, rows: 26 })).status, 200);
  const filename = new URLSearchParams({ id, name: '测试资料.txt' });
  const uploaded = await fetch(`${host}/api/pi/native-upload?${filename}`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body: 'Native attachment content', signal,
  });
  assert.ok(uploaded.ok, await uploaded.clone().text());
  ({ path: filePath } = await uploaded.json());
  const input = (data: string) => post('native-input', { id, data });
  await input(`Please read the uploaded file ${filePath}\r`);
  await readUntil('model reply', () => stripVTControlCharacters(terminal).includes('Native model response'));
  assert.equal(authorization, 'Bearer !fixture$token');
  assert.match(toolResult, /Native attachment content/);
  await input('/quit\r');
  await readUntil('exit', () => events.some((event) => event.type === 'exit' && event.code === 0));
  const sessionDir = join(process.env.PI_CODING_AGENT_DIR!, 'sessions');
  const journals = (await readdir(sessionDir, { recursive: true })).filter((name) => name.endsWith('.jsonl'));
  const records = await Promise.all(journals.map((name) => readFile(join(sessionDir, name), 'utf8')));
  const journal = records.find((record) => record.includes('Native model response'));
  assert.ok(journal?.includes('Native attachment content'));
});

test('智能看板逐阶段生成，使用草稿继续调整并拦截缺少维度的方案', async (t) => {
  const root = await testDirectory(t);
  let requests = 0;
  let workbookId: string;
  const draft: DashboardPlan = { title: '下午茶看板', theme: 'lake', density: 'compact', days: 7, timeSlot: 'afternoon', widgets: [
    { kind: 'metric', metric: 'revenue', width: 'half' },
    { kind: 'trend', metric: 'orders', width: 'full', chartStyle: 'area' },
    { kind: 'comparison', metric: 'orders', width: 'full', tabs: [{ dimension: 'time_slot' }, { dimension: 'day', metric: 'ticket' }] },
  ] };
  const model = await listen(createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    requests += 1;
    const content = requests === 1 ? { name: 'query_workbook', args: { workbookId, sheet: '参考指标', headerRow: 1, sumColumns: ['A'] } }
      : requests === 2 ? { name: 'draft_dashboard', args: { ...draft, summary: '已添加营业额和订单趋势。' } }
      : requests === 3 ? { name: 'draft_dashboard', args: { ...draft, summary: '尝试按渠道查数。', widgets: [{ kind: 'bar', metric: 'orders', dimension: 'channel', width: 'full' }] } }
      : { name: 'draft_dashboard', args: { ...draft, theme: undefined, density: undefined, summary: '已将趋势指标改为客单价。',
        widgets: [draft.widgets[0], { ...draft.widgets[1], metric: 'ticket' }, draft.widgets[2]] } };
    if (requests === 1) assert.match(body, /活动目标.csv.*对比时期.md.*图表示例.xlsx/);
    if (requests === 2) {
      const { messages } = JSON.parse(body);
      assert.match(messages.find((message: { role: string }) => message.role === 'tool')?.content ?? '', /75/);
    }
    if (requests > 2) assert.match(body, /下午茶看板/);
    if (requests === 3) assert.match(body, /交接记录.docx.*经营摘要.pdf/);
    if (requests === 4) assert.match(body, /缺少完整的渠道数据/);
    assert.doesNotMatch(body, /revenueCents/);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(assistantChunks(randomUUID(), content));
  }), t);
  const handler = createPiHandler(undefined, root);
  const host = await listen(createServer((req, res) => { void handler(req, res, () => res.writeHead(404).end()); }), t);
  const headers = { 'Content-Type': 'application/json', 'X-Shop-Client': randomUUID() };
  const post = (action: string, body: object) => fetch(`${host}/api/pi/${action}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const config = await post('save-model', { endpoint: model, model: 'test-local', protocol: 'openai-completions' });
  const { models } = await config.json();
  const modelId = models.find((item: { endpoint: string }) => item.endpoint === model).id;
  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['营业额'], [30], [45]]), '参考指标');
  const upload = await fetch(`${host}/api/pi/attachment?format=xlsx`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream' },
    body: write(workbook, { type: 'buffer', bookType: 'xlsx' }) });
  assert.ok(upload.ok);
  ({ workbookId } = await upload.json());
  const dataset = demoDataset('orders');
  const context = makeContext(dataset, 7, 'revenue');
  const options = { ...datasetOptions(dataset, context), dimensions: ['time_slot', 'day'], slotLabels: {} };
  const catalog = { current: options, 7: options, 14: options, range: dataset.range };
  async function generate(prompt: string, attachments: DashboardAttachment[], previous?: DashboardPlan) {
    const response = await post('dashboard', { id: randomUUID(), modelId, context, catalog, preset: defaultPlan('revenue', 'time_slot'),
      draft: previous, prompt, history: [], attachments });
    assert.ok(response.ok);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    const first = await reader.read();
    assert.match(first.value ?? '', /^\{"type":"progress","stage":"planning"\}/);
    let body = first.value ?? '';
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      body += next.value;
    }
    return body.trim().split('\n').map((line) => JSON.parse(line) as DashboardEvent);
  }
  const csv = await readDashboardAttachment(new File(['指标,目标\n营业额,50'], '活动目标.csv'));
  const md = await readDashboardAttachment(new File(['# 对比时期\n按周对比'], '对比时期.md'));
  const created = await generate('生成下午茶看板', [csv, md, { name: '图表示例.xlsx', workbookId }]);
  assert.ok(created.some((event) => event.type === 'progress' && event.stage === 'reading'));
  assert.deepEqual(created.at(-1), { type: 'done', plan: draft, summary: '已添加营业额和订单趋势。' });
  const revised = await generate('把趋势图换成客单价', [
    { name: '交接记录.docx', text: '先看工作日。' }, { name: '经营摘要.pdf', text: '关注平均每单金额。' },
  ], draft);
  assert.equal(revised.filter((event) => event.type === 'progress' && event.stage === 'validating').length, 2);
  const done = revised.at(-1);
  assert.ok(done?.type === 'done' && done.plan);
  assert.equal(done.plan.widgets[1].metric, 'ticket');
  assert.equal(done.plan.widgets[1].chartStyle, 'area');
  assert.deepEqual(done.plan.widgets[2].tabs, draft.widgets[2].tabs);
  assert.equal(done.plan.theme, 'lake');
  assert.equal(done.plan.density, 'compact');
  assert.equal(requests, 4);
});

test('Excel 查表期限到达后，以已返回的证据继续生成结论', async (t) => {
  const root = await testDirectory(t);
  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['营业额'], [60], [40]]), '经营汇总');
  const handler = createPiHandler(undefined, root, undefined, { standard: 120_000, workbookQuery: 1_200, workbookSummary: 3_000 });
  const host = await listen(createServer((req, res) => { void handler(req, res, () => res.writeHead(404).end()); }), t);
  const client = randomUUID();
  const upload = await fetch(host + '/api/pi/attachment?format=xlsx', { method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Shop-Client': client }, body: write(workbook, { type: 'buffer', bookType: 'xlsx' }) });
  assert.ok(upload.ok, await upload.clone().text());
  const { workbookId } = await upload.json();
  let stalled = false;
  let summaryRequest: { messages: unknown; tools?: unknown[] } | undefined;
  const model = await listen(createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    const content = JSON.stringify(payload.messages);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (content.includes('已完成的工作表查询')) {
      summaryRequest = payload;
      response.end(assistantChunks(randomUUID(), '营业额合计 100 元。'));
    } else if (payload.messages.some((message: { role: string }) => message.role === 'tool')) {
      stalled = true;
      response.flushHeaders();
    } else {
      response.end(assistantChunks(randomUUID(), { name: 'query_workbook', args: { workbookId, sheet: '经营汇总', headerRow: 1, sumColumns: ['A'] } }));
    }
  }), t);
  const post = (path: string, body: object) => fetch(host + path, { method: 'POST', signal: AbortSignal.timeout(8_000),
    headers: { 'Content-Type': 'application/json', 'X-Shop-Client': client }, body: JSON.stringify(body) });
  const saved = await post('/api/pi/save-model', { endpoint: model, model: 'test-local', protocol: 'openai-completions' });
  assert.ok(saved.ok, await saved.clone().text());
  const { models } = await saved.json();
  const modelId = models.find((item: { endpoint: string }) => item.endpoint === model).id;
  const dataset = demoDataset('orders');
  const response = await post('/api/pi/chat', { id: randomUUID(), taskId: randomUUID(), modelId, dataset,
    context: makeContext(dataset, 7, 'revenue'), prompt: '请分析上传工作表', attachments: [{ name: '经营.xlsx', workbookId }] });
  const body = await response.text();
  const events = body.trim().split('\n').map((line) => JSON.parse(line) as PiEvent);
  assert.ok(stalled && summaryRequest, body);
  assert.equal(summaryRequest.tools?.length ?? 0, 0);
  assert.match(JSON.stringify(summaryRequest.messages), /sums\\?":\[100\]/);
  assert.equal(events.filter((event) => event.type === 'call' && event.call.status === 'ok').length, 1);
  assert.equal(events.find((event) => event.type === 'text')?.delta, '营业额合计 100 元。');
  assert.equal(events.find((event) => event.type === 'done')?.partial, true);
});

test('看板与 Pi 的汇总一致，启用经验后 Pi 首项实际调用提前查渠道', async (t) => {
  const root = await testDirectory(t);
  const model = await listen(createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString());
    if (messages.some((message: { role: string; content: unknown }) => message.role === 'system' && JSON.stringify(message.content).includes('提炼经营经验草稿'))) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(assistantChunks(randomUUID(), JSON.stringify({ title: '先核对订单渠道', description: '先比较各渠道的两期订单，再核实变动渠道。' })));
      return;
    }
    const tools = messages.filter((message: { role: string }) => message.role === 'tool');
    const reply = tools.length === 0 ? { name: 'query_metrics', args: { metric: 'revenue', period: 'dashboard' } }
      : tools.length === 1 ? [
        { name: 'query_breakdown', args: { dimension: 'time_slot' } },
        { name: 'query_breakdown', args: { dimension: 'channel' } },
      ]
        : '已核对本期订单的变化。';
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(assistantChunks(randomUUID(), reply));
  }), t);
  const handler = createPiHandler(undefined, root);
  const host = await listen(createServer((req, res) => { void handler(req, res, () => res.writeHead(404).end()); }), t);
  const headers = { 'Content-Type': 'application/json', 'X-Shop-Client': randomUUID() };
  const post = (path: string, body: object) => fetch(host + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const modelConfig = await post('/api/pi/save-model', { endpoint: model, model: 'test-local', protocol: 'openai-completions' });
  assert.ok(modelConfig.ok, await modelConfig.clone().text());
  const { models } = await modelConfig.json();
  const modelId = models.find((item: { endpoint: string }) => item.endpoint === model).id;
  const semantic = async (action: string, body: object) => {
    const response = await post(`/api/semantics/${action}`, body);
    const payload = await response.json();
    assert.ok(response.ok, JSON.stringify(payload));
    return payload.value;
  };
  async function run(dataset: Dataset, context = makeContext(dataset, 7, 'revenue'), prompt = '请分析营业额变化。', retry?: Report) {
    const taskId = randomUUID();
    const roundId = randomUUID();
    const response = await post('/api/pi/chat', { id: randomUUID(), taskId, roundId, modelId, dataset, context, prompt, explicit: true, attachments: [], retry });
    const body = await response.text();
    assert.ok(response.ok, body);
    const events = body.trim().split('\n').map((line) => JSON.parse(line) as PiEvent);
    const done = events.find((event) => event.type === 'done');
    assert.ok(done?.report, body);
    return { taskId, roundId, report: done.report, events };
  }
  const original = demoDataset('orders');
  const selected = makeContext(original, 7, 'revenue', { channel: '外卖', timeSlot: 'afternoon' });
  const { store } = await semantic('workspace', { datasetId: original.id, scope: 'demo' });
  for (const input of [...ownerSlots, ownerChannel]) await semantic('entry', { storeId: store.id, input });
  const workspace = await semantic('workspace', { datasetId: original.id, scope: 'demo' });
  const dashboard = queryMetrics(original, { ...selected, rules: profileRules(workspace.entries, selected.current) });
  const alias = await run(original, selected, '请分析下午茶时段平台外送营业额。');
  assert.deepEqual(alias.report.summary, dashboard);
  assert.equal(alias.report.context.filters.channel, '外卖');
  assert.equal(alias.report.context.filters.timeSlot, 'afternoon');

  const dataset = demoDataset('channel');
  const before = await run(dataset);
  assert.equal(before.report.calls.find((call) => call.tool === 'query_breakdown')?.input.dimension, 'time_slot');
  const subject = await run(original);
  const source = await semantic('evolution-round', { storeId: store.id, taskId: subject.taskId, roundId: subject.roundId });
  const feedback = await semantic('feedback', { requestId: randomUUID(), expectedVersion: 0, taskId: subject.taskId, roundId: subject.roundId, targetId: subject.roundId,
    content: { kind: 'diagnosis', verdict: 'corrected', owner: { fact: '库存正常，外卖曾暂停。', basis: '店主已核对接单记录。' }, evidenceIds: [source.evidence[0].id], dimension: 'channel' } });
  const draft = await semantic('generate-experience', { id: feedback.id, version: feedback.version, modelId });
  assert.equal(draft.method, 'model');
  assert.equal(draft.entry.title, '先核对订单渠道');
  const published = await semantic('save-experience', { requestId: randomUUID(), storeId: draft.entry.storeId, draftId: draft.id, expectedVersion: draft.version, input: { ...draft.entry, status: 'enabled' } });
  const after = await run(dataset);
  assert.deepEqual(after.report.context.current, before.report.context.current);
  assert.deepEqual(after.report.context.previous, before.report.context.previous);
  assert.deepEqual(after.report.context.filters, before.report.context.filters);
  const first = after.report.calls.find((call) => call.tool === 'query_breakdown');
  assert.equal(first?.input.dimension, 'channel');
  assert.equal(first?.requested?.dimension, 'time_slot');
  assert.equal(first?.experience?.id, published.memoryId);
  const breakdowns = after.events.flatMap((event) => event.type === 'call' && event.call.tool === 'query_breakdown' ? [event.call] : []);
  assert.equal(breakdowns.length, 2);
  assert.equal(new Set(breakdowns.map(({ id }) => id)).size, 2);
  for (const call of breakdowns) {
    const started = after.events.findIndex((event) => event.type === 'call-start' && event.call.id === call.id && event.call.status === 'running');
    const ended = after.events.findIndex((event) => event.type === 'call' && event.call.id === call.id);
    assert.ok(started !== -1 && ended > started);
  }
  assert.equal(breakdowns[1].experience, undefined);
  const evidenceOfUse = await semantic('evolution-round', { storeId: store.id, taskId: after.taskId, roundId: after.roundId });
  assert.equal(evidenceOfUse.uses[0].status, 'adopted');
  assert.equal(evidenceOfUse.uses[0].relatedId, first?.id);
  assert.equal(breakdowns[1].input.dimension, 'channel');
  assert.equal(first?.input.semanticContextId, after.report.semantics?.id);
  assert.notEqual(after.report.semantics?.id, before.report.semantics?.id);
  const rows = queryBreakdown(dataset, after.report.context, after.report.summary, 'channel');
  assert.deepEqual(rows, [{ label: '门店', current: 238, previous: 330 }, { label: '外卖', current: 168, previous: 168 }]);
  assert.match(describeInsight(after.report.summary, 'channel', rows).title, /门店少了 92 单/);

  const failureDataset = demoDataset('failure');
  const failure = await run(failureDataset);
  const failed = failure.report.calls.at(-1);
  assert.equal(failed?.status, 'error');
  assert.ok(failed?.id);
  const retried = await run(failureDataset, failure.report.context, '按原条件重试。', failure.report);
  const retryEvent = retried.events.find((event) => event.type === 'call' && event.call.retryOf === failed.id);
  assert.ok(retryEvent?.type === 'call');
  assert.notEqual(retryEvent.call.id, failed.id);
  assert.equal(retryEvent.call.status, 'ok');
  assert.deepEqual(retryEvent.call.input, failed.input);
});

function runRuleRound(db: ReturnType<typeof createSemantics>, scene: Dataset | Parameters<typeof demoDataset>[0], taskId = randomUUID(), retryRoundId?: string) {
  const dataset = typeof scene === 'string' ? demoDataset(scene) : scene;
  const roundId = randomUUID();
  const scope = makeContext(dataset, 7, 'revenue');
  const result = db.analyzeRound({ dataset, context: scope, title: '近 7 天营业额为什么下降？', taskId, roundId, retryRoundId });
  assert.ok(result.report);
  return { taskId, roundId, dataset, scope, ...result, report: result.report };
}

test('规则路径先查汇总，同跌幅按订单量与客单价分流，缺字段和查询失败保留原证据', (t) => {
  const db = openDatabase(t);
  const orders = runRuleRound(db, 'orders');
  const ticket = runRuleRound(db, 'ticket');
  const [a, b] = [orders.report.summary, ticket.report.summary];
  assert.equal(a.current.revenue, b.current.revenue);
  assert.equal(a.previous.revenue, b.previous.revenue);
  assert.ok(a.current.orders! < a.previous.orders!);
  assert.equal(b.current.orders, b.previous.orders);
  assert.equal(orders.report.calls.find(({ tool }) => tool === 'query_breakdown')?.input.dimension, 'time_slot');
  assert.equal(ticket.report.calls.find(({ tool }) => tool === 'query_breakdown')?.input.dimension, 'product_mix');
  const missing = runRuleRound(db, 'missing');
  assert.equal(missing.report.calls.find(({ tool }) => tool === 'query_metrics')?.status, 'ok');
  assert.equal(missing.report.calls.find(({ tool }) => tool === 'query_breakdown')?.status, 'missing');
  assert.match(missing.report.insight.body, /支付时间|支付时分/);
  const failed = runRuleRound(db, 'failure');
  const retry = runRuleRound(db, 'failure', failed.taskId, failed.roundId);
  assert.equal(failed.report.calls.at(-1)?.status, 'error');
  assert.equal(retry.newCalls?.length, 1);
  assert.equal(retry.newCalls?.[0].retryOf, failed.report.calls.at(-1)?.id);
  assert.equal(retry.newCalls?.[0].status, 'ok');
  assert.equal(JSON.stringify(retry.newCalls?.[0].input), JSON.stringify(failed.report.calls.at(-1)?.input));
});

test('按轮次确认纠偏、版本冲突、重复提交、跨重启和撤回均保留本次的实际经历', async (t) => {
  const path = join(await testDirectory(t), 'business-semantics.sqlite');
  let db = createSemantics(path);
  configureTestStore(db);
  const before = runRuleRound(db, 'channel');
  const learning = runRuleRound(db, 'orders');
  const content: FeedbackContent = { kind: 'diagnosis', verdict: 'corrected', dimension: 'channel',
    owner: { fact: '库存正常，外卖曾临时暂停。', basis: '核对了库存和外卖接单记录。',
      event: { period: learning.scope.current, startTime: '14:00', endTime: '17:00', channel: '外卖' } },
    evidenceIds: [learning.report.calls.find(({ tool }) => tool === 'query_breakdown')!.id!] };
  const identifiers = { taskId: learning.taskId, roundId: learning.roundId, targetId: learning.roundId };
  const body = { ...identifiers, content, expectedVersion: 0, requestId: randomUUID() };
  assert.throws(() => db.evolution.saveFeedback({ ...body, content: { ...content, evidenceIds: [before.report.calls.at(-1)!.id!] } }), /只能引用本轮/);
  const first = db.evolution.saveFeedback(body);
  assert.deepEqual(db.evolution.saveFeedback(body), first);
  assert.deepEqual(db.evolution.saveFeedback({ ...body, requestId: randomUUID() }), first);
  const delayed = db.evolution.draftSeed(first.id, first.version);
  const corrected = db.evolution.saveFeedback({ ...body, expectedVersion: first.version, content: { ...content, owner: { ...content.owner, basis: '店主再次核对日志。' } }, requestId: randomUUID() });
  assert.throws(() => db.evolution.saveFeedback({ ...body, requestId: randomUUID() }), (error) => error instanceof SemanticError && error.status === 409);
  const late = db.evolution.generateDraft(delayed, 'model', { title: '晚到的草稿' });
  assert.equal(late.status, 'review');
  assert.throws(() => db.evolution.saveDraft({ requestId: randomUUID(), storeId: first.storeId, draftId: late.id, expectedVersion: late.version, input: { ...late.entry, status: 'enabled' } }), /反馈已更新/);
  const draft = db.evolution.generateDraft(db.evolution.draftSeed(corrected.id, corrected.version), 'template');
  assert.equal(db.evolution.generateDraft(db.evolution.draftSeed(corrected.id, corrected.version), 'manual').id, draft.id);
  const pending = runRuleRound(db, 'channel');
  assert.equal(pending.report.dimension, 'time_slot');
  const confirm = { requestId: randomUUID(), storeId: corrected.storeId, draftId: draft.id, expectedVersion: draft.version, input: { ...draft.entry, status: 'enabled' as const } };
  const published = db.evolution.saveDraft(confirm);
  assert.deepEqual(db.evolution.saveDraft(confirm), published);
  db.close();

  db = createSemantics(path);
  t.after(() => db.close());
  const recalled = runRuleRound(db, 'channel');
  assert.deepEqual(recalled.report.context.current, before.report.context.current);
  assert.deepEqual(recalled.report.context.previous, before.report.context.previous);
  assert.deepEqual(recalled.report.context.filters, before.report.context.filters);
  assert.equal(recalled.report.calls.at(-1)?.requested?.dimension, 'time_slot');
  assert.equal(recalled.report.calls.at(-1)?.input.dimension, 'channel');
  assert.deepEqual((recalled.report.calls.at(-1)?.output as { rows: unknown }).rows, [{ label: '门店', current: 238, previous: 330 }, { label: '外卖', current: 168, previous: 168 }]);
  assert.equal(recalled.report.insight.title, '门店少了 92 单');
  assert.match(db.evolution.roundData(recalled.taskId, recalled.roundId)!.actions[0].plan.title, /核对门店渠道/);
  const use = recalled.report.calls.at(-1)!.uses![0];
  assert.equal(use.status, 'adopted');
  assert.equal(db.evolution.rate(recalled.taskId, recalled.roundId, use.id, true).helpful, true);
  const memory = db.workspace('demo', recalled.dataset.id).entries.find(({ id }) => id === published.memoryId)!;
  const disabled = db.saveEntry(memory.storeId, { ...memory, status: 'disabled' }, memory.id, memory.version);
  assert.equal(runRuleRound(db, 'channel').report.dimension, 'time_slot');
  const restored = db.saveEntry(memory.storeId, { ...disabled, status: 'enabled' }, memory.id, disabled.version);
  assert.equal(runRuleRound(db, 'channel').report.calls.at(-1)?.uses?.[0].entry.version, restored.version);
  const sameTask = runRuleRound(db, 'orders', learning.taskId);
  const other = db.evolution.saveFeedback({ taskId: sameTask.taskId, roundId: sameTask.roundId, targetId: sameTask.roundId,
    content: { ...content, owner: { ...content.owner, event: undefined }, evidenceIds: [] }, expectedVersion: 0, requestId: randomUUID() });
  assert.notEqual(other.id, first.id);
  const newDraft = db.evolution.generateDraft(db.evolution.draftSeed(other.id, 1), 'template');
  const confirmMore = { ...confirm, draftId: newDraft.id, expectedVersion: newDraft.version, input: { ...newDraft.entry, status: 'enabled' as const } };
  assert.throws(() => db.evolution.saveDraft({ ...confirmMore, requestId: randomUUID() }), /已有相同经验/);
  db.evolution.saveDraft({ ...confirmMore, requestId: randomUUID(), merge: { id: memory.id, version: restored.version } });
  db.evolution.saveFeedback({ ...identifiers, content: { kind: 'diagnosis', verdict: 'withdrawn' }, expectedVersion: corrected.version, requestId: randomUUID() });
  assert.equal(runRuleRound(db, 'channel').report.dimension, 'channel');
  db.evolution.saveFeedback({ taskId: sameTask.taskId, roundId: sameTask.roundId, targetId: sameTask.roundId,
    content: { kind: 'diagnosis', verdict: 'withdrawn' }, expectedVersion: other.version, requestId: randomUUID() });
  assert.equal(runRuleRound(db, 'channel').report.dimension, 'time_slot');
  const history = db.evolution.memoryUses(memory.storeId, memory.id);
  assert.ok(history.some((item) => item.id === use.id && item.entry.version === use.entry.version && item.helpful));
  const inactive = db.workspace('demo', recalled.dataset.id).entries.find(({ id }) => id === memory.id)!;
  assert.throws(() => db.saveEntry(inactive.storeId, { ...inactive, status: 'enabled' }, inactive.id, inactive.version), /反馈已变更/);
});

test('经验库审核、编辑、删除和恢复影响后续分析并保留历史引用', (t) => {
  const db = openDatabase(t);
  const origin = runRuleRound(db, 'orders');
  const feedback = db.evolution.saveFeedback({ taskId: origin.taskId, roundId: origin.roundId, targetId: origin.roundId,
    requestId: randomUUID(), expectedVersion: 0, content: { kind: 'diagnosis', verdict: 'corrected', dimension: 'channel',
      owner: { fact: '外卖曾暂停接单。', basis: '店主核对接单记录。' }, evidenceIds: [] } });
  const draft = db.evolution.generateDraft(db.evolution.draftSeed(feedback.id, feedback.version), 'template');
  const other = db.saveStore({ scope: 'business', name: '经营门店', timeZone: 'Asia/Shanghai' });
  const operationBody = (entry: SemanticEntry, operation: ExperienceOperation) => ({
    requestId: randomUUID(), storeId: entry.storeId, id: entry.id, expectedVersion: entry.version, operation,
  });
  const change = (entry: SemanticEntry, operation: ExperienceOperation) => db.evolution.manageExperience(operationBody(entry, operation));
  const publish = (entry: SemanticEntry) => db.evolution.saveDraft({ requestId: randomUUID(), storeId: entry.storeId, draftId: entry.id,
    expectedVersion: entry.version, input: { ...entry, status: 'enabled' } });
  const before = () => runRuleRound(db, 'channel').report.dimension;
  assert.throws(() => db.evolution.manageExperience({ ...operationBody(draft.entry, 'delete'), storeId: other.id }), /找不到该门店/);

  const trashDraft = change(draft.entry, 'delete');
  assert.equal(experienceStatus(trashDraft), 'deleted');
  assert.throws(() => publish(trashDraft), /恢复或重新审核/);
  const restoredDraft = change(trashDraft, 'restore');
  assert.equal(experienceStatus(restoredDraft), 'pending');
  const rejected = change(restoredDraft, 'reject');
  assert.equal(experienceStatus(rejected), 'rejected');
  assert.equal(before(), 'time_slot');
  assert.throws(() => publish(rejected), /恢复或重新审核/);
  const reopened = change(rejected, 'reopen');
  assert.equal(experienceStatus(reopened), 'pending');
  const approved = publish({ ...reopened, title: '优先排查订单渠道' });
  assert.ok(approved.memoryId);
  assert.throws(() => change(reopened, 'delete'), /找不到该门店/);
  const active = db.workspace('demo', origin.dataset.id).entries.find(({ id }) => id === approved.memoryId)!;
  assert.equal(active.title, '优先排查订单渠道');
  const edited = db.saveEntry(active.storeId, { ...active, title: '先看订单渠道变化' }, active.id, active.version);
  const adopted = runRuleRound(db, 'channel');
  assert.equal(adopted.report.calls.at(-1)?.experience?.version, edited.version);
  assert.equal(adopted.report.dimension, 'channel');

  assert.throws(() => change(active, 'delete'), /经验已有更新/);
  const request = operationBody(edited, 'delete');
  const deleted = db.evolution.manageExperience(request);
  assert.deepEqual(db.evolution.manageExperience(request), deleted);
  assert.equal(experienceStatus(deleted), 'deleted');
  assert.equal(before(), 'time_slot');
  assert.equal(db.history(deleted.storeId, deleted.id)[0].deletedAt, deleted.deletedAt);
  assert.equal(db.evolution.memoryUses(deleted.storeId, deleted.id)[0].entry.version, edited.version);
  assert.throws(() => db.saveEntry(deleted.storeId, { ...deleted, status: 'enabled' }, deleted.id, deleted.version), /恢复或重新审核/);
  const restored = change(deleted, 'restore');
  assert.equal(experienceStatus(restored), 'disabled');
  assert.equal(before(), 'time_slot');
  db.saveEntry(restored.storeId, { ...restored, status: 'enabled' }, restored.id, restored.version);
  assert.equal(before(), 'channel');
  db.evolution.saveFeedback({ taskId: origin.taskId, roundId: origin.roundId, targetId: origin.roundId,
    content: { kind: 'diagnosis', verdict: 'withdrawn' }, requestId: randomUUID(), expectedVersion: feedback.version });
  assert.equal(before(), 'time_slot');
});

test('行动回看分别读取同店两份订单，覆盖不足保持待验证，正反反馈改变新行动排序', (t) => {
  const db = openDatabase(t);
  const demo = runRuleRound(db, 'orders');
  const original = demo.dataset;
  const following = demoReviewDataset(demo.report.context);
  const store = db.saveStore({ name: original.store.name, scope: 'business', timeZone: 'Asia/Shanghai' });
  const other = db.saveStore({ name: original.store.name, scope: 'business', timeZone: 'Asia/Shanghai' });
  const bind = (id: string, data: Dataset, owner = store): Dataset => {
    db.bind({ datasetId: id, storeId: owner.id, label: id, scope: 'business', normalizationVersion });
    return { ...data, id, store: owner, source: { kind: 'import', filename: id + '.xlsx', sheet: '订单', hash: id, importedAt: '2026-12-01',
      normalizationVersion, timeZone: owner.timeZone } };
  };
  configureTestStore(db, store.id);
  const source = bind('orders-v1', original);
  const follow = bind('orders-v2', following);
  const incomplete = bind('incomplete', { ...following, completeDates: following.completeDates.slice(1) });
  const differentStore = bind('other-store', following, other);
  const diagnosis = runRuleRound(db, source);
  const identity = { taskId: diagnosis.taskId, roundId: diagnosis.roundId };
  const first = db.evolution.chooseAction(identity.taskId, identity.roundId, 'stockout');
  assert.equal(first.context.filters.timeSlot, 'afternoon');
  const record = db.evolution.setAction({ ...identity, id: first.id, version: first.version, status: 'done', executedOn: '2026-11-27' });
  assert.equal(record.review, undefined);
  const review: ReviewInput = { metric: 'orders', baseline: { start: '2026-11-20', end: '2026-11-22' },
    observation: { start: '2026-11-27', end: '2026-11-29' }, baselineDataset: source, observationDataset: follow, target: 62 };
  const pull = (version: number, input: ReviewInput) => db.evolution.reviewActionRecord({ ...identity, id: first.id, version, input });
  const agreement = db.evolution.setReviewPlan({ ...identity, id: first.id, version: record.version, input: review });
  assert.equal(agreement.reviewPlan?.target, 62);
  assert.throws(() => pull(agreement.version, { ...review, target: 61 }), /先保存计划/);
  assert.throws(() => pull(agreement.version, { ...review, observationDataset: differentStore }), /同一经营门店/);
  const coverage = pull(agreement.version, { ...review, observationDataset: incomplete });
  assert.equal(coverage.review?.evaluation, 'insufficient');
  assert.deepEqual(coverage.review?.observation.missingDates, ['2026-11-27']);
  const met = pull(coverage.version, review);
  assert.equal(met.review?.evaluation, 'met');
  assert.equal(met.review?.baseline.value, 56);
  assert.equal(met.review?.observation.value, 65);
  assert.equal(met.review?.baseline.datasetId, source.id);
  assert.equal(met.review?.observation.datasetId, follow.id);
  const feedbackBody = { ...identity, targetId: met.id, requestId: randomUUID(), expectedVersion: 0,
    content: { kind: 'action' as const, verdict: 'met' as const, reviewVersion: met.review!.version, note: '店主确认达标。' } };
  const positive = db.evolution.saveFeedback(feedbackBody);
  const draft = db.evolution.generateDraft(db.evolution.draftSeed(positive.id, positive.version), 'template');
  const publish = (item: typeof draft, title?: string) => db.evolution.saveDraft({
    requestId: randomUUID(), storeId: store.id, draftId: item.id, expectedVersion: item.version,
    input: { ...item.entry, status: 'enabled', ...(title ? { alias: title } : {}) },
  });
  publish(draft, '14 点前补一小批');
  const next = runRuleRound(db, source);
  const preferred = db.evolution.chooseAction(next.taskId, next.roundId, 'stockout');
  assert.equal(preferred.plan.title, '14 点前补一小批');
  const demoAction = db.evolution.chooseAction(demo.taskId, demo.roundId, 'stockout');
  assert.equal(demoAction.decision.adopted, undefined);
  const revised = { ...review, side: [{ name: '损耗（件）', baseline: 1, target: 2, actual: 4, operator: 'max' as const }] };
  const costPlan = db.evolution.setReviewPlan({ ...identity, id: first.id, version: met.version, input: revised });
  const cost = pull(costPlan.version, revised);
  assert.equal(cost.review?.evaluation, 'unmet');
  assert.equal(cost.review?.side[0].source, 'owner');
  assert.deepEqual(db.evolution.roundData(identity.taskId, identity.roundId)?.actions.find(({ id }) => id === first.id)?.reviews?.map(({ evaluation }) => evaluation), ['unmet', 'met', 'insufficient']);
  assert.equal(db.evolution.roundData(identity.taskId, identity.roundId)?.feedback[0].content.verdict, 'withdrawn');
  const negative = db.evolution.saveFeedback({ ...feedbackBody, expectedVersion: 2, requestId: randomUUID(),
    content: { kind: 'action', reviewVersion: cost.review!.version, verdict: 'unmet', note: '店主确认损耗超限。' } });
  publish(db.evolution.generateDraft(db.evolution.draftSeed(negative.id, negative.version), 'template'));
  const final = runRuleRound(db, source);
  const downgraded = db.evolution.chooseAction(final.taskId, final.roundId, 'stockout');
  assert.equal(downgraded.plan.title, '核对上次行动未达预期的条件');
  assert.ok(downgraded.decision.adopted);
  assert.equal(db.evolution.roundData(next.taskId, next.roundId)?.uses.find((use) => use.stage === 'action')?.status, 'adopted');
});

test('全局助手草稿按门店锁定，冲突整批回退，回执可重复读取，新分析采用已确认条目', async (t) => {
  const root = await testDirectory(t);
  const path = join(root, 'assistant.sqlite');
  let db = createSemantics(path);
  t.after(() => db.close());
  const client = randomUUID();
  const sessionId = randomUUID();
  const demo = demoDataset('orders');
  const storeId = demo.store.id;
  const source = { sessionId, messageId: randomUUID(), label: '店主说明', excerpt: '下午茶 14:00–17:00，平台外送就是外卖' };
  const target = { scope: 'demo' as const, storeId };
  const original = db.saveEntry(storeId, { ...ownerSlots[2], startTime: '13:30' });
  const constraint = { kind: 'constraint', title: '主打产品', description: '轻轻茉莉', status: 'enabled' } as const;
  let draft = db.assistant.propose(client, sessionId, target, [
    { input: ownerSlots[2], sources: [source] },
    { input: ownerChannel, sources: [source] },
    { input: constraint, sources: [source] },
    { input: { kind: 'metric_definition', title: '套餐销量', description: '套餐明细的数量求和', unit: '份', dataFields: '商品类型、数量' }, sources: [source] },
  ]);
  assert.equal(draft.items[0].current?.id, original.id);
  assert.equal(db.workspace('demo', demo.id).entries.length, 1);
  assert.throws(() => db.assistant.propose(client, sessionId, { scope: 'business', name: '另一门店', timeZone: 'Asia/Shanghai' },
    [{ input: ownerSlots[2], sources: [source] }], draft.id), /锁定门店/);
  const context = makeContext(demo, 7, 'orders');
  const analysisBefore = db.resolve({ taskId: randomUUID(), dataset: demo, context, explicit: true });
  const request = { id: draft.id, sessionId, version: draft.version, selected: draft.items.map(({ id }) => id), requestId: randomUUID() };
  db.saveEntry(storeId, { ...original, startTime: '13:00' }, original.id, original.version);
  assert.throws(() => db.assistant.confirm(client, request), /当前配置已变化/);
  assert.equal(db.workspace('demo', demo.id).entries.length, 1);
  assert.equal(db.assistant.state(client, sessionId).receipt, null);

  db.close();
  db = createSemantics(path);
  assert.deepEqual(db.assistant.state(randomUUID(), sessionId), { draft: null, receipt: null });
  assert.equal(db.assistant.state(client, sessionId).draft?.version, draft.version);
  draft = db.assistant.refresh(client, request);
  assert.equal(draft.items[0].current?.startTime, '13:00');
  const confirmed = { ...request, version: draft.version };
  const receipt = db.assistant.confirm(client, confirmed);
  assert.deepEqual(db.assistant.confirm(client, confirmed), receipt);
  assert.deepEqual(db.assistant.state(client, sessionId), { draft: null, receipt });
  assert.deepEqual(receipt.items.map(({ operation }) => operation), ['updated', 'created', 'created', 'created']);
  const saved = db.workspace('demo', demo.id).entries;
  assert.equal(saved.length, 4);
  assert.equal(saved.every((item) => item.origin === 'assistant' && item.assistantSources?.[0]?.sessionId === sessionId), true);
  assert.equal(db.getSnapshot(analysisBefore.id)?.context.rules?.slots.afternoon?.start, 810);
  const analysisAfter = db.resolve({ taskId: randomUUID(), dataset: demo, context, expression: '查下午茶时段平台外送订单', explicit: false });
  assert.equal(analysisAfter.context.filters.timeSlot, 'afternoon');
  assert.equal(analysisAfter.context.filters.channel, '外卖');
  assert.equal(analysisAfter.context.rules?.slots.afternoon?.start, 840);
  assert.ok(analysisAfter.entries.some(({ entry }) => entry.title === constraint.title));

  const newSession = randomUUID();
  const newSource = { ...source, sessionId: newSession };
  const newTarget = { scope: 'business' as const, name: '未导入订单的门店', timeZone: 'Asia/Shanghai' };
  const newDraft = db.assistant.propose(client, newSession, newTarget, [
    { input: ownerChannel, sources: [newSource] },
    { input: { kind: 'slot', title: '晚间' }, questions: ['晚间时段几点开始？'], sources: [newSource] },
  ]);
  const newRequest = { id: newDraft.id, sessionId: newSession, version: newDraft.version, selected: newDraft.items.map(({ id }) => id), requestId: randomUUID() };
  assert.throws(() => db.assistant.confirm(client, newRequest), /需要先核对/);
  assert.equal(db.analysisStores().stores.some(({ name }) => name === newTarget.name), false);
  const partial = db.assistant.confirm(client, { ...newRequest, selected: [newDraft.items[0].id] });
  assert.equal(partial.createdStore, true);
  assert.equal(db.workspace('business', undefined, partial.store.id).entries.length, 1);
  assert.deepEqual(db.assistant.state(client, newSession).draft?.target, { scope: 'business', storeId: partial.store.id });
  assert.equal(db.assistant.state(client, newSession).draft?.items.length, 1);
  const continued = db.assistant.propose(client, newSession, { scope: 'business', storeId: partial.store.id },
    [{ input: ownerSlots[3], sources: [newSource] }], newDraft.id);
  assert.equal(continued.items.length, 1);
  assert.equal(continued.items[0].issue, undefined);
  assert.equal(continued.items[0].questions, undefined);
  const renamed = db.assistant.propose(client, newSession, { scope: 'business', storeId: partial.store.id }, [], continued.id,
    { name: '新店名', timeZone: 'Asia/Tokyo', sources: [newSource] });
  assert.equal(db.requireActiveStore(partial.store.id).name, newTarget.name);
  const storeReceipt = db.assistant.confirm(client, { id: renamed.id, sessionId: newSession, version: renamed.version,
    selected: [renamed.storeFill!.id], requestId: randomUUID() });
  assert.equal(storeReceipt.updatedStore, true);
  assert.equal(storeReceipt.store.name, '新店名');
  assert.equal(storeReceipt.store.assistantSources?.[0].sessionId, newSession);
  assert.equal(db.assistant.state(client, newSession).draft?.items.length, 1);
  db.assistant.deleteSession(randomUUID(), newSession);
  assert.deepEqual(db.assistant.state(client, newSession).receipt, storeReceipt);
  db.assistant.deleteSession(client, newSession);
  db.assistant.deleteSession(client, newSession);
  assert.deepEqual(db.assistant.state(client, newSession), { draft: null, receipt: null });
  assert.equal(db.requireActiveStore(partial.store.id).name, '新店名');
  assert.equal(db.workspace('business', undefined, partial.store.id).entries.length, 1);
  assert.deepEqual(db.assistant.state(client, sessionId).receipt, receipt);
});

test('全局助手自动处理填写与功能问答，保留草稿直至删除会话', async (t) => {
  const root = await testDirectory(t);
  let turns = 0;
  let excerptId = '';
  const model = await listen(createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    assert.deepEqual(body.tools.map(({ function: tool }: { function: { name: string } }) => tool.name).sort(),
      ['ask_user', 'draft_business_background', 'query_workbook', 'read_attachment', 'read_store_background', 'search_help']);
    const userContent = body.messages.findLast(({ role }: { role: string }) => role === 'user').content;
    const user = JSON.parse(typeof userContent === 'string' ? userContent : userContent.find(({ type }: { type: string }) => type === 'text').text);
    turns += 1;
    let content: ToolRequest | string;
    assert.equal(user.mode, 'auto');
    if (turns === 1) {
      assert.equal(user.target.name, '新开的店');
      assert.equal(user.context.hasOrders, false);
      assert.equal(user.catalog[0].name, '手册.md');
      assert.doesNotMatch(JSON.stringify(body.messages), /14:00–17:00/);
      content = { name: 'read_attachment', args: { id: user.catalog[0].id } };
    } else if (turns === 2) {
      const toolContent = body.messages.findLast(({ role }: { role: string }) => role === 'tool').content;
      const payload = JSON.parse(typeof toolContent === 'string' ? toolContent : toolContent[0].text);
      assert.match(payload.text, /14:00–17:00/);
      excerptId = payload.id;
      content = { name: 'draft_business_background', args: { items: [
        { kind: 'slot', title: '下午茶时段', description: '营业手册说明', target: 'afternoon', startTime: '14:00', endTime: '17:00',
          sources: [{ id: excerptId, excerpt: '14:00–17:00' }] },
        { kind: 'channel', title: '外送', description: '平台渠道别名', alias: '外送', questions: ['对应哪个渠道？'],
          sources: [{ id: user.current.id, excerpt: '外送' }] },
      ] } };
    } else if (turns === 3) {
      assert.match(JSON.stringify(body.messages.findLast(({ role }: { role: string }) => role === 'tool').content), /对应哪个渠道/);
      content = { name: 'ask_user', args: { question: '外送对应哪个渠道？' } };
    } else {
      assert.equal(user.current.text, '如何配置模型？');
      assert.deepEqual(user.catalog, []);
      assert.ok(user.currentDraft.items.length);
      content = '从应用右上角打开设置，选择新增模型。';
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(assistantChunks(randomUUID(), content));
  }), t);
  const handler = createPiHandler(undefined, root);
  const host = await listen(createServer((request, response) => { void handler(request, response, () => response.writeHead(404).end()); }), t);
  const headers = { 'Content-Type': 'application/json', 'X-Shop-Client': randomUUID() };
  const post = (path: string, body: object) => fetch(host + '/api/' + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const sessionId = randomUUID();
  const base = { sessionId, context: { page: 'dashboard', hasOrders: false }, history: [], attachments: [], previousAttachments: [] };
  async function stream(body: object) {
    const response = await post('pi/assistant', { ...base, messageId: randomUUID(), ...body });
    assert.ok(response.ok);
    return (await response.text()).trim().split('\n').map((item) => JSON.parse(item));
  }

  const offline = await stream({ mode: 'auto', prompt: '如何配置模型？' });
  assert.equal(offline.at(-1).fallback, true);
  assert.equal(offline.at(-1).help[0], 'settings');
  assert.equal((await stream({ mode: 'auto', prompt: '怎么设置下午茶时段？' })).at(-1).help[0], 'slots');
  const target = { scope: 'business', name: '新开的店', timeZone: 'Asia/Shanghai' };
  assert.match((await stream({ mode: 'auto', target, prompt: '帮我记录门店营业时间' })).at(-1).message, /配置模型/);
  const { models } = await (await post('pi/save-model', { endpoint: model, model: 'test-local', protocol: 'openai-completions' })).json();
  const modelId = models.find((item: { endpoint: string }) => item.endpoint === model).id;
  const messageId = randomUUID();
  const prompt = '整理营业手册，外送也是我们用到的渠道别名';
  const file = { name: '手册.md', text: '下午茶为 14:00–17:00。', truncated: true };
  const events = await stream({ mode: 'auto', modelId, target, messageId, prompt, attachments: [file] });
  const done = events.at(-1);
  assert.equal(done.type, 'done', JSON.stringify(events));
  assert.equal(turns, 3);
  assert.ok(events.some(({ type, message }) => type === 'notice' && message.includes('已截取')));
  assert.equal(done.question.question, '外送对应哪个渠道？');
  assert.equal(done.draft.items[0].sources[0].label, '手册.md');
  assert.match(done.draft.items[1].issue, /别名和标准名称/);
  const help = await stream({ mode: 'auto', modelId, target, prompt: '如何配置模型？', draftId: done.draft.id,
    history: [{ id: messageId, author: 'user', text: prompt }], previousAttachments: [{ messageId, file }] });
  assert.equal(help.at(-1).mode, 'help');
  assert.equal(help.at(-1).help[0], 'settings');
  const state = (await (await post('semantics/assistant-state', { sessionId })).json()).value;
  assert.equal(state.receipt, null);
  assert.equal(state.draft.version, done.draft.version);
  const directory = (await (await post('semantics/analysis-stores', {})).json()).value;
  assert.equal(directory.stores.some(({ name }: { name: string }) => name === '新开的店'), false);
  assert.ok((await post('semantics/assistant-delete-session', { sessionId })).ok);
  assert.deepEqual((await (await post('semantics/assistant-state', { sessionId })).json()).value, { draft: null, receipt: null });
});

test('进度监控按版本回看并只在有效确认后入库', async (t) => {
  const path = join(await testDirectory(t), 'progress.sqlite');
  let db = createSemantics(path);
  configureTestStore(db);
  const original = runRuleRound(db, 'orders');
  const action = db.evolution.chooseAction(original.taskId, original.roundId, 'stockout');
  const body = { storeId: action.context.storeId, taskId: original.taskId, roundId: original.roundId, actionId: action.id };
  const at = (date: string) => new Date(date + 'T06:00:00Z');
  let item = db.evolution.progress.start(body, at('2026-11-27'));
  const identity = { id: item.id, storeId: item.storeId, actionId: action.id };
  assert.equal(db.evolution.progress.start(body).id, item.id);
  assert.throws(() => db.evolution.progress.confirm({ ...identity, reviewId: 'missing' }), /回看结果/);
  db.evolution.progress.configure({ ...identity, frequency: 2, metric: 'orders', target: 39,
    side: [{ name: '损耗', actual: 3, target: 2, operator: 'max' }] });
  db.close();
  db = createSemantics(path);
  t.after(() => db.close());
  const progress = db.evolution.progress;
  progress.runDue(at('2026-11-29'));
  progress.runDue(at('2026-11-29'));
  item = progress.list(item.storeId)[0];
  assert.equal(item.versions[0].reviews.length, 1);
  assert.equal(item.versions[0].reviews[0].review?.evaluation, 'unmet');
  assert.equal(item.versions[0].nextDate, '2026-12-01');
  item = progress.revise({ ...identity, plan: { title: '减少补货量', detail: '14 点前只补一小批。' }, change: '第一版损耗超限' });
  const revised = item.versions[1];
  assert.equal(item.activeId, action.id);
  assert.throws(() => progress.start({ ...body, actionId: revised.action.id, executedOn: '2026-11-28' }, at('2026-11-29')), /晚于/);
  item = progress.start({ ...body, actionId: revised.action.id, executedOn: '2026-11-29' }, at('2026-11-29'));
  const next = { ...identity, actionId: revised.action.id };
  progress.configure({ ...next, frequency: 2, metric: 'orders', target: 35 });
  progress.runDue(at('2026-12-01'));
  item = progress.list(item.storeId)[0];
  const review = item.versions[1].reviews[0].review!;
  assert.equal(review.evaluation, 'met');
  assert.equal(review.observation.value, 41);
  assert.equal(item.versions[0].reviews.length, 1);
  item = progress.confirm({ ...next, reviewId: review.id, note: '已核对效果。' });
  const entryId = item.versions[1].outcome?.entryId;
  assert.ok(entryId);
  assert.equal(progress.confirm({ ...next, reviewId: review.id }).versions[1].outcome?.entryId, entryId);
  const entry = db.history(item.storeId, entryId)[0];
  assert.equal(entry.status, 'enabled');
  assert.equal(entry.source?.progressId, item.id);
  assert.equal(entry.source?.actionId, revised.action.id);
  const another = db.saveStore({ name: original.dataset.store.name, scope: 'business', timeZone: 'Asia/Shanghai' });
  assert.deepEqual(progress.list(another.id), []);
  assert.deepEqual(db.workspace(another.scope, undefined, another.id, 'experience').entries, []);
  assert.equal(db.evolution.roundData(original.taskId, original.roundId, another.id), undefined);
  assert.throws(() => progress.start({ ...body, storeId: another.id }), /不属于当前门店/);
  assert.throws(() => progress.review({ ...next, storeId: another.id }), /找不到这条进度记录/);
  assert.throws(() => progress.remove({ id: item.id, storeId: another.id }), /找不到这条进度记录/);
  assert.equal(progress.list(item.storeId).length, 1);
  const second = runRuleRound(db, 'orders');
  const secondAction = db.evolution.chooseAction(second.taskId, second.roundId, 'stockout');
  const secondBody = { storeId: item.storeId, taskId: second.taskId, roundId: second.roundId, actionId: secondAction.id };
  const disposable = progress.start(secondBody, at('2026-11-27'));
  assert.equal(progress.remove({ id: disposable.id, storeId: item.storeId }), null);
  assert.equal(progress.remove({ id: disposable.id, storeId: item.storeId }), null);
  progress.runDue(at('2026-12-03'));
  const deleted = db.evolution.roundData(second.taskId, second.roundId, item.storeId)?.actions.find(({ id }) => id === secondAction.id);
  assert.ok(deleted?.progressDeletedAt);
  assert.equal(deleted.review, undefined);
  assert.throws(() => progress.start(secondBody), /跟踪记录已删除/);
  assert.deepEqual(progress.list(item.storeId).map(({ id }) => id), [item.id]);
  progress.withdraw(next);
  assert.equal(db.history(item.storeId, entryId)[0].status, 'disabled');
  assert.equal(progress.remove({ id: item.id, storeId: item.storeId }), null);
  assert.deepEqual(progress.list(item.storeId), []);
  assert.equal(db.history(item.storeId, entryId)[0].id, entryId);
});
