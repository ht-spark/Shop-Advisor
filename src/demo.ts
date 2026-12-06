import type { ActionDecision, ActionPlan, ExperienceUse, RecallCandidate } from './evolution';
import type { SemanticSnapshot } from './semantics';
import { cleanEdition } from './buildEdition';
import { datesIn, formatMetric, formatMinuteRange, formatRange, incompleteNotice, isComparable, percentChange, queryBreakdown, queryMetrics, shiftDate, slotLabel, timeSlots, type Context, type Dataset, type DetailRow, type Dimension, type Order, type Scene, type Summary, type TimeSlot } from './orders';

// Keep sample data out of the clean build, including the generated follow-up orders.
const samples = typeof __SHOP_ADVISOR_CLEAN__ !== 'undefined' && __SHOP_ADVISOR_CLEAN__ ? undefined : (() => {
  const store = { id: 'qingchuang-wensan', name: '晴窗咖啡（文三路店）' };
  const range = { start: '2026-10-30', end: '2026-11-26' };
  const usualOrders = [66, 79, 72, 64, 69, 76, 72];
  const salesWeeks = [[64, 77, 70, 62, 67, 74, 70], [67, 76, 70, 63, 66, 75, 68], usualOrders, [67, 78, 73, 65, 70, 74, 71]];
  const laterOrders = [55, 62, 59, 51, 60, 61, 58];
  const quieterOrders = [58, 69, 63, 53, 65, 57, 61];
  const usualTicket = [3440, 3520, 3450, 3310, 3480, 3420, 3490];
  const usualAfternoon = [24, 29, 27, 23, 26, 28, 26];
  const quieterAfternoon = [16, 20, 20, 15, 18, 16, 19];
  const demoDatasets = new Map<Scene, Dataset>();

  function demoDataset(scene: Scene): Dataset {
    const existing = demoDatasets.get(scene);
    if (existing) return existing;
    const orders: Order[] = salesWeeks.flatMap((week, weekIndex) => week.flatMap((baseOrders, index) => {
      const changed = weekIndex === salesWeeks.length - 1;
      const fewerOrders = changed && scene !== 'ticket';
      const reducedTicket = changed && scene === 'ticket';
      const count = scene === 'channel' && changed ? laterOrders[index] : fewerOrders ? quieterOrders[index] : reducedTicket ? usualOrders[index] : baseOrders;
      const afternoon = fewerOrders ? quieterAfternoon[index] : usualAfternoon[index];
      const remaining = count - afternoon;
      const morning = Math.round(remaining * 0.45);
      const evening = Math.round(remaining * 0.14);
      const bundles = Math.round(count * (reducedTicket ? 0.17 : 0.36));
      const date = shiftDate(range.start, weekIndex * 7 + index);
      const targetCents = quieterOrders[index] * usualTicket[index];
      return Array.from({ length: count }, (_, row) => {
        const minute = row < morning ? 570 : row < remaining - evening ? 750
          : row < count - evening ? (changed && scene === 'missing' ? null : 930) : 1110;
        return {
          id: `${date}-${row}`, date, minute, revenueCents: reducedTicket ? Math.floor(targetCents / count) + Number(row < targetCents % count) : usualTicket[index],
          channel: (scene === 'channel' ? row < Math.ceil(usualOrders[index] / 3) : (row + index) % 3 === 0) ? (scene === 'orders' && row % 2 === 0 ? '平台外送' : '外卖') : '门店',
          type: (row + index * 7) % count < bundles ? 'bundle' : 'single',
        };
      });
    }));
    const dataset: Dataset = { id: `demo-${scene}`, store, source: { kind: 'demo', scene }, range, completeDates: datesIn(range), orders };
    demoDatasets.set(scene, dataset);
    return dataset;
  }

  function demoReviewDataset(context: Context) {
    const scene = context.datasetId.slice('demo-'.length) as Scene;
    const original = demoDataset(scene);
    const dates = { start: shiftDate(range.end, 1), end: shiftDate(range.end, 7) };
    const orders = datesIn(dates).flatMap((date, day) => Array.from({ length: [67, 78, 73, 65, 72, 75, 69][day] }, (_, row): Order => ({
      id: `review-${date}-${row}`, date, minute: row < [20, 23, 22, 19, 24, 23, 21][day] ? 930 : 570,
      revenueCents: 3450, channel: (row + day) % 3 === 0 ? '外卖' : '门店', type: row % 4 === 0 ? 'bundle' : 'single',
    })));
    const dataset: Dataset = { ...original, id: `${original.id}-follow-up`, range: dates, completeDates: datesIn(dates), orders };
    return dataset;
  }

  function reviewAction(report: Report): { text: string; call: Call } {
    const sampleRange = { start: shiftDate(range.end, 1), end: shiftDate(range.end, 3) };
    const baseline = { start: shiftDate(sampleRange.start, -7), end: shiftDate(sampleRange.end, -7) };
    const scene = report.context.datasetId.slice('demo-'.length) as Scene;
    const original = demoDataset(scene);
    const followUpOrders = [67, 78, 73].flatMap((count, day) => Array.from({ length: count }, (_, row): Order => {
      const date = shiftDate(sampleRange.start, day);
      const afternoon = [20, 23, 22][day];
      return { id: `review-${date}-${row}`, date, minute: row < afternoon ? 930 : 570, revenueCents: 3450,
        channel: (row + day) % 3 === 0 ? '外卖' : '门店', type: (row + day) % count < [17, 20, 17][day] ? 'bundle' : 'single' };
    }));
    const dataset = { ...original, orders: [...original.orders, ...followUpOrders], completeDates: [...original.completeDates, ...datesIn(sampleRange)] };
    const filters = { ...report.context.filters };
    if (report.dimension === 'channel' && !filters.channel && report.insight.series) {
      filters.channel = report.insight.series.label.replace(/订单量$/, '');
    }
    if (report.dimension === 'time_slot' && !filters.timeSlot && !filters.timeRange) {
      filters.timeSlot = (Object.keys(timeSlots) as TimeSlot[]).find((key) => report.insight.series?.label === `${slotLabel(key, report.context.rules)}订单量`)
        ?? (report.context.rules?.ownerConfigured ? '' : 'afternoon');
    }
    const context = { ...report.context, current: sampleRange, previous: baseline, filters };
    const summary = queryMetrics(dataset, context);
    const productMix = report.dimension === 'product_mix';
    const combos = productMix ? queryBreakdown(dataset, context, summary, 'product_mix')[0] : undefined;
    const scope = filters.timeSlot ? slotLabel(filters.timeSlot, context.rules) : filters.timeRange ? formatMinuteRange(filters.timeRange) : filters.channel;
    const metric = productMix ? '组合订单占比' : `${scope}订单量`;
    const unit = productMix ? '%' : ' 单';
    const current = productMix ? combos?.currentShare ?? null : summary.current.orders;
    const previous = productMix ? combos?.previousShare ?? null : summary.previous.orders;
    const value = (amount: number | null) => amount === null ? '缺失' : `${Number(amount.toFixed(1))}${unit}`;
    return {
      text: `模拟回看 ${formatRange(sampleRange, true)}。${metric}为 ${value(current)}，对应基线为 ${value(previous)}。行动效果待继续观察。`,
      call: { tool: 'review_action', label: '行动后指标查询', status: current === null || previous === null ? 'missing' : 'ok', input: { ...context, watch: metric },
        output: { metric, current, previous, unit: unit.trim(), sample: '模拟后续数据' } },
    };
  }
  return { demoDataset, demoReviewDataset, reviewAction,
    breakdownFailure: { code: 'DEMO_QUERY_TIMEOUT', message: '查询超时，请重试。' },
  };
})();

function demoSamples() {
  if (!samples) throw new Error('此版本仅使用实际订单。');
  return samples;
}

export const demoDataset = (scene: Scene) => demoSamples().demoDataset(scene);
export const demoReviewDataset = (context: Context) => demoSamples().demoReviewDataset(context);
export const reviewAction = (report: Report) => demoSamples().reviewAction(report);

export type Call = {
  id?: string;
  parentId?: string;
  requested?: Record<string, unknown>;
  experience?: SemanticSnapshot['entries'][number]['entry'];
  retryOf?: string;
  uses?: ExperienceUse[];
  recallChecked?: boolean;
  requestSource?: 'rules';
  tool: string;
  label: string;
  status: 'ok' | 'missing' | 'error';
  input: Record<string, unknown>;
  output: unknown;
};
export type Insight = {
  title: string;
  body: string;
  series?: { label: string; current: number; previous: number; unit: '单' | '%' };
};
export type Report = {
  context: Context;
  summary: Summary;
  dimension: Dimension;
  detailStatus: Call['status'];
  insight: Insight;
  calls: Call[];
  semantics?: SemanticSnapshot;
  proposedAction?: ActionPlan;
  diagnosisEvidenceId?: string;
  diagnosisOnly?: boolean;
  workbookAnalysis?: boolean;
};

export function selectDimension(context: Context, summary: Summary): Dimension {
  const orderDimension = context.rules?.ownerConfigured && !Object.keys(context.rules.slots).length ? 'channel' : 'time_slot';
  if (context.metric === 'orders') return orderDimension;
  if (context.metric === 'ticket') return 'product_mix';
  const ordersChange = Math.abs(percentChange(summary.current.orders, summary.previous.orders) ?? 0);
  const ticketChange = Math.abs(percentChange(summary.current.ticket, summary.previous.ticket) ?? 0);
  return ordersChange >= ticketChange ? orderDimension : 'product_mix';
}

export function describeInsight(summary: Summary, dimension: Dimension, rows: DetailRow[]): Insight {
  if (!isComparable(summary)) return { title: '周期数据尚不完整', body: `${incompleteNotice(summary)}。图表仍会显示已确认日期的数值。` };
  const { current, previous } = summary;
  if (previous.orders === 0 || current.orders === 0) {
    return { title: previous.orders === 0 ? '对比期没有有效订单' : '本期没有有效订单', body: `本期 ${current.orders} 单，对比期 ${previous.orders} 单。零订单期间的客单价显示为「—」。` };
  }
  if (dimension === 'product_mix') {
    const combos = rows[0];
    if (combos?.currentShare == null || combos.previousShare == null || current.ticket == null || previous.ticket == null) {
      return { title: '需要补齐订单类型', body: '补齐订单类型后，可比较组合单和单品单的占比。' };
    }
    const drop = previous.ticket - current.ticket;
    const share = (value: number) => `${Math.round(value * 10) / 10}%`;
    return {
      title: Math.abs(drop) < 0.02 ? '客单价基本持平' : `每单${drop > 0 ? '少收' : '多收'} ${formatMetric('ticket', Math.abs(drop))}`,
      body: `组合订单占比从 ${share(combos.previousShare)} 变为 ${share(combos.currentShare)}。`,
      series: { label: '组合订单占比', current: Number(combos.currentShare.toFixed(1)), previous: Number(combos.previousShare.toFixed(1)), unit: '%' },
    };
  }
  if (!rows.length) {
    const fewerOrders = current.orders !== null && previous.orders !== null && current.orders < previous.orders;
    return dimension === 'channel'
      ? { title: '需要补齐渠道明细', body: '补齐渠道字段后，可查看变化集中在哪个渠道。' }
      : { title: '需要补齐支付时分', body: `${fewerOrders ? `订单已从 ${previous.orders} 单降到 ${current.orders} 单。` : '汇总订单量已查到。'}补充支付时间的时分后，可查看变化集中的时段。` };
  }
  const declines = rows.filter((row) => row.current !== null && row.previous !== null && row.current < row.previous);
  const largest = declines.sort((a, b) => (b.previous! - b.current!) - (a.previous! - a.current!))[0];
  if (!largest) return { title: '未发现分项订单减少', body: `本期 ${current.orders} 单，对比期 ${previous.orders} 单。` };
  const lost = largest.previous! - largest.current!;
  const title = largest.label === timeSlots.afternoon ? `下午时段少了 ${lost} 单` : `${largest.label}少了 ${lost} 单`;
  return { title, body: `${largest.label}的订单从 ${largest.previous} 单降到 ${largest.current} 单。`, series: { label: `${largest.label}订单量`, current: largest.current!, previous: largest.previous!, unit: '单' } };
}

export function dashboardInsight(dataset: Dataset, context: Context, summary: Summary) {
  if (!cleanEdition && dataset.source.kind === 'demo' && dataset.source.scene === 'failure') {
    return { title: '明细查询会演示超时', body: '本期汇总可以正常查看。进入分析后，可以重试失败的明细查询。' };
  }
  const dimension = selectDimension({ ...context, metric: 'revenue' }, summary);
  return describeInsight(summary, dimension, queryBreakdown(dataset, context, summary, dimension));
}

export function analyze(dataset: Dataset, context: Context, retry?: Report, semantics?: SemanticSnapshot): Report {
  const summary = retry?.summary ?? queryMetrics(dataset, context);
  const dimension = retry?.dimension ?? semantics?.firstDimension ?? selectDimension(context, summary);
  const failure = dataset.source.kind === 'demo' && dataset.source.scene === 'failure' && !retry ? samples?.breakdownFailure : undefined;
  const rows = failure ? [] : queryBreakdown(dataset, context, summary, dimension);
  const detailStatus = failure ? 'error' : !rows.length || !isComparable(summary) ? 'missing' : 'ok';
  const detail: Call = {
    tool: 'query_breakdown', label: '明细查询', status: detailStatus, requestSource: 'rules', requested: { dimension: retry?.dimension ?? selectDimension(context, summary), measure: 'orders' }, input: { ...context, dimension, measure: 'orders' },
    recallChecked: !retry,
    experience: !retry && semantics?.entries.find(({ entry }) => entry.kind === 'diagnosis' && entry.dimension === dimension)?.entry || undefined,
    output: failure ?? { rows, available: rows.length > 0, coverage: summary.coverage },
  };
  const semanticCall: Call[] = semantics?.id ? [{ tool: 'read_business_context', label: '读取业务信息', status: 'ok',
    input: { storeId: context.storeId, datasetId: context.datasetId, current: context.current, previous: context.previous, filters: context.filters, semanticContextId: semantics.id },
    output: { metricVersion: semantics.metricVersion, available: semantics.available, entries: semantics.entries, firstDimension: semantics.firstDimension } }] : [];
  const calls: Call[] = retry?.calls ?? [...semanticCall, { tool: 'query_metrics', label: '周期指标查询', status: isComparable(summary) ? 'ok' : 'missing', input: context, output: summary }];
  const insight = failure ? { title: '周期指标已查到', body: '明细查询超时，可以重试。' } : describeInsight(summary, dimension, rows);
  return { context, summary, dimension, detailStatus, insight, calls: [...calls, detail], semantics: retry?.semantics ?? semantics };
}

export const actionStatuses = { planned: '计划执行', done: '已执行', skipped: '未执行' } as const;
export type ActionStatus = keyof typeof actionStatuses;
export type Confirmation = 'stockout' | 'stock-ok';

function baseAction(report: Report, confirmation?: Confirmation): ActionPlan {
  if (report.proposedAction && confirmation !== 'stock-ok' && (report.workbookAnalysis || report.proposedAction.type === '先核查' || report.detailStatus === 'ok' && isComparable(report.summary))) return report.proposedAction;
  if (!isComparable(report.summary)) {
    return { type: '先核查', title: '补齐可比日期的订单', detail: '核对收银系统的导出日期，补齐待确认的日期后重新比较。', when: '重新导入并确认覆盖后', watch: '营业额和订单量' };
  }
  if (report.detailStatus === 'missing') {
    return { type: '先核查', title: '补齐订单明细字段', detail: '从原系统导出包含完整维度的订单记录，再用相同日期和筛选条件重查。', when: '补齐明细后', watch: '分项订单量' };
  }
  if (report.dimension === 'product_mix') {
    return { type: '先核查', title: '核对组合单的陈列与供给', detail: '检查点心是否按时上架，以及菜单和收银台是否仍有组合推荐。', when: '接下来 3 个可比营业日', watch: '组合订单占比' };
  }
  if (report.dimension === 'channel' && report.insight.series && !confirmation && report.insight.series.current < report.insight.series.previous) {
    const channel = report.insight.series.label.replace(/订单量$/, '');
    return { type: '先核查', title: `核对${channel}渠道的订单变化`, detail: `对照两期的${channel}接单记录、营业安排和活动变化，核实订单减少的原因。`, when: '核对两期记录后', watch: `${channel}订单量` };
  }
  if (!report.insight.series || (report.dimension !== 'time_slot' && report.dimension !== 'channel')) {
    return { type: '先核查', title: '核对接单和营业安排', detail: '回看所选周期的营业时间和各渠道接单记录，确认是否出现暂停营业或下架。', when: '下一个可比周期结束后', watch: '分项订单量' };
  }
  if (confirmation === 'stockout') {
    return { type: '小范围试做', title: '在下滑时段前小批量补货', detail: `高峰前少量补齐提前售罄的商品，记录售罄时间和剩余件数。${report.semantics?.entries.some(({ entry }) => entry.kind === 'constraint' && /每天只能安排一次补货/.test(entry.description)) ? '使用当天唯一一次补货。' : ''}`,
      reason: '店主已核实热销品曾提前售罄。', scope: '下滑时段的相关商品，接下来 3 个可比营业日。',
      when: '试做 3 个可比营业日后', watch: '时段订单量、售罄时间与损耗', stopCondition: '损耗上升或供给跟不上时停止并调整补货量。' };
  }
  if (confirmation === 'stock-ok') {
    return { type: '先核查', title: '核对该时段的外卖接单状态', detail: '检查是否有暂停接单、缩短营业时间或临时下架的情况。', when: '核对接单记录后', watch: '时段订单量' };
  }
  return { type: '先核查', title: '核对热销单品的售罄时间', detail: '查看订单下滑时段的库存记录，确认热销单品是否经常提前售罄。', when: '记录接下来 3 个可比营业日', watch: '时段订单量和售罄时间' };
}

export function actionDecision(report: Report, reason?: Confirmation, matched: RecallCandidate[] = []): ActionDecision {
  const defaultAction = baseAction(report, reason);
  const eligible = report.detailStatus === 'ok' && Boolean(report.proposedAction?.type === '小范围试做' || reason && defaultAction.title !== baseAction(report).title);
  const selected = eligible ? matched.find(({ status, entry }) => status === 'matched'
    && (!entry.positive || reason === 'stockout' || !reason && Boolean(report.proposedAction))
    && (entry.positive || !entry.actionKey || entry.actionKey === defaultAction.title)) : undefined;
  let actual = defaultAction;
  if (selected?.entry.positive) {
    actual = { ...defaultAction, title: selected.entry.alias!, detail: selected.entry.description.split(' 回看从 ')[0] };
  } else if (selected) {
    actual = { ...defaultAction, type: '先核查', title: '核对上次行动未达预期的条件',
      detail: `先核对「${selected.entry.alias}」的执行条件。 ${selected.entry.description}`, when: '核对执行和额外成本后' };
  }
  const candidates = matched.map((item): RecallCandidate => {
    if (item === selected) return { ...item, status: 'adopted', reason: item.entry.positive ? '符合已核实原因与门店约束，优先沿用达标做法。' : '相同动作曾未达预期，先复核执行条件。' };
    if (item.status === 'skipped') return item;
    return { ...item, status: 'skipped', reason: eligible ? '没有影响这次行动排序。' : '当前证据所支持的下一步是核查。' };
  });
  return { reason, defaultAction, actual, candidates, adopted: selected?.entry.id };
}

export function actionFor(report: Report, confirmation?: Confirmation): ActionPlan {
  return actionDecision(report, confirmation, (report.semantics?.entries ?? []).filter(({ entry }) => entry.kind === 'action')
    .map(({ entry }) => ({ entry, status: 'matched', reason: '' }))).actual;
}
