import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { actionDecision, demoDataset, demoReviewDataset, type Call, type Confirmation, type Report } from '../src/demo';
import { datasetOptions, dateCount, datesIn, dimensions, isComparable, isDate, metricKeys, metrics, percentChange, queryBreakdown, queryMetrics, slotBounds, sourceLabel, type Context, type Dataset, type DateRange } from '../src/orders';
import { dayApplies, experienceKinds, experienceStatus, minuteOf, normalizationVersion, normalizeTerm, profileRules, type DatasetBinding, type EntryInput, type SemanticEntry, type SemanticSnapshot, type SemanticStore } from '../src/semantics';
import type { ActionRecord, ActionReview, DraftSave, ExperienceChange, ExperienceDraft, ExperienceUse, Feedback, FeedbackContent, FeedbackRequest, RecallCandidate, ReviewInput, ReviewMeasurement, ReviewPlan, RoundEvolution, RoundRecord } from '../src/evolution';
import { createProgress, progressSchema } from './businessProgress';
import { SemanticError } from './businessSemantics';

export { progressSchema };

export const evolutionSchema = `
  CREATE TABLE evolution_rounds (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, value TEXT NOT NULL);
  CREATE TABLE evolution_feedback (id TEXT PRIMARY KEY, round_id TEXT NOT NULL, target_id TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL, UNIQUE(round_id, target_id, kind));
  CREATE TABLE evolution_feedback_versions (id TEXT NOT NULL, version INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(id, version));
  CREATE TABLE evolution_drafts (id TEXT PRIMARY KEY, store_id TEXT NOT NULL, feedback_id TEXT NOT NULL, feedback_version INTEGER NOT NULL, value TEXT NOT NULL, UNIQUE(feedback_id, feedback_version));
  CREATE TABLE evolution_support (memory_id TEXT NOT NULL, memory_version INTEGER NOT NULL, feedback_id TEXT NOT NULL, feedback_version INTEGER NOT NULL, PRIMARY KEY(memory_id, memory_version, feedback_id));
  CREATE TABLE evolution_uses (id TEXT PRIMARY KEY, round_id TEXT NOT NULL, memory_id TEXT NOT NULL, value TEXT NOT NULL);
  CREATE TABLE evolution_actions (id TEXT PRIMARY KEY, round_id TEXT NOT NULL, ordinal INTEGER NOT NULL, value TEXT NOT NULL, UNIQUE(round_id, ordinal));
  CREATE TABLE evolution_requests (id TEXT PRIMARY KEY, signature TEXT NOT NULL, value TEXT NOT NULL);
  CREATE INDEX evolution_uses_memory ON evolution_uses(memory_id);
  CREATE INDEX evolution_uses_round ON evolution_uses(round_id);
`;

export const actionHistorySchema = `
  CREATE TABLE evolution_action_revisions (id TEXT NOT NULL, version INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(id, version));
  INSERT INTO evolution_action_revisions SELECT id, json_extract(value, '$.version'), value FROM evolution_actions;
`;

type Dependencies = {
  transaction: <T>(write: () => T) => T;
  getStore: (id: string) => SemanticStore | undefined;
  getBinding: (id: string) => DatasetBinding | undefined;
  getSnapshot: (id: string) => SemanticSnapshot | undefined;
  entries: (id: string) => SemanticEntry[];
  cleanEntry: (input: EntryInput) => EntryInput;
  writeEntry: (entry: SemanticEntry) => SemanticEntry;
  actionCandidates: (snapshot: SemanticSnapshot, reason?: Confirmation, proposalTitle?: string) => RecallCandidate[];
};
type StoredRound = RoundRecord & { title: string; modelId?: string };
type Support = { feedback_id: string; feedback_version: number };
const exact = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const now = () => new Date().toISOString();
const fail = (message: string, status = 400): never => { throw new SemanticError(message, status); };
const stale = (message: string, latest: Feedback | ExperienceDraft | ActionRecord): never => { throw new SemanticError(message, 409, latest); };
const note = (value: unknown, max = 1200) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const dateRange = (value: DateRange) => Boolean(value && isDate(value.start) && isDate(value.end) && dateCount(value) >= 1 && dateCount(value) <= 366);
const isEvidence = (call: Call) => call.id && ['query_metrics', 'query_breakdown'].includes(call.tool) && (call.status === 'ok' || call.status === 'missing');

function toolSummary(call: Call) {
  if (call.tool === 'query_workbook') return `附件查询 · ${call.input.file} · ${call.input.sheet} · ${JSON.stringify(call.output).slice(0, 360)}`;
  const data = call.output as { current?: unknown; previous?: unknown; rows?: { label: string; current: number; previous: number }[] } | undefined;
  if (call.tool === 'query_metrics') return '两期汇总' + (data?.current ? ` ${JSON.stringify({ 本期: data.current, 对比期: data.previous })}` : '');
  const dimension = call.input.dimension as keyof typeof dimensions;
  return `${dimensions[dimension] ?? '分项'}明细${data?.rows?.length ? ' · ' + data.rows.slice(0, 4).map((row) => `${row.label} ${row.previous ?? '—'} → ${row.current ?? '—'}`).join('、') : ''}`;
}

export function createEvolution(db: DatabaseSync, deps: Dependencies) {
  const one = <T,>(sql: string, ...args: (string | number)[]) => {
    const row = db.prepare(sql).get(...args);
    return typeof row?.value === 'string' ? JSON.parse(row.value) as T : undefined;
  };
  const many = <T,>(sql: string, ...args: string[]) => db.prepare(sql).all(...args).map((row) => JSON.parse(String(row.value)) as T);
  const lookupRound = (id: string) => one<StoredRound>('SELECT value FROM evolution_rounds WHERE id = ?', id);
  const lookupFeedback = (id: string) => one<Feedback>('SELECT value FROM evolution_feedback WHERE id = ?', id);
  const lookupDraft = (id: string) => one<ExperienceDraft>('SELECT value FROM evolution_drafts WHERE id = ?', id);
  const draftForFeedback = (id: string, version: number) => one<ExperienceDraft>('SELECT value FROM evolution_drafts WHERE feedback_id = ? AND feedback_version = ?', id, version);
  const actionsFor = (id: string) => many<ActionRecord>('SELECT value FROM evolution_actions WHERE round_id = ? ORDER BY ordinal', id);
  const draftsFor = (storeId: string) => many<ExperienceDraft>('SELECT value FROM evolution_drafts WHERE store_id = ?', storeId);
  const memoryUses = (storeId: string, id: string) => {
    if (!deps.entries(storeId).some((entry) => entry.id === id)) fail('找不到该经验。', 404);
    return many<ExperienceUse>('SELECT value FROM evolution_uses WHERE memory_id = ?', id);
  };
  const draftEntry = (draft: ExperienceDraft): SemanticEntry => ({ ...draft.entry, draftState: draft.status === 'review' ? 'review' : 'pending' });
  const visibleDrafts = (storeId: string) => draftsFor(storeId).filter(({ status }) => status !== 'published').map(draftEntry);

  function request<T>(id: string, body: object, write: () => T) {
    if (typeof id !== 'string' || !id || id.length > 100) fail('请求标识无效。');
    return deps.transaction(() => {
      const signature = JSON.stringify(body);
      const saved = db.prepare('SELECT signature, value FROM evolution_requests WHERE id = ?').get(id);
      if (saved) {
        if (saved.signature !== signature) fail('该请求标识已用于其他修改。', 409);
        return JSON.parse(String(saved.value)) as T;
      }
      const result = write();
      db.prepare('INSERT INTO evolution_requests VALUES (?, ?, ?)').run(id, signature, JSON.stringify(result));
      return result;
    });
  }

  function requireRound(taskId: string, roundId: string): StoredRound {
    const round = lookupRound(roundId);
    return round && round.taskId === taskId ? round : fail('本轮没有可核验的本机证据。', 404);
  }
  function recordUses(taskId: string, roundId: string, contextId: string, stage: ExperienceUse['stage'], relatedId: string, entries: RecallCandidate[]) {
    return entries.map((item) => {
      const id = `${roundId}:${stage}:${relatedId}:${item.entry.id}`;
      const previous = one<ExperienceUse>('SELECT value FROM evolution_uses WHERE id = ?', id);
      if (previous) return previous;
      const use = { ...item, id, taskId, roundId, contextId, stage, relatedId };
      db.prepare('INSERT INTO evolution_uses VALUES (?, ?, ?, ?)').run(id, roundId, item.entry.id, JSON.stringify(use));
      return use;
    });
  }
  function trackCall(taskId: string, roundId: string, call: Call, registeredSnapshot?: SemanticSnapshot) {
    if (!roundId || call.tool !== 'query_breakdown' || !call.id || call.retryOf || typeof call.input.semanticContextId !== 'string') return call;
    const snapshot = registeredSnapshot?.id === call.input.semanticContextId ? registeredSnapshot : deps.getSnapshot(call.input.semanticContextId);
    if (!snapshot?.diagnosisRecall?.length || !call.recallChecked) return call;
    const recalls = snapshot.diagnosisRecall.map((item): RecallCandidate => {
      if (item.status !== 'matched') return item;
      if (item.entry.id !== call.experience?.id) return { ...item, status: 'matched', reason: '符合范围，本轮选择了优先级更高的经验。' };
      if (call.status !== 'ok') return { ...item, status: 'skipped', reason: '查询未取得可用明细。' };
      const already = call.requested?.dimension === call.input.dimension;
      return { ...item, status: 'adopted', reason: already ? '已参考，执行顺序一致。' : `首个分项从${dimensions[call.requested?.dimension as keyof typeof dimensions] ?? '原计划'}改为${dimensions[call.input.dimension as keyof typeof dimensions]}。` };
    });
    return { ...call, uses: recordUses(taskId, roundId, snapshot.id, 'diagnosis', call.id, recalls) };
  }
  function trackAttachmentExperience(taskId: string, roundId: string, contextId: string, callId: string, candidates: RecallCandidate[]) {
    return (['diagnosis', 'action'] as const).flatMap((stage) =>
      recordUses(taskId, roundId, contextId, stage, callId, candidates.filter(({ entry }) => entry.kind === stage)));
  }
  function updateAction(action: ActionRecord) {
    const value = JSON.stringify(action);
    db.prepare('UPDATE evolution_actions SET value = ? WHERE id = ?').run(value, action.id);
    db.prepare('INSERT INTO evolution_action_revisions VALUES (?, ?, ?)').run(action.id, action.version, value);
    return action;
  }
  function actionContext(report: Report) {
    const { insight: { series }, context } = report;
    if (report.detailStatus !== 'ok' || !['time_slot', 'channel'].includes(report.dimension) || !series || series.current >= series.previous) return;
    const filters: Context['filters'] = { ...context.filters };
    if (report.dimension === 'time_slot' && !filters.timeRange && !filters.timeSlot) {
      const labels = { morning: '上午', midday: '午间', afternoon: '下午', evening: '晚间' };
      filters.timeSlot = (Object.keys(slotBounds) as (keyof typeof slotBounds)[])
        .find((slot) => series.label.startsWith(context.rules?.slots[slot]?.label ?? labels[slot])) ?? '';
    }
    if (report.dimension === 'channel' && !filters.channel) filters.channel = series.label.replace(/订单量$/, '');
    return { ...context, filters };
  }
  function actionStrategy(report: Report, reason?: Confirmation) {
    const scoped = reason && actionContext(report);
    const context = scoped || report.context;
    const verified = scoped ? reason : undefined;
    const snapshot = report.semantics;
    const decision = actionDecision({ ...report, context }, verified, snapshot && (verified || report.proposedAction)
      ? deps.actionCandidates({ ...snapshot, context }, verified, report.proposedAction?.title) : []);
    return { context, decision };
  }
  function createAction(round: StoredRound, reason?: Confirmation) {
    const { context, decision } = actionStrategy(round.report, reason);
    const previous = actionsFor(round.roundId).at(-1);
    if (previous && exact(previous.decision, decision) && exact(previous.context, context)) return previous;
    const ordinal = actionsFor(round.roundId).length + 1;
    const id = `${round.roundId}-action-${ordinal}`;
    const action: ActionRecord = { id, version: 1, plan: decision.actual, decision, context, ...(round.report.workbookAnalysis ? { source: 'workbook' } : {}) };
    db.prepare('INSERT INTO evolution_actions VALUES (?, ?, ?, ?)').run(id, round.roundId, ordinal, JSON.stringify(action));
    db.prepare('INSERT INTO evolution_action_revisions VALUES (?, ?, ?)').run(id, action.version, JSON.stringify(action));
    recordUses(round.taskId, round.roundId, round.context.semanticContextId!, 'action', id, decision.candidates);
    return action;
  }
  function registerRound(taskId: string, roundId: string, title: string, report: Report, reason?: Confirmation, modelId?: string) {
    if (!roundId || !report.semantics?.id || !report.context.semanticContextId) return;
    return deps.transaction(() => {
      const existing = lookupRound(roundId);
      if (existing) {
        if (existing.taskId !== taskId) fail('分析轮次已被其他任务使用。', 409);
        return;
      }
      const calls = report.calls.filter((call) => report.workbookAnalysis ? call.tool === 'query_workbook' && call.status === 'ok'
        : call.input.semanticContextId === report.context.semanticContextId && (isEvidence(call) || call.status === 'error'))
        .map((call) => {
          if (report.workbookAnalysis) return { ...call, output: { excerpt: JSON.stringify(call.output ?? {}).slice(0, 1200) } };
          const { daily: _daily, rows, ...output } = (call.output ?? {}) as Record<string, unknown>;
          return { ...call, output: { ...output, ...(Array.isArray(rows) ? { rows: rows.slice(0, 40) } : {}) } };
        });
      const { daily, ...summary } = report.summary;
      const round: StoredRound = { taskId, roundId, title: note(title, 150) || '分析任务', context: report.context, finding: report.insight,
        modelId, report: { ...report, summary: { ...summary, daily: report.detailStatus === 'error' ? daily : { current: [], previous: [] } }, calls } };
      db.prepare('INSERT INTO evolution_rounds VALUES (?, ?, ?)').run(roundId, taskId, JSON.stringify(round));
      if (report.detailStatus !== 'error' && !report.diagnosisOnly) createAction(round, reason);
    });
  }
  function retryReport(taskId: string, roundId: string, datasetId: string) {
    const round = requireRound(taskId, roundId);
    if (round.context.datasetId !== datasetId || round.report.detailStatus !== 'error') fail('找不到同一数据版本中可重试的调用。');
    return round.report;
  }
  function actionForRound(taskId: string, roundId: string) {
    return lookupRound(roundId)?.taskId === taskId ? actionsFor(roundId).at(-1) : undefined;
  }
  function roundData(taskId: string, roundId: string, storeId?: string): RoundEvolution | undefined {
    const stored = lookupRound(roundId);
    if (!stored || stored.taskId !== taskId || (storeId !== undefined && stored.context.storeId !== storeId) || !deps.getStore(stored.context.storeId)) return;
    const { report, title: _title, ...round } = stored;
    const feedback = many<Feedback>('SELECT value FROM evolution_feedback WHERE round_id = ?', roundId);
    return { round, evidence: report.calls.filter(isEvidence).map((call) => ({ id: call.id!, summary: toolSummary(call) })), feedback,
      drafts: draftsFor(round.context.storeId).filter((item) => feedback.some(({ id }) => item.feedbackId === id)),
      uses: many<ExperienceUse>('SELECT value FROM evolution_uses WHERE round_id = ?', roundId), actions: actionsFor(roundId).map((action) => ({
        ...action, reviews: many<ActionRecord>('SELECT value FROM evolution_action_revisions WHERE id = ? ORDER BY version DESC', action.id)
          .flatMap((item) => item.review && item.review.version === item.version ? [item.review] : []),
      })) };
  }
  function feedbackHistory(storeId: string, id: string) {
    if (lookupFeedback(id)?.storeId !== storeId) fail('找不到该反馈。', 404);
    return many<Feedback>('SELECT value FROM evolution_feedback_versions WHERE id = ? ORDER BY version DESC', id);
  }

  function actionTarget(roundId: string, id: string): ActionRecord {
    return actionsFor(roundId).find((item) => item.id === id) ?? fail('找不到本轮对应的行动版本。', 404);
  }
  function cleanFeedback(round: StoredRound, targetId: string, content: FeedbackContent, fromProgress: boolean): { content: FeedbackContent; evidence: string[] } {
    if (!content || !['diagnosis', 'action'].includes(content.kind)) fail('反馈类型无效。');
    if (content.kind === 'diagnosis' && targetId !== round.roundId) fail('诊断反馈需对应本轮结论。');
    if (content.kind === 'action') actionTarget(round.roundId, targetId);
    if (content.verdict === 'withdrawn') return { content: { kind: content.kind, verdict: 'withdrawn' }, evidence: [] };
    if (content.kind === 'action') {
      const action = actionTarget(round.roundId, targetId);
      const review = action.review;
      const ownerConfirmed = content.verdict === 'owner-confirmed';
      if (ownerConfirmed) {
        if (!fromProgress || !action.progressId || action.progressDeletedAt || action.status !== 'done' || !action.executedOn) {
          return fail('请在进度监控确认已执行方案的效果。', 409);
        }
      } else {
        if (!['met', 'unmet', 'insufficient'].includes(content.verdict)) fail('请选择行动效果。');
        if (!review || action.status !== 'done' || review.version !== content.reviewVersion) return fail('请使用该行动当前的回看结果。', 409);
        if (content.verdict !== 'insufficient' && content.verdict !== review.evaluation) fail('反馈判定与回看目标不一致，请核对数据或选择数据不足。');
      }
      const ownerNote = note(content.note);
      return { content: { ...content, note: ownerNote }, evidence: [
        ...(ownerConfirmed ? ['效果来源 · 店主确认有效' + (review ? '' : ' · 暂无指标回看')] : []),
        ...(action.progressId ? ['原分析 · ' + round.title + ' · ' + round.finding.title + '。' + round.finding.body,
          ...round.report.calls.filter((call) => isEvidence(call) || round.report.workbookAnalysis && call.tool === 'query_workbook').slice(-3).map(toolSummary)] : []),
        `执行 ${action.executedOn} · ${action.plan.title}`,
        ...(review ? [`回看 ${review.metricVersion} · ${JSON.stringify({ metric: review.metric, baseline: review.baseline, observation: review.observation, target: review.target, direction: review.direction, side: review.side, evaluation: review.evaluation }).slice(0, 1700)}`] : []),
        ...(ownerNote ? [`店主反馈 · ${ownerNote}`] : []),
      ] };
    }
    if (!['accurate', 'corrected', 'unverified'].includes(content.verdict) || !content.owner) fail('请选择诊断判定。');
    const fact = note(content.owner.fact);
    const basis = note(content.owner.basis);
    const verified = content.verdict !== 'unverified';
    if (!fact || (verified && !basis)) fail('请填写实际发生的情况和核实依据。');
    const calls = round.report.calls.filter(isEvidence);
    if (!Array.isArray(content.evidenceIds)) fail('工具证据无效。');
    const ids = [...new Set(content.evidenceIds)].sort();
    if (ids.some((id) => !calls.some((call) => call.id === id))) fail('只能引用本轮同一查询范围的工具结果。');
    const dimension = content.dimension;
    if (verified && (!isComparable(round.report.summary) || !dimension || !round.report.semantics?.available.includes(dimension))) fail('请从当轮数据可查询的维度中选择，并先取得可比的两期汇总。');
    const event = content.owner.event;
    if (event && (!verified || !dateRange(event.period) || !(minuteOf(event.startTime) < minuteOf(event.endTime)) || !note(event.channel, 120))) fail('临时经营事件需要日期、时段和渠道。');
    const owner = { fact, basis, ...(event ? { event: { period: event.period, startTime: event.startTime, endTime: event.endTime, channel: note(event.channel, 120) } } : {}) };
    return { content: { kind: 'diagnosis', verdict: content.verdict, owner, evidenceIds: ids, dimension: verified ? dimension : undefined },
      evidence: [`店主${verified ? '核实' : '待跟进'} · ${fact}`, ...(basis ? [`店主提供的依据 · ${basis}`] : []),
        ...(owner.event ? [`临时事件 · ${owner.event.period.start} 至 ${owner.event.period.end} · ${owner.event.startTime}–${owner.event.endTime} · ${owner.event.channel}`] : []),
        ...calls.filter((call) => ids.includes(call.id!)).map(toolSummary)] };
  }
  const supportFor = (entry: SemanticEntry) => db.prepare('SELECT feedback_id, feedback_version FROM evolution_support WHERE memory_id = ? AND memory_version = ?').all(entry.id, entry.version) as Support[];
  const validSupport = ({ feedback_id, feedback_version }: Support) => lookupFeedback(feedback_id)?.version === feedback_version;
  const linkSupport = (entry: SemanticEntry, support: Support[]) => {
    for (const item of support) db.prepare('INSERT OR IGNORE INTO evolution_support VALUES (?, ?, ?, ?)').run(entry.id, entry.version, item.feedback_id, item.feedback_version);
  };
  function invalidate(feedback: Feedback) {
    db.prepare("UPDATE evolution_drafts SET value = json_set(value, '$.status', 'review', '$.version', json_extract(value, '$.version') + 1, '$.entry.version', json_extract(value, '$.entry.version') + 1) WHERE feedback_id = ? AND json_extract(value, '$.status') = 'pending'").run(feedback.id);
    for (const entry of deps.entries(feedback.storeId)) {
      const support = supportFor(entry);
      if (!support.some((item) => item.feedback_id === feedback.id)) continue;
      const valid = support.filter(validSupport);
      const primary = valid[0] && lookupFeedback(valid[0].feedback_id);
      const source = primary ? provenance(primary) : entry.source;
      const next = deps.writeEntry({ ...entry, status: valid.length ? entry.status : 'disabled', version: entry.version + 1, updatedAt: now(), source });
      linkSupport(next, valid.length ? valid : support);
    }
  }
  function saveFeedback(body: FeedbackRequest, fromProgress = false) {
    return request(body.requestId, body, () => {
      const round = requireRound(body.taskId, body.roundId);
      const store = deps.getStore(round.context.storeId) ?? fail('找不到本轮门店。');
      const data = cleanFeedback(round, body.targetId, body.content, fromProgress);
      const current = one<Feedback>('SELECT value FROM evolution_feedback WHERE round_id = ? AND target_id = ? AND kind = ?', body.roundId, body.targetId, data.content.kind);
      if (current && exact(current.content, data.content)) return current;
      if ((current?.version ?? 0) !== body.expectedVersion) {
        if (current) stale('已有较新的反馈，请核对当前内容。', current);
        fail('反馈版本无效。', 409);
      }
      const item: Feedback = { ...data, id: current?.id ?? randomUUID(), version: (current?.version ?? 0) + 1, taskId: round.taskId, roundId: round.roundId,
        storeId: store.id, scope: store.scope, targetId: body.targetId, updatedAt: now() };
      db.prepare('INSERT INTO evolution_feedback VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value')
        .run(item.id, item.roundId, item.targetId, item.content.kind, JSON.stringify(item));
      db.prepare('INSERT INTO evolution_feedback_versions VALUES (?, ?, ?)').run(item.id, item.version, JSON.stringify(item));
      if (current) invalidate(current);
      return item;
    });
  }
  function provenance(feedback: Feedback) {
    const round = requireRound(feedback.taskId, feedback.roundId);
    const action = feedback.content.kind === 'action' ? actionTarget(round.roundId, feedback.targetId) : undefined;
    return { taskId: feedback.taskId, roundId: feedback.roundId, datasetId: round.context.datasetId, title: round.title,
      progressId: action?.progressId, actionId: action?.id,
      evidence: feedback.evidence, feedbackId: feedback.id, feedbackVersion: feedback.version };
  }
  function draftSeed(id: string, version: number) {
    const feedback = lookupFeedback(id);
    if (!feedback || feedback.version !== version) return fail('该反馈已有更新，请从新版本生成草稿。', 409);
    const existing = draftForFeedback(id, version);
    const round = requireRound(feedback.taskId, feedback.roundId);
    const { content } = feedback;
    const context = round.context;
    const snapshot = round.report.semantics;
    const slot = context.filters.timeSlot;
    const time = context.filters.timeRange ?? (slot && slot !== 'other' ? context.rules?.slots[slot] ?? (context.rules?.ownerConfigured ? undefined : slotBounds[slot]) : undefined);
    const clock = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
    const common = { status: 'pending' as const, verified: true, metric: context.metric, channel: context.filters.channel || undefined,
      ...(time ? { startTime: clock(time.start), endTime: clock(time.end) } : {}) };
    let seed: EntryInput;
    if (content.kind === 'diagnosis' && (content.verdict === 'accurate' || content.verdict === 'corrected') && content.dimension) {
      const value = percentChange(round.report.summary.current[context.metric], round.report.summary.previous[context.metric]);
      if (value === null || value === 0) return fail('本轮指标没有可匹配的变化方向。');
      seed = { ...common, kind: 'diagnosis', direction: value < 0 ? 'down' : 'up', dimension: content.dimension,
        positive: content.verdict === 'accurate', title: `先核对${dimensions[content.dimension]}明细`,
        description: `遇到相似的${metrics[context.metric]}${value < 0 ? '下滑' : '上升'}，先比较各${dimensions[content.dimension]}两期数据，再核实变化集中的分项。` };
    } else if (content.kind === 'action' && (content.verdict === 'met' || content.verdict === 'unmet' || content.verdict === 'owner-confirmed')) {
      const action = actionTarget(round.roundId, feedback.targetId);
      const review = action.review;
      if ((!action.decision.reason && !action.progressId) || action.status !== 'done') return fail('行动经验需要确认执行。');
      let effects = '';
      if (content.verdict !== 'owner-confirmed') {
        if (!review || review.version !== content.reviewVersion || review.evaluation !== content.verdict) return fail('行动经验需要当前可比回看证据。');
        const { baseline, observation, target, side } = review;
        effects = ` 回看从 ${baseline.value} 变为 ${observation.value}（目标 ${target}）${side.map((item) => `，${item.name} ${item.actual}`).join('')}。`;
      }
      // A timed action only applies to the window in which it was actually tried.
      const actionSlot = action.context.filters.timeSlot;
      const actionTime = action.context.filters.timeRange ?? (actionSlot && actionSlot !== 'other' ? action.context.rules?.slots[actionSlot] ?? slotBounds[actionSlot] : undefined);
      seed = { ...common, channel: action.context.filters.channel || undefined, ...(actionTime ? { startTime: clock(actionTime.start), endTime: clock(actionTime.end) } : {}), kind: 'action', target: action.decision.reason === 'stockout' ? '提前售罄' : action.decision.reason === 'stock-ok' ? '库存正常' : '同类方案已确认有效',
        positive: content.verdict !== 'unmet', alias: action.plan.title, actionKey: action.plan.title,
        constraints: snapshot?.entries.filter(({ entry }) => entry.kind === 'constraint').map(({ entry }) => entry.title),
        title: `${action.plan.title} · ${content.verdict === 'owner-confirmed' ? '店主确认有效' : content.verdict === 'met' ? '达预期' : '未达预期'}`,
        description: action.plan.detail + effects };
    } else return fail('反馈仍待核实或数据不足，暂不能生成经验。');
    return { seed, feedback, existing };
  }
  function generateDraft(started: ReturnType<typeof draftSeed>, method: ExperienceDraft['method'], suggested?: Partial<EntryInput>) {
    return deps.transaction(() => {
      const { seed, feedback } = started;
      const existing = draftForFeedback(feedback.id, feedback.version);
      if (existing) return existing;
      const fields = suggested ? { title: suggested.title ?? seed.title, description: suggested.description ?? seed.description, exception: suggested.exception } : {};
      const input = deps.cleanEntry({ ...seed, ...fields });
      const id = randomUUID();
      const entry: SemanticEntry = { ...input, id, version: 1, storeId: feedback.storeId, source: provenance(feedback), origin: 'task', updatedAt: now() };
      const draft: ExperienceDraft = { id, entry, version: 1, feedbackId: feedback.id, feedbackVersion: feedback.version, method,
        status: lookupFeedback(feedback.id)?.version === feedback.version ? 'pending' : 'review' };
      writeDraft(draft);
      return draft;
    });
  }
  function writeDraft(draft: ExperienceDraft) {
    db.prepare('INSERT INTO evolution_drafts VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value')
      .run(draft.id, draft.entry.storeId, draft.feedbackId, draft.feedbackVersion, JSON.stringify(draft));
    return draft;
  }
  function manageExperience(body: ExperienceChange) {
    return request(body.requestId, body, () => {
      const draft = lookupDraft(body.id);
      const current = draft?.status === 'published' ? undefined
        : draft ? draftEntry(draft) : deps.entries(body.storeId).find((entry) => entry.id === body.id);
      if (!current || current.storeId !== body.storeId || !experienceKinds.includes(current.kind)) return fail('找不到该门店的经验。', 404);
      if (current.version !== body.expectedVersion) throw new SemanticError('经验已有更新，请核对后重试。', 409, current);
      const updated = { ...current, version: current.version + 1, updatedAt: now() };
      switch (body.operation) {
        case 'delete':
          if (current.deletedAt) return current;
          updated.deletedAt = updated.updatedAt;
          if (updated.status === 'enabled') updated.status = 'disabled';
          break;
        case 'restore':
          if (!current.deletedAt) return fail('只能恢复已删除的经验。', 409);
          delete updated.deletedAt;
          break;
        case 'reject':
          if (current.deletedAt || current.rejectedAt || current.status !== 'pending') return fail('只有待审核的经验可以驳回。', 409);
          updated.rejectedAt = updated.updatedAt;
          break;
        case 'reopen':
          if (current.deletedAt || !current.rejectedAt) return fail('只有已驳回的经验可以重新审核。', 409);
          delete updated.rejectedAt;
          break;
        default:
          return fail('经验操作无效。');
      }
      if (draft) {
        const { draftState: _draftState, ...entry } = updated;
        return draftEntry(writeDraft({ ...draft, entry, version: entry.version }));
      }
      const saved = deps.writeEntry(updated);
      preserveSupport(current, saved);
      return saved;
    });
  }
  const conditions = (item: EntryInput) => JSON.stringify([item.kind, item.metric, normalizeTerm(item.target ?? ''), item.direction,
    normalizeTerm(item.channel ?? ''), item.start, item.end, item.startTime, item.endTime, normalizeTerm(item.exception ?? ''), item.constraints?.map(normalizeTerm).sort() ?? []]);
  const methodKey = (item: EntryInput) => JSON.stringify([item.dimension, normalizeTerm(item.alias ?? ''), !!item.positive]);
  const actionMethod = (item: EntryInput) => normalizeTerm(item.description.split(' 回看从 ')[0]);
  function saveDraft(body: DraftSave) {
    return request(body.requestId, body, () => {
      const draft = lookupDraft(body.draftId);
      if (!draft || draft.entry.storeId !== body.storeId) return fail('找不到该经验草稿。', 404);
      if (draft.entry.deletedAt || draft.entry.rejectedAt) return fail('请先从经验库恢复或重新审核该草稿。', 409);
      if (draft.version !== body.expectedVersion) stale('草稿已有新版，请重新打开核对。', draft);
      const feedback = lookupFeedback(draft.feedbackId);
      if (draft.status !== 'pending' || !feedback || feedback.version !== draft.feedbackVersion) return fail('该草稿对应的反馈已更新，需基于当前反馈重新生成。', 409);
      const { seed } = draftSeed(feedback.id, feedback.version);
      const input = deps.cleanEntry({ ...body.input, kind: seed.kind, metric: seed.metric, direction: seed.direction, target: seed.target,
        positive: seed.positive, actionKey: seed.actionKey, verified: true });
      if (input.kind === 'diagnosis' && !requireRound(feedback.taskId, feedback.roundId).report.semantics?.available.includes(input.dimension!)) fail('来源轮次缺少验证该维度所需的字段。');
      const version = draft.version + 1;
      const edited = { ...input, id: draft.id, version, storeId: draft.entry.storeId, source: draft.entry.source, origin: draft.entry.origin, updatedAt: now() };
      if (input.status === 'pending') return writeDraft({ ...draft, version, entry: edited });
      if (input.status !== 'enabled') fail('请保存草稿或确认启用。');
      const items = deps.entries(body.storeId).filter((entry) => entry.kind === input.kind && ['enabled', 'disabled'].includes(experienceStatus(entry)));
      const equivalent = (entry: EntryInput) => methodKey(entry) === methodKey(input)
        && (!draft.entry.source?.progressId || actionMethod(entry) === actionMethod(input));
      const same = items.find((entry) => conditions(entry) === conditions(input) && equivalent(entry));
      const conflict = items.find((entry) => entry.status === 'enabled' && conditions(entry) === conditions(input) && !equivalent(entry));
      const explicit = body.merge ?? body.replace;
      const target = explicit ? items.find((entry) => entry.id === explicit.id && entry.version === explicit.version) : undefined;
      if (explicit && !target) return fail('待更新经验已变更，请核对其当前版本。', 409);
      if (body.merge && target?.id !== same?.id) return fail('只能为相同条件与做法补充证据。', 409);
      if (same && !target) throw new SemanticError(`已有相同经验「${same.title}」，可为它补充证据。`, 409, same);
      if (conflict && conflict.id !== target?.id) throw new SemanticError(`「${conflict.title}」在相同条件下有不同做法。请修订范围、停用旧条目或确认用新版替换。`, 409, conflict);
      const support = target && conditions(target) === conditions(input) && equivalent(target)
        ? supportFor(target).filter(validSupport) : [];
      const entry = deps.writeEntry({ ...(body.merge ? deps.cleanEntry(target!) : input), status: 'enabled', id: target?.id ?? randomUUID(),
        storeId: body.storeId, version: (target?.version ?? 0) + 1, updatedAt: now(), source: provenance(feedback), origin: 'task' });
      linkSupport(entry, [...support.filter((item) => item.feedback_id !== feedback.id), { feedback_id: feedback.id, feedback_version: feedback.version }]);
      return writeDraft({ ...draft, version, status: 'published', memoryId: entry.id, entry: edited });
    });
  }
  function preserveSupport(current: SemanticEntry, updated: SemanticEntry, restore?: SemanticEntry) {
    const source = restore ?? current;
    const support = supportFor(source);
    if (!support.length) return;
    if (updated.status === 'enabled' && !support.some(validSupport)) fail('该经验的原始反馈已变更。请从当前反馈生成草稿并重新确认。', 409);
    linkSupport(updated, support);
  }

  function setAction(body: { taskId: string; roundId: string; id: string; version: number; status: ActionRecord['status']; executedOn?: string }) {
    return deps.transaction(() => {
      requireRound(body.taskId, body.roundId);
      const action = actionTarget(body.roundId, body.id);
      if (!['planned', 'done', 'skipped'].includes(body.status ?? '') || (body.status === 'done' && !isDate(body.executedOn ?? ''))) fail('已执行的行动需要记录实际执行日期。');
      const executedOn = body.status === 'done' ? body.executedOn : undefined;
      if (action.status === body.status && action.executedOn === executedOn) return action;
      if (action.version !== body.version) stale('行动记录已更新，请核对后再修改。', action);
      if (action.progressId) fail('请在进度监控管理该执行记录。', 409);
      if (action.review) withdrawActionFeedback(body.roundId, action.id);
      return updateAction({ ...action, status: body.status, executedOn, version: action.version + 1, review: undefined });
    });
  }
  function chooseAction(taskId: string, roundId: string, reason: Confirmation) {
    return deps.transaction(() => {
      if (!['stockout', 'stock-ok'].includes(reason)) fail('核实原因无效。');
      const round = requireRound(taskId, roundId);
      if (round.report.diagnosisOnly || !actionContext(round.report)) return fail('该轮诊断没有可更新的行动建议。');
      return createAction(round, reason);
    });
  }
  function withdrawActionFeedback(roundId: string, id: string) {
    const feedback = one<Feedback>("SELECT value FROM evolution_feedback WHERE round_id = ? AND target_id = ? AND kind = 'action'", roundId, id);
    if (!feedback || feedback.content.verdict === 'withdrawn') return;
    const item: Feedback = { ...feedback, version: feedback.version + 1, content: { kind: 'action', verdict: 'withdrawn' }, evidence: [], updatedAt: now() };
    db.prepare('UPDATE evolution_feedback SET value = ? WHERE id = ?').run(JSON.stringify(item), item.id);
    db.prepare('INSERT INTO evolution_feedback_versions VALUES (?, ?, ?)').run(item.id, item.version, JSON.stringify(item));
    invalidate(feedback);
  }

  function reviewPlan(input: ReviewPlan): ReviewPlan {
    if (!input || !dateRange(input.baseline) || !dateRange(input.observation) || ![...metricKeys, 'bundle_share'].includes(input.metric)) fail('请选择有效的回看日期和指标。');
    const target = input.target;
    if (target !== undefined && (!Number.isFinite(target) || target < 0 || (input.metric === 'bundle_share' && target > 100))) fail('目标值超出可用范围。');
    if (input.direction !== undefined && input.direction !== 'min' && input.direction !== 'max') fail('请选择有效的目标方向。');
    if (!Array.isArray(input.side ?? []) || (input.side?.length ?? 0) > 5) fail('最多可记录五个副指标。');
    const side = (input.side ?? []).map((item) => {
      if (!note(item?.name, 80) || !['min', 'max'].includes(item.operator) || (item.target !== undefined && !Number.isFinite(item.target))) fail('请核对副指标的名称和目标。');
      return { name: note(item.name, 80), target: item.target, operator: item.operator };
    });
    if (new Set(side.map(({ name }) => normalizeTerm(name))).size !== side.length) fail('每个副指标需要不同的名称。');
    return { baseline: input.baseline, observation: input.observation, metric: input.metric, target, direction: input.direction, side };
  }
  function setReviewPlan(body: { taskId: string; roundId: string; id: string; version: number; input: ReviewPlan }) {
    return deps.transaction(() => {
      requireRound(body.taskId, body.roundId);
      const action = actionTarget(body.roundId, body.id);
      if (action.progressId) fail('请在进度监控管理该回看计划。', 409);
      const plan = reviewPlan(body.input);
      if (exact(plan, action.reviewPlan)) return action;
      if (action.version !== body.version) stale('行动记录已更新，请核对当前回看计划。', action);
      if (plan.target === undefined) fail('请先填写观察指标的目标值。');
      if (action.review) withdrawActionFeedback(body.roundId, action.id);
      return updateAction({ ...action, version: action.version + 1, reviewPlan: plan, review: undefined });
    });
  }

  function measureReview(round: RoundRecord, action: ActionRecord, input: ReviewInput, tracking = false): ReviewMeasurement {
    if (action.status !== 'done' || !action.executedOn) fail('请先记录实际执行日期。');
    const executedOn = action.executedOn!;
    const plan = reviewPlan(input);
    if (!tracking && action.reviewPlan && !exact(plan, action.reviewPlan)) fail('本行动已有约定的回看计划。修改后请先保存计划，再进行回看。');
    const side = (input.side ?? []).map((item) => {
      if (!Number.isFinite(item.actual) || (item.baseline !== undefined && !Number.isFinite(item.baseline))) fail('请核对副指标实测值和基线。');
      return { name: note(item.name, 80), baseline: item.baseline, target: item.target, actual: item.actual, operator: item.operator, source: 'owner' as const };
    });
    const context = action.context;
    const store = deps.getStore(context.storeId) ?? fail('找不到该行动对应的门店。');
    const gaps: string[] = [];
    function source(dataset: Dataset | undefined, isBaseline: boolean) {
      if (store.scope === 'demo') {
        if (dataset) fail('演示回看仅使用模拟订单。');
        return isBaseline ? demoDataset(context.datasetId.slice(5) as Parameters<typeof demoDataset>[0]) : demoReviewDataset(context);
      }
      if (!dataset || dataset.source?.kind !== 'import' || !Array.isArray(dataset.completeDates) || !Array.isArray(dataset.orders)) return fail('请选择已绑定门店的订单版本。');
      const binding = deps.getBinding(dataset.id);
      if (!binding || binding.storeId !== store.id || dataset.store?.id !== store.id) fail('回看订单必须属于同一经营门店。');
      if (dataset.source.timeZone && dataset.source.timeZone !== store.timeZone) fail('订单版本的本地时区与门店档案不一致。');
      if ((dataset.source.normalizationVersion ?? binding?.normalizationVersion) !== binding?.normalizationVersion) fail('订单版本的统计口径与本机登记不一致。');
      return dataset;
    }
    const datasets = [source(input.baselineDataset, true), source(input.observationDataset, false)] as const;
    if (datasets.every((dataset) => dataset.source.kind === 'import')
      && deps.getBinding(datasets[0].id)?.normalizationVersion !== deps.getBinding(datasets[1].id)?.normalizationVersion) gaps.push('两份订单的标准化口径不一致。');
    const originalBinding = deps.getBinding(context.datasetId);
    if (store.scope === 'business' && datasets.some((dataset) => deps.getBinding(dataset.id)?.normalizationVersion !== originalBinding?.normalizationVersion)) gaps.push('回看订单与行动当时的数据口径不同。');
    if (context.metricVersion !== round.report.semantics?.metricVersion) gaps.push('行动的指标口径无法核验。');
    if (dateCount(input.baseline) !== dateCount(input.observation)) gaps.push('基线和观察期的长度不同。');
    if (input.baseline.end >= executedOn || input.observation.start < executedOn) gaps.push('基线须在执行日前结束，观察期从执行日或之后开始。');
    const weekdays = (date: string) => new Date(date + 'T00:00:00Z').getUTCDay();
    if (weekdays(input.baseline.start) !== weekdays(input.observation.start) && dateCount(input.baseline) % 7 !== 0) gaps.push('两期包含的星期不同，营业日可比性不足。');
    const profiles = deps.entries(store.id).filter((item) => item.status === 'enabled' && !item.deletedAt);
    const schedule = (day: string) => profiles.filter((item) => item.kind === 'schedule' && dayApplies(item, day)).map((item) => [item.startTime, item.endTime, item.description]);
    const rules = (day: string) => profileRules(profiles, { start: day, end: day });
    const days = [...datesIn(input.baseline), ...datesIn(input.observation)];
    if (days.some((day) => !exact(schedule(day), schedule(days[0])) || !exact(rules(day), rules(days[0])))) gaps.push('回看期间的营业安排或渠道时段口径存在变化。');
    const measure = (dataset: Dataset, period: DateRange, label: string) => {
      const query: Context = { ...context, datasetId: dataset.id, current: period, previous: period };
      const summary = queryMetrics(dataset, query);
      let value: number | null;
      if (input.metric === 'bundle_share') {
        value = datasetOptions(dataset, query).dimensions.includes('product_mix') ? queryBreakdown(dataset, query, summary, 'product_mix')[0]?.currentShare ?? null : null;
      } else value = summary.current[input.metric];
      const missingDates = summary.daily.current.filter((day) => !day.complete).map((day) => day.date);
      if (missingDates.length) gaps.push(`${label}缺少 ${missingDates.join('、')} 的完整订单或筛选字段。`);
      if (value === null && !missingDates.length) gaps.push(`${label}缺少可计算的指标值。`);
      return { datasetId: dataset.id, label: store.scope === 'demo' ? '模拟订单' : sourceLabel(dataset), period, value, coverage: summary.coverage.current, missingDates };
    };
    const baseline = measure(datasets[0], input.baseline, '基线');
    const observation = measure(datasets[1], input.observation, '观察期');
    const target = plan.target ?? (tracking ? baseline.value ?? undefined : undefined);
    if (target === undefined) gaps.push('观察指标还没有目标值。');
    const direction = plan.direction === 'max' ? 'max' : undefined;
    const met = target !== undefined && observation.value !== null && (direction ? observation.value <= target : observation.value >= target)
      && side.every((item) => item.target === undefined || (item.operator === 'max' ? item.actual <= item.target : item.actual >= item.target));
    return { scope: store.scope, metricVersion: context.metricVersion ?? normalizationVersion, metric: input.metric, target, direction, side, filters: context.filters,
      baseline, observation, gaps, evaluation: gaps.length ? 'insufficient' : met ? 'met' : 'unmet' };
  }
  function sameActionReview(review: ActionReview, measurement: ReviewMeasurement) {
    return exact(review, { id: review.id, version: review.version, ...measurement });
  }
  function saveActionReview(action: ActionRecord, measurement: ReviewMeasurement) {
    if (action.review && sameActionReview(action.review, measurement)) return action;
    const version = action.version + 1;
    const review: ActionReview = { id: `${action.id}-review-${version}`, version, ...measurement };
    return updateAction({ ...action, version, review });
  }
  function reviewActionRecord(body: { taskId: string; roundId: string; id: string; version: number; input: ReviewInput }) {
    return deps.transaction(() => {
      const round = requireRound(body.taskId, body.roundId);
      const action = actionTarget(body.roundId, body.id);
      if (action.progressId) fail('请在进度监控查看该行动。', 409);
      const measurement = measureReview(round, action, body.input);
      if (action.review && sameActionReview(action.review, measurement)) return action;
      if (action.version !== body.version) stale('行动记录已更新，请核对后重新回看。', action);
      if (action.review) withdrawActionFeedback(body.roundId, action.id);
      return saveActionReview(action, measurement);
    });
  }
  function ratings(ids: string[]) {
    if (!Array.isArray(ids) || ids.length > 8 || ids.some((id) => typeof id !== 'string' || id.length > 300)) fail('使用记录无效。');
    return Object.fromEntries(ids.flatMap((id) => {
      const item = one<ExperienceUse>('SELECT value FROM evolution_uses WHERE id = ?', id);
      return item?.helpful === undefined ? [] : [[id, item.helpful]];
    }));
  }
  function rate(taskId: string, roundId: string, id: string, helpful: boolean) {
    if (typeof helpful !== 'boolean') fail('请选择是否有帮助。');
    const use = one<ExperienceUse>('SELECT value FROM evolution_uses WHERE id = ? AND round_id = ?', id, roundId);
    if (use?.taskId !== taskId || use.status !== 'adopted') return fail('找不到本轮已采用的经验。', 404);
    const updated = { ...use, helpful };
    db.prepare('UPDATE evolution_uses SET value = ? WHERE id = ?').run(JSON.stringify(updated), id);
    return updated;
  }
  const progress = createProgress(db, { transaction: deps.transaction, getStore: deps.getStore, getBinding: deps.getBinding,
    requireRound, actionTarget, updateAction, measureReview: (round, action, input) => measureReview(round, action, input, true), saveActionReview,
    actionFeedback: (roundId, id) => one<Feedback>("SELECT value FROM evolution_feedback WHERE round_id = ? AND target_id = ? AND kind = 'action'", roundId, id),
    saveFeedback: (body) => saveFeedback(body, true), draftForFeedback, draftSeed, generateDraft, saveDraft,
    insertAction: (roundId, action) => {
      db.prepare('INSERT INTO evolution_actions VALUES (?, ?, ?, ?)').run(action.id, roundId, actionsFor(roundId).length + 1, JSON.stringify(action));
      db.prepare('INSERT INTO evolution_action_revisions VALUES (?, ?, ?)').run(action.id, action.version, JSON.stringify(action));
    },
    findSame: (entry) => deps.entries(entry.storeId).find((item) => experienceStatus(item) === 'enabled'
      && conditions(item) === conditions(entry) && methodKey(item) === methodKey(entry)
      && actionMethod(item) === actionMethod(entry)),
  });
  return { progress, registerRound, trackCall, trackAttachmentExperience, roundData, retryReport, actionForRound, saveFeedback, feedbackHistory, draftSeed, generateDraft, saveDraft, visibleDrafts, manageExperience, preserveSupport, chooseAction, setAction, setReviewPlan, reviewActionRecord, rate, ratings, actionStrategy, memoryUses, lookupDraft };
}
