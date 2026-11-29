import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createSemantics, SemanticError } from '../businessSemantics';
import { createPiHandler } from '../piServer';
import { analyze, demoDataset, describeInsight, type Report } from '../src/demo';
import { allFilters, datasetOptions, isComparable, makeContext, queryBreakdown, queryMetrics, type Dataset } from '../src/orders';
import { matchingMetrics, profileRules, type EntryInput, type SemanticSnapshot } from '../src/semantics';
import type { PiEvent } from '../src/piApi';

async function testDirectory(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'shop-semantics-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
function openDatabase(t: TestContext) {
  const db = createSemantics(':memory:');
  t.after(() => db.close());
  return db;
}
function eventInput(): EntryInput {
  return { kind: 'event', title: '下午茶推广暂停', description: '店主核对了平台推广记录。', target: '下午茶推广',
    start: '2026-11-21', end: '2026-11-22', startTime: '14:00', endTime: '17:00', channel: '外卖', status: 'pending', verified: true };
}
function evidence(taskId: string, snapshot: SemanticSnapshot) {
  return { taskId, contextId: snapshot.id, datasetId: snapshot.context.datasetId, title: '营收下滑复核', evidence: ['店主确认库存正常，并核对过平台停单记录。'] };
}

test('门店自定义指标口径可保存、修订和停用，按门店与提问召回', (t) => {
  const db = openDatabase(t);
  const dataset = demoDataset('orders');
  const context = makeContext(dataset, 7, 'revenue');
  const storeId = db.workspace('demo', dataset.id).store!.id;
  const input: EntryInput = { kind: 'metric_definition', status: 'enabled', title: '会员订单占比',
    description: '会员有效订单数除以有效订单总数。', unit: '%', dataFields: '订单编号、会员标记、订单状态' };
  const resolve = (expression: string) => db.resolve({ taskId: randomUUID(), dataset, context, expression });
  assert.throws(() => db.saveEntry(storeId, { ...input, unit: '' }), /指标单位/);
  assert.throws(() => db.saveEntry(storeId, { ...input, title: '营 业 额' }), /内置指标/);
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

test('确认、修正和恢复跨重启保留，事件只在相符场景与日期召回', async (t) => {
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
  const read = (data = dataset, base = context) => db.resolveDemo({ taskId: randomUUID(), dataset: data, context: base }).entries.find(({ entry }) => entry.id === draft.id);
  const recalled = read()!;
  assert.deepEqual(recalled.intersections?.current, { start: '2026-11-21', end: '2026-11-22' });
  const otherScene = demoDataset('channel');
  assert.equal(read(otherScene, makeContext(otherScene, 7, 'revenue')), undefined);
  assert.equal(read(dataset, makeContext(dataset, { start: '2026-11-06', end: '2026-11-12' }, 'revenue')), undefined);
  assert.throws(() => db.saveEntry(draft.storeId, pending, pending.id, pending.version), (error) => error instanceof SemanticError && error.status === 409);
  const disabled = db.saveEntry(draft.storeId, { ...active, status: 'disabled' }, active.id, active.version);
  assert.equal(read(), undefined);
  const restored = db.saveEntry(draft.storeId, disabled, active.id, disabled.version, active.version);
  assert.equal(read()?.entry.version, restored.version);
  assert.equal(recalled.entry.version, active.version);
  assert.ok(db.history(draft.storeId, draft.id).length >= 4);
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

function assistantChunks(id: string, content: string | ToolRequest | ToolRequest[]) {
  const delta = typeof content === 'string' ? { content }
    : { tool_calls: [content].flat().map(({ name, args }, index) => ({
      index, id: `call_${id}_${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) },
    })) };
  return [{ delta: { role: 'assistant', ...delta }, finish_reason: null }, { delta: {}, finish_reason: typeof content === 'string' ? 'stop' : 'tool_calls' }]
    .map((choice) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1795870000, model: 'test-local', choices: [{ index: 0, ...choice }] })}\n\n`)
    .join('') + 'data: [DONE]\n\n';
}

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
    const response = await post('/api/pi/chat', { id: randomUUID(), taskId, modelId, dataset, context, prompt, explicit: true, attachments: [], retry });
    const body = await response.text();
    assert.ok(response.ok, body);
    const events = body.trim().split('\n').map((line) => JSON.parse(line) as PiEvent);
    const done = events.find((event) => event.type === 'done');
    assert.ok(done?.report, body);
    return { taskId, report: done.report, events };
  }
  const original = demoDataset('orders');
  const selected = makeContext(original, 7, 'revenue', { channel: '外卖', timeSlot: 'afternoon' });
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
  const snapshot = subject.report.semantics!;
  const draft = await semantic('propose', {
    input: { kind: 'diagnosis', title: '先核对订单渠道', description: '核实库存正常，平台曾暂停接单。下次先比渠道。',
      metric: 'revenue', dimension: 'channel', direction: 'down', status: 'pending', verified: true },
    source: evidence(subject.taskId, snapshot),
  });
  await semantic('entry', { storeId: draft.storeId, id: draft.id, version: draft.version, input: { ...draft, status: 'enabled' } });
  const after = await run(dataset);
  assert.deepEqual(after.report.context.current, before.report.context.current);
  assert.deepEqual(after.report.context.previous, before.report.context.previous);
  assert.deepEqual(after.report.context.filters, before.report.context.filters);
  const first = after.report.calls.find((call) => call.tool === 'query_breakdown');
  assert.equal(first?.input.dimension, 'channel');
  assert.equal(first?.requested?.dimension, 'time_slot');
  assert.equal(first?.experience?.id, draft.id);
  const breakdowns = after.events.flatMap((event) => event.type === 'call' && event.call.tool === 'query_breakdown' ? [event.call] : []);
  assert.equal(breakdowns.length, 2);
  assert.equal(new Set(breakdowns.map(({ id }) => id)).size, 2);
  for (const call of breakdowns) {
    const started = after.events.findIndex((event) => event.type === 'call-start' && event.call.id === call.id && event.call.status === 'running');
    const ended = after.events.findIndex((event) => event.type === 'call' && event.call.id === call.id);
    assert.ok(started !== -1 && ended > started);
  }
  assert.equal(breakdowns[1].experience, undefined);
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
