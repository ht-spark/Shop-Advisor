export const thinkingLevels = { off: '关闭', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大' } as const;
export type ThinkingLevel = keyof typeof thinkingLevels;
export type ModelProtocol = 'openai-completions' | 'openai-responses';
export type GenerationOptions = { temperature: number | null; thinkingLevel: ThinkingLevel | null; maxTokens: number };

export const generationDefaults: GenerationOptions = { temperature: null, thinkingLevel: null, maxTokens: 4096 };

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === 'string' && Object.hasOwn(thinkingLevels, value);
}

export function minimumOutputTokens(protocol: ModelProtocol) {
  return protocol === 'openai-responses' ? 16 : 1;
}

export function isBailianKimiPro(endpoint: string, model: string) {
  if (model.trim().toLowerCase() !== 'kimi-k3.1-pro' || !URL.canParse(endpoint.trim())) return false;
  const { hostname } = new URL(endpoint.trim());
  return hostname === 'maas.qianwenaiapi.com' || hostname.endsWith('.maas.aliyuncs.com') || /^dashscope(?:-[a-z]+)?\.aliyuncs\.com$/.test(hostname);
}

export function supportsThinkingLevel(config: { protocol: ModelProtocol; endpoint: string; model: string }, level: ThinkingLevel) {
  return level !== 'xhigh' || config.protocol !== 'openai-completions' || !isBailianKimiPro(config.endpoint, config.model);
}
