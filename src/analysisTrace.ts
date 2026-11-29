import type { actionFor, Call, Report } from './demo';
import type { Context } from './orders';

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
  answered?: { question: string; answer: string };
  skill?: SkillTrace;
  insight?: Report['insight'];
  action?: Pick<ReturnType<typeof actionFor>, 'title' | 'type' | 'detail'>;
  followUp?: string;
  drafts?: { id: string; title: string }[];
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
