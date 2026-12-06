import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ModelDraft, SavedModel } from '../src/piApi';
import { generationDefaults, isBailianKimiPro, isThinkingLevel, minimumOutputTokens, supportsThinkingLevel, type GenerationOptions } from '../src/modelOptions';

export const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const localHosts = ['localhost', '127.0.0.1', '[::1]'];
export type StoredModel = Omit<SavedModel, 'hasKey'> & { apiKey: string; version: string; createdAt: number };

export function providerDefinition({ model, endpoint, protocol, vision, temperature, thinkingLevel, maxTokens }: StoredModel) {
  return { baseUrl: endpoint, api: protocol, models: [{
    id: model, name: model, reasoning: thinkingLevel !== null, contextWindow: 128_000, maxTokens,
    thinkingLevelMap: { off: 'none', xhigh: 'xhigh', max: 'max' },
    samplingParams: temperature === null ? undefined : { temperature },
    compat: protocol === 'openai-completions' && isBailianKimiPro(endpoint, model)
      ? { thinkingFormat: 'qwen' as const, supportsReasoningEffort: true, requiresReasoningContentOnAssistantMessages: true } : undefined,
    input: vision ? ['text', 'image'] as ('text' | 'image')[] : ['text'] as 'text'[],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }] };
}

export function createModelStore(projectRoot?: string, privateDirectory?: string) {
  const directory = resolve(privateDirectory ?? (process.env.SHOP_ADVISOR_MODEL_DIR || join(projectRoot ?? homedir(), '.shop-advisor', 'models')));
  const modelPath = (id: string) => join(directory, `${id}.json`);
  let changes = Promise.resolve();

  function change<T>(operation: () => Promise<T>) {
    const next = changes.then(operation);
    changes = next.then(() => {}, () => {});
    return next;
  }

  async function read(id: string): Promise<StoredModel | undefined> {
    if (typeof id !== 'string' || !uuid.test(id)) return;
    try {
      const stored = JSON.parse(await readFile(modelPath(id), 'utf8')) as StoredModel;
      return { ...generationDefaults, ...stored };
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法读取本机模型配置。');
    }
  }

  async function list(): Promise<SavedModel[]> {
    let files: string[];
    try { files = await readdir(directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error('无法读取本机模型配置。');
    }
    const entries = await Promise.all(files.filter((file) => file.endsWith('.json')).map((file) => read(file.slice(0, -5))));
    return entries.filter((entry) => entry !== undefined).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .map(({ id, endpoint, model, vision, protocol, temperature, thinkingLevel, maxTokens, apiKey }) => ({
        id, endpoint, model, vision, protocol, temperature, thinkingLevel, maxTokens, hasKey: Boolean(apiKey),
      }));
  }

  function save(body: Omit<ModelDraft, keyof GenerationOptions> & Partial<GenerationOptions>) {
    return change(async () => {
      const previous = body.id === undefined ? undefined : await read(body.id);
      if (body.id !== undefined && !previous) throw new Error('该模型已移除，请重新添加。');
      const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
      const model = typeof body.model === 'string' ? body.model.trim() : '';
      const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
      if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !model || model.length > 200) {
        throw new Error('请填写有效的 API 基础地址和模型名称。');
      }
      const local = localHosts.includes(url.hostname);
      if (url.protocol === 'http:' && !local) throw new Error('远程模型地址须使用 HTTPS。');
      if (body.protocol !== 'openai-completions' && body.protocol !== 'openai-responses') throw new Error('API 协议不受支持。');
      const baseUrl = url.href.replace(/\/+$/, '');
      const { temperature = previous?.temperature ?? generationDefaults.temperature,
        thinkingLevel = previous?.thinkingLevel ?? generationDefaults.thinkingLevel,
        maxTokens = previous?.maxTokens ?? generationDefaults.maxTokens } = body;
      if (temperature !== null && (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < 0 || temperature > 2)) {
        throw new Error('Temperature 须在 0 到 2 之间，或留空使用模型默认值。');
      }
      if (thinkingLevel !== null && !isThinkingLevel(thinkingLevel)) {
        throw new Error('请选择有效的思考程度。');
      }
      const minimum = minimumOutputTokens(body.protocol);
      if (!Number.isSafeInteger(maxTokens) || maxTokens < minimum) throw new Error(`最大输出须为不小于 ${minimum} 的整数。`);
      if (thinkingLevel && !supportsThinkingLevel({ protocol: body.protocol, endpoint: baseUrl, model }, thinkingLevel)) {
        throw new Error('百炼 kimi-k3.1-pro 没有「极高」档，请选择「高」或「最大」。');
      }
      const apiKey = (typeof body.apiKey === 'string' ? body.apiKey.trim() : '') || (previous?.endpoint === baseUrl ? previous.apiKey : '');
      if (!apiKey && !local) throw new Error('请输入 API 密钥。');
      const id = previous?.id ?? randomUUID();
      const entry: StoredModel = { id, apiKey, endpoint: baseUrl, model, protocol: body.protocol, vision: Boolean(body.vision), temperature, thinkingLevel, maxTokens,
        version: randomUUID(), createdAt: previous?.createdAt ?? Date.now() };
      const temporary = join(directory, `.${entry.version}.tmp`);
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await chmod(directory, 0o700);
        await writeFile(temporary, JSON.stringify(entry), { mode: 0o600, flag: 'wx' });
        await rename(temporary, modelPath(id));
      } catch {
        await rm(temporary, { force: true }).catch(() => {});
        throw new Error('无法保存模型，请检查本机配置目录的写入权限。');
      }
    });
  }

  function remove(id: string) {
    return change(async () => {
      if (typeof id !== 'string' || !uuid.test(id)) throw new Error('模型编号无效。');
      try { await rm(modelPath(id), { force: true }); }
      catch { throw new Error('无法移除本机模型配置。'); }
    });
  }

  return { list, read, save, remove, modelPath };
}
