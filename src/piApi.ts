import type { MemoryReference } from './semantics';
import type { Call, Report } from './demo';
import type { SkillTrace, TraceCall } from './analysisTrace';
import type { GenerationOptions, ModelProtocol, ThinkingLevel } from './modelOptions';
import type { Context, Dataset } from './orders';
import { skillArchiveType } from './skillPackage';
import { attachmentTextLimit, dashboardAttachmentFormats, documentFormats, documentSizeLimit, imageSizeLimit, imageTypes, isDocumentFormat } from './attachmentFormats';
import type { DashboardCatalog, DashboardPlan } from './dashboardPlan';
import { analysisMessageText } from './analysisCopy';
import type { NativeEvent } from '../server/nativeWorkspace';
import type { AssistantEvent, AssistantRequest } from './assistantProtocol';
import type { WebSearchStatus } from '../server/webSearch';

export type ModelConfig = GenerationOptions & { endpoint: string; model: string; vision: boolean; protocol: ModelProtocol };
export type SavedModel = ModelConfig & { id: string; hasKey: boolean };
export type ModelDraft = ModelConfig & { id?: string; apiKey: string };
export type PiHistory = { author: 'user' | 'assistant'; text: string }[];
export type Clarification = { id: string; question: string; options: { label: string; value: string }[]; multiple?: boolean };
export type PiClarification = Clarification & { report?: Report; calls: Call[]; skill?: string };
export type SkillInfo = { name: string; description: string };
export type WorkbookAttachment = { name: string; workbookId: string };
export type ImageAttachment = { name: string; data: string; mimeType: string };
export type DashboardAttachment = { name: string; text: string; truncated?: boolean; unreadPages?: number[] } | WorkbookAttachment | ImageAttachment;
export type PiAttachment = DashboardAttachment;
export type PiStatus = { models: SavedModel[]; skills: SkillInfo[]; webSearch: WebSearchStatus };
export type UpdatePi = (action: 'save-model' | 'delete-model' | 'skill' | 'delete-skill' | 'save-web-search' | 'test-web-search', body: object) => Promise<PiStatus>;
export type PiEvent = { type: 'text'; delta: string } | { type: 'call'; call: Call } | { type: 'call-start'; call: TraceCall }
  | { type: 'call-skipped'; id: string } | { type: 'skill'; skill: SkillTrace }
  | { type: 'done'; report?: Report; clarification?: PiClarification; partial?: boolean; memories?: MemoryReference[]; memoryContextId?: string } | { type: 'notice' | 'error'; message: string };
export type DashboardRequest = {
  id: string; storeId?: string; modelId: string; thinkingLevel?: ThinkingLevel; history: PiHistory; prompt: string;
  catalog: DashboardCatalog; context: Pick<Context, 'storeName' | 'current' | 'filters'>;
  preset: DashboardPlan; draft?: DashboardPlan; attachments?: DashboardAttachment[]; useWorkbookData?: boolean;
};
export type DashboardEvent = { type: 'progress'; stage: 'planning' | 'reading' | 'validating' } | { type: 'text'; delta: string }
  | { type: 'done'; plan?: DashboardPlan; summary?: string } | { type: 'error'; message: string };

const clientKey = 'shop-advisor.pi-client';
let clientId: string;
let assistantClientId: string;
export function getClientId() {
  if (!clientId) {
    clientId = sessionStorage.getItem(clientKey) || crypto.randomUUID();
    sessionStorage.setItem(clientKey, clientId);
  }
  return clientId;
}

export function getAssistantClientId() {
  if (assistantClientId) return assistantClientId;
  const key = 'shop-advisor.assistant-client';
  try {
    assistantClientId = localStorage.getItem(key) || crypto.randomUUID();
    localStorage.setItem(key, assistantClientId);
    return assistantClientId;
  } catch { return assistantClientId ||= getClientId(); }
}

async function request(action: string, body: object, signal?: AbortSignal, contentType?: string) {
  const file = body instanceof File;
  const response = await fetch(`${import.meta.env.BASE_URL}api/pi/${action}`, {
    method: 'POST', signal,
    headers: { 'Content-Type': contentType ?? (file && action === 'skill' ? skillArchiveType : 'application/json'),
      'X-Shop-Client': action === 'assistant' || action.includes('&assistantSession=') ? getAssistantClientId() : getClientId() },
    body: file ? body : JSON.stringify(body),
  });
  if (!response.headers.get('content-type')?.includes('application/')) throw new Error('暂时无法连接分析服务。请重新打开小店参谋后重试。');
  if (!response.ok) {
    const failure = await response.json().catch(() => undefined);
    throw new Error(typeof failure?.message === 'string' && failure.message ? analysisMessageText(failure.message) : '请求失败，请重试。');
  }
  return response;
}

export async function piStatus(action = 'status', body: object = {}): Promise<PiStatus> {
  return (await request(action, body)).json();
}

export function streamPi(body: { id: string; taskId: string; roundId?: string; previousRoundId?: string; retryRoundId?: string; explicit?: boolean; modelId: string; thinkingLevel?: ThinkingLevel; history: PiHistory; prompt: string; progressContext?: string; dataset: Dataset; context: Context; attachments: PiAttachment[]; skill?: string; retry?: Report; resume?: PiClarification }, onEvent: (event: PiEvent) => void, signal: AbortSignal) {
  return streamEvents('chat', body, onEvent, signal);
}

export function streamDashboard(body: DashboardRequest, onEvent: (event: DashboardEvent) => void, signal: AbortSignal) {
  return streamEvents('dashboard', body, onEvent, signal);
}

export function streamAssistant(body: AssistantRequest, onEvent: (event: AssistantEvent) => void, signal: AbortSignal) {
  return streamEvents('assistant', body, onEvent, signal);
}

async function streamEvents<Event extends PiEvent | DashboardEvent | AssistantEvent>(action: string, body: object, onEvent: (event: Event) => void, signal: AbortSignal) {
  let finished = false;
  await streamJson<Event>(action, body, (event) => {
    if (event.type === 'error') throw new Error(analysisMessageText(event.message));
    if (event.type === 'notice') event.message = analysisMessageText(event.message);
    if (event.type === 'done') finished = true;
    onEvent(event);
  }, signal);
  if (!finished) throw new Error('与分析服务的连接已中断，请重试。');
}

export function streamNativeAgent(body: { cols: number; rows: number; modelId?: string; thinkingLevel?: ThinkingLevel; storeId?: string },
  onEvent: (event: NativeEvent) => void, signal: AbortSignal) {
  return streamJson('native-start', body, onEvent, signal);
}

export async function updateNativeAgent(action: 'input' | 'resize', body: object, signal: AbortSignal) {
  await request(`native-${action}`, body, signal);
}

export async function uploadNativeFile(id: string, file: File, signal: AbortSignal, storeId: string): Promise<{ path: string }> {
  const search = new URLSearchParams({ id, name: file.name, storeId });
  return (await request(`native-upload?${search}`, file, signal, 'application/octet-stream')).json();
}

async function streamJson<Event>(action: string, body: object, onEvent: (event: Event) => void, signal: AbortSignal) {
  const response = await request(action, body, signal);
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new Error('助手暂未返回内容，请重试。');
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (buffer + value).split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) if (line) onEvent(JSON.parse(line) as Event);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export const attachmentAccept = ['.txt,.md,.csv,.tsv,.json,.png,.jpg,.jpeg,.webp,.gif', ...documentFormats.map((format) => `.${format}`)].join(',');
export const dashboardAttachmentAccept = [...dashboardAttachmentFormats.map((format) => `.${format}`), ...imageTypes].join(',');

export async function readDashboardAttachment(file: File, storeId?: string, asData = false): Promise<DashboardAttachment> {
  if (imageTypes.includes(file.type)) return readImageAttachment(file);
  const format = file.name.split('.').at(-1)?.toLowerCase();
  if (!dashboardAttachmentFormats.some((item) => item === format)) throw new Error(`${file.name} 的格式不支持。请选择 CSV、XLSX、DOCX、MD 或 PDF。`);
  if (!file.size) throw new Error(`${file.name} 是空文件。`);
  if (format === 'csv' && asData) {
    if (file.size > documentSizeLimit) throw new Error('CSV 文件不能超过 10 MB。');
    const query = new URLSearchParams({ format, dashboard: '1', ...(storeId ? { storeId } : {}) });
    const uploaded = await request(`attachment?${query}`, file, undefined, 'application/octet-stream');
    return { name: file.name, ...await uploaded.json() } as WorkbookAttachment;
  }
  const attachment = await readPiAttachment(file, storeId);
  if ('data' in attachment) throw new Error(`${file.name} 内容与文件格式不符。`);
  if ('text' in attachment && !attachment.text.trim()) throw new Error(`${file.name} 没有可读取的文字。`);
  return attachment;
}

export async function readPiAttachment(file: File, storeId?: string, assistantSession?: string): Promise<PiAttachment> {
  const format = file.name.split('.').at(-1)?.toLowerCase();
  if (isDocumentFormat(format)) {
    if (!file.size) throw new Error(`${file.name} 是空文件。`);
    if (file.size > documentSizeLimit) throw new Error(`${file.name} 超过 10 MB。`);
    try {
      const query = new URLSearchParams({ format, ...(storeId ? { storeId } : {}), ...(assistantSession ? { assistantSession } : {}) });
      const parsed = await request(`attachment?${query}`, file, undefined, 'application/octet-stream');
      return { name: file.name, ...await parsed.json() } as PiAttachment;
    } catch (error) {
      throw new Error(`${file.name}：${error instanceof Error ? error.message : '读取文件失败，请重试。'}`);
    }
  }
  if (imageTypes.includes(file.type)) return readImageAttachment(file);
  if (!/\.(txt|md|csv|tsv|json)$/i.test(file.name)) throw new Error(`${file.name} 的格式不支持。`);
  if (file.size > attachmentTextLimit) throw new Error(`${file.name} 超过 64 KB。`);
  return { name: file.name, text: await file.text() };
}

async function readImageAttachment(file: File): Promise<ImageAttachment> {
  if (!file.size) throw new Error(`${file.name} 是空图片。`);
  if (file.size > imageSizeLimit) throw new Error(`${file.name} 超过 4 MB。`);
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error(`无法读取 ${file.name}。`));
    reader.readAsDataURL(file);
  });
  return { name: file.name, mimeType: file.type, data };
}
