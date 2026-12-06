import { ArrowUp, Check, LoaderCircle, Square, Upload, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type FormEvent, type Ref } from 'react';
import { AnalysisMessage } from './AnalysisMessage';
import { ComposerAttachments, ComposerUpload, pasteComposerImages, submitComposerOnEnter } from './ComposerAttachments';
import { ComposerModels } from './ComposerModels';
import { boardDensities, boardThemes, dataFormatCommand, normalizePlanChannels, parseDashboardPlan, planContext, planPeriod, validatePlanOptions, type BoardDensity, type BoardOptions, type BoardTheme, type DashboardPlan } from './dashboardPlan';
import { GeneratedDashboard } from './GeneratedDashboard';
import { DataDashboard } from './DataDashboard';
import { datasetOptions, formatRange, incompleteNotice, makeContext, queryMetrics, slotLabel, type Context, type Dataset, type Period } from './orders';
import { dashboardAttachmentAccept, readDashboardAttachment, streamDashboard, type DashboardAttachment, type DashboardEvent, type PiHistory } from './piApi';
import { OptionPicker } from './OptionPicker';
import { readBoardDraft, writeBoardDraft } from './boardDraft';

const example = '做一张湖蓝看板。用标签切换时段、渠道和按日对比，再加一张订单量面积图。';
const themeOptions = (Object.keys(boardThemes) as BoardTheme[]).map((value) => ({ value, label: boardThemes[value] }));
const densityOptions = (Object.keys(boardDensities) as BoardDensity[]).map((value) => ({ value, label: boardDensities[value] }));
const progress = {
  planning: '正在安排指标和图表…',
  reading: '正在查询附件中的工作表…',
  validating: '正在核对字段并准备预览…',
} as const;

export function DashboardDesigner({ titleId = 'board-designer-title', draftKey, boardName, dataset, context, preset, initial, composerModels, rulesFor, close, importButton, onSave }: {
  titleId?: string; draftKey: string; importButton: Ref<HTMLButtonElement>;
  boardName: string; dataset: Dataset; context: Context; preset: DashboardPlan; initial?: DashboardPlan; composerModels: ComponentProps<typeof ComposerModels>;
  rulesFor: (period: Period) => Context['rules']; close: () => void; onSave: (plan: DashboardPlan) => string | undefined;
}) {
  const { model, thinkingLevel } = composerModels;
  const [restored] = useState(() => readBoardDraft(draftKey));
  const [history, setHistory] = useState<PiHistory>(restored?.history ?? []);
  const [pending, setPending] = useState('');
  const [reply, setReply] = useState('');
  const [draft, setDraft] = useState(restored?.plan ?? initial);
  const [stage, setStage] = useState<Extract<DashboardEvent, { type: 'progress' }>['stage']>();
  const [error, setError] = useState('');
  const [input, setInput] = useState(restored?.input ?? '');
  const [attachments, setAttachments] = useState<DashboardAttachment[]>(restored?.attachments ?? []);
  const [attachmentError, setAttachmentError] = useState('');
  const [reading, setReading] = useState(false);
  const readingRef = useRef(false);
  const follow = useRef(true);
  const lastInput = useRef('');
  const request = useRef<AbortController>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const dataPicker = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const frame = useRef<number>(undefined);
  const hasOrderDraft = Boolean(draft && !draft.data);
  const formatCommand = draft?.data ? dataFormatCommand(input) : undefined;
  const dataFiles = attachments.filter((file) => 'workbookId' in file);
  const savedDataFiles = draft?.data ? [...new Set(draft.data.map(({ file }) => file))] : [];
  const source = (dataFiles.length ? dataFiles.map(({ name }) => name) : savedDataFiles).join('、')
    || (dataset.source.kind === 'import' ? dataset.source.filename : dataset.orders.length ? '演示数据' : '暂无数据');
  const { days, dates, channel, timeSlot } = draft ?? {};
  const draftScope = useMemo(() => {
    if (!hasOrderDraft) return undefined;
    const scope = { days, dates, channel, timeSlot };
    return planContext(scope, dataset, context, rulesFor(planPeriod(scope, context.current)));
  }, [hasOrderDraft, days, dates, channel, timeSlot, dataset, context, rulesFor]);
  const summary = useMemo(() => draftScope && queryMetrics(dataset, draftScope), [dataset, draftScope]);

  const savedInput = pending ? lastInput.current : input;
  const changedPlan = draft !== initial ? draft : undefined;
  const dirty = Boolean(savedInput || attachments.length || pending || history.length || changedPlan);
  useLayoutEffect(() => {
    writeBoardDraft(draftKey, dirty ? { input: savedInput, history, plan: changedPlan, attachments } : undefined);
  }, [draftKey, dirty, savedInput, history, changedPlan, attachments]);

  useEffect(() => () => {
    request.current?.abort();
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
  }, []);
  useEffect(() => { composer.current?.focus({ preventScroll: true }); }, [model?.id]);
  useLayoutEffect(() => {
    if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight;
  }, [history, pending, reply, stage]);

  function optionsFor(period: Period): BoardOptions {
    const scope = { ...makeContext(dataset, period, context.metric), rules: rulesFor(period) };
    const { dimensions, channels, slots } = datasetOptions(dataset, scope);
    const channelAliases = [...(scope.rules?.channels ?? [])];
    if (dataset.source.kind === 'demo' && channels.includes('门店')) channelAliases.push({ raw: '堂食', canonical: '门店' });
    return { dimensions, channels, slots, channelAliases, slotLabels: Object.fromEntries(slots.map((slot) => [slot, slotLabel(slot, scope.rules)])) };
  }

  async function generate(text: string) {
    if (!model || (!text.trim() && !attachments.length) || request.current || readingRef.current) return;
    if (!model.vision && attachments.some((file) => 'data' in file)) {
      setError('当前模型未启用图片输入，请切换模型或移除图片。');
      return;
    }
    const prompt = text.trim() || (dataFiles.length ? '根据上传数据的字段生成合适的看板。' : '请参考这些附件，生成经营看板。');
    const userText = attachments.length ? `${prompt}\n附件 ${attachments.map(({ name }) => name).join('、')}` : prompt;
    const controller = new AbortController();
    request.current = controller;
    lastInput.current = text;
    follow.current = true;
    setPending(userText);
    setReply('');
    setInput('');
    setError('');
    setStage('planning');
    let answer = '';
    let nextPlan: DashboardPlan | undefined;
    let summaryText: string | undefined;
    try {
      const catalog = { current: optionsFor(context.current), 7: optionsFor(7), 14: optionsFor(14), range: dataset.range };
      await streamDashboard({ id: crypto.randomUUID(), storeId: context.analysisStoreId, modelId: model.id, thinkingLevel, history: history.slice(-16), prompt,
        catalog, context: { storeName: context.storeName, current: context.current, filters: context.filters }, preset, draft, attachments,
        useWorkbookData: Boolean(dataFiles.length) },
      (event) => {
        if (controller.signal.aborted) return;
        if (event.type === 'progress') setStage(event.stage);
        if (event.type === 'text') {
          answer += event.delta;
          if (frame.current === undefined) frame.current = requestAnimationFrame(() => {
            frame.current = undefined;
            if (!controller.signal.aborted) setReply(answer);
          });
        }
        if (event.type === 'done') {
          nextPlan = event.plan && { ...parseDashboardPlan(event.plan), title: boardName };
          summaryText = event.summary;
        }
      }, controller.signal);
      if (controller.signal.aborted) return;
      if (nextPlan?.data) {
        setDraft(nextPlan);
      } else if (nextPlan) {
        const period = planPeriod(nextPlan, context.current);
        const options = optionsFor(period);
        const normalized = normalizePlanChannels(nextPlan, options);
        const { filters } = planContext(normalized, dataset, context, rulesFor(period));
        validatePlanOptions({ ...normalized, channel: filters.channel, timeSlot: filters.timeSlot }, options);
        setDraft(normalized);
      }
      const text = nextPlan ? summaryText || '看板预览已更新。' : answer.trim();
      if (!text) throw new Error('这次没有收到看板或补充问题，请重试。');
      setHistory((items) => [...items, { author: 'user', text: userText }, { author: 'assistant', text }]);
    } catch (error) {
      if (!controller.signal.aborted) {
        setInput(lastInput.current);
        setError(error instanceof Error ? error.message : '生成失败，请重试。');
      }
    } finally {
      if (request.current === controller) {
        if (frame.current !== undefined) cancelAnimationFrame(frame.current);
        frame.current = undefined;
        request.current = null;
        if (!controller.signal.aborted) { setPending(''); setReply(''); setStage(undefined); }
      }
    }
  }

  function stop() {
    request.current?.abort();
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    request.current = null;
    setInput(lastInput.current);
    setPending('');
    setReply('');
    setStage(undefined);
    setError('已停止生成，可修改需求后再试。');
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || readingRef.current) return;
    if (draft?.data && formatCommand) {
      const integer = formatCommand === 'integer';
      setDraft({ ...draft, numberFormat: integer ? 'integer' : undefined });
      setHistory((items) => [...items, { author: 'user', text: input.trim() },
        { author: 'assistant', text: integer ? '已将看板数值四舍五入显示为整数。' : '已恢复看板数值的原有显示精度。' }]);
      follow.current = true;
      setInput('');
      setError('');
      return;
    }
    void generate(input);
  }

  function discard() {
    if (!window.confirm('要丢弃当前看板草稿吗？')) return;
    setInput('');
    setHistory([]);
    setAttachments([]);
    setAttachmentError('');
    setDraft(initial);
    setError('');
    composer.current?.focus();
  }

  function save() {
    if (!draft) return;
    const failure = onSave(draft);
    if (failure) setError(failure);
    else writeBoardDraft(draftKey);
  }

  async function addFiles(files: File[], replaceData = false) {
    if (!files.length || readingRef.current || request.current) return;
    const retained = replaceData ? attachments.filter((file) => !('workbookId' in file)) : attachments;
    if (files.length + retained.length > 3) { setAttachmentError('最多添加 3 个附件。'); return; }
    readingRef.current = true;
    setReading(true);
    setAttachmentError('');
    const results = await Promise.allSettled(files.map(async (file) => {
      if (replaceData && !/\.(csv|xlsx)$/i.test(file.name)) throw new Error('请选择 CSV 或 XLSX 数据文件。');
      return readDashboardAttachment(file, context.analysisStoreId, true);
    }));
    const uploaded = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    if (uploaded.length) {
      setAttachments([...retained, ...uploaded]);
      composer.current?.focus();
    }
    setAttachmentError(results.flatMap((result) => result.status === 'rejected' ? [String(result.reason?.message ?? result.reason)] : []).join(' '));
    readingRef.current = false;
    setReading(false);
  }

  return <section className="board-designer" aria-labelledby={titleId}>
    <header className="analysis-header board-designer-header">
      <div className="board-editor-source"><h1 id={titleId} tabIndex={-1}>{boardName}</h1>
        <p>{context.storeName} · {source}{dirty && ' · 草稿保留在当前标签页'}</p></div>
      <div className="board-card-actions">
        <input ref={dataPicker} type="file" hidden accept=".csv,.xlsx" onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = '';
          void addFiles(files, true);
        }} />
        <button ref={importButton} className="button button-outline" type="button" disabled={Boolean(stage) || reading}
          onClick={() => dataPicker.current?.click()}><Upload size={15} aria-hidden="true" />导入数据</button>
        {dirty && <button className="text-button" type="button" disabled={Boolean(stage) || reading} onClick={discard}>丢弃草稿</button>}
        <button className="text-button" type="button" aria-label="返回智能看板" title="返回智能看板" onClick={close}><X size={18} aria-hidden="true" /></button>
      </div>
    </header>
    <div className={draft ? 'board-workbench board-workbench-preview' : 'board-workbench'} data-active={Boolean(history.length || pending)}>
      <div className="board-conversation">
        {(history.length > 0 || pending) && <div className="messages board-thread" ref={log} aria-label="看板设计对话" tabIndex={0}
          onScroll={(event) => { const list = event.currentTarget; follow.current = list.scrollHeight - list.clientHeight - list.scrollTop <= 48; }}>
          <div className="chat-measure message-list" role="log" aria-label="看板设计消息">
            {history.map((message, index) => <AnalysisMessage key={index} {...message} />)}
            {pending && <AnalysisMessage author="user" text={pending} />}
            {reply && <AnalysisMessage author="assistant" text={reply} live />}
            {stage && <div className="board-generation" role="status"><LoaderCircle size={16} aria-hidden="true" />{progress[stage]}</div>}
          </div>
        </div>}
        <div className="board-compose-dock composer-measure">
          {error && <p className="form-error board-chat-error" role="status">{error}</p>}
          {!model && <div className="board-model-notice">
            <p>{composerModels.models.length ? '从输入框下方选择模型后，即可生成看板。' : '生成看板需要配置模型。'}</p>
            {!composerModels.models.length && <button type="button" className="text-button"
              onClick={(event) => composerModels.openSettings(event.currentTarget)}>配置模型</button>}
          </div>}
          <form className="composer" onSubmit={submit}>
          <label htmlFor="board-prompt" className="visually-hidden">描述看板需求</label>
          <textarea id="board-prompt" ref={composer} value={input} maxLength={1500} rows={3} readOnly={Boolean(stage)}
            placeholder={dataFiles.length ? '描述想看的指标或图表，也可直接发送，由助手根据表格生成。' : draft?.data ? '例如，把柱状图放在明细表前面。' : draft ? '例如，把分项对比改成标签页，换成横向条形图。' : example}
            onChange={(event) => setInput(event.target.value)} onKeyDown={submitComposerOnEnter}
            onPaste={(event) => pasteComposerImages(event, addFiles, Boolean(stage) || reading)} autoComplete="off" />
          <div className="composer-controls">
            <ComposerAttachments files={attachments} label="看板附件" disabled={Boolean(stage) || reading}
              onRemove={(index) => { setAttachments((current) => current.filter((_, i) => i !== index)); setAttachmentError(''); }} />
            {reading && <p className="form-caption" role="status">正在读取附件…</p>}
            {attachmentError && <p className="form-error" role="alert">{attachmentError}</p>}
            <div className="composer-footer">
              <div className="composer-tools"><ComposerUpload accept={dashboardAttachmentAccept} disabled={Boolean(stage) || reading} onFiles={addFiles} /></div>
              <div className="composer-submit">
                <ComposerModels {...composerModels} allowRules={false} />
                {stage ? <button type="button" className="button button-outline send-question" aria-label="停止生成" onClick={stop}><Square size={13} fill="currentColor" aria-hidden="true" /></button>
                  : <button type="submit" className="button button-primary send-question" aria-label="发送看板需求" disabled={reading || (!formatCommand && (!model || (!input.trim() && !attachments.length)))}><ArrowUp size={19} aria-hidden="true" /></button>}
              </div>
            </div>
          </div>
          </form>
        </div>
      </div>
      {draft && <section className="board-preview" aria-label="看板预览">
        <div className="board-preview-heading">
          <div><h3>{draft.title}</h3><p className="board-preview-scope"><span>预览</span>
            {draftScope && <><span>{formatRange(draftScope.current, true)}</span>
              {draftScope.filters.channel && <span>{draftScope.filters.channel}</span>}
              {draftScope.filters.timeSlot && <span>{slotLabel(draftScope.filters.timeSlot, draftScope.rules)}</span>}</>}</p></div>
          <button type="button" className="button button-primary" disabled={Boolean(stage) || reading} onClick={save}>
            <Check size={16} aria-hidden="true" />保存看板
          </button>
        </div>
        <div className="board-preview-appearance">
          <OptionPicker label="配色" value={draft.theme ?? 'warm'} options={themeOptions} disabled={Boolean(stage)}
            icon={<span className="board-theme-swatch" data-board-theme={draft.theme ?? 'warm'} aria-hidden="true" />}
            onChange={(theme) => { if (theme !== (draft.theme ?? 'warm')) setDraft({ ...draft, theme }); }} />
          <OptionPicker label="版式" value={draft.density ?? 'comfortable'} options={densityOptions} disabled={Boolean(stage)}
            onChange={(density) => { if (density !== (draft.density ?? 'comfortable')) setDraft({ ...draft, density }); }} />
        </div>
        {draft.data ? <DataDashboard plan={draft} widgets={draft.data} /> : draftScope && summary && <>
          {incompleteNotice(summary) && <p className="coverage-warning">{incompleteNotice(summary)}</p>}
          <GeneratedDashboard plan={draft} dataset={dataset} context={draftScope} summary={summary} />
        </>}
      </section>}
    </div>
  </section>;
}
