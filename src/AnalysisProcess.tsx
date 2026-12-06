import { memo, useState, type ReactNode } from 'react';
import { ArrowRight, ChevronDown, CircleCheck, CircleHelp, CircleMinus, CircleX, ListTree, Terminal } from 'lucide-react';
import { delegationTool, evidenceTool, intentTool, latestMatching, showTrace, subtaskTrace, type AnalysisRound, type TraceCall } from './analysisTrace';
import type { Call } from './demo';
import { dimensions, formatMetric, incompleteNotice, metricKeys, metrics, type Dimension, type Metric, type Summary } from './orders';
import { formatIntersections, type SemanticSelection } from './SemanticsWorkspace';
import { ExperienceUses, RoundEvolutionDetails } from './AnalysisEvolution';
import type { Dataset } from './orders';
import type { ActionRecord, ExperienceDraft } from './evolution';
export { showTrace } from './analysisTrace';
import { analysisMessageText } from './analysisCopy';

const callStatuses = { ok: '成功', missing: '数据不足', error: '失败', running: '进行中', cancelled: '已取消' };
const roundStatuses = { running: '进行中', waiting: '等待补充', complete: '已完成', partial: '部分完成', failed: '失败', cancelled: '已取消' };
type EvidenceOutput = Partial<Summary> & { message?: string; missingDates?: { current: string[]; previous: string[] }; id?: string; title?: string };

function evidenceOutput(call: Call | TraceCall): EvidenceOutput {
  return call.output && typeof call.output === 'object' && !Array.isArray(call.output) ? call.output as EvidenceOutput : {};
}

function callLabel(call: Call | TraceCall) {
  if (call.tool !== 'query_breakdown') return call.label;
  const dimension = dimensions[call.input.dimension as Dimension];
  const metric = metrics[call.input.measure as Metric] ?? metrics.orders;
  return dimension === '按日' ? `按日查${metric}` : dimension === '订单类型' ? '查看订单类型和组合单占比' : dimension ? `按${dimension}查${metric}` : call.label;
}

function totalsText(output: EvidenceOutput) {
  const { current, previous, coverage } = output;
  if (!current || !previous || !coverage) return;
  if (coverage.current.covered < coverage.current.total || coverage.previous.covered < coverage.previous.total) return;
  return metricKeys.map((key) => `${metrics[key]} ${formatMetric(key, previous[key], true)} → ${formatMetric(key, current[key], true)}`).join(' · ');
}

const TraceEntry = memo(function TraceEntry({ call, openSemantics, taskId, roundId, retry, children }: {
  call: Call | TraceCall; openSemantics?: (selection: SemanticSelection) => void; taskId?: string; roundId?: string; retry?: () => void; children?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const output = evidenceOutput(call);
  const subtask = call.tool === subtaskTrace ? call.output as { status?: string; answer?: string } | undefined : undefined;
  const evidence = call.tool === evidenceTool ? call.output as { evidence?: { id: string; label: string }[]; reason?: string } | undefined : undefined;
  const status = subtask?.status === 'timed_out' ? '超时' : subtask?.status === 'cancelled' ? '已取消'
    : subtask?.status === 'partial' ? '部分完成' : callStatuses[call.status];
  const coverage = output.coverage;
  const experience = call.uses?.length ? undefined : call.status === 'ok' ? call.experience : undefined;
  const adopted = call.uses?.some(({ status }) => status === 'adopted');
  const missingDates = output.missingDates ?? (output.daily && {
    current: output.daily.current.filter(({ complete }) => !complete).map(({ date }) => date),
    previous: output.daily.previous.filter(({ complete }) => !complete).map(({ date }) => date),
  });
  const changed = call.requested && Object.entries(call.requested).some(([key, value]) => key in call.input && JSON.stringify(call.input[key]) !== JSON.stringify(value));
  return <details id={call.id ? `analysis-call-${call.id}` : undefined} className="trace-entry" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>
      <Terminal size={14} aria-hidden="true" />
      <span>{callLabel(call)}{(experience || adopted) && <small> · 参考门店经验</small>}</span>
      <span className={`call-status call-${call.status}`}>{status}</span>
      <ChevronDown size={14} aria-hidden="true" />
    </summary>
    {expanded && <div className="trace-body">
      {subtask ? <p>子任务</p> : <code>{call.tool}</code>}
      {subtask?.answer && <p className="trace-subtask-answer">{analysisMessageText(subtask.answer)}</p>}
      {evidence?.reason && <p>{analysisMessageText(evidence.reason)}</p>}
      {roundId && evidence?.evidence?.map(({ id, label }) => <button key={id} type="button" className="text-button"
        onClick={() => showTrace(roundId, id)}>{label} <ArrowRight size={14} aria-hidden="true" /></button>)}
      {coverage && <p>本期覆盖 {coverage.current.covered}/{coverage.current.total} 天 · 对比期覆盖 {coverage.previous.covered}/{coverage.previous.total} 天</p>}
      {output.missingFields && coverage && <p>{incompleteNotice({ coverage, missingFields: output.missingFields })}</p>}
      {missingDates && missingDates.current.length > 0 && <p>本期缺少 {missingDates.current.join('、')}</p>}
      {missingDates && missingDates.previous.length > 0 && <p>对比期缺少 {missingDates.previous.join('、')}</p>}
      {output.message && <p>{analysisMessageText(output.message)}</p>}
      {call.uses && <ExperienceUses items={call.uses} open={openSemantics} />}
      {experience && <div className="trace-experience">
        <p>已采用「{experience.title}」 · v{experience.version}</p><p>{experience.description}</p>
        {experience.exception && <p>适用例外 {experience.exception}</p>}
        {openSemantics && <button type="button" className="text-button" onClick={() => openSemantics({ tab: 'experience', entry: experience.id, taskId,
          storeId: experience.storeId, edit: true, scope: call.input.sourceKind === 'demo' ? 'demo' : call.input.sourceKind === 'import' ? 'business' : undefined })}>查看经验和来源</button>}
      </div>}
      {call.retryOf && <button type="button" className="text-button" onClick={() => {
        const original = document.getElementById(`analysis-call-${call.retryOf}`);
        const round = original?.closest<HTMLDetailsElement>('.analysis-process');
        if (round) showTrace(round.id.slice('analysis-round-'.length), call.retryOf);
      }}>查看原调用</button>}
      {changed && <><h4>{call.requestSource === 'rules' ? '规则原始参数' : '模型请求参数'}</h4><pre tabIndex={0}>{JSON.stringify(call.requested, null, 2)}</pre></>}
      <h4>{call.status === 'running' || call.status === 'cancelled' || call.status === 'error' && !call.requested && call.output === undefined ? '请求参数' : '执行参数'}</h4>
      <pre tabIndex={0}>{JSON.stringify(call.input, null, 2)}</pre>
      {call.output !== undefined && !subtask && !evidence?.evidence && (call.tool !== delegationTool || !children)
        && <><h4>返回结果</h4><pre tabIndex={0}>{call.status === 'error' ? analysisMessageText(JSON.stringify(call.output, null, 2)) : JSON.stringify(call.output, null, 2)}</pre></>}
      {retry && <button type="button" className="button button-outline trace-retry" onClick={retry}>按原条件重试</button>}
    </div>}
    {children}
  </details>;
});

export const ToolTrace = memo(function ToolTrace({ calls, openSemantics, taskId, roundId, retry, retryId }: {
  calls: (Call | TraceCall)[]; openSemantics?: (selection: SemanticSelection) => void; taskId?: string; roundId?: string; retry?: () => void; retryId?: string;
}) {
  const ids = new Set(calls.map(({ id }) => id));
  const childrenById = new Map<string, (Call | TraceCall)[]>();
  const root: (Call | TraceCall)[] = [];
  for (const call of calls) {
    const { parentId } = call;
    if (!parentId || !ids.has(parentId)) { root.push(call); continue; }
    const children = childrenById.get(parentId) ?? [];
    children.push(call);
    childrenById.set(parentId, children);
  }
  function renderCall(call: Call | TraceCall, index: number, depth = 0): ReactNode {
    const children = call.id && depth < 2 ? childrenById.get(call.id) : undefined;
    return <TraceEntry key={call.id ?? `${call.tool}-${index}`} call={call} openSemantics={openSemantics} taskId={taskId}
      roundId={roundId} retry={call.id && call.id === retryId ? retry : undefined}>
      {children && <div className="trace-nested" aria-label={call.tool === delegationTool ? '本批子任务' : '子任务工具调用'}>
        {children.map((child, childIndex) => renderCall(child, childIndex, depth + 1))}
      </div>}
    </TraceEntry>;
  }
  return <div className="trace-list">{root.map((call, index) => renderCall(call, index))}</div>;
});

export const AnalysisProcess = memo(function AnalysisProcess({ round, taskId, clarify, clarifyRef, openSemantics, openProgress, retry, retryId, historical, datasets, modelId, track, importOrders }: {
  round: AnalysisRound; taskId: string; clarify?: () => void; clarifyRef?: React.Ref<HTMLButtonElement>;
  openSemantics: (selection: SemanticSelection) => void; retry?: () => void; retryId?: string;
  historical?: boolean; datasets: Dataset[]; modelId?: string; track: (taskId: string, roundId: string, action?: ActionRecord, draft?: ExperienceDraft) => void;
  importOrders?: (trigger: HTMLElement) => void;
  openProgress: (id: string, actionId?: string) => void;
}) {
  const { context, status, calls, clarification, answered } = round;
  const intent = latestMatching(calls, ({ tool }) => tool === intentTool);
  const intentStatus = intent?.status === 'missing' ? '需要补充信息' : intent?.status === 'ok' ? '已完成' : intent && callStatuses[intent.status];
  const analysisCalls = calls.filter(({ tool }) => tool !== intentTool);
  const current = latestMatching(calls, (call) => call.status === 'running');
  const totals = latestMatching(calls, (call) => call.tool === 'query_metrics');
  const summary = totals && totalsText(evidenceOutput(totals));
  const question = clarification?.question ?? answered?.question;
  const reply = clarification?.answer ?? (!clarification ? answered?.answer : undefined);
  const phase = current ? callLabel(current) : calls.length ? '整理已返回的结果' : '准备查询范围';
  const StatusIcon = status === 'running' ? ListTree : status === 'waiting' && !clarification?.answer ? CircleHelp
    : status === 'failed' ? CircleX : status === 'cancelled' || status === 'partial' ? CircleMinus : CircleCheck;
  const drafts: NonNullable<AnalysisRound['drafts']> = [...(round.drafts ?? []), ...calls.flatMap((call) => {
    const { id, title } = evidenceOutput(call);
    return call.tool === 'propose_memory' && call.status === 'ok' && id && title ? [{ id, title }] : [];
  })];
  return <details className="analysis-process" id={`analysis-round-${round.id}`} open={status === 'running' || status === 'waiting' && !clarification?.answer}>
    <summary className="process-summary">
      <StatusIcon size={16} aria-hidden="true" />
      <strong>分析过程</strong>
      {status === 'running' && <span className="process-phase" role="status">{phase}</span>}
      <span className="process-status" data-status={status}>{status === 'waiting' && clarification?.answer ? '已补充' : roundStatuses[status]}</span>
      <ChevronDown className="process-chevron" size={14} aria-hidden="true" />
    </summary>
    {round.notice && <p className="process-notice">{analysisMessageText(round.notice)}</p>}
    <ol className="process-steps">
      <li><h3>{intent ? '理解本轮诉求' : '发起分析'}</h3>
        {intentStatus && <p>{intentStatus}</p>}
      </li>
      {question && <li>
        <h3>澄清</h3><p>{analysisMessageText(question)}</p>
        {reply && <p>店主回答 {reply}</p>}
        {clarify && <button type="button" className="text-button process-link" ref={clarifyRef} onClick={clarify}>补充信息 <ArrowRight size={14} aria-hidden="true" /></button>}
        {answered && clarification && <p>上一问的回答 {answered.answer}</p>}
      </li>}
      {Boolean(round.memories?.length) && <li>
        <h3>本轮参考的记忆</h3>
        {round.memories?.map(({ entry, purpose, intersections }) => <details className="semantic-source" key={`${entry.id}@${entry.version}`}>
          <summary>{entry.title} · v{entry.version} · {purpose === 'verify' ? '待核实' : '分析偏好'}</summary>
          <p>{entry.description}{intersections && ` · ${formatIntersections(intersections)}`}</p>
          {entry.source && <p>来源 {entry.source.title} · {entry.source.evidence[0]}</p>}
          <button type="button" className="text-button" onClick={() => openSemantics({ tab: 'memory', entry: entry.id, entryVersion: entry.version,
            storeId: context.storeId, scope: context.sourceKind === 'demo' ? 'demo' : 'business', edit: true })}>查看当时版本和来源</button>
        </details>)}
      </li>}
      {(analysisCalls.length > 0 || round.insight) && <li>
        <h3>查数与诊断</h3>
        {summary && <p>{summary}</p>}
        {round.insight && <p>{round.insight.body}</p>}
        {analysisCalls.length > 0 && <div className="process-tools">
          <ToolTrace calls={analysisCalls} taskId={taskId} roundId={round.id} openSemantics={openSemantics} retry={retry} retryId={retryId} /></div>}
      </li>}
      {round.action && <li><h3>行动建议</h3><p>{round.action.type} · {round.action.title}</p><p>{round.action.detail}</p>
        {round.actionHistory?.map((action) => <p key={action.id} id={`analysis-action-${action.id}`}>{action.plan.title}{action.decision.adopted ? ' · 参考门店经验' : ''}</p>)}
      </li>}
      {(round.followUp || drafts.length > 0) && <li>
        <h3>回看与积累</h3>
        {round.followUp && <p>{round.followUp}</p>}
        {drafts.map((draft) => <p key={draft.id}><button type="button" className="text-button" onClick={() => openSemantics({
          tab: draft.experience ? 'experience' : 'memory', entry: draft.id, taskId, storeId: context.storeId, scope: context.sourceKind === 'demo' ? 'demo' : 'business', edit: true,
        })}>{draft.title}</button> · 本轮已生成草稿</p>)}
      </li>}
    </ol>
    {round.registered && historical && <RoundEvolutionDetails taskId={taskId} round={round} datasets={datasets} modelId={modelId}
      track={track} open={openSemantics} openProgress={openProgress} importOrders={importOrders} />}
  </details>;
});
