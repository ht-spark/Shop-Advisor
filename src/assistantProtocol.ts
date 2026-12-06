import type { Clarification, PiAttachment, PiHistory } from './piApi';
import type { ThinkingLevel } from './modelOptions';
import type { DataScope, EntryInput, EntryKind, SemanticEntry, SemanticStore } from './semantics';
import { normalizeTerm } from './semantics';
import type { Context } from './orders';
import type { HelpTarget } from './assistantHelp';

export const fillKinds = ['knowledge', 'metric_definition', 'schedule', 'slot', 'channel', 'product', 'constraint'] as const satisfies readonly EntryKind[];
export type FillKind = typeof fillKinds[number];
export type AssistantTarget = { scope: DataScope; storeId: string } | { scope: DataScope; name: string; timeZone: string };
export type AssistantSource = {
  sessionId: string; messageId: string; label: string; excerpt: string; location?: string;
};
export type FillInput = Pick<EntryInput, 'kind' | 'title'> & Partial<Omit<EntryInput, 'kind' | 'title'>>;
export type FillProposal = { input: FillInput; sources: AssistantSource[]; questions?: string[] };
export type FillCandidate = FillProposal & { id: string; current?: SemanticEntry; matches?: SemanticEntry[]; issue?: string; unchanged?: boolean };
export type StoreFillProposal = { name?: string; timeZone?: string; questions?: string[]; sources: AssistantSource[] };
export type StoreFill = StoreFillProposal & { id: string; issue?: string; unchanged?: boolean };
export type FillDraft = {
  id: string; sessionId: string; version: number; target: AssistantTarget; store?: SemanticStore;
  storeIssue?: string; storeFill?: StoreFill; items: FillCandidate[];
};
export type FillReceipt = {
  draftId: string; requestId: string; store: SemanticStore; createdStore: boolean; updatedStore?: boolean;
  items: { id: string; kind: EntryKind; title: string; operation: 'created' | 'updated' }[];
};
export type FillState = { draft: FillDraft | null; receipt: FillReceipt | null };
export type FillIdentity = { id: string; sessionId: string };
export type FillEdit = FillIdentity & { version: number; itemId: string; input: EntryInput; matchId?: string };
export type StoreFillEdit = FillIdentity & { version: number; name: string; timeZone: string };
export type FillConfirm = FillIdentity & { version: number; selected: string[]; requestId: string };

export const semanticTabs = { knowledge: 'knowledge', metric_definition: 'metrics', schedule: 'profile', slot: 'profile', channel: 'profile',
  product: 'profile', constraint: 'profile', fact: 'memory', event: 'memory', follow_up: 'memory' } as const;

export type AssistantPage = 'dashboard' | 'analysis' | 'semantics' | 'experience' | 'memory' | 'progress';
export const assistantPages: Record<AssistantPage, string> = { dashboard: '看经营', analysis: '分析与建议', semantics: '业务背景', experience: '经验库', memory: '记忆管理', progress: '进度监控' };
export type AssistantContext = {
  page: AssistantPage; storeName?: string; hasOrders: boolean; periods?: Pick<Context, 'current' | 'previous'>;
};
export function asksAssistantHow(prompt: string) {
  return /(?:怎么|怎样|如何|在哪|哪里|什么是|什么意思|是什么意思|什么用|步骤|教程|用法)/.test(normalizeTerm(prompt));
}

export function suggestsBackgroundFill(prompt: string) {
  const text = normalizeTerm(prompt);
  if (asksAssistantHow(text)) return false;
  return /(?:帮我|请|能不能|可以|给我).{0,8}(?:填写|填入|记录|整理|保存|改成|设为|设置)|(?:我们|本店|这家店).{0,22}(?:营业|时段|外卖|库存|人手|渠道|预算)|记下|记一下|设为|改为|填到|加到.{0,8}档案|\d{1,2}:\d{2}.{0,8}\d{1,2}:\d{2}/.test(text);
}

export type AssistantRequest = {
  sessionId: string; messageId: string; modelId?: string; thinkingLevel?: ThinkingLevel; mode: 'help' | 'fill' | 'auto';
  history: (PiHistory[number] & { id: string })[]; prompt: string; context: AssistantContext; target?: AssistantTarget; draftId?: string;
  attachments: PiAttachment[]; previousAttachments: { messageId: string; file: PiAttachment }[]; clarificationId?: string;
};
export type AssistantEvent = { type: 'text'; delta: string } | { type: 'reading' } | { type: 'notice' | 'error'; message: string }
  | { type: 'progress'; stage: 'thinking' | 'drafting' } | { type: 'draft'; draft: FillDraft }
  | { type: 'done'; help?: HelpTarget[]; question?: Clarification; draft?: FillDraft; fallback?: boolean; suggested?: boolean; mode?: 'help' | 'fill' };
