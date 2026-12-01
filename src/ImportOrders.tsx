import { ArrowRight, Check, Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { datasetOptions, datesIn, dimensions, formatRange, includesDate, isDate, type Dataset, type DateRange } from './orders';
import { downloadExample, downloadTemplate, fieldKeys, fields, makeDataset, mappingIssue, readOrderFile, sameVersion, suggestMapping, validateOrders, type ImportFile, type Mapping } from './orderImport';

import { bindDataset, getWorkspace, saveStore } from './semanticsApi';
import type { SemanticStore } from './semantics';

const steps = ['选择文件', '匹配字段', '校验预览', '确认启用'];
const localTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' });
type OrderFile = Awaited<ReturnType<typeof readOrderFile>>;
type Props = { datasets: Dataset[]; targetName: string; onClose: () => void; onActivate: (dataset: Dataset) => void; onSave: (dataset: Dataset) => Promise<void> };

export default function ImportOrders({ datasets, targetName, onClose, onActivate, onSave }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const stageHeading = useRef<HTMLHeadingElement>(null);
  const uploadToken = useRef(0);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [file, setFile] = useState<OrderFile | null>(null);
  const [sheetName, setSheetName] = useState('');
  const [sheet, setSheet] = useState<ReturnType<ImportFile['sheet']> | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [validation, setValidation] = useState<ReturnType<typeof validateOrders> | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [store, setStore] = useState('');
  const [storeId, setStoreId] = useState('');
  const [timeZone, setTimeZone] = useState('Asia/Shanghai');
  const [stores, setStores] = useState<SemanticStore[]>([]);
  const selectedStore = stores.find((item) => item.id === storeId);
  const zone = selectedStore?.timeZone ?? timeZone;
  useEffect(() => { void getWorkspace('business').then((value) => setStores(value.stores)).catch(() => {}); }, []);
  const [range, setRange] = useState<DateRange>({ start: '', end: '' });
  const [coverage, setCoverage] = useState<'all' | 'selected' | ''>('');
  const [checkedDates, setCheckedDates] = useState<string[]>([]);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); uploadToken.current++; };
  }, []);

  useEffect(() => { stageHeading.current?.focus(); }, [step]);

  const prior = file && sheetName ? datasets.find((dataset) => sameVersion(dataset, file, sheetName)) : undefined;
  const mapped = mappingIssue(mapping);
  const rangeValid = isDate(range.start) && isDate(range.end) && range.start <= range.end;
  const days = useMemo(() => rangeValid ? datesIn(range) : [], [range, rangeValid]);
  const completeDates = coverage === 'all' ? days : days.filter((date) => checkedDates.includes(date));
  const canUseRange = rangeValid && (!validation?.dates || (includesDate(range, validation.dates.start) && includesDate(range, validation.dates.end)));
  const candidate = file && sheet && validation && !validation.issues.length && (selectedStore || store.trim()) && canUseRange && completeDates.length > 0;
  const available = validation && file ? datasetOptions({
    id: '', store: { id: '', name: '' }, source: { kind: 'import', filename: file.name, hash: file.hash, sheet: sheetName, importedAt: '' },
    range: validation.dates ?? range, completeDates: validation.dates ? datesIn(validation.dates) : [], orders: validation.orders,
  }).dimensions.filter((dimension) => dimension !== 'day') : [];

  function chooseStore(id: string, timeZone = 'Asia/Shanghai') {
    setStoreId(id);
    setTimeZone(timeZone);
    setError('');
    if (!file || !sheet) return;
    try {
      const checked = validateOrders(sheet, mapping, file.date1904, stores.find((item) => item.id === id)?.timeZone ?? timeZone);
      setValidation(checked);
      if (checked.dates && (checked.dates.start !== validation?.dates?.start || checked.dates.end !== validation?.dates?.end)) {
        setRange(checked.dates);
        setCheckedDates([]);
        setCoverage('');
      }
    } catch {
      setError('请输入有效的时区，例如 Asia/Shanghai。');
    }
  }

  async function activatePrior(item: Dataset) {
    if (saving) return;
    setSaving(true);
    try {
      if (item.source.kind === 'import' && item.source.normalizationVersion) await bindDataset(item, item.store.id);
      onActivate(item);
    } catch (error) {
      setError(error instanceof Error ? error.message : '无法启用订单版本。');
      setSaving(false);
    }
  }

  function selectSheet(nextFile: OrderFile, name: string) {
    setSheetName(name);
    setSheet(null);
    setMapping({});
    setError('');
    if (!name) return;
    try {
      const table = nextFile.sheet(name);
      setSheet(table);
      setMapping(suggestMapping(table.headers));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法读取所选工作表。');
    }
  }

  async function selectFile(next: File | undefined) {
    if (!next) return;
    const token = ++uploadToken.current;
    setBusy(true);
    setFile(null);
    setSheet(null);
    setSheetName('');
    setCoverage('');
    setCheckedDates([]);
    setValidation(null);
    setError('');
    try {
      const read = await readOrderFile(next);
      if (token !== uploadToken.current) return;
      setFile(read);
      selectSheet(read, read.sheetNames.length === 1 ? read.sheetNames[0] : '');
    } catch (reason) {
      if (token === uploadToken.current) setError(reason instanceof Error ? reason.message : '读取文件失败，请重新选择。');
    } finally {
      if (token === uploadToken.current) setBusy(false);
    }
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    void selectFile(event.dataTransfer.files[0]);
  }

  function next() {
    setError('');
    if (step === 1 && file && sheet) {
      const checked = validateOrders(sheet, mapping, file.date1904);
      setValidation(checked);
      setRange(checked.dates ?? { start: '', end: '' });
      setCheckedDates([]);
      setCoverage('');
    }
    setStep(step + 1);
  }

  async function confirm() {
    if (!candidate || saving || !file || !sheet || !validation) return;
    setError('');
    setSaving(true);
    try {
      const checked = validateOrders(sheet, mapping, file.date1904, zone);
      if (checked.issues.length || (checked.dates && (!includesDate(range, checked.dates.start) || !includesDate(range, checked.dates.end)))) throw new Error('请核对支付日期和确认的日期覆盖。');
      const target = selectedStore ?? await saveStore({ name: store, timeZone: zone, scope: 'business' });
      if (!selectedStore) { setStores((items) => [...items, target]); setStoreId(target.id); }
      await onSave(await makeDataset(file, sheetName, target, range, completeDates, checked, mapping));
    } catch (error) {
      setError(error instanceof Error ? error.message : '本机保存失败，请重试。');
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} className="import-dialog" aria-labelledby="import-heading" onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
      <header className="import-heading">
        <div><h2 id="import-heading">导入订单</h2><p>导入到「{targetName}」，支持 .xlsx 和 .csv，每行一笔订单</p></div>
        <button type="button" className="button button-icon" aria-label="关闭导入" disabled={saving} onClick={onClose}><X size={20} aria-hidden="true" /></button>
      </header>
      <ol className="import-steps" aria-label="导入进度">{steps.map((label, index) => <li key={label} aria-current={step === index ? 'step' : undefined} data-complete={index < step}><span>{index < step ? <Check size={13} aria-hidden="true" /> : index + 1}</span>{label}</li>)}</ol>
      <div className="import-body">
        <h3 ref={stageHeading} tabIndex={-1}>{steps[step]}</h3>
        {step === 0 && (
          <>
            <div className="file-drop" data-dragging={dragging} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={drop}>
              <FileSpreadsheet size={27} strokeWidth={1.7} aria-hidden="true" />
              <strong>{busy ? '正在读取订单文件' : file?.name ?? '把订单文件拖到这里'}</strong>
              <input type="file" ref={fileInput} accept=".xlsx,.csv" hidden onChange={(event) => { void selectFile(event.target.files?.[0]); event.target.value = ''; }} />
              <button className="button button-outline" type="button" disabled={busy} onClick={() => fileInput.current?.click()}><Upload size={15} aria-hidden="true" />{file ? '重新选择' : '选择文件'}</button>
            </div>
            {file && file.sheetNames.length > 1 && <label className="field import-sheet">工作表<select value={sheetName} onChange={(event) => selectSheet(file, event.target.value)}><option value="">请选择工作表</option>{file.sheetNames.map((name) => <option key={name}>{name}</option>)}</select></label>}
            {prior && prior.source.kind === 'import' && (
              <div className="import-notice" role="status"><strong>这份文件已导入</strong><p>已有版本覆盖 {formatRange(prior.range)}，导入于 {localTime.format(new Date(prior.source.importedAt))}。</p></div>
            )}
            <div className="import-downloads">
              <button className="text-button" type="button" onClick={downloadTemplate}><Download size={15} aria-hidden="true" />下载标准模板</button>
              <details><summary>下载示例订单</summary><div>
                <button type="button" className="text-button" onClick={() => downloadExample('orders')}>订单量下滑（Excel）</button>
                <button type="button" className="text-button" onClick={() => downloadExample('ticket')}>客单价下滑（CSV）</button>
              </div></details>
            </div>
          </>
        )}
        {step === 1 && sheet && (
          <>
            <p className="form-caption">请核对自动匹配结果。必填为订单号、支付时间、订单状态、实付金额和退款金额。</p>
            <div className="mapping-grid">
              {fieldKeys.map((key) => <label className="field" key={key}>{fields[key].label} <small>{fields[key].required ? '必填' : '选填'}</small>
                <select value={mapping[key] ?? ''} onChange={(event) => setMapping({ ...mapping, [key]: event.target.value === '' ? undefined : Number(event.target.value) })}>
                  <option value="">{fields[key].required ? '请选择原表列' : '暂不导入'}</option>
                  {sheet.headers.map((header, index) => <option key={index} value={index}>{header}（第 {index + 1} 列）</option>)}
                </select>
              </label>)}
            </div>
            {mapped && <p className="form-caption" role="status">{mapped}</p>}
            <h4 className="import-subheading">原表预览</h4>
            <div className="table-scroll" tabIndex={0} role="region" aria-label="原表预览">
              <table className="result-table raw-table">
                <thead><tr><th scope="col">行号</th>{sheet.headers.map((header, index) => <th key={index} scope="col">{header}</th>)}</tr></thead>
                <tbody>{sheet.rows.slice(0, 5).map((row) => <tr key={row.number}><th scope="row">{row.number}</th>{sheet.headers.map((_, index) => <td key={index}>{row.cells[index]?.display || '—'}</td>)}</tr>)}</tbody>
              </table>
            </div>
          </>
        )}
        {step === 2 && validation && (
          <>
            <dl className="import-counts"><div><dt>有效订单</dt><dd>{validation.orders.length}</dd></div><div><dt>按状态排除</dt><dd>{validation.excluded}</dd></div><div><dt>完全重复</dt><dd>{validation.duplicates}</dd></div></dl>
            <p className="form-caption">可用维度：{available.length ? available.map((key) => dimensions[key]).join('、') : '仅按日'}</p>
            {validation.unrecognizedTypes > 0 && <p className="form-caption">有 {validation.unrecognizedTypes} 笔订单类型无法识别，需补齐后才会显示组合占比。</p>}
            {validation.issues.length > 0 ? (
              <div className="validation-errors" role="alert">
                <strong>发现 {validation.issues.length} 处错误。请修改原文件后重新选择。</strong>
                <ul>{validation.issues.slice(0, 40).map((issue, index) => <li key={index}>第 {issue.row} 行，{issue.column}。{issue.message}</li>)}</ul>
                {validation.issues.length > 40 && <p>已列出前 40 处，修正后可继续校验。</p>}
              </div>
            ) : <p className="form-caption">完全相同的订单只保留一次。下一步确认门店和完整日期。</p>}
          </>
        )}
        {step === 3 && (
          <>
            <div className="coverage-fields">
              <label className="field">归属门店<select value={storeId} disabled={saving} onChange={(event) => chooseStore(event.target.value)}>
                <option value="">创建门店</option>{stores.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.id.slice(0, 8)}</option>)}
              </select></label>
              {!selectedStore && <><label className="field">门店名称<input value={store} maxLength={120} placeholder="例如：晴窗咖啡" disabled={saving} onChange={(event) => setStore(event.target.value)} /></label>
                <label className="field">门店时区<input value={timeZone} maxLength={80} disabled={saving} onChange={(event) => setTimeZone(event.target.value)} onBlur={() => chooseStore('', timeZone)} /></label></>}
              {selectedStore && <p className="form-caption">门店时区 {selectedStore.timeZone}</p>}
              <label className="field">覆盖起始日<input type="date" value={range.start} max={range.end || undefined} onChange={(event) => setRange({ ...range, start: event.target.value })} /></label>
              <label className="field">覆盖截止日<input type="date" value={range.end} min={range.start || undefined} onChange={(event) => setRange({ ...range, end: event.target.value })} /></label>
            </div>
            {rangeValid && !canUseRange && <p className="form-error" role="alert">覆盖范围需要包含文件中的支付日期。</p>}
            <fieldset className="coverage-options">
              <legend>哪些日期的订单已完整导出？</legend>
              <label><input type="radio" name="coverage" value="all" checked={coverage === 'all'} onChange={() => setCoverage('all')} />整个范围都完整</label>
              <label><input type="radio" name="coverage" value="selected" checked={coverage === 'selected'} onChange={() => setCoverage('selected')} />逐日确认完整日期</label>
              <p className="form-caption">完整日期没有有效订单时记为 0，未确认的日期会留空。至少确认一天。</p>
              {coverage === 'selected' && days.length > 0 && (
                <div className="day-checks" role="group" aria-label="完整日期">
                  {days.map((date) => <label key={date}><input type="checkbox" checked={checkedDates.includes(date)} onChange={(event) => setCheckedDates((current) => event.target.checked ? [...current, date] : current.filter((day) => day !== date))} />{date}</label>)}
                </div>
              )}
            </fieldset>
            {candidate && <p className="form-caption">已确认 {completeDates.length}/{days.length} 天完整，覆盖这些日期的有效订单 {validation?.orders.filter(({ date }) => completeDates.includes(date)).length} 笔。</p>}
          </>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
      <footer className="import-actions">
        {step > 0 ? <button type="button" className="button button-outline" disabled={saving} onClick={() => { setError(''); setStep(step - 1); }}>上一步</button>
          : <button type="button" className="button button-outline" disabled={saving} onClick={onClose}>取消</button>}
        {step === 0 && prior ? <><button type="button" className="text-button" disabled={!sheet || busy || saving} onClick={next}>按新条件导入</button><button type="button" className="button button-primary" disabled={saving} onClick={() => void activatePrior(prior)}>使用已有版本 <ArrowRight size={15} aria-hidden="true" /></button></>
          : step < 3 ? <button type="button" className="button button-primary" disabled={busy || (step === 0 && !sheet) || (step === 1 && Boolean(mapped)) || (step === 2 && Boolean(validation?.issues.length))} onClick={next}>{step === 1 ? '校验订单' : '下一步'} <ArrowRight size={15} aria-hidden="true" /></button>
            : <button type="button" className="button button-primary" disabled={!candidate || saving} onClick={() => void confirm()}>{saving ? '正在保存' : '保存并启用'} <ArrowRight size={15} aria-hidden="true" /></button>}
      </footer>
    </dialog>
  );
}
