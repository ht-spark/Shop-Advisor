import type { ActionPlan, ActionRecord, ActionReview, ReviewPlan, SideMetric } from './evolution';
import type { DataScope } from './semantics';

export type ProgressReview = {
  window: string; checkedAt: string; review?: ActionReview; gap?: string; automatic: boolean;
};
export type ProgressVersion = {
  action: ActionRecord; roundId: string; addedAt: string; change?: string; nextDate?: string;
  reviews: ProgressReview[]; side?: SideMetric[]; sideWindow?: string;
  outcome?: { feedbackId: string; feedbackVersion: number; state: 'pending' | 'published' | 'review' | 'withdrawn'; entryId?: string; note: string };
};
export type ActionProgress = {
  id: string; storeId: string; scope: DataScope; taskId: string; title: string; finding: string;
  frequency: number; versions: ProgressVersion[]; activeId: string; updatedAt: string; ended?: boolean; deletedAt?: string;
};
export type ProgressIdentity = { storeId: string; id: string; actionId: string };
export type ProgressStart = { storeId: string; taskId: string; roundId: string; actionId: string; executedOn?: string };
export type ProgressSettings = ProgressIdentity & {
  frequency: number; target?: number; metric: ReviewPlan['metric']; side?: SideMetric[];
};
export type ProgressRevision = ProgressIdentity & { roundId?: string; plan: Pick<ActionPlan, 'title' | 'detail'>; change: string };
