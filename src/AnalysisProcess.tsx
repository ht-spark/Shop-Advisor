import { memo, useState } from 'react';
import { ArrowRight, ChevronDown, CircleCheck, CircleHelp, CircleMinus, CircleX, ListTree, Terminal } from 'lucide-react';
import { latestMatching, type AnalysisRound, type TraceCall } from './analysisTrace';
import type { Call } from './demo';
import { dimensions, formatMetric, formatMinuteRange, formatRange, incompleteNotice, metricKeys, metrics, slotLabel, type Dimension, type Metric, type Summary } from './orders';
import type { SemanticSelection } from './SemanticsWorkspace';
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

export function showTrace(roundId: string, callId?: string) {
  const section = document.getElementById(`analysis-round-${roundId}`);
  if (!(section instanceof HTMLDetailsElement)) return;
  section.open = true;
  const call = callId && document.getElementById(`analysis-call-${callId}`);
  if (call instanceof HTMLDetailsElement) call.open = true;
  const target = (call || section).querySelector('summary');
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'nearest' });
}

const TraceEntry = memo(function TraceEntry({ call, openSemantics, taskId, retry }: {
  call: Call | TraceCall; openSemantics?: (selection: SemanticSelection) => void; taskId?: string; retry?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const output = evidenceOutput(call);
  const coverage = output.coverage;
  const experience = call.experience;
  const missingDates = output.missingDates ?? (output.daily && {
    current: output.daily.current.filter(({ complete }) => !complete).map(({ date }) => date),
    previous: output.daily.previous.filter(({ complete }) => !complete).map(({ date }) => date),
  });
  const changed = call.requested && Object.entries(call.requested).some(([key, value]) => key in call.input && JSON.stringify(call.input[key]) !== JSON.stringify(value));
  return <details id={call.id ? `analysis-call-${call.id}` : undefined} className="trace-entry" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>
      <Terminal size={14} aria-hidden="true" />
      <span>{callLabel(call)}{experience && <small> · 参考门店经验</small>}</span>
      <span className={`call-status call-${call.status}`}>{callStatuses[call.status]}</span>
      <ChevronDown size={14} aria-hidden="true" />
    </summary>
    {expanded && <div className="trace-body">
      <code>{call.tool}</code>
      {coverage && <p>本期覆盖 {coverage.current.covered}/{coverage.current.total} 天 · 对比期覆盖 {coverage.previous.covered}/{coverage.previous.total} 天</p>}
      {output.missingFields && coverage && <p>{incompleteNotice({ coverage, missingFields: output.missingFields })}</p>}
      {missingDates && missingDates.current.length > 0 && <p>本期缺少 {missingDates.current.join('、')}</p>}
      {missingDates && missingDates.previous.length > 0 && <p>对比期缺少 {missingDates.previous.join('、')}</p>}
      {output.message && <p>{analysisMessageText(output.message)}</p>}
      {experience && <div className="trace-experience">
        <p>已采用「{experience.title}」 · v{experience.version}</p><p>{experience.description}</p>
        {experience.exception && <p>适用例外 {experience.exception}</p>}
        {openSemantics && <button type="button" className="text-button" onClick={() => openSemantics({ tab: 'memory', entry: experience.id, taskId })}>查看经验和来源</button>}
      </div>}
      {call.retryOf && <button type="button" className="text-button" onClick={() => {
        const original = document.getElementById(`analysis-call-${call.retryOf}`);
        const round = original?.closest<HTMLDetailsElement>('.analysis-process');
        if (round) showTrace(round.id.slice('analysis-round-'.length), call.retryOf);
      }}>查看原调用</button>}
      {changed && <><h4>模型请求参数</h4><pre tabIndex={0}>{JSON.stringify(call.requested, null, 2)}</pre></>}
      <h4>{call.status === 'running' || call.status === 'cancelled' || call.status === 'error' && !call.requested && call.output === undefined ? '请求参数' : '执行参数'}</h4>
      <pre tabIndex={0}>{JSON.stringify(call.input, null, 2)}</pre>
      {call.output !== undefined && <><h4>返回结果</h4><pre tabIndex={0}>{call.status === 'error' ? analysisMessageText(JSON.stringify(call.output, null, 2)) : JSON.stringify(call.output, null, 2)}</pre></>}
      {retry && <button type="button" className="button button-outline trace-retry" onClick={retry}>按原条件重试</button>}
    </div>}
  </details>;
});

export const ToolTrace = memo(function ToolTrace({ calls, openSemantics, taskId, retry, retryId }: {
  calls: (Call | TraceCall)[]; openSemantics?: (selection: SemanticSelection) => void; taskId?: string; retry?: () => void; retryId?: string;
}) {
  return <div className="trace-list">{calls.map((call, index) => <TraceEntry key={call.id ?? `${call.tool}-${index}`}
    call={call} openSemantics={openSemantics} taskId={taskId} retry={call.id && call.id === retryId ? retry : undefined} />)}</div>;
});

export const AnalysisProcess = memo(function AnalysisProcess({ round, taskId, clarify, clarifyRef, openSemantics, retry, retryId }: {
  round: AnalysisRound; taskId: string; clarify?: () => void; clarifyRef?: React.Ref<HTMLButtonElement>;
  openSemantics: (selection: SemanticSelection) => void; retry?: () => void; retryId?: string;
}) {
  const { context, status, calls, clarification, answered, skill } = round;
  const current = latestMatching(calls, (call) => call.status === 'running');
  const totals = latestMatching(calls, (call) => call.tool === 'query_metrics');
  const summary = totals && totalsText(evidenceOutput(totals));
  const question = clarification?.question ?? answered?.question;
  const reply = clarification?.answer ?? (!clarification ? answered?.answer : undefined);
  const phase = current ? callLabel(current) : calls.length ? '整理已返回的结果' : '准备查询范围';
  const StatusIcon = status === 'running' ? ListTree : status === 'waiting' && !clarification?.answer ? CircleHelp
    : status === 'failed' ? CircleX : status === 'cancelled' || status === 'partial' ? CircleMinus : CircleCheck;
  const drafts = [...(round.drafts ?? []), ...calls.flatMap((call) => {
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
      <li>
        <h3>发起分析</h3>
        <p>{context.storeName} · {metrics[context.metric]}</p>
        <p>本期 {formatRange(context.current)} · 对比 {formatRange(context.previous)}</p>
        <p>{context.sourceLabel} · 数据版本 <code>{context.datasetId}</code>{context.metricVersion && ` · 口径 ${context.metricVersion}`}</p>
        {(context.filters.channel || context.filters.timeRange || context.filters.timeSlot) && <p>{[
          context.filters.channel,
          context.filters.timeRange ? formatMinuteRange(context.filters.timeRange) : context.filters.timeSlot ? slotLabel(context.filters.timeSlot, context.rules) : '',
        ].filter(Boolean).join(' · ')}</p>}
        {skill && <p>技能 {skill.name} · {{ selected: '等待加载', loaded: '已加载说明', unavailable: '未能加载' }[skill.status]}</p>}
      </li>
      {question && <li>
        <h3>澄清</h3><p>{analysisMessageText(question)}</p>
        {reply && <p>店主回答 {reply}</p>}
        {clarify && <button type="button" className="text-button process-link" ref={clarifyRef} onClick={clarify}>补充信息 <ArrowRight size={14} aria-hidden="true" /></button>}
        {answered && clarification && <p>上一问的回答 {answered.answer}</p>}
      </li>}
      {(calls.length > 0 || round.insight) && <li>
        <h3>查数与诊断</h3>
        {summary && <p>{summary}</p>}
        {round.insight && <p>{round.insight.body}</p>}
        {calls.length > 0 && <div className="process-tools"><h4>查数过程</h4>
          <ToolTrace calls={calls} taskId={taskId} openSemantics={openSemantics} retry={retry} retryId={retryId} /></div>}
      </li>}
      {round.action && <li><h3>行动建议</h3><p>{round.action.type} · {round.action.title}</p><p>{round.action.detail}</p></li>}
      {(round.followUp || drafts.length > 0) && <li>
        <h3>回看与积累</h3>
        {round.followUp && <p>{round.followUp}</p>}
        {drafts.map((draft) => <p key={draft.id}><button type="button" className="text-button" onClick={() => openSemantics({ tab: 'memory', entry: draft.id, taskId })}>{draft.title}</button> · 已生成待确认草稿</p>)}
      </li>}
    </ol>
  </details>;
});
