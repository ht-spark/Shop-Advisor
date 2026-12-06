import { useEffect, useState, type FormEvent } from 'react';
import { actionStatuses, demoReviewDataset } from './demo';
import { ExecutionButton } from './ActionProgressView';
import { dateCount, dimensions, formatMetric, formatMinuteRange, formatRange, metrics, shiftDate, slotLabel, type Dataset, type DateRange, type Dimension } from './orders';
import { canTrackAction, type ActionRecord, type ExperienceDraft, type ExperienceUse, type Feedback, type FeedbackContent, type ReviewInput, type RoundEvolution } from './evolution';
import { generateExperience, getRoundEvolution, getExperienceRating, planActionReview, rateExperience, reviewActionRecord, saveActionStatus, saveFeedback, SemanticRequestError } from './semanticsApi';
import type { SemanticSelection } from './SemanticsWorkspace';
import { showTrace, type AnalysisRound } from './analysisTrace';

const feedbackLabels = { accurate: '判断准确', corrected: '需要纠偏', unverified: '尚未核实', met: '达预期', unmet: '未达预期', insufficient: '数据不足', 'owner-confirmed': '店主确认有效', withdrawn: '已撤回' } as const;
const useLabels = { matched: '已匹配', adopted: '已采用', skipped: '已跳过' };
const draftLabels = { pending: '待审核', published: '已通过审核', review: '待复核' };
const reviewMetrics = { ...metrics, bundle_share: '组合订单占比' };
type ManualMetric = { id: string; name: string; baseline: string; actual: string; target: string; operator: 'max' | 'min' };
const blankSide = (): ManualMetric => ({ id: crypto.randomUUID(), name: '', baseline: '', actual: '', target: '', operator: 'max' });
const errorText = (reason: unknown) => reason instanceof Error ? reason.message : '保存失败，请重试。';

export function useRoundEvolution(storeId?: string, taskId?: string, roundId?: string) {
  const [value, setValue] = useState<{ storeId: string; roundId: string; data: RoundEvolution | null }>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const reload = () => setRefresh((previous) => previous + 1);
  useEffect(() => {
    if (!storeId || !taskId || !roundId) return;
    let active = true;
    setError('');
    void getRoundEvolution(storeId, taskId, roundId).then((data) => { if (active) setValue({ storeId, roundId, data }); })
      .catch((reason) => { if (active) setError(errorText(reason)); });
    return () => { active = false; };
  }, [storeId, taskId, roundId, refresh]);
  return { evolution: value?.storeId === storeId && value?.roundId === roundId ? value?.data : undefined, reload, error };
}

export function ExperienceUses({ items, open }: { items: ExperienceUse[]; open?: (selection: SemanticSelection) => void }) {
  const [feedback, setFeedback] = useState<Record<string, boolean>>({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState('');
  const availableIds = items.filter((item) => item.status === 'adopted' && item.helpful === undefined).map((item) => item.id).join('|');
  useEffect(() => {
    if (!availableIds) return;
    let active = true;
    const ids = availableIds.split('|');
    void getExperienceRating(ids).then((ratings) => {
      if (active) setFeedback((current) => ({ ...ratings, ...current }));
    }).catch(() => {});
    return () => { active = false; };
  }, [availableIds]);
  async function rate(use: ExperienceUse, helpful: boolean) {
    setSaving(use.id);
    setError('');
    try {
      await rateExperience(use, helpful);
      setFeedback((current) => ({ ...current, [use.id]: helpful }));
    } catch (reason) { setError(errorText(reason)); } finally { setSaving(''); }
  }
  if (items.length === 0) return null;
  return <div className="trace-experience">
    {items.map((use) => <div key={use.id} className="experience-use">
      <p><strong>{useLabels[use.status]}「{use.entry.title}」 · v{use.entry.version}</strong></p>
      <p>{use.reason}</p>
      <p>{use.entry.description}</p>
      {use.entry.exception && <p>例外 {use.entry.exception}</p>}
      {use.entry.source && <p>来源 {use.entry.source.title} · {use.entry.source.datasetId}</p>}
      {open && <button type="button" className="text-button" onClick={() => open({ tab: 'experience', entry: use.entry.id, taskId: use.taskId,
        storeId: use.entry.storeId, edit: true, scope: use.entry.source ? use.entry.source.datasetId.startsWith('demo-') ? 'demo' : 'business' : undefined })}>查看经验和来源</button>}
      {use.status === 'adopted' && <div className="chip-group" role="group" aria-label="这条经验对本轮是否有帮助">
        <button type="button" className="button button-outline" disabled={saving === use.id} aria-pressed={(feedback[use.id] ?? use.helpful) === true} onClick={() => void rate(use, true)}>有帮助</button>
        <button type="button" className="button button-outline" disabled={saving === use.id} aria-pressed={(feedback[use.id] ?? use.helpful) === false} onClick={() => void rate(use, false)}>帮助不大</button>
      </div>}
    </div>)}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}

export function FeedbackEditor({ evolution, action, dimensionsAvailable = [], modelId, changed, draftSaved, open }: {
  evolution: RoundEvolution; action?: ActionRecord; dimensionsAvailable?: Dimension[]; modelId?: string; changed: () => void;
  draftSaved: (draft: ExperienceDraft) => void; open: (selection: SemanticSelection) => void;
}) {
  const { round, evidence } = evolution;
  const kind = action ? 'action' : 'diagnosis';
  const targetId = action?.id ?? round.roundId;
  const stored = evolution.feedback.find((item) => item.targetId === targetId && item.content.kind === kind);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<Feedback>();
  const [generated, setGenerated] = useState<ExperienceDraft>();
  const [conflict, setConflict] = useState<Feedback>();
  const current = saved && (!stored || saved.version >= stored.version) ? saved : stored;
  const content = current?.content;
  const diagnostic = content?.kind === 'diagnosis' && content.verdict !== 'withdrawn' ? content : undefined;
  const actionFeedback = content?.kind === 'action' && content.verdict !== 'withdrawn' ? content : undefined;
  const draft = evolution.drafts.find((item) => item.feedbackId === current?.id && item.feedbackVersion === current.version)
    ?? (generated?.feedbackVersion === current?.version ? generated : undefined);
  const [verdict, setVerdict] = useState<FeedbackContent['verdict']>(diagnostic?.verdict ?? actionFeedback?.verdict ?? (action ? action.review?.evaluation ?? 'insufficient' : 'corrected'));
  const [fact, setFact] = useState(diagnostic?.owner.fact ?? '');
  const [basis, setBasis] = useState(diagnostic?.owner.basis ?? actionFeedback?.note ?? '');
  const [dimension, setDimension] = useState<Dimension>(diagnostic?.dimension ?? (dimensionsAvailable.includes('channel') ? 'channel' : dimensionsAvailable[0] ?? 'day'));
  const [selected, setSelected] = useState<string[]>(diagnostic?.evidenceIds ?? []);
  const [isEvent, setIsEvent] = useState(Boolean(diagnostic?.owner.event));
  const [event, setEvent] = useState(diagnostic?.owner.event ?? { period: round.context.previous, startTime: '', endTime: '', channel: round.context.filters.channel });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const verified = verdict === 'accurate' || verdict === 'corrected';
  const eligible = content && ['accurate', 'corrected', 'met', 'unmet'].includes(content.verdict);
  const canRecord = !action || !!action.review;

  function edit(value = current) {
    const entry = value?.content;
    if (entry?.kind === 'diagnosis' && entry.verdict !== 'withdrawn') {
      setVerdict(entry.verdict); setFact(entry.owner.fact); setBasis(entry.owner.basis);
      setSelected(entry.evidenceIds); setDimension(entry.dimension ?? dimension); setIsEvent(Boolean(entry.owner.event));
      if (entry.owner.event) setEvent(entry.owner.event);
    } else if (entry?.kind === 'action' && entry.verdict !== 'withdrawn') {
      setVerdict(entry.verdict); setBasis(entry.note);
    } else if (action) setVerdict(action.review?.evaluation ?? 'insufficient');
    setEditing(true);
  }
  async function persist(withdraw = false) {
    let input: FeedbackContent;
    if (withdraw) input = { kind, verdict: 'withdrawn' };
    else if (action?.review && (verdict === 'met' || verdict === 'unmet' || verdict === 'insufficient')) {
      input = { kind: 'action', verdict, note: basis, reviewVersion: action.review.version };
    } else if (!action && (verified || verdict === 'unverified')) {
      input = { kind: 'diagnosis', verdict, owner: { fact, basis, event: verified && isEvent ? event : undefined }, evidenceIds: selected, dimension };
    } else return;
    setBusy(true);
    setFailure('');
    try {
      setSaved(await saveFeedback({ taskId: round.taskId, roundId: round.roundId, targetId, content: input, expectedVersion: current?.version ?? 0, requestId: crypto.randomUUID() }));
      setEditing(false);
      changed();
    } catch (reason) {
      setFailure(errorText(reason));
      if (reason instanceof SemanticRequestError && reason.latest && 'content' in reason.latest) setConflict(reason.latest);
    } finally { setBusy(false); }
  }
  async function generate(manual = false) {
    if (!current) return;
    setBusy(true);
    setFailure('');
    try {
      const result = await generateExperience(current, modelId, manual);
      setGenerated(result);
      draftSaved(result);
      changed();
    } catch (reason) { setFailure(errorText(reason)); } finally { setBusy(false); }
  }
  return <div className="evolution-section">
    {!editing && canRecord && <button className="button button-outline" type="button" onClick={() => edit()}>{current && content?.verdict !== 'withdrawn' ? (action ? '修改效果反馈' : '修改诊断反馈') : action ? '记录行动效果' : '记录诊断反馈'}</button>}
    {current && <p className="semantic-meta">反馈 v{current.version} · {feedbackLabels[current.content.verdict]}
      {!editing && current.content.verdict !== 'withdrawn' && <button className="text-button evolution-inline" type="button" disabled={busy} onClick={() => { if (window.confirm('撤回后，仅靠这条反馈支撑的经验会暂停。确认撤回？')) void persist(true); }}>撤回反馈</button>}
    </p>}
    {editing && <form className="evolution-form" onSubmit={(e) => { e.preventDefault(); void persist(); }}>
      {action ? <p><strong>{action.plan.title}</strong> · 行动版本 {action.id.split('-').at(-1)}</p> : <>
        <p><strong>{round.finding.title}</strong> · {round.finding.body}</p>
        <p className="semantic-meta">本期 {formatRange(round.context.current, true)} · 对比 {formatRange(round.context.previous, true)} · {round.context.datasetId}</p>
      </>}
      <fieldset className="semantic-fields" disabled={busy}>
        <label className="field">判定<select value={verdict} onChange={(e) => setVerdict(e.target.value as FeedbackContent['verdict'])}>
          {(action ? [action.review?.evaluation === 'insufficient' ? null : action.review?.evaluation, 'insufficient'] : ['accurate', 'corrected', 'unverified']).filter(Boolean).map((key) => <option key={key} value={key!}>{feedbackLabels[key as keyof typeof feedbackLabels]}</option>)}
        </select></label>
        {!action && verified && <label className="field">下次优先查<select value={dimension} onChange={(e) => setDimension(e.target.value as Dimension)}>
          {dimensionsAvailable.map((key) => <option key={key} value={key}>{dimensions[key]}</option>)}
        </select></label>}
        {!action && <label className="field semantic-wide">{verified ? '已核实的情况' : '待跟进的问题'}<textarea rows={2} maxLength={1200} value={fact} required onChange={(e) => setFact(e.target.value)} /></label>}
        <label className="field semantic-wide">{action ? '补充说明' : '核实依据'}<textarea rows={2} maxLength={1200} value={basis} required={!action && verified} onChange={(e) => setBasis(e.target.value)} /></label>
        {!action && evidence.length > 0 && <div className="semantic-wide evolution-evidence">
          <p>引用本轮查数结果</p>
          {evidence.map(({ id, summary }) => <div key={id}>
            <label className="semantic-check"><input type="checkbox" checked={selected.includes(id)} onChange={(e) => setSelected(e.target.checked ? [...selected, id] : selected.filter((item) => item !== id))} />{summary}</label>
            <button type="button" className="text-button" onClick={() => showTrace(round.roundId, id)}>查看</button>
          </div>)}
        </div>}
        {!action && verified && <label className="semantic-check semantic-wide"><input type="checkbox" checked={isEvent} onChange={(e) => setIsEvent(e.target.checked)} />同时记录为已核实的临时事件</label>}
        {!action && verified && isEvent && <>
          <DateFields label="事件" period={event.period} setPeriod={(period) => setEvent({ ...event, period })} />
          <label className="field">开始时刻<input type="time" value={event.startTime} required onChange={(e) => setEvent({ ...event, startTime: e.target.value })} /></label>
          <label className="field">结束时刻<input type="time" value={event.endTime} required onChange={(e) => setEvent({ ...event, endTime: e.target.value })} /></label>
          <label className="field">影响渠道<input required value={event.channel} onChange={(e) => setEvent({ ...event, channel: e.target.value })} /></label>
        </>}
      </fieldset>
      <div className="chip-group"><button type="submit" className="button button-primary" disabled={busy}>保存反馈</button>
        <button type="button" className="button button-outline" disabled={busy} onClick={() => setEditing(false)}>取消</button></div>
    </form>}
    {failure && <p role="alert" className="form-error">{failure}</p>}
    {conflict && <p>当前反馈 v{conflict.version} · {feedbackLabels[conflict.content.verdict]} <button className="text-button" type="button" onClick={() => { setSaved(conflict); edit(conflict); setConflict(undefined); setFailure(''); }}>读取当前版本</button></p>}
    {!editing && eligible && !draft && <div className="chip-group">
      <button type="button" className="button button-primary" disabled={busy} onClick={() => void generate()}>{busy ? '正在生成…' : '生成经验草稿'}</button>
      {modelId && <button type="button" className="button button-outline" disabled={busy} onClick={() => void generate(true)}>用模板手工编辑</button>}
    </div>}
    {!editing && draft && <p className="semantic-notice">{draft.entry.deletedAt ? '已删除' : draft.entry.rejectedAt ? '已驳回' : draftLabels[draft.status]} · <button className="text-button"
      type="button" onClick={() => open({ tab: 'experience', entry: draft.memoryId ?? draft.id, taskId: round.taskId,
        storeId: draft.entry.storeId, scope: current?.scope, edit: true })}>{draft.status === 'pending' && !draft.entry.deletedAt && !draft.entry.rejectedAt ? '审核经验' : draft.entry.title}</button></p>}
  </div>;
}

function DateFields({ label, period, setPeriod }: { label: string; period: DateRange; setPeriod: (period: DateRange) => void }) {
  return <>{(['start', 'end'] as const).map((key) => <label className="field" key={key}>{label}{key === 'start' ? '开始' : '结束'}
    <input type="date" value={period[key]} required onChange={(e) => setPeriod({ ...period, [key]: e.target.value })} /></label>)}</>;
}

export function ActionExecution({ action, round, datasets, changed, tracked, importOrders }: {
  action: ActionRecord; round: RoundEvolution['round']; datasets: Dataset[]; changed: () => void; tracked: (action: ActionRecord) => void;
  importOrders?: (trigger: HTMLElement) => void;
}) {
  const demo = action.context.sourceKind === 'demo';
  const sample = demo ? demoReviewDataset(action.context) : undefined;
  const defaultDate = sample?.range.start ?? shiftDate(action.context.current.end, 1);
  const [date, setDate] = useState(action.executedOn ?? defaultDate);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [values, setValues] = useState(action);
  const current = action.version >= values.version ? action : values;
  const review = current.review;
  const previousReviews = (action.reviews ?? []).filter((item) => item.id !== review?.id);
  const [baseline, setBaseline] = useState(review?.baseline.period ?? action.reviewPlan?.baseline ?? { start: shiftDate(defaultDate, -7), end: shiftDate(defaultDate, -5) });
  const [observation, setObservation] = useState(review?.observation.period ?? action.reviewPlan?.observation ?? { start: defaultDate, end: shiftDate(defaultDate, 2) });
  const available = datasets.filter((dataset) => dataset.source.kind === 'import' && dataset.store.id === action.context.storeId);
  const [baselineId, setBaselineId] = useState(review?.baseline.datasetId ?? action.context.datasetId);
  const [observationId, setObservationId] = useState(review?.observation.datasetId ?? available.find((dataset) => dataset.range.end >= defaultDate)?.id ?? '');
  const [metric, setMetric] = useState<ReviewInput['metric']>(review?.metric ?? action.reviewPlan?.metric ?? (current.plan.watch.includes('组合') ? 'bundle_share' : 'orders'));
  const [target, setTarget] = useState(String(review?.target ?? action.reviewPlan?.target ?? ''));
  const [sideEntries, setSideEntries] = useState<ManualMetric[]>(() => review?.side.map((item) => ({
    id: crypto.randomUUID(), name: item.name, baseline: String(item.baseline ?? ''), actual: String(item.actual), target: String(item.target ?? ''), operator: item.operator,
  })) ?? action.reviewPlan?.side?.map((item) => ({ ...blankSide(), name: item.name, target: String(item.target ?? ''), operator: item.operator })) ?? []);
  function changeSide(id: string, change: Partial<ManualMetric>) {
    setSideEntries((items) => items.map((item) => item.id === id ? { ...item, ...change } : item));
  }
  const filters = action.context.filters;

  async function write(operation: () => Promise<ActionRecord>) {
    setBusy(true);
    setError('');
    try { const result = await operation(); setValues(result); tracked(result); changed(); return result; }
    catch (reason) { setError(errorText(reason)); changed(); }
    finally { setBusy(false); }
  }
  function saveStatus(status: ActionRecord['status']) {
    if (status === 'done' && (current.executedOn !== date || !current.review)) {
      const days = dateCount(observation);
      if (date && Number.isFinite(days) && !current.review && !current.reviewPlan) {
        setObservation({ start: date, end: shiftDate(date, days - 1) });
        setBaseline({ start: shiftDate(date, -7), end: shiftDate(date, days - 8) });
      }
    }
    void write(() => saveActionStatus(round.taskId, round.roundId, current, status, date));
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const plan = { baseline, observation, metric, target: target === '' ? undefined : Number(target),
      side: sideEntries.map(({ name, target, operator }) => ({ name, target: target === '' ? undefined : Number(target), operator })) };
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter?.value === 'plan' || current.status !== 'done') {
      const result = await write(() => planActionReview(round.taskId, round.roundId, current, plan));
      if (result) setOpen(false);
      return;
    }
    if (sideEntries.some(({ actual }) => actual === '')) { setError('请填写副指标实测值后再查询。'); return; }
    const side: ReviewInput['side'] = plan.side.map((item, index) => ({
      ...item, baseline: sideEntries[index].baseline === '' ? undefined : Number(sideEntries[index].baseline), actual: Number(sideEntries[index].actual),
    }));
    const result = await write(() => reviewActionRecord(round.taskId, round.roundId, current, { ...plan, side,
      baselineDataset: demo ? undefined : available.find(({ id }) => id === baselineId), observationDataset: demo ? undefined : available.find(({ id }) => id === observationId) }));
    if (result?.review) setOpen(false);
  }
  const formatValue = (value: number | null | undefined) => value == null ? '—' : review?.metric === 'bundle_share' ? `${Number(value.toFixed(1))}%` : formatMetric(review?.metric ?? 'orders', value, true);
  return <div className="evolution-section">
    <div className="chip-group" aria-label="行动执行状态" role="group">
      {(['planned', 'skipped'] as const).map((key) => <button key={key} className="button button-outline" type="button" aria-pressed={current.status === key} disabled={busy} onClick={() => saveStatus(key)}>{actionStatuses[key]}</button>)}
    </div>
    <form className="evolution-date" onSubmit={(e) => { e.preventDefault(); saveStatus('done'); }}>
      <label className="field">实际执行日期<input type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <button className="button button-outline" disabled={busy} type="submit">{current.status !== 'done' ? '标记已执行' : current.executedOn !== date ? '更新执行日期' : '已执行'}</button>
    </form>
    {current.status === 'done' && !review && <p className="semantic-meta">行动效果待验证</p>}
    {!review && current.reviewPlan?.target !== undefined && <p className="semantic-meta">已约定目标 {reviewMetrics[current.reviewPlan.metric]} ≥ {current.reviewPlan.target}</p>}
    <button className={current.status === 'done' ? 'button button-primary' : 'button button-outline'} type="button" onClick={() => setOpen(!open)}>{open ? '收起回看设置' :
      current.status !== 'done' ? '设置回看计划' : review ? '调整回看条件' : demo ? '回看模拟指标' : '回看效果'}</button>
      {open && <form className="evolution-form" onSubmit={(event) => void submit(event)}>
        <p className="semantic-meta">{demo ? '模拟订单 · ' : ''}{filters.channel || '全部渠道'} · {filters.timeRange ? formatMinuteRange(filters.timeRange) : filters.timeSlot ? slotLabel(filters.timeSlot, action.context.rules) : '全天'} · {action.context.metricVersion}</p>
        {current.status === 'done' && !demo && importOrders && <button className="text-button" type="button" onClick={(e) => importOrders(e.currentTarget)}>导入后续订单</button>}
        <fieldset className="semantic-fields" disabled={busy}>
          {current.status === 'done' && !demo && [['基线订单版本', baselineId, setBaselineId], ['观察期订单版本', observationId, setObservationId]].map(([label, value, setter]) => <label className="field" key={String(label)}>{String(label)}
            <select required value={String(value)} onChange={(e) => (setter as (id: string) => void)(e.target.value)}><option value="">选择同店订单</option>
              {available.map((dataset) => <option key={dataset.id} value={dataset.id}>{dataset.source.kind === 'import' && dataset.source.filename} · {formatRange(dataset.range, true)}</option>)}
            </select></label>)}
          <DateFields label="基线" period={baseline} setPeriod={setBaseline} />
          <DateFields label="观察期" period={observation} setPeriod={setObservation} />
          <label className="field">观察指标<select value={metric} onChange={(e) => setMetric(e.target.value as ReviewInput['metric'])}>
            {Object.entries(reviewMetrics).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
          <label className="field">观察期目标值（最低）<input type="number" min="0" max={metric === 'bundle_share' ? 100 : undefined} step="any" value={target} onChange={(e) => setTarget(e.target.value)} /></label>
          <details className="semantic-wide evolution-side" open={sideEntries.length ? true : undefined}><summary>补录副指标</summary>
            {sideEntries.map((item) => <div className="semantic-fields" key={item.id}>
              <label className="field">指标名称<input placeholder="如损耗（件）" value={item.name} required onChange={(e) => changeSide(item.id, { name: e.target.value })} /></label>
              <label className="field">基线<input type="number" step="any" value={item.baseline} onChange={(e) => changeSide(item.id, { baseline: e.target.value })} /></label>
              <label className="field">实测值<input type="number" step="any" value={item.actual} onChange={(e) => changeSide(item.id, { actual: e.target.value })} /></label>
              <label className="field">目标类型<select value={item.operator} onChange={(e) => changeSide(item.id, { operator: e.target.value as ManualMetric['operator'] })}><option value="max">上限</option><option value="min">下限</option></select></label>
              <label className="field">目标值<input type="number" step="any" value={item.target} onChange={(e) => changeSide(item.id, { target: e.target.value })} /></label>
              <button type="button" className="text-button" onClick={() => setSideEntries((items) => items.filter(({ id }) => id !== item.id))}>移除副指标</button>
            </div>)}
            <button type="button" className="text-button" disabled={sideEntries.length >= 5} onClick={() => setSideEntries((items) => [...items, blankSide()])}>添加副指标</button>
          </details>
        </fieldset>
        <div className="chip-group">
          {current.status === 'done' && <button className="button button-primary" type="submit" disabled={busy}>查询并比较</button>}
          <button className="button button-outline" type="submit" value="plan" disabled={busy} formNoValidate={current.status === 'done'}>保存回看计划</button>
        </div>
      </form>}
      {review && <div className="evolution-form">
        <p><strong>{review.scope === 'demo' ? '模拟回看 · ' : ''}{feedbackLabels[review.evaluation]}</strong> · {reviewMetrics[review.metric]}</p>
        <div className="table-scroll"><table className="result-table"><thead><tr><th>指标</th><th>基线</th><th>目标</th><th>实测</th></tr></thead><tbody>
          <tr><th scope="row">{reviewMetrics[review.metric]}</th><td>{formatValue(review.baseline.value)}</td><td>{formatValue(review.target)}</td><td>{formatValue(review.observation.value)}</td></tr>
          {review.side.map((item) => <tr key={item.name}><th scope="row">{item.name}（店主补录）</th><td>{item.baseline ?? '—'}</td><td>{item.target === undefined ? '—' : `${item.operator === 'max' ? '≤' : '≥'} ${item.target}`}</td><td>{item.actual}</td></tr>)}
        </tbody></table></div>
        <p className="semantic-meta">基线 {formatRange(review.baseline.period, true)} · {review.baseline.label} · 覆盖 {review.baseline.coverage.covered}/{review.baseline.coverage.total} 天</p>
        <p className="semantic-meta">观察期 {formatRange(review.observation.period, true)} · {review.observation.label} · 覆盖 {review.observation.coverage.covered}/{review.observation.coverage.total} 天</p>
        {review.gaps.map((gap) => <p key={gap}>{gap}</p>)}
        <p className="semantic-meta">店主确认效果后保存反馈。</p>
      </div>}
    {previousReviews.length > 0 && <details>
      <summary>历史回看</summary>
      {previousReviews.map((item) => <p key={item.id}>
        <button className="text-button" type="button" onClick={() => showTrace(round.roundId, item.id)}>{formatRange(item.observation.period, true)}</button> · {feedbackLabels[item.evaluation]} · {reviewMetrics[item.metric]} {item.observation.value ?? '—'}
      </p>)}
    </details>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}

export function evolutionActionUses(evolution: RoundEvolution, action: ActionRecord) {
  return evolution.uses.filter(({ stage, relatedId }) => stage === 'action' && relatedId === action.id);
}

export function RoundEvolutionDetails({ taskId, round, datasets, modelId, track, open, openProgress, importOrders }: {
  taskId: string; round: AnalysisRound; datasets: Dataset[]; modelId?: string; open: (selection: SemanticSelection) => void;
  track: (taskId: string, roundId: string, action?: ActionRecord, draft?: ExperienceDraft) => void;
  importOrders?: (trigger: HTMLElement) => void;
  openProgress: (id: string, actionId?: string) => void;
}) {
  const [shown, setShown] = useState(false);
  const { evolution, reload, error } = useRoundEvolution(round.context.storeId, shown ? taskId : undefined, shown ? round.id : undefined);
  const [selected, setSelected] = useState('');
  const action = evolution?.actions.find(({ id }) => id === selected) ?? evolution?.actions.at(-1);
  return <details className="evolution-history" onToggle={(event) => { if (event.currentTarget.open) setShown(true); }}>
    <summary>本轮反馈与行动记录</summary>
    {error && <p className="form-error" role="alert">{error} <button type="button" className="text-button" onClick={reload}>重试</button></p>}
    {shown && evolution === undefined && !error && <p role="status">正在读取本轮记录…</p>}
    {evolution && <>
      <FeedbackEditor evolution={evolution} dimensionsAvailable={round.available ?? []} modelId={modelId} changed={reload}
        draftSaved={(draft) => track(taskId, round.id, undefined, draft)} open={open} />
      {evolution.actions.length > 1 && <label className="field">行动版本<select value={action?.id ?? ''} onChange={(event) => setSelected(event.target.value)}>
        {evolution.actions.map((item, index) => <option key={item.id} value={item.id}>v{index + 1} · {item.plan.title}</option>)}</select></label>}
      {action && <div key={action.id} className="evolution-section" id={`analysis-action-${action.id}`}>
        <p><strong>{action.plan.title}</strong></p><p>{action.plan.detail}</p>
        <ExperienceUses items={evolutionActionUses(evolution, action)} open={open} />
        {canTrackAction(action) ? <ExecutionButton action={action} taskId={taskId} roundId={round.id} open={openProgress} saved={reload} /> : <>
          <ActionExecution action={action} round={evolution.round} datasets={datasets} changed={reload} tracked={(item) => track(taskId, round.id, item)} importOrders={importOrders} />
          <FeedbackEditor evolution={evolution} action={action} modelId={modelId} changed={reload}
            draftSaved={(draft) => track(taskId, round.id, undefined, draft)} open={open} />
        </>}
      </div>}
    </>}
  </details>;
}
