import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Activity, ArrowLeft, CalendarDays, Check, ChevronDown, CircleCheck, Clock3, MessageSquareText, RefreshCw, SquarePen, Trash2 } from 'lucide-react';
import { nextReviewDate, progressMetrics as metricNames, type ActionProgress, type ProgressVersion } from './actionProgress';
import { ProgressMonitor, monitorRefreshSeconds } from './ProgressMonitor';
import { progressStatus as status, reviewResult as evaluation } from './progressOverview';
import type { SemanticStore } from './semantics';
import { canTrackAction, type ActionRecord, type ReviewMeasurement } from './evolution';
import { formatDate, formatMetric, formatRange, shiftDate } from './orders';
import { configureActionProgress, confirmActionProgress, deleteActionProgress, finishActionProgress, getActionProgress, reviewActionProgress, reviseActionProgress, startActionProgress, withdrawActionProgress } from './semanticsApi';
import './styles/progress-detail.css';

const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'long', timeZone: 'UTC' });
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

export default function ActionProgressView({ store, storePicker, selected, selectedVersion, back, open, sidebar, follow, experience, importOrders, changed, followUp }: {
  store?: SemanticStore; storePicker: ReactNode; selected?: string; selectedVersion?: string; back: () => void; open: (id?: string, actionId?: string) => void; sidebar?: ReactNode;
  follow: (item: ActionProgress, version: ProgressVersion) => boolean; experience: (id: string, item: ActionProgress) => void;
  importOrders?: (trigger: HTMLElement) => void; changed: () => void; followUp?: { roundId?: string; suggestion?: string };
}) {
  const storeId = store?.id;
  const [records, setRecords] = useState<ActionProgress[]>();
  const [syncedAt, setSyncedAt] = useState<Date>();
  const [loading, setLoading] = useState(false);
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
    let pending = false;
    const load = () => {
      if (pending || document.hidden) return;
      pending = true;
      setLoading(true);
      const version = ++readVersion.current;
      const current = () => !controller.signal.aborted && version === readVersion.current;
      void getActionProgress(storeId, controller.signal).then((value) => {
        if (current()) { setRecords(value); setSyncedAt(new Date()); setError(''); }
      }).catch((reason) => { if (current()) setError(errorMessage(reason)); }).finally(() => {
        pending = false;
        if (!controller.signal.aborted) setLoading(false);
      });
    };
    load();
    const interval = window.setInterval(load, selected ? 15_000 : monitorRefreshSeconds * 1000);
    window.addEventListener('focus', load);
    document.addEventListener('visibilitychange', load);
    return () => {
      controller.abort();
      clearInterval(interval);
      window.removeEventListener('focus', load);
      document.removeEventListener('visibilitychange', load);
    };
  }, [storeId, selected, refresh]);
  const item = records?.find(({ id }) => id === selected);
  const version = item?.versions.find(({ action }) => action.id === (selectedVersion ?? item.activeId));
  function update(value: ActionProgress) {
    ++readVersion.current;
    setRecords((entries) => [value, ...(entries ?? []).filter(({ id }) => id !== value.id)]);
    changed();
  }
  async function remove(record: ActionProgress) {
    await deleteActionProgress({ id: record.id, storeId: record.storeId });
    ++readVersion.current;
    setRecords((entries) => entries?.filter(({ id }) => id !== record.id));
    setDeleting(undefined);
    setNotice('跟踪记录已删除。');
    if (selected === record.id) open();
    else requestAnimationFrame(() => heading.current?.focus());
    changed();
  }
  const retry = () => setRefresh((n) => n + 1);
  const monitor = !selected && !!store && !!records && !!syncedAt;
  const planTitle = version?.action.plan.title ?? item?.versions[0].action.plan.title;
  return <div className="semantic-scroll"><div className={selected ? 'semantic-content progress-page' : 'semantic-content'}>
    <header className="semantic-heading"><div className="semantic-heading-main">
      <div className="semantic-navigation">{sidebar}<button className="text-button semantic-back" type="button" onClick={selected ? () => open() : back}>
        <ArrowLeft size={16} aria-hidden="true" />{selected ? '全部进度' : '返回分析'}</button></div>
      <h1 id="progress-title" ref={heading} tabIndex={-1}>
        {planTitle?.split(/(?=（[^（）]+）$)/u).map((part, i) => <span key={i}>{part}</span>) ?? '进度监控'}
      </h1>
    </div><div className="semantic-store-controls progress-store-picker">{storePicker}</div></header>
    {error && !monitor && <p className="form-error" role="alert">{error} <button type="button" className="text-button" onClick={retry}>重试</button></p>}
    {notice && <p className="semantic-meta" role="status">{notice}</p>}
    {storeId && !records && !error && <p role="status">正在读取进度…</p>}
    {!storeId && <p className="semantic-empty">请选择门店。</p>}
    {monitor && <ProgressMonitor store={store} records={records} syncedAt={syncedAt} loading={loading} error={error}
      refresh={retry} open={open} remove={setDeleting} />}
    {records && selected && (!item || !version) && <p className="semantic-empty">找不到这条进度记录。</p>}
    {item && version && <ProgressVersions item={item} version={version} open={open} />}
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

function ProgressVersions({ item, version, open }: {
  item: ActionProgress; version: ProgressVersion; open: (id: string, actionId: string) => void;
}) {
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [version.action.id]);
  const state = status(item, version);
  const StateIcon = state === '跟踪中' ? Activity : state === '已入库' ? CircleCheck : Clock3;
  return <div className="progress-version-strip">
    <nav className="progress-versions" aria-label="方案版本">
      {item.versions.map((entry, index) => {
        const pressed = entry.action.id === version.action.id;
        return <button type="button" key={entry.action.id} ref={pressed ? selected : undefined} aria-pressed={pressed}
          title={status(item, entry)} onClick={() => open(item.id, entry.action.id)}>
          版本 {index + 1}{!pressed && <span>{status(item, entry)}</span>}
        </button>;
      })}
    </nav>
    <span className="progress-state" role="status"><StateIcon size={16} aria-hidden="true" />{state}</span>
  </div>;
}

type DetailArea = 'timing' | 'plan' | 'revision' | 'outcome';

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
  const [failure, setFailure] = useState<{ area: DetailArea; message: string }>();
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => { alert.current?.scrollIntoView({ block: 'nearest' }); }, [failure]);
  const [frequency, setFrequency] = useState(item.frequency);
  const [title, setTitle] = useState(action.plan.title);
  const [detail, setDetail] = useState(followUp?.suggestion?.slice(0, 1000) || action.plan.detail);
  const [change, setChange] = useState('');
  const [feedback, setFeedback] = useState(outcome?.note ?? '');
  const current = item.versions.find(({ action }) => action.id === item.activeId)!.action;
  const [date, setDate] = useState(item.scope === 'demo' && !action.executedOn && current.executedOn
    ? shiftDate(current.executedOn, item.frequency) : '');
  const nextDate = nextReviewDate(item, version);
  const locked = item.ended || Boolean(outcome && outcome.state !== 'withdrawn');
  const canConfirm = Boolean(action.executedOn && (!locked || outcome?.state === 'pending'));
  const verifiedReview = latest?.evaluation === 'met' && latest.id === action.review?.id ? latest : undefined;
  const confirmByOwner = outcome?.state === 'pending' ? outcome.method === 'owner' : !verifiedReview;

  function setError(message: string, area: DetailArea = 'plan') {
    setFailure({ area, message });
  }
  function errorAt(area: DetailArea) {
    return failure?.area === area && <p ref={alert} className="form-error" role="alert">{failure.message}</p>;
  }
  async function write(operation: () => Promise<ActionProgress>, area: DetailArea = action.executedOn ? 'outcome' : 'timing') {
    setBusy(true);
    setFailure(undefined);
    try {
      const result = await operation();
      update(result);
      if (area === 'revision') open(result.id, result.versions.at(-1)?.action.id);
    } catch (reason) { setError(errorMessage(reason), area); }
    finally { setBusy(false); }
  }
  function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void write(() => configureActionProgress({ ...identity, frequency }), 'timing');
  }
  async function reviewNow() {
    setReviewing(true);
    try { await write(() => reviewActionProgress(identity), 'timing'); }
    finally { setReviewing(false); }
  }
  function confirmEffective() {
    const confirmation = !confirmByOwner && verifiedReview ? { reviewId: verifiedReview.id } : { method: 'owner' as const };
    void write(() => confirmActionProgress({ ...identity, ...confirmation, note: feedback }));
  }
  function saveRevision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void write(() => reviseActionProgress({ ...identity, roundId: followUp?.roundId, plan: { title, detail }, change }), 'revision');
  }
  function value(review: ReviewMeasurement, amount: number | null | undefined) {
    if (amount == null) return '—';
    return review.metric === 'bundle_share' ? amount.toFixed(1) + '%' : formatMetric(review.metric, amount);
  }
  function targetValue(review: ReviewMeasurement) {
    return review.target === undefined ? '—' : (review.direction === 'max' ? '≤ ' : '≥ ') + value(review, review.target);
  }

  const firstTitle = item.versions[0].action.plan.title;
  const featuredDate = nextDate ?? action.executedOn;
  const reviews = [...version.reviews].reverse();
  // Break up a dense plan at sentence boundaries without changing its saved text.
  const paragraphs = action.plan.detail.split(/(?<=。)(?=\p{Script=Han})/u);

  return <div className="progress-detail">
    <div className="progress-brief">
      <section className="progress-timing" aria-label="回看安排">
        <div className="progress-timing-head">
          <h2><CalendarDays size={20} aria-hidden="true" />{nextDate ? '下次回看' : action.executedOn ? '执行日期' : '待确认执行'}</h2>
          {featuredDate && <span>{featuredDate.slice(0, 4)}年</span>}
        </div>
        {featuredDate && <time className="progress-date" dateTime={featuredDate}>
          <strong>{Number(featuredDate.slice(5, 7))}</strong>月<strong>{Number(featuredDate.slice(8))}</strong>日
          <span>{weekday.format(new Date(featuredDate + 'T00:00:00Z'))}</span>
        </time>}
        {nextDate && action.executedOn && <dl className="progress-start-date">
          <dt>执行日期</dt><dd><time dateTime={action.executedOn}>{action.executedOn.slice(0, 4)}年{formatDate(action.executedOn)}</time></dd>
        </dl>}
        {!action.executedOn && !item.ended && <form className="progress-controls" onSubmit={(event) => {
          event.preventDefault();
          void write(() => startActionProgress({ storeId: item.storeId, taskId: item.taskId, roundId: version.roundId, actionId: action.id, executedOn: date }));
        }}><label className="field">实际执行日期<input type="date" required value={date} onChange={(event) => setDate(event.target.value)} /></label>
          <button className="button button-primary" type="submit" disabled={busy}>确认已执行</button>
        </form>}
        {!locked && <details className="progress-frequency">
          <summary>回看设置<span>{item.frequency === 1 ? '每天' : `每 ${item.frequency} 天`}</span><ChevronDown size={16} aria-hidden="true" /></summary>
          <form className="progress-controls" onSubmit={saveSettings}>
            <label className="field">每隔几天回看一次<input type="number" min="1" max="90" required value={frequency || ''} onChange={(e) => setFrequency(e.target.valueAsNumber || 0)} /></label>
            <button type="submit" className="button button-outline" disabled={busy}>保存设置</button>
          </form>
        </details>}
        {action.executedOn && !locked && <>
          <button type="button" className="button button-outline progress-review-now" disabled={busy} aria-busy={reviewing}
            aria-describedby={!reviews.length ? 'progress-review-hint' : undefined} onClick={() => void reviewNow()}>
            <RefreshCw size={16} aria-hidden="true" />{reviewing ? '正在回看…' : '立即回看'}
          </button>
          {!reviews.length && <p className="semantic-meta progress-review-hint" id="progress-review-hint">完整观察期结束后可回看。</p>}
        </>}
        {errorAt('timing')}
        {item.scope === 'business' && action.source !== 'workbook' && importOrders && !locked && <button type="button" className="text-button progress-import" onClick={(e) => importOrders(e.currentTarget)}>导入后续订单</button>}
      </section>

      <section className="progress-plan" aria-label="执行方案">
        <h2>执行方案</h2>
        <div className="progress-instructions">{paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>
        {version.change && <p className="progress-change"><strong>调整原因</strong>{version.change}</p>}
        <div className="progress-plan-tools">
          <details className="progress-evidence">
            <summary>原分析与依据<ChevronDown size={16} aria-hidden="true" /></summary>
            <div className="progress-evidence-copy">
              {firstTitle !== action.plan.title && <p>初版方案：{firstTitle}</p>}
              <p><strong>{item.title}</strong></p><p>{item.finding}</p>
            </div>
          </details>
          <button type="button" className="button button-outline" disabled={busy} onClick={() => { if (!follow(item, version)) setError('原分析任务暂不可用。'); }}>
            <MessageSquareText size={16} aria-hidden="true" />继续追问
          </button>
        </div>
        {errorAt('plan')}
      </section>
    </div>

    <section className="progress-measurements" aria-label="回看记录">
      <div className="progress-measurements-head">
        <h2>指标回看</h2>
        {!reviews.length && <p className="progress-review-empty">
          {outcome?.method === 'owner' && outcome.state !== 'withdrawn'
            ? <><CircleCheck size={16} aria-hidden="true" />效果由店主确认。</>
            : '暂无回看记录。'}
        </p>}
      </div>
      {reviews.length > 0 && <div className="table-scroll">
        <table className="result-table progress-results-table" aria-label="指标回看">
          <thead><tr><th>观察期</th><th>指标</th><th>基线</th><th>目标</th><th>实测</th><th>结果</th></tr></thead>
          <tbody>{reviews.map(({ window, observation, review, gap }) => <tr key={window}>
            <th scope="row">{review ? formatRange(review.observation.period, true) : observation ? formatRange(observation, true) : window}</th>
            {review ? <>
              <td className="progress-measure">{metricNames[review.metric]}</td>
              <td data-label="基线">{value(review, review.baseline.value)}</td>
              <td data-label="目标">{targetValue(review)}</td>
              <td data-label="实测"><strong>{value(review, review.observation.value)}</strong></td>
              <td className="progress-verdict">{evaluation[review.evaluation]}<span>覆盖 {review.observation.coverage.covered}/{review.observation.coverage.total} 天</span></td>
            </> : <td className="progress-gap" colSpan={5}>{gap}</td>}
          </tr>)}</tbody>
        </table>
      </div>}
      {reviews.some(({ review }) => review) && <details className="progress-sources">
        <summary>回看数据来源与明细<ChevronDown size={16} aria-hidden="true" /></summary>
        <ul className="progress-history">
          {reviews.flatMap(({ review, method, summary, unmeasured, supporting }) => review ? [<li key={review.id}>
            <div><strong>{formatRange(review.observation.period, true)}</strong>
              {method && <span className="semantic-meta">{method === 'model' ? '智能体调用订单工具' : '本地规则查询'}</span>}
            </div>
            {summary && <p>{summary}</p>}
            <p>基线 {formatRange(review.baseline.period, true)}：{review.baseline.label}，覆盖 {review.baseline.coverage.covered}/{review.baseline.coverage.total} 天</p>
            <p>观察期：{review.observation.label}，覆盖 {review.observation.coverage.covered}/{review.observation.coverage.total} 天</p>
            {review.gaps.map((gap) => <p key={gap}>{gap}</p>)}
            {supporting?.map((metric) => <p key={metric.metric}>{metricNames[metric.metric]}：{metric.evaluation === 'insufficient'
              ? metric.gaps.join(' ')
              : '基线 ' + value(metric, metric.baseline.value) + '，目标 ' + targetValue(metric) + '，实测 ' + value(metric, metric.observation.value)}</p>)}
            {!!unmeasured?.length && <p>暂无实测数据：{unmeasured.join('、')}</p>}
            {review.side.map((side) => <p key={side.name}>{side.name}：店主补录 {side.actual}{side.target === undefined ? '' : '，上限 ' + side.target}</p>)}
          </li>] : [])}
        </ul>
      </details>}
      {canConfirm && verifiedReview && <label className="field progress-feedback">效果补充（可选）
        <input maxLength={800} value={feedback} onChange={(event) => setFeedback(event.target.value)} />
      </label>}
      {outcome?.entryId && outcome.state !== 'withdrawn' && <div className="chip-group progress-experience">
        <button type="button" className="button button-outline" onClick={() => experience(outcome.entryId!, item)}>
          {outcome.state === 'review' ? '查看待复核经验' : '查看入库经验'}
        </button>
        <button type="button" className="text-button" disabled={busy} onClick={() => void write(() => withdrawActionProgress(identity))}>撤回有效确认</button>
      </div>}
    </section>

    {action.executedOn && !item.ended && <details className="progress-edit" open={followUp ? true : undefined}>
      <summary><SquarePen size={16} aria-hidden="true" />保存新版方案<ChevronDown size={16} aria-hidden="true" /></summary>
      <form onSubmit={saveRevision} className="progress-revision">
        <label className="field">新版名称<input required maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label className="field">执行做法<textarea required rows={3} maxLength={1000} value={detail} onChange={(event) => setDetail(event.target.value)} /></label>
        <label className="field">调整原因<input required maxLength={400} value={change} onChange={(event) => setChange(event.target.value)} /></label>
        <button type="submit" className="button button-outline" disabled={busy}>保存新版</button>
      </form>
    </details>}
    {errorAt('revision')}

    <footer className="progress-decisions">
      {canConfirm && <div className="progress-confirm">
        <button type="button" className="button button-primary" disabled={busy} onClick={confirmEffective}
          aria-describedby={confirmByOwner ? 'owner-confirm-help' : undefined}>
          <Check size={16} aria-hidden="true" />{outcome?.state === 'pending' ? '重试入库' : '确认有效'}
        </button>
        {confirmByOwner && <p id="owner-confirm-help" className="semantic-meta">可直接入库，效果来源标记为「店主确认」。</p>}
      </div>}
      <div className="progress-management">
        {!item.ended && <button type="button" className="text-button" disabled={busy} onClick={() => void write(() => finishActionProgress(identity))}>结束跟踪</button>}
        <button type="button" className="text-button progress-delete" disabled={busy} onClick={remove}><Trash2 size={16} aria-hidden="true" />删除跟踪记录</button>
      </div>
    </footer>
    {errorAt('outcome')}
  </div>;
}
