import type { ExperienceOperation, ExperienceUse, Feedback } from './evolution';
import { ArrowLeft, ChevronDown, Clock3, Ellipsis, Plus, Search, Settings2, Store, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { OptionPicker, type PickerOption } from './OptionPicker';
import { dimensions, formatRange, metrics, timeSlots, type Context, type Dataset } from './orders';
import { entryKinds, entryStatuses, experienceKinds, experienceStatus, experienceStatuses, isConversationPreference, isEmptyStoreDataset, memoryKinds, profileKinds, type DataScope, type EntryInput, type EntryKind, type MemoryOverview, type SemanticEntry, type SemanticStore, type SemanticWorkspace } from './semantics';
import { bindDataset, changeBackgroundStatus, changeExperience, changeMemoryStatus, changeStoreStatus, entryHistory, getExperienceDraft, getExperienceUses, getFeedbackHistory, getMemoryOverview, getWorkspace, organizeStoreMemory, saveExperience, saveSemanticEntry, saveStore, scopeFor, SemanticRequestError } from './semanticsApi';
import { useAnchoredPopover } from './useAnchoredPopover';

const knowledgeKinds: EntryKind[] = ['knowledge'];
type BackgroundTab = 'profile' | 'knowledge' | 'metrics';
type Tab = BackgroundTab | 'memory' | 'experience';
const tabs: { id: BackgroundTab; label: string; kinds: EntryKind[] }[] = [
  { id: 'profile', label: '门店档案', kinds: profileKinds },
  { id: 'knowledge', label: '行业知识', kinds: knowledgeKinds },
  { id: 'metrics', label: '指标口径', kinds: ['metric_definition'] },
];
const memoryTab = { id: 'memory' as const, label: '记忆管理', kinds: ['fact'] as EntryKind[] };
const experienceTab = { id: 'experience' as const, label: '经验库', kinds: experienceKinds };
export type SemanticSelection = { tab?: Tab; entry?: string; entryVersion?: number; taskId?: string; storeId?: string; scope?: DataScope; edit?: boolean; kind?: EntryKind; navigationId?: string; manageStore?: boolean };
type ShowTask = (id: string, roundId?: string, relatedId?: string) => boolean;
type OnSave = (entry: EntryInput, current?: SemanticEntry, historyVersion?: number, conflict?: { id: string; version: number; merge: boolean }) => Promise<void>;
const dateTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' });
const metricOptions = Object.entries(metrics).map(([value, label]) => ({ value, label }));
const dimensionOptions = Object.entries(dimensions).map(([value, label]) => ({ value, label }));
const slotOptions = Object.entries(timeSlots).filter(([key]) => key !== 'other').map(([value, label]) => ({ value, label: label.split(' ')[0] }));
const directions = [{ value: 'down', label: '下滑' }, { value: 'up', label: '上升' }];
const statusOptions = [{ value: '', label: '全部状态' }, ...Object.entries(entryStatuses).map(([value, label]) => ({ value, label }))];
const entryStatusOptions = [...statusOptions, { value: 'deleted', label: '已删除' }];
const backgroundStatusOptions = entryStatusOptions.filter(({ value }) => value !== 'pending');
const reviewStatusOptions = [{ value: '', label: '全部状态' }, ...(['pending', 'review', 'enabled', 'disabled', 'rejected', 'deleted'] as const)
  .map((value) => ({ value, label: experienceStatuses[value] }))];
const changeLabels: Record<ExperienceOperation, string> = { delete: '经验已删除。', restore: '经验已恢复。', reject: '经验已驳回。', reopen: '经验已移回审核列表。' };

export function EntryEditor({ initial, current, kinds, title, submitLabel = '保存', save, close, revisionList, sealKind = false, showHistory = false, historyError, showTask, extra, reject, readOnly }: {
  initial: EntryInput; current?: SemanticEntry; kinds: EntryKind[]; title: string; submitLabel?: string;
  save: OnSave; close: () => void; revisionList?: SemanticEntry[]; sealKind?: boolean; showHistory?: boolean; historyError?: string; showTask?: ShowTask; extra?: ReactNode;
  reject?: (entry: SemanticEntry) => Promise<void>; readOnly?: boolean;
}) {
  const [draft, setDraft] = useState(initial);
  const [original, setOriginal] = useState(current);
  const [latest, setLatest] = useState<SemanticEntry>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [validateChoices, setValidateChoices] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const memory = memoryKinds.includes(draft.kind);
  const metricDefinition = draft.kind === 'metric_definition';
  const timed = ['event', 'schedule', 'slot'].includes(draft.kind);
  const experience = experienceKinds.includes(draft.kind);
  const pending = original?.status === 'pending';
  const locked = Boolean(readOnly || original?.deletedAt || original?.rejectedAt || original?.draftState === 'review');
  const sourceFieldsLocked = Boolean(original?.draftState);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function dismiss() {
    if (!saving && (!dirty || window.confirm('放弃未保存的修改？'))) close();
  }

  function sync<K extends keyof EntryInput>(key: K, value: EntryInput[K]) {
    setDraft((item) => ({ ...item, [key]: value }));
  }

  async function submit(value = draft, version?: number, conflict?: { id: string; version: number; merge: boolean }) {
    if (saving || locked) return;
    setError('');
    if (version === undefined && (
      (value.kind === 'slot' && !value.target)
      || (experience && !value.metric)
      || (value.kind === 'diagnosis' && (!value.direction || !value.dimension))
    )) {
      setValidateChoices(true);
      requestAnimationFrame(() => dialog.current?.querySelector<HTMLElement>('.picker-field[aria-invalid="true"]')?.focus());
      return;
    }
    await write(() => save(value, original, version, conflict));
  }

  async function write(operation: () => Promise<void>) {
    setError('');
    setLatest(undefined);
    setSaving(true);
    try { await operation(); }
    catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败，请重试。');
      if (reason instanceof SemanticRequestError && reason.latest) {
        if ('kind' in reason.latest) setLatest(reason.latest);
        else if ('entry' in reason.latest && reason.latest.status !== 'published') {
          setLatest({ ...reason.latest.entry, draftState: reason.latest.status });
        }
      }
    } finally { setSaving(false); }
  }

  function field(key: keyof EntryInput, label: string, type = 'text', required = false, readOnly = false) {
    const time = key === 'startTime' || key === 'endTime';
    const maxLength = key === 'title' ? 120 : key === 'unit' ? 40 : key === 'dataFields' ? 300 : undefined;
    const input = <input type={type} required={required} readOnly={readOnly} maxLength={maxLength} placeholder={time ? 'HH:mm' : undefined}
      data-empty={type === 'date' && !draft[key] ? true : undefined} value={String(draft[key] ?? '')}
      onChange={(event) => sync(key, event.target.value)} />;
    return <label className="field">
      {label}
      {time ? <span className="semantic-field-clock"><Clock3 size={15} aria-hidden="true" />{input}</span> : input}
    </label>;
  }

  function choice<K extends 'target' | 'metric' | 'direction' | 'dimension'>(key: K, label: string, options: readonly PickerOption<string>[], required = false, readOnly = false) {
    const value = draft[key] ?? '';
    return <OptionPicker label={label} value={value}
      summary={required && !value ? '请选择' : undefined} options={options} disabled={saving || locked || readOnly}
      error={required && validateChoices && !value ? '请选择' + label + '。' : undefined}
      onChange={(next) => sync(key, next as EntryInput[K])} />;
  }

  return <dialog ref={dialog} className="task-dialog semantics-dialog" aria-label={title} onCancel={(event) => { event.preventDefault(); dismiss(); }}>
    <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <header className="semantic-editor-heading"><h2>{title}</h2></header>
      {original && <EntryProvenance entry={original} showTask={showTask} expanded={experience && pending} />}{extra}
      <fieldset className="semantic-fields" disabled={saving || locked}>
        {!current && !sealKind && <OptionPicker label="类型" value={draft.kind} disabled={saving}
          options={kinds.map((kind) => ({ value: kind, label: entryKinds[kind] }))}
          onChange={(kind) => { setValidateChoices(false); setDraft({ kind, title: draft.title, description: draft.description, verified: draft.verified, status: draft.status }); }} />}
        {field('title', metricDefinition ? '指标名称' : '名称', 'text', true)}
        {metricDefinition && field('unit', '单位', 'text', true)}
        <label className="field semantic-wide">{metricDefinition ? '计算口径' : '说明'}<textarea rows={3} value={draft.description} required maxLength={2000} onChange={(event) => sync('description', event.target.value)} /></label>
        {metricDefinition && <label className="field semantic-wide">所需数据
          <textarea rows={2} required maxLength={300} value={draft.dataFields ?? ''} onChange={(event) => sync('dataFields', event.target.value)} />
        </label>}
        {draft.kind === 'knowledge' && choice('target', '对应指标', [{ value: '', label: '补充说明' }, ...metricOptions])}
        {draft.kind === 'slot' && choice('target', '标准时段', slotOptions, true)}
        {['channel', 'product', 'slot'].includes(draft.kind) && field('alias', '别名', 'text', draft.kind !== 'slot')}
        {['channel', 'product', 'event', 'follow_up', 'action'].includes(draft.kind) && field('target', draft.kind === 'event' ? '具体事项' : draft.kind === 'action' ? '已核实原因（提前售罄／库存正常）' : draft.kind === 'follow_up' ? '跟进对象' : '标准名称', 'text', ['channel', 'product', 'event', 'action'].includes(draft.kind), draft.kind === 'action' && sourceFieldsLocked)}
        {memory && field('channel', '适用渠道', 'text', draft.kind === 'event')}
        {draft.kind !== 'knowledge' && !metricDefinition && <>{field('start', '起始日期', 'date', draft.kind === 'event')}{field('end', '截止日期', 'date', draft.kind === 'event')}</>}
        {(timed || experience) && <>{field('startTime', '开始时刻', 'text', draft.kind === 'event' || draft.kind === 'slot')}{field('endTime', '结束时刻', 'text', draft.kind === 'event' || draft.kind === 'slot')}</>}
        {draft.kind === 'action' && field('alias', '可复用行动', 'text', true)}
        {experience && <>
          {choice('metric', '适用指标', metricOptions, true, sourceFieldsLocked)}
          {draft.kind === 'diagnosis' && <>{choice('direction', '变化方向', directions, true, sourceFieldsLocked)}{choice('dimension', '优先查询', dimensionOptions, true)}</>}
          {field('exception', draft.kind === 'action' ? '例外经营约束（填写档案条目名称）' : '例外渠道')}
          <label className="semantic-check"><input type="checkbox" disabled={sourceFieldsLocked} checked={Boolean(draft.positive)} onChange={(event) => sync('positive', event.target.checked)} />正向经验</label>
        </>}
        {memory && <label className="semantic-check"><input type="checkbox" disabled={sourceFieldsLocked} checked={Boolean(draft.verified)} onChange={(event) => sync('verified', event.target.checked)} />店主已核实</label>}
        {memory && !experience && <label className="field semantic-wide">主题标签
          <input defaultValue={draft.tags?.join('、')} placeholder="多个标签用顿号分隔" maxLength={200}
            onChange={(event) => sync('tags', event.target.value.split(/[、,，]/).map((value) => value.trim()).filter(Boolean))} />
        </label>}
        {draft.kind === 'fact' && <label className="semantic-check"><input type="checkbox" checked={Boolean(draft.preference)} onChange={(event) => sync('preference', event.target.checked)} />分析偏好</label>}
        {draft.kind === 'follow_up' && <label className="semantic-check"><input type="checkbox" checked={Boolean(draft.completed)} onChange={(event) => sync('completed', event.target.checked)} />已完成跟进</label>}
      </fieldset>
      {original?.unavailable && <p role="status" className="form-error">这版记忆的正文不可用。可从历史版本恢复。</p>}
      {!!original?.conflicts?.length && <p role="status">此条目与已启用记忆冲突。请对照来源核实，再确认是否启用。</p>}
      {metricDefinition && <p className="form-caption">保存后可供分析参考。看板仍使用内置指标计算。</p>}
      {original?.deletedAt && <p className="form-caption">已删除。可在「已删除」列表恢复条目。</p>}
      {!original?.deletedAt && original?.rejectedAt && <p className="form-caption">已驳回。可在经验库重新发起审核。</p>}
      {!original?.deletedAt && !original?.rejectedAt && pending && <p className="form-caption">{original?.draftState === 'review' ? '来源反馈已有更新。请在原轮次重新生成草稿。' : '核对依据、适用范围和下次用法后，可确认并启用。'}</p>}
      {experience && !!draft.constraints?.length && <p className="form-caption">适用经营约束 {draft.constraints.join('、')}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {latest && <div className="semantic-conflict"><p>当前版本 v{latest.version} · {latest.title} · {latest.description}</p>
        {original?.draftState && latest.id !== original.id ? <div className="chip-group">
          {error.includes('补充证据') && <button type="button" className="button button-outline" disabled={saving} onClick={() => void submit({ ...draft, status: 'enabled' }, undefined, { id: latest.id, version: latest.version, merge: true })}>补充证据并启用</button>}
          {error.includes('不同做法') && <button type="button" className="button button-outline" disabled={saving} onClick={() => void submit({ ...draft, status: 'enabled' }, undefined, { id: latest.id, version: latest.version, merge: false })}>确认替换当前版本</button>}
        </div> : <button type="button" className="button button-outline" onClick={() => { setOriginal(latest); setLatest(undefined); setError(''); }}>使用新版为基础并保留我的修改</button>}
      </div>}
      {original && (showHistory || original.unavailable || (revisionList && revisionList.length > 1)) && <details className="semantic-revisions" open={showHistory || undefined}>
        <summary><ChevronDown size={15} aria-hidden="true" />历史版本</summary>
        {revisionList ? <ul>{revisionList.map((version) => <li key={version.version}>
          <span>v{version.version} · {version.title} · {experience ? experienceStatuses[experienceStatus(version)] : entryStatuses[version.status]}</span>
          <p>{dateTime.format(new Date(version.updatedAt))} · {version.unavailable ? '正文不可用' : version.description}</p>
          {version.kind === 'metric_definition' && <p>单位 {version.unit} · 所需数据 {version.dataFields}</p>}
          {!locked && !version.deletedAt && !version.rejectedAt && !readOnly && !version.unavailable && original.version !== version.version && <button className="text-button" type="button" disabled={saving} onClick={() => { if (window.confirm(`将 v${version.version} 恢复为新版本？`)) void submit(draft, version.version); }}>恢复此版本</button>}
        </li>)}</ul> : historyError ? <p className="form-error" role="alert">{historyError}</p> : <p role="status">正在读取历史版本…</p>}
      </details>}
      <div className="task-dialog-actions experience-editor-actions">
        {original && reject && pending && !original.deletedAt && !original.rejectedAt && <button type="button" className="button button-outline" disabled={saving}
          onClick={() => void write(() => reject(original))}>驳回</button>}
        <button type="button" className="button button-outline" disabled={saving} onClick={dismiss}>{locked ? '关闭' : original?.draftState ? '稍后处理' : '取消'}</button>
        {!locked && pending && <button type="submit" className="button button-outline" disabled={saving}>保存草稿</button>}
        {!locked && (pending ? <button type="button" className="button button-primary" disabled={saving}
          onClick={(event) => { if (event.currentTarget.form?.reportValidity()) void submit({ ...draft, status: 'enabled' }); }}>{experience ? '通过并启用' : '确认并启用'}</button>
          : <button type="submit" className="button button-primary" disabled={saving}>{saving ? '正在保存' : submitLabel}</button>)}
      </div>
    </form>
  </dialog>;
}

export function StoreEditor({ store, scope, close, onSaved, save = saveStore, submitLabel = '保存门店' }: {
  store?: SemanticStore; scope: SemanticStore['scope']; close: () => void; onSaved: (store: SemanticStore) => void;
  save?: typeof saveStore; submitLabel?: string;
}) {
  const [name, setName] = useState(store?.name ?? '');
  const [timeZone, setTimeZone] = useState(store?.timeZone ?? '');
  const [version, setVersion] = useState(store?.version);
  const [latest, setLatest] = useState<SemanticStore>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const dirty = name !== (store?.name ?? '') || timeZone !== (store?.timeZone ?? '');
  function dismiss() { if (!saving && (!dirty || window.confirm('放弃未保存的修改？'))) close(); }
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setLatest(undefined);
    try { onSaved(await save({ scope, id: store?.id, version, name, timeZone })); }
    catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存门店失败。');
      if (reason instanceof SemanticRequestError && reason.latest && 'timeZone' in reason.latest) setLatest(reason.latest);
    } finally { setSaving(false); }
  }
  return <dialog className="task-dialog semantics-dialog" aria-label={store ? '编辑门店' : '创建门店'} ref={dialog} onCancel={(event) => { event.preventDefault(); dismiss(); }}>
    <form onSubmit={(event) => void submit(event)}>
      <header className="semantic-editor-heading"><h2>{store ? '编辑门店' : '创建门店'}</h2></header>
      {store && <p className="form-caption">门店 ID {store.id} · v{store.version} · {dateTime.format(new Date(store.updatedAt))}</p>}
      {store?.assistantSources?.length ? <details className="semantic-source"><summary>来源 全局助手</summary>
        {store.assistantSources.map(({ label, excerpt, location }, index) => <p key={index}>{label} {location} <q>{excerpt}</q></p>)}</details> : null}
      <div className="semantic-fields"><label className="field">门店名称<input value={name} onChange={(event) => setName(event.target.value)} required maxLength={120} disabled={saving} /></label>
        <label className="field">门店时区<input value={timeZone} placeholder="例如 Asia/Shanghai" onChange={(event) => setTimeZone(event.target.value)} required maxLength={80} disabled={saving} /></label></div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {latest && <p>当前版本 v{latest.version} · {latest.name} · {latest.timeZone} <button type="button" className="text-button" onClick={() => { setVersion(latest.version); setLatest(undefined); }}>以当前版本继续</button></p>}
      <div className="task-dialog-actions"><button type="button" className="button button-outline" disabled={saving} onClick={dismiss}>取消</button>
        <button type="submit" className="button button-primary" disabled={saving}>{saving ? '正在保存' : submitLabel}</button></div>
    </form>
  </dialog>;
}

function StoreManager({ scope, stores, deletedStores, storeId, close, changed, refresh }: {
  scope: DataScope; stores: SemanticStore[]; deletedStores: SemanticStore[]; storeId?: string; close: () => void;
  changed: (store: SemanticStore, operation: 'save' | 'delete' | 'restore') => void; refresh: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const [editor, setEditor] = useState<{ store?: SemanticStore }>();
  const [target, setTarget] = useState<SemanticStore>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    heading.current?.focus();
    return () => element?.close();
  }, []);
  useEffect(() => { if (target) cancelDelete.current?.focus(); }, [target]);

  async function update(store: SemanticStore, operation: 'delete' | 'restore') {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const updated = await changeStoreStatus(store, operation);
      changed(updated, operation);
      setTarget(undefined);
      setNotice(operation === 'delete' ? '门店已删除。' : '门店已恢复。');
      heading.current?.focus();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法更新门店。');
      if (reason instanceof SemanticRequestError && reason.latest) {
        setTarget(undefined);
        refresh();
      }
    } finally { setBusy(false); }
  }

  function describe(store: SemanticStore) {
    const duplicate = [...stores, ...deletedStores].some((item) => item.id !== store.id && item.name === store.name);
    return [store.timeZone || '时区未设置', duplicate && store.id.slice(0, 8), storeId === store.id && '当前维护'].filter(Boolean).join(' · ');
  }

  function cancel() {
    if (busy) return;
    if (target) {
      const original = target.id;
      setTarget(undefined);
      setError('');
      requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>(`[data-delete-store="${CSS.escape(original)}"]`)?.focus());
    } else close();
  }

  return <>
    <dialog ref={dialog} className="task-dialog semantics-dialog store-management" aria-labelledby="store-management-title"
      onCancel={(event) => { event.preventDefault(); cancel(); }}>
      <header className="store-management-heading">
        <h2 id="store-management-title" ref={heading} tabIndex={-1}>门店管理</h2>
        <button type="button" className="button button-primary" disabled={busy || Boolean(target)} onClick={() => setEditor({})}>
          <Plus size={16} aria-hidden="true" />新增门店
        </button>
      </header>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      {target ? <section className="store-management-confirm" aria-label="确认删除门店">
        <h3>删除「{target.name}」？</h3>
        <p>删除后，门店会从选择列表移除，暂停该门店的分析。订单、档案和历史记录会保留，可在「已删除门店」恢复。</p>
        <div className="task-dialog-actions">
          <button type="button" className="button button-outline" ref={cancelDelete} disabled={busy} onClick={cancel}>取消</button>
          <button type="button" className="button task-delete-confirm" disabled={busy} onClick={() => void update(target, 'delete')}>
            {busy ? '正在删除' : '确认删除'}
          </button>
        </div>
      </section> : <>
        {stores.length ? <ul className="store-management-list">
          {stores.map((store) => <li key={store.id}>
            <div><strong>{store.name}</strong><p>{describe(store)}</p></div>
            <div className="store-management-actions">
              <button type="button" className="text-button" aria-label={`编辑 ${store.name}`} disabled={busy} onClick={() => setEditor({ store })}>编辑</button>
              <button type="button" className="text-button task-menu-delete" aria-label={`删除 ${store.name}`} disabled={busy} data-delete-store={store.id}
                onClick={() => { setError(''); setNotice(''); setTarget(store); }}>删除</button>
            </div>
          </li>)}
        </ul> : <p>还没有门店。</p>}
        {deletedStores.length > 0 && <details className="semantic-revisions">
          <summary><ChevronDown size={15} aria-hidden="true" />已删除门店</summary>
          <ul className="store-management-list">{deletedStores.map((store) => <li key={store.id}>
            <div><strong>{store.name}</strong><p>{describe(store)}</p></div>
            <button type="button" className="text-button" aria-label={`恢复 ${store.name}`} disabled={busy} onClick={() => void update(store, 'restore')}>恢复</button>
          </li>)}</ul>
        </details>}
      </>}
      <div className="task-dialog-actions"><button type="button" className="button button-outline" disabled={busy} onClick={close}>关闭</button></div>
    </dialog>
    {editor && <StoreEditor scope={scope} store={editor.store} close={() => setEditor(undefined)} onSaved={(saved) => {
      changed(saved, 'save');
      setEditor(undefined);
      setNotice('门店已保存。');
    }} />}
  </>;
}

function EntryProvenance({ entry, showTask, expanded }: { entry: SemanticEntry; showTask?: ShowTask; expanded?: boolean }) {
  const [missingTask, setMissingTask] = useState(0);
  const { source } = entry;
  const sources = entry.sources ?? (source ? [source] : []);
  return <details className="semantic-source" open={expanded || undefined}>
    <summary><ChevronDown size={15} aria-hidden="true" />{source || entry.assistantSources?.length ? '来源与证据' : '条目详情'}</summary>
    <p>v{entry.version} · 更新于 {dateTime.format(new Date(entry.updatedAt))}</p>
    {sources.map((item, index) => <div key={`${item.taskId}-${item.roundId}-${index}`}>
      <p>来源 {item.title}{item.feedbackVersion ? ` · 反馈 v${item.feedbackVersion}` : ''}</p>
      {item.evidence.map((excerpt, i) => <p key={i}>{excerpt}</p>)}
      {showTask && (missingTask === index + 1 ? <p role="status">来源任务不可打开，仍可查看保留的证据。</p>
        : <button type="button" className="text-button" onClick={() => { if (!showTask(item.taskId, item.roundId)) setMissingTask(index + 1); }}>打开来源任务</button>)}
    </div>)}
    {!sources.length && !entry.assistantSources?.length && <p>来源 {entry.origin === 'demo' ? '演示档案' : '店主维护'}</p>}
    {entry.assistantSources?.length ? <><p>来源 全局助手</p>{entry.assistantSources.map(({ label, excerpt, location }, index) =>
      <p key={index}>{label}{location ? ` · ${location}` : ''} <q>{excerpt}</q></p>)}</> : null}
  </details>;
}

function EntryRow({ entry, edit, setStatus, manage, busy }: {
  entry: SemanticEntry; edit: (history?: boolean) => void; setStatus: (status: SemanticEntry['status']) => void;
  manage?: (operation: ExperienceOperation) => void; busy?: boolean;
}) {
  const menuId = useId();
  const { trigger, panel, positionPanel } = useAnchoredPopover('end', false);
  const range = entry.start || entry.end ? `${entry.start ?? '不限'} 至 ${entry.end ?? '不限'}` : '';
  const time = entry.startTime && entry.endTime ? `${entry.startTime}–${entry.endTime}` : '';
  const memory = memoryKinds.includes(entry.kind);
  const experience = experienceKinds.includes(entry.kind);
  const pending = entry.status === 'pending';
  const reviewState = experienceStatus(entry);
  const locked = reviewState === 'deleted' || reviewState === 'rejected' || reviewState === 'review';
  const preference = isConversationPreference(entry);
  const actionLabel = locked || preference ? '查看' : pending ? experience ? '审核' : '查看并确认' : '编辑';
  const alias = (entry.kind === 'channel' || entry.kind === 'product') && entry.alias && entry.target ? `${entry.alias} → ${entry.target}` : '';
  const value = alias || time || (entry.kind === 'action' ? entry.alias : '');
  const label = alias && entry.alias === entry.title ? entryKinds[entry.kind] : entry.title;
  const metadata = [
    preference ? '分析偏好' : (label !== entryKinds[entry.kind] || memory) && entryKinds[entry.kind],
    experience && entry.metric && metrics[entry.metric],
    experience && entry.dimension && `先查${dimensions[entry.dimension]}`,
    range && `${memory ? '适用' : '生效'} ${range}`, entry.channel, entry.exception && `例外 ${entry.exception}`, entry.completed && '已完成',
  ].filter(Boolean).join(' · ');

  function menuAction(action: () => void) {
    panel.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
    action();
  }

  return <article className="semantic-row" id={`semantics-${entry.id}`} tabIndex={-1}>
    <div className="semantic-row-body">
      <div className="semantic-row-heading">
        <h3>{label}{value && <span className="semantic-value">{value}</span>}</h3>
        {(memory || entry.deletedAt || entry.status !== 'enabled') && <span className="semantic-status" data-state={reviewState}>
          {experience ? experienceStatuses[reviewState] : entry.deletedAt ? '已删除' : entryStatuses[entry.status]}
        </span>}
        {memory && !experience && !entry.deletedAt && <span className="semantic-verification">{entry.verified ? '已核实' : '待核实'}</span>}
      </div>
      <p className="semantic-row-description">{entry.description}</p>
      {entry.kind === 'metric_definition'
        ? <p className="semantic-meta">单位 {entry.unit} · 所需数据 {entry.dataFields}</p>
        : metadata && <p className="semantic-meta">{metadata}</p>}
      {experience && <p className="semantic-meta">v{entry.version}{entry.source && ` · 来源 ${entry.source.title}`}</p>}
    </div>
    <div className="semantic-row-actions">
      <button type="button" className={pending && !locked ? 'button button-outline' : 'text-button'} aria-label={`${actionLabel}：${entry.title}`} disabled={busy} onClick={() => edit()}>
        {actionLabel}
      </button>
      {manage && reviewState === 'deleted' && <button type="button" className="button button-outline" disabled={busy} onClick={() => manage('restore')}>恢复</button>}
      {manage && reviewState === 'rejected' && <button type="button" className="button button-outline" disabled={busy} onClick={() => manage('reopen')}>重新审核</button>}
      {((!pending || manage) && reviewState !== 'deleted') && <>
        <button type="button" className="text-button button-icon semantic-more" aria-label={`${entry.title}的更多操作`} title="更多操作"
          ref={trigger} popoverTarget={menuId} disabled={busy} onClick={positionPanel}><Ellipsis size={18} aria-hidden="true" /></button>
        <div id={menuId} ref={panel} popover="auto" className="task-menu semantic-menu" role="group" aria-label={`${entry.title}的更多操作`}
          onToggle={(event) => {
            if (event.newState !== 'open') return;
            positionPanel();
            event.currentTarget.querySelector('button')?.focus({ preventScroll: true });
          }}>
          {!entry.draftState && <button type="button" className="text-button" onClick={() => menuAction(() => edit(true))}>查看历史</button>}
          {!pending && !locked && <button type="button" className={!experience && entry.status === 'enabled' ? 'text-button task-menu-delete' : 'text-button'}
            onClick={() => menuAction(() => setStatus(entry.status === 'enabled' ? 'disabled' : 'enabled'))}>
            {entry.status === 'enabled' ? '停用' : memory && !experience ? '恢复使用' : '启用'}
          </button>}
          {manage && <button type="button" className="text-button task-menu-delete"
            onClick={() => menuAction(() => manage('delete'))}>删除</button>}
        </div>
      </>}
    </div>
  </article>;
}

function EntryDeleteDialog({ entry, close, remove }: { entry: SemanticEntry; close: () => void; remove: () => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const title = useId();
  const description = useId();
  const label = experienceKinds.includes(entry.kind) ? '经验' : memoryKinds.includes(entry.kind) ? '记忆' : entryKinds[entry.kind];
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSaving(true);
    try { await remove(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '删除失败，请重试。'); }
    finally { setSaving(false); }
  }
  return <dialog ref={ref} className="task-dialog" aria-labelledby={title} aria-describedby={description}
    onCancel={(event) => { event.preventDefault(); if (!saving) close(); }}>
    <form onSubmit={(event) => void submit(event)}>
      <h2 id={title}>删除{label}？</h2>
      <p id={description}>「{entry.title}」将移到「已删除」列表，可在那里恢复。后续分析会跳过此条目，历史引用仍可查看。</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="task-dialog-actions">
        <button type="button" className="button button-outline" disabled={saving} onClick={close}>取消</button>
        <button type="submit" className="button task-delete-confirm" disabled={saving}>{saving ? '正在删除' : '删除'}</button>
      </div>
    </form>
  </dialog>;
}

export default function SemanticsWorkspace({ dataset, selection, close, changed, showTask, sidebar, openExperience, revision, modelId,
  activeStore, storeOptions, selectStore, returnLabel = '返回分析' }: {
  dataset: Dataset; selection: SemanticSelection; close: () => void; changed: () => void; showTask: ShowTask; sidebar?: ReactNode;
  openExperience: (selection: SemanticSelection) => void;
  revision?: number; modelId?: string; returnLabel?: string;
  activeStore?: SemanticStore; storeOptions: PickerOption<string>[]; selectStore: (id: string) => void;
}) {
  const library = selection.tab === 'experience';
  const memoryPage = selection.tab === 'memory';
  const datasetScope = scopeFor(dataset);
  const scope = activeStore?.scope ?? selection.scope ?? datasetScope;
  const scopedDataset = activeStore && scope === datasetScope ? dataset.id : undefined;
  const [backgroundTab, setBackgroundTab] = useState<BackgroundTab>(selection.tab === 'knowledge' || selection.tab === 'metrics' ? selection.tab : 'profile');
  const storeId = activeStore?.id;
  const [workspace, setWorkspace] = useState<SemanticWorkspace>();
  const [refresh, setRefresh] = useState(0);
  const [overview, setOverview] = useState<{ storeId: string; value: MemoryOverview }>();
  const [organizing, setOrganizing] = useState(false);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<string>(selection.kind ?? '');
  const [status, setStatus] = useState('');
  const [editor, setEditor] = useState<{ entry?: SemanticEntry; versions?: SemanticEntry[]; history?: boolean; historyError?: string; readOnly?: boolean }>();
  const [deleting, setDeleting] = useState<SemanticEntry>();
  const [busy, setBusy] = useState<string>();
  const [useRecords, setUseRecords] = useState<ExperienceUse[]>([]);
  const [feedbackHistory, setFeedbackHistory] = useState<Feedback[]>([]);
  const [managingStores, setManagingStores] = useState(Boolean(selection.manageStore));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [binding, setBinding] = useState(false);
  const [loading, setLoading] = useState(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const selectionOpened = useRef(false);
  const store = workspace?.store?.id === storeId ? workspace?.store : undefined;
  const currentTab = library ? experienceTab : memoryPage ? memoryTab : tabs.find((item) => item.id === backgroundTab)!;
  const tab = currentTab.id;
  const addLabel = { profile: '新增配置', knowledge: '新增补充条目', metrics: '新增指标口径', memory: '新增记忆', experience: '' }[tab];
  const query = search.trim().toLowerCase();
  const filtered = Boolean(query || kind || status);
  const visible = workspace?.entries.filter((item) => {
    const state = experienceStatus(item);
    return currentTab.kinds.includes(item.kind) && (!memoryPage || isConversationPreference(item)) && (!kind || item.kind === kind)
      && (status ? state === status : state !== 'deleted')
      && (!query || [item.title, item.description, item.unit, item.dataFields, item.alias, item.target, item.channel, item.startTime, item.endTime,
        ...(item.tags ?? []), entryKinds[item.kind], item.metric && metrics[item.metric], item.source?.title].some((value) => value?.toLowerCase().includes(query)));
  }) ?? [];
  if (library || tab === 'memory') visible.sort((a, b) =>
    Number(experienceStatus(b) === 'pending') - Number(experienceStatus(a) === 'pending') || b.updatedAt.localeCompare(a.updatedAt));
  const stores = workspace?.stores ?? [];

  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    let valid = true;
    const view = library ? 'experience' : memoryPage ? 'memory' : 'background';
    void getWorkspace(scope, scopedDataset, storeId, view).then((result) => {
      if (valid) { setWorkspace(result); setLoading(false); }
    }).catch((reason) => {
      if (valid) { setError(reason.message); setLoading(false); }
    });
    return () => { valid = false; };
  }, [scope, scopedDataset, storeId, refresh, library, memoryPage, revision]);
  useEffect(() => {
    if (!memoryPage || !store) return;
    let valid = true;
    void getMemoryOverview(scope, store.id).then((value) => {
      if (valid) setOverview({ storeId: store.id, value });
    }).catch((reason) => { if (valid) setError(reason.message); });
    return () => { valid = false; };
  }, [memoryPage, scope, store, refresh, revision]);

  useEffect(() => {
    if (!selection.entry || !workspace || !store || selectionOpened.current) return;
    const entries = workspace.entries;
    const storeId = store.id;
    const id = selection.entry;
    let valid = true;
    async function focusSelection() {
      const entry = entries.find((item) => item.id === id);
      const publishedId = !entry && library ? (await getExperienceDraft(storeId, id))?.memoryId : undefined;
      const historical = !entry && memoryPage && selection.entryVersion !== undefined
        ? (await entryHistory(storeId, id)).find((item) => item.version === selection.entryVersion) : undefined;
      const target = entry ?? entries.find((item) => item.id === publishedId) ?? historical;
      if (!valid) return;
      selectionOpened.current = true;
      if (!target) { setError(library ? '找不到该经验。请核对当前的数据范围与门店。' : '找不到该条目。'); return; }
      if (!library && experienceKinds.includes(target.kind)) {
        openExperience({ ...selection, tab: 'experience', entry: target.id, scope, storeId: target.storeId, edit: true });
        return;
      }
      if (target.deletedAt) setStatus('deleted');
      if (selection.edit) void editEntry(target, false, selection.entryVersion);
      else requestAnimationFrame(() => document.getElementById(`semantics-${target.id}`)?.focus());
    }
    void focusSelection().catch((reason) => { if (valid) setError(reason.message); });
    return () => { valid = false; };
  }, [selection, workspace, store, library, memoryPage, scope, openExperience]);
  useEffect(() => {
    const entry = editor?.entry;
    setUseRecords([]);
    setFeedbackHistory([]);
    if (!entry) return;
    let current = true;
    if (!entry.draftState && experienceKinds.includes(entry.kind)) {
      void getExperienceUses(entry.storeId, entry.id).then((items) => { if (current) setUseRecords(items); }).catch(() => {});
    }
    if (entry.source?.feedbackId) void getFeedbackHistory(entry.storeId, entry.source.feedbackId).then((items) => { if (current) setFeedbackHistory(items); }).catch(() => {});
    return () => { current = false; };
  }, [editor?.entry]);

  function reload(message = '') {
    setNotice(memoryPage ? '' : message);
    setRefresh((value) => value + 1);
    changed();
  }
  function updateStore(updated: SemanticStore, operation: 'save' | 'delete' | 'restore') {
    const selecting = operation === 'save' && !stores.some(({ id }) => id === updated.id)
      || operation === 'restore' && !store;
    const removing = operation === 'delete' && store?.id === updated.id;
    if (selecting || removing) {
      if (selecting) selectStore(updated.id);
      setSearch('');
      setKind('');
      setStatus('');
    }
    setWorkspace((current) => {
      if (!current) return current;
      const remove = ({ id }: SemanticStore) => id !== updated.id;
      const currentDeleted = operation === 'delete' && current.binding?.storeId === updated.id;
      return {
        ...current,
        stores: [...current.stores.filter(remove), ...(!updated.deletedAt ? [updated] : [])],
        deletedStores: [...(current.deletedStores ?? []).filter(remove), ...(updated.deletedAt ? [updated] : [])],
        store: selecting || removing ? undefined : current.store?.id === updated.id ? updated : current.store,
        entries: selecting || removing ? [] : current.entries,
        binding: currentDeleted ? undefined : current.binding,
        deletedBinding: currentDeleted || current.deletedBinding,
      };
    });
    reload(operation === 'delete' ? '门店已删除。' : operation === 'restore' ? '门店已恢复。' : '门店已保存。');
  }
  async function link() {
    if (!store) return;
    setBinding(true);
    setError('');
    try { await bindDataset(dataset, store.id); reload('订单版本已绑定到门店。'); }
    catch (error) { setError(error instanceof Error ? error.message : '绑定失败。'); }
    finally { setBinding(false); }
  }
  async function editEntry(entry: SemanticEntry, history = false, version?: number) {
    if (version !== undefined) {
      try {
        const versions = await entryHistory(entry.storeId, entry.id);
        const historical = versions.find((item) => item.version === version);
        if (!historical) throw new Error('找不到当时的记忆版本。');
        setEditor({ entry: historical, readOnly: true, versions });
      } catch (reason) { setError(reason instanceof Error ? reason.message : '无法读取记忆版本。'); }
      return;
    }
    setEditor({ entry, history, readOnly: memoryPage });
    if (entry.draftState) return;
    try {
      const versions = await entryHistory(entry.storeId, entry.id);
      setEditor((current) => current?.entry === entry ? { ...current, versions } : current);
    } catch (reason) {
      const historyError = reason instanceof Error ? reason.message : '无法读取历史版本。';
      setEditor((current) => current?.entry === entry ? { ...current, historyError } : current);
    }
  }
  async function setEntryStatus(entry: SemanticEntry, status: SemanticEntry['status']) {
    setBusy(entry.id);
    setError('');
    try { await saveSemanticEntry(entry.storeId, { ...entry, status }, entry); reload(status === 'enabled' ? '已恢复使用。' : '已停用。'); }
    catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法更新状态。');
      if (reason instanceof SemanticRequestError && reason.latest && 'kind' in reason.latest) void editEntry(reason.latest);
    } finally { setBusy(undefined); }
  }
  async function updateExperience(entry: SemanticEntry, operation: ExperienceOperation) {
    setError('');
    setBusy(entry.id);
    try {
      const updated = await changeExperience({ requestId: crypto.randomUUID(), storeId: entry.storeId, id: entry.id, expectedVersion: entry.version, operation });
      setWorkspace((current) => current && ({ ...current, entries: current.entries.map((item) => item.id === updated.id ? updated : item) }));
      setEditor(undefined);
      setDeleting(undefined);
      if (operation === 'restore' || operation === 'reopen') setStatus('');
      reload(changeLabels[operation]);
    } finally { setBusy(undefined); }
  }
  async function updateEntryDeletion(entry: SemanticEntry, operation: 'delete' | 'restore') {
    setError('');
    setBusy(entry.id);
    try {
      const changeStatus = memoryKinds.includes(entry.kind) ? changeMemoryStatus : changeBackgroundStatus;
      const updated = await changeStatus(entry, operation);
      setWorkspace((current) => current && ({ ...current, entries: current.entries.map((item) => item.id === updated.id ? updated : item) }));
      if (operation === 'delete') {
        setDeleting(undefined);
        setOverview((current) => current && ({ ...current, value: { ...current.value,
          core: current.value.core.filter(({ entry }) => entry.id !== updated.id), recent: current.value.recent.filter(({ id }) => id !== updated.id),
        } }));
      }
      reload();
      requestAnimationFrame(() => searchField.current?.focus());
    } catch (reason) {
      if (reason instanceof SemanticRequestError && reason.latest && 'kind' in reason.latest) {
        const latest = reason.latest as SemanticEntry;
        setDeleting((current) => current?.id === latest.id ? latest : current);
        setRefresh((value) => value + 1);
      }
      throw reason;
    } finally { setBusy(undefined); }
  }
  function manage(entry: SemanticEntry, operation: ExperienceOperation) {
    if (operation === 'delete') { setDeleting(entry); return; }
    const update = operation === 'restore' && !experienceKinds.includes(entry.kind)
      ? updateEntryDeletion(entry, operation) : updateExperience(entry, operation);
    void update.catch((reason) => {
      setError(reason instanceof Error ? reason.message : '无法更新条目。');
      setRefresh((value) => value + 1);
    });
  }
  const memoryOverview = overview?.storeId === store?.id ? overview?.value : undefined;
  async function organize() {
    if (!store || organizing) return;
    setOrganizing(true);
    setError('');
    try {
      const value = await organizeStoreMemory(scope, store.id, modelId);
      setOverview({ storeId: store.id, value });
      reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : '整理失败，请重试。'); }
    finally { setOrganizing(false); }
  }

  return <div className="semantic-scroll">
    <div className="semantic-content">
      <header className="semantic-heading">
        <div className="semantic-heading-main">
          <div className="semantic-navigation">{sidebar}<button type="button" className="text-button semantic-back" onClick={close}><ArrowLeft size={16} aria-hidden="true" />{returnLabel}</button></div>
          <h1 id="semantic-title" ref={heading} tabIndex={-1}>{library || memoryPage ? currentTab.label : '业务背景'}</h1>
        </div>
        <div className="semantic-store-controls">
          <OptionPicker label="选择门店" value={storeId ?? ''} disabled={!storeOptions.length || Boolean(busy)}
            summary={activeStore?.name ?? '选择门店'} icon={<Store size={16} aria-hidden="true" />}
            options={storeOptions} onChange={selectStore} />
          {!library && !memoryPage && <button type="button" className={workspace && !workspace.binding ? 'button button-primary' : 'button button-outline'}
            disabled={loading} onClick={() => setManagingStores(true)}><Settings2 size={16} aria-hidden="true" />门店管理</button>}
        </div>
      </header>

      {library && <p className="experience-library-note">分析智能体会参考本门店已启用、且适用条件匹配的经验。</p>}
      {!library && !memoryPage && <div className="semantic-tabs" role="group" aria-label="业务背景分类">
        {tabs.map((item) => <button type="button" key={item.id} aria-pressed={item.id === tab}
          onClick={() => { setBackgroundTab(item.id); setKind(''); setStatus(''); setSearch(''); }}>{item.label}</button>)}
      </div>}

      {memoryPage && store && <section className="memory-overview" aria-label="门店记忆概况">
        <div className="memory-overview-heading">
          <div><h2>核心摘要</h2><p className="semantic-meta">{scope === 'demo' ? '演示数据' : '经营数据'}</p></div>
          <button type="button" className="button button-outline" disabled={organizing} onClick={() => void organize()}>{organizing ? '正在整理…' : '整理本店记忆'}</button>
        </div>
        {memoryOverview?.core.length ? <ul>{memoryOverview.core.map(({ entry }) => <li key={entry.id}>
          <button type="button" className="text-button" onClick={() => void editEntry(entry, false, entry.version)}>{entry.title}</button> {entry.description}
        </li>)}</ul> : <p className="semantic-meta">暂无分析偏好。</p>}
        {!!memoryOverview?.recent.length && <details className="semantic-source"><summary>最近整理</summary>
          <ul>{memoryOverview.recent.map((entry) => <li key={entry.id}><button type="button" className="text-button" onClick={() => void editEntry(entry)}>
            {entry.title}</button> <span className="semantic-meta">{entry.status === 'pending' ? '待核实' : entryStatuses[entry.status]}</span></li>)}</ul>
        </details>}
      </section>}
      {loading && <p role="status">{library ? '正在读取经验…' : memoryPage ? '正在读取记忆…' : '正在读取业务背景…'}</p>}
      {error && <p role="alert" className="form-error">{error} <button type="button" className="text-button" onClick={() => { setError(''); setRefresh((value) => value + 1); }}>刷新</button></p>}
      {notice && <p role="status" className="semantic-notice">{notice}</p>}
      {!library && !memoryPage && !loading && workspace?.deletedBinding && <p className="semantic-notice">当前订单所属门店已删除。可在「门店管理」中恢复。</p>}
      {!library && !memoryPage && !loading && !workspace?.binding && !workspace?.deletedBinding && scopedDataset === dataset.id && !isEmptyStoreDataset(dataset.id) && <div className="semantic-notice">
        <p>当前订单版本尚未绑定门店。{scope === 'business' && `原订单记录的门店为「${dataset.store.name}」。`}</p>
        {store && <button type="button" className="button button-outline" disabled={binding} onClick={() => void link()}>{binding ? '正在绑定' : '绑定到所选门店'}</button>}
      </div>}
      {library && !loading && !error && !store && <p className="panel semantic-empty-state" role="status">{stores.length ? '选择门店查看经验。' : '此数据范围还没有门店。'}</p>}

      {(!library || store) && <div className="semantic-toolbar">
        <div className="semantic-search">
          <Search size={16} aria-hidden="true" />
          <input ref={searchField} aria-label={library ? '搜索经验' : '搜索条目'} placeholder={library ? '搜索经验名称、内容或来源' : '搜索名称或内容'}
            type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
          {search && <button type="button" className="text-button button-icon semantic-clear-search" aria-label="清空搜索"
            onClick={() => { setSearch(''); searchField.current?.focus(); }}><X size={15} aria-hidden="true" /></button>}
        </div>
        {(library || tab === 'profile') &&
          <OptionPicker label={library ? '经验类型' : tab === 'profile' ? '档案类型' : '记忆类型'} showLabel={false} value={kind} onChange={setKind}
            options={[{ value: '', label: '全部类型' }, ...currentTab.kinds.map((value) => ({ value, label: entryKinds[value] }))]} />
        }
        {store &&
          <OptionPicker label={library ? '经验状态' : '使用状态'} showLabel={false} value={status} options={library ? reviewStatusOptions : memoryPage ? entryStatusOptions : backgroundStatusOptions} onChange={setStatus} />
        }
        {!library && !memoryPage && (store || tab === 'metrics') && <button type="button" className="button button-primary semantic-add" disabled={!store} onClick={() => setEditor({})}>
          <Plus size={16} aria-hidden="true" />{addLabel}
        </button>}
      </div>}
      {store && visible.length > 0 && <section className="semantic-list" aria-label={currentTab.label}>
        {visible.map((entry) => <EntryRow key={entry.id} entry={entry} edit={(history) => void editEntry(entry, history)}
          setStatus={(status) => void setEntryStatus(entry, status)} manage={(operation) => manage(entry, operation)} busy={busy === entry.id} />)}
      </section>}
      {store && library && !loading && !error && visible.length === 0 && <p className="panel semantic-empty-state" role="status">
        {query || kind || status
          ? status === 'deleted' && !query && !kind ? '暂无已删除的经验。' : '没有符合筛选条件的经验。'
          : '这家门店还没有经验。记录诊断反馈或行动效果后，可以生成经验草稿。'}
      </p>}
      {!library && !loading && !error && visible.length === 0 && <div className="panel semantic-empty-state" role="status">
        {!store ? <p>{stores.length ? '选择门店后查看条目。' : '在「门店管理」中先新建一家门店。'}</p>
          : filtered ? <>
            <p>没有符合当前筛选条件的条目。</p>
            <button type="button" className="text-button" onClick={() => {
              setSearch(''); setKind(''); setStatus(''); searchField.current?.focus();
            }}>清除筛选</button>
          </> : <p>{{
            profile: '这家门店还没有档案。可以从营业安排或常用时段开始。',
            knowledge: '这家门店还没有补充知识。可以添加常用的商品或行业术语。',
            metrics: '这家门店还没有自定义指标口径。',
            memory: '这家门店还没有从分析会话中总结出的偏好。',
            experience: '',
          }[tab]}</p>}
      </div>}
    </div>
    {managingStores && !loading && <StoreManager scope={scope} stores={stores} deletedStores={workspace?.deletedStores ?? []} storeId={store?.id}
      close={() => setManagingStores(false)} changed={updateStore} refresh={() => setRefresh((value) => value + 1)} />}
    {deleting && <EntryDeleteDialog entry={deleting} close={() => setDeleting(undefined)} remove={async () => {
      if (!experienceKinds.includes(deleting.kind)) return updateEntryDeletion(deleting, 'delete');
      await updateExperience(deleting, 'delete');
      requestAnimationFrame(() => searchField.current?.focus());
    }} />}
    {editor && store && <EntryEditor initial={editor.entry ?? { kind: currentTab.kinds.find((value) => value === kind) ?? currentTab.kinds[0], title: '', description: '', status: 'enabled' }}
      kinds={currentTab.kinds} sealKind={tab === 'metrics'} current={editor.entry} revisionList={editor.versions} showHistory={editor.history} historyError={editor.historyError} showTask={showTask} readOnly={editor.readOnly}
      title={memoryPage ? '查看分析偏好' : editor.readOnly ? '查看当时的记忆版本' : library && editor.entry ? ({ pending: '审核经验', review: '查看待复核经验', rejected: '查看已驳回经验', deleted: '查看已删除经验', enabled: '编辑经验', disabled: '编辑经验' }[experienceStatus(editor.entry)])
        : editor.entry?.deletedAt ? '查看已删除条目' : tab === 'metrics' ? editor.entry ? '编辑指标口径' : addLabel : editor.entry?.status === 'pending' ? '确认业务条目' : editor.entry ? '编辑业务条目' : '新增业务条目'}
      close={() => setEditor(undefined)}
      reject={library ? (entry) => updateExperience(entry, 'reject') : undefined}
      extra={editor.entry?.conflicts?.length && workspace ? <details className="semantic-source" open>
        <summary>当前已启用的相关说法</summary>
        {workspace.entries.filter((item) => editor.entry?.conflicts?.includes(item.id)).map((item) => <div key={item.id}>
          <p>{item.title} · {item.description}</p><EntryProvenance entry={item} showTask={showTask} />
        </div>)}
      </details> : (useRecords.length > 0 || feedbackHistory.length > 0) && <details className="semantic-source">
        <summary><ChevronDown size={15} aria-hidden="true" />反馈版本与使用记录</summary>
        {feedbackHistory.map((item) => <p key={item.version}>反馈 v{item.version} · {item.content.verdict === 'withdrawn' ? '已撤回' : item.evidence[0]} · {dateTime.format(new Date(item.updatedAt))}</p>)}
        {useRecords.map((item) => <p key={item.id}><button type="button" className="text-button" onClick={() => { if (!showTask(item.taskId, item.roundId, item.relatedId)) setError('该使用轮次已从任务列表移除。'); }}>打开使用轮次</button> · v{item.entry.version} · {item.reason}
          {item.helpful !== undefined && (item.helpful ? ' · 店主认为有帮助' : ' · 店主认为帮助不大')}</p>)}
      </details>}
      save={async (entry, previous, version, conflict) => {
        if (previous?.draftState) {
          const target = conflict && { id: conflict.id, version: conflict.version };
          await saveExperience({ requestId: crypto.randomUUID(), storeId: store.id, draftId: previous.id, expectedVersion: previous.version,
            input: entry, merge: conflict?.merge ? target : undefined, replace: conflict && !conflict.merge ? target : undefined });
        } else {
          const value = library && previous && previous.status !== 'pending' ? { ...entry, status: previous.status } : entry;
          await saveSemanticEntry(store.id, value, previous, version);
        }
        setEditor(undefined);
        if (!previous && tab === 'metrics') setSearch('');
        reload(library ? previous?.status === 'pending' && entry.status === 'enabled' ? '审核通过，经验已启用。' : '经验已保存。'
          : tab === 'metrics' ? '指标口径已保存。' : undefined);
      }} />}
  </div>;
}

export function formatIntersections(value: { current?: Context['current']; previous?: Context['previous'] } | undefined) {
  return [value?.current && `本期 ${formatRange(value.current, true)}`, value?.previous && `对比期 ${formatRange(value.previous, true)}`].filter(Boolean).join(' · ');
}
