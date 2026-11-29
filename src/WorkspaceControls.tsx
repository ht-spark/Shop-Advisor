import { CalendarDays, ChevronDown, FileSpreadsheet, SlidersHorizontal, Upload } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { dayOptions, dimensions, formatRange, isDate, slotLabel, sceneKeys, scenes, type Scene, type Context, type Dataset, type DateRange, type Dimension, type Filters, type Period, type TimeSlot } from './orders';

export type ControlsProps = {
  dataset: Dataset; onImport: () => void; period: Period; context: Context; filters: Filters; channelOptions: string[]; timeOptions: TimeSlot[]; available: Dimension[]; dimension: Dimension;
  pickScene: (scene: Scene) => void;
  pickPeriod: (period: Period) => void; pickFilters: (filters: Filters) => void; pickDimension: (dimension: Dimension) => void;
};

function CustomDates({ dataset, current, period, onApply }: { dataset: Dataset; current: DateRange; period: Period; onApply: (period: DateRange) => void }) {
  const [draft, setDraft] = useState<DateRange>({ start: current.start < dataset.range.start ? dataset.range.start : current.start, end: current.end });
  const [error, setError] = useState('');

  function apply(event: FormEvent) {
    event.preventDefault();
    if (!isDate(draft.start) || !isDate(draft.end) || draft.start > draft.end) {
      setError('请选择有效的起止日期。');
      return;
    }
    setError('');
    onApply(draft);
  }

  const applied = typeof period !== 'number' && period.start === draft.start && period.end === draft.end;
  return <form className="custom-dates" onSubmit={apply}>
    <label className="field">起始日<input type="date" value={draft.start} min={dataset.range.start} max={draft.end || dataset.range.end} required onChange={(event) => setDraft({ ...draft, start: event.target.value })} /></label>
    <label className="field">截止日<input type="date" value={draft.end} min={draft.start || dataset.range.start} max={dataset.range.end} required onChange={(event) => setDraft({ ...draft, end: event.target.value })} /></label>
    <button type="submit" className="button button-outline" disabled={applied}>{applied ? '已应用' : '应用日期'}</button>
    {error && <p className="form-error" role="alert">{error}</p>}
  </form>;
}

type DateControlsProps = Pick<ControlsProps, 'dataset' | 'period' | 'context' | 'pickPeriod'>;

export function DateControls({ dataset, period, context, pickPeriod }: DateControlsProps) {
  const [editingCustom, setEditingCustom] = useState(false);
  const customButton = useRef<HTMLButtonElement>(null);
  function closeCustom() {
    setEditingCustom(false);
    customButton.current?.focus({ preventScroll: true });
  }
  return (
    <section className="date-controls" aria-labelledby="range-settings" onKeyDown={(event) => {
      if (event.key === 'Escape' && editingCustom) {
        event.preventDefault();
        closeCustom();
      }
    }}>
      <h2 id="range-settings"><CalendarDays size={16} aria-hidden="true" />日期范围</h2>
      <div className="segmented period-tabs" role="group" aria-label="日期范围">
        {dayOptions.map((option) => <button key={option} type="button" aria-pressed={period === option} onClick={() => { setEditingCustom(false); pickPeriod(option); }}>近 {option} 天</button>)}
        <button ref={customButton} type="button" data-selected={typeof period !== 'number'} aria-expanded={editingCustom} aria-controls="custom-date-panel" onClick={() => setEditingCustom(!editingCustom)}>自定义</button>
      </div>
      <dl className="filter-periods"><div><dt>本期</dt><dd>{formatRange(context.current, true).replace(' 至 ', '至')}</dd></div><div><dt>对比期</dt><dd>{formatRange(context.previous, true).replace(' 至 ', '至')}</dd></div></dl>
      <div id="custom-date-panel" className="custom-date-panel" hidden={!editingCustom}>
        {editingCustom && <CustomDates key={dataset.id} dataset={dataset} current={context.current} period={period} onApply={(range) => { pickPeriod(range); closeCustom(); }} />}
      </div>
    </section>
  );
}

export function WorkspaceControls({ onImport, filters, channelOptions, timeOptions, available, dimension, pickFilters, pickDimension, rules, dataset, pickScene }: { rules?: Context['rules'] } & Omit<ControlsProps, 'period' | 'context' | 'pickPeriod'>) {
  const filtered = Boolean(filters.channel || filters.timeSlot);
  return (
    <details className="overview-controls">
      <summary className="overview-toggle">
        <span><SlidersHorizontal size={16} aria-hidden="true" />数据与筛选</span>
        <ChevronDown className="overview-toggle-chevron" size={16} aria-hidden="true" />
      </summary>
      <div id="overview-filters" className="overview-filter-grid">
      <section className="filter-section" aria-labelledby="source-settings">
        <h2 id="source-settings"><FileSpreadsheet size={16} aria-hidden="true" />订单文件</h2>
        <div className="filter-source-actions">
          <label className="field">演示场景<select value={dataset.source.kind === 'demo' ? dataset.source.scene : ''} onChange={(event) => pickScene(event.target.value as Scene)}>
            {dataset.source.kind === 'import' && <option value="" disabled>导入订单</option>}
            {sceneKeys.map((scene) => <option value={scene} key={scene}>{scenes[scene].label}</option>)}
          </select></label>
          <button type="button" className="button button-primary" onClick={onImport}><Upload size={16} aria-hidden="true" />导入文件</button>
        </div>
      </section>

      <section className="filter-section filter-fields" aria-labelledby="filter-settings">
        <div className="filter-section-heading">
          <h2 id="filter-settings"><SlidersHorizontal size={15} aria-hidden="true" />筛选设置</h2>
          {filtered && <button className="text-button filter-clear" type="button" onClick={() => pickFilters({ channel: '', timeSlot: '' })}>清除</button>}
        </div>
        <div className="filter-select-grid"><label className="field">渠道<select value={filters.channel} disabled={!channelOptions.length && !filters.channel} onChange={(event) => pickFilters({ ...filters, channel: event.target.value })}>
          <option value="">{channelOptions.length ? '全部渠道' : '缺少完整渠道字段'}</option>{filters.channel && !channelOptions.includes(filters.channel) && <option>{filters.channel}</option>}{channelOptions.map((channel) => <option key={channel}>{channel}</option>)}
        </select></label>
        <label className="field">营业时段<select value={filters.timeSlot} disabled={!timeOptions.length && !filters.timeSlot} onChange={(event) => pickFilters({ ...filters, timeSlot: event.target.value as TimeSlot | '' })}>
          <option value="">{timeOptions.length ? '全天' : '缺少支付时分'}</option>{filters.timeSlot && !timeOptions.includes(filters.timeSlot) && <option value={filters.timeSlot}>{slotLabel(filters.timeSlot, rules)}</option>}{timeOptions.map((slot) => <option key={slot} value={slot}>{slotLabel(slot, rules)}</option>)}
        </select></label>
        <label className="field">对比维度<select value={dimension} onChange={(event) => pickDimension(event.target.value as Dimension)}>
          {available.map((key) => <option value={key} key={key}>{dimensions[key]}</option>)}
        </select></label></div>
      </section>
      </div>
    </details>
  );
}
