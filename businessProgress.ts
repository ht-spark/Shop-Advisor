import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { SemanticError } from './businessSemantics';
import { demoReviewDataset } from './src/demo';
import { dateCount, datesIn, includesDate, isDate, shiftDate, type Dataset, type DateRange } from './src/orders';
import type { ActionProgress, ProgressIdentity, ProgressRevision, ProgressSettings, ProgressStart, ProgressVersion } from './src/actionProgress';
import type { ActionRecord, DraftSave, ExperienceDraft, Feedback, FeedbackRequest, ReviewInput, ReviewPlan, RoundRecord } from './src/evolution';
import type { DatasetBinding, EntryInput, SemanticEntry, SemanticStore } from './src/semantics';

export const progressSchema = `
  CREATE TABLE action_progress (id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), value TEXT NOT NULL);
  CREATE INDEX action_progress_store ON action_progress(store_id);
  CREATE TABLE progress_order_datasets (id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), value TEXT NOT NULL);
  CREATE INDEX progress_order_store ON progress_order_datasets(store_id);
`;

type DraftSeed = { seed: EntryInput; feedback: Feedback; existing: ExperienceDraft | undefined };
type Dependencies = {
  transaction: <T>(write: () => T) => T;
  getStore: (id: string) => SemanticStore | undefined;
  getBinding: (id: string) => DatasetBinding | undefined;
  requireRound: (taskId: string, roundId: string) => RoundRecord & { title: string };
  actionTarget: (roundId: string, id: string) => ActionRecord;
  updateAction: (action: ActionRecord) => ActionRecord;
  insertAction: (roundId: string, action: ActionRecord) => void;
  reviewPlan: (plan: ReviewPlan) => ReviewPlan;
  reviewAction: (input: { taskId: string; roundId: string; id: string; version: number; input: ReviewInput }, missingSide?: boolean) => ActionRecord;
  actionFeedback: (roundId: string, id: string) => Feedback | undefined;
  saveFeedback: (body: FeedbackRequest) => Feedback;
  draftSeed: (id: string, version: number) => DraftSeed;
  generateDraft: (seed: DraftSeed, method: 'template') => ExperienceDraft;
  saveDraft: (input: DraftSave) => ExperienceDraft;
  findSame: (entry: SemanticEntry) => SemanticEntry | undefined;
};
const validText = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const fail = (message: string, status = 400): never => { throw new SemanticError(message, status); };
const stamp = () => new Date().toISOString();
const activeVersion = (item: ActionProgress) => item.versions.find(({ action }) => action.id === item.activeId)!;

export function createProgress(db: DatabaseSync, deps: Dependencies) {
  function storeFor(id: string) {
    const store = deps.getStore(id);
    return store && !store.deletedAt ? store : fail('请选择有效的门店。', 404);
  }
  function today(store: SemanticStore, now: Date) {
    const values = new Intl.DateTimeFormat('en-CA', { timeZone: store.timeZone || 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    return ['year', 'month', 'day'].map((key) => values.find(({ type }) => type === key)?.value).join('-');
  }
  function list(storeId: string): ActionProgress[] {
    storeFor(storeId);
    return db.prepare("SELECT value FROM action_progress WHERE store_id = ? AND json_extract(value, '$.deletedAt') IS NULL ORDER BY json_extract(value, '$.updatedAt') DESC")
      .all(storeId).map(({ value }) => JSON.parse(String(value)) as ActionProgress);
  }
  function get(body: { storeId: string; id: string }, includeDeleted = false) {
    storeFor(body.storeId);
    const row = db.prepare('SELECT value FROM action_progress WHERE id = ? AND store_id = ?').get(body.id, body.storeId);
    const item = row ? JSON.parse(String(row.value)) as ActionProgress : undefined;
    return item && (includeDeleted || !item.deletedAt) ? item : fail('找不到这条进度记录。', 404);
  }
  function getVersion(item: ActionProgress, id: string) {
    return item.versions.find(({ action }) => action.id === id) ?? fail('找不到这个方案版本。', 404);
  }
  function save(item: ActionProgress, version?: ProgressVersion) {
    const updated = { ...item, updatedAt: stamp(), versions: version ? item.versions.map((value) => value.action.id === version.action.id ? version : value) : item.versions };
    db.prepare('INSERT INTO action_progress VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value')
      .run(updated.id, updated.storeId, JSON.stringify(updated));
    return updated;
  }
  function start(body: ProgressStart, now = new Date()) {
    return deps.transaction(() => {
      const store = storeFor(body.storeId);
      const round = deps.requireRound(body.taskId, body.roundId);
      const source = deps.actionTarget(body.roundId, body.actionId);
      if (round.context.storeId !== store.id || source.context.storeId !== store.id) fail('该方案不属于当前门店。', 404);
      if (source.progressDeletedAt) fail('该方案的跟踪记录已删除。', 404);
      const item = source.progressId ? get({ id: source.progressId, storeId: store.id }) : undefined;
      const oldVersion = item && getVersion(item, source.id);
      if (oldVersion?.action.executedOn) return item!;
      if (item?.ended) fail('这条跟踪已结束，请从新方案开始。', 409);
      if (source.plan.type !== '小范围试做') fail('请先确认具体的试做方案。');
      const actualToday = today(store, now);
      const executedOn = body.executedOn || source.executedOn || (store.scope === 'demo' ? demoReviewDataset(source.context).range.start : actualToday);
      if (!isDate(executedOn) || (store.scope === 'business' && executedOn > actualToday)) fail('请选择有效的实际执行日期。');
      const frequency = item?.frequency ?? 3;
      const id = item?.id ?? randomUUID();
      const prior = item && activeVersion(item);
      const lastWindow = prior?.reviews.at(-1)?.window;
      if (prior?.action.executedOn && (executedOn <= prior.action.executedOn || lastWindow && executedOn <= lastWindow)) {
        fail('新版执行日期须晚于上一版执行及已回看的区间。');
      }
      const action = deps.updateAction({ ...source, progressId: id, executedOn, status: 'done', version: source.version + 1 });
      const version = { ...oldVersion, action, roundId: round.roundId, addedAt: oldVersion?.addedAt ?? stamp(),
        nextDate: shiftDate(executedOn, frequency), sideWindow: oldVersion?.side?.length ? shiftDate(executedOn, frequency - 1) : undefined,
        reviews: oldVersion?.reviews ?? [] };
      if (item) return save({ ...item, activeId: action.id }, version);
      return save({ id, taskId: body.taskId, storeId: store.id, scope: store.scope, title: round.title,
        finding: round.finding.title + '。' + round.finding.body, frequency, versions: [version], activeId: action.id, updatedAt: stamp() });
    });
  }
  function revise(body: ProgressRevision) {
    return deps.transaction(() => {
      const item = get(body);
      const previous = getVersion(item, body.actionId);
      if (item.ended || !previous.action.executedOn) fail('请从已执行的方案发起调整。');
      const title = validText(body.plan?.title, 100);
      const detail = validText(body.plan?.detail, 1000);
      const change = validText(body.change, 400);
      if (!title || !detail || !change) fail('请填写方案名称、做法和调整原因。');
      const round = body.roundId ? deps.requireRound(item.taskId, body.roundId) : deps.requireRound(item.taskId, previous.roundId);
      if (round.context.storeId !== item.storeId) fail('调整依据需来自同一个门店。');
      const last = item.versions.at(-1)!;
      if (!last.action.executedOn && last.action.plan.title === title && last.action.plan.detail === detail && last.change === change && last.roundId === round.roundId) return item;
      const plan = { ...previous.action.plan, title, detail };
      const action: ActionRecord = { ...previous.action, id: randomUUID(), version: 1, plan, decision: { ...previous.action.decision, actual: plan },
        executedOn: undefined, status: 'planned', review: undefined, reviews: undefined };
      deps.insertAction(round.roundId, action);
      return save({ ...item, versions: [...item.versions, { action, roundId: round.roundId, change, addedAt: stamp(), reviews: [] }] });
    });
  }
  function configure(body: ProgressSettings, now = new Date()) {
    return deps.transaction(() => {
      const item = get(body);
      const version = getVersion(item, body.actionId);
      if (item.ended || version.outcome && version.outcome.state !== 'withdrawn') fail('已确认有效的执行记录可继续查看。');
      if (!Number.isInteger(body.frequency) || body.frequency < 1 || body.frequency > 90) fail('回看频率须为 1 至 90 天。');
      const action = deps.actionTarget(version.roundId, body.actionId);
      const anchor = action.executedOn ?? today(storeFor(item.storeId), now);
      const plan = deps.reviewPlan({ baseline: { start: shiftDate(anchor, -7), end: shiftDate(anchor, -7) }, observation: { start: anchor, end: anchor },
        metric: body.metric, target: body.target, side: body.side?.map(({ name, target, operator }) => ({ name, target, operator })) });
      if (body.side?.some(({ actual, baseline }) => !Number.isFinite(actual) || (baseline !== undefined && !Number.isFinite(baseline)))) fail('请填写有效的副指标。');
      const updated = deps.updateAction({ ...action, reviewPlan: plan, review: undefined, version: action.version + 1 });
      const nextDate = action.executedOn ? shiftDate(version.reviews.at(-1)?.window ?? anchor, body.frequency + (version.reviews.length ? 1 : 0)) : undefined;
      const sideWindow = version.reviews.at(-1)?.window ?? (nextDate ? shiftDate(nextDate, -1) : undefined);
      return save({ ...item, frequency: body.frequency }, { ...version, action: updated, nextDate, side: body.side, sideWindow });
    });
  }
  function syncDataset(dataset: Dataset) {
    if (dataset?.source?.kind !== 'import' || !Array.isArray(dataset.completeDates) || !Array.isArray(dataset.orders) || !dataset.range) fail('订单版本无效。');
    const binding = deps.getBinding(dataset.id);
    if (!binding || binding.storeId !== dataset.store?.id || storeFor(binding.storeId).scope !== 'business') return fail('请先绑定订单门店。', 409);
    db.prepare('INSERT OR IGNORE INTO progress_order_datasets VALUES (?, ?, ?)').run(dataset.id, binding.storeId, JSON.stringify(dataset));
    return null;
  }
  function datasets(storeId: string) {
    return db.prepare('SELECT value FROM progress_order_datasets WHERE store_id = ?').all(storeId).map(({ value }) => JSON.parse(String(value)) as Dataset);
  }
  function review(body: ProgressIdentity, now = new Date(), automatic = false, scheduledDate?: string) {
    const item = get(body);
    const store = storeFor(item.storeId);
    const version = getVersion(item, body.actionId);
    const action = deps.actionTarget(version.roundId, body.actionId);
    const startDate = action.executedOn ?? fail('请先确认执行此版本。');
    if (item.ended || (version.outcome && version.outcome.state !== 'withdrawn')) return item;
    let end = shiftDate(today(store, now), -1);
    if (item.scope === 'demo') {
      const available = demoReviewDataset(action.context).range.end;
      if (end > available) end = available;
    }
    const successor = item.versions.find(({ action: candidate }) => candidate.executedOn && candidate.executedOn > startDate)?.action.executedOn;
    if (successor && end >= successor) end = shiftDate(successor, -1);
    const next = version.nextDate ?? shiftDate(startDate, item.frequency);
    if (automatic && today(store, now) < next) return item;
    const last = version.reviews.at(-1);
    const pending = !automatic && (last?.gap || last?.review?.evaluation === 'insufficient') ? last : undefined;
    const nextWindow = shiftDate(next, -1);
    const window = pending?.window ?? (automatic ? shiftDate(scheduledDate ?? next, -1)
      : last && version.sideWindow === last.window ? last.window : nextWindow <= end ? nextWindow : end);
    if (end < startDate || window > end) {
      if (!automatic) return fail('完整观察区间尚未结束。可缩短回看频率或等到下次回看。');
      return item;
    }
    const priorReview = version.reviews.find((value) => value.window === window)?.review;
    const observation = priorReview?.observation.period
      ?? { start: shiftDate(window, 1 - Math.min(item.frequency, dateCount({ start: startDate, end: window }))), end: window };
    const configured = action.reviewPlan;
    const baselineShift = 7 * Math.ceil(dateCount({ start: startDate, end: observation.end }) / 7);
    const baseline = priorReview?.baseline.period
      ?? { start: shiftDate(observation.start, -baselineShift), end: shiftDate(observation.end, -baselineShift) };
    const metric = configured?.metric ?? (action.plan.watch.includes('组合订单占比') ? 'bundle_share' : 'orders');
    const files = item.scope === 'business' ? datasets(item.storeId) : [];
    const originalBinding = deps.getBinding(action.context.datasetId);
    const pick = (period: DateRange, preferred?: string) => {
      const coverage = (dataset: Dataset) => dataset.completeDates.filter((day) => includesDate(period, day)).length;
      return files.filter((dataset) => dataset.source.kind === 'import' && deps.getBinding(dataset.id)?.normalizationVersion === originalBinding?.normalizationVersion
        && (!dataset.source.timeZone || dataset.source.timeZone === store.timeZone))
        .sort((a, b) => coverage(b) - coverage(a) || Number(b.id === preferred) - Number(a.id === preferred))[0];
    };
    const side = version.sideWindow === window ? version.side : undefined;
    const missingSide = !side && version.side?.some(({ target }) => target !== undefined);
    const input: ReviewInput = { observation, baseline, metric, target: configured?.target, side,
      baselineDataset: pick(baseline, action.context.datasetId), observationDataset: pick(observation) };
    let updated = action;
    let result: ProgressVersion['reviews'][number] = { window, checkedAt: stamp(), automatic };
    if (item.scope === 'business' && (!input.baselineDataset || !input.observationDataset)) result = { ...result,
      gap: '缺少可用订单。请导入覆盖 ' + datesIn(baseline).join('、') + ' 和 ' + datesIn(observation).join('、') + ' 的同店订单。' };
    else {
      updated = deps.reviewAction({ taskId: item.taskId, roundId: version.roundId, id: action.id, version: action.version, input }, missingSide);
      result.review = updated.review;
    }
    const existing = version.reviews.find((value) => value.window === window);
    const unchanged = existing && existing.review?.id === result.review?.id && existing.gap === result.gap;
    const reviews = unchanged ? version.reviews : [...version.reviews.filter((value) => value.window !== window), result].sort((a, b) => a.window.localeCompare(b.window));
    const nextDate = window >= nextWindow ? shiftDate(window, item.frequency + 1) : next;
    return save(item, { ...version, action: updated, reviews, nextDate });
  }
  function runDue(now = new Date()) {
    for (const { value } of db.prepare('SELECT value FROM action_progress').all()) {
      const item = JSON.parse(String(value)) as ActionProgress;
      const store = deps.getStore(item.storeId);
      const version = activeVersion(item);
      if (!store || store.deletedAt || item.deletedAt || item.ended || !version.nextDate || (version.outcome && version.outcome.state !== 'withdrawn')) continue;
      // Use the latest completed scheduled window on restart. The next date stays on the same cadence.
      const localDate = today(store, now);
      const demoEnd = item.scope === 'demo' ? shiftDate(demoReviewDataset(version.action.context).range.end, 1) : localDate;
      const date = demoEnd < localDate ? demoEnd : localDate;
      if (date < version.nextDate) continue;
      const elapsed = dateCount({ start: version.nextDate, end: date }) - 1;
      const latest = shiftDate(version.nextDate, Math.floor(elapsed / item.frequency) * item.frequency);
      try { review({ id: item.id, storeId: item.storeId, actionId: version.action.id }, now, true, latest); }
      catch (error) { console.error('Scheduled action review failed', error); }
    }
  }
  function confirm(body: ProgressIdentity & { note?: string; reviewId: string }) {
    const item = get(body);
    const version = getVersion(item, body.actionId);
    if (version.outcome?.state === 'published' || version.outcome?.state === 'review') return item;
    const action = deps.actionTarget(version.roundId, body.actionId);
    const review = action.review;
    if (review?.id !== body.reviewId || review?.evaluation !== 'met' || version.reviews.at(-1)?.review?.id !== review.id) {
      return fail('请先取得达到目标且数据可比的回看结果。', 409);
    }
    const previous = deps.actionFeedback(version.roundId, action.id);
    const userNote = validText(body.note, 800);
    const feedback = deps.saveFeedback({ taskId: item.taskId, roundId: version.roundId, targetId: action.id, expectedVersion: previous?.version ?? 0,
      requestId: randomUUID(), content: { kind: 'action', verdict: 'met', reviewVersion: review.version, note: userNote } });
    const pending = { feedbackId: feedback.id, feedbackVersion: feedback.version, state: 'pending' as const, note: userNote };
    save(item, { ...version, outcome: pending });
    const seed = deps.draftSeed(feedback.id, feedback.version);
    const draft = deps.generateDraft(seed, 'template');
    const same = deps.findSame(draft.entry);
    try {
      const published = draft.status === 'published' ? draft : deps.saveDraft({ requestId: randomUUID(), draftId: draft.id, storeId: item.storeId,
        expectedVersion: draft.version, input: { ...draft.entry, status: 'enabled' }, merge: same && { id: same.id, version: same.version } });
      return save(item, { ...version, outcome: { ...pending, state: 'published', entryId: published.memoryId } });
    } catch (error) {
      if (!(error instanceof SemanticError) || error.status !== 409 || !error.latest || !('kind' in error.latest)) throw error;
      return save(item, { ...version, outcome: { ...pending, state: 'review', entryId: draft.id } });
    }
  }
  function withdraw(body: ProgressIdentity) {
    const item = get(body);
    const version = getVersion(item, body.actionId);
    const previous = deps.actionFeedback(version.roundId, body.actionId);
    if (version.outcome && previous && previous.content.verdict !== 'withdrawn') {
      deps.saveFeedback({ taskId: item.taskId, roundId: version.roundId, targetId: body.actionId, expectedVersion: previous.version,
        requestId: randomUUID(), content: { kind: 'action', verdict: 'withdrawn' } });
      return save(item, { ...version, outcome: { ...version.outcome, state: 'withdrawn' } });
    }
    return item;
  }
  const finish = (body: { storeId: string; id: string }) => save({ ...get(body), ended: true });
  function remove(body: { storeId: string; id: string }) {
    return deps.transaction(() => {
      const item = get(body, true);
      if (item.deletedAt) return null;
      const deletedAt = stamp();
      for (const version of item.versions) {
        const action = deps.actionTarget(version.roundId, version.action.id);
        deps.updateAction({ ...action, progressDeletedAt: deletedAt, version: action.version + 1 });
      }
      save({ ...item, deletedAt });
      return null;
    });
  }
  return { list, start, revise, configure, syncDataset, review, runDue, confirm, withdraw, finish, remove };
}
