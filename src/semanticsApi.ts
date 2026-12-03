import type { ActionRecord, DraftSave, ExperienceChange, ExperienceDraft, ExperienceUse, Feedback, FeedbackRequest, ReviewInput, ReviewPlan, RoundEvolution } from './evolution';
import type { Call, Confirmation, Report } from './demo';
import { getAssistantClientId, getClientId } from './piApi';
import type { Context, Dataset } from './orders';
import { normalizationVersion, type AnalysisStores, type DataScope, type DatasetBinding, type EntryInput, type EntrySource, type SemanticEntry, type SemanticSnapshot, type SemanticStore, type SemanticWorkspace } from './semantics';
import type { FillConfirm, FillDraft, FillEdit, FillIdentity, FillReceipt, FillState, StoreFillEdit } from './assistantProtocol';

export class SemanticRequestError extends Error {
  constructor(message: string, readonly latest?: SemanticEntry | SemanticStore | Feedback | ExperienceDraft | ActionRecord, readonly status?: number) { super(message); }
}

async function request<T>(action: string, body: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${import.meta.env.BASE_URL}api/semantics/${action}`, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'X-Shop-Client': action.startsWith('assistant-') ? getAssistantClientId() : getClientId() },
    body: JSON.stringify(body),
  });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('无法连接本机业务语义服务。');
  const result = await response.json();
  if (!response.ok) throw new SemanticRequestError(result.message, result.latest, response.status);
  return result.value;
}

export const scopeFor = (dataset: Dataset): DataScope => dataset.source.kind === 'demo' ? 'demo' : 'business';
export const getWorkspace = (scope: DataScope, datasetId?: string, storeId?: string) => request<SemanticWorkspace>('workspace', { scope, datasetId, storeId });
export const getAnalysisStores = () => request<AnalysisStores>('analysis-stores', {});
export const getFillState = (sessionId: string) => request<FillState>('assistant-state', { sessionId });
export const deleteAssistantSession = (sessionId: string) => request<null>('assistant-delete-session', { sessionId });
export const previewFill = (input: FillIdentity & { version: number }) => request<FillDraft>('assistant-preview', input);
export const editFill = (input: FillEdit) => request<FillDraft>('assistant-edit', input);
export const editStoreFill = (input: StoreFillEdit) => request<FillDraft>('assistant-store-edit', input);
export const confirmFill = (input: FillConfirm) => request<FillReceipt>('assistant-confirm', input);
export const saveStore = (input: Pick<SemanticStore, 'name' | 'timeZone' | 'scope'> & Partial<Pick<SemanticStore, 'id' | 'version'>>) => request<SemanticStore>('store', input);
export const changeStoreStatus = ({ id, version, scope }: SemanticStore, operation: 'delete' | 'restore') =>
  request<SemanticStore>('store-status', { id, version, scope, operation });
export const bindDataset = (dataset: Dataset, storeId: string) => request<DatasetBinding>('bind', {
  datasetId: dataset.id, storeId, scope: scopeFor(dataset),
  label: dataset.source.kind === 'demo' ? '咖啡店演示数据' : dataset.source.filename,
  normalizationVersion: dataset.source.kind === 'demo' ? normalizationVersion : dataset.source.normalizationVersion,
});
export const saveSemanticEntry = (storeId: string, input: EntryInput, entry?: SemanticEntry, restoreVersion?: number) =>
  request<SemanticEntry>('entry', { storeId, input, id: entry?.id, version: entry?.version, restoreVersion });
export const entryHistory = (storeId: string, id: string) => request<SemanticEntry[]>('history', { storeId, id });
export const resolveSemantics = (taskId: string, dataset: Dataset, context: Context, expression = '', explicit = true, reuse?: string, signal?: AbortSignal) =>
  request<SemanticSnapshot>('resolve', { taskId, dataset, context, expression, explicit, reuse }, signal);
export const proposeMemory = (input: EntryInput, source: EntrySource & { contextId: string }) => request<SemanticEntry>('propose', { input, source });

export const matchAction = (taskId: string, contextId: string, confirmation: Confirmation) =>
  request<SemanticSnapshot>('action', { taskId, contextId, confirmation });

export const analyzeRound = (taskId: string, roundId: string, title: string, dataset: Dataset, context: Context, expression: string, retryRoundId: string | undefined, signal: AbortSignal) =>
  request<{ snapshot: SemanticSnapshot; report?: Report; newCalls?: Call[] }>('analyze-round', { taskId, roundId, title, dataset, context, expression, retryRoundId }, signal);
export const getRoundEvolution = (taskId: string, roundId: string) => request<RoundEvolution | null>('evolution-round', { taskId, roundId });
export const saveFeedback = (body: FeedbackRequest) => request<Feedback>('feedback', body);
export const getFeedbackHistory = (storeId: string, id: string) => request<Feedback[]>('feedback-history', { storeId, id });
export const generateExperience = (feedback: Feedback, modelId?: string, manual = false) =>
  request<ExperienceDraft>('generate-experience', { id: feedback.id, version: feedback.version, modelId, method: manual ? 'manual' : undefined });
export const saveExperience = (body: DraftSave) => request<ExperienceDraft>('save-experience', body);
export const changeExperience = (body: ExperienceChange) => request<SemanticEntry>('experience-status', body);
export const getExperienceDraft = (storeId: string, id: string) => request<ExperienceDraft | null>('experience-draft', { storeId, id });
export const getExperienceUses = (storeId: string, id: string) => request<ExperienceUse[]>('experience-uses', { storeId, id });
export const rateExperience = (use: ExperienceUse, helpful: boolean) =>
  request<ExperienceUse>('rate-experience', { taskId: use.taskId, roundId: use.roundId, id: use.id, helpful });
export const chooseAction = (taskId: string, roundId: string, reason: Confirmation) =>
  request<ActionRecord>('choose-action', { taskId, roundId, reason });
export const saveActionStatus = (taskId: string, roundId: string, action: ActionRecord, status: ActionRecord['status'], executedOn?: string) =>
  request<ActionRecord>('set-action', { taskId, roundId, id: action.id, version: action.version, status, executedOn });
export const reviewActionRecord = (taskId: string, roundId: string, action: ActionRecord, input: ReviewInput) =>
  request<ActionRecord>('review-action', { taskId, roundId, id: action.id, version: action.version, input });

export const getExperienceRating = (ids: string[]) => request<Record<string, boolean>>('experience-ratings', { ids });

export const planActionReview = (taskId: string, roundId: string, action: ActionRecord, input: ReviewPlan) =>
  request<ActionRecord>('plan-review', { taskId, roundId, id: action.id, version: action.version, input });
