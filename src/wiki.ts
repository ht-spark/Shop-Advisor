import type { ActionStatus, Insight } from './demo';
import type { ActionReview, ExperienceUse, Feedback } from './evolution';
import type { Dimension, Metric } from './orders';
import type { EntryKind } from './semantics';

export const wikiTopicLimit = 8;

export type WikiSourceRef = {
  experienceId: string; experienceVersion: number;
  feedbackId: string; feedbackVersion: number;
  taskId: string; roundId: string; actionId?: string;
};
export type WikiFlag = { type: 'outdated' | 'disputed'; date: string; note: string };
export type WikiSection = { heading: string; body: string };

export type WikiArticle = {
  id: string; storeId: string; topic: string; version: number;
  title: string; summary: string; sections: WikiSection[];
  sources: WikiSourceRef[]; seeAlso: string[]; flags: WikiFlag[];
  createdAt: string; updatedAt: string;
};
export type WikiDraft = {
  id: string; storeId: string; articleId?: string; topic: string; version: number;
  topicLabel?: string; topicDescription?: string;
  title: string; summary: string; sections: WikiSection[];
  sources: WikiSourceRef[]; seeAlso: string[]; flags: WikiFlag[];
  createdAt: string; updatedAt: string;
};
export type WikiTopic = { key: string; label: string; description: string; order: number };
export type WikiDisposition = 'new' | 'update' | 'disputed' | 'no-material';
export type WikiLogEntry = {
  id: string; storeId: string; kind: 'ingest' | 'lint' | 'review' | 'topic'; at: string;
  disposition?: WikiDisposition; articleIds: string[]; note: string;
};
export type WikiProposal = {
  disposition: WikiDisposition;
  topicKey?: string; topicLabel?: string; topicDescription?: string; articleId?: string;
  title?: string; summary?: string; sections?: WikiSection[]; seeAlso?: string[]; flags?: WikiFlag[];
  cascade?: { articleId: string; flag: WikiFlag }[];
  reason?: string;
};
export type WikiExperience = {
  id: string; version: number; kind: EntryKind; title: string; description: string;
  metric?: Metric; direction?: 'down' | 'up'; dimension?: Dimension; channel?: string; target?: string;
  exception?: string; constraints?: string[]; startTime?: string; endTime?: string; updatedAt: string;
};
export type WikiMaterial = {
  experiences: WikiExperience[];
  feedbacks: { id: string; version: number; taskId: string; roundId: string; targetId: string; content: Feedback['content']; evidence: string[]; updatedAt: string }[];
  rounds: { taskId: string; roundId: string; title: string; finding: Insight }[];
  actions: { id: string; title: string; detail: string; status?: ActionStatus; executedOn?: string; review?: ActionReview }[];
  uses: Pick<ExperienceUse, 'id' | 'status' | 'reason' | 'helpful' | 'taskId' | 'roundId'>[];
};
export type WikiPendingExperience = { id: string; title: string; kind: EntryKind; updatedAt: string };
export type WikiArticleSummary = {
  id: string; topic: string; title: string; summary: string; version: number; updatedAt: string; flags: WikiFlag[];
};
export type WikiGraphNode = { id: string; kind: 'topic' | 'article' | 'experience' | 'evidence'; label: string; status?: string };
export type WikiGraphEdge = { from: string; to: string; kind: 'contains' | 'cites' | 'evidences' };
export type WikiState = {
  topics: (WikiTopic & { articles: WikiArticleSummary[] })[];
  drafts: WikiDraft[];
  pending: WikiPendingExperience[];
  log: WikiLogEntry[];
  graph: { nodes: WikiGraphNode[]; edges: WikiGraphEdge[] };
};
export type WikiDigest = {
  limit: number;
  topics: { key: string; label: string; description: string; articles: { id: string; title: string; summary: string }[] }[];
};
export type WikiLintReport = { fixed: string[]; findings: { kind: string; articleId?: string; message: string }[] };
export type WikiReviewRequest = { requestId: string; storeId: string; id: string; expectedVersion: number; operation: 'confirm' | 'reject' };
export type WikiTopicRequest = {
  requestId: string; storeId: string; operation: 'create' | 'rename' | 'merge';
  key: string; label?: string; description?: string; into?: string;
};
