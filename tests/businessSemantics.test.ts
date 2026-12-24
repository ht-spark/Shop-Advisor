import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { createSemantics, SemanticError } from '../server/businessSemantics';
import { createPiHandler } from '../server/piServer';
import type { ExperienceOperation, FeedbackContent, ReviewInput } from '../src/evolution';
import type { ActionProgress, ProgressReview, ProgressVersion } from '../src/actionProgress';
import { progressOverview } from '../src/progressOverview';
import type { NativeEvent } from '../server/nativeWorkspace';
import { analyze, demoDataset, demoReviewDataset, describeInsight, type Report } from '../src/demo';
import { taskBelongsToStore, type AnalysisTask } from '../src/analysisTasks';
import { allFilters, datasetOptions, isComparable, makeContext, queryBreakdown, queryMetrics, type Dataset } from '../src/orders';
import { emptyStoreDataset, experienceStatus, matchingMetrics, normalizationVersion, profileRules, type EntryInput, type SemanticEntry, type SemanticSnapshot } from '../src/semantics';
import { readDashboardAttachment, type DashboardAttachment, type DashboardEvent, type PiEvent } from '../src/piApi';
import { dataFormatCommand, defaultPlan, formatDataValue, normalizePlanChannels, parseDashboardPlan, validatePlanOptions, type DashboardPlan } from '../src/dashboardPlan';
import { boardLibraryKey, defaultBoard, linkBoardDataset, readBoardLibrary, storeBoards } from '../src/boardLibrary';
import { assistantHelp, guideArticle, guideSections } from '../src/assistantHelp';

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

type MockModelInput = {
  messages: { role: string; content: string | unknown[]; name?: string; tool_calls?: { function: { name: string } }[] }[];
  tools?: { function: { name: string } }[];
};
const intentFixture = { goal: '理解店主本轮问题', deliverable: '按请求查证并回答', scope: '沿用已绑定的门店和订单版本', recommendAction: true };

function mockIntent(payload: MockModelInput, response: ServerResponse, extra: object = {}) {
  if (!payload.tools?.some(({ function: tool }) => tool.name === 'understand_intent')) return false;
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(assistantChunks(randomUUID(), { name: 'understand_intent', args: { ...intentFixture, ...extra } }));
  return true;
}

function mockReply(response: ServerResponse, content: string | ToolRequest | ToolRequest[]) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(assistantChunks(randomUUID(), content));
}

function lastUserText(payload: MockModelInput) {
  const content = payload.messages.findLast((message) => message.role === 'user')?.content;
  return typeof content === 'string' ? content : (content?.find((part) => part && typeof part === 'object' && 'text' in part) as { text?: string } | undefined)?.text ?? '';
}

async function orchestrationService(t: TestContext, model: (payload: MockModelInput, response: ServerResponse) => void | Promise<void>,
  timeouts?: Parameters<typeof createPiHandler>[3]) {
  const root = await testDirectory(t);
  const endpoint = await listen(createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      await model(JSON.parse(Buffer.concat(chunks).toString()), response);
    } catch (error) {
      t.diagnostic(String(error));
      response.writeHead(500).end();
    }
  }), t);
  const handler = createPiHandler(undefined, root, undefined, timeouts);
  const host = await listen(createServer((request, response) => { void handler(request, response, () => response.writeHead(404).end()); }), t);
  const headers = { 'Content-Type': 'application/json', 'X-Shop-Client': randomUUID() };
  const post = (path: string, body: object, signal = AbortSignal.timeout(12_000)) => fetch(host + '/api/' + path, { method: 'POST', body: JSON.stringify(body), headers, signal });
  const saved = await post('pi/save-model', { endpoint, model: 'test-local', protocol: 'openai-completions' });
  assert.ok(saved.ok);
  const { models } = await saved.json();
  const modelId = models.find((entry: { endpoint: string }) => entry.endpoint === endpoint).id;
  const body = (dataset: Dataset) => ({ id: randomUUID(), taskId: randomUUID(), modelId, dataset, context: makeContext(dataset, 7, 'revenue'), attachments: [] });
  const chat = async (input: object) => {
    const roundId = randomUUID();
    const response = await post('pi/chat', { ...input, roundId });
    const text = await response.text();
    assert.ok(response.ok, text);
    const events: PiEvent[] = text.trim().split('\n').map((line) => JSON.parse(line));
    const done = events.at(-1);
    assert.ok(done?.type === 'done', text);
    return { events, done, roundId, calls: events.flatMap((event) => event.type === 'call' ? [event.call] : []) };
  };
  return { body, chat, post, root };
}

test('意图子智能体先澄清，再按回复续办，诊断类追问沿用日期且不生成行动卡', async (t) => {
  let intentRuns = 0;
  let mainRuns = 0;
  const { body, chat } = await orchestrationService(t, (payload, response) => {
    const user = lastUserText(payload);
    if (payload.tools?.some(({ function: tool }) => tool.name === 'understand_intent')) {
      intentRuns++;
      const input = JSON.parse(user);
      if (input.message === '最近生意有点差，怎么改善？') {
        assert.equal(input.entry, '新问题');
        return void mockIntent(payload, response, { clarification: { question: '想先看哪个日期范围？', options: ['近 7 天', '近 14 天'] } });
      }
      if (input.clarification) {
        assert.equal(input.clarification.question, '想先看哪个日期范围？');
        assert.equal(input.clarification.answer, '近 14 天');
        assert.equal(input.history[0].text, '最近生意有点差，怎么改善？');
        assert.ok(input.previousIntent);
        return void mockIntent(payload, response, { query: { metric: 'revenue', period: 'last_14_days' } });
      }
      assert.equal(input.entry, '同一任务的追问');
      assert.equal(input.scope.current.start, makeContext(demoDataset('orders'), 14, 'revenue').current.start);
      return void mockIntent(payload, response, { goal: '定位外卖的变化', deliverable: '解释原因', recommendAction: false,
        query: { metric: 'revenue', period: 'current', filterText: '外卖' }, hypotheses: ['套餐可能停了'], changes: ['仅查外卖'] });
    }
    mainRuns++;
    const last = payload.messages.at(-1);
    if (last?.role === 'user') {
      assert.match(user, /本轮意图交接/);
      return mockReply(response, { name: 'query_metrics', args: { metric: 'revenue', period: 'dashboard' } });
    }
    mockReply(response, '已核对选定范围内的营业额。');
  });
  const request = body(demoDataset('orders'));
  const first = await chat({ ...request, prompt: '最近生意有点差，怎么改善？' });
  assert.equal(intentRuns, 1);
  assert.equal(mainRuns, 0);
  assert.ok(first.done.clarification);
  assert.equal(first.done.clarification.multiple, undefined);
  assert.deepEqual(first.calls.map(({ tool, status }) => [tool, status]), [['understand_intent', 'missing']]);
  const history = [{ author: 'user', text: '最近生意有点差，怎么改善？' }, { author: 'assistant', text: first.done.clarification.question }];
  const resumed = await chat({ ...request, prompt: '近 14 天', history, resume: first.done.clarification });
  assert.equal(intentRuns, 2);
  assert.ok(resumed.done.report);
  assert.deepEqual(resumed.done.report.context.current, makeContext(request.dataset, 14, 'revenue').current);
  const followup = await chat({ ...request, context: resumed.done.report.context,
    prompt: '刚才那几天，只看外卖，是不是套餐停了？先解释原因。', history: [...history, { author: 'user', text: '近 14 天' }] });
  assert.equal(intentRuns, 3);
  assert.ok(followup.done.report?.diagnosisOnly);
  assert.equal(followup.done.report.context.filters.channel, '外卖');
  assert.deepEqual(followup.done.report.context.current, resumed.done.report.context.current);
  assert.match(JSON.stringify(followup.calls[0].output), /套餐可能停了/);
  assert.ok(followup.calls.every(({ tool }) => tool !== 'delegate_tasks'));
});

test('分析前和分析中的多选澄清保留每个选项及补充说明，提交后继续原任务', async (t) => {
  const options = ['附近道路施工', '外送活动结束'];
  const clarification = { question: '哪些变化实际发生过？', options, multiple: true };
  const answer = '附近道路施工、外送活动结束\n补充说明：两件事都从周五开始。';
  for (const phase of ['分析前', '分析中']) {
    await t.test(phase, async (subtest) => {
      const prompt = '分析最近一周的订单变化';
      let resumed = false;
      const { body, chat } = await orchestrationService(subtest, (payload, response) => {
        const user = lastUserText(payload);
        if (payload.tools?.some(({ function: tool }) => tool.name === 'understand_intent')) {
          const input = JSON.parse(user);
          if (input.clarification) {
            assert.equal(input.entry, '店主补充');
            assert.deepEqual(input.clarification, { question: clarification.question, answer });
          }
          mockIntent(payload, response, phase === '分析前' && !input.clarification ? { clarification } : {});
          return;
        }
        if (user.startsWith('请继续原分析任务。')) {
          assert.ok(user.includes(answer));
          resumed = true;
          return mockReply(response, '已收到两项变化，继续原分析。');
        }
        mockReply(response, { name: 'ask_user', args: clarification });
      });
      const request = body(demoDataset('orders'));
      const first = await chat({ ...request, prompt });
      assert.ok(first.done.clarification);
      assert.equal(first.done.clarification.multiple, true);
      assert.deepEqual(first.done.clarification.options.map(({ value }) => value), options);
      const second = await chat({ ...request, prompt: answer, resume: first.done.clarification,
        history: [{ author: 'user', text: prompt }, { author: 'assistant', text: clarification.question }] });
      assert.equal(second.done.clarification, undefined);
      assert.equal(resumed, true);
    });
  }
});

test('主助手动态并行派发临时角色，保留失败分支并串行复核已返回的证据', async (t) => {
  const queryRole = '本轮订单差异核对';
  const failedRole = '本轮独立覆盖复核';
  const finalRole = '按本轮线索复核口径';
  const firstBatch = new Set<string>();
  const { promise: parallelStarted, resolve: signalParallel } = Promise.withResolvers<void>();
  let selectedEvidence = '';
  let sequential = false;
  let differentScopeEvidence = '';
  const { body, chat, post } = await orchestrationService(t, async (payload, response) => {
    if (mockIntent(payload, response, { goal: '从当前经营数据中寻找改进机会', deliverable: '查证变化并安排具体核查' })) return;
    const user = lastUserText(payload);
    const last = payload.messages.at(-1);
    const names = payload.tools?.map(({ function: tool }) => tool.name) ?? [];
    if (payload.messages.some(({ role, content }) => role === 'system' && JSON.stringify(content).includes('独立经营分析子智能体'))) {
      const task = JSON.parse(user);
      assert.ok(!names.includes('delegate_tasks') && !names.includes('bash') && !names.includes('propose_action'));
      assert.ok(!JSON.stringify(payload.messages).includes('仅主助手收到的原始指令'));
      if (task.role === finalRole) {
        assert.equal(task.context, '渠道证据已返回，核对引用口径。');
        assert.deepEqual(names, ['query_metrics']);
        assert.equal(task.availableContext.scope.filters.channel, '外卖');
        sequential = true;
        if (last?.role === 'user') return mockReply(response, { name: 'query_metrics', args: { metric: 'revenue', period: 'dashboard' } });
        return mockReply(response, '按相同日期和渠道说明覆盖，外部资料不能确认门店变化。');
      }
      if (last?.role === 'user') {
        firstBatch.add(task.role);
        if (firstBatch.size === 2) signalParallel();
        await parallelStarted;
        if (task.role === failedRole) {
          assert.deepEqual(names, ['read_business_context']);
          response.writeHead(503).end('fixture failure');
          return;
        }
        assert.deepEqual(names.sort(), ['query_breakdown', 'query_metrics']);
        return mockReply(response, { name: 'query_metrics', args: { metric: 'revenue', period: 'dashboard' } });
      }
      if (payload.messages.filter(({ role }) => role === 'tool').length === 1) {
        return mockReply(response, { name: 'query_breakdown', args: { dimension: 'channel', measure: 'orders' } });
      }
      return mockReply(response, '同一口径下，门店渠道少了 92 单，外卖持平。原因需要核查接单或营业变化。');
    }
    if (last?.role === 'user') {
      return mockReply(response, { name: 'delegate_tasks', args: { tasks: [
        { role: queryRole, task: '查询两期经营汇总并核对哪个渠道变动', deliverable: '提供两期数值和缺口', tools: ['query_metrics', 'query_breakdown'] },
        { role: failedRole, task: '独立复核门店上下文', deliverable: '列出不确定条件', tools: ['read_business_context'] },
      ] } });
    }
    const tools = payload.messages.filter(({ role }) => role === 'tool');
    const outputs = JSON.parse(String(last?.content));
    if (tools.length === 1) {
      const good = outputs.results.find((item: { role: string }) => item.role === queryRole);
      assert.equal(good.status, 'complete');
      assert.equal(outputs.results.find((item: { role: string }) => item.role === failedRole).status, 'failed');
      selectedEvidence = good.evidence.find((item: { tool: string }) => item.tool === 'query_breakdown').id;
      return mockReply(response, { name: 'delegate_tasks', args: { tasks: [{
        role: finalRole, task: '单独复核外卖渠道的覆盖', deliverable: '说明可用范围', context: '渠道证据已返回，核对引用口径。', tools: ['query_metrics'],
        query: { filterText: '外卖' },
      }] } });
    }
    if (tools.length === 2) {
      assert.equal(outputs.results[0].status, 'complete');
      differentScopeEvidence = outputs.results[0].evidence[0].id;
      return mockReply(response, { name: 'use_analysis_evidence', args: { evidenceIds: [differentScopeEvidence],
        diagnosisCallId: differentScopeEvidence, reason: '尝试用外卖范围替换全店诊断。' } });
    }
    if (tools.length === 3) {
      assert.match(outputs.message, /范围.*不一致/);
      return mockReply(response, { name: 'use_analysis_evidence', args: { evidenceIds: [selectedEvidence], diagnosisCallId: selectedEvidence, reason: '采用渠道明细定位变化集中处。' } });
    }
    if (tools.length === 4) {
      assert.equal(outputs.evidence[0].id, selectedEvidence);
      return mockReply(response, { name: 'propose_action', args: {
        type: '先核查', title: '核对门店渠道的接单记录', reason: '门店少了 92 单，尚无已确认原因。', detail: '核对门店接单时段和临时停业记录。',
        scope: '本次两期的门店渠道', when: '核对完记录后', watch: '门店订单量', stopCondition: '有新的核实结果后调整排查方向',
      } });
    }
    mockReply(response, '门店少了 92 单，建议先核对接单记录。独立覆盖复核暂未完成。');
  });
  const input = body(demoDataset('channel'));
  const result = await chat({ ...input, explicit: true, prompt: '仅主助手收到的原始指令：看看目前还有哪些改进机会。' });
  assert.deepEqual(firstBatch, new Set([queryRole, failedRole]));
  assert.ok(sequential);
  assert.deepEqual(result.calls.filter(({ tool }) => tool === 'analysis_subtask').map(({ label, status }) => [label, status]).sort(),
    [[queryRole, 'ok'], [failedRole, 'error'], [finalRole, 'ok']].sort());
  const evidence = result.calls.find(({ id }) => id === selectedEvidence);
  assert.ok(evidence?.parentId);
  const source = result.calls.find(({ id }) => id === evidence.parentId);
  assert.equal(source?.label, queryRole);
  assert.equal(result.calls.find(({ id }) => id === source?.parentId)?.tool, 'delegate_tasks');
  assert.equal(result.done.report?.dimension, 'channel');
  assert.equal(result.done.report?.diagnosisEvidenceId, selectedEvidence);
  assert.equal(result.calls.find(({ id }) => id === differentScopeEvidence)?.status, 'ok');
  assert.equal(result.done.report?.proposedAction?.type, '先核查');
  assert.equal(result.done.report?.proposedAction?.scope, '本次两期的门店渠道');
  assert.match(result.done.report?.insight.title ?? '', /92 单/);
  assert.equal(result.done.partial, true);
  const identity = { storeId: result.done.report?.context.storeId, taskId: input.taskId, roundId: result.roundId };
  const { value: round } = await (await post('semantics/evolution-round', identity)).json();
  assert.equal(round.actions[0].plan.type, '先核查');
  const start = await post('semantics/progress-start', { ...identity, actionId: round.actions[0].id });
  assert.ok(start.ok, await start.clone().text());
  const { value: progress } = await start.json();
  assert.equal(progress.versions[0].action.plan.title, '核对门店渠道的接单记录');
});

test('同一个营业额问题按实际数据分流，缺少字段时不把明细当成零值', async (t) => {
  const { body, chat, post } = await orchestrationService(t, (payload, response) => {
    if (mockIntent(payload, response, { goal: '定位营业额下降原因', query: { metric: 'revenue', period: 'current' } })) return;
    const results = payload.messages.filter(({ role }) => role === 'tool');
    if (!results.length) return mockReply(response, { name: 'query_metrics', args: { metric: 'revenue', period: 'dashboard' } });
    if (results.length === 1) {
      const metricResult = JSON.parse(String(results[0].content).split('\n')[0]);
      return mockReply(response, { name: 'query_breakdown', args: { dimension: metricResult.nextDimension } });
    }
    mockReply(response, '已按查数结果说明变化与缺口。');
  });
  const { value: { store } } = await (await post('semantics/workspace', { scope: 'demo', datasetId: demoDataset('orders').id })).json();
  for (const input of ownerSlots) {
    const saved = await post('semantics/entry', { storeId: store.id, input });
    assert.ok(saved.ok, await saved.text());
  }
  const run = (scene: Parameters<typeof demoDataset>[0]) => chat({ ...body(demoDataset(scene)), explicit: true, prompt: '为什么近 7 天营业额下降？' });
  const orders = await run('orders');
  const ticket = await run('ticket');
  const missing = await run('missing');
  assert.equal(orders.done.report?.summary.current.revenue, ticket.done.report?.summary.current.revenue);
  assert.equal(orders.done.report?.summary.previous.revenue, ticket.done.report?.summary.previous.revenue);
  assert.notEqual(orders.done.report?.summary.current.orders, orders.done.report?.summary.previous.orders);
  assert.equal(ticket.done.report?.summary.current.orders, ticket.done.report?.summary.previous.orders);
  assert.equal(orders.calls.find(({ tool }) => tool === 'query_breakdown')?.input.dimension, 'time_slot');
  assert.equal(ticket.calls.find(({ tool }) => tool === 'query_breakdown')?.input.dimension, 'product_mix');
  assert.equal(missing.done.report?.detailStatus, 'missing');
  assert.match(JSON.stringify(missing.calls.find(({ tool }) => tool === 'query_breakdown')?.output), /支付时分/);
});

test('子任务超时仍返回已取得证据，停止分析会中止运行中的子会话', async (t) => {
  const { promise: started, resolve: childStarted } = Promise.withResolvers<void>();
  const { promise: closed, resolve: childClosed } = Promise.withResolvers<void>();
  let cancelledRun = false;
  const { body, chat, post } = await orchestrationService(t, (payload, response) => {
    if (mockIntent(payload, response)) return;
    if (payload.messages.some(({ role, content }) => role === 'system' && JSON.stringify(content).includes('独立经营分析子智能体'))) {
      if (!payload.messages.some(({ role }) => role === 'tool')) {
        return mockReply(response, { name: 'query_metrics', args: { metric: 'revenue', period: 'dashboard' } });
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.flushHeaders();
      if (cancelledRun) {
        response.once('close', childClosed);
        childStarted();
      }
      return;
    }
    const last = payload.messages.at(-1);
    if (last?.role === 'user') return mockReply(response, { name: 'delegate_tasks', args: { tasks: [
      { role: '检查两期数据', task: '核对本店营业额和覆盖情况', deliverable: '两期营业额', tools: ['query_metrics'] },
    ] } });
    const { results: [result] } = JSON.parse(String(last?.content));
    assert.equal(result.status, 'timed_out');
    assert.equal(result.evidence[0].status, 'ok');
    mockReply(response, '汇总已返回，子任务的补充说明超时。');
  }, { standard: 10_000, workbookQuery: 8_000, workbookSummary: 1_000, subtask: 700 });
  const dataset = demoDataset('orders');
  const result = await chat({ ...body(dataset), explicit: true, prompt: '核对营业额和日期覆盖。' });
  assert.equal(result.done.partial, true);
  assert.match(JSON.stringify(result.calls.find(({ tool }) => tool === 'analysis_subtask')?.output), /timed_out/);
  assert.equal(result.calls.find(({ tool }) => tool === 'query_metrics')?.status, 'ok');
  cancelledRun = true;
  const controller = new AbortController();
  const response = await post('pi/chat', { ...body(dataset), explicit: true, prompt: '核对营业额和日期覆盖。' },
    AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]));
  const stream = response.text().catch(() => undefined);
  await started;
  controller.abort();
  await closed;
  await stream;
});

test('Tavily 设置保存、搜索结果追踪及同一任务停用生效', async (t) => {
  const root = await testDirectory(t);
  const mockKey = 'tvly-test-only';
  const requests: { query: string; max_results: number }[] = [];
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== 'https://api.tavily.com/search') return realFetch(input, init);
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + mockKey);
    assert.equal(body.search_depth, 'basic');
    return Response.json({ results: [{ title: '咖啡经营资料', url: 'https://example.com/coffee', content: '公开资料摘要' }] });
  });
  let searchOff = true;
  let toolResult = false;
  const endpoint = await listen(createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (mockIntent(body, response)) return;
    const lastUser = JSON.stringify(body.messages.findLast((message: { role: string }) => message.role === 'user'));
    const hasTool = body.tools?.some((tool: { function: { name: string } }) => tool.function.name === 'web_search');
    assert.ok(!JSON.stringify(body).includes(mockKey));
    let reply: string | ToolRequest = '已完成。';
    if (lastUser.includes('主动查询')) {
      assert.equal(hasTool, true);
      if (body.messages.at(-1)?.role === 'tool') {
        toolResult = JSON.stringify(body.messages.at(-1)).includes('https://example.com/coffee');
        reply = '参考公开资料 [咖啡经营资料](https://example.com/coffee)。';
      } else reply = { name: 'web_search', args: { query: '咖啡店促销趋势', maxResults: 3 } };
    } else if (lastUser.includes('停用后')) searchOff = !hasTool;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(assistantChunks(randomUUID(), reply));
  }), t);
  const handler = createPiHandler(undefined, root);
  const host = await listen(createServer((req, res) => { void handler(req, res, () => res.writeHead(404).end()); }), t);
  const headers = { 'Content-Type': 'application/json', 'X-Shop-Client': randomUUID() };
  const post = (action: string, body: object) => fetch(host + '/api/pi/' + action, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.deepEqual((await (await post('status', {})).json()).webSearch, { enabled: false, hasKey: false });
  assert.equal((await post('save-web-search', { enabled: true })).status, 400);
  const savedSearch = await post('save-web-search', { enabled: true, apiKey: mockKey });
  const searchText = await savedSearch.text();
  assert.ok(savedSearch.ok);
  assert.ok(!searchText.includes(mockKey));
  assert.deepEqual(JSON.parse(searchText).webSearch, { enabled: true, hasKey: true });
  assert.equal((await post('test-web-search', {})).status, 200);
  assert.equal(requests[0].max_results, 1);
  const savedModel = await post('save-model', { endpoint, model: 'test-local', protocol: 'openai-completions' });
  const { models } = await savedModel.json();
  const modelId = models.find((entry: { endpoint: string }) => entry.endpoint === endpoint).id;
  const dataset = demoDataset('orders');
  const body = { id: randomUUID(), taskId: randomUUID(), modelId, dataset, context: makeContext(dataset, 7, 'revenue'), attachments: [] };
  const searched = await post('chat', { ...body, prompt: '主动查询咖啡店促销趋势' });
  const events: PiEvent[] = (await searched.text()).trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(events.some((event) => event.type === 'call' && event.call.tool === 'web_search' && event.call.status === 'ok'
    && JSON.stringify(event.call.output).includes('https://example.com/coffee')), JSON.stringify(events));
  assert.ok(toolResult);
  assert.equal(requests[1].query, '咖啡店促销趋势');
  assert.equal(requests[1].max_results, 3);
  assert.equal((await post('save-web-search', { enabled: false })).status, 200);
  await (await post('chat', { ...body, prompt: '停用后继续' })).text();
  assert.ok(searchOff);
  assert.equal(requests.length, 2);
  assert.deepEqual((await (await post('status', {})).json()).webSearch, { enabled: false, hasKey: true });
  const cleared = await post('save-web-search', { enabled: false, removeKey: true });
  assert.deepEqual((await cleared.json()).webSearch, { enabled: false, hasKey: false });
});

test('分析输入框同时提供经营工具和原生工具，并恢复工具记录', async (t) => {
  const root = await testDirectory(t);
  let sawIntegratedTools = false;
  let sawRestoredResult = false;
  let nextTool = true;
  const endpoint = await listen(createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    if (mockIntent(payload, response)) return;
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
    const body = Buffer.concat(chunks).toString();
    if (mockIntent(JSON.parse(body), response)) return;
    received.push(body);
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

test('智能看板用没有订单字段的 CSV 和 XLSX 生成图表，并可复用已保存的数据', async (t) => {
  const root = await testDirectory(t);
  let source: { workbookId: string; sheet: string; headerRow: number };
  const model = await listen(createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const view = { kind: 'bar', title: '各原料现存量', width: 'full' };
    return mockReply(response, { name: 'draft_data_dashboard', args: { title: '库存看板', summary: '按原料统计库存。', widgets: [
      body.includes('改成明细表') ? { ...view, kind: 'table', existing: 0 }
        : { ...view, source: { ...source, groupColumn: 'A', valueColumns: ['B'], operation: 'sum' } },
    ] } });
  }), t);
  const handler = createPiHandler(undefined, root);
  const host = await listen(createServer((req, res) => { void handler(req, res, () => res.writeHead(404).end()); }), t);
  const headers = { 'Content-Type': 'application/json', 'X-Shop-Client': randomUUID() };
  const post = (action: string, body: object) => fetch(host + '/api/pi/' + action, { method: 'POST', headers, body: JSON.stringify(body) });
  const { models } = await (await post('save-model', { endpoint: model, model: 'test-local', protocol: 'openai-completions' })).json();
  const modelId = models.find((item: { endpoint: string }) => item.endpoint === model).id;
  const dataset = emptyStoreDataset(undefined);
  const context = makeContext(dataset, 7, 'revenue');
  const options = { ...datasetOptions(dataset, context), slotLabels: {} };
  const catalog = { current: options, 7: options, 14: options, range: dataset.range };
  async function generate(prompt: string, attachments: DashboardAttachment[], draft?: DashboardPlan) {
    const response = await post('dashboard', { id: randomUUID(), modelId, prompt, attachments, draft, context, catalog,
      history: [], preset: defaultPlan('revenue', 'day'), useWorkbookData: true });
    assert.ok(response.ok);
    const event = JSON.parse((await response.text()).trim().split('\n').at(-1)!) as DashboardEvent;
    assert.ok(event.type === 'done' && event.plan?.data, JSON.stringify(event));
    return event.plan;
  }
  const rows = [['原料', '现存量'], ['咖啡豆', 12], ['糖浆', 5], ['咖啡豆', 8]];
  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), '原料库存');
  for (const { path, file, sheet, bytes } of [
    { path: 'csv&dashboard=1', file: '原料库存.csv', sheet: 'Sheet1', bytes: rows.map((row) => row.join(',')).join('\n') },
    { path: 'xlsx', file: '原料库存.xlsx', sheet: '原料库存', bytes: write(workbook, { type: 'buffer', bookType: 'xlsx' }) },
  ]) {
    const upload = await fetch(host + '/api/pi/attachment?format=' + path, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body: bytes });
    assert.ok(upload.ok);
    const { workbookId } = await upload.json();
    source = { workbookId, sheet, headerRow: 1 };
    const plan = await generate('生成库存看板', [{ name: file, workbookId }]);
    assert.deepEqual(plan.data?.[0], { kind: 'bar', title: '各原料现存量', width: 'full', file, sheet,
      columns: ['原料', '现存量'], rows: [['咖啡豆', 20], ['糖浆', 5]], totalRows: 2 });
    const restored = parseDashboardPlan(JSON.parse(JSON.stringify({ ...plan, numberFormat: 'integer' })));
    assert.equal(restored.numberFormat, 'integer');
    const revised = await generate('改成明细表', [], restored);
    assert.equal(revised.numberFormat, 'integer');
    assert.deepEqual(revised.data?.[0], { ...plan.data?.[0], kind: 'table' });
  }
});

test('自定义看板可本地切换整数显示，保留原数值精度', () => {
  assert.equal(dataFormatCommand(' 保留整数。 '), 'integer');
  assert.equal(dataFormatCommand('请保留 0 位小数'), 'integer');
  assert.equal(dataFormatCommand('恢复小数'), 'auto');
  assert.equal(dataFormatCommand('保留整数并添加明细表'), undefined);
  assert.equal(formatDataValue(46720.00000000001, 'integer'), '46,720');
  assert.equal(formatDataValue(12.5, 'integer'), '13');
  assert.equal(formatDataValue(-12.5, 'integer'), '-13');
  assert.equal(formatDataValue(-0.2, 'integer'), '0');
  assert.equal(formatDataValue(12.5), '12.5');
  assert.equal(formatDataValue('00012', 'integer'), '00012');
});

test('智能看板逐阶段生成，接收图片并拦截缺少维度的方案', async (t) => {
  const root = await testDirectory(t);
  const image = { name: '布局截图.png', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAALUlEQVR4nO3OQREAAAjDsOFfNOBin/QqILPJ3wsAAAAAAAAAAAAAAAAAAKAOOKW+P+GPuOSIAAAAAElFTkSuQmCC' };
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
    if (requests === 3) {
      assert.match(body, /交接记录.docx.*经营摘要.pdf.*布局截图.png/);
      const { messages } = JSON.parse(body);
      const parts = messages.flatMap((message: { content: unknown }) => Array.isArray(message.content) ? message.content : []);
      assert.ok(parts.some((part: { type: string; image_url?: { url?: string } }) => part.type === 'image_url'
        && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(part.image_url?.url ?? '')),
        JSON.stringify(parts.map((part: { type: string }) => part.type)));
    }
    if (requests === 4) assert.match(body, /缺少完整的渠道数据/);
    assert.doesNotMatch(body, /revenueCents/);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(assistantChunks(randomUUID(), content));
  }), t);
  const handler = createPiHandler(undefined, root);
  const host = await listen(createServer((req, res) => { void handler(req, res, () => res.writeHead(404).end()); }), t);
  const headers = { 'Content-Type': 'application/json', 'X-Shop-Client': randomUUID() };
  const post = (action: string, body: object) => fetch(`${host}/api/pi/${action}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const config = await post('save-model', { endpoint: model, model: 'test-local', protocol: 'openai-completions', vision: true });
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
    { name: '交接记录.docx', text: '先看工作日。' }, { name: '经营摘要.pdf', text: '关注平均每单金额。' }, image,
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

test('输入框上传 Excel 时召回同店经验，并可确认行动加入进度监控', async (t) => {
  const root = await testDirectory(t);
  const db = createSemantics(join(root, '.shop-advisor', 'business-semantics.sqlite'));
  const store = db.saveStore({ name: '附件分析门店', scope: 'business', timeZone: 'Asia/Shanghai' });
  const other = db.saveStore({ name: '另一门店', scope: 'business', timeZone: 'Asia/Shanghai' });
  const provenance = { taskId: randomUUID(), datasetId: 'previous-orders', title: '此前经营分析', evidence: ['店主已核实'] };
  const diagnosis: EntryInput = { kind: 'diagnosis', title: '营收下降先核对渠道', description: '用渠道分组定位营收降幅。', status: 'enabled',
    verified: true, metric: 'revenue', direction: 'down', dimension: 'channel' };
  const known = db.saveEntry(store.id, diagnosis, undefined, undefined, undefined, provenance);
  const action = db.saveEntry(store.id, { kind: 'action', title: '恢复外卖接单', description: '确认外卖暂停后恢复正常接单。', status: 'enabled',
    verified: true, metric: 'revenue', target: '同类方案已确认有效', alias: '恢复外卖接单', channel: '外卖', positive: true },
    undefined, undefined, undefined, provenance);
  db.saveEntry(store.id, { ...diagnosis, title: '已停用经验标识', status: 'disabled' });
  db.saveEntry(other.id, { ...diagnosis, title: '其他门店经验标识' }, undefined, undefined, undefined, provenance);
  db.close();

  let workbookId: string;
  let initialPrompt = '';
  let turn = 0;
  const endpoint = await listen(createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    if (mockIntent(payload, response)) return;
    turn += 1;
    if (turn === 1) initialPrompt = JSON.stringify(payload.messages);
    const replies: (ToolRequest | string)[] = [
      { name: 'apply_attachment_experience', args: { experienceId: action.id, reason: '尝试直接采用历史方案。' } },
      { name: 'apply_attachment_experience', args: { experienceId: known.id, reason: '根据历史查数方法，先按渠道比较营收。' } },
      { name: 'query_workbook', args: { workbookId, sheet: '分渠道营收', headerRow: 1, sumColumns: ['C', 'D'], groupBy: ['A', 'B'] } },
      { name: 'apply_attachment_experience', args: { experienceId: action.id, reason: '外卖营收下降，且接单状态为已暂停，参考此前恢复接单的做法。' } },
      { name: 'propose_action', args: { type: '小范围试做', title: '试做恢复外卖接单', detail: '恢复正常接单三天，记录外卖营收。',
        reason: '附件显示接单暂停，外卖营收从 100 元降到 40 元。', scope: '本店外卖渠道', when: '三天后', watch: '外卖营收',
        stopCondition: '出餐跟不上时停止试做。' } },
      '附件显示外卖营收下降，建议恢复接单。',
    ];
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(assistantChunks(randomUUID(), replies[turn - 1] ?? '分析完成。'));
  }), t);
  const handler = createPiHandler(undefined, root);
  const host = await listen(createServer((request, response) => { void handler(request, response, () => response.writeHead(404).end()); }), t);
  const client = randomUUID();
  const post = (path: string, body: object) => fetch(host + '/api/' + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shop-Client': client }, body: JSON.stringify(body) });
  const { models } = await (await post('pi/save-model', { endpoint, model: 'test-local', protocol: 'openai-completions' })).json();
  const modelId = models.find((item: { endpoint: string }) => item.endpoint === endpoint).id;
  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['渠道', '接单状态', '本期营收', '上期营收'], ['外卖', '已暂停', 40, 100]]), '分渠道营收');
  const upload = await fetch(host + '/api/pi/attachment?format=xlsx&storeId=' + encodeURIComponent(store.id), { method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Shop-Client': client }, body: write(workbook, { type: 'buffer', bookType: 'xlsx' }) });
  assert.ok(upload.ok);
  ({ workbookId } = await upload.json());
  const dataset = emptyStoreDataset(store);
  const taskId = randomUUID();
  const roundId = randomUUID();
  const analysis = await post('pi/chat', { id: randomUUID(), taskId, roundId, modelId, dataset,
    context: { ...makeContext(dataset, 7, 'revenue'), analysisStoreId: store.id }, prompt: '请用上传文件分析营收下降', attachments: [{ name: '营收.xlsx', workbookId }] });
  assert.ok(analysis.ok);
  const events = (await analysis.text()).trim().split('\n').map((line) => JSON.parse(line) as PiEvent);
  assert.equal(events.at(-1)?.type, 'done', JSON.stringify(events));
  assert.match(initialPrompt, /营收下降先核对渠道/);
  assert.match(initialPrompt, /恢复外卖接单/);
  assert.doesNotMatch(initialPrompt, /已停用经验标识|其他门店经验标识/);
  const calls = events.flatMap((event) => event.type === 'call' ? [event.call] : []);
  assert.deepEqual(calls.map(({ tool, status }) => [tool, status]), [['understand_intent', 'ok'], ['recall_attachment_experience', 'ok'], ['apply_attachment_experience', 'missing'],
    ['apply_attachment_experience', 'ok'], ['query_workbook', 'ok'], ['apply_attachment_experience', 'ok'], ['propose_action', 'ok']]);
  assert.deepEqual(calls[4].input.groupBy, ['A', 'B']);
  const output = calls[4].output as { groups: { keys: string[]; sums: number[] }[] };
  assert.deepEqual(output.groups.map(({ keys, sums }) => ({ keys, sums })), [{ keys: ['外卖', '已暂停'], sums: [40, 100] }]);
  const { value: uses } = await (await post('semantics/experience-uses', { storeId: store.id, id: action.id })).json();
  assert.ok(uses.some((use: { roundId: string; status: string }) => use.roundId === roundId && use.status === 'adopted'));
  const done = events.at(-1);
  assert.ok(done?.type === 'done' && done.report?.workbookAnalysis);
  assert.equal((await (await post('semantics/progress-list', { storeId: store.id })).json()).value.length, 0);
  const { value: saved } = await (await post('semantics/evolution-round', { storeId: store.id, taskId, roundId })).json();
  assert.equal(saved.actions[0].plan.title, '试做恢复外卖接单');
  const start = await post('semantics/progress-start', { storeId: store.id, taskId, roundId, actionId: saved.actions[0].id });
  assert.equal(start.status, 200);
  const { value: progress } = await start.json();
  const confirmed = await post('semantics/progress-confirm', { storeId: store.id, id: progress.id, actionId: progress.activeId, method: 'owner' });
  assert.equal(confirmed.status, 200);
  const { value: record } = await confirmed.json();
  assert.equal(record.versions[0].outcome.state, 'published');
  const { value: workspace } = await (await post('semantics/workspace', { storeId: store.id, scope: 'business', view: 'experience' })).json();
  const published = workspace.entries.find(({ id }: { id: string }) => id === record.versions[0].outcome.entryId);
  assert.ok(published.source.evidence.some((item: string) => item.includes('附件查询') && item.includes('分渠道营收')));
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
    if (mockIntent(payload, response)) return;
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
  assert.equal(events.filter((event) => event.type === 'call' && event.call.status === 'ok' && event.call.tool === 'query_workbook').length, 1);
  assert.equal(events.find((event) => event.type === 'text')?.delta, '营业额合计 100 元。');
  assert.equal(events.find((event) => event.type === 'done')?.partial, true);
});

test('看板与 Pi 的汇总一致，启用经验后 Pi 首项实际调用提前查渠道', async (t) => {
  const root = await testDirectory(t);
  const model = await listen(createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    if (mockIntent(payload, response)) return;
    const { messages } = payload;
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
  const guide = await readFile('docs/小店参谋使用说明.md', 'utf8');
  await mkdir(join(root, 'docs'));
  await writeFile(join(root, 'docs', '小店参谋使用说明.md'), guide);
  const sections = guideSections(guide);
  for (const { id, title } of assistantHelp) assert.ok(guideArticle(id, sections)?.content, `${title}缺少手册章节`);
  let turns = 0;
  let excerptId = '';
  let markdownStep = 0;
  const model = await listen(createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    assert.deepEqual(body.tools.map(({ function: tool }: { function: { name: string } }) => tool.name).sort(),
      ['ask_user', 'draft_business_background', 'query_workbook', 'read_attachment', 'read_store_background', 'search_help']);
    const userContent = body.messages.findLast(({ role }: { role: string }) => role === 'user').content;
    const user = JSON.parse(typeof userContent === 'string' ? userContent : userContent.find(({ type }: { type: string }) => type === 'text').text);
    let content: ToolRequest | string;
    assert.equal(user.mode, 'auto');
    if (user.current.text === '直接整理简短档案') {
      const data = user.catalog[0];
      assert.match(data.details.text, /平峰 2 人，高峰 3 人/);
      const toolResult = body.messages.findLast(({ role }: { role: string }) => role === 'tool');
      content = toolResult ? '已整理草稿。' : { name: 'draft_business_background', args: { items: [
        { kind: 'constraint', title: '在岗人数', description: '平峰 2 人，高峰 3 人', sources: [{ id: data.id, excerpt: '平峰 2 人，高峰 3 人' }] },
      ] } };
    } else if (user.current.text === '根据信息，填写业务背景') {
      const documentId = user.catalog[0].id;
      const toolResult = body.messages.findLast(({ role }: { role: string }) => role === 'tool')?.content;
      const payload = toolResult && JSON.parse(typeof toolResult === 'string' ? toolResult : toolResult[0].text);
      const citeConstraint = (excerpt: string): ToolRequest => ({ name: 'draft_business_background', args: { items: [
        { kind: 'constraint', title: '在岗人数', description: '平峰 2 人，高峰 3 人', sources: [{ id: documentId, excerpt }] },
      ] } });
      markdownStep++;
      if (markdownStep === 1) {
        content = citeConstraint('在岗人数 平峰 2 人，高峰 3 人');
      } else if (markdownStep === 2) {
        assert.match(payload.message, /找不到所引原文/);
        content = { name: 'read_attachment', args: { id: documentId } };
      } else if (markdownStep === 3) {
        assert.match(payload.text, /平峰 2 人，高峰 3 人/);
        content = citeConstraint('在岗人数 平峰 2 人，高峰 8 人');
      } else if (markdownStep === 4) {
        assert.match(payload.message, /找不到所引原文/);
        content = citeConstraint('在岗人数 平峰 2 人，高峰 3 人');
      } else {
        assert.equal(payload.items[0].title, '在岗人数');
        content = '已根据门店档案整理草稿。';
      }
    } else if (++turns === 1) {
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
    } else if (turns === 4) {
      assert.equal(user.current.text, '如何配置模型？');
      assert.deepEqual(user.catalog, []);
      assert.ok(user.currentDraft.items.length);
      assert.equal(user.help[0].id, 'settings');
      assert.match(user.help[0].content, /Chat Completions 或 Responses/);
      content = '从应用右上角打开设置，选择新增模型。';
    } else if (turns === 5) {
      assert.deepEqual(user.help, []);
      content = { name: 'search_help', args: { query: '回看设置' } };
    } else {
      const toolContent = body.messages.findLast(({ role }: { role: string }) => role === 'tool').content;
      assert.match(JSON.stringify(toolContent), /导入后续订单/);
      content = '从进度监控打开对应方案，点击立即回看。';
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
  for (const [prompt, id] of [['订单模板在哪？', 'import'], ['PDF 附件上传后如何读取？', 'attachments'],
    ['怎么导入后续订单？', 'progress'], ['如何上传技能压缩包？', 'skills'], ['怎么启用 Tavily？', 'web-search']]) {
    const offline = (await stream({ mode: 'auto', prompt })).at(-1);
    assert.equal(offline.help[0], id, prompt);
    assert.equal(offline.suggested, false);
  }
  assert.equal((await stream({ mode: 'auto', prompt: '嗯？' })).at(-1).suggested, true);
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
  const browsed = (await stream({ mode: 'help', modelId, prompt: '选择与上传技能' })).at(-1);
  assert.equal(browsed.fallback, true);
  assert.deepEqual(browsed.help, ['skills']);
  assert.equal(turns, 4);
  const searched = (await stream({ mode: 'auto', modelId, prompt: '做完以后去哪里看结果？' })).at(-1);
  assert.equal(searched.mode, 'help');
  assert.deepEqual(searched.help, ['progress']);
  const state = (await (await post('semantics/assistant-state', { sessionId })).json()).value;
  assert.equal(state.receipt, null);
  assert.equal(state.draft.version, done.draft.version);
  const directory = (await (await post('semantics/analysis-stores', {})).json()).value;
  assert.equal(directory.stores.some(({ name }: { name: string }) => name === '新开的店'), false);
  assert.ok((await post('semantics/assistant-delete-session', { sessionId })).ok);
  assert.deepEqual((await (await post('semantics/assistant-state', { sessionId })).json()).value, { draft: null, receipt: null });
  const markdown = { name: '门店档案.md', text: '| 门店字段 | 设定与口径 |\n| --- | --- |\n| 在岗人数 | 平峰 2 人，高峰 3 人 |\n' };
  const filled = await stream({ sessionId: randomUUID(), mode: 'auto', modelId, target, prompt: '根据信息，填写业务背景', attachments: [{ ...markdown, truncated: true }] });
  assert.equal(markdownStep, 5);
  assert.equal(filled.at(-1).type, 'done', JSON.stringify(filled));
  const [citation] = filled.at(-1).draft.items[0].sources;
  assert.equal(citation.label, markdown.name);
  assert.equal(citation.excerpt, '在岗人数 平峰 2 人，高峰 3 人');
  assert.match(citation.location, /^文档字符 1–/);
  assert.equal(filled.some(({ type }) => type === 'error'), false);
  const inline = await stream({ sessionId: randomUUID(), mode: 'auto', modelId, target, prompt: '直接整理简短档案', attachments: [markdown] });
  const streamedDraft = inline.find(({ type }) => type === 'draft');
  assert.ok(streamedDraft);
  assert.equal(streamedDraft.draft.items[0].sources[0].location, '文档正文');
  assert.equal(inline.at(-1).draft.id, streamedDraft.draft.id);
});

test('全局助手超时会结束响应并返回已整理的草稿', async (t) => {
  const { body, post, root } = await orchestrationService(t, (payload, response) => {
    const user = JSON.parse(lastUserText(payload));
    if (payload.messages.at(-1)?.role !== 'user') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.flushHeaders();
      return;
    }
    mockReply(response, { name: 'draft_business_background', args: { items: [
      { kind: 'schedule', title: '营业时间', description: '每日 10:00 至 22:00', sources: [{ id: user.current.id, excerpt: '每日 10:00 至 22:00' }] },
    ] } });
  }, { standard: 1_000, workbookQuery: 1_000, workbookSummary: 1_000 });
  await mkdir(join(root, 'docs'));
  await writeFile(join(root, 'docs', '小店参谋使用说明.md'), '## 使用全局助手\n填写业务背景。');
  const request = {
    sessionId: randomUUID(), messageId: randomUUID(), modelId: body(demoDataset('orders')).modelId,
    mode: 'fill', context: { page: 'semantics', hasOrders: false }, prompt: '每日 10:00 至 22:00',
    target: { name: '超时测试门店', timeZone: 'Asia/Shanghai', scope: 'business' },
    history: [], attachments: [], previousAttachments: [],
  };
  const response = await post('pi/assistant', request);
  assert.ok(response.ok);
  const events = (await response.text()).trim().split('\n').map((line) => JSON.parse(line));
  const saved = events.find(({ type }) => type === 'draft');
  assert.ok(saved?.draft);
  assert.ok(events.some(({ type, stage }) => type === 'progress' && stage === 'drafting'));
  assert.equal(events.at(-1).type, 'done');
  assert.equal(events.at(-1).draft.id, saved.draft.id);
});

test('永久删除店铺清理关联记录与文件，保留另一家店铺并可安全重试', async (t) => {
  const root = await testDirectory(t);
  const path = join(root, 'business.sqlite');
  let db = createSemantics(path);
  t.after(() => db.close());
  const dataset = demoDataset('orders');
  configureTestStore(db);
  const store = db.requireActiveStore(dataset.store.id);
  const other = db.saveStore({ scope: 'business', name: store.name, timeZone: 'Asia/Shanghai' });
  const otherEntry = db.saveEntry(other.id, ownerChannel);
  const memory = db.saveEntry(store.id, { kind: 'fact', title: '待删除店铺记忆', description: '记忆正文', status: 'enabled' });
  const { taskId, roundId } = runRuleRound(db, dataset);
  const action = db.evolution.chooseAction(taskId, roundId, 'stockout');
  db.evolution.progress.start({ storeId: store.id, taskId, roundId, actionId: action.id }, new Date('2026-11-27T06:00:00Z'));
  const client = randomUUID();
  const sessionId = randomUUID();
  const source = { sessionId, messageId: randomUUID(), label: '店主说明', excerpt: '平台外送就是外卖' };
  const draft = db.assistant.propose(client, sessionId, { storeId: store.id, scope: store.scope }, [{ input: ownerChannel, sources: [source] }]);
  const nativeRoot = join(root, 'native');
  const analysisRoot = join(root, 'analysis');
  const directories = [join(root, 'memory', store.scope, store.id), join(nativeRoot, 'stores', store.id), join(analysisRoot, store.id)];
  for (const directory of [...directories, join(analysisRoot, other.id)]) {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'sample.txt'), 'test data');
  }
  const renamed = db.saveStore({ ...store, name: '改名后的演示店' });
  assert.equal(db.analysisStores().stores.find(({ id }) => id === store.id)?.name, renamed.name);
  assert.throws(() => db.purgeStore(store), /已有变更/);
  const deleted = db.purgeStore(renamed);
  assert.ok(deleted.datasetIds.includes(dataset.id));
  assert.ok(deleted.taskIds.includes(taskId));
  assert.ok(deleted.sessionIds.includes(draft.sessionId));
  db.clearStoreFiles(store.id, nativeRoot, analysisRoot);
  for (const directory of directories) await assert.rejects(readdir(directory), { code: 'ENOENT' });
  assert.deepEqual(await readdir(join(analysisRoot, other.id)), ['sample.txt']);
  assert.deepEqual(db.assistant.state(client, sessionId), { draft: null, receipt: null });
  assert.equal(db.evolution.roundData(taskId, roundId), undefined);
  assert.deepEqual(db.workspace('business', undefined, other.id).entries.map(({ id }) => id), [otherEntry.id]);
  assert.throws(() => db.assertDatasetStoreActive(dataset.id), /永久删除/);
  db.close();
  const raw = new DatabaseSync(path);
  try {
    assert.deepEqual(raw.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(raw.prepare('SELECT 1 FROM semantic_revisions WHERE id = ?').get(memory.id), undefined);
    assert.equal(raw.prepare('SELECT 1 FROM action_progress WHERE store_id = ?').get(store.id), undefined);
    assert.equal(raw.prepare('SELECT 1 FROM evolution_action_revisions WHERE id = ?').get(action.id), undefined);
  } finally { raw.close(); }
  db = createSemantics(path);
  assert.deepEqual(db.purgeStore(renamed), deleted);
  assert.deepEqual(db.analysisStores().stores.map(({ id }) => id), [other.id]);
});

test('进度监控大屏按门店日期区分待回看、已回看和逾期，同一跟踪多次回看只计一次', (t) => {
  const db = openDatabase(t);
  const { taskId, roundId } = runRuleRound(db, 'orders');
  const action = db.evolution.chooseAction(taskId, roundId, 'stockout');
  const original = db.evolution.progress.start({ storeId: action.context.storeId, taskId, roundId, actionId: action.id });
  const checkedAt = '2026-12-31T16:01:00Z';
  const check: ProgressReview = { checkedAt, automatic: true, window: '2026-12-31', gap: '未导入订单' };
  const row = (id: string, nextDate: string, reviews: ProgressReview[] = []): ActionProgress =>
    ({ ...original, id, versions: [{ ...original.versions[0], nextDate, reviews }] });
  const records = [row('due', '2027-01-01'), row('late', '2026-12-31'), row('later', '2027-01-08'),
    row('checked', '2027-01-04', [check, { ...check, window: '2026-12-30', automatic: false }]),
    row('previous', '2027-01-07', [{ ...check, checkedAt: '2026-12-31T15:59:59Z' }]),
    { ...row('closed', '2027-01-01'), ended: true }, { ...row('deleted', '2027-01-01', [check]), deletedAt: checkedAt }];
  const now = new Date('2026-12-31T16:05:00Z');
  const result = progressOverview(records, 'Asia/Shanghai', now);
  assert.equal(result.today, '2027-01-01');
  assert.equal(result.all.length, 6);
  assert.equal(result.waiting.length, 5);
  assert.deepEqual(result.due.map(({ record }) => record.id), ['due']);
  assert.deepEqual(result.reviewed.map(({ record }) => record.id), ['checked']);
  assert.deepEqual(result.overdue.map(({ record }) => record.id), ['late']);
  assert.deepEqual(result.missing.map(({ record }) => record.id), ['checked', 'previous']);
  assert.deepEqual(result.days.map(({ rows }) => rows.length), [1, 0, 0, 1, 0, 0, 1]);
  const earlier = progressOverview(records, 'America/New_York', now);
  assert.equal(earlier.today, '2026-12-31');
  assert.equal(earlier.reviewed.length, 2);
  assert.equal(earlier.due[0].record.id, 'late');
  assert.equal(earlier.overdue.length, 0);
  assert.equal(progressOverview([], '', now).today, result.today);
});

test('进度监控大屏只为执行中的版本排期，已结束和历史版本的入库与回看仍可定位', (t) => {
  const db = openDatabase(t);
  const { taskId, roundId } = runRuleRound(db, 'orders');
  const action = db.evolution.chooseAction(taskId, roundId, 'stockout');
  const record = db.evolution.progress.start({ storeId: action.context.storeId, taskId, roundId, actionId: action.id });
  const now = new Date('2026-12-24T06:00:00Z');
  const version = (id: string, state?: NonNullable<ProgressVersion['outcome']>['state']): ProgressVersion => ({
    ...record.versions[0], action: { ...record.versions[0].action, id }, nextDate: '2026-12-24', reviews: [],
    outcome: state && { feedbackId: id, feedbackVersion: 1, entryId: id, state, note: '' },
  });
  const old = version('old', 'published');
  old.reviews.push({ checkedAt: now.toISOString(), automatic: false, window: '2026-12-20' });
  const current = version('current', 'withdrawn');
  const planned = version('planned');
  delete planned.action.executedOn;
  const rows = [{ ...record, activeId: 'current', versions: [old, current, planned] },
    { ...record, id: 'done', ended: true, activeId: 'done', versions: [version('first', 'published'), version('done', 'published')] },
    ...(['pending', 'review'] as const).map((state) => ({ ...record, id: state, activeId: state, versions: [version(state, state)] }))];
  const result = progressOverview(rows, '', now);
  assert.deepEqual(result.due.map(({ version }) => version.action.id), ['current']);
  assert.deepEqual(result.published.map(({ version }) => version.action.id), ['old', 'done']);
  assert.equal(result.reviewed[0].version, old);
  assert.equal(result.reviewed[0].nextDate, undefined);
  old.outcome!.state = 'withdrawn';
  assert.equal(progressOverview(rows, '', now).published.length, 1);
});

test('进度监控大屏在经验库复核后更新已入库数，撤回后恢复排期', (t) => {
  const db = openDatabase(t);
  const { progress } = db.evolution;
  const { taskId, roundId } = runRuleRound(db, 'orders');
  const action = db.evolution.chooseAction(taskId, roundId, 'stockout');
  const storeId = action.context.storeId;
  const started = progress.start({ storeId, taskId, roundId, actionId: action.id });
  const identity = { storeId, id: started.id, actionId: action.id, method: 'owner' as const };
  const first = progress.confirm(identity);
  const revised = progress.revise({ ...identity, plan: { title: '新版', detail: '改为每次少量补货。' }, change: '减少损耗' });
  const second = { ...identity, actionId: revised.versions[1].action.id };
  progress.start({ ...second, taskId, roundId, executedOn: '2026-11-29' });
  const pending = progress.confirm(second).versions[1].outcome!;
  assert.equal(pending.state, 'review');
  const summary = () => progressOverview(progress.list(storeId), '', new Date('2026-11-30T08:00:00Z'));
  assert.equal(summary().published[0].version.action.id, action.id);
  assert.equal(summary().waiting.length, 0);
  const draft = db.evolution.lookupDraft(pending.entryId!)!;
  const approved = db.evolution.saveDraft({ requestId: randomUUID(), storeId, draftId: draft.id, expectedVersion: draft.version,
    input: { ...draft.entry, status: 'enabled', exception: '仅限工作日下午' } });
  assert.notEqual(approved.memoryId, first.versions[0].outcome!.entryId);
  assert.equal(summary().published.length, 1);
  assert.equal(summary().published[0].version.outcome?.entryId, approved.memoryId);
  progress.withdraw(identity);
  assert.equal(summary().published.length, 1);
  progress.withdraw(second);
  assert.equal(summary().published.length, 0);
  assert.equal(summary().waiting.length, 1);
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
  db.evolution.progress.configure({ ...identity, frequency: 2 });
  db.close();
  db = createSemantics(path);
  t.after(() => db.close());
  const progress = db.evolution.progress;
  await progress.runDue(at('2026-11-29'));
  await progress.runDue(at('2026-11-29'));
  item = progress.list(item.storeId)[0];
  assert.equal(item.versions[0].reviews.length, 1);
  const firstReview = item.versions[0].reviews[0];
  assert.equal(firstReview.method, 'rules');
  assert.equal(firstReview.review?.metric, 'orders');
  assert.equal(firstReview.review?.target, firstReview.review?.baseline.value);
  assert.equal(item.versions[0].nextDate, '2026-12-01');
  const rescheduled = progress.configure({ ...identity, frequency: 3 });
  assert.equal(rescheduled.versions[0].nextDate, '2026-12-02');
  assert.deepEqual(rescheduled.versions[0].reviews, [firstReview]);
  item = progress.revise({ ...identity, plan: { title: '减少补货量', detail: '14 点前只补一小批，目标时段订单量至少 35 单。' }, change: '缩小试做量' });
  const revised = item.versions[1];
  assert.equal(item.activeId, action.id);
  assert.throws(() => progress.start({ ...body, actionId: revised.action.id, executedOn: '2026-11-28' }, at('2026-11-29')), /晚于/);
  item = progress.start({ ...body, actionId: revised.action.id, executedOn: '2026-11-29' }, at('2026-11-29'));
  const next = { ...identity, actionId: revised.action.id };
  progress.configure({ ...next, frequency: 2 });
  let queries = 0;
  const date = at('2026-12-01');
  const scheduled = progress.runDue(date, async (context, query) => {
    assert.match(context.plan.title, /减少补货量/);
    query({ metric: 'orders', target: 35, evidence: '目标时段订单量至少 35 单。' });
    query({ metric: 'ticket' });
    queries += 2;
    return { primary: 'orders', summary: '时段订单量达到方案目标。' };
  });
  const immediate = progress.review(next, async () => { queries += 100; return undefined; }, date);
  await Promise.all([scheduled, immediate]);
  assert.equal(queries, 2);
  item = progress.list(item.storeId)[0];
  const review = item.versions[1].reviews[0].review!;
  assert.equal(review.evaluation, 'met');
  assert.equal(review.observation.value, 41);
  assert.equal(item.versions[1].reviews[0].supporting?.[0].metric, 'ticket');
  assert.equal(item.versions[1].reviews[0].automatic, true);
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
  await assert.rejects(() => progress.review({ ...next, storeId: another.id }), /找不到这条进度记录/);
  assert.throws(() => progress.remove({ id: item.id, storeId: another.id }), /找不到这条进度记录/);
  assert.equal(progress.list(item.storeId).length, 1);
  const second = runRuleRound(db, 'orders');
  const secondAction = db.evolution.chooseAction(second.taskId, second.roundId, 'stockout');
  const secondBody = { storeId: item.storeId, taskId: second.taskId, roundId: second.roundId, actionId: secondAction.id };
  const disposable = progress.start(secondBody, at('2026-11-27'));
  assert.equal(progress.remove({ id: disposable.id, storeId: item.storeId }), null);
  assert.equal(progress.remove({ id: disposable.id, storeId: item.storeId }), null);
  await progress.runDue(at('2026-12-03'));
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

test('进度监控可在第一个观察日直接确认有效并入库', async (t) => {
  const db = openDatabase(t);
  const original = runRuleRound(db, 'orders');
  const { taskId, roundId } = original;
  const action = db.evolution.chooseAction(taskId, roundId, 'stockout');
  const storeId = action.context.storeId;
  const progress = db.evolution.progress;
  const today = new Date('2026-11-27T06:00:00Z');
  const item = progress.start({ storeId, taskId, roundId, actionId: action.id }, today);
  const identity = { storeId, id: item.id, actionId: action.id, method: 'owner' as const };
  await assert.rejects(progress.review(identity, undefined, today), /完整观察区间尚未结束/);
  const other = db.saveStore({ name: '另一家门店', scope: 'business', timeZone: 'Asia/Shanghai' });
  assert.throws(() => progress.confirm({ ...identity, storeId: other.id }), /找不到这条进度记录/);
  const planned = progress.revise({ ...identity, plan: { title: '新版补货方案', detail: '只补半批。' }, change: '减少备货' });
  assert.throws(() => progress.confirm({ ...identity, actionId: planned.versions[1].action.id }), /请先确认执行/);
  assert.throws(() => db.evolution.saveFeedback({ taskId, roundId, targetId: action.id, expectedVersion: 0, requestId: randomUUID(),
    content: { kind: 'action', verdict: 'owner-confirmed', note: '' } }), /请在进度监控/);

  const confirmed = progress.confirm({ ...identity, note: '店主已观察到补货后正常供应。' });
  const [version] = confirmed.versions;
  const outcome = version.outcome!;
  assert.equal(outcome.state, 'published');
  assert.equal(outcome.method, 'owner');
  assert.deepEqual(version.reviews, []);
  assert.equal(version.action.review, undefined);
  const entry = db.history(storeId, outcome.entryId!)[0];
  assert.equal(entry.status, 'enabled');
  assert.equal(entry.kind, 'action');
  assert.equal(entry.source?.actionId, action.id);
  assert.match(entry.source?.evidence?.[0] ?? '', /店主确认有效.*暂无指标回看/);
  assert.match(entry.source?.evidence?.at(-1) ?? '', /补货后正常供应/);
  assert.equal(progress.confirm(identity).versions[0].outcome?.entryId, entry.id);
  const later = runRuleRound(db, 'orders');
  assert.equal(db.evolution.chooseAction(later.taskId, later.roundId, 'stockout').decision.adopted, entry.id);
  progress.withdraw(identity);
  assert.equal(db.history(storeId, entry.id)[0].status, 'disabled');
});

test('进度监控立即回看通过模型调用同店订单工具并保存实测结果', async (t) => {
  const root = await testDirectory(t);
  let modelInput: any;
  let toolInput: any;
  const endpoint = await listen(createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const toolMessage = body.messages.findLast(({ role }: { role: string }) => role === 'tool');
    let reply: string | ToolRequest = { name: 'query_review_metric', args: { metric: 'ticket' } };
    if (toolMessage) {
      const { content } = toolMessage;
      toolInput = JSON.parse(typeof content === 'string' ? content : content[0].text);
      reply = JSON.stringify({ primary: 'ticket', summary: '已比较同一时段的客单价。' });
    } else {
      modelInput = body;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(assistantChunks(randomUUID(), reply));
  }), t);
  const handler = createPiHandler(undefined, root);
  const host = await listen(createServer((request, response) => { void handler(request, response, () => response.writeHead(404).end()); }), t);
  const headers = { 'Content-Type': 'application/json', 'X-Shop-Client': randomUUID() };
  const post = (path: string, body: object) => fetch(host + '/api/' + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const { models } = await (await post('pi/save-model', { endpoint, model: 'test-local', protocol: 'openai-completions' })).json();
  const modelId = models.find((item: { endpoint: string }) => item.endpoint === endpoint).id;
  const db = createSemantics(join(root, '.shop-advisor', 'business-semantics.sqlite'));
  configureTestStore(db);
  const original = runRuleRound(db, 'orders');
  const roundId = randomUUID();
  db.evolution.registerRound(original.taskId, roundId, '下午时段改善回看', original.report, 'stockout', modelId);
  const action = db.evolution.chooseAction(original.taskId, roundId, 'stockout');
  const item = db.evolution.progress.start({ storeId: action.context.storeId, taskId: original.taskId, roundId, actionId: action.id });
  db.close();

  const response = await post('semantics/progress-review', { storeId: item.storeId, id: item.id, actionId: action.id });
  assert.equal(response.status, 200);
  const { value } = await response.json();
  const [review] = value.versions[0].reviews;
  assert.deepEqual(modelInput.tools.map(({ function: tool }: { function: { name: string } }) => tool.name), ['query_review_metric']);
  assert.match(JSON.stringify(modelInput.messages), /下午时段改善回看/);
  assert.equal(toolInput.filters.timeSlot, 'afternoon');
  assert.equal(toolInput.metric, 'ticket');
  assert.equal(review.method, 'model');
  assert.equal(review.automatic, false);
  assert.equal(review.review.metric, 'ticket');
  assert.equal(review.review.observation.value, toolInput.observation.value);
});

test('知识库：目录与草稿读取，主题上限与店主确认', (t) => {
  const db = openDatabase(t);
  const origin = runRuleRound(db, 'orders');
  const feedback = db.evolution.saveFeedback({ taskId: origin.taskId, roundId: origin.roundId, targetId: origin.roundId,
    requestId: randomUUID(), expectedVersion: 0,
    content: { kind: 'diagnosis', verdict: 'corrected', dimension: 'channel',
      owner: { fact: '外卖曾暂停接单。', basis: '店主核对接单记录。' }, evidenceIds: [] } });
  const draft = db.evolution.generateDraft(db.evolution.draftSeed(feedback.id, feedback.version), 'template');
  const published = db.evolution.saveDraft({ requestId: randomUUID(), storeId: draft.entry.storeId, draftId: draft.id,
    expectedVersion: draft.version, input: { ...draft.entry, status: 'enabled' } });
  const storeId = draft.entry.storeId;
  const experienceId = published.memoryId!;

  assert.deepEqual(db.wiki.pending(storeId).map((item) => item.id), [experienceId]);
  const empty = db.wiki.state(storeId);
  assert.deepEqual(empty.topics, []);
  assert.deepEqual(empty.drafts, []);
  assert.equal(empty.graph.nodes.length, 0);

  const proposal = { disposition: 'new' as const, topicKey: 'channel-check', topicLabel: '渠道核查', topicDescription: '渠道变化时的核查方法',
    title: '先核对渠道明细', summary: '营业额下滑时先比较各渠道两期数据。',
    sections: [{ heading: '做法', body: '先查渠道分项，再核实变化集中的渠道。' }], seeAlso: [], flags: [], cascade: [] };
  const created = db.wiki.saveDraft({ requestId: randomUUID(), storeId, experienceId, proposal });
  assert.equal(created.articleId, undefined);
  assert.equal(db.wiki.pending(storeId).length, 0);
  assert.equal(db.wiki.state(storeId).drafts.length, 1);

  assert.throws(() => db.wiki.saveDraft({ requestId: randomUUID(), storeId, experienceId,
    proposal: { ...proposal, sections: [{ heading: '做法', body: '门店少了 987654 单。' }] } }), /在证据中找不到/);
  assert.throws(() => db.wiki.saveDraft({ requestId: randomUUID(), storeId, experienceId,
    proposal: { ...proposal, title: '' } }), /文章标题/);

  const confirmed = db.wiki.review({ requestId: randomUUID(), storeId, id: created.id, expectedVersion: created.version, operation: 'confirm' });
  assert.equal(confirmed?.topic, 'channel-check');
  assert.equal(db.wiki.state(storeId).topics[0].articles.length, 1);
  assert.equal(db.wiki.article(storeId, confirmed!.id).title, '先核对渠道明细');
  assert.throws(() => db.wiki.review({ requestId: randomUUID(), storeId, id: created.id, expectedVersion: created.version, operation: 'confirm' }), /找不到这篇草稿/);

  const update = db.wiki.saveDraft({ requestId: randomUUID(), storeId, experienceId,
    proposal: { ...proposal, disposition: 'update', articleId: confirmed!.id, title: '先核对渠道明细（修订）' } });
  assert.equal(update.articleId, confirmed!.id);
  assert.equal(db.wiki.review({ requestId: randomUUID(), storeId, id: update.id, expectedVersion: update.version, operation: 'reject' }), null);
  assert.equal(db.wiki.article(storeId, confirmed!.id).title, '先核对渠道明细');

  for (let index = 0; index < 7; index += 1) {
    db.wiki.topic({ requestId: randomUUID(), storeId, operation: 'create', key: `topic-${index}`, label: `主题 ${index}` });
  }
  assert.equal(db.wiki.state(storeId).topics.length, 8);
  assert.throws(() => db.wiki.saveDraft({ requestId: randomUUID(), storeId, experienceId,
    proposal: { ...proposal, topicKey: 'overflow' } }), /上限/);

  const graph = db.wiki.state(storeId).graph;
  assert.deepEqual([...new Set(graph.nodes.map((node) => node.kind))], ['topic', 'article', 'experience', 'evidence']);
  assert.ok(graph.edges.some((edge) => edge.kind === 'contains'));
  assert.ok(graph.edges.some((edge) => edge.kind === 'cites'));
  assert.ok(graph.edges.some((edge) => edge.kind === 'evidences'));
});

test('知识库接口：编译调用模型，校验失败重试后落库', async (t) => {
  const root = await testDirectory(t);
  const db = createSemantics(join(root, '.shop-advisor', 'business-semantics.sqlite'));
  configureTestStore(db);
  const origin = runRuleRound(db, 'orders');
  const feedback = db.evolution.saveFeedback({ taskId: origin.taskId, roundId: origin.roundId, targetId: origin.roundId,
    requestId: randomUUID(), expectedVersion: 0,
    content: { kind: 'diagnosis', verdict: 'corrected', dimension: 'channel',
      owner: { fact: '外卖曾暂停接单。', basis: '店主核对接单记录。' }, evidenceIds: [] } });
  const draft = db.evolution.generateDraft(db.evolution.draftSeed(feedback.id, feedback.version), 'template');
  const published = db.evolution.saveDraft({ requestId: randomUUID(), storeId: draft.entry.storeId, draftId: draft.id,
    expectedVersion: draft.version, input: { ...draft.entry, status: 'enabled' } });
  const storeId = draft.entry.storeId;
  const experienceId = published.memoryId!;
  db.close();

  let calls = 0;
  const endpoint = await listen(createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    calls += 1;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(assistantChunks(randomUUID(), JSON.stringify(calls === 1
      ? { disposition: 'new', topicKey: 'channel-check', topicLabel: '渠道核查', topicDescription: '', title: '先核对渠道明细',
        summary: '先比较各渠道两期数据。', sections: [{ heading: '做法', body: '门店少了 987654 单。' }], seeAlso: [], flags: [], cascade: [] }
      : { disposition: 'new', topicKey: 'channel-check', topicLabel: '渠道核查', topicDescription: '', title: '先核对渠道明细',
        summary: '先比较各渠道两期数据。', sections: [{ heading: '做法', body: '先查渠道分项。' }], seeAlso: [], flags: [], cascade: [] })));
  }), t);
  const handler = createPiHandler(undefined, root);
  const host = await listen(createServer((request, response) => { void handler(request, response, () => response.writeHead(404).end()); }), t);
  const headers = { 'Content-Type': 'application/json', 'X-Shop-Client': randomUUID() };
  const post = (path: string, body: object) => fetch(host + '/api/' + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const { models } = await (await post('pi/save-model', { endpoint, model: 'test-local', protocol: 'openai-completions' })).json();
  const modelId = models.find((item: { endpoint: string }) => item.endpoint === endpoint).id;
  const semantic = async (action: string, body: object) => {
    const response = await post(`semantics/${action}`, body);
    const payload = await response.json();
    assert.ok(response.ok, JSON.stringify(payload));
    return payload.value;
  };

  const before = await semantic('wiki-state', { storeId });
  assert.deepEqual(before.pending.map((item: { id: string }) => item.id), [experienceId]);
  const compiled = await semantic('wiki-compile', { storeId, experienceId, modelId });
  assert.equal(calls, 2);
  assert.equal(compiled.drafts.length, 1);
  assert.equal(compiled.pending.length, 0);

  const confirmed = await semantic('wiki-review', { requestId: randomUUID(), storeId, id: compiled.drafts[0].id,
    expectedVersion: compiled.drafts[0].version, operation: 'confirm' });
  assert.equal(confirmed.title, '先核对渠道明细');
  const after = await semantic('wiki-state', { storeId });
  assert.equal(after.topics[0].articles.length, 1);
  assert.equal(after.log[0].kind, 'review');

  const report = await semantic('wiki-lint', { storeId });
  assert.ok(Array.isArray(report.findings));
  const missing = await post('semantics/wiki-article', { storeId, id: randomUUID() });
  assert.equal(missing.status, 404);
});
