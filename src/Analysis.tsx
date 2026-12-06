import SemanticsWorkspace, { type SemanticSelection } from './SemanticsWorkspace';
import { AnalysisSemantics } from './AnalysisSemantics';
import ActionProgressView, { ExecutionButton } from './ActionProgressView';
import type { ActionProgress, ProgressVersion } from './actionProgress';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, ArrowUp, CalendarDays, ClipboardList, FileSearch, PanelLeft, Paperclip, RotateCcw, Square, Store, Terminal, TriangleAlert, X } from 'lucide-react';
import { AnalysisMessage } from './AnalysisMessage';
import { analysisMessageText } from './analysisCopy';
import { TaskDialog, TaskSidebar, type TaskOperation } from './AnalysisTasksView';
import { taskTitle } from './analysisTasks';
import { ExperienceUses, FeedbackEditor, evolutionActionUses, useRoundEvolution } from './AnalysisEvolution';
import type { ActionRecord, RoundEvolution } from './evolution';
import { chooseAction } from './semanticsApi';
import { intentTool, latestMatching, type TraceCall } from './analysisTrace';
import { AnalysisProcess, showTrace, ToolTrace } from './AnalysisProcess';
import { ComposerSkills } from './ComposerSkills';
import { ComposerModels } from './ComposerModels';
import { OptionPicker } from './OptionPicker';
import { ComposerAttachments, ComposerUpload, pasteComposerImages, submitComposerOnEnter } from './ComposerAttachments';
import { ClarificationDialog } from './ClarificationDialog';
import type { ThinkingLevel } from './modelOptions';
import { actionFor, actionStatuses, type ActionStatus, type Call } from './demo';
import { formatMetric, formatMinuteRange, formatRange, incompleteNotice, isComparable, metricKeys, metrics, percentChange, slotLabel, type Context, type Dataset } from './orders';
import type { SemanticStore } from './semantics';
import type { AnalysisState } from './useAnalysis';
import { Delta } from './ui';
import { attachmentAccept, readPiAttachment, type PiAttachment, type SavedModel, type SkillInfo, type UpdatePi } from './piApi';
import { cleanEdition } from './buildEdition';

const starterQuestions = ['最近生意怎么变差了？', '近 7 天的客单价变了吗？'];
const compactLayout = '(max-width: 48rem)';
const compactDiagnosisLayout = '(max-width: 60rem)';

function ActionView({ flow, evolution, reload, openSemantics, openProgress }: {
  flow: AnalysisState; evolution?: RoundEvolution | null; reload: () => void;
  openSemantics: (selection: SemanticSelection) => void; openProgress: (id: string, actionId?: string) => void;
}) {
  const { active } = flow;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [selection, setSelection] = useState('');
  if (!active || active.report.detailStatus === 'error' || active.report.diagnosisOnly) return null;
  const { report, status, confirmation, review } = active;
  const record = evolution?.actions.find(({ id }) => id === selection) ?? evolution?.actions.at(-1);
  const action = record?.plan ?? actionFor(report, confirmation);
  const currentReason = record?.decision.reason ?? confirmation;
  const track = (result: ActionRecord) => {
    if (evolution) flow.trackEvolution(evolution.round.taskId, evolution.round.roundId, result);
  };
  async function confirm(reason: NonNullable<typeof confirmation>) {
    if (!evolution) { flow.confirm(reason); return; }
    setBusy(true);
    setError('');
    try {
      const result = await chooseAction(evolution.round.taskId, evolution.round.roundId, reason);
      track(result);
      setSelection(result.id);
      reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : '行动建议暂时无法更新。'); }
    finally { setBusy(false); }
  }
  const showConfirmation = report.detailStatus === 'ok' && ['time_slot', 'channel'].includes(report.dimension) && Boolean(report.insight.series && report.insight.series.current < report.insight.series.previous);

  return (
    <section className="report-section" aria-labelledby="action-heading">
      <div className="report-section-title"><ClipboardList size={18} aria-hidden="true" /><h3 id="action-heading">下一步行动</h3></div>
      {evolution && evolution.actions.length > 1 && <label className="field evolution-version">行动版本
        <select value={record?.id ?? ''} onChange={(event) => setSelection(event.target.value)}>
          {evolution.actions.map((item, index) => <option key={item.id} value={item.id}>v{index + 1} · {item.plan.title}</option>)}
        </select>
      </label>}
      <div className="action-title"><h4>{action.title}</h4><span>{action.type}</span></div>
      <p>{action.detail}</p>
      {action.reason && <p><strong>行动依据</strong> {action.reason}</p>}
      <dl className="review-metadata">
        {action.scope && <div><dt>执行范围</dt><dd>{action.scope}</dd></div>}
        <div><dt>何时回看</dt><dd>{action.when}</dd></div>
        <div><dt>观察指标</dt><dd>{action.watch}</dd></div>
        {action.stopCondition && <div><dt>停止或调整条件</dt><dd>{action.stopCondition}</dd></div>}
      </dl>
      {showConfirmation && (
        <div className="action-controls">
          <p>你核实到的库存情况</p>
          <div className="chip-group" role="group" aria-label="核实库存情况">
            <button className="button button-outline" type="button" disabled={busy} aria-pressed={currentReason === 'stockout'} onClick={() => void confirm('stockout')}>确认提前售罄</button>
            <button className="button button-outline" type="button" disabled={busy} aria-pressed={currentReason === 'stock-ok'} onClick={() => void confirm('stock-ok')}>库存正常</button>
          </div>
        </div>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {record && evolution ? <div key={record.id}>
        {record.decision.adopted && <p className="semantic-meta">原建议 {record.decision.defaultAction.title}</p>}
        <ExperienceUses items={evolutionActionUses(evolution, record)} open={openSemantics} />
        <ExecutionButton key={record.id} action={record} taskId={evolution.round.taskId} roundId={evolution.round.roundId} open={openProgress} saved={reload} />
      </div> : <>
      <div className="action-controls">
        <p>记录执行状态</p>
        <div className="chip-group" role="group" aria-label="行动执行状态">
          {(Object.keys(actionStatuses) as ActionStatus[]).map((key) => (
            <button className="button button-outline" type="button" aria-pressed={status === key} onClick={() => flow.setStatus(key)} key={key}>{actionStatuses[key]}</button>
          ))}
        </div>
      </div>
      {status === 'done' && report.context.sourceKind === 'demo' && (
        <div className="review-result">
          <button className="button button-primary" type="button" onClick={flow.runReview}><RotateCcw size={15} aria-hidden="true" />回看模拟指标</button>
          {review && <p role="status">{review.text}</p>}
        </div>
      )}
      {status === 'done' && report.context.sourceKind === 'import' && <p className="review-result">导入后续订单后，可用同一门店和筛选条件比较行动后的指标。</p>}
      </>}
    </section>
  );
}

function Evidence({ flow, context, liveCalls, evidence, openSemantics, openProgress, onShowTrace }: {
  flow: AnalysisState; context: Context; liveCalls: AnalysisState['liveCalls'];
  evidence: ReturnType<typeof useRoundEvolution>;
  openSemantics: (selection: SemanticSelection) => void; openProgress: (id: string, actionId?: string) => void;
  onShowTrace: (roundId: string, callId?: string) => void;
}) {
  const { active, pending } = flow;
  const report = active?.report;
  const round = flow.task?.rounds?.find(({ id }) => id === active?.roundId);
  const { evolution, reload, error } = evidence;
  const confirmation = evolution?.actions.at(-1)?.decision.reason ?? active?.confirmation;
  const diagnosisFeedback = evolution?.feedback.find(({ content }) => content.kind === 'diagnosis');
  const verifiedFeedback = diagnosisFeedback?.content.kind === 'diagnosis' && ['accurate', 'corrected'].includes(diagnosisFeedback.content.verdict)
    && 'owner' in diagnosisFeedback.content ? diagnosisFeedback.content.owner.fact : undefined;
  const sourceChanged = report && (context.datasetId !== report.context.datasetId
    || context.current.start !== report.context.current.start || context.current.end !== report.context.current.end
    || JSON.stringify(context.filters) !== JSON.stringify(report.context.filters));
  const inReportScope = (call: Call | TraceCall) => !report?.context.semanticContextId || call.input.semanticContextId === report.context.semanticContextId;
  const evidenceCall = round && (round.calls.find(({ id }) => id && id === report?.diagnosisEvidenceId)
    ?? latestMatching(round.calls, (call) => call.tool === 'query_breakdown' && inReportScope(call))
    ?? latestMatching(round.calls, (call) => call.tool === 'query_metrics' && inReportScope(call)));
  const savedCall = evidenceCall ? undefined : latestMatching(report?.calls, (call) => call.tool === 'query_breakdown' || call.tool === 'query_metrics');
  const evidenceRound = evidenceCall ? round : savedCall?.id ? flow.task?.rounds?.find((item) => item.calls.some(({ id }) => id === savedCall.id)) : undefined;

  if (!report && !liveCalls.length) return null;

  return (
    <>
      {liveCalls.length > 0 && <section className="report-section" aria-label="本轮工具调用"><ToolTrace calls={liveCalls} /></section>}
      {active && report && (
        <>
          <section className="report-section report-overview">
            <p className="report-period"><CalendarDays size={15} aria-hidden="true" />{formatRange(report.context.current)}<span>对比 {formatRange(report.context.previous)}</span></p>
            <p className="report-source">{report.context.sourceLabel}{report.context.filters.channel ? ` / ${report.context.filters.channel}` : ''}{report.context.filters.timeRange ? ` / ${formatMinuteRange(report.context.filters.timeRange)}` : report.context.filters.timeSlot ? ` / ${slotLabel(report.context.filters.timeSlot, report.context.rules)}` : ''}</p>
            {sourceChanged && (
              <div className="report-context-change">
                <span>日期、数据来源或筛选已更改。</span>
                <button type="button" className="text-button" disabled={pending || Boolean(flow.question)} onClick={flow.recheck}>用当前条件重查 <ArrowRight size={15} aria-hidden="true" /></button>
              </div>
            )}
            <h3>{report.insight.title}</h3>
            <p><strong>数据发现</strong> {report.insight.body}</p>
            {evidenceRound && <button type="button" className="text-button process-link"
              onClick={() => onShowTrace(evidenceRound.id, evidenceCall?.id ?? savedCall?.id)}>查看依据 <ArrowRight size={14} aria-hidden="true" /></button>}
            {verifiedFeedback && <p className="report-unconfirmed"><strong>店主已核实</strong> {verifiedFeedback}</p>}
            {!verifiedFeedback && report.detailStatus === 'ok' && report.insight.series && report.insight.series.current < report.insight.series.previous && (
              <p className="report-unconfirmed">
                {confirmation === 'stockout' && <><strong>店主已核实</strong> 热销单品曾提前售罄。</>}
                {confirmation === 'stock-ok' && <><strong>店主已核实</strong> 库存正常，渠道状态待核对。</>}
                {!confirmation && <><strong>待核实</strong> {report.dimension === 'time_slot' ? '下午是否提前售罄或有渠道暂停接单。' : report.dimension === 'channel' ? '变化最大的渠道是否有营业安排或客流变化。' : '点心供给和菜单推荐是否有变化。'}</>}
              </p>
            )}
            {!round?.registered && report.semantics?.id && flow.analysisDataset?.id === report.context.datasetId && <button type="button"
              className="text-button process-link" disabled={pending || Boolean(flow.question)} onClick={flow.recoverEvidence}>按原范围补齐反馈依据 <ArrowRight size={14} aria-hidden="true" /></button>}
            {error && <p role="alert" className="form-error">{error} <button type="button" className="text-button" onClick={reload}>重试</button></p>}
            {evolution && <FeedbackEditor key={evolution.round.roundId} evolution={evolution} dimensionsAvailable={report.semantics?.available}
              modelId={active.engine === 'pi' ? flow.model?.id : undefined} changed={reload} open={openSemantics}
              draftSaved={(draft) => flow.trackEvolution(evolution.round.taskId, evolution.round.roundId, undefined, draft)} />}
            <div className="table-scroll" role="region" aria-label="诊断指标" tabIndex={0}><table className="result-table">
              <thead><tr><th scope="col">指标</th><th scope="col">本期</th><th scope="col">对比期</th><th scope="col">变化</th></tr></thead>
              <tbody>{metricKeys.map((key) => (
                <tr key={key}>
                  <th scope="row">{metrics[key]}</th>
                  <td>{formatMetric(key, report.summary.current[key], true)}</td><td>{formatMetric(key, report.summary.previous[key], true)}</td>
                  <td><Delta value={isComparable(report.summary) ? percentChange(report.summary.current[key], report.summary.previous[key]) : null}
                    label={incompleteNotice(report.summary) ? '覆盖不足' : report.summary.previous[key] === 0 ? '基数为 0' : undefined} /></td>
                </tr>
              ))}</tbody>
            </table></div>
            {!sourceChanged && round && <div className="report-tools">
              <button type="button" className="text-button" disabled={pending || Boolean(flow.question)} onClick={flow.recheck}>用当前条件重查 <ArrowRight size={15} aria-hidden="true" /></button>
            </div>}
            {report.detailStatus === 'error' && (
              <div className="report-error">
                <p role="status"><TriangleAlert size={16} aria-hidden="true" />{pending ? '正在重试明细查询' : '时段或商品明细未取得'}</p>
                <button type="button" className="button button-outline" disabled={Boolean(pending)} onClick={flow.retry}><RotateCcw size={15} aria-hidden="true" />重试明细</button>
              </div>
            )}
          </section>
          {!round && <section className="report-section" aria-labelledby="trace-heading">
            <div className="report-section-title"><Terminal size={18} aria-hidden="true" /><h3 id="trace-heading">查数过程</h3></div>
            <ToolTrace calls={active.review ? [...report.calls, active.review.call] : report.calls} />
          </section>}
          {flow.task && <AnalysisSemantics task={flow.task} report={report} open={openSemantics} />}
          {(!round?.registered || evolution) && <ActionView key={round?.id} flow={flow} evolution={evolution} reload={reload} openSemantics={openSemantics} openProgress={openProgress} />}
        </>
      )}
    </>
  );
}

export default function Analysis({ flow, dataset, context, stores, storeId, selectStore, storeLoading, storeError, skills, models, selectModel, thinkingLevel, selectThinkingLevel, updatePi, openSettings, headingRef, refreshSemantics, importOrders,
  semantics, onSemantics, onSemanticsReturn, progress, onProgress, returnLabel, semanticsRevision, openStoreManager }: {
  flow: AnalysisState; dataset: Dataset; context: Context; skills: SkillInfo[];
  stores: SemanticStore[]; storeId?: string; selectStore: (id: string) => void; storeLoading: boolean; storeError: boolean;
  models: SavedModel[]; selectModel: (id: string) => void; updatePi: UpdatePi; openSettings: (trigger?: HTMLElement) => void;
  thinkingLevel?: ThinkingLevel; selectThinkingLevel: (level?: ThinkingLevel) => void;
  refreshSemantics: () => void;
  openStoreManager: (trigger?: HTMLElement) => void;
  importOrders?: (trigger: HTMLElement) => void;
  headingRef: (heading: HTMLHeadingElement | null) => void;
  semantics?: SemanticSelection; onSemantics: (selection?: SemanticSelection) => void; onSemanticsReturn: () => void;
  progress?: { id?: string; actionId?: string }; onProgress: (value?: { id?: string; actionId?: string }) => void;
  returnLabel?: string; semanticsRevision: number;
}) {
  const [input, setInput] = useState('');
  const [trackedFollowUp, setTrackedFollowUp] = useState<{ item: ActionProgress; version: ProgressVersion; messageCount: number }>();
  const [attachments, setAttachments] = useState<PiAttachment[]>([]);
  const [skill, setSkill] = useState('');
  const [attachmentError, setAttachmentError] = useState('');
  const [reading, setReading] = useState(false);
  const [compact, setCompact] = useState(() => window.matchMedia(compactLayout).matches);
  const [sidebarVisible, setSidebarVisible] = useState(!compact);
  const [operation, setOperation] = useState<TaskOperation | null>(null);
  const [diagnosisTaskId, setDiagnosisTaskId] = useState<string>();
  const [dismissedQuestion, setDismissedQuestion] = useState<string | null>(null);
  const targetTask = operation ? flow.tasks.find((item) => item.id === operation.id) : undefined;
  const messageList = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const questionField = useRef<HTMLTextAreaElement>(null);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const newTaskButton = useRef<HTMLButtonElement>(null);
  const clarifyButton = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const diagnosisTrigger = useRef<HTMLButtonElement>(null);
  const diagnosisOpener = useRef<HTMLButtonElement>(null);
  const diagnosisHeading = useRef<HTMLHeadingElement>(null);
  const captureTitle = useCallback((heading: HTMLHeadingElement | null) => {
    title.current = heading;
    headingRef(heading);
  }, [headingRef]);
  const { task, messages, liveAnswer, liveCalls, notice, question, pending, analysisDataset } = flow;
  const name = task && taskTitle(task);
  const workbookNames = task?.workbooks?.map(({ name }) => name).join('、');
  const rounds = task?.rounds;
  const { active } = flow;
  const report = active?.report;
  const activeRound = active?.roundId ? rounds?.find(({ id }) => id === active.roundId) : undefined;
  const evidence = useRoundEvolution(storeId, task?.id, activeRound?.registered ? activeRound.id : undefined);
  const actionRecord = evidence.evolution?.actions.at(-1);
  const followUp = trackedFollowUp && trackedFollowUp.item.taskId === task?.id ? trackedFollowUp : undefined;
  const diagnosisCalls = rounds?.length ? [] : liveCalls;
  const hasDiagnosis = Boolean(task && !workbookNames && !report?.workbookAnalysis && (report || diagnosisCalls.length));
  const diagnosisOpen = hasDiagnosis && diagnosisTaskId === task?.id;
  const diagnosisLabel = report ? '诊断结果' : '查数过程';
  const latestIntent = latestMatching(rounds?.at(-1)?.calls, ({ tool, status }) => tool === intentTool && status === 'ok')?.output as { recommendAction?: boolean } | undefined;
  const nextAction = !pending && !question && (hasDiagnosis || report?.workbookAnalysis) && active && report && report.detailStatus !== 'error'
    && (!report.workbookAnalysis || activeRound?.id === rounds?.at(-1)?.id)
    && !report.diagnosisOnly && latestIntent?.recommendAction !== false
    ? evidence.evolution?.actions.at(-1)?.plan ?? (active.confirmation ? actionFor(report, active.confirmation) : activeRound?.action ?? actionFor(report))
    : undefined;
  const waitingRound = question && latestMatching(rounds, (round) => round.clarification?.question === question.question && !round.clarification?.answer);
  const retryCall = !pending && !question && flow.active?.report.detailStatus === 'error'
    ? latestMatching(flow.active.report.calls, (call) => call.tool === 'query_breakdown' && call.status === 'error') : undefined;
  const roundsByMessage = new Map<number, NonNullable<typeof rounds>>();
  for (const round of rounds ?? []) {
    const index = Math.min(round.messageIndex, messages.length);
    roundsByMessage.set(index, [...(roundsByMessage.get(index) ?? []), round]);
  }
  const openQuestion = useCallback(() => setDismissedQuestion(null), []);
  const selectedSkill = skills.some((item) => item.name === skill) ? skill : '';
  const storeOptions = stores.map((store) => ({
    value: store.id, label: store.name,
    description: [store.scope === 'demo' ? '演示' : undefined,
      stores.some((item) => item.id !== store.id && item.name === store.name && item.scope === store.scope) ? store.id.slice(0, 8) : undefined].filter(Boolean).join(' · ') || undefined,
  }));
  const storeName = storeOptions.find((item) => item.value === storeId)?.label;
  const ready = Boolean(storeId && analysisDataset && !storeLoading && !storeError && flow.model);

  useLayoutEffect(() => { following.current = true; }, [task?.id]);
  useLayoutEffect(() => {
    const element = messageList.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [task?.id, messages, liveAnswer, liveCalls, notice, pending, question?.id, rounds, diagnosisOpen]);

  useEffect(() => {
    const query = window.matchMedia(compactLayout);
    function adapt(event: MediaQueryListEvent) {
      setCompact(event.matches);
      setSidebarVisible(!event.matches);
    }
    query.addEventListener('change', adapt);
    return () => query.removeEventListener('change', adapt);
  }, []);

  function renderRounds(index: number) {
    if (!task) return null;
    return roundsByMessage.get(index)?.map((round) => <AnalysisProcess key={round.id} round={round} taskId={task.id}
      openSemantics={openSemantics} openProgress={openProgress} historical={round.id !== flow.active?.roundId || !hasDiagnosis} datasets={flow.reviewDatasets}
      modelId={round.engine === 'pi' ? flow.model?.id : undefined} track={flow.trackEvolution} importOrders={importOrders} clarify={round === waitingRound && !pending ? openQuestion : undefined}
      clarifyRef={round === waitingRound ? clarifyButton : undefined} retry={retryCall ? flow.retry : undefined} retryId={retryCall?.id} />);
  }

  function closeSidebar() {
    setSidebarVisible(false);
    window.requestAnimationFrame(() => sidebarToggle.current?.focus());
  }

  function openSidebar() {
    setSidebarVisible(true);
    window.requestAnimationFrame(() => newTaskButton.current?.focus());
  }

  const openSemantics = useCallback((selection: SemanticSelection = {}) => {
    if (selection.storeId && selection.storeId !== storeId) return;
    onSemantics({ ...selection, storeId, scope: stores.find(({ id }) => id === storeId)?.scope });
    if (compact) setSidebarVisible(false);
  }, [compact, onSemantics, storeId, stores]);

  useEffect(() => { if (semantics && compact) setSidebarVisible(false); }, [semantics, compact]);

  function closeSemantics() {
    onSemanticsReturn();
    window.requestAnimationFrame(() => title.current?.focus({ preventScroll: true }));
  }

  function closeDiagnosis() {
    setDiagnosisTaskId(undefined);
    window.requestAnimationFrame(() => (diagnosisOpener.current?.isConnected ? diagnosisOpener.current : diagnosisTrigger.current)?.focus({ preventScroll: true }));
  }

  function openDiagnosis(trigger: HTMLButtonElement) {
    diagnosisOpener.current = trigger;
    setDiagnosisTaskId(task?.id);
    window.requestAnimationFrame(() => diagnosisHeading.current?.focus({ preventScroll: true }));
  }

  function showDiagnosisTrace(roundId: string, callId?: string) {
    if (window.matchMedia(compactDiagnosisLayout).matches) {
      setDiagnosisTaskId(undefined);
      window.requestAnimationFrame(() => showTrace(roundId, callId));
    } else {
      showTrace(roundId, callId);
    }
  }

  function clearComposer() {
    setInput('');
    setAttachments([]);
    setSkill('');
    setAttachmentError('');
  }

  function switchTask(id?: string) {
    if (reading) return;
    onProgress();
    setTrackedFollowUp(undefined);
    if (semantics) onSemantics();
    if (id === task?.id && id) {
      if (compact) closeSidebar();
      return;
    }
    if (id) flow.openTask(id);
    else flow.newTask();
    setDiagnosisTaskId(undefined);
    setDismissedQuestion(null);
    clearComposer();
    if (compact) setSidebarVisible(false);
    window.requestAnimationFrame(() => (id || compact ? title.current : questionField.current)?.focus({ preventScroll: true }));
  }

  function openProgress(id?: string, actionId?: string) {
    if (semantics) onSemantics();
    onProgress({ id, actionId });
    if (compact) setSidebarVisible(false);
  }

  function followProgress(item: ActionProgress, version: ProgressVersion) {
    const source = flow.tasks.find(({ id }) => id === item.taskId);
    if (!source || reading) return false;
    switchTask(item.taskId);
    setTrackedFollowUp({ item, version, messageCount: source.messages.length });
    requestAnimationFrame(() => questionField.current?.focus());
    return true;
  }

  function progressContext() {
    if (!followUp) return;
    const { item, version } = followUp;
    const latest = version.reviews.at(-1);
    const review = latest?.review;
    const result = review ? [review.metric, '基线 ' + review.baseline.value, '目标 ' + review.target, '实测 ' + review.observation.value,
      ...review.gaps, ...review.side.map((side) => side.name + '（店主补录） ' + side.actual)].join('，') : latest?.gap ?? '暂无回看结果';
    return ['跟踪方案：' + version.action.plan.title + '。' + version.action.plan.detail.slice(0, 500),
      '原分析：' + item.finding.slice(0, 250), '最新回看：' + result, '如需调整，请给出具体做法和依据。'].join('\n').slice(0, 1200);
  }

  function switchStore(id: string) {
    if (id === storeId || reading) return;
    selectStore(id);
  }

  function closeTaskDialog(deleted = false) {
    const trigger = deleted ? newTaskButton.current : operation?.trigger;
    setOperation(null);
    window.requestAnimationFrame(() => (trigger?.getClientRects().length ? trigger : sidebarToggle.current)?.focus({ preventScroll: true }));
  }

  function confirmTaskOperation(name: string) {
    if (!operation) return;
    if (operation.action === 'rename') {
      flow.renameTask(operation.id, name);
      closeTaskDialog();
    } else {
      flow.deleteTask(operation.id);
      if (operation.id === task?.id) clearComposer();
      closeTaskDialog(true);
    }
  }

  function send(event: FormEvent) {
    event.preventDefault();
    if (!ready || (!input.trim() && !attachments.length) || question || pending || reading) return;
    if (!flow.model && attachments.length) { openSettings(); return; }
    if (flow.model && !flow.model.vision && attachments.some((file) => 'data' in file)) {
      setAttachmentError('当前模型不支持图片输入，请切换模型或移除图片。');
      return;
    }
    following.current = true;
    flow.send(input.trim() || '请分析这些附件。', flow.model ? attachments : [], flow.model ? selectedSkill : undefined, progressContext());
    setInput('');
    setAttachments([]);
    setAttachmentError('');
    if (!task) window.requestAnimationFrame(() => questionField.current?.focus({ preventScroll: true }));
  }

  const attachmentsDisabled = !ready || pending || reading || Boolean(question);

  async function addFiles(files: File[]) {
    if (attachmentsDisabled || !files.length) return;
    if (files.length + attachments.length > 3) { setAttachmentError('每条消息最多添加 3 个附件。'); return; }
    setReading(true);
    setAttachmentError('');
    const results = await Promise.allSettled(files.map((file) => readPiAttachment(file, storeId)));
    setReading(false);
    setAttachments((current) => [...current, ...results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])]);
    setAttachmentError(results.flatMap((result) => result.status === 'rejected' ? [String(result.reason?.message ?? result.reason)] : []).join(' '));
  }

  const composer = (
    <form className="composer" onSubmit={send}>
      {followUp && <div className="progress-follow-context"><span>继续跟踪 · {followUp.version.action.plan.title}</span>
        <button type="button" className="text-button" onClick={() => openProgress(followUp.item.id, followUp.version.action.id)}>返回进度 / 保存新版</button>
        <button type="button" className="text-button" onClick={() => setTrackedFollowUp(undefined)}>退出追问</button></div>}
      <label htmlFor="shop-question" className="visually-hidden">经营问题</label>
      <textarea id="shop-question" name="question" rows={3} placeholder={task ? '继续这个分析…' : '例如：这周营业额怎么降了？'} value={input} maxLength={1500} disabled={Boolean(question)}
        onChange={(event) => setInput(event.target.value)} onKeyDown={submitComposerOnEnter}
        onPaste={(event) => pasteComposerImages(event, addFiles, attachmentsDisabled)} autoComplete="off" ref={questionField} />
      <div className="composer-controls">
        <ComposerAttachments files={attachments} disabled={reading} onRemove={(index) => setAttachments((current) => current.filter((_, i) => i !== index))} />
        {reading && <p className="form-caption" role="status">正在读取附件…</p>}
        {attachmentError && <p className="form-error" role="alert">{attachmentError}</p>}
        <div className="composer-footer">
          <div className="composer-tools">
            <ComposerUpload accept={attachmentAccept} disabled={attachmentsDisabled} onFiles={addFiles} />
            <ComposerSkills skills={skills} selected={selectedSkill} onSelect={setSkill} updatePi={updatePi}
              disabled={Object.values(flow.activities).some((activity) => activity.engine === 'pi')} modelEnabled={Boolean(flow.model)} />
            <OptionPicker variant="store" label="分析门店" icon={<Store size={15} aria-hidden="true" />} value={storeId ?? ''}
              options={storeOptions} summary={storeName ?? (storeLoading ? '读取门店…' : '选择门店')} disabled={reading || storeLoading}
              onChange={switchStore} footer={{ label: storeError ? '重新读取门店' : '管理门店', icon: <Store size={15} aria-hidden="true" />,
                onClick: (anchor) => storeError ? refreshSemantics() : openStoreManager(anchor) }} />
          </div>
          <div className="composer-submit">
            <ComposerModels models={models} model={flow.model} onSelect={(id) => { selectModel(id); setAttachmentError(''); }}
              thinkingLevel={thinkingLevel} selectThinkingLevel={selectThinkingLevel} openSettings={openSettings} />
            {flow.generating ? <button type="button" className="button button-outline send-question" aria-label="停止生成" onClick={flow.stop}><Square size={13} fill="currentColor" aria-hidden="true" /></button>
              : <button type="submit" className="button button-primary send-question" aria-label="发送经营问题" disabled={!ready || (!input.trim() && !attachments.length) || Boolean(question) || pending || reading}><ArrowUp size={19} aria-hidden="true" /></button>}
          </div>
        </div>
      </div>
    </form>
  );

  return (
    <main id="workspace" className="analysis-workspace" data-sidebar-open={sidebarVisible}>
      <TaskSidebar flow={flow} hidden={!sidebarVisible} reading={reading} close={closeSidebar} create={() => switchTask()} select={switchTask}
        manage={setOperation} newTaskButton={newTaskButton} openSemantics={() => openSemantics()} openExperience={() => openSemantics({ tab: 'experience' })}
        openMemory={() => openSemantics({ tab: 'memory' })}
        openProgress={() => openProgress()} workspace={semantics ? (semantics.tab === 'experience' || semantics.tab === 'memory' ? semantics.tab : 'semantics') : progress ? 'progress' : undefined} />
      {compact && sidebarVisible && <button type="button" className="task-sidebar-backdrop" aria-label="关闭任务侧栏" tabIndex={-1} onClick={closeSidebar} />}
      <section className="analysis-main" aria-labelledby={semantics ? 'semantic-title' : progress ? 'progress-title' : 'page-title'} inert={compact && sidebarVisible}>
        {progress && !semantics ? <ActionProgressView key={storeId} storeId={storeId ?? ''} selected={progress.id} selectedVersion={progress.actionId}
          storePicker={<OptionPicker label="选择门店" value={storeId ?? ''} options={storeOptions} onChange={switchStore} disabled={reading || storeLoading}
            summary={storeName ?? (storeLoading ? '读取门店…' : '选择门店')} icon={<Store size={16} aria-hidden="true" />} />}
          back={() => { onProgress(); requestAnimationFrame(() => title.current?.focus()); }} open={openProgress} follow={followProgress}
          changed={refreshSemantics} importOrders={importOrders} experience={(id, item) => openSemantics({ tab: 'experience', entry: id, storeId: item.storeId, scope: item.scope, edit: true })}
          followUp={followUp && followUp.item.id === progress.id ? { roundId: activeRound?.registered && activeRound.messageIndex >= followUp.messageCount ? activeRound.id : undefined,
            suggestion: flow.model && messages.length > followUp.messageCount && messages.at(-1)?.author === 'assistant' ? messages.at(-1)?.text : undefined } : undefined}
          sidebar={!sidebarVisible && <button type="button" className="text-button task-sidebar-icon task-sidebar-open" aria-label="展开任务侧栏"
            aria-controls="analysis-tasks" aria-expanded={sidebarVisible} ref={sidebarToggle} onClick={openSidebar}><PanelLeft size={18} aria-hidden="true" /></button>} />
          : semantics ? <SemanticsWorkspace key={JSON.stringify(semantics)} dataset={dataset} selection={semantics} modelId={flow.model?.id}
          activeStore={stores.find(({ id }) => id === storeId)} storeOptions={storeOptions} selectStore={selectStore} openStoreManager={openStoreManager}
          close={closeSemantics} returnLabel={returnLabel} revision={semanticsRevision} changed={refreshSemantics} openExperience={openSemantics} showTask={(id, roundId, relatedId) => {
            if (!flow.tasks.some((item) => item.id === id)) return false;
            switchTask(id);
            if (roundId) window.requestAnimationFrame(() => showTrace(roundId, relatedId));
            return true;
          }}
          sidebar={!sidebarVisible && <button type="button" className="text-button task-sidebar-icon task-sidebar-open" aria-label="展开任务侧栏"
            aria-controls="analysis-tasks" aria-expanded={sidebarVisible} ref={sidebarToggle} onClick={openSidebar}><PanelLeft size={18} aria-hidden="true" /></button>} /> : <>
        <header className="analysis-header">
          <button type="button" className="text-button task-sidebar-icon task-sidebar-open" aria-label="展开任务侧栏" aria-controls="analysis-tasks" aria-expanded={sidebarVisible}
            title="展开任务侧栏" hidden={sidebarVisible} ref={sidebarToggle} onClick={openSidebar}><PanelLeft size={18} aria-hidden="true" /><span>任务</span></button>
          <h1 id="page-title" tabIndex={-1} ref={captureTitle}>分析与建议</h1>
          {name && <span className="current-task-title" title={name}>{name}</span>}
          <div className="analysis-header-actions">
            {hasDiagnosis && <button className="text-button diagnosis-toggle" type="button" aria-controls="diagnosis-result" aria-expanded={diagnosisOpen}
              aria-label={diagnosisLabel} title={diagnosisLabel} ref={diagnosisTrigger} onClick={(event) => diagnosisOpen ? closeDiagnosis() : openDiagnosis(event.currentTarget)}>
              <FileSearch size={17} aria-hidden="true" /><span>{diagnosisLabel}</span>
            </button>}
          </div>
        </header>
        {!task ? (
          <div className="analysis-idle-scroll">
            <div className="analysis-start composer-measure">
              <h2>今天想分析什么？</h2>
              {composer}
              {!flow.model && <button type="button" className="text-button" onClick={(event) => openSettings(event.currentTarget)}>配置模型后开始分析</button>}
              {!cleanEdition && <div className="starter-questions">{starterQuestions.map((question) => (
                <button type="button" className="text-button" key={question} disabled={!ready} onClick={() => flow.send(question)}>{question}<ArrowRight size={14} aria-hidden="true" /></button>
              ))}</div>}
            </div>
          </div>
        ) : (
          <div className="analysis-body">
            <div className="analysis-conversation">
              <div className="messages" ref={messageList} aria-label="对话消息" tabIndex={0} onScroll={(event) => {
                const list = event.currentTarget;
                following.current = list.scrollHeight - list.clientHeight - list.scrollTop <= 48;
              }}>
                <div className="chat-measure chat-history">
                  {workbookNames && <p className="analysis-context"><Paperclip size={15} aria-hidden="true" /><span title={workbookNames}>上传的 Excel · {workbookNames}</span></p>}
                  <div className="message-list" role="log" aria-label="经营对话记录">
                    {messages.map((message, index) => <Fragment key={`${task.id}-${index}`}>
                      {renderRounds(index)}
                      <AnalysisMessage {...message} />
                    </Fragment>)}
                    {renderRounds(messages.length)}
                    {liveAnswer && <AnalysisMessage author="assistant" text={liveAnswer} live />}
                    {nextAction && <section className="analysis-next-action" aria-labelledby="next-action-heading">
                      <div className="analysis-action-copy"><h2 id="next-action-heading">下一步行动</h2><p>{nextAction.title}</p></div>
                      {task && activeRound?.registered && actionRecord && <ExecutionButton key={actionRecord.id} action={actionRecord} taskId={task.id} roundId={activeRound.id} open={openProgress} saved={evidence.reload} />}
                      {hasDiagnosis && <button type="button" className="button button-outline" aria-controls="diagnosis-result" aria-expanded={diagnosisOpen}
                        onClick={(event) => openDiagnosis(event.currentTarget)}>查看完整诊断 <ArrowRight size={14} aria-hidden="true" /></button>}
                    </section>}
                  </div>
                  {question && !pending && !waitingRound && <div className="clarification-waiting">
                    <p role="status">等待补充信息</p>
                    <button type="button" className="button button-outline" ref={clarifyButton} onClick={() => setDismissedQuestion(null)}>补充信息</button>
                  </div>}
                  {notice && <p className="form-error analysis-notice" role="status">{analysisMessageText(notice)}</p>}
                </div>
              </div>
              <div className="analysis-compose-dock"><div className="composer-measure">{composer}</div></div>
            </div>
            {hasDiagnosis && <aside className="diagnosis-panel" id="diagnosis-result" aria-labelledby="result-heading" hidden={!diagnosisOpen}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector(':popover-open, dialog[open]')) {
                  event.preventDefault();
                  closeDiagnosis();
                }
              }}>
              <header className="diagnosis-header">
                <div>
                  <h2 id="result-heading" ref={diagnosisHeading} tabIndex={-1}>{diagnosisLabel}</h2>
                  {report && <p className="diagnosis-period">{formatRange(report.context.current, true)}</p>}
                </div>
                <button type="button" className="text-button button-icon" aria-label="收起诊断面板" title="收起" onClick={closeDiagnosis}>
                  <X size={17} aria-hidden="true" />
                </button>
              </header>
              <div className="diagnosis-content" key={task.id}>
                <Evidence flow={flow} context={context} liveCalls={diagnosisCalls} evidence={evidence} openSemantics={openSemantics} openProgress={openProgress} onShowTrace={showDiagnosisTrace} />
              </div>
            </aside>}
          </div>
        )}
        </>}
      </section>
      {!progress && !semantics && question && <ClarificationDialog key={question.id} question={question} open={!pending && !operation && dismissedQuestion !== question.id}
        canSubmit={Boolean(ready && (!task?.clarification || flow.model))} error={notice}
        onSubmit={(answer) => { following.current = true; flow.send(answer); }}
        onLater={() => { setDismissedQuestion(question.id); requestAnimationFrame(() => clarifyButton.current?.focus({ preventScroll: true })); }} />}
      {operation && targetTask && <TaskDialog task={targetTask} action={operation.action} running={Boolean(flow.activities[targetTask.id])} cancel={closeTaskDialog} confirm={confirmTaskOperation} />}
    </main>
  );
}
