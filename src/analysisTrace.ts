import type { MemoryReference } from './semantics';
import type { actionFor, Call, Report } from './demo';
import type { ActionRecord } from './evolution';
import type { Context, Dimension } from './orders';

export const intentTool = 'understand_intent';
export const delegationTool = 'delegate_tasks';
export const subtaskTrace = 'analysis_subtask';
export const evidenceTool = 'use_analysis_evidence';

export type TraceCall = Omit<Call, 'id' | 'status' | 'output'> & {
  id: string;
  status: Call['status'] | 'running' | 'cancelled';
  output?: unknown;
};

export type SkillTrace = { name: string; status: 'selected' | 'loaded' | 'unavailable' };

export type AnalysisRound = {
  id: string;
  messageIndex: number;
  context: Context;
  status: 'running' | 'waiting' | 'complete' | 'partial' | 'failed' | 'cancelled';
  calls: TraceCall[];
  clarification?: { question: string; answer?: string };
  memories?: MemoryReference[];
  memoryContextId?: string;
  answered?: { question: string; answer: string };
  skill?: SkillTrace;
  insight?: Report['insight'];
  action?: Pick<ReturnType<typeof actionFor>, 'title' | 'type' | 'detail'>;
  followUp?: string;
  registered?: boolean;
  engine?: 'pi';
  available?: Dimension[];
  actionHistory?: ActionRecord[];
  drafts?: { id: string; title: string; experience?: boolean }[];
  notice?: string;
};

export function saveRound(rounds: AnalysisRound[] | undefined, round: AnalysisRound) {
  const previous = rounds ?? [];
  return previous.some(({ id }) => id === round.id)
    ? previous.map((item) => item.id === round.id ? round : item)
    : [...previous, round];
}

export function updateTraceCall(calls: TraceCall[], call: TraceCall) {
  return calls.some(({ id }) => id === call.id)
    ? calls.map((item) => item.id === call.id ? call : item)
    : [...calls, call];
}

export function finishTraceCalls(calls: TraceCall[], cancelled: boolean) {
  return calls.map((call): TraceCall => call.status === 'running'
    ? { ...call, status: cancelled ? 'cancelled' : 'error' }
    : call);
}

export function latestMatching<T>(items: readonly T[] | undefined, matches: (item: T) => boolean) {
  return items?.slice().reverse().find(matches);
}

export function showTrace(roundId: string, callId?: string) {
  const section = document.getElementById(`analysis-round-${roundId}`);
  if (!(section instanceof HTMLDetailsElement)) return;
  section.open = true;
  const call = callId && (document.getElementById(`analysis-call-${callId}`) ?? document.getElementById(`analysis-action-${callId}`));
  if (call instanceof HTMLDetailsElement) {
    call.open = true;
    let ancestor = call.parentElement?.closest('details');
    while (ancestor instanceof HTMLDetailsElement && ancestor !== section && section.contains(ancestor)) {
      ancestor.open = true;
      ancestor = ancestor.parentElement?.closest('details');
    }
  }
  const target = (call || section).querySelector('summary');
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'nearest' });
}
