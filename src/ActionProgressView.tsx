import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Activity, ArrowLeft, ArrowRight, RefreshCw, Trash2 } from 'lucide-react';
import { progressMetrics as metricNames, type ActionProgress, type ProgressVersion } from './actionProgress';
import { canTrackAction, type ActionRecord, type ReviewMeasurement } from './evolution';
import { formatMetric, formatRange, shiftDate } from './orders';
import { configureActionProgress, confirmActionProgress, deleteActionProgress, finishActionProgress, getActionProgress, reviewActionProgress, reviseActionProgress, startActionProgress, withdrawActionProgress } from './semanticsApi';

const evaluation = { met: '达预期', unmet: '未达预期', insufficient: '数据不足' };
const errorMessage = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试。';

export function ExecutionButton({ action, taskId, roundId, open, saved }: {
  action: ActionRecord; taskId: string; roundId: string; open: (id: string, actionId?: string) => void; saved?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [executedOn, setExecutedOn] = useState('');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function start() {
    if (action.progressId && action.executedOn) { open(action.progressId, action.id); return; }
    setBusy(true);
    setError('');
    try {
      const item = await startActionProgress({ storeId: action.context.storeId, taskId, roundId, actionId: action.id, executedOn: executedOn || undefined });
      if (!mounted.current) return;
      saved?.();
      open(item.id, action.id);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }
  if (!canTrackAction(action)) return null;
  if (action.progressDeletedAt) return <p className="semantic-meta">跟踪记录已删除。</p>;
  return <div className="progress-execution">
    <button className="button button-primary" type="button" disabled={busy} onClick={() => void start()}>
      {action.progressId && action.executedOn ? '查看进度' : busy ? '正在记录…' : action.plan.type === '先核查' ? '开始跟踪' : '确认已执行'}
    </button>
    {!action.executedOn && <details><summary>指定执行日期</summary><label className="field">实际执行日期
      <input type="date" value={executedOn} onChange={(event) => setExecutedOn(event.target.value)} /></label></details>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}

function status(item: ActionProgress, version: ProgressVersion) {
  if (item.ended) return '已结束';
  if (!version.action.executedOn) return '待执行';
  if (version.outcome?.state === 'published') return '已入库';
  if (version.outcome?.state === 'review') return '待复核';
  if (version.outcome?.state === 'pending') return '入库待重试';
  const latest = version.reviews.at(-1);
  if (latest?.gap || latest?.review?.evaluation === 'insufficient') return '待补数据';
  return version.action.id === item.activeId ? '跟踪中' : '历史版本';
}

export default function ActionProgressView({ storeId, storePicker, selected, selectedVersion, back, open, sidebar, follow, experience, importOrders, changed, followUp }: {
  storeId: string; storePicker: ReactNode; selected?: string; selectedVersion?: string; back: () => void; open: (id?: string, actionId?: string) => void; sidebar?: ReactNode;
  follow: (item: ActionProgress, version: ProgressVersion) => boolean; experience: (id: string, item: ActionProgress) => void;
  importOrders?: (trigger: HTMLElement) => void; changed: () => void; followUp?: { roundId?: string; suggestion?: string };
}) {
  const [records, setRecords] = useState<ActionProgress[]>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [deleting, setDeleting] = useState<ActionProgress>();
  const readVersion = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => { heading.current?.focus(); }, [selected]);
  useEffect(() => {
    if (!storeId) return;
    const controller = new AbortController();
    const load = () => {
      const version = ++readVersion.current;
      const current = () => !controller.signal.aborted && version === readVersion.current;
      void getActionProgress(storeId, controller.signal).then((value) => {
        if (current()) { setRecords(value); setError(''); }
      }).catch((reason) => { if (current()) setError(errorMessage(reason)); });
    };
    load();
    const interval = window.setInterval(load, 15_000);
    window.addEventListener('focus', load);
    return () => { controller.abort(); clearInterval(interval); window.removeEventListener('focus', load); };
  }, [storeId, refresh]);
  const item = records?.find(({ id }) => id === selected);
  const version = item?.versions.find(({ action }) => action.id === (selectedVersion ?? item.activeId));
  function update(value: ActionProgress) {
    ++readVersion.current;
    setRecords((entries) => [value, ...(entries ?? []).filter(({ id }) => id !== value.id)]);
    changed();
  }
  async function remove(record: ActionProgress) {
    await deleteActionProgress({ id: record.id, storeId });
    ++readVersion.current;
    setRecords((entries) => entries?.filter(({ id }) => id !== record.id));
    setDeleting(undefined);
    setNotice('跟踪记录已删除。');
    if (selected === record.id) open();
    else requestAnimationFrame(() => heading.current?.focus());
    changed();
  }
  return <div className="semantic-scroll"><div className="semantic-content">
    <header className="semantic-heading"><div className="semantic-heading-main">
      <div className="semantic-navigation">{sidebar}<button className="text-button semantic-back" type="button" onClick={selected ? () => open() : back}>
        <ArrowLeft size={16} aria-hidden="true" />{selected ? '全部进度' : '返回分析'}</button></div>
      <h1 id="progress-title" ref={heading} tabIndex={-1}>{item?.versions[0].action.plan.title ?? '进度监控'}</h1>
    </div><div className="semantic-store-controls progress-store-picker">{storePicker}</div></header>
    {error && <p className="form-error" role="alert">{error} <button type="button" className="text-button" onClick={() => setRefresh((n) => n + 1)}>重试</button></p>}
    {notice && <p className="semantic-meta" role="status">{notice}</p>}
    {storeId && !records && !error && <p role="status">正在读取进度…</p>}
    {!storeId && <p className="semantic-empty">请选择门店。</p>}
    {records && !selected && (!records.length ? <section className="panel progress-empty" aria-labelledby="progress-empty-title">
      <Activity size={20} aria-hidden="true" />
      <div><h2 id="progress-empty-title">暂无跟踪记录</h2>
        <p>在分析的「下一步行动」中开始跟踪或确认已执行。</p></div>
    </section> :
      <div className="semantic-list">{records.map((record) => {
        const active = record.versions.find(({ action }) => action.id === record.activeId)!;
        const latest = active.reviews.at(-1);
        return <article className="semantic-row" key={record.id}>
          <div className="semantic-row-body"><h2>{active.action.plan.title}</h2><p className="semantic-meta">{status(record, active)} · {record.versions.length} 个版本</p>
            <p className="semantic-row-description">{latest?.review ? evaluation[latest.review.evaluation] : latest?.gap ? '待补回看依据' : '等待回看'}{active.nextDate && !record.ended && (!active.outcome || active.outcome.state === 'withdrawn') ? ' · 下次 ' + active.nextDate : ''}</p></div>
          <div className="progress-row-actions">
            <button type="button" className="text-button" onClick={() => open(record.id)}>查看进度 <ArrowRight size={15} aria-hidden="true" /></button>
            <button type="button" className="text-button button-icon progress-delete" aria-label={active.action.plan.title + '：删除跟踪记录'} title="删除跟踪记录"
              onClick={() => setDeleting(record)}><Trash2 size={16} aria-hidden="true" /></button>
          </div>
        </article>;
      })}</div>)}
    {records && selected && !item && <p className="semantic-empty">找不到这条进度记录。</p>}
    {item && version && <ProgressDetail key={version.action.id} item={item} version={version} update={update} open={open}
      follow={follow} experience={experience} importOrders={importOrders} followUp={followUp} remove={() => setDeleting(item)} />}
    {deleting && <DeleteProgressDialog record={deleting} close={() => setDeleting(undefined)} remove={() => remove(deleting)} />}
  </div></div>;
}

function DeleteProgressDialog({ record, close, remove }: { record: ActionProgress; close: () => void; remove: () => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try { await remove(); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }
  return <dialog className="task-dialog" ref={dialog} aria-labelledby="delete-progress-title" aria-describedby="delete-progress-detail"
    onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={(event) => void confirm(event)}>
      <h2 id="delete-progress-title">删除跟踪记录？</h2>
      <p id="delete-progress-detail">将移除「{record.versions[0].action.plan.title}」的全部跟踪版本，并停止自动回看。原分析和已入库的经验仍可查看。</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="task-dialog-actions"><button type="button" className="button button-outline" disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="button task-delete-confirm" disabled={busy}>{busy ? '正在删除…' : '删除跟踪记录'}</button></div>
    </form>
  </dialog>;
}

function ProgressDetail({ item, version, update, open, follow, experience, importOrders, followUp, remove }: {
  item: ActionProgress; version: ProgressVersion; update: (value: ActionProgress) => void; open: (id?: string, actionId?: string) => void;
  follow: (item: ActionProgress, version: ProgressVersion) => boolean; experience: (id: string, item: ActionProgress) => void;
  importOrders?: (trigger: HTMLElement) => void; followUp?: { roundId?: string; suggestion?: string }; remove: () => void;
}) {
  const identity = { id: item.id, storeId: item.storeId, actionId: version.action.id };
  const { action, outcome } = version;
  const latest = version.reviews.at(-1)?.review;
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState('');
  const [frequency, setFrequency] = useState(item.frequency);
  const [title, setTitle] = useState(action.plan.title);
  const [detail, setDetail] = useState(followUp?.suggestion?.slice(0, 1000) || action.plan.detail);
  const [change, setChange] = useState('');
  const [feedback, setFeedback] = useState(outcome?.note ?? '');
  const current = item.versions.find(({ action }) => action.id === item.activeId)!.action;
  const [date, setDate] = useState(item.scope === 'demo' && !action.executedOn && current.executedOn
    ? shiftDate(current.executedOn, item.frequency) : '');
  const locked = item.ended || Boolean(outcome && outcome.state !== 'withdrawn');
  const canConfirm = Boolean(action.executedOn && (!locked || outcome?.state === 'pending'));
  const verifiedReview = latest?.evaluation === 'met' && latest.id === action.review?.id ? latest : undefined;
  const confirmByOwner = outcome?.state === 'pending' ? outcome.method === 'owner' : !verifiedReview;

  async function write(operation: () => Promise<ActionProgress>, focusNew = false) {
    setBusy(true);
    setError('');
    try {
      const result = await operation();
      update(result);
      if (focusNew) open(result.id, result.versions.at(-1)?.action.id);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setBusy(false); }
  }
  function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void write(() => configureActionProgress({ ...identity, frequency }));
  }
  async function reviewNow() {
    setReviewing(true);
    try { await write(() => reviewActionProgress(identity)); }
    finally { setReviewing(false); }
  }
  function confirmEffective() {
    const confirmation = !confirmByOwner && verifiedReview ? { reviewId: verifiedReview.id } : { method: 'owner' as const };
    void write(() => confirmActionProgress({ ...identity, ...confirmation, note: feedback }));
  }
  function saveRevision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void write(() => reviseActionProgress({ ...identity, roundId: followUp?.roundId, plan: { title, detail }, change }), true);
  }
  function value(review: ReviewMeasurement, amount: number | null | undefined) {
    if (amount == null) return '—';
    return review.metric === 'bundle_share' ? amount.toFixed(1) + '%' : formatMetric(review.metric, amount);
  }
  function targetValue(review: ReviewMeasurement) {
    return review.target === undefined ? '—' : (review.direction === 'max' ? '≤ ' : '≥ ') + value(review, review.target);
  }

  return <>
    <nav className="chip-group" aria-label="方案版本">{item.versions.map((entry, index) => <button type="button" key={entry.action.id}
      className="button button-outline" aria-pressed={entry.action.id === action.id} onClick={() => open(item.id, entry.action.id)}>
      版本 {index + 1} · {status(item, entry)}</button>)}</nav>
    <section className="progress-section" aria-label="执行方案">
      <h2>{action.plan.title}</h2><p>{action.plan.detail}</p>
      {version.change && <p className="semantic-meta">调整原因 · {version.change}</p>}
      <p className="semantic-meta">{action.executedOn ? '执行日期 ' + action.executedOn : '待确认执行'}{version.nextDate && !locked && action.id === item.activeId ? ' · 下次回看 ' + version.nextDate : ''}</p>
      <details><summary>原分析与依据</summary><p>{item.title}</p><p>{item.finding}</p></details>
      <div className="chip-group">
        <button type="button" className="button button-outline" disabled={busy} onClick={() => { if (!follow(item, version)) setError('原分析任务暂不可用。'); }}>继续追问</button>
        {action.executedOn && !locked && <button type="button" className="button button-outline" disabled={busy} onClick={() => void reviewNow()}>
          <RefreshCw size={14} aria-hidden="true" />{reviewing ? '正在回看…' : '立即回看'}</button>}
        {item.scope === 'business' && action.source !== 'workbook' && importOrders && !locked && <button type="button" className="button button-outline" onClick={(e) => importOrders(e.currentTarget)}>导入后续订单</button>}
      </div>
      {!action.executedOn && !item.ended && <form className="progress-controls" onSubmit={(event) => {
        event.preventDefault();
        void write(() => startActionProgress({ storeId: item.storeId, taskId: item.taskId, roundId: version.roundId, actionId: action.id, executedOn: date }));
      }}><label className="field">实际执行日期<input type="date" required value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <button className="button button-primary" type="submit" disabled={busy}>确认已执行</button></form>}
    </section>
    {!locked && <details className="progress-section"><summary>回看设置 · 每 {item.frequency} 天</summary>
      <form className="progress-controls" onSubmit={saveSettings}>
        <label className="field">每隔几天回看一次<input type="number" min="1" max="90" required value={frequency || ''} onChange={(e) => setFrequency(e.target.valueAsNumber || 0)} /></label>
        <button type="submit" className="button button-primary" disabled={busy}>保存设置</button>
      </form></details>}
    <section className="progress-section" aria-label="回看记录"><h2>指标回看</h2>
      {!version.reviews.length && <p className="semantic-meta">{outcome?.method === 'owner' && outcome.state !== 'withdrawn'
        ? '效果由店主确认。' : '完整观察期结束后可回看。'}</p>}
      {version.reviews.length > 0 && <div className="table-scroll"><table className="result-table"><thead><tr><th>观察期</th><th>指标</th><th>基线</th><th>目标</th><th>实测</th><th>结果</th></tr></thead>
        <tbody>{[...version.reviews].reverse().map(({ window, observation, review, gap }) => <tr key={window}>
          <th scope="row">{review ? formatRange(review.observation.period, true) : observation ? formatRange(observation, true) : window}</th>
          {review ? <><td>{metricNames[review.metric]}</td><td>{value(review, review.baseline.value)}</td><td>{targetValue(review)}</td><td>{value(review, review.observation.value)}</td>
            <td>{evaluation[review.evaluation]} · 覆盖 {review.observation.coverage.covered}/{review.observation.coverage.total} 天</td></> : <td colSpan={5}>{gap}</td>}</tr>)}</tbody></table></div>}
      {version.reviews.some(({ review }) => review) && <details><summary>回看数据来源与明细</summary><ul className="progress-history">
        {[...version.reviews].reverse().flatMap(({ review, method, summary, unmeasured, supporting }) => review ? [<li key={review.id}><strong>{formatRange(review.observation.period, true)}</strong>
          {method && <p className="semantic-meta">{method === 'model' ? '智能体调用订单工具' : '本地规则查询'}</p>}
          {summary && <p>{summary}</p>}
          <p>基线 {formatRange(review.baseline.period, true)} · {review.baseline.label} · 覆盖 {review.baseline.coverage.covered}/{review.baseline.coverage.total} 天</p>
          <p>观察期 · {review.observation.label} · 覆盖 {review.observation.coverage.covered}/{review.observation.coverage.total} 天</p>
          {review.gaps.map((gap) => <p key={gap}>{gap}</p>)}
          {supporting?.map((metric) => <p key={metric.metric}>{metricNames[metric.metric]} · {metric.evaluation === 'insufficient'
            ? metric.gaps.join(' ')
            : '基线 ' + value(metric, metric.baseline.value) + ' · 目标 ' + targetValue(metric) + ' · 实测 ' + value(metric, metric.observation.value)}</p>)}
          {!!unmeasured?.length && <p>暂无实测数据 · {unmeasured.join('、')}</p>}
          {review.side.map((side) => <p key={side.name}>{side.name} · 店主补录 {side.actual}{side.target === undefined ? '' : ' · 上限 ' + side.target}</p>)}</li>] : [])}
      </ul></details>}
      {canConfirm && verifiedReview && <div className="progress-controls"><label className="field">效果补充（可选）
        <input maxLength={800} value={feedback} onChange={(event) => setFeedback(event.target.value)} /></label></div>}
      {outcome?.entryId && outcome.state !== 'withdrawn' && <div className="chip-group"><button type="button" className="button button-outline" onClick={() => experience(outcome.entryId!, item)}>
        {outcome.state === 'review' ? '查看待复核经验' : '查看入库经验'}</button><button type="button" className="text-button" disabled={busy} onClick={() => void write(() => withdrawActionProgress(identity))}>撤回有效确认</button></div>}
    </section>
    {action.executedOn && !item.ended && <details className="progress-section" open={followUp ? true : undefined}><summary>保存新版方案</summary>
      <form onSubmit={saveRevision} className="progress-revision">
        <label className="field">新版名称<input required maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label className="field">执行做法<textarea required rows={3} maxLength={1000} value={detail} onChange={(event) => setDetail(event.target.value)} /></label>
        <label className="field">调整原因<input required maxLength={400} value={change} onChange={(event) => setChange(event.target.value)} /></label>
        <button type="submit" className="button button-primary" disabled={busy}>保存新版</button>
      </form></details>}
    <div className="chip-group">
      {canConfirm && <button type="button" className="button button-primary" disabled={busy} onClick={confirmEffective}
        aria-describedby={confirmByOwner ? 'owner-confirm-help' : undefined}>{outcome?.state === 'pending' ? '重试入库' : '确认有效'}</button>}
      {!item.ended && <button type="button" className="text-button" disabled={busy} onClick={() => void write(() => finishActionProgress(identity))}>结束跟踪</button>}
      <button type="button" className="text-button progress-delete" disabled={busy} onClick={remove}><Trash2 size={16} aria-hidden="true" />删除跟踪记录</button></div>
    {canConfirm && confirmByOwner && <p id="owner-confirm-help" className="semantic-meta">可直接入库，效果来源标记为「店主确认」。</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </>;
}
