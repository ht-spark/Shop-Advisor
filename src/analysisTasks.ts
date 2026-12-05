import { analyze, demoDataset, type ActionStatus, type Call, type Confirmation, type Report, type reviewAction } from './demo';
import { dimensions, makeContext, metricKeys, sceneKeys, type Context, type Metric, type Period } from './orders';
import { emptyStoreDatasetId, type SemanticSnapshot, type StoreDeletion } from './semantics';
import type { PiClarification, WorkbookAttachment } from './piApi';
import { finishTraceCalls, type AnalysisRound } from './analysisTrace';
import { cleanEdition } from './buildEdition';

export type Message = { author: 'user' | 'assistant'; text: string };
export type Draft = { prompt: string; metric?: Metric; period?: Period; issue?: SemanticSnapshot['issues'][number] };
export type Diagnosis = {
  report: Report;
  roundId?: string;
  engine?: 'pi';
  status?: ActionStatus;
  confirmation?: Confirmation;
  review?: ReturnType<typeof reviewAction>;
};
export type AnalysisTask = {
  id: string;
  prompt: string;
  storeId?: string;
  title?: string;
  messages: Message[];
  context: Context;
  updatedAt?: string;
  draft?: Draft;
  memoryNote?: string;
  clarification?: PiClarification;
  diagnosis?: Diagnosis;
  piSession?: { id: string; datasetId: string };
  workbooks?: WorkbookAttachment[];
  calls?: Call[];
  rounds?: AnalysisRound[];
  notice?: string;
};

export const taskStorageKey = 'shop-advisor-demo.tasks.v1';
export const selectedTaskKey = 'shop-advisor-demo.selected-task';
export const legacyTaskKeys = ['shop-advisor-demo.records.v2', 'shop-advisor-demo.records.v1'];

export function taskWasDeleted(task: Partial<AnalysisTask> & { report?: Report }, deletion: StoreDeletion) {
  return task.storeId === deletion.storeId || Boolean(task.id && deletion.taskIds.includes(task.id))
    || [task.context, task.report?.context, task.diagnosis?.report?.context, ...(Array.isArray(task.rounds) ? task.rounds.map(({ context }) => context) : [])]
      .some((context) => context && ((context.analysisStoreId ?? context.storeId) === deletion.storeId
        || context.datasetId === emptyStoreDatasetId(deletion.storeId) || deletion.datasetIds.includes(context.datasetId)));
}

export function taskBelongsToStore(task: AnalysisTask, storeId: string, bindings: Record<string, string>) {
  const belongs = (context: Context) =>
    (context.analysisStoreId ?? bindings[context.datasetId] ?? context.storeId) === storeId
    && (!bindings[context.datasetId] || bindings[context.datasetId] === storeId);
  return (!task.storeId || task.storeId === storeId)
    && belongs(task.context) && (!task.diagnosis || belongs(task.diagnosis.report.context))
    && (task.rounds ?? []).every(({ context }) => belongs(context));
}

export function taskTitle(task: AnalysisTask) {
  return typeof task.title === 'string' && task.title.trim() ? task.title : task.prompt;
}

export function resultMessage(report: Report) {
  if (report.detailStatus === 'error') return '周期指标已查到。明细查询超时，可以在诊断结果里重试。';
  if (report.detailStatus === 'missing') return `${report.insight.title}。${report.insight.body}`;
  const dimension = report.dimension === 'product_mix' ? '商品组合' : dimensions[report.dimension];
  return `${report.insight.title}。我先对比了三个经营指标，再按${dimension}查看明细。`;
}

export function readTasks(): AnalysisTask[] {
  try {
    const saved = localStorage.getItem(taskStorageKey);
    if (saved) {
      const tasks = JSON.parse(saved) as AnalysisTask[];
      return Array.isArray(tasks) ? tasks.filter((task) => task?.id && task.prompt && Array.isArray(task.messages) && task.context?.datasetId).map((task) => ({
        ...task, rounds: task.rounds?.map((round): AnalysisRound => round.status === 'running'
          ? { ...round, status: 'cancelled', notice: '页面已关闭或刷新，本轮执行中断。', calls: finishTraceCalls(round.calls, true) }
          : round),
      })) : [];
    }
    if (cleanEdition) return [];
    const legacy: unknown = JSON.parse(legacyTaskKeys.map((key) => localStorage.getItem(key)).find((value) => value !== null) ?? '[]');
    if (!Array.isArray(legacy)) return [];
    return legacy.flatMap((item) => {
      if (!item || typeof item.id !== 'string' || typeof item.prompt !== 'string' || !item.report?.context || !Array.isArray(item.report.calls)) return [];
      let report: Report = item.report;
      const previous = item.report.context;
      if (!previous.datasetId || !report.summary?.coverage) {
        if (!sceneKeys.includes(previous.scene) || !metricKeys.includes(previous.metric) || (previous.days !== 7 && previous.days !== 14)) return [];
        const dataset = demoDataset(previous.scene);
        const context = makeContext(dataset, previous.days, previous.metric);
        const initial = analyze(dataset, context);
        report = initial.detailStatus === 'error' && report.detailStatus === 'ok' ? analyze(dataset, context, initial) : initial;
      }
      const diagnosis: Diagnosis = { report, status: item.status, confirmation: item.confirmation, review: item.review, engine: item.engine };
      return [{ id: item.id, prompt: item.prompt, context: report.context, diagnosis, messages: [
        { author: 'user', text: item.prompt },
        { author: 'assistant', text: (typeof item.answer === 'string' && item.answer) || resultMessage(report) },
      ] }];
    });
  } catch {
    return [];
  }
}
