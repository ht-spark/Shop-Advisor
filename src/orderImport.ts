import * as XLSX from 'xlsx';
import { normalizationVersion, type SemanticStore } from './semantics';
import { includesDate, isDate, shiftDate, type DateRange, type Dataset, type Order, type OrderType } from './orders';

export const fields = {
  id: { label: '订单号', required: true, aliases: ['流水号', '订单编号', '交易单号', '单号', '订单id', 'order_id', 'order_no'] },
  payment: { label: '支付时间', required: true, aliases: ['成交时间', '支付日期', '支付日期或时间', '付款时间', '交易日期', '交易时间', 'paid_at', 'payment_time', 'payment_date'] },
  status: { label: '订单状态', required: true, aliases: ['状态', '支付状态', '交易状态', 'order_status', 'status'] },
  paid: { label: '退款前实付金额', required: true, aliases: ['实付金额', '支付金额', '实收金额', '成交金额', '订单实付', 'paid_amount', 'amount'] },
  refund: { label: '累计退款金额', required: true, aliases: ['退款金额', '退款合计', '累计退款', '已退款金额', 'refund_amount', 'refund'] },
  channel: { label: '渠道', required: false, aliases: ['订单渠道', '来源渠道', '来源', '销售渠道', 'channel'] },
  type: { label: '订单类型', required: false, aliases: ['订单类别', '类型', '是否组合单', 'order_type', 'type'] },
} as const;
export type Field = keyof typeof fields;
export const fieldKeys = Object.keys(fields) as Field[];
export type Mapping = Partial<Record<Field, number>>;
type Cell = { value: string | number | boolean; display: string; numberFormat?: string; invalid?: boolean };
type SourceRow = { number: number; cells: Array<Cell | undefined> };
type SourceSheet = { name: string; headers: string[]; headerRow: number; rows: SourceRow[] };
export type ImportFile = { name: string; hash: string; sheetNames: string[]; sheet: (name: string) => SourceSheet };

const cellText = (value: string) => ({ value, display: value });
const hasContent = (row: SourceRow) => row.cells.some((cell) => cell && (cell.invalid || cell.display.trim() !== ''));

function csvRows(text: string) {
  const rows: SourceRow[] = [];
  const clean = text.replace(/^\uFEFF/, '');
  const separator = /^[^,\r\n]*\t/.test(clean) ? '\t' : !/^[^\r\n]*,/.test(clean) && /^[^\r\n]*;/.test(clean) ? ';' : ',';
  let cells: Cell[] = [];
  let value = '';
  let quoted = false;
  let closed = false;
  let line = 1;
  let rowStart = 1;
  function endCell() {
    cells.push(cellText(value));
    value = '';
    closed = false;
  }
  function endRow() {
    endCell();
    rows.push({ number: rowStart, cells });
    cells = [];
  }
  for (let i = 0; i < clean.length; i++) {
    const char = clean[i];
    if (char === '"') {
      if (quoted && clean[i + 1] === '"') { value += '"'; i++; }
      else if (quoted) { quoted = false; closed = true; }
      else if (!value && !closed) quoted = true;
      else throw new Error(`第 ${line} 行的 CSV 引号格式有误。`);
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && clean[i + 1] === '\n') i++;
      if (quoted) value += '\n';
      else endRow();
      line++;
      if (!quoted) rowStart = line;
    } else if (!quoted && char === separator) {
      endCell();
    } else {
      if (closed && !/\s/.test(char)) throw new Error(`第 ${line} 行的 CSV 引号后有多余字符。`);
      if (!closed) value += char;
    }
  }
  if (quoted) throw new Error(`第 ${rowStart} 行的 CSV 引号未闭合。`);
  if (value || cells.length) endRow();
  return rows;
}

function xlsxRows(sheet: XLSX.WorkSheet): SourceRow[] {
  const grouped = new Map<number, SourceRow>();
  for (const [address, data] of Object.entries(sheet)) {
    if (address.startsWith('!')) continue;
    const { r, c } = XLSX.utils.decode_cell(address);
    const cell = data as XLSX.CellObject;
    const raw = cell.v;
    const value = typeof raw === 'number' || typeof raw === 'string' || typeof raw === 'boolean' ? raw : undefined;
    if (value === undefined && !cell.f) continue;
    if (!grouped.has(r)) grouped.set(r, { number: r + 1, cells: [] });
    grouped.get(r)!.cells[c] = { value: value ?? '', display: cell.w ?? String(value ?? ''), numberFormat: typeof cell.z === 'string' ? cell.z : undefined, invalid: cell.t === 'e' || Boolean(cell.f && value === undefined) };
  }
  return [...grouped.values()].sort((a, b) => a.number - b.number);
}

function tableFromRows(name: string, source: SourceRow[]): SourceSheet {
  const rows = source.filter(hasContent);
  const [first, ...body] = rows;
  if (!first) throw new Error('所选工作表没有内容。请选择有列名和订单记录的表。');
  const width = rows.reduce((max, row) => Math.max(max, row.cells.length), 0);
  const headers = Array.from({ length: width }, (_, index) => first.cells[index]?.display.trim() || '未命名列');
  return { name, headers, headerRow: first.number, rows: body };
}

export async function readOrderFile(file: File): Promise<ImportFile & { date1904: boolean }> {
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  if (extension !== 'csv' && extension !== 'xlsx') throw new Error('请选择 .xlsx 或 .csv 订单文件。');
  if (file.size === 0) throw new Error('文件为空。请选择有表头的订单文件。');
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (extension === 'csv') {
    if (new Uint8Array(bytes).includes(0) && new Uint8Array(bytes)[0] !== 0xff && new Uint8Array(bytes)[0] !== 0xfe) throw new Error('文件内容与 CSV 格式不符。');
    let text: string;
    const prefix = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 2));
    if (prefix[0] === 0xff && prefix[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes);
    else if (prefix[0] === 0xfe && prefix[1] === 0xff) text = new TextDecoder('utf-16be').decode(bytes);
    else {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { text = new TextDecoder('gb18030').decode(bytes); }
    }
    return { name: file.name, hash, date1904: false, sheetNames: ['CSV'], sheet: () => tableFromRows('CSV', csvRows(text)) };
  }
  const prefix = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 2));
  if (prefix[0] !== 0x50 || prefix[1] !== 0x4b) throw new Error('文件内容与 .xlsx 格式不符。');
  let workbook: XLSX.WorkBook;
  try { workbook = XLSX.read(bytes, { cellNF: true, cellText: true, cellDates: false }); }
  catch { throw new Error('无法读取该 Excel 文件。请检查文件能否正常打开，或另存为 .xlsx 再试。'); }
  if (!workbook.SheetNames.length) throw new Error('Excel 文件中没有工作表。');
  return { name: file.name, hash, date1904: Boolean(workbook.Workbook?.WBProps?.date1904), sheetNames: workbook.SheetNames, sheet: (name) => tableFromRows(name, xlsxRows(workbook.Sheets[name])) };
}

const normalizeHeader = (label: string) => label.normalize('NFKC').toLowerCase().replace(/\s|[_\-（）():：]|人民币|元|cny/g, '');
export function suggestMapping(headers: string[]): Mapping {
  const normalized = headers.map(normalizeHeader);
  const mapping: Mapping = {};
  for (const field of fieldKeys) {
    for (const alias of [fields[field].label, ...fields[field].aliases]) {
      const index = normalized.indexOf(normalizeHeader(alias));
      if (index !== -1 && !Object.values(mapping).includes(index)) { mapping[field] = index; break; }
    }
  }
  return mapping;
}

export function mappingIssue(mapping: Mapping) {
  if (fieldKeys.some((key) => fields[key].required && mapping[key] === undefined)) return '请匹配所有必填字段。';
  const columns = Object.values(mapping);
  if (new Set(columns).size !== columns.length) return '同一列只能匹配一个字段，请检查重复选择。';
  return '';
}

const labels = {
  paid: ['支付成功', '已支付', '已付款', '付款成功', '交易成功', '交易完成', '已完成', '完成', '成功', 'paid', 'success', 'completed'],
  partial: ['部分退款', '已部分退款', '部分退', 'partialrefund', 'partiallyrefunded'],
  pending: ['未支付', '待支付', '未付款', '待付款', '支付失败', '付款失败', 'unpaid', 'pending'],
  canceled: ['取消', '已取消', '已撤销', '撤销', '作废', '已关闭', '交易关闭', 'canceled', 'cancelled', 'void', 'closed'],
  full_refund: ['已退款', '退款成功', '全额退款', '全退', '已全额退款', 'refunded', 'fullrefund', 'fullyrefunded'],
} as const;
type Status = keyof typeof labels;
const statusNames = new Map<string, Status>(Object.entries(labels).flatMap(([status, aliases]) => aliases.map((alias) => [alias, status as Status])));
const typeNames = new Map<string, OrderType>([
  ...['组合', '组合单', '组合订单', '套餐', '套餐单', '套餐订单', '是', 'bundle', 'combo', 'set'].map((key) => [key, 'bundle'] as const),
  ...['单品', '单品单', '单品订单', '非组合单', '否', 'single', 'item'].map((key) => [key, 'single'] as const),
]);
const normalizeValue = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\s_-]/g, '');
const paymentFormatter = (timeZone: string) => new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function readPayment(cell: Cell | undefined, date1904: boolean, formatter: Intl.DateTimeFormat) {
  if (!cell || cell.invalid) return null;
  if (typeof cell.value === 'number') {
    const hasTime = cell.value % 1 !== 0 || /[hs]|am\/pm/i.test(cell.numberFormat ?? '');
    const value = XLSX.SSF.parse_date_code(cell.value, { date1904 });
    if (!value) return null;
    const date = `${value.y}-${String(value.m).padStart(2, '0')}-${String(value.d).padStart(2, '0')}`;
    return isDate(date) ? { date, minute: hasTime ? value.H * 60 + value.M : null } : null;
  }
  const text = String(cell.value).trim().normalize('NFKC');
  const match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(text);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, zone] = match;
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  if (!isDate(date) || (hour && (Number(hour) > 23 || Number(minute) > 59 || Number(second ?? 0) > 59))) return null;
  if (!hour) return { date, minute: null };
  if (!zone) return { date, minute: Number(hour) * 60 + Number(minute) };
  const time = new Date(`${date}T${hour.padStart(2, '0')}:${minute}:${second ?? '00'}${zone.toUpperCase()}`);
  if (!Number.isFinite(time.getTime())) return null;
  const parts = Object.fromEntries(formatter.formatToParts(time).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

function readAmount(cell: Cell | undefined) {
  if (!cell || cell.invalid || typeof cell.value === 'boolean') return null;
  if (typeof cell.value === 'number') {
    const cents = Math.round(cell.value * 100);
    return Number.isSafeInteger(cents) && cell.value >= 0 && Math.abs(cell.value * 100 - cents) < 0.001 ? cents : null;
  }
  const text = cell.value.trim().normalize('NFKC').replace(/^(¥|CNY|RMB)\s*/i, '').replace(/\s*元$/, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, decimal = ''] = text.replace(/,/g, '').split('.');
  const cents = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

function readId(cell: Cell | undefined) {
  if (!cell || cell.invalid || typeof cell.value === 'boolean') return '';
  if (typeof cell.value === 'number') {
    if (!Number.isSafeInteger(cell.value) || cell.value < 0 || String(cell.value).length > 15) return '';
    return /^\d+$/.test(cell.display) ? cell.display : String(cell.value);
  }
  const id = cell.value.trim();
  return /^\d+(?:\.\d+)?e[+-]\d+$/i.test(id) ? '' : id;
}

type ImportIssue = { row: number; column: string; message: string };
type OrderRow = { line: number; status: Status; paid: number; refund: number; paymentValue: string | number; order: Order };
export type Validation = {
  orders: Order[]; excluded: number; duplicates: number; issues: ImportIssue[]; dates: DateRange | null;
  unrecognizedTypes: number;
};

export function validateOrders(sheet: SourceSheet, mapping: Mapping, date1904: boolean, timeZone = 'Asia/Shanghai'): Validation {
  const formatter = paymentFormatter(timeZone);
  const issues: ImportIssue[] = [];
  const seen = new Map<string, OrderRow>();
  const allDates: string[] = [];
  const orders: Order[] = [];
  let excluded = 0;
  let duplicates = 0;
  let unrecognizedTypes = 0;
  let totalCents = 0;
  let amountOutOfRange = false;
  for (const row of sheet.rows) {
    const field = (key: Field) => row.cells[mapping[key] ?? -1];
    function error(key: Field, message: string) {
      const index = mapping[key]!;
      issues.push({ row: row.number, column: `${XLSX.utils.encode_col(index)} 列「${sheet.headers[index]}」`, message });
    }
    const id = readId(field('id'));
    const paymentCell = field('payment');
    const payment = readPayment(paymentCell, date1904, formatter);
    const statusCell = field('status');
    const status = statusCell && !statusCell.invalid ? statusNames.get(normalizeValue(String(statusCell.value))) : undefined;
    const paid = readAmount(field('paid'));
    const refund = readAmount(field('refund'));
    const channelCell = field('channel');
    const channel = channelCell && !channelCell.invalid ? String(channelCell.value).trim() || null : null;
    const typeCell = field('type');
    const rawType = typeCell && !typeCell.invalid ? normalizeValue(String(typeCell.value)) : '';
    const type = typeNames.get(rawType) ?? null;
    if (!id) error('id', '请用文本格式提供订单号，保留前导零和长编号。');
    if (!payment) error('payment', '请填写有效日期或支付时间，例如 2026-11-20 14:30。');
    if (!status) error('status', '请填写支付成功、部分退款、未支付、取消或全额退款等可识别状态。');
    if (paid === null) error('paid', '请填写非负金额，最多两位小数。');
    if (refund === null) error('refund', '请填写累计退款金额，无退款填 0。');
    if (!id || !payment || !status || paid === null || refund === null) continue;
    if (refund > paid) { error('refund', '累计退款金额超过退款前实付金额。'); continue; }
    if (status === 'full_refund' && refund !== paid) { error('refund', '全额退款订单的累计退款金额应等于实付金额。'); continue; }
    allDates.push(payment.date);
    const paymentValue = typeof paymentCell!.value === 'number' ? paymentCell!.value : String(paymentCell!.value).trim();
    const order: Order = { id, ...payment, channel, type, revenueCents: paid - refund };
    const first = seen.get(id);
    if (first) {
      const differences: Field[] = [];
      if (first.paid !== paid) differences.push('paid');
      if (first.refund !== refund) differences.push('refund');
      if (first.status !== status) differences.push('status');
      if (first.paymentValue !== paymentValue || first.order.date !== order.date || first.order.minute !== order.minute) differences.push('payment');
      if (first.order.channel !== channel) differences.push('channel');
      if (first.order.type !== type) differences.push('type');
      if (differences.length) differences.forEach((key) => error(key, `订单号 ${id} 与第 ${first.line} 行记录冲突。`));
      else duplicates++;
      continue;
    }
    seen.set(id, { line: row.number, status, paid, refund, paymentValue, order });
    if (status === 'pending' || status === 'canceled' || status === 'full_refund' || (refund > 0 && paid === refund)) { excluded++; continue; }
    if (rawType && !type) unrecognizedTypes++;
    totalCents += order.revenueCents;
    if (!Number.isSafeInteger(totalCents) && !amountOutOfRange) {
      amountOutOfRange = true;
      error('paid', '文件金额合计超出可精确计算的范围，请拆分后导入。');
    }
    orders.push(order);
  }
  allDates.sort();
  return { orders, issues, duplicates, excluded, unrecognizedTypes, dates: allDates.length ? { start: allDates[0], end: allDates.at(-1)! } : null };
}

export function sameVersion(dataset: Dataset, file: ImportFile, sheet: string) {
  return dataset.source.kind === 'import' && dataset.source.hash === file.hash && dataset.source.sheet === sheet;
}

export async function makeDataset(file: ImportFile, sheet: string, store: Pick<SemanticStore, 'id' | 'name' | 'timeZone'>, range: DateRange, completeDates: string[], validation: Validation, mapping: Mapping): Promise<Dataset> {
  const identity = JSON.stringify([normalizationVersion, store.id, store.timeZone, file.hash, sheet, fieldKeys.map((key) => mapping[key] ?? null), range, completeDates]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  const id = `orders-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  return {
    id, store: { id: store.id, name: store.name },
    source: { kind: 'import', filename: file.name, hash: file.hash, sheet, importedAt: new Date().toISOString(), normalizationVersion, timeZone: store.timeZone },
    range, completeDates, orders: validation.orders.filter((order) => includesDate(range, order.date)),
  };
}

function download(name: string, content: Blob) {
  const url = URL.createObjectURL(content);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const headers = fieldKeys.map((key) => fields[key].label);

function setOrderNumberColumnFormat(bytes: ArrayBuffer) {
  // SheetJS writes cell formats. Apply the text cell's style to the whole column in the generated workbook.
  const archive = XLSX.CFB.read(new Uint8Array(bytes), { type: 'array' });
  const worksheet = XLSX.CFB.find(archive, '/xl/worksheets/sheet1.xml');
  const xml = new TextDecoder().decode(worksheet.content);
  const style = /<c r="A2" s="(\d+)"/.exec(xml)?.[1];
  if (!style) throw new Error('订单号的模板格式无法生成。');
  worksheet.content = new TextEncoder().encode(xml.replace('<col min="1"', `<col style="${style}" min="1"`));
  worksheet.size = worksheet.content.length;
  return new Uint8Array(XLSX.CFB.write(archive, { type: 'array', fileType: 'zip', compression: true }) as ArrayLike<number>);
}

function downloadWorkbook(name: string, rows: (string | number)[][], template = false) {
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  sheet['!cols'] = [{ wch: 28 }, { wch: 24 }, { wch: 16 }, { wch: 19 }, { wch: 19 }, { wch: 16 }, { wch: 16 }];
  for (let row = 2; row <= (template ? 2 : rows.length + 1); row++) {
    const cell = `A${row}`;
    sheet[cell] = { t: 's', v: String(sheet[cell]?.v ?? ''), z: '@' };
  }
  sheet['!ref'] = `A1:G${template ? 2 : rows.length + 1}`;
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '订单');
  const bytes = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  download(name, new Blob([template ? setOrderNumberColumnFormat(bytes) : bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
}

export function downloadTemplate() {
  downloadWorkbook('小店参谋-订单导入模板.xlsx', [], true);
}

export const downloadExample = typeof __SHOP_ADVISOR_CLEAN__ !== 'undefined' && __SHOP_ADVISOR_CLEAN__ ? undefined : (example: 'orders' | 'ticket') => {
  const priorOrders = [51, 56, 62, 53, 56, 61, 61];
  const fewer = [43, 48, 57, 45, 52, 55, 52];
  const rows = Array.from({ length: 14 }, (_, index) => {
    const day = index % 7;
    const recent = index >= 7;
    const fewerOrders = recent && example === 'orders';
    const lowerTicket = recent && example === 'ticket';
    const count = fewerOrders ? fewer[day] : priorOrders[day];
    const beforeAfternoon = Math.floor(priorOrders[day] * 0.45);
    return Array.from({ length: count }, (_, order) => {
      const date = shiftDate('2026-11-13', index);
      const hour = order < Math.floor(beforeAfternoon / 2) ? '09:30' : order < beforeAfternoon ? '12:30' : '15:30';
      const id = `000202611${String(index + 13).padStart(2, '0')}${String(order + 1).padStart(8, '0')}`;
      const type = (order % 10) < (lowerTicket ? 2 : 4) ? '组合单' : '单品单';
      return [id, `${date} ${hour}`, '支付成功', lowerTicket ? 22 : 25, 0, order % 3 === 0 ? '外卖' : '门店', type];
    });
  }).flat();
  if (example === 'orders') downloadWorkbook('示例-订单量下滑.xlsx', rows);
  else download('示例-客单价下滑.csv', new Blob(['\uFEFF', [headers, ...rows].map((row) => row.join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
};
