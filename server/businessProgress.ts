import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { SemanticError } from './businessSemantics';
import { demoReviewDataset } from '../src/demo';
import { canTrackAction } from '../src/evolution';
import { dateCount, datesIn, includesDate, isDate, shiftDate, type Dataset, type DateRange } from '../src/orders';
import { nextReviewDate, progressMetrics, type ActionProgress, type ProgressConfirmation, type ProgressIdentity, type ProgressMetric, type ProgressReview, type ProgressRevision, type ProgressSettings, type ProgressStart, type ProgressVersion } from '../src/actionProgress';
import type { ActionRecord, DraftSave, ExperienceDraft, Feedback, FeedbackContent, FeedbackRequest, ReviewInput, ReviewMeasurement, RoundRecord } from '../src/evolution';
import type { DatasetBinding, EntryInput, SemanticEntry, SemanticStore } from '../src/semantics';

export const progressSchema = `
  CREATE TABLE IF NOT EXISTS action_progress (id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS action_progress_store ON action_progress(store_id);
  CREATE TABLE IF NOT EXISTS progress_order_datasets (id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS progress_order_store ON progress_order_datasets(store_id);
`;

type DraftSeed = { seed: EntryInput; feedback: Feedback; existing: ExperienceDraft | undefined };
type Dependencies = {
  transaction: <T>(write: () => T) => T;
  getStore: (id: string) => SemanticStore | undefined;
  getBinding: (id: string) => DatasetBinding | undefined;
  requireRound: (taskId: string, roundId: string) => RoundRecord & { title: string; modelId?: string };
  actionTarget: (roundId: string, id: string) => ActionRecord;
  updateAction: (action: ActionRecord) => ActionRecord;
  insertAction: (roundId: string, action: ActionRecord) => void;
  measureReview: (round: RoundRecord, action: ActionRecord, input: ReviewInput) => ReviewMeasurement;
  saveActionReview: (action: ActionRecord, measurement: ReviewMeasurement) => ActionRecord;
  actionFeedback: (roundId: string, id: string) => Feedback | undefined;
  saveFeedback: (body: FeedbackRequest) => Feedback;
  draftForFeedback: (id: string, version: number) => ExperienceDraft | undefined;
  draftSeed: (id: string, version: number) => DraftSeed;
  generateDraft: (seed: DraftSeed, method: 'template') => ExperienceDraft;
  saveDraft: (input: DraftSave) => ExperienceDraft;
  findSame: (entry: SemanticEntry) => SemanticEntry | undefined;
};
export type ProgressQuery = { metric: ProgressMetric; direction?: ReviewInput['direction']; target?: number; evidence?: string };
export type ProgressAnalysis = {
  modelId?: string;
  diagnosis: { question: string; finding: RoundRecord['finding']; dimension: RoundRecord['report']['dimension']; metric: RoundRecord['context']['metric']; reason?: ActionRecord['decision']['reason'] };
  plan: ActionRecord['plan'];
  baseline: DateRange; observation: DateRange; previousMetric?: ProgressMetric; filters: ActionRecord['context']['filters'];
};
export type ProgressAnalyzer = (context: ProgressAnalysis, query: (input: ProgressQuery) => ReviewMeasurement) => Promise<
  { primary: ProgressMetric; summary?: string; unmeasured?: string[] } | undefined
>;
const validText = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const fail = (message: string, status = 400): never => { throw new SemanticError(message, status); };
const stamp = () => new Date().toISOString();
const activeVersion = (item: ActionProgress) => item.versions.find(({ action }) => action.id === item.activeId)!;
const reviewMetricTerms: Record<ProgressMetric, RegExp> = {
  orders: /订单量|订单数|单量/, revenue: /营业额|营收|销售额/, ticket: /客单价|每单金额/, bundle_share: /组合单.*占比|套餐.*占比/,
};

export function createProgress(db: DatabaseSync, deps: Dependencies) {
  const reviewing = new Map<string, Promise<ActionProgress>>();
  function storeFor(id: string) {
    const store = deps.getStore(id);
    return store && !store.deletedAt ? store : fail('请选择有效的门店。', 404);
  }
  function today(store: SemanticStore, now: Date) {
    const values = new Intl.DateTimeFormat('en-CA', { timeZone: store.timeZone || 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    return ['year', 'month', 'day'].map((key) => values.find(({ type }) => type === key)?.value).join('-');
  }
  function readProgress(value: unknown) {
    const item = JSON.parse(String(value)) as ActionProgress;
    // A conflicting draft can be published later from the experience library.
    for (const version of item.versions) {
      const { outcome } = version;
      if (outcome?.state !== 'review' && outcome?.state !== 'pending') continue;
      const draft = deps.draftForFeedback(outcome.feedbackId, outcome.feedbackVersion);
      if (draft?.status === 'published' && draft.memoryId && draft.entry.storeId === item.storeId) {
        version.outcome = { ...outcome, state: 'published', entryId: draft.memoryId };
      }
    }
    return item;
  }
  function list(storeId: string): ActionProgress[] {
    storeFor(storeId);
    return db.prepare("SELECT value FROM action_progress WHERE store_id = ? AND json_extract(value, '$.deletedAt') IS NULL ORDER BY json_extract(value, '$.updatedAt') DESC")
      .all(storeId).map(({ value }) => readProgress(value));
  }
  function get(body: { storeId: string; id: string }, includeDeleted = false) {
    storeFor(body.storeId);
    const row = db.prepare('SELECT value FROM action_progress WHERE id = ? AND store_id = ?').get(body.id, body.storeId);
    const item = row ? readProgress(row.value) : undefined;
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
      if (!canTrackAction(source)) fail('请先确认具体的行动方案。');
      const actualToday = today(store, now);
      const executedOn = body.executedOn || source.executedOn || (store.scope === 'demo' && source.source !== 'workbook' ? demoReviewDataset(source.context).range.start : actualToday);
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
        nextDate: shiftDate(executedOn, frequency), reviews: oldVersion?.reviews ?? [] };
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
  function configure(body: ProgressSettings) {
    return deps.transaction(() => {
      const item = get(body);
      getVersion(item, body.actionId);
      if (item.ended) fail('这条跟踪已结束。');
      if (!Number.isInteger(body.frequency) || body.frequency < 1 || body.frequency > 90) fail('回看频率须为 1 至 90 天。');
      if (body.frequency === item.frequency) return item;
      const version = activeVersion(item);
      const last = version.reviews.at(-1);
      const anchor = last ? shiftDate(last.window, 1) : version.action.executedOn;
      const nextDate = anchor ? shiftDate(anchor, body.frequency) : undefined;
      return save({ ...item, frequency: body.frequency }, { ...version, nextDate });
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
  async function review(body: ProgressIdentity, analyze?: ProgressAnalyzer, now = new Date(), scheduledDate?: string) {
    const automatic = Boolean(scheduledDate);
    const item = get(body);
    const store = storeFor(item.storeId);
    const version = getVersion(item, body.actionId);
    const action = deps.actionTarget(version.roundId, body.actionId);
    const startDate = action.executedOn ?? fail('请先确认执行此版本。');
    if (item.ended || (version.outcome && version.outcome.state !== 'withdrawn')) return item;
    let end = shiftDate(today(store, now), -1);
    if (item.scope === 'demo' && action.source !== 'workbook') {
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
    const window = pending?.window ?? (scheduledDate ? shiftDate(scheduledDate, -1) : nextWindow <= end ? nextWindow : end);
    if (end < startDate || window > end) {
      if (!automatic) return fail('完整观察区间尚未结束。可缩短回看频率或等到下次回看。');
      return item;
    }
    const priorReview = version.reviews.find((value) => value.window === window);
    const observation = priorReview?.review?.observation.period ?? priorReview?.observation
      ?? { start: shiftDate(window, 1 - Math.min(item.frequency, dateCount({ start: startDate, end: window }))), end: window };
    const baselineShift = 7 * Math.ceil(dateCount({ start: startDate, end: observation.end }) / 7);
    const baseline = priorReview?.review?.baseline.period
      ?? { start: shiftDate(observation.start, -baselineShift), end: shiftDate(observation.end, -baselineShift) };
    const key = [item.id, action.id, window, item.frequency, version.nextDate, action.version].join(':');
    const running = reviewing.get(key);
    if (running) return running;
    const files = item.scope === 'business' ? datasets(item.storeId) : [];
    const originalBinding = deps.getBinding(action.context.datasetId);
    const pick = (period: DateRange, preferred?: string) => {
      const coverage = (dataset: Dataset) => dataset.completeDates.filter((day) => includesDate(period, day)).length;
      return files.filter((dataset) => dataset.source.kind === 'import' && deps.getBinding(dataset.id)?.normalizationVersion === originalBinding?.normalizationVersion
        && (!dataset.source.timeZone || dataset.source.timeZone === store.timeZone))
        .sort((a, b) => coverage(b) - coverage(a) || Number(b.id === preferred) - Number(a.id === preferred))[0];
    };
    const baselineDataset = pick(baseline, action.context.datasetId);
    const observationDataset = pick(observation);
    const round = deps.requireRound(item.taskId, version.roundId);
    const saveResult = (result: ProgressReview, measurement?: ReviewMeasurement) => deps.transaction(() => {
      const current = get(body);
      const currentVersion = getVersion(current, body.actionId);
      const currentAction = deps.actionTarget(currentVersion.roundId, body.actionId);
      if (current.ended || current.activeId !== item.activeId || current.frequency !== item.frequency || currentVersion.nextDate !== version.nextDate
        || currentAction.version !== action.version || currentVersion.outcome?.state !== version.outcome?.state) return current;
      const updated = measurement ? deps.saveActionReview(currentAction, measurement) : currentAction;
      const reviews = [...currentVersion.reviews.filter((value) => value.window !== window), { ...result, review: measurement ? updated.review : undefined }]
        .sort((a, b) => a.window.localeCompare(b.window));
      const nextDate = window >= nextWindow ? shiftDate(window, item.frequency + 1) : next;
      return save(current, { ...currentVersion, action: updated, reviews, nextDate });
    });
    const work = (async () => {
      const result = { window, observation, checkedAt: stamp(), automatic };
      if (action.source === 'workbook') {
        return saveResult({ ...result, gap: '本方案的依据是对话附件。可根据实际执行情况确认有效，或继续追问并提供同口径的后续附件。' });
      }
      if (item.scope === 'business' && (!baselineDataset || !observationDataset)) {
        return saveResult({ ...result, gap: '缺少可用订单。请导入覆盖 ' + datesIn(baseline).join('、') + ' 和 ' + datesIn(observation).join('、') + ' 的同店订单。' });
      }
      const queried = new Map<ProgressMetric, { measurement: ReviewMeasurement; hasTarget: boolean }>();
      const planText = [action.plan.title, action.plan.detail, action.plan.watch].join('\n');
      const query = ({ metric, target, direction, evidence }: ProgressQuery) => {
        if (!Object.hasOwn(progressMetrics, metric)) return fail('该指标暂不支持订单回看。');
        get(body);
        const quote = evidence?.trim();
        const numbers = quote?.match(/\d+(?:\.\d+)?/g)?.map(Number);
        if ((target !== undefined || direction === 'max') && (!quote || !planText.includes(quote) || !reviewMetricTerms[metric].test(quote)
          || (target !== undefined && !numbers?.includes(target)))) return fail('请使用当前方案中与该指标相关的原文目标。');
        const measurement = deps.measureReview(round, action, { observation, baseline, metric, target, direction, baselineDataset, observationDataset });
        queried.set(metric, { measurement, hasTarget: target !== undefined });
        return measurement;
      };
      const previousMetric = last?.review?.metric;
      let analysis;
      try {
        analysis = await analyze?.({ modelId: round.modelId, diagnosis: { question: round.title, finding: round.finding, dimension: round.report.dimension,
          metric: round.context.metric, reason: action.decision.reason }, plan: action.plan, baseline, observation, previousMetric, filters: action.context.filters }, query);
      } catch {
        // The same scoped tool still provides measurements if the configured model is unavailable.
      }
      const selected = analysis && queried.get(analysis.primary);
      const unmeasured = [
        ...['售罄时间', '损耗'].filter((name) => action.plan.watch.includes(name)),
        ...(selected && Array.isArray(analysis?.unmeasured) ? analysis.unmeasured.slice(0, 5).map((value) => validText(value, 80)).filter(Boolean) : []),
      ];
      if (!selected || !analysis) {
        const watched = action.plan.watch.split(/[、，,；;]/).flatMap((text) =>
          (Object.keys(reviewMetricTerms) as ProgressMetric[]).filter((key) => reviewMetricTerms[key].test(text)));
        const metric = watched[0] ?? (round.report.dimension === 'product_mix' ? 'ticket' : round.context.metric);
        return saveResult({ ...result, method: 'rules', unmeasured: [...new Set(unmeasured)] }, query({ metric }));
      }
      const supporting = [...queried.entries()].filter(([metric]) => metric !== analysis.primary).map(([, value]) => value);
      const gaps = supporting.filter(({ hasTarget, measurement }) => hasTarget && measurement.evaluation === 'insufficient')
        .flatMap(({ measurement }) => measurement.gaps.map((gap) => progressMetrics[measurement.metric] + ' · ' + gap));
      const unmet = supporting.some(({ hasTarget, measurement }) => hasTarget && measurement.evaluation === 'unmet');
      const measurement: ReviewMeasurement = { ...selected.measurement, gaps: [...selected.measurement.gaps, ...gaps],
        evaluation: gaps.length ? 'insufficient' : unmet && selected.measurement.evaluation === 'met' ? 'unmet' : selected.measurement.evaluation };
      return saveResult({ ...result, method: 'model', summary: validText(analysis?.summary, 400), unmeasured: [...new Set(unmeasured)],
        supporting: supporting.map(({ measurement }) => measurement) }, measurement);
    })();
    reviewing.set(key, work);
    try { return await work; }
    finally { reviewing.delete(key); }
  }
  async function runDue(now = new Date(), analyze?: ProgressAnalyzer) {
    for (const { value } of db.prepare('SELECT value FROM action_progress').all()) {
      const item = JSON.parse(String(value)) as ActionProgress;
      const store = deps.getStore(item.storeId);
      const version = activeVersion(item);
      const next = nextReviewDate(item, version);
      if (!store || store.deletedAt || !next) continue;
      // Use the latest completed scheduled window on restart. The next date stays on the same cadence.
      const localDate = today(store, now);
      const demoEnd = item.scope === 'demo' && version.action.source !== 'workbook' ? shiftDate(demoReviewDataset(version.action.context).range.end, 1) : localDate;
      const date = demoEnd < localDate ? demoEnd : localDate;
      if (date < next) continue;
      const elapsed = dateCount({ start: next, end: date }) - 1;
      const latest = shiftDate(next, Math.floor(elapsed / item.frequency) * item.frequency);
      try { await review({ id: item.id, storeId: item.storeId, actionId: version.action.id }, analyze, now, latest); }
      catch (error) { console.error('Scheduled action review failed', error); }
    }
  }
  function confirm(body: ProgressConfirmation) {
    const item = get(body);
    const version = getVersion(item, body.actionId);
    if (version.outcome?.state === 'published' || version.outcome?.state === 'review') return item;
    const action = deps.actionTarget(version.roundId, body.actionId);
    if (!action.executedOn || action.status !== 'done') return fail('请先确认执行此版本。', 409);
    if (item.ended && version.outcome?.state !== 'pending') return fail('这条跟踪已结束。', 409);
    const previous = deps.actionFeedback(version.roundId, action.id);
    const userNote = validText(body.note, 800);
    const review = action.review;
    let content: FeedbackContent;
    if (body.method === 'owner') {
      content = { kind: 'action', verdict: 'owner-confirmed', note: userNote };
    } else {
      if (review?.id !== body.reviewId || review?.evaluation !== 'met' || version.reviews.at(-1)?.review?.id !== review.id) {
        return fail('请使用达到目标且数据可比的回看结果。', 409);
      }
      content = { kind: 'action', verdict: 'met', reviewVersion: review.version, note: userNote };
    }
    const feedback = deps.saveFeedback({ taskId: item.taskId, roundId: version.roundId, targetId: action.id, expectedVersion: previous?.version ?? 0,
      requestId: randomUUID(), content });
    const pending: NonNullable<ProgressVersion['outcome']> = { feedbackId: feedback.id, feedbackVersion: feedback.version,
      state: 'pending', note: userNote, method: body.method };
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
