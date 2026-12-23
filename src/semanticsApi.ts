import type { ActionProgress, ProgressConfirmation, ProgressIdentity, ProgressRevision, ProgressSettings, ProgressStart } from './actionProgress';
import type { ActionRecord, DraftSave, ExperienceChange, ExperienceDraft, ExperienceUse, Feedback, FeedbackRequest, ReviewInput, ReviewPlan, RoundEvolution } from './evolution';
import type { Call, Confirmation, Report } from './demo';
import { getAssistantClientId, getClientId } from './piApi';
import type { Context, Dataset } from './orders';
import { normalizationVersion, type AnalysisStores, type DataScope, type DatasetBinding, type EntryInput, type MemoryOverview, type SemanticEntry, type SemanticSnapshot, type SemanticStore, type SemanticWorkspace } from './semantics';
import type { FillConfirm, FillDraft, FillEdit, FillIdentity, FillReceipt, FillState, StoreFillEdit } from './assistantProtocol';
import type { WikiArticle, WikiLintReport, WikiReviewRequest, WikiState, WikiTopic, WikiTopicRequest } from './wiki';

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
export const getWorkspace = (scope: DataScope, datasetId?: string, storeId?: string, view: 'background' | 'memory' | 'experience' = 'background') =>
  request<SemanticWorkspace>('workspace', { scope, datasetId, storeId, view });
export const getAnalysisStores = () => request<AnalysisStores>('analysis-stores', {});
export const getFillState = (sessionId: string, signal?: AbortSignal) => request<FillState>('assistant-state', { sessionId }, signal);
export const deleteAssistantSession = (sessionId: string) => request<null>('assistant-delete-session', { sessionId });
export const previewFill = (input: FillIdentity & { version: number }) => request<FillDraft>('assistant-preview', input);
export const editFill = (input: FillEdit) => request<FillDraft>('assistant-edit', input);
export const editStoreFill = (input: StoreFillEdit) => request<FillDraft>('assistant-store-edit', input);
export const confirmFill = (input: FillConfirm) => request<FillReceipt>('assistant-confirm', input);
export const saveStore = (input: Pick<SemanticStore, 'name' | 'timeZone' | 'scope'> & Partial<Pick<SemanticStore, 'id' | 'version'>>) => request<SemanticStore>('store', input);
export const changeStoreStatus = ({ id, version, scope }: SemanticStore, operation: 'delete' | 'restore') =>
  request<SemanticStore>('store-status', { id, version, scope, operation });
export const purgeStore = ({ id, version, scope }: SemanticStore) => request<AnalysisStores>('store-purge', { id, version, scope });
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
export const getMemoryOverview = (scope: DataScope, storeId: string) => request<MemoryOverview>('memory-overview', { scope, storeId });
export const organizeStoreMemory = (scope: DataScope, storeId: string, modelId?: string) => request<MemoryOverview>('memory-organize', { scope, storeId, modelId });
export const changeMemoryStatus = ({ storeId, id, version }: SemanticEntry, operation: 'delete' | 'restore') =>
  request<SemanticEntry>('memory-status', { storeId, id, version, operation });
export const changeBackgroundStatus = ({ storeId, id, version }: SemanticEntry, operation: 'delete' | 'restore') =>
  request<SemanticEntry>('background-status', { storeId, id, version, operation });
export const matchAction = (taskId: string, contextId: string, confirmation: Confirmation) =>
  request<SemanticSnapshot>('action', { taskId, contextId, confirmation });

export const analyzeRound = (taskId: string, roundId: string, title: string, dataset: Dataset, context: Context, expression: string, retryRoundId: string | undefined, signal: AbortSignal, userMessage?: string, question?: string) =>
  request<{ snapshot: SemanticSnapshot; report?: Report; newCalls?: Call[] }>('analyze-round', { taskId, roundId, title, dataset, context, expression, retryRoundId, userMessage, question }, signal);
export const getRoundEvolution = (storeId: string, taskId: string, roundId: string) => request<RoundEvolution | null>('evolution-round', { storeId, taskId, roundId });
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

export const getActionProgress = (storeId: string, signal?: AbortSignal) => request<ActionProgress[]>('progress-list', { storeId }, signal);
export const startActionProgress = (body: ProgressStart) => request<ActionProgress>('progress-start', body);
export const configureActionProgress = (body: ProgressSettings) => request<ActionProgress>('progress-settings', body);
export const reviseActionProgress = (body: ProgressRevision) => request<ActionProgress>('progress-revise', body);
export const reviewActionProgress = (body: ProgressIdentity) => request<ActionProgress>('progress-review', body);
export const confirmActionProgress = (body: ProgressConfirmation) => request<ActionProgress>('progress-confirm', body);
export const withdrawActionProgress = (body: ProgressIdentity) => request<ActionProgress>('progress-withdraw', body);
export const finishActionProgress = (body: Pick<ProgressIdentity, 'id' | 'storeId'>) => request<ActionProgress>('progress-finish', body);
export const deleteActionProgress = (body: Pick<ProgressIdentity, 'id' | 'storeId'>) => request<null>('progress-delete', body);
export const syncProgressDataset = (dataset: Dataset) => request<null>('progress-dataset', { dataset });

export const getWikiState = (storeId: string) => request<WikiState>('wiki-state', { storeId });
export const getWikiArticle = (storeId: string, id: string) => request<WikiArticle>('wiki-article', { storeId, id });
export const compileWiki = (storeId: string, experienceId: string, modelId?: string) => request<WikiState>('wiki-compile', { storeId, experienceId, modelId });
export const reviewWiki = (body: WikiReviewRequest) => request<WikiArticle | null>('wiki-review', body);
export const lintWiki = (storeId: string) => request<WikiLintReport>('wiki-lint', { storeId });
export const manageWikiTopic = (body: WikiTopicRequest) => request<WikiTopic>('wiki-topic', body);
