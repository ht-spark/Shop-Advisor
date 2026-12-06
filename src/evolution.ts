import type { ActionStatus, Confirmation, Insight, Report } from './demo';
import type { Context, Dataset, DateRange, Dimension, Filters, Metric, Summary } from './orders';
import type { DataScope, EntryInput, SemanticEntry } from './semantics';

export type OwnerEvidence = { fact: string; basis: string; event?: { period: DateRange; startTime: string; endTime: string; channel: string } };
export type ExperienceUse = {
  id: string; stage: 'diagnosis' | 'action'; taskId: string; roundId: string; contextId: string;
  entry: SemanticEntry; status: 'matched' | 'adopted' | 'skipped'; reason: string; relatedId?: string; helpful?: boolean;
};
export type RecallCandidate = Pick<ExperienceUse, 'entry' | 'status' | 'reason'>;
export type ActionPlan = { type: string; title: string; detail: string; when: string; watch: string; reason?: string; scope?: string; stopCondition?: string };
export type ActionDecision = {
  reason?: Confirmation; defaultAction: ActionPlan; actual: ActionPlan; candidates: RecallCandidate[];
  adopted?: string;
};
export type ActionRecord = {
  id: string; version: number; plan: ActionPlan; decision: ActionDecision; context: Context;
  source?: 'workbook';
  progressId?: string;
  progressDeletedAt?: string;
  status?: ActionStatus; executedOn?: string; reviewPlan?: ReviewPlan; review?: ActionReview; reviews?: ActionReview[];
};
export function canTrackAction(action: ActionRecord) {
  const { plan } = action;
  return Boolean(action.progressId || plan.type === '小范围试做' || (plan.type === '先核查' && plan.reason && plan.scope && plan.stopCondition));
}
export type SideMetric = { name: string; baseline?: number; target?: number; actual: number; operator: 'min' | 'max'; source?: 'owner' };
export type ReviewInput = {
  baseline: DateRange; observation: DateRange; metric: Metric | 'bundle_share'; target?: number; direction?: 'min' | 'max'; side?: SideMetric[];
  baselineDataset?: Dataset; observationDataset?: Dataset;
};
export type ReviewPlan = Pick<ReviewInput, 'baseline' | 'observation' | 'metric' | 'target' | 'direction'> & { side?: Pick<SideMetric, 'name' | 'target' | 'operator'>[] };
export type ReviewMeasurement = {
  scope: DataScope; metric: ReviewInput['metric']; target?: number; direction?: 'max';
  baseline: ReviewPeriod; observation: ReviewPeriod; side: SideMetric[]; filters: Filters; metricVersion: string;
  gaps: string[]; evaluation: 'met' | 'unmet' | 'insufficient';
};
export type ActionReview = ReviewMeasurement & { id: string; version: number };
type ReviewPeriod = { datasetId: string; label: string; period: DateRange; value: number | null; coverage: Summary['coverage']['current']; missingDates: string[] };
type DiagnosisContent = { kind: 'diagnosis'; verdict: 'accurate' | 'corrected' | 'unverified'; owner: OwnerEvidence; evidenceIds: string[]; dimension?: Dimension };
type ActionContent = { kind: 'action'; verdict: 'met' | 'unmet' | 'insufficient'; note: string; reviewVersion: number }
  | { kind: 'action'; verdict: 'owner-confirmed'; note: string };
export type FeedbackContent = DiagnosisContent | ActionContent | { kind: 'diagnosis' | 'action'; verdict: 'withdrawn' };
export type Feedback = {
  id: string; version: number; taskId: string; roundId: string; targetId: string; storeId: string; scope: DataScope;
  content: FeedbackContent; evidence: string[]; updatedAt: string;
};
export type ExperienceDraft = {
  id: string; version: number; feedbackId: string; feedbackVersion: number; status: 'pending' | 'review' | 'published';
  entry: SemanticEntry; memoryId?: string; method: 'model' | 'template' | 'manual';
};
export type FeedbackRequest = {
  requestId: string; expectedVersion: number; taskId: string; roundId: string; targetId: string; content: FeedbackContent;
};
export type RoundRecord = { taskId: string; roundId: string; context: Context; finding: Insight; report: Report };
export type RoundEvolution = {
  round: Omit<RoundRecord, 'report'>; evidence: { id: string; summary: string }[];
  feedback: Feedback[]; drafts: ExperienceDraft[]; uses: ExperienceUse[]; actions: ActionRecord[];
};
export type DraftSave = {
  requestId: string; storeId: string; draftId: string; expectedVersion: number; input: EntryInput;
  merge?: { id: string; version: number }; replace?: { id: string; version: number };
};
export type ExperienceOperation = 'reject' | 'reopen' | 'delete' | 'restore';
export type ExperienceChange = { requestId: string; storeId: string; id: string; expectedVersion: number; operation: ExperienceOperation };
