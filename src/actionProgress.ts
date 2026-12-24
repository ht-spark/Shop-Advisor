import type { ActionPlan, ActionRecord, ActionReview, ReviewMeasurement } from './evolution';
import { metrics, type DateRange } from './orders';
import type { DataScope } from './semantics';

export const progressMetrics = { ...metrics, bundle_share: '组合订单占比' } as const;
export type ProgressMetric = keyof typeof progressMetrics;

export type ProgressReview = {
  window: string; checkedAt: string; observation?: DateRange; review?: ActionReview; gap?: string; automatic: boolean;
  method?: 'model' | 'rules'; summary?: string; unmeasured?: string[]; supporting?: ReviewMeasurement[];
};
export type ProgressVersion = {
  action: ActionRecord; roundId: string; addedAt: string; change?: string; nextDate?: string;
  reviews: ProgressReview[];
  outcome?: { feedbackId: string; feedbackVersion: number; state: 'pending' | 'published' | 'review' | 'withdrawn'; entryId?: string; note: string; method?: 'owner' };
};
export type ActionProgress = {
  id: string; storeId: string; scope: DataScope; taskId: string; title: string; finding: string;
  frequency: number; versions: ProgressVersion[]; activeId: string; updatedAt: string; ended?: boolean; deletedAt?: string;
};
export type ProgressIdentity = { storeId: string; id: string; actionId: string };
export type ProgressConfirmation = ProgressIdentity & { note?: string } & ({ method: 'owner'; reviewId?: never } | { method?: undefined; reviewId: string });
export type ProgressStart = { storeId: string; taskId: string; roundId: string; actionId: string; executedOn?: string };
export type ProgressSettings = ProgressIdentity & { frequency: number };
export type ProgressRevision = ProgressIdentity & { roundId?: string; plan: Pick<ActionPlan, 'title' | 'detail'>; change: string };

// Only the executing version participates in the automatic review schedule.
export function nextReviewDate(item: ActionProgress, version: ProgressVersion) {
  if (item.deletedAt || item.ended || item.activeId !== version.action.id || !version.action.executedOn) return;
  if (version.outcome && version.outcome.state !== 'withdrawn') return;
  return version.nextDate;
}
