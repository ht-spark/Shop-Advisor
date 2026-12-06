import { ArrowLeft, ArrowUp, Check, ChevronDown, History, MessageSquareText, Pencil, Plus, Square, Store, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ComposerAttachments, ComposerUpload, pasteComposerImages, submitComposerOnEnter } from './ComposerAttachments';
import { ClarificationDialog } from './ClarificationDialog';
import { MarkdownContent } from './AnalysisMessage';
import { assistantPages, semanticTabs, type AssistantContext, type AssistantSource, type AssistantTarget, type FillCandidate, type FillDraft, type FillReceipt, type FillState, type StoreFill } from './assistantProtocol';
import { assistantHelp, guideArticle, guideSections, type HelpDestination, type HelpTarget } from './assistantHelp';
import guideMarkdown from '../docs/小店参谋使用说明.md?raw';
import { formatRange, metrics, timeSlots } from './orders';
import { attachmentAccept, readPiAttachment, streamAssistant, type Clarification, type PiAttachment, type PiHistory, type SavedModel } from './piApi';
import { entryKinds, memoryKinds, type DataScope, type EntryInput, type SemanticStore, type StoreDeletion } from './semantics';
import { confirmFill, deleteAssistantSession, editFill, editStoreFill, getFillState, previewFill, SemanticRequestError } from './semanticsApi';
import type { SemanticSelection } from './SemanticsWorkspace';
import type { ThinkingLevel } from './modelOptions';
import './styles/global-assistant.css';

const EntryEditor = lazy(() => import('./SemanticsWorkspace').then(({ EntryEditor }) => ({ default: EntryEditor })));
const StoreEditor = lazy(() => import('./SemanticsWorkspace').then(({ StoreEditor }) => ({ default: StoreEditor })));
import { assistantStorageKey as storageKey } from './storeStorage';
const scopeNames: Record<DataScope, string> = { business: '经营数据', demo: '演示数据' };
const groups = [
  { title: '行业知识与指标口径', kinds: ['knowledge', 'metric_definition'] },
  { title: '门店档案', kinds: ['schedule', 'slot', 'channel', 'product', 'constraint'] },
  { title: '智能体长期记忆', kinds: ['fact', 'event', 'follow_up'] },
];
const defaultQuestions = { dashboard: ['对比期怎么算？', '怎么导入后续订单？'], analysis: ['如何配置模型？', '怎么继续之前的分析？'],
  semantics: ['怎么设置下午茶时段？', '怎么添加指标口径？'], experience: ['如何审核经验卡？', '怎么管理门店记忆？'],
  memory: ['怎么管理门店记忆？', '怎么记录临时事件？'], progress: ['怎么导入后续订单？', '怎样确认方案有效？'] };
const guide = guideSections(guideMarkdown);
type Message = PiHistory[number] & { id: string; help?: HelpTarget[]; fallback?: boolean; suggested?: boolean; periods?: AssistantContext['periods']; files?: string[] };
type Session = {
  id: string; messages: Message[]; title?: string; updatedAt?: string; target?: AssistantTarget; question?: Clarification;
};
type SessionRecord = { active: string; items: Session[] };
const newSession = (): Session => ({ id: crypto.randomUUID(), messages: [] });
const sessionTitle = (session: Session) => session.title || session.messages.find(({ author }) => author === 'user')?.text.replace(/\s+/g, ' ').trim().slice(0, 48) || '新会话';
const hasHistory = (session: Session) => Boolean(session.messages.length || session.question || session.title || session.updatedAt);
const historyDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function loadSessions(key: string, storeId?: string, deletions: StoreDeletion[] = []): SessionRecord {
  try {
    const retained = ({ id, target }: Session) => !deletions.some((deletion) => deletion.sessionIds.includes(id)
      || (target && 'storeId' in target && target.storeId === deletion.storeId));
    const record = JSON.parse(localStorage.getItem(key) ?? 'null') as SessionRecord | null;
    const savedItems = record?.items?.filter(retained) ?? [];
    if (savedItems.length) return { items: savedItems, active: savedItems.find(({ id }) => id === record?.active)?.id ?? savedItems[0].id };
    const legacy = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as SessionRecord | null;
    const items = legacy?.items.filter(retained).filter(({ target }) => (target && 'storeId' in target ? target.storeId : undefined) === storeId) ?? [];
    if (items.length) return { active: items.find(({ id }) => id === legacy?.active)?.id ?? items[0].id, items };
  } catch { /* The current window can still start a session. */ }
  const item = newSession();
  return { active: item.id, items: [item] };
}
const eligible = (item: FillCandidate | StoreFill) => !item.issue && !item.unchanged && !item.questions?.length;
const messageOf = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试。';

function EntryValue({ value }: { value: FillCandidate['input'] }) {
  const dates = [value.start, value.end].filter(Boolean);
  const target = value.target && (value.kind === 'slot' && Object.hasOwn(timeSlots, value.target)
    ? timeSlots[value.target as keyof typeof timeSlots].split(' ')[0]
    : value.kind === 'knowledge' && Object.hasOwn(metrics, value.target) ? metrics[value.target as keyof typeof metrics] : value.target);
  return <div className="assistant-entry-value">
    <strong>{value.title}</strong>{value.description && <span>{value.description}</span>}
    {value.unit && <span>单位 {value.unit}</span>}{value.dataFields && <span>所需数据 {value.dataFields}</span>}
    {value.alias && <span>别名 {value.alias}</span>}{target && <span>对应项 {target}</span>}
    {value.channel && <span>渠道 {value.channel}</span>}
    {dates.length > 0 && <span>生效日期 {dates.join(' 至 ')}</span>}
    {value.startTime && value.endTime && <span>起止时刻 {value.startTime} 至 {value.endTime}</span>}
    {memoryKinds.includes(value.kind) && <span>{value.verified ? '已核实' : '待核实'}{value.status === 'pending' ? '，保存为待确认' : ''}</span>}
  </div>;
}

function Sources({ items }: { items: AssistantSource[] }) {
  return <ul className="assistant-sources" aria-label="资料来源">{items.map(({ label, excerpt, location }, index) =>
    <li key={index}><strong>{label}{location ? `（${location}）` : ''}</strong><q>{excerpt}</q></li>)}</ul>;
}

function DraftRow({ item, title, operation, selected, busy, storeUnavailable, toggle, edit, children }: {
  item: FillCandidate | StoreFill; title: string; operation: string; selected: boolean; busy: boolean;
  storeUnavailable: boolean; toggle: () => void; edit: () => void; children: ReactNode;
}) {
  const id = useId();
  const status = item.unchanged ? '已存在，无需填写' : !eligible(item) ? '待核对' : operation;
  return <div className="assistant-draft-item">
    <label className="assistant-item-choice">
      <input type="checkbox" checked={selected} disabled={busy || storeUnavailable || !eligible(item)}
        aria-describedby={id} onChange={toggle} />
      <span>{title}</span>
    </label>
    <span className="assistant-muted assistant-item-status" id={id}>{status}</span>
    <Issues issue={item.issue} questions={item.questions} />
    <details className="assistant-item-details">
      <summary>查看变更和来源</summary>
      <div className="assistant-item-body">
        {children}
        <Sources items={item.sources} />
        <button type="button" className="text-button" disabled={busy || storeUnavailable} onClick={edit}>编辑草稿</button>
      </div>
    </details>
  </div>;
}

function AssistantDraft({ draft, selection, busy, toggle, edit, editStore, confirm, refresh, later }: {
  draft: FillDraft; selection: string[]; busy: boolean; toggle: (id: string) => void; edit: (item: FillCandidate) => void;
  editStore: () => void; confirm: () => void; refresh: () => void; later: () => void;
}) {
  const { store, storeFill } = draft;
  const storeUnavailable = Boolean(draft.storeIssue);
  const hasEligible = draft.items.some(eligible) || Boolean(storeFill && eligible(storeFill));
  const hint = storeUnavailable ? '恢复原门店后可继续填写。' : !hasEligible ? '暂无可确认的变更，请查看条目状态。'
    : selection.length ? `已勾选 ${selection.length} 项。` : '先勾选要填写的条目，再确认。';
  return <section className="assistant-draft" aria-labelledby="assistant-draft-title">
    <div className="assistant-section-heading">
      <h3 id="assistant-draft-title">待确认的填写草稿</h3>
      <button type="button" className="text-button" disabled={busy} onClick={refresh}>重新核对</button>
    </div>
    <p className="assistant-muted">{draft.store?.name ?? ('name' in draft.target ? `新建门店「${draft.target.name}」` : '原门店')} / {scopeNames[draft.target.scope]}
      {'timeZone' in draft.target && ` / ${draft.target.timeZone}`}</p>
    {draft.storeIssue && <p className="form-error" role="alert">{draft.storeIssue}</p>}
    {groups.map((group) => {
      const items = draft.items.filter(({ input }) => group.kinds.includes(input.kind));
      const changesStore = group.title === '门店档案' && store && storeFill;
      if (!items.length && !changesStore) return null;
      return <section key={group.title} className="assistant-draft-group">
        <h4>{group.title}</h4>
        {changesStore && <DraftRow item={storeFill} title="门店名称与时区" operation="更新" selected={selection.includes(storeFill.id)}
          busy={busy} storeUnavailable={storeUnavailable} toggle={() => toggle(storeFill.id)} edit={editStore}>
          <dl className="assistant-diff"><div><dt>当前值</dt><dd>{store.name}<br />{store.timeZone || '未设置时区'}</dd></div>
            <div><dt>拟填写</dt><dd>{storeFill.name ?? store.name}<br />{storeFill.timeZone ?? store.timeZone}</dd></div></dl>
        </DraftRow>}
        {items.map((item) => <DraftRow key={item.id} item={item} title={`${entryKinds[item.input.kind]} · ${item.input.title}`}
          operation={item.current ? '更新' : '新增'} selected={selection.includes(item.id)} busy={busy}
          storeUnavailable={storeUnavailable} toggle={() => toggle(item.id)} edit={() => edit(item)}>
          <dl className="assistant-diff"><div><dt>当前值</dt><dd>{item.current ? <EntryValue value={item.current} /> : '无'}</dd></div>
            <div><dt>拟填写</dt><dd><EntryValue value={item.input} /></dd></div></dl>
        </DraftRow>)}
      </section>;
    })}
    <div className="assistant-draft-actions">
      <p id="assistant-confirm-hint" className="assistant-muted" role="status">{hint}</p>
      <button className="button button-outline" type="button" disabled={busy} onClick={later}>稍后处理</button>
      <button className="button button-primary" type="button" aria-describedby="assistant-confirm-hint"
        disabled={busy || !selection.length || storeUnavailable} onClick={confirm}>确认并填写</button>
    </div>
  </section>;
}

function Issues({ issue, questions }: { issue?: string; questions?: string[] }) {
  const items = [...new Set([...(issue ? [issue] : []), ...(questions ?? [])])];
  return items.length ? <ul className="assistant-issues">{items.map((item) => <li key={item}>{item}</li>)}</ul> : null;
}

function SessionDialog({ session, action, saving, onClose, onSubmit }: {
  session: Session; action: 'rename' | 'delete'; saving: boolean; onClose: () => void; onSubmit: (title: string) => void;
}) {
  const [title, setTitle] = useState(sessionTitle(session));
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const renaming = action === 'rename';
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    input.current?.select();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className="task-dialog" aria-labelledby={heading}
    onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
    <form onSubmit={(event) => { event.preventDefault(); if (!saving && (!renaming || title.trim())) onSubmit(title.trim()); }}>
      <h2 id={heading}>{renaming ? '重命名会话' : '删除会话？'}</h2>
      {renaming ? <label className="task-dialog-field">会话名称<input ref={input} value={title} maxLength={80} required
        onChange={(event) => setTitle(event.target.value)} /></label>
        : <p>将删除「{sessionTitle(session)}」的对话、草稿和回执。已填写的内容可继续在门店档案中查看。</p>}
      <div className="task-dialog-actions">
        <button type="button" className="button button-outline" disabled={saving} onClick={onClose}>取消</button>
        <button type="submit" className={renaming ? 'button button-primary' : 'button task-delete-confirm'}
          disabled={saving || (renaming && !title.trim())}>{renaming ? '保存' : saving ? '正在删除' : '删除'}</button>
      </div>
    </form>
  </dialog>;
}

export function GlobalAssistant({ context, pageStore, stores, model, thinkingLevel, navigate, changed, open, setOpen, chooseStore, deletions }: {
  context: AssistantContext; pageStore?: SemanticStore; stores: SemanticStore[]; model: SavedModel | null; thinkingLevel?: ThinkingLevel;
  navigate: (target: HelpDestination | SemanticSelection, trigger: HTMLElement) => void; changed: () => void;
  open: boolean; setOpen: (open: boolean) => void; chooseStore: (id: string) => void;
  deletions?: StoreDeletion[];
}) {
  const sessionKey = `${storageKey}.${pageStore?.id ?? 'unassigned'}`;
  const [record, setRecord] = useState(() => loadSessions(sessionKey, pageStore?.id, deletions));
  const session = record.items.find(({ id }) => id === record.active)!;
  const [historyOpen, setHistoryOpen] = useState(false);
  const [operation, setOperation] = useState<{ id: string; action: 'rename' | 'delete' }>();
  const operationSession = record.items.find(({ id }) => id === operation?.id);
  const [deleting, setDeleting] = useState(false);
  const [input, setInput] = useState('');
  const [state, setState] = useState<FillState>({ draft: null, receipt: null });
  const { draft, receipt } = state;
  const target = draft?.target ?? (receipt ? { scope: receipt.store.scope, storeId: receipt.store.id } : session.target)
    ?? (pageStore && { scope: pageStore.scope, storeId: pageStore.id });
  const [selection, setSelection] = useState<string[]>([]);
  const [editing, setEditing] = useState<FillCandidate>();
  const [editingStore, setEditingStore] = useState(false);
  const [matchId, setMatchId] = useState('');
  const [answering, setAnswering] = useState(false);
  const [showDraft, setShowDraft] = useState(true);
  const [files, setFiles] = useState<PiAttachment[]>([]);
  const previousAttachments = useRef(new Map<string, { messageId: string; file: PiAttachment }[]>());
  const [stage, setStage] = useState<'reading' | 'thinking' | 'drafting' | 'replying' | 'saving' | 'loading'>();
  const [streaming, setStreaming] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [lastRequest, setLastRequest] = useState<Parameters<typeof confirmFill>[0]>();
  const panelRoot = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const storePicker = useRef<HTMLSelectElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const textField = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const helpMenu = useRef<HTMLDetailsElement>(null);
  const tail = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController>(null);
  const loadedSession = useRef<string>(undefined);
  const previousDraftId = useRef<string>(undefined);
  const busy = Boolean(stage) || deleting;

  function patch(next: Partial<Session>, id = session.id) {
    setRecord((value) => ({ ...value, items: value.items.map((item) => item.id === id ? { ...item, ...next } : item) }));
  }
  useEffect(() => {
    try { localStorage.setItem(sessionKey, JSON.stringify(record)); } catch { /* The session is still available while the window is open. */ }
  }, [record, sessionKey]);
  useEffect(() => {
    if (!open || loadedSession.current === session.id) return;
    let valid = true;
    setStage('loading');
    void getFillState(session.id, AbortSignal.timeout(10_000)).then((next) => {
      if (valid) { loadedSession.current = session.id; setState(next); }
    }).catch((reason) => {
      if (valid) setError(messageOf(reason));
    }).finally(() => { if (valid) setStage((value) => value === 'loading' ? undefined : value); });
    return () => { valid = false; setStage((value) => value === 'loading' ? undefined : value); };
    // The current draft is already kept up to date by edits and saves while the panel is open.
  }, [session.id, open]);
  useEffect(() => {
    if (!open || !log.current) return;
    if (log.current.scrollHeight - log.current.scrollTop - log.current.clientHeight < 160) tail.current?.scrollIntoView({ block: 'nearest' });
  }, [open, streaming, session.messages, historyOpen]);
  useEffect(() => {
    const ids = draft ? [...draft.items, ...(draft.storeFill ? [draft.storeFill] : [])].filter(eligible).map(({ id }) => id) : [];
    const sameDraft = draft?.id === previousDraftId.current;
    setSelection((selected) => sameDraft ? selected.filter((id) => ids.includes(id)) : []);
    previousDraftId.current = draft?.id;
  }, [draft]);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!open || !window.matchMedia('(pointer: fine)').matches) return;
    function dismissOutside(event: PointerEvent | KeyboardEvent) {
      if (!(event.target instanceof Node) || panelRoot.current?.contains(event.target)) return;
      if (document.querySelector('dialog[open], :popover-open')) return;
      if (event.type === 'keydown' && (!(event instanceof KeyboardEvent) || event.key !== 'Escape' || event.defaultPrevented)) return;
      setAnswering(false);
      setOpen(false);
    }
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissOutside);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissOutside);
    };
  }, [open, setOpen]);

  function show() {
    setOpen(true);
    setShowDraft(true);
    requestAnimationFrame(() => (historyOpen ? historyButton.current : textField.current)?.focus({ preventScroll: true }));
  }
  function close(restore = true) {
    setOpen(false);
    setAnswering(false);
    if (restore) requestAnimationFrame(() => launcher.current?.focus({ preventScroll: true }));
  }
  function go(target: HelpDestination | SemanticSelection) {
    if (!launcher.current) return;
    close(false);
    navigate(target, launcher.current);
  }

  function explain(title: string) {
    if (helpMenu.current) helpMenu.current.open = false;
    void send(title, 'help');
  }

  function switchSession(next?: string) {
    const item = next ? undefined : newSession();
    setHistoryOpen(false);
    if (next === session.id || (!next && !hasHistory(session) && !draft && !receipt)) {
      requestAnimationFrame(() => textField.current?.focus({ preventScroll: true }));
      return;
    }
    setRecord((current) => ({ active: next ?? item!.id, items: item ? [item, ...current.items.filter(hasHistory)] : current.items }));
    clearSessionView();
    requestAnimationFrame(() => textField.current?.focus({ preventScroll: true }));
  }

  function clearSessionView() {
    setState({ draft: null, receipt: null });
    setInput('');
    setError('');
    setNotice('');
    setFiles([]);
    setSelection([]);
    setAnswering(false);
    setLastRequest(undefined);
    setShowDraft(true);
    loadedSession.current = undefined;
  }

  function changeStore(id: string) {
    setHistoryOpen(false);
    chooseStore(id);
    requestAnimationFrame(() => document.querySelector<HTMLSelectElement>('#assistant-store-select')?.focus({ preventScroll: true }));
  }

  async function finishOperation(title: string) {
    if (!operation || deleting) return;
    if (operation.action === 'rename') {
      patch({ title }, operation.id);
      setOperation(undefined);
      return;
    }
    setDeleting(true);
    setError('');
    try {
      await deleteAssistantSession(operation.id);
      previousAttachments.current.delete(operation.id);
      try {
        const legacy = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as SessionRecord | null;
        if (legacy?.items.some(({ id }) => id === operation.id)) {
          const remaining = legacy.items.filter(({ id }) => id !== operation.id);
          if (remaining.length) localStorage.setItem(storageKey, JSON.stringify({
            active: legacy.active === operation.id ? remaining[0].id : legacy.active, items: remaining,
          }));
          else localStorage.removeItem(storageKey);
        }
      } catch { /* Leave an unreadable legacy record alone. */ }
      const items = record.items.filter(({ id }) => id !== operation.id);
      if (operation.id === session.id) {
        const next = items[0] ?? newSession();
        setRecord({ active: next.id, items: items.length ? items : [next] });
        clearSessionView();
      } else setRecord({ active: session.id, items });
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setDeleting(false);
      setOperation(undefined);
    }
  }

  async function addFiles(additions: File[]) {
    if (!additions.length || !target || busy) return;
    setError('');
    const issues: string[] = [];
    if (files.length + additions.length > 3) issues.push('每条消息最多添加 3 个附件。');
    setStage('reading');
    const next: PiAttachment[] = [];
    try {
      for (const file of additions.slice(0, 3 - files.length)) {
        try {
          const parsed = await readPiAttachment(file, target && 'storeId' in target ? target.storeId : pageStore?.id, session.id);
          if ('text' in parsed && !parsed.text.trim()) throw new Error(`${file.name} 没有可读取的文字。`);
          if ('data' in parsed && !model?.vision) issues.push(`${file.name} 需要支持图片的模型。可以切换模型后发送。`);
          next.push(parsed);
        } catch (reason) { issues.push(messageOf(reason)); }
      }
      setFiles((current) => [...current, ...next]);
      setError(issues.join(' '));
    } finally { setStage(undefined); }
  }

  async function send(raw = input, chosenMode: 'help' | 'fill' | 'auto' = 'auto', clarification?: Clarification) {
    const prompt = raw.trim();
    const attachments = chosenMode === 'help' ? [] : files;
    if (busy || controller.current || (!prompt && !attachments.length)) return;
    if (model && !model.vision && attachments.some((file) => 'data' in file)) {
      setError('当前模型未启用图片输入，请切换模型或移除图片。');
      return;
    }
    const outgoing = { id: crypto.randomUUID(), author: 'user' as const, text: prompt || '请整理这次上传的业务资料。',
      files: attachments.length ? attachments.map(({ name }) => name) : undefined };
    const messageHistory = session.messages;
    const abort = new AbortController();
    controller.current = abort;
    let reply = '';
    let done = false;
    let notified = false;
    let receivedDraft = false;
    const applyDraft = (next: FillDraft) => {
      receivedDraft = true;
      patch({ target: next.target, updatedAt: new Date().toISOString() });
      setState((value) => ({ ...value, draft: next }));
      setShowDraft(true);
      if (attachments.length) previousAttachments.current.set(session.id, attachments.map((file) => ({ messageId: outgoing.id, file })));
    };
    setInput('');
    if (attachments.length) setFiles([]);
    setError('');
    setNotice('');
    setAnswering(false);
    setStreaming('');
    setStage(attachments.length ? 'reading' : 'replying');
    patch({ messages: [...messageHistory, outgoing] });
    tail.current?.scrollIntoView({ block: 'nearest' });
    try {
      const question = chosenMode === 'help' ? undefined : clarification ?? session.question;
      await streamAssistant({ sessionId: session.id, messageId: outgoing.id, modelId: model?.id, thinkingLevel,
        mode: chosenMode, history: question ? [...messageHistory.slice(-23), { id: question.id, author: 'assistant', text: question.question }] : messageHistory.slice(-24),
        prompt: outgoing.text, context, target: chosenMode === 'help' ? undefined : target, draftId: draft?.id, clarificationId: clarification?.id,
        attachments, previousAttachments: chosenMode === 'help' ? [] : previousAttachments.current.get(session.id) ?? [],
      }, (event) => {
        if (event.type === 'reading') setStage('reading');
        if (event.type === 'progress') setStage(event.stage);
        if (event.type === 'draft') applyDraft(event.draft);
        if (event.type === 'notice') { notified = true; setNotice((value) => [value, event.message].filter(Boolean).join(' ')); }
        if (event.type === 'text') { reply += event.delta; setStreaming(reply); setStage('replying'); }
        if (event.type === 'done') {
          done = true;
          const links = event.help;
          const mode = event.mode ?? (event.draft || event.question ? 'fill' : 'help');
          const assistant: Message = { id: crypto.randomUUID(), author: 'assistant', text: event.fallback ? '' : reply.trim(), help: links,
            fallback: event.fallback, suggested: event.suggested, periods: !event.suggested && links?.includes('period') ? context.periods : undefined };
          patch({ messages: [...messageHistory, outgoing, ...(assistant.text || links?.length ? [assistant] : [])],
            updatedAt: new Date().toISOString(), target: event.draft?.target ?? session.target,
            question: mode === 'fill' ? event.question : session.question });
          if (event.draft) {
            setSelection([]);
            applyDraft(event.draft);
          }
          if (event.question && mode === 'fill') setAnswering(true);
          if (attachments.length) previousAttachments.current.set(session.id, attachments.map((file) => ({ messageId: outgoing.id, file })));
        }
      }, abort.signal);
    } catch (reason) {
      if (!abort.signal.aborted) {
        setError(messageOf(reason));
        if (!target && messageOf(reason).includes('选择门店')) storePicker.current?.focus();
      }
      if (chosenMode !== 'help') {
        await getFillState(session.id, AbortSignal.timeout(5_000)).then((next) => {
          setState(next);
          if (next.draft && next.draft.version !== draft?.version) applyDraft(next.draft);
        }).catch(() => {});
      }
      if (!done && !receivedDraft) {
        patch({ messages: messageHistory });
        setInput(prompt);
        if (attachments.length) setFiles(attachments);
      }
    } finally {
      controller.current = null;
      setStage(undefined);
      setStreaming('');
      if (abort.signal.aborted && !notified) setNotice(receivedDraft ? '已停止回复，已整理的草稿可以继续核对。' : '已停止回复。');
    }
  }

  async function refresh() {
    if (!draft || busy) return;
    setError('');
    setStage('loading');
    try {
      const updated = await previewFill({ id: draft.id, sessionId: session.id, version: draft.version });
      setState((value) => ({ ...value, draft: updated }));
      setSelection([]);
      setNotice('已读取当前配置，请重新核对并勾选。');
    } catch (reason) {
      setError(messageOf(reason));
      if (reason instanceof SemanticRequestError && reason.status === 409) await getFillState(session.id).then(setState).catch(() => {});
    } finally { setStage(undefined); }
  }

  async function confirm() {
    if (!draft || !selection.length || busy) return;
    const request = lastRequest?.id === draft.id && lastRequest.version === draft.version
      && JSON.stringify(lastRequest.selected) === JSON.stringify(selection) ? lastRequest
      : { id: draft.id, sessionId: session.id, version: draft.version, selected: selection, requestId: crypto.randomUUID() };
    setLastRequest(request);
    setError('');
    setNotice('');
    setStage('saving');
    try {
      const saved = await confirmFill(request);
      const savedTarget = { scope: saved.store.scope, storeId: saved.store.id };
      const remaining = draft.items.filter(({ id }) => !request.selected.includes(id));
      const storeFill = saved.updatedStore ? undefined : draft.storeFill;
      patch({ target: savedTarget, updatedAt: new Date().toISOString() });
      setState({ receipt: saved, draft: remaining.length || storeFill ? { ...draft, items: remaining, storeFill, store: saved.store, target: savedTarget, version: draft.version + 1 } : null });
      changed();
    } catch (reason) {
      setError(messageOf(reason));
      if (reason instanceof SemanticRequestError && reason.status === 409) {
        setSelection([]);
        try {
          const latest = await getFillState(session.id);
          if (latest.draft) latest.draft = await previewFill({ id: latest.draft.id, sessionId: session.id, version: latest.draft.version });
          setState(latest);
        } catch { /* Keep the current preview and its refresh action when reconnection fails. */ }
      }
    } finally { setStage(undefined); }
  }
  function showSaved(item: FillReceipt['items'][number], receipt: FillReceipt) {
    if (!Object.hasOwn(semanticTabs, item.kind)) return;
    go({ tab: semanticTabs[item.kind as keyof typeof semanticTabs], entry: item.id, scope: receipt.store.scope, storeId: receipt.store.id });
  }

  const pageLabel = assistantPages[context.page];
  const savedSessions = record.items.filter(hasHistory).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  const selectedStoreId = pageStore?.id ?? (target && 'storeId' in target ? target.storeId : undefined);
  const selectedStore = stores.find(({ id }) => id === selectedStoreId);
  const storePlaceholder = stores.length ? '选择门店' : '暂无门店';
  const storeLabel = (store: SemanticStore) => stores.some(({ id, name }) => id !== store.id && name === store.name)
    ? `${store.name}（${store.id.slice(0, 8)}）` : store.name;
  const displayedStore = selectedStore ? storeLabel(selectedStore) : storePlaceholder;
  const activity = stage ? {
    reading: '正在读取资料', thinking: '正在等待模型响应', drafting: '正在校对草稿',
    saving: '正在保存', replying: '正在回复', loading: '正在读取草稿',
  }[stage] : '';
  return <div ref={panelRoot} className="global-assistant" data-analysis={context.page === 'analysis'} data-open={open}>
    <button ref={launcher} type="button" className="button button-outline global-assistant-launcher" aria-label="全局助手"
      aria-expanded={open} aria-controls={open ? 'global-assistant-panel' : undefined} onClick={() => open ? close() : show()}>
      <MessageSquareText size={15} aria-hidden="true" /><span>全局助手</span>
    </button>
    {open && <section id="global-assistant-panel" className="global-assistant-panel" role="dialog" aria-labelledby="global-assistant-title"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.target === storePicker.current) return;
        event.stopPropagation();
        if (historyOpen) { setHistoryOpen(false); historyButton.current?.focus(); }
        else close();
      }}>
      <header className="global-assistant-header">
        <h2 id="global-assistant-title">全局助手</h2>
        <div className="assistant-header-actions">
          <label className="assistant-store-control">
            <Store size={14} aria-hidden="true" />
            <span aria-hidden="true">{displayedStore}</span>
            <ChevronDown size={14} aria-hidden="true" />
            <select id="assistant-store-select" aria-label="助手门店" ref={storePicker} value={selectedStore?.id ?? ''} disabled={busy || !stores.length}
              title={displayedStore} onChange={(event) => changeStore(event.currentTarget.value)}>
              {!selectedStore && <option value="" disabled hidden>{storePlaceholder}</option>}
              {stores.map((store) => <option key={store.id} value={store.id}>{storeLabel(store)}</option>)}
            </select>
          </label>
          <button ref={historyButton} type="button" className="text-button button-icon" aria-label="历史会话" title="历史会话"
            aria-expanded={historyOpen} aria-controls="assistant-history" onClick={() => setHistoryOpen(!historyOpen)}><History size={18} aria-hidden="true" /></button>
          <button type="button" className="text-button button-icon" aria-label="关闭全局助手" title="关闭全局助手" onClick={() => close()}><X size={19} aria-hidden="true" /></button>
        </div>
      </header>
      {historyOpen ? <section id="assistant-history" className="global-assistant-scroll assistant-history" aria-labelledby="assistant-history-title">
        <div className="assistant-section-heading">
          <div className="assistant-history-heading"><button type="button" className="text-button button-icon" aria-label="返回当前会话" onClick={() => switchSession(session.id)}>
            <ArrowLeft size={16} aria-hidden="true" /></button><h3 id="assistant-history-title">历史会话</h3></div>
          <button type="button" className="button button-outline" disabled={busy} onClick={() => switchSession()}><Plus size={15} aria-hidden="true" />新建会话</button>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        {savedSessions.length ? <ul className="assistant-history-list">
          {savedSessions.map((item) => {
            const title = sessionTitle(item);
            return <li key={item.id} data-current={item.id === session.id}>
              <button type="button" className="text-button assistant-history-session" aria-current={item.id === session.id ? 'true' : undefined}
                title={title} disabled={busy} onClick={() => switchSession(item.id)}>
                <span>{title}</span>{item.updatedAt && <time dateTime={item.updatedAt}>{historyDate.format(new Date(item.updatedAt))}</time>}
              </button>
              <button type="button" className="text-button button-icon" aria-label={`重命名「${title}」`} title="重命名" disabled={busy}
                onClick={() => setOperation({ id: item.id, action: 'rename' })}><Pencil size={15} aria-hidden="true" /></button>
              <button type="button" className="text-button" aria-label={`删除「${title}」`} title="删除" disabled={busy}
                onClick={() => setOperation({ id: item.id, action: 'delete' })}>删除</button>
            </li>;
          })}
        </ul> : <p className="assistant-muted">这家门店还没有历史会话。</p>}
      </section> : <><div className="global-assistant-scroll" ref={log}>
        {session.title && <p className="assistant-conversation-title" title={session.title}>{session.title}</p>}
        {!session.messages.length && <div className="assistant-suggestions">
          <p className="assistant-muted">可问「{pageLabel}」里的操作，也可描述门店情况来填写资料。</p>
          {defaultQuestions[context.page].map((query) => <button type="button" className="text-button" key={query} disabled={busy}
            onClick={() => void send(query, 'help')}>{query}</button>)}
        </div>}
        <details className="assistant-suggestions" ref={helpMenu}><summary>浏览功能帮助</summary>
          <div>{assistantHelp.map(({ id, title }) => <button key={id} type="button" className="text-button" disabled={busy}
            onClick={() => explain(title)}>{title}</button>)}</div>
        </details>
        <div className="assistant-messages" role="log" aria-label="全局助手消息">
          {session.messages.map((item) => <div key={item.id} className="assistant-message" data-author={item.author}>
            {item.text && (item.author === 'assistant' ? <MarkdownContent text={item.text} /> : <p>{item.text}</p>)}
            {item.files?.length ? <small>附件 {item.files.join('、')}</small> : null}
            {item.periods && <p className="assistant-muted">本期 {formatRange(item.periods.current, true)}<br />对比期 {formatRange(item.periods.previous, true)}</p>}
            {item.suggested && <p>可以告诉我想完成哪一步，或选择下面的功能。</p>}
            {item.help?.map((id) => {
              const entry = assistantHelp.find((topic) => topic.id === id);
              if (!entry) return null;
              if (item.suggested) return <button className="text-button assistant-link" type="button" key={id} disabled={busy}
                onClick={() => explain(entry.title)}>{entry.title}</button>;
              const article = item.fallback ? guideArticle(id, guide) : undefined;
              const navigation = entry.navigation;
              return <section className="assistant-help-entry" key={id}>
                {article && <><h3>{article.title}</h3><MarkdownContent text={article.content} /></>}
                {navigation && <button className="text-button assistant-link" type="button" onClick={() => go(navigation[0])}>{navigation[1]}</button>}
              </section>;
            })}
          </div>)}
          {streaming && <div className="assistant-message" data-author="assistant" aria-live="off"><MarkdownContent text={streaming} /></div>}
        </div>
        <div ref={tail} />
        {session.question && <div className="assistant-question">
          <p><strong>等待补充</strong> {session.question.question}</p>
          <button className="button button-outline" type="button" onClick={() => setAnswering(true)} disabled={busy || !model}>补充信息</button>
        </div>}
        {draft && (showDraft ? <AssistantDraft draft={draft} selection={selection} busy={busy}
          toggle={(id) => setSelection((value) => value.includes(id) ? value.filter((item) => item !== id) : [...value, id])}
          edit={(item) => { setMatchId(item.current?.id ?? ''); setEditing(item); }} editStore={() => setEditingStore(true)} confirm={() => void confirm()} refresh={() => void refresh()}
          later={() => setShowDraft(false)} />
          : <button type="button" className="button button-outline" onClick={() => setShowDraft(true)}>继续核对草稿</button>)}
        {receipt && <section className="assistant-receipt" aria-label="填写回执">
          <h3><Check size={16} aria-hidden="true" />已保存至{receipt.store.name}</h3>
          <p>{scopeNames[receipt.store.scope]}{receipt.createdStore ? ' / 已新建门店' : receipt.updatedStore ? ' / 已更新门店信息' : ''}。点击条目可查看已填写内容。</p>
          {receipt.updatedStore && <button type="button" className="text-button assistant-link"
            onClick={() => go({ tab: 'profile', scope: receipt.store.scope, storeId: receipt.store.id, manageStore: true })}>查看门店信息</button>}
          <ul>{receipt.items.map((item) => <li key={item.id}><button className="text-button assistant-link" type="button" onClick={() => showSaved(item, receipt)}>
            {item.title}</button><small>{entryKinds[item.kind]} / {item.operation === 'created' ? '新增' : '更新'}</small></li>)}</ul>
        </section>}
      </div>
      <form className="global-assistant-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        {(activity || notice) && <p className="assistant-muted" role="status">{[activity, notice].filter(Boolean).join('。')}</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        {!model && error.includes('配置模型') && <button type="button" className="text-button assistant-link" onClick={() => go('settings')}>前往模型设置</button>}
        <label htmlFor="global-assistant-input" className="visually-hidden">给全局助手发消息</label>
        <textarea id="global-assistant-input" ref={textField} value={input} rows={2} maxLength={2500}
          placeholder="问问功能，或请助手填写门店资料"
          onChange={(event) => setInput(event.target.value)} onKeyDown={submitComposerOnEnter}
          onPaste={(event) => pasteComposerImages(event, addFiles, busy || !target)} />
        <ComposerAttachments files={files} onRemove={(index) => setFiles((current) => current.filter((_, i) => i !== index))} disabled={busy} />
        <div className="assistant-composer-actions">
          <ComposerUpload accept={attachmentAccept} disabled={busy || !target} onFiles={(files) => void addFiles(files)} />
          {controller.current ? <button type="button" className="button button-outline button-icon" aria-label="停止回复"
            onClick={() => controller.current?.abort()}><Square size={14} aria-hidden="true" /></button>
            : <button type="submit" className="button button-primary button-icon" aria-label="发送"
              disabled={busy || (!input.trim() && !files.length)}><ArrowUp size={18} aria-hidden="true" /></button>}
        </div>
      </form></>}
    </section>}
    {open && operation && operationSession && <SessionDialog session={operationSession} action={operation.action} saving={deleting}
      onClose={() => setOperation(undefined)} onSubmit={(title) => void finishOperation(title)} />}
    {open && session.question && <ClarificationDialog key={session.question.id} question={session.question} open={answering && !busy} canSubmit={Boolean(target && model)}
      unavailableMessage="请先为全局助手配置一个可用的模型，并核对填写门店。"
      onLater={() => setAnswering(false)} onSubmit={(answer) => void send(answer, 'fill', session.question)} />}
    {open && draft && editing && <Suspense fallback={null}>
      <EntryEditor key={editing.id} initial={{ ...editing.input, description: editing.input.description ?? '', status: editing.input.status ?? 'enabled' }}
        kinds={[editing.input.kind]} sealKind title={'核对' + entryKinds[editing.input.kind]} submitLabel="更新草稿" close={() => setEditing(undefined)}
        extra={editing.matches && editing.matches.length > 1 && <label className="field">要更新的条目
          <select value={matchId} onChange={(event) => setMatchId(event.currentTarget.value)}>
            <option value="">请选择现有条目</option>{editing.matches.map((match) => <option key={match.id} value={match.id}>{match.title} / {match.description.slice(0, 40)} / v{match.version}</option>)}
          </select></label>}
        save={async (input: EntryInput) => {
          if (editing.matches && editing.matches.length > 1 && !matchId) throw new Error('请选择要更新的条目。');
          const updated = await editFill({ id: draft.id, version: draft.version, sessionId: session.id, itemId: editing.id, matchId: matchId || undefined,
            input: { ...input, status: ['fact', 'event'].includes(input.kind) ? input.verified ? 'enabled' : 'pending' : input.status } });
          setState((value) => ({ ...value, draft: updated }));
          setEditing(undefined);
        }} />
    </Suspense>}
    {open && editingStore && draft?.store && draft.storeFill && <Suspense fallback={null}>
      <StoreEditor store={{ ...draft.store, name: draft.storeFill.name ?? draft.store.name, timeZone: draft.storeFill.timeZone ?? draft.store.timeZone }}
        scope={draft.store.scope} submitLabel="更新草稿" close={() => setEditingStore(false)} onSaved={() => setEditingStore(false)}
        save={async ({ name, timeZone }) => {
          const updated = await editStoreFill({ id: draft.id, sessionId: session.id, version: draft.version, name, timeZone });
          setState((value) => ({ ...value, draft: updated }));
          return updated.store!;
        }} />
    </Suspense>}
  </div>;
}
