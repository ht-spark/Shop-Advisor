import type { Call, Report } from './demo';
import type { GenerationOptions, ModelProtocol, ThinkingLevel } from './modelOptions';
import type { Context, Dataset } from './orders';
import { skillArchiveType } from './skillPackage';

export type ModelConfig = GenerationOptions & { endpoint: string; model: string; vision: boolean; protocol: ModelProtocol };
export type SavedModel = ModelConfig & { id: string; hasKey: boolean };
export type ModelDraft = ModelConfig & { id?: string; apiKey: string };
export type PiHistory = { author: 'user' | 'assistant'; text: string }[];
export type Clarification = { id: string; question: string; options: { label: string; value: string }[] };
export type PiClarification = Clarification & { report?: Report; calls: Call[]; skill?: string };
export type SkillInfo = { name: string; description: string };
export type PiAttachment = { name: string; text: string } | { name: string; data: string; mimeType: string };
export type PiStatus = { models: SavedModel[]; skills: SkillInfo[] };
export type UpdatePi = (action: 'save-model' | 'delete-model' | 'skill' | 'delete-skill', body: object) => Promise<PiStatus>;
export type PiEvent = { type: 'text'; delta: string } | { type: 'call'; call: Call } | { type: 'done'; report?: Report; clarification?: PiClarification } | { type: 'notice' | 'error'; message: string };

const clientKey = 'shop-advisor.pi-client';
let clientId: string;
export function getClientId() {
  if (!clientId) {
    clientId = sessionStorage.getItem(clientKey) || crypto.randomUUID();
    sessionStorage.setItem(clientKey, clientId);
  }
  return clientId;
}

async function request(action: string, body: object, signal?: AbortSignal) {
  const archive = action === 'skill' && body instanceof File;
  const response = await fetch(`${import.meta.env.BASE_URL}api/pi/${action}`, {
    method: 'POST', signal,
    headers: { 'Content-Type': archive ? skillArchiveType : 'application/json', 'X-Shop-Client': getClientId() },
    body: archive ? body : JSON.stringify(body),
  });
  if (!response.headers.get('content-type')?.includes('application/')) throw new Error('本地 Pi 服务未启动。请通过项目的本地服务打开页面。');
  if (!response.ok) throw new Error((await response.json()).message || 'Pi 请求失败。');
  return response;
}

export async function piStatus(action = 'status', body: object = {}): Promise<PiStatus> {
  return (await request(action, body)).json();
}

export async function streamPi(body: { id: string; taskId: string; explicit?: boolean; modelId: string; thinkingLevel?: ThinkingLevel; history: PiHistory; prompt: string; dataset: Dataset; context: Context; attachments: PiAttachment[]; skill?: string; retry?: Report; resume?: PiClarification }, onEvent: (event: PiEvent) => void, signal: AbortSignal) {
  const response = await request('chat', body, signal);
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new Error('Pi 没有返回对话内容。');
  let buffer = '';
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (buffer + value).split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line) continue;
        const event: PiEvent = JSON.parse(line);
        if (event.type === 'error') throw new Error(event.message);
        if (event.type === 'done') finished = true;
        onEvent(event);
      }
    }
    if (!finished) throw new Error('Pi 连接提前结束。');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const attachmentAccept = '.txt,.md,.csv,.tsv,.json,.png,.jpg,.jpeg,.webp,.gif';

export async function readPiAttachment(file: File): Promise<PiAttachment> {
  if (imageTypes.includes(file.type)) {
    if (file.size > 4 * 1024 * 1024) throw new Error(`${file.name} 超过 4 MB。`);
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(new Error(`无法读取 ${file.name}。`));
      reader.readAsDataURL(file);
    });
    return { name: file.name, mimeType: file.type, data };
  }
  if (!/\.(txt|md|csv|tsv|json)$/i.test(file.name)) throw new Error(`${file.name} 的格式不支持。订单工作簿可使用「导入订单」。`);
  if (file.size > 64 * 1024) throw new Error(`${file.name} 超过 64 KB。`);
  return { name: file.name, text: await file.text() };
}
