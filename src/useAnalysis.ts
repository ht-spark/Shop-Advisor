import { useEffect, useRef, useState } from 'react';
import { type AnalysisTask, type Diagnosis, type Draft, type Message, readTasks, resultMessage, selectedTaskKey, taskStorageKey } from './analysisTasks';
import { analyze, demoDataset, reviewAction, type ActionStatus, type Call, type Confirmation, type Report } from './demo';
import { dateCount, dayOptions, dimensions, formatRange, isDate, makeContext, metricKeys, metrics, sceneKeys, type Context, type Dataset, type Filters, type Metric, type Period } from './orders';
import { streamPi, type Clarification, type PiClarification, type SavedModel, type PiAttachment } from './piApi';
import { matchingMetricDefinitions, matchingMetrics, type SemanticEntry } from './semantics';
import { matchAction, resolveSemantics } from './semanticsApi';
import type { ThinkingLevel } from './modelOptions';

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
  try { return sessionStorage.getItem(selectedTaskKey); } catch { return null; }
}

function startTask(prompt: string, context: Context): AnalysisTask {
  return { id: crypto.randomUUID(), prompt, context, messages: [] };
}

export function useAnalysis(dataset: Dataset, period: Period, filters: Filters, imports: Dataset[], model: SavedModel | null, thinkingLevel?: ThinkingLevel, rules?: Context['rules'], entries: SemanticEntry[] = []) {
  const [tasks, setTasks] = useState(readTasks);
  const [selectedId, setSelectedId] = useState(readSelection);
  const [activities, setActivities] = useState<Record<string, Activity>>({});
  const [storageError, setStorageError] = useState(false);
  const jobs = useRef(new Map<string, Job>());
  const task = tasks.find((item) => item.id === selectedId);
  const activity = task && activities[task.id];
  const active = task?.diagnosis;
  const analysisDataset = task ? findDataset(task.context.datasetId) : dataset;
  const question = task?.clarification ?? (task && analysisDataset ? ruleQuestion(task, analysisDataset) : undefined);

  useEffect(() => {
    try {
      localStorage.setItem(taskStorageKey, JSON.stringify(tasks));
      setStorageError(false);
    } catch { setStorageError(true); }
  }, [tasks]);

  useEffect(() => {
    try {
      if (selectedId) sessionStorage.setItem(selectedTaskKey, selectedId);
      else sessionStorage.removeItem(selectedTaskKey);
    } catch { /* Task selection remains available in this tab. */ }
  }, [selectedId]);

  useEffect(() => {
    const runningJobs = jobs.current;
    return () => {
      for (const job of runningJobs.values()) job.cancel();
      runningJobs.clear();
    };
  }, []);

  function findDataset(id: string) {
    if (id === dataset.id) return dataset;
    const scene = sceneKeys.find((key) => id === `demo-${key}`);
    return scene ? demoDataset(scene) : imports.find((item) => item.id === id);
  }

  function updateTask(id: string, update: (value: AnalysisTask) => AnalysisTask, initial?: AnalysisTask) {
    const updatedAt = new Date().toISOString();
    setTasks((current) => {
      const previous = current.find((item) => item.id === id) ?? initial;
      if (!previous) return current;
      return [{ ...update(previous), updatedAt }, ...current.filter((item) => item.id !== id)];
    });
  }

  function append(target: AnalysisTask, messages: Message[], change: Partial<AnalysisTask> = {}) {
    updateTask(target.id, (item) => ({ ...item, ...change, messages: [...item.messages, ...messages] }), target);
    setSelectedId(target.id);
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

  async function runRules(id: string, selected: Dataset, context: Context, retry?: Report, expression = '') {
    if (jobs.current.has(id)) return;
    const controller = new AbortController();
    const job: Job = { engine: 'rules', cancel: () => controller.abort() };
    jobs.current.set(id, job);
    setActivities((current) => ({ ...current, [id]: { engine: 'rules' } }));
    try {
      const snapshot = retry?.semantics ?? await resolveSemantics(id, selected, context, expression, true, retry?.context.semanticContextId, controller.signal);
      if (jobs.current.get(id) !== job) return;
      const issue = snapshot.issues[0];
      if (issue) {
        updateTask(id, (item) => ({ ...item, draft: { prompt: expression, metric: context.metric, period: context.current, issue },
          messages: [...item.messages, { author: 'assistant', text: issue.message }] }));
        return;
      }
      const report = analyze(selected, snapshot.context, retry, snapshot);
      updateTask(id, (item) => ({ ...item, context: report.context, diagnosis: { report }, calls: undefined, notice: undefined,
        messages: [...item.messages, { author: 'assistant', text: resultMessage(report) }] }));
    } catch (error) {
      if (jobs.current.get(id) === job) updateTask(id, (item) => ({ ...item, notice: error instanceof Error ? error.message : '暂时无法查询经营数据，请重试。' }));
    } finally {
      if (jobs.current.get(id) === job) finishJob(id);
    }
  }

  async function runPi(target: AnalysisTask, message: string, selected: Dataset, context: Context, attachments: PiAttachment[] = [], skill?: string, retry?: Report, explicit = false) {
    const id = target.id;
    if (!model || jobs.current.has(id)) return;
    const session = target.piSession?.datasetId === selected.id ? target.piSession : { id: crypto.randomUUID(), datasetId: selected.id };
    const controller = new AbortController();
    const job: Job = { engine: 'pi', cancel: () => controller.abort() };
    jobs.current.set(id, job);
    setActivities((current) => ({ ...current, [id]: { engine: 'pi' } }));
    const files = attachments.length ? `\n附件：${attachments.map((file) => file.name).join('、')}` : '';
    const userMessage: Message = { author: 'user', text: `${message}${files}` };
    const resume = target.clarification;
    append(target, resume ? [] : [userMessage], { context: target.context, draft: undefined, notice: undefined, calls: resume?.calls, piSession: session });
    let answer = '';
    let calls: Call[] = resume?.calls ?? [];
    let notice: string | undefined;
    let report: Report | undefined;
    let waiting: PiClarification | undefined;
    let completed = false;
    let frame: number | undefined;
    try {
      await streamPi({ id: session.id, taskId: id, explicit, modelId: model.id, thinkingLevel, history: target.messages.slice(-24).map(({ author, text }) => ({ author, text: text.slice(-4000) })),
        prompt: message, dataset: selected, context, attachments, skill: resume?.skill ?? skill, retry, resume }, (event) => {
        if (controller.signal.aborted || jobs.current.get(id) !== job) return;
        if (event.type === 'text') answer += event.delta;
        else if (event.type === 'call') calls = [...calls, event.call];
        else if (event.type === 'notice') notice = event.message;
        else if (event.type === 'done') { report = event.report; waiting = event.clarification; return; }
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
        const diagnosis = report ? { report, engine: 'pi' as const } : undefined;
        const response = waiting ? [answer, answer.includes(waiting.question) ? '' : waiting.question].filter(Boolean).join('\n\n')
          : answer || (report ? resultMessage(report) : '');
        updateTask(id, (item) => {
          if (resume && !completed) return { ...item, notice, calls: resume.calls };
          const messages = [...item.messages];
          if (resume) messages.push(userMessage);
          if (response) messages.push({ author: 'assistant', text: response });
          return { ...item, context: report?.context ?? item.context, diagnosis: diagnosis ?? item.diagnosis, notice, clarification: waiting,
            calls: waiting?.calls ?? (!report && calls.length ? calls : undefined), messages };
        });
        finishJob(id);
      }
    }
  }

  function begin(metric: Metric, prompt = `帮我看看${metrics[metric]}为什么变化。`) {
    const context = { ...makeContext(dataset, period, metric, filters), rules };
    const next = startTask(prompt, context);
    if (model) {
      void runPi(next, `${prompt}\n请分析${formatRange(context.current)}的${metrics[metric]}。`, dataset, context, [], undefined, undefined, true);
    } else {
      append(next, [{ author: 'user', text: prompt }]);
      runRules(next.id, dataset, context);
    }
  }

  function continueRules(target: AnalysisTask, next: Draft, userText: string, selected: Dataset) {
    const message: Message = { author: 'user', text: userText };
    if (next.metric && next.period) {
      append(target, [message], { draft: undefined, notice: undefined });
      const context = makeContext(selected, next.period, next.metric, target.context.filters);
      const issue = target.draft?.issue;
      const expression = issue?.field === 'channel' ? userText : issue ? `${next.prompt} ${userText}` : next.prompt;
      if (issue?.field === 'channel') context.filters = { ...context.filters, channel: userText };
      void runRules(target.id, selected, context, undefined, expression);
    } else {
      append(target, [message, { author: 'assistant', text: clarification(next, !target.draft) }], { draft: next, notice: undefined });
    }
  }

  function send(text: string, attachments: PiAttachment[] = [], skill?: string) {
    const prompt = text.trim();
    if (!prompt || (task && jobs.current.has(task.id))) return;
    if (!analysisDataset) {
      if (task) updateTask(task.id, (item) => ({ ...item, notice: '找不到这个任务使用的经营数据，请重新导入该订单文件。' }));
      return;
    }
    const context = task?.context ?? makeContext(analysisDataset, period, 'revenue', filters);
    const target = task ?? startTask(prompt, context);
    if (target.clarification && !model) { updateTask(target.id, (item) => ({ ...item, notice: '请选择一个模型后继续补充信息。' })); return; }
    if (model && !target.draft) { void runPi(target, prompt, analysisDataset, context, attachments, skill); return; }
    const customMetrics = !target.draft && analysisDataset.id === dataset.id ? matchingMetricDefinitions(prompt, entries) : [];
    if (customMetrics.length) {
      const definitions = customMetrics.map((entry) => `**${entry.title}**　${entry.description}\n\n单位 ${entry.unit}，所需数据 ${entry.dataFields}。`).join('\n\n');
      append(target, [{ author: 'user', text: prompt }, { author: 'assistant', text: `${definitions}\n\n当前可查询营业额、订单量和客单价。自定义口径可供参考。` }], { notice: undefined });
      return;
    }
    if (!target.draft && target.diagnosis?.report.semantics?.id
      && /套餐|活动|推广|接单/.test(prompt) && /暂停|停止|减少|恢复|停单/.test(prompt)) {
      append(target, [{ author: 'user', text: prompt }, { author: 'assistant',
        text: '可以把这次变化记下来。请核实具体事项、起止日期、发生时段和受影响的渠道。' }], { memoryNote: prompt });
      return;
    }
    const draft = target.draft;
    const next = { prompt: draft?.prompt ?? prompt, metric: draft?.metric ?? (matchingMetrics(prompt, entries).length === 1 ? matchingMetrics(prompt, entries)[0] : undefined), period: draft?.period ?? readPeriod(prompt, context.current) };
    continueRules(target, next, prompt, analysisDataset);
  }

  function retry() {
    if (!task || question || !active || active.report.detailStatus !== 'error' || jobs.current.has(task.id)) return;
    const report = active.report;
    const previous = findDataset(report.context.datasetId);
    if (!previous || (active.engine === 'pi' && !model)) {
      const notice = previous ? '请先配置模型，再重试查询。' : '找不到上次查询使用的经营数据。';
      updateTask(task.id, (item) => ({ ...item, notice }));
    } else if (active.engine === 'pi') {
      void runPi(task, `请重新查询${metrics[report.context.metric]}的${dimensions[report.dimension]}明细。`, previous, report.context, [], undefined, report);
    } else {
      runRules(task.id, previous, report.context, report);
    }
  }

  function recheck() {
    if (!task || question || !active || jobs.current.has(task.id)) return;
    const metric = active.report.context.metric;
    const context = { ...makeContext(dataset, period, metric, filters), rules };
    const message = `用当前看板条件重新分析${metrics[metric]}。`;
    if (model) {
      void runPi({ ...task, context }, message, dataset, context, [], undefined, undefined, true);
    } else {
      append(task, [{ author: 'user', text: message }], { context, draft: undefined, notice: undefined, calls: undefined });
      runRules(task.id, dataset, context);
    }
  }

  function updateDiagnosis(change: (item: Diagnosis) => Diagnosis) {
    if (!task || !active) return;
    updateTask(task.id, (item) => ({ ...item, diagnosis: item.diagnosis && change(item.diagnosis) }));
  }

  function renameTask(id: string, name: string) {
    const title = name.trim();
    if (!title) return;
    setTasks((current) => current.map((item) => item.id === id ? { ...item, title } : item));
  }

  function deleteTask(id: string) {
    const job = jobs.current.get(id);
    finishJob(id);
    job?.cancel();
    setTasks((current) => current.filter((item) => item.id !== id));
    setSelectedId((current) => current === id ? null : current);
  }

  return {
    task, tasks, activities, active, begin, send, retry, recheck, model, analysisDataset, storageError, renameTask, deleteTask,
    messages: task?.messages ?? emptyMessages, liveAnswer: activity?.answer, question, pending: Boolean(activity), generating: activity?.engine === 'pi',
    liveCalls: activity?.calls ?? task?.calls ?? emptyCalls, notice: activity?.notice ?? task?.notice,
    clearMemoryNote: (id: string) => updateTask(id, (item) => ({ ...item, memoryNote: undefined })),
    newTask: () => setSelectedId(null), openTask: setSelectedId,
    stop: () => { if (task && activity?.engine === 'pi') jobs.current.get(task.id)?.cancel(); },
    confirm: (confirmation: Confirmation) => {
      if (!task || !active || active.confirmation === confirmation) return;
      const report = active.report;
      updateDiagnosis((current) => ({ ...current, confirmation, status: undefined, review: undefined }));
      if (!report.semantics?.id) return;
      void matchAction(task.id, report.semantics.id, confirmation).then((semantics) => {
        updateTask(task.id, (current) => current.diagnosis?.confirmation === confirmation && current.diagnosis.report.semantics?.id === semantics.id
          ? { ...current, diagnosis: { ...current.diagnosis, report: { ...current.diagnosis.report, semantics } } } : current);
      }).catch(() => {});
    },
    setStatus: (status: ActionStatus) => updateDiagnosis((current) => ({ ...current, status, review: status === 'done' ? current.review : undefined })),
    runReview: () => {
      if (active?.status === 'done' && active.report.context.sourceKind === 'demo') updateDiagnosis((current) => ({ ...current, review: reviewAction(current.report) }));
    },
  };
}

export type AnalysisState = ReturnType<typeof useAnalysis>;
