import { nextReviewDate, type ActionProgress, type ProgressVersion } from './actionProgress';
import { shiftDate } from './orders';

export const reviewResult = { met: '达预期', unmet: '未达预期', insufficient: '数据不足' };

function needsData(version: ProgressVersion) {
  const latest = version.reviews.at(-1);
  return Boolean(latest?.gap || latest?.review?.evaluation === 'insufficient');
}

export function progressStatus(item: ActionProgress, version: ProgressVersion) {
  if (item.ended) return '已结束';
  if (!version.action.executedOn) return '待执行';
  if (version.outcome?.state === 'published') return '已入库';
  if (version.outcome?.state === 'review') return '待复核';
  if (version.outcome?.state === 'pending') return '入库待重试';
  if (needsData(version)) return '待补数据';
  return version.action.id === item.activeId ? '跟踪中' : '历史版本';
}

export type ProgressRow = { record: ActionProgress; version: ProgressVersion; nextDate?: string };

// The schedule follows the active version. A past review or publication still belongs
// to the record after a revision; keep its matching version for the drill-down.
export function progressOverview(records: ActionProgress[], timeZone: string, now: Date) {
  const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: timeZone || 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = calendar.format(now);
  function reviewedToday(version: ProgressVersion) {
    return version.reviews.some(({ checkedAt }) => {
      const stamp = Date.parse(checkedAt);
      return Number.isFinite(stamp) && calendar.format(stamp) === today;
    });
  }
  const all: ProgressRow[] = [];
  const reviewed: ProgressRow[] = [];
  const published: ProgressRow[] = [];
  for (const record of records) {
    if (record.deletedAt) continue;
    const active = record.versions.find(({ action }) => action.id === record.activeId);
    if (!active) continue;
    const row = { record, version: active, nextDate: nextReviewDate(record, active) };
    all.push(row);
    const history = [...record.versions].reverse();
    const checked = history.find(reviewedToday);
    const saved = history.find(({ outcome }) => outcome?.state === 'published');
    if (checked) reviewed.push(checked === active ? row : { record, version: checked });
    if (saved) published.push({ record, version: saved });
  }
  const waiting = all.filter((row): row is ProgressRow & { nextDate: string } => Boolean(row.nextDate));
  const overdue = waiting.filter(({ nextDate }) => nextDate < today);
  const missing = waiting.filter(({ version }) => needsData(version));
  const days = Array.from({ length: 7 }, (_, offset) => {
    const date = shiftDate(today, offset);
    return { date, rows: waiting.filter(({ nextDate }) => nextDate === date) };
  });
  return { today, all, waiting, due: days[0].rows, reviewed, published, missing, overdue, days };
}
