import { CalendarDays } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { dayOptions, formatRange, isDate, type Context, type Dataset, type DateRange, type Period } from './orders';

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

type DateControlsProps = { dataset: Dataset; period: Period; context: Context; pickPeriod: (period: Period) => void };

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
