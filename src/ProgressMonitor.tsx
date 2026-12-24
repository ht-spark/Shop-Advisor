import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowRight, BookCheck, CalendarCheck, CalendarClock, CalendarDays, Clock3, Maximize, Minimize, RefreshCw, Trash2, X } from 'lucide-react';
import type { ActionProgress } from './actionProgress';
import { formatDate } from './orders';
import { progressOverview, progressStatus, reviewResult, type ProgressRow } from './progressOverview';
import type { SemanticStore } from './semantics';
import './styles/progress-monitor.css';

export const monitorRefreshSeconds = 5;
const metrics = [
  { key: 'waiting', label: '等待回看', icon: Clock3, hint: '仍有下次回看安排的跟踪记录，含已逾期的记录' },
  { key: 'due', label: '今日待回看', icon: CalendarClock, hint: '下次回看日期为今天的记录' },
  { key: 'reviewed', label: '今日已回看', icon: CalendarCheck, hint: '今天有自动或手动回看的记录，同一条只计一次' },
  { key: 'published', label: '确认有效已入库', icon: BookCheck, hint: '至少有一个版本确认有效并已入库的跟踪记录，不含已撤回的确认' },
] as const;
const exceptions = [{ key: 'overdue', label: '已逾期' }, { key: 'missing', label: '待补数据' }] as const;
const weekday = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', weekday: 'short' });
const dayLabel = (date: string, offset: number) => ['今天', '明天'][offset] ?? weekday.format(new Date(date + 'T00:00:00Z'));

type MonitorProps = {
  store: SemanticStore; records: ActionProgress[]; syncedAt: Date; loading: boolean; error: string; refresh: () => void;
  open: (id: string, actionId?: string) => void; remove: (record: ActionProgress) => void;
};

export function ProgressMonitor({ store, records, syncedAt, loading, error, refresh, open, remove }: MonitorProps) {
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const timeZone = store.timeZone || 'Asia/Shanghai';
  const data = useMemo(() => progressOverview(records, timeZone, syncedAt), [records, timeZone, syncedAt]);
  const selected = [...metrics, ...exceptions].find(({ key }) => key === filter);
  const day = data.days.find(({ date }) => date === filter);
  const rows = selected ? data[selected.key] : day?.rows ?? data.all;
  const label = selected?.label ?? (day && formatDate(day.date) + '待回看');
  const toggle = (key: string) => setFilter(filter === key ? '' : key);
  const time = syncedAt.toLocaleTimeString('zh-CN', { timeZone, hourCycle: 'h23' });
  const peak = Math.max(1, ...data.days.map(({ rows }) => rows.length));
  const next = data.days.findIndex(({ rows }) => rows.length);

  function enterScreen() {
    dialog.current?.showModal();
    setExpanded(true);
    // Embedded browsers may deny native fullscreen. The modal still fills the window.
    void screen.current?.requestFullscreen?.().catch(() => {});
  }
  function exitScreen() {
    if (screen.current && document.fullscreenElement === screen.current) void document.exitFullscreen().catch(() => {});
    dialog.current?.close();
  }
  useEffect(() => {
    if (!expanded) return;
    const onChange = () => { if (!document.fullscreenElement) dialog.current?.close(); };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [expanded]);

  const board = <div className="progress-board">
    <header className="progress-board-tools">
      {expanded && <h2>{store.name} · 进度监控</h2>}
      <div className="progress-sync" title={'门店时区：' + timeZone}>
        <Activity size={17} aria-hidden="true" />
        <time dateTime={syncedAt.toISOString()}>{formatDate(data.today)} {time} 更新</time>
        {!error && <span>每 {monitorRefreshSeconds} 秒刷新</span>}
        <button type="button" className="text-button button-icon" aria-label="刷新进度" title="刷新进度" disabled={loading} onClick={refresh}>
          <RefreshCw size={15} aria-hidden="true" />
        </button>
      </div>
      {expanded ? <button type="button" className="button button-outline" onClick={exitScreen} autoFocus><Minimize size={16} aria-hidden="true" />退出大屏</button>
        : <button type="button" className="button button-outline" ref={trigger} onClick={enterScreen}><Maximize size={16} aria-hidden="true" />大屏模式</button>}
    </header>
    {error && <p className="form-error" role="alert">刷新失败，显示上次数据。{error} <button type="button" className="text-button" onClick={refresh}>重试</button></p>}
    <section className="progress-counters" aria-label="回看统计" aria-live="polite">
      {metrics.map(({ key, label, icon: Icon, hint }) => <button type="button" key={key} aria-pressed={filter === key} title={hint}
        aria-controls="progress-results" onClick={() => toggle(key)}>
        <span className="progress-caption"><Icon size={18} aria-hidden="true" />{label}</span>
        <span className="metric-value">{data[key].length.toLocaleString('zh-CN')}<span className="metric-unit">项</span></span>
      </button>)}
    </section>
    <section className="progress-schedule" aria-labelledby="progress-schedule-title" title="按每项跟踪记录的下次回看日期统计">
      <div className="progress-agenda">
        <h2 className="progress-caption" id="progress-schedule-title"><CalendarDays size={18} aria-hidden="true" />7 天回看日程</h2>
        {next >= 0 ? <p>下次回看<span>{dayLabel(data.days[next].date, next)} · {data.days[next].rows.length} 项</span></p>
          : <p>未来 7 天暂无安排</p>}
      </div>
      <div className="progress-week">
        {data.days.map(({ date, rows }, index) => {
          const name = dayLabel(date, index);
          const description = `${formatDate(date)} ${name}，${rows.length} 项待回看`;
          return <button type="button" key={date} title={description} aria-label={description} aria-controls="progress-results"
            aria-pressed={filter === date} aria-current={index === 0 ? 'date' : undefined} onClick={() => toggle(date)}>
            <span className="progress-column">{rows.length > 0 && <><strong>{rows.length}</strong>
              <span className="progress-bar" style={{ height: `${100 * rows.length / peak}%` }} /></>}</span>
            <span className="progress-day">{name}<time dateTime={date}>{formatDate(date, true)}</time></span>
          </button>;
        })}
      </div>
    </section>
    <section id="progress-results" aria-label="跟踪记录">
      <div className="progress-results-heading">
        <h2 aria-live="polite">跟踪记录 <span>{rows.length} 项</span></h2>
        {label && <button className="text-button progress-clear" type="button" aria-label={'清除筛选：' + label} onClick={() => setFilter('')}>{label}<X size={14} aria-hidden="true" /></button>}
        <div className="progress-exceptions">{exceptions.map(({ key, label }) => data[key].length > 0 && <button type="button" key={key} className="text-button"
          aria-pressed={filter === key} onClick={() => toggle(key)}>{label} {data[key].length}</button>)}</div>
      </div>
      {!data.all.length ? <div className="panel progress-empty">
        <Activity size={20} aria-hidden="true" />
        <div><h3>暂无跟踪记录</h3><p>在分析的「下一步行动」中开始跟踪或确认已执行。</p></div>
      </div> : !rows.length ? <p className="semantic-empty-state">没有符合条件的记录。<button className="text-button" type="button" onClick={() => setFilter('')}>查看全部</button></p>
        : <div className="semantic-list">{rows.map((row) => <RecordRow key={row.record.id} row={row} open={open} remove={expanded ? undefined : remove} />)}</div>}
    </section>
  </div>;
  return <>
    {!expanded && board}
    <dialog className="progress-display" ref={dialog} aria-label="进度监控大屏"
      onCancel={(event) => { event.preventDefault(); exitScreen(); }} onClose={() => {
        setExpanded(false);
        requestAnimationFrame(() => trigger.current?.focus());
      }}>
      <div className="progress-display-body" ref={screen}>{expanded && board}</div>
    </dialog>
  </>;
}

function RecordRow({ row: { record, version, nextDate }, open, remove }: {
  row: ProgressRow; open: MonitorProps['open']; remove?: MonitorProps['remove'];
}) {
  const { action, outcome } = version;
  const latest = version.reviews.at(-1);
  const result = outcome?.state === 'published' && outcome.method === 'owner' ? '店主确认有效'
    : latest?.review ? reviewResult[latest.review.evaluation] : latest?.gap ? '待补回看依据' : nextDate ? '等待回看' : '';
  const historical = action.id !== record.activeId;
  return <article className="semantic-row progress-record">
    <div className="semantic-row-body"><h3>{action.plan.title}</h3>
      <p className="semantic-meta">{progressStatus(record, version)} · {historical ? `版本 ${record.versions.indexOf(version) + 1}` : `${record.versions.length} 个版本`}</p>
    </div>
    <p className="semantic-row-description">{result}{nextDate && <> · 下次 <time dateTime={nextDate}>{nextDate}</time></>}</p>
    <div className="progress-row-actions">
      <button type="button" className="text-button" onClick={() => open(record.id, historical ? action.id : undefined)}>查看进度 <ArrowRight size={15} aria-hidden="true" /></button>
      {remove && <button type="button" className="text-button button-icon progress-delete" aria-label={action.plan.title + '：删除跟踪记录'} title="删除跟踪记录"
        onClick={() => remove(record)}><Trash2 size={16} aria-hidden="true" /></button>}
    </div>
  </article>;
}
