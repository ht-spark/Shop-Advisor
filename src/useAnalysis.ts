import { useEffect, useRef, useState } from 'react';
import { type AnalysisTask, type Diagnosis, type Draft, type Message, readTasks, resultMessage, selectedTaskKey, taskBelongsToStore, taskWasDeleted, taskStorageKey } from './analysisTasks';
import { actionFor, actionStatuses, analyze, demoDataset, reviewAction, type ActionStatus, type Call, type Confirmation, type Report } from './demo';
import { delegationTool, evidenceTool, finishTraceCalls, intentTool, latestMatching, saveRound, subtaskTrace, updateTraceCall, type AnalysisRound } from './analysisTrace';
import { dateCount, dayOptions, dimensions, formatRange, isDate, makeContext, metricKeys, metrics, sceneKeys, type Context, type Dataset, type Metric, type Period } from './orders';
import { streamPi, type Clarification, type PiClarification, type SavedModel, type PiAttachment } from './piApi';
import { emptyStoreDatasetId, matchingMetricDefinitions, matchingMetrics, type SemanticEntry, type StoreDeletion } from './semantics';
import { analyzeRound, matchAction } from './semanticsApi';
import type { ActionRecord, ExperienceDraft } from './evolution';
import type { ThinkingLevel } from './modelOptions';
import { cleanEdition } from './buildEdition';

type Activity = { engine: 'rules' | 'pi'; answer?: string; calls?: Call[]; notice?: string };
type Job = { engine: Activity['engine']; cancel: () => void };

const emptyMessages: Message[] = [];
const emptyCalls: Call[] = [];
function readPeriod(text: string, current: Context['current']): Period | undefined {
  const input = text.normalize('NFKC').replace(/\s/g, '');
  if (/用(任务|看板)日期/.test(input)) return current;
  const dates = input.match(/\d{4}-\d{2}-\d{2}/g);
  if (dates?.length === 2 && dates.every(isDate) && dates[0] <= dates[1]) {
    const range = { start: dates[0], end: dates[1] };
    if (dateCount(range) <= 366) return range;
  }
  const oneWeek = /(?<![\d零一二两三四五六七八九十百])(7天|七天|一周|1周)/.test(input);
  const twoWeeks = /(?<![\d零一二两三四五六七八九十百])(14天|十四天|两周|二周|2周)/.test(input);
  if (oneWeek && !twoWeeks) return 7;
  if (twoWeeks && !oneWeek) return 14;
}

function clarification(draft: Draft, firstMessage: boolean) {
  if (!draft.metric) return firstMessage ? '你想先看哪项？可以从营业额、订单量或客单价开始。' : '请从营业额、订单量和客单价里选一项。';
  return `你想看哪段时间的${metrics[draft.metric]}？请选择具体日期范围。`;
}

function ruleQuestion(task: AnalysisTask, dataset: Dataset): Clarification | undefined {
  const draft = task.draft;
  if (!draft) return;
  if (draft.issue) return { id: `${task.id}-${task.messages.length}`, question: draft.issue.message,
    options: draft.issue.options.map((label) => ({ label, value: label })) };
  const metric = draft.metric;
  const options = metric ? [...dayOptions.map((days) => ({
    label: `近 ${days} 天（${formatRange(makeContext(dataset, days, metric).current, true)}）`, value: `近 ${days} 天`,
  })), { label: `用任务日期（${formatRange(task.context.current, true)}）`, value: '用任务日期' }]
    : metricKeys.map((key) => ({ label: metrics[key], value: metrics[key] }));
  return { id: `${task.id}-${task.messages.length}`, question: task.messages.at(-1)?.text ?? clarification(draft, true), options };
}

function readSelection() {
  try {
    const value = sessionStorage.getItem(selectedTaskKey);
    if (!value) return {};
    if (!value.startsWith('{')) return { legacy: value };
    return JSON.parse(value) as Record<string, string | null>;
  } catch { return {}; }
}

function startTask(prompt: string, context: Context): AnalysisTask {
  return { id: crypto.randomUUID(), prompt, storeId: context.analysisStoreId, context, messages: [] };
}

function startRound(task: AnalysisTask, context: Context, skill?: string): AnalysisRound {
  const waiting = task.rounds?.at(-1)?.clarification;
  return {
    id: crypto.randomUUID(), messageIndex: task.messages.length + 1, context, status: 'running', calls: [],
    answered: waiting && !waiting.answer ? { question: waiting.question, answer: '' } : undefined,
    skill: skill ? { name: skill, status: 'selected' } : undefined,
  };
}

function recordRound(task: AnalysisTask, round: AnalysisRound, answered?: string) {
  let rounds = task.rounds;
  if (round.answered && answered) {
    const previous = latestMatching(rounds, (item) => item.id !== round.id && item.clarification?.question === round.answered?.question && !item.clarification?.answer);
    if (previous?.clarification) rounds = saveRound(rounds, { ...previous, clarification: { ...previous.clarification, answer: answered } });
  }
  return { ...task, rounds: saveRound(rounds, round) };
}

function reportRound(round: AnalysisRound, report: Report): AnalysisRound {
  const partial = report.detailStatus !== 'ok' || round.calls.some((call) => call.status === 'error' || call.status === 'missing');
  return { ...round, context: report.context, available: report.semantics?.available, insight: report.insight, status: partial ? 'partial' : 'complete',
    memories: round.memories ?? report.semantics?.memories, memoryContextId: round.memoryContextId ?? report.semantics?.id,
    action: report.detailStatus === 'error' || report.diagnosisOnly ? undefined : actionFor(report) };
}

export function useAnalysis(dataset: Dataset, baseContext: Context, imports: Dataset[], model: SavedModel | null, thinkingLevel?: ThinkingLevel, entries: SemanticEntry[] = [], bindings: Record<string, string> = {}) {
  const [tasks, setTasks] = useState(readTasks);
  const [selections, setSelections] = useState<Record<string, string | null | undefined>>(readSelection);
  const [activities, setActivities] = useState<Record<string, Activity>>({});
  const [storageError, setStorageError] = useState(false);
  const jobs = useRef(new Map<string, Job>());
  const deletedStores = useRef(new Map<string, StoreDeletion>());
  const storeId = baseContext.analysisStoreId;
  const storeTasks = storeId ? tasks.filter((item) => taskBelongsToStore(item, storeId, bindings)) : [];
  const task = storeId ? storeTasks.find((item) => item.id === (Object.hasOwn(selections, storeId) ? selections[storeId] : selections.legacy)) : undefined;
  const activity = task && activities[task.id];
  const active = task?.diagnosis;
  const analysisDataset = storeId ? (task ? findDataset(task.context.datasetId) : dataset) : undefined;
  const question = task?.clarification ?? (!cleanEdition && task && analysisDataset ? ruleQuestion(task, analysisDataset) : undefined);

  useEffect(() => {
    try {
      localStorage.setItem(taskStorageKey, JSON.stringify(tasks));
      setStorageError(false);
    } catch { setStorageError(true); }
  }, [tasks]);

  useEffect(() => {
    try {
      sessionStorage.setItem(selectedTaskKey, JSON.stringify(selections));
    } catch { /* Task selection remains available in this tab. */ }
  }, [selections]);

  useEffect(() => {
    const runningJobs = jobs.current;
    return () => {
      for (const job of runningJobs.values()) job.cancel();
      runningJobs.clear();
    };
  }, []);

  function findDataset(id: string) {
    if (id === dataset.id) return dataset;
    if (storeId && id === emptyStoreDatasetId(storeId)) {
      return { ...dataset, id, completeDates: [], orders: [] };
    }
    if (bindings[id] !== storeId) return;
    const scene = !cleanEdition && sceneKeys.find((key) => id === `demo-${key}`);
    return scene ? demoDataset(scene) : imports.find((item) => item.id === id);
  }

  function updateTask(id: string, update: (value: AnalysisTask) => AnalysisTask, initial?: AnalysisTask) {
    const updatedAt = new Date().toISOString();
    setTasks((current) => {
      const previous = current.find((item) => item.id === id) ?? initial;
      if (!previous || [...deletedStores.current.values()].some((deletion) => taskWasDeleted(previous, deletion))) return current;
      return [{ ...update(previous), updatedAt }, ...current.filter((item) => item.id !== id)];
    });
  }

  function append(target: AnalysisTask, messages: Message[], change: Partial<AnalysisTask> = {}) {
    updateTask(target.id, (item) => ({ ...item, ...change, messages: [...item.messages, ...messages] }), target);
    const owner = target.context.analysisStoreId;
    if (owner) setSelections((current) => ({ ...current, [owner]: target.id }));
  }

  function finishJob(id: string) {
    jobs.current.delete(id);
    setActivities((current) => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  async function runRules(id: string, selected: Dataset, round: AnalysisRound, retry?: Report, expression = '', retryRoundId?: string, userMessage?: string) {
    if (jobs.current.has(id)) return;
    const controller = new AbortController();
    const job: Job = { engine: 'rules', cancel: () => controller.abort() };
    jobs.current.set(id, job);
    setActivities((current) => ({ ...current, [id]: { engine: 'rules' } }));
    const context = { ...round.context, analysisStoreId: round.context.analysisStoreId ?? storeId };
    try {
      const result = retry && !retryRoundId ? { snapshot: retry.semantics!, report: undefined, newCalls: undefined }
        : await analyzeRound(id, round.id, tasks.find((item) => item.id === id)?.prompt ?? expression, selected, context, expression, retryRoundId, controller.signal, userMessage, round.answered?.question);
      const { snapshot } = result;
      if (jobs.current.get(id) !== job) return;
      if (snapshot) round = { ...round, memories: snapshot.memories, memoryContextId: snapshot.id };
      const issue = snapshot?.issues[0];
      if (issue) {
        updateTask(id, (item) => ({ ...recordRound(item, { ...round, status: 'waiting', clarification: { question: issue.message } }), draft: { prompt: expression, metric: context.metric, period: context.current, issue },
          messages: [...item.messages, { author: 'assistant', text: issue.message }] }));
        return;
      }
      // Older tasks can still retry locally when their original server evidence predates round storage.
      const report = retry && !retryRoundId ? analyze(selected, retry.context, retry, snapshot) : result.report!;
      const newCalls = retry && !retryRoundId ? report.calls.slice(retry.calls.length).map((call) => ({ ...call, id: crypto.randomUUID(), retryOf: retry.calls.at(-1)?.id })) : result.newCalls!;
      const finished = reportRound({ ...round, calls: newCalls.map((call) => ({ ...call, id: call.id ?? crypto.randomUUID() })), registered: Boolean(report.semantics?.id && (!retry || retryRoundId)) }, report);
      updateTask(id, (item) => ({ ...recordRound(item, finished), context: report.context, diagnosis: { report, roundId: round.id }, calls: undefined, notice: undefined,
        messages: [...item.messages, { author: 'assistant', text: resultMessage(report) }] }));
    } catch (error) {
      if (jobs.current.get(id) === job) {
        const notice = error instanceof Error ? error.message : '暂时无法查询经营数据，请重试。';
        updateTask(id, (item) => ({ ...recordRound(item, { ...round, status: 'failed', notice }), notice }));
      }
    } finally {
      if (jobs.current.get(id) === job) finishJob(id);
    }
  }

  async function runPi(target: AnalysisTask, message: string, selected: Dataset, context: Context, attachments: PiAttachment[] = [], skill?: string, retry?: Report, explicit = false, progressContext?: string) {
    const id = target.id;
    if (!model || jobs.current.has(id)) return;
    context = { ...context, analysisStoreId: context.analysisStoreId ?? storeId };
    const incomingWorkbooks = attachments.filter((file) => 'workbookId' in file);
    const workbooks = incomingWorkbooks.length ? incomingWorkbooks : explicit || retry ? [] : target.workbooks ?? [];
    const command = !target.clarification && !attachments.length && /^\/(help|session|compact|reload|export)(\s|$)/.test(message);
    const outgoing = command || incomingWorkbooks.length || !workbooks.length ? attachments : [...attachments, ...workbooks];
    if (outgoing.length > 3) {
      updateTask(id, (item) => ({ ...item, notice: '本轮连同已上传的 Excel 最多使用三个附件。' }));
      return;
    }
    const session = target.piSession?.datasetId === selected.id ? target.piSession : { id: crypto.randomUUID(), datasetId: selected.id };
    const controller = new AbortController();
    const job: Job = { engine: 'pi', cancel: () => controller.abort() };
    jobs.current.set(id, job);
    setActivities((current) => ({ ...current, [id]: { engine: 'pi' } }));
    const files = attachments.length ? `\n附件：${attachments.map((file) => file.name).join('、')}` : '';
    const userMessage: Message = { author: 'user', text: `${message}${files}` };
    const resume = target.clarification;
    let round: AnalysisRound = { ...startRound(target, context, resume?.skill ?? skill), engine: 'pi' };
    if (resume) round = { ...round, answered: { question: resume.question, answer: message } };
    const persistRound = () => {
      const progress = round;
      updateTask(id, (item) => recordRound(item, progress));
    };
    append(target, resume ? [] : [userMessage], { context: target.context, draft: undefined, notice: undefined, calls: resume?.calls, piSession: session, workbooks,
      rounds: saveRound(target.rounds, round) });
    let answer = '';
    let calls: Call[] = resume?.calls ?? [];
    let notice: string | undefined;
    let report: Report | undefined;
    let waiting: PiClarification | undefined;
    let partial = false;
    let completed = false;
    let frame: number | undefined;
    try {
      await streamPi({ id: session.id, taskId: id, roundId: round.id, previousRoundId: target.diagnosis?.roundId, retryRoundId: retry ? target.rounds?.find((item) => item.id === target.diagnosis?.roundId && item.registered)?.id : undefined, explicit, modelId: model.id, thinkingLevel, history: target.messages.slice(-24).map(({ author, text }) => ({ author, text: text.slice(-4000) })),
        prompt: message, progressContext, dataset: selected, context, attachments: outgoing, skill: resume?.skill ?? skill, retry, resume }, (event) => {
        if (controller.signal.aborted || jobs.current.get(id) !== job) return;
        if (event.type === 'text') answer += event.delta;
        else if (event.type === 'call' || event.type === 'call-start') {
          const { call } = event;
          if (event.type === 'call') {
            calls = event.call.id && calls.some(({ id }) => id === event.call.id)
              ? calls.map((item) => item.id === event.call.id ? event.call : item) : [...calls, event.call];
            if (call.tool === 'query_metrics' && call.requested && call.input.datasetId === selected.id) {
              round = { ...round, context: call.input as Context };
            }
          }
          round = { ...round, calls: updateTraceCall(round.calls, { ...call, id: call.id ?? crypto.randomUUID() }) };
          persistRound();
        } else if (event.type === 'call-skipped') {
          round = { ...round, calls: round.calls.filter(({ id }) => id !== event.id) };
          persistRound();
        } else if (event.type === 'skill') {
          round = { ...round, skill: event.skill };
          persistRound();
        }
        else if (event.type === 'notice') notice = event.message;
        else if (event.type === 'done') {
          report = event.report; waiting = event.clarification; partial = Boolean(event.partial);
          round = { ...round, memories: event.memories, memoryContextId: event.memoryContextId };
          return;
        }
        if (frame === undefined) frame = window.requestAnimationFrame(() => {
          frame = undefined;
          if (controller.signal.aborted || jobs.current.get(id) !== job) return;
          const state: Activity = { engine: 'pi', answer, calls, notice };
          setActivities((current) => ({ ...current, [id]: state }));
        });
      }, controller.signal);
      completed = true;
    } catch (error) {
      notice = controller.signal.aborted ? '已停止生成。' : error instanceof Error ? error.message : '模型请求失败。';
    } finally {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (jobs.current.get(id) === job) {
        const visibleReport = report ?? waiting?.report;
        const diagnosis = report ? { report, engine: 'pi' as const, roundId: round.id } : undefined;
        const response = waiting ? [answer, answer.includes(waiting.question) ? '' : waiting.question].filter(Boolean).join('\n\n')
          : answer || (report ? resultMessage(report) : '');
        updateTask(id, (item) => {
          const messages = [...item.messages];
          if (resume && completed) messages.push(userMessage);
          const finalRound: AnalysisRound = { ...round, messageIndex: messages.length, calls: finishTraceCalls(round.calls, controller.signal.aborted), notice };
          if (response && (!resume || completed)) messages.push({ author: 'assistant', text: response });
          const hasEvidence = finalRound.calls.some((call) => ![intentTool, delegationTool, evidenceTool, subtaskTrace].includes(call.tool)
            && (call.status === 'ok' || call.status === 'missing'));
          const result = visibleReport ? reportRound(finalRound, visibleReport) : finalRound;
          if (!waiting && report?.semantics?.id) result.registered = true;
          if (waiting) Object.assign(result, { status: 'waiting', action: undefined, clarification: { question: waiting.question } });
          else if (!completed) result.status = controller.signal.aborted ? 'cancelled' : hasEvidence ? 'partial' : 'failed';
          else if (partial) result.status = 'partial';
          else if (!visibleReport) result.status = finalRound.calls.some((call) => call.status === 'error' || call.status === 'missing') ? 'partial' : 'complete';
          const updated = recordRound(item, result, resume && completed ? message : undefined);
          if (resume && !completed) return { ...updated, notice, calls: resume.calls };
          return { ...updated, context: report?.context ?? item.context, diagnosis: diagnosis ?? item.diagnosis, notice, clarification: waiting,
            calls: waiting?.calls ?? (!report && calls.length ? calls : undefined), messages };
        });
        finishJob(id);
      }
    }
  }

  function begin(metric: Metric, prompt = `帮我看看${metrics[metric]}为什么变化。`, dashboardContext?: Context, selected = dataset) {
    const context = dashboardContext ?? { ...baseContext, metric };
    if (!storeId || context.analysisStoreId !== storeId || selected.id !== dataset.id || (cleanEdition && !model)) return;
    const next = startTask(prompt, context);
    if (model) {
      void runPi(next, `${prompt}\n请分析${formatRange(context.current)}的${metrics[metric]}。`, selected, context, [], undefined, undefined, true);
    } else if (!cleanEdition) {
      const round = startRound(next, context);
      append(next, [{ author: 'user', text: prompt }], { rounds: [round] });
      void runRules(next.id, selected, round);
    }
  }

  function continueRules(target: AnalysisTask, next: Draft, userText: string, selected: Dataset) {
    const message: Message = { author: 'user', text: userText };
    const round = startRound(target, target.context);
    if (round.answered) round.answered.answer = userText;
    if (next.metric && next.period) {
      const context = { ...makeContext(selected, next.period, next.metric, target.context.filters),
        storeId: target.context.storeId, storeName: target.context.storeName, analysisStoreId: storeId };
      const issue = target.draft?.issue;
      const expression = issue?.field === 'channel' ? userText : issue ? `${next.prompt} ${userText}` : next.prompt;
      if (issue?.field === 'channel') context.filters = { ...context.filters, channel: userText };
      round.context = context;
      append(target, [message], { draft: undefined, notice: undefined, rounds: recordRound(target, round, userText).rounds });
      void runRules(target.id, selected, round, undefined, expression, undefined, userText);
    } else {
      const question = clarification(next, !target.draft);
      const waiting: AnalysisRound = { ...round, status: 'waiting', clarification: { question } };
      append(target, [message, { author: 'assistant', text: question }], { draft: next, notice: undefined, rounds: recordRound(target, waiting, userText).rounds });
    }
  }

  function send(text: string, attachments: PiAttachment[] = [], skill?: string, progressContext?: string) {
    const prompt = text.trim();
    if (!prompt || (task && jobs.current.has(task.id)) || (cleanEdition && !model)) return;
    if (!analysisDataset) {
      if (task) updateTask(task.id, (item) => ({ ...item, notice: '找不到这个任务使用的经营数据，请重新导入该订单文件。' }));
      return;
    }
    const context = task ? { ...task.context, storeId: baseContext.storeId, storeName: baseContext.storeName, analysisStoreId: storeId }
      : { ...baseContext, metric: 'revenue' as const };
    const target = task ?? startTask(prompt, context);
    if (target.clarification && !model) { updateTask(target.id, (item) => ({ ...item, notice: '请选择一个模型后继续补充信息。' })); return; }
    if (model && (cleanEdition || !target.draft)) { void runPi(target, prompt, analysisDataset, context, attachments, skill, undefined, false, progressContext); return; }
    if (cleanEdition) return;
    if (progressContext && !target.draft) {
      append(target, [{ author: 'user', text: prompt }, { author: 'assistant', text: '已带入正在跟踪的方案和最近的回看记录。规则演示支持记录你决定调整的做法。' }], { notice: undefined });
      return;
    }
    const storeEntries = entries;
    const customMetrics = target.draft ? [] : matchingMetricDefinitions(prompt, storeEntries);
    if (customMetrics.length) {
      const definitions = customMetrics.map((entry) => `**${entry.title}**　${entry.description}\n\n单位 ${entry.unit}，所需数据 ${entry.dataFields}。`).join('\n\n');
      append(target, [{ author: 'user', text: prompt }, { author: 'assistant', text: `${definitions}\n\n当前可查询营业额、订单量和客单价。自定义口径可供参考。` }], { notice: undefined });
      return;
    }
    const draft = target.draft;
    const matchedMetrics = matchingMetrics(prompt, storeEntries);
    const next = { prompt: draft?.prompt ?? prompt, metric: draft?.metric ?? (matchedMetrics.length === 1 ? matchedMetrics[0] : undefined), period: draft?.period ?? readPeriod(prompt, context.current) };
    continueRules(target, next, prompt, analysisDataset);
  }

  function retry() {
    if (!task || question || !active || active.report.detailStatus !== 'error' || jobs.current.has(task.id)) return;
    const report = active.report;
    const previous = findDataset(report.context.datasetId);
    if (!previous || ((cleanEdition || active.engine === 'pi') && !model)) {
      const notice = previous ? '请先配置模型，再重试查询。' : '找不到上次查询使用的经营数据。';
      updateTask(task.id, (item) => ({ ...item, notice }));
    } else if (cleanEdition || active.engine === 'pi') {
      void runPi(task, `请重新查询${metrics[report.context.metric]}的${dimensions[report.dimension]}明细。`, previous, report.context, [], undefined, report);
    } else if (!cleanEdition) {
      const round = startRound(task, report.context);
      append(task, [{ author: 'user', text: `重试${dimensions[report.dimension]}明细查询` }], { notice: undefined, rounds: saveRound(task.rounds, round) });
      void runRules(task.id, previous, round, report, '', active.roundId && task.rounds?.find(({ id }) => id === active.roundId)?.registered ? active.roundId : undefined);
    }
  }

  function recheck() {
    if (!task || question || !active || jobs.current.has(task.id) || (cleanEdition && !model)) return;
    const metric = active.report.context.metric;
    const context = { ...baseContext, metric };
    const message = `用当前看板条件重新分析${metrics[metric]}。`;
    if (active.report.context.storeId !== storeId) {
      begin(metric, message);
      return;
    }
    if (model) {
      void runPi({ ...task, context }, message, dataset, context, [], undefined, undefined, true);
    } else if (!cleanEdition) {
      const round = startRound(task, context);
      append(task, [{ author: 'user', text: message }], { context, draft: undefined, notice: undefined, calls: undefined, rounds: saveRound(task.rounds, round) });
      void runRules(task.id, dataset, round);
    }
  }

  function recoverEvidence() {
    if (!task || !active || question || jobs.current.has(task.id)) return;
    const original = findDataset(active.report.context.datasetId);
    if (!original) return;
    const context = { ...active.report.context, analysisStoreId: storeId };
    const message = '按原诊断范围重新查数，补齐反馈依据。';
    if (cleanEdition) {
      if (model) void runPi(task, message, original, context, [], undefined, undefined, true);
      return;
    }
    const round = startRound(task, context);
    append(task, [{ author: 'user', text: message }], { notice: undefined, rounds: saveRound(task.rounds, round) });
    void runRules(task.id, original, round);
  }

  function updateDiagnosis(change: (item: Diagnosis) => Diagnosis) {
    if (!task || !active) return;
    updateTask(task.id, (item) => {
      if (!item.diagnosis) return item;
      const diagnosis = change(item.diagnosis);
      const { report, confirmation, status, review } = diagnosis;
      const round = item.rounds?.find(({ id }) => id === diagnosis.roundId);
      if (!round) return { ...item, diagnosis };
      const calls = round.calls.filter((call) => call.tool !== 'review_action');
      if (review) calls.push({ ...review.call, id: `${round.id}-review` });
      const action = report.detailStatus === 'error' ? undefined : actionFor(report, confirmation);
      const followUp = [status && actionStatuses[status], review?.text].filter(Boolean).join(' · ');
      return { ...recordRound(item, { ...round, calls, action, followUp }), diagnosis };
    });
  }

  function renameTask(id: string, name: string) {
    const title = name.trim();
    if (!title || !storeTasks.some((item) => item.id === id)) return;
    setTasks((current) => current.map((item) => item.id === id ? { ...item, title } : item));
  }

  function deleteTask(id: string) {
    if (!storeId || !storeTasks.some((item) => item.id === id)) return;
    const job = jobs.current.get(id);
    finishJob(id);
    job?.cancel();
    setTasks((current) => current.filter((item) => item.id !== id));
    if (task?.id === id) setSelections((current) => ({ ...current, [storeId]: null }));
  }

  function purgeTasks(deletion: StoreDeletion) {
    deletedStores.current.set(deletion.storeId, deletion);
    const removed = new Set([...deletion.taskIds, ...tasks.filter((task) => taskWasDeleted(task, deletion)).map(({ id }) => id)]);
    for (const id of removed) {
      const job = jobs.current.get(id);
      if (job) { finishJob(id); job.cancel(); }
    }
    setTasks((current) => current.some((task) => taskWasDeleted(task, deletion)) ? current.filter((task) => !taskWasDeleted(task, deletion)) : current);
    setSelections((current) => Object.fromEntries(Object.entries(current).filter(([key, value]) => key !== deletion.storeId && (!value || !removed.has(value)))));
  }

  return {
    task, tasks: storeTasks, activities: Object.fromEntries(storeTasks.flatMap(({ id }) => activities[id] ? [[id, activities[id]]] : [])), active, begin, send, retry, recheck, recoverEvidence, model, analysisDataset, storageError, renameTask, deleteTask, purgeTasks,
    messages: task?.messages ?? emptyMessages, liveAnswer: activity?.answer, question, pending: Boolean(activity), generating: activity?.engine === 'pi',
    liveCalls: activity?.calls ?? task?.calls ?? emptyCalls, notice: activity?.notice ?? task?.notice,
    recordDraft: (entry: SemanticEntry) => {
      if (!task || !active?.roundId) return;
      updateTask(task.id, (item) => {
        const round = item.rounds?.find(({ id }) => id === active.roundId);
        if (!round) return item;
        return recordRound(item, { ...round, drafts: [...(round.drafts ?? []).filter(({ id }) => id !== entry.id), { id: entry.id, title: entry.title }] });
      });
    },
    trackEvolution: (taskId: string, roundId: string, action?: ActionRecord, draft?: ExperienceDraft) => updateTask(taskId, (item) => {
      const round = item.rounds?.find(({ id }) => id === roundId);
      if (!round) return item;
      const review = action?.review;
      const actionHistory = [...(round.actionHistory ?? []).filter(({ id }) => id !== action?.id), ...(action ? [action] : [])];
      const calls = review && !round.calls.some(({ id }) => id === review.id) ? [...round.calls, { id: review.id,
        tool: 'review_action' as const, label: '行动指标回看', status: review.evaluation === 'insufficient' ? 'missing' as const : 'ok' as const,
        input: { ...action.context, actionId: action.id, current: review.observation.period, previous: review.baseline.period, watch: review.metric,
          observationDatasetId: review.observation.datasetId, baselineDatasetId: review.baseline.datasetId }, output: review }] : round.calls;
      return recordRound(item, { ...round, calls, actionHistory, action: action?.plan ?? round.action,
        followUp: action?.status ? actionStatuses[action.status] + (review ? ' · 已回看指标' : '') : round.followUp,
        drafts: draft ? [...(round.drafts ?? []).filter(({ id }) => id !== draft.id), { id: draft.id, title: draft.entry.title, experience: true }] : round.drafts });
    }),
    reviewDatasets: imports.filter(({ id }) => bindings[id] === storeId),
    clearMemoryNote: (id: string) => updateTask(id, (item) => ({ ...item, memoryNote: undefined })),
    newTask: () => { if (storeId) setSelections((current) => ({ ...current, [storeId]: null })); },
    openTask: (id: string) => {
      if (storeId && storeTasks.some((item) => item.id === id)) setSelections((current) => ({ ...current, [storeId]: id }));
    },
    stop: () => { if (task && activity?.engine === 'pi') jobs.current.get(task.id)?.cancel(); },
    confirm: (confirmation: Confirmation) => {
      if (!task || !active || active.confirmation === confirmation) return;
      const report = active.report;
      updateDiagnosis((current) => ({ ...current, confirmation, status: undefined, review: undefined }));
      if (!report.semantics?.id) return;
      void matchAction(task.id, report.semantics.id, confirmation).then((semantics) => {
        updateTask(task.id, (current) => {
          const diagnosis = current.diagnosis;
          if (diagnosis?.confirmation !== confirmation || diagnosis.report.semantics?.id !== semantics.id) return current;
          const report = { ...diagnosis.report, semantics };
          const round = current.rounds?.find(({ id }) => id === diagnosis.roundId);
          return { ...(round ? recordRound(current, { ...round, action: actionFor(report, confirmation) }) : current),
            diagnosis: { ...diagnosis, report } };
        });
      }).catch(() => {});
    },
    setStatus: (status: ActionStatus) => updateDiagnosis((current) => ({ ...current, status, review: status === 'done' ? current.review : undefined })),
    runReview: () => {
      if (!cleanEdition && active?.status === 'done' && active.report.context.sourceKind === 'demo') updateDiagnosis((current) => ({ ...current, review: reviewAction(current.report) }));
    },
  };
}

export type AnalysisState = ReturnType<typeof useAnalysis>;
