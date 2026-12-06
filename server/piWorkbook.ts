import type { WorkBook } from 'xlsx';
import type { DataWidget } from '../src/dashboardPlan';

export async function readWorkbook(bytes: Buffer, csv = false) {
  const { read } = await import('xlsx');
  if (csv) {
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    const content = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    if (content.includes('\0')) throw new Error('CSV 必须为文本文件。');
    return read(content, { type: 'string', dense: true, cellFormula: false });
  }
  return read(bytes, { type: 'buffer', dense: true, cellFormula: false });
}

export async function previewWorkbook(workbook: WorkBook) {
  const { utils } = await import('xlsx');
  return workbook.SheetNames.map((name) => {
    const sheet = workbook.Sheets[name];
    const rows = sheet?.['!data'] ?? [];
    const range = sheet?.['!ref'];
    const sample: { row: number; cells: Record<string, string> }[] = [];
    for (let index = 0; index < rows.length && sample.length < 10; index += 1) {
      const row = rows[index];
      if (row?.some((cell) => cell?.v !== undefined)) sample.push({ row: index + 1,
        cells: Object.fromEntries(row.slice(0, 32).flatMap((cell, col) => cell?.v === undefined ? [] : [[utils.encode_col(col), String(cell.w ?? cell.v).slice(0, 160)]])),
      });
    }
    return { name, range, sample };
  }).filter(({ sample }) => sample.length);
}

const round = (value: number) => Number(value.toPrecision(15));
export type WorkbookQuery = { sheet: string; headerRow: number; sumColumns?: string[]; groupBy?: string[]; columns?: string[]; filter?: { column: string; from: string; to: string }; offset?: number };

const additiveHeader = /^(?:营业额|净营业额|销售额|营收|订单量|订单数|单量|营业成本|销售成本|原料成本|包装成本|平台佣金|固定成本分摊|销量|数量|revenue|orders|cost|quantity)(?:$|\s*[（(])/i;
const perUnitHeader = /[元¥￥$]\s*[/／]\s*(?:杯|件|份|单|个|瓶|kg)|\bper\b|单价|单杯|单位成本|客单价/i;
const groupHeaders = [/^(商品ID|SKU|product.?id)$/i, /^(渠道|channel)$/i, /^(商品类别|品类|category)$/i, /^(订单类型|order.?type)$/i];

export async function queryWorkbook(workbook: WorkBook, query: WorkbookQuery, dashboardData = false) {
  const { utils } = await import('xlsx');
  const sheet = Object.hasOwn(workbook.Sheets, query.sheet) ? workbook.Sheets[query.sheet] : undefined;
  const rows = sheet?.['!data'];
  const header = rows?.[query.headerRow - 1];
  if (!rows || !header) throw new Error('找不到该工作表或表头行，请查看附件预览。');
  const defaultColumns = !query.sumColumns?.length && !query.groupBy?.length && !query.columns?.length;
  const namedColumns = header.flatMap((cell, i) => cell?.v !== undefined && String(cell.v).trim() ? [{ id: utils.encode_col(i), name: String(cell.v).trim() }] : []);
  const sum = defaultColumns ? namedColumns.filter(({ name }) => additiveHeader.test(name) && !perUnitHeader.test(name)).map(({ id }) => id).slice(0, 8) : [...new Set(query.sumColumns ?? [])];
  const defaultGroup = defaultColumns && sum.length ? groupHeaders.map((pattern) => namedColumns.find(({ name }) => pattern.test(name))?.id).find(Boolean) : undefined;
  const by = defaultGroup ? [defaultGroup] : [...new Set(query.groupBy ?? [])];
  const columns = defaultColumns && !sum.length ? namedColumns.slice(0, 16).map(({ id }) => id) : [...new Set(query.columns ?? [])];
  const selected = [...new Set([...sum, ...by, ...columns, ...(query.filter ? [query.filter.column] : [])])];
  if (!selected.length || selected.some((col) => !/^[A-Z]{1,3}$/.test(col) || header[utils.decode_col(col)]?.v === undefined)) {
    throw new Error('请使用预览表头中存在的列字母。');
  }
  if (query.filter && query.filter.from > query.filter.to) throw new Error('筛选起点不能晚于终点。');
  const index = new Map(selected.map((col) => [col, utils.decode_col(col)]));
  const headers = Object.fromEntries(selected.map((col) => [col, String(header[index.get(col)!].v).slice(0, 120)]));
  const offset = query.offset ?? 0;
  const groups = new Map<string, { keys: string[]; rows: number; sums: number[]; numeric: number[] }>();
  const values: { row: number; cells: (string | number | null)[] }[] = [];
  let matchedRows = 0;
  let firstMatch = 0;
  let lastMatch = 0;
  rows.forEach((row, i) => {
    if (i < query.headerRow || !row?.some((cell) => cell?.v !== undefined && cell.v !== '')) return;
    if ((defaultColumns || dashboardData) && sum.length && row.some((cell) => /^(?:全月合计|合计|小计|总计|subtotal|grand total|total)$/i.test(String(cell?.v ?? '').trim()))) return;
    const cell = (column: string) => row[index.get(column)!];
    const display = (column: string) => String(cell(column)?.w ?? cell(column)?.v ?? '').trim();
    if (query.filter) {
      const value = display(query.filter.column).slice(0, query.filter.from.length);
      if (!value || value < query.filter.from || value > query.filter.to) return;
    }
    if (dashboardData && selected.every((col) => !display(col))) return;
    if (!firstMatch) firstMatch = i + 1;
    lastMatch = i + 1;
    matchedRows += 1;
    if (!sum.length && !by.length) {
      if (matchedRows > offset && values.length < 40) values.push({ row: i + 1, cells: columns.map((col) => {
        const value = cell(col)?.v;
        return dashboardData && typeof value === 'number' && Number.isFinite(value) ? value : display(col).slice(0, 220) || null;
      }) });
      return;
    }
    const keys = by.map((col) => display(col).slice(0, 120));
    const key = JSON.stringify(keys);
    const group = groups.get(key) ?? { keys, rows: 0, sums: sum.map(() => 0), numeric: sum.map(() => 0) };
    group.rows += 1;
    sum.forEach((col, n) => {
      const value = cell(col)?.v;
      if (typeof value === 'number' && Number.isFinite(value)) { group.sums[n] += value; group.numeric[n] += 1; }
    });
    groups.set(key, group);
  });
  const evidence = { headers, matchedRows, firstMatch, lastMatch, ...(defaultColumns ? { defaultColumns: true } : {}) };
  if (!sum.length && !by.length) return { ...evidence, columns, values, nextOffset: offset + values.length < matchedRows ? offset + values.length : undefined };
  return { ...evidence, sumColumns: sum, groupBy: by, groupCount: groups.size,
    groups: Array.from(groups.values()).slice(offset, offset + 48).map((group) => ({ ...group, sums: group.sums.map((value, i) => group.numeric[i] ? round(value) : null) })),
    nextOffset: offset + 48 < groups.size ? offset + 48 : undefined };
}

export async function workbookWidget(workbook: WorkBook, view: Pick<DataWidget, 'kind' | 'title' | 'width' | 'file' | 'sheet'>,
  headerRow: number, valueColumns: string[], groupColumn: string | undefined, operation: 'rows' | 'sum' | 'count') {
  if (operation === 'sum' && !valueColumns.length) throw new Error('请选择需要求和的数值列。');
  if (operation === 'rows' && !valueColumns.length && !groupColumn) throw new Error('请选择要展示的列。');
  if (operation === 'count' && !groupColumn && !valueColumns.length) throw new Error('请选择一列作为计数依据。');
  if (view.kind === 'metric' && (groupColumn || operation === 'rows' || (operation === 'sum' && valueColumns.length !== 1))) {
    throw new Error('指标卡须使用单个汇总数值。');
  }
  if ((view.kind === 'line' || view.kind === 'bar') && !groupColumn) throw new Error('图表需要横轴列。');

  const query = { sheet: view.sheet, headerRow };
  const selected = [...new Set([...(groupColumn ? [groupColumn] : []), ...valueColumns])];
  const output = await queryWorkbook(workbook, operation === 'rows' || (operation === 'count' && !groupColumn)
    ? { ...query, columns: selected }
    : { ...query, groupBy: groupColumn ? [groupColumn] : [], sumColumns: operation === 'sum' ? valueColumns : [] }, true);
  let data: Pick<DataWidget, 'columns' | 'rows' | 'totalRows'>;
  if (operation === 'count' && !groupColumn) {
    data = { columns: ['记录数'], rows: [[output.matchedRows]], totalRows: 1 };
  } else if ('groups' in output && output.groups && output.groupCount !== undefined) {
    data = { columns: [...(groupColumn ? [output.headers[groupColumn]] : []), ...(operation === 'count' ? ['记录数'] : valueColumns.map((col) => output.headers[col]))],
      rows: output.groups.map(({ keys, sums, rows }) => [...keys, ...(operation === 'count' ? [rows] : sums)]), totalRows: output.groupCount };
    if (view.kind === 'line') data.rows.sort(([a], [b]) => String(a).localeCompare(String(b), 'zh-CN', { numeric: true }));
  } else if ('values' in output && output.values) {
    data = { columns: selected.map((col) => output.headers[col]), rows: output.values.map(({ cells }) => cells), totalRows: output.matchedRows };
  } else throw new Error('无法读取所选数据。');
  if (!output.matchedRows || !data.rows.length) throw new Error('所选范围没有数据行，请核对表头。');
  if (view.kind !== 'table' && !data.rows.some((row) => row.slice(groupColumn ? 1 : 0).some((cell) => typeof cell === 'number'))) {
    throw new Error('所选列没有数值，请改选数值列或用表格展示。');
  }
  return { ...view, ...data };
}
