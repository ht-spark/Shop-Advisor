import type { Clarification, PiAttachment, PiHistory } from './piApi';
import type { ThinkingLevel } from './modelOptions';
import type { DataScope, EntryInput, EntryKind, SemanticEntry, SemanticStore } from './semantics';
import { normalizeTerm } from './semantics';
import type { Context } from './orders';

export const fillKinds = ['knowledge', 'metric_definition', 'schedule', 'slot', 'channel', 'product', 'constraint', 'fact', 'event', 'follow_up'] as const satisfies readonly EntryKind[];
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

export type AssistantPage = 'dashboard' | 'analysis' | 'semantics' | 'experience';
export const assistantPages: Record<AssistantPage, string> = { dashboard: '看经营', analysis: '分析与建议', semantics: '业务背景与记忆管理', experience: '经验库' };
export type AssistantContext = {
  page: AssistantPage; storeName?: string; hasOrders: boolean; periods?: Pick<Context, 'current' | 'previous'>;
};
export type HelpTarget = 'import' | 'period' | 'filters' | 'boards' | 'analysis' | 'settings' | 'profile' | 'slots' | 'metrics' | 'memory' | 'experience';
type HelpEntry = { id: HelpTarget; page: AssistantPage; title: string; terms: string[]; prerequisite: string; steps: string[]; link: string };
export const assistantHelp: HelpEntry[] = [
  { id: 'import', page: 'dashboard', title: '导入订单', terms: ['导入', '上传订单', '导入后续订单', '订单文件', '更新订单'],
    prerequisite: '准备 CSV 或 XLSX 订单文件，并确认文件所属门店。',
    steps: ['在看经营右上角选择或新建经营门店。打开「智能看板」，编辑要更新的看板，点击「导入文件」。', '选择工作表并核对字段映射和订单覆盖日期，再保存到当前门店。'], link: '前往看板编辑' },
  { id: 'period', page: 'dashboard', title: '本期和对比期', terms: ['对比期', '本期', '怎么比较', '日期范围', '近7天', '近14天'],
    prerequisite: '比较两期变化需要两期均有完整的日期覆盖。',
    steps: ['选择近 7 天、近 14 天或自定义日期作为本期。', '对比期紧接本期之前，天数与本期相同。日期控件会列出两期的起止日期。'], link: '查看对比日期' },
  { id: 'filters', page: 'dashboard', title: '看板筛选', terms: ['看板筛选', '筛选', '切换时段', '切换渠道', '切换指标', '筛选条件'],
    prerequisite: '渠道筛选需要渠道字段，时段筛选需要支付时分和门店时段配置。',
    steps: ['在「智能看板」编辑已有订单的自定义看板，告诉助手要筛选的渠道或时段。预览时核对筛选范围。', '默认预设可切换日期、指标和分项维度。'], link: '前往智能看板' },
  { id: 'boards', page: 'dashboard', title: '生成经营看板', terms: ['生成看板', '设计看板', '新建看板', '智能看板', '看板样式'],
    prerequisite: '用 AI 生成看板需要先配置一个可用模型。',
    steps: ['打开「智能看板」，新建看板并按需导入订单文件。', '在编辑页描述想看的指标和图表，核对生成预览后点击「保存看板」。'], link: '前往智能看板' },
  { id: 'analysis', page: 'analysis', title: '开始或接续分析', terms: ['新建分析', '分析任务', '最近记录', '怎么分析', '分析原因', '取消分析'],
    prerequisite: '先选择门店。涉及经营指标时需要对应门店的订单。',
    steps: ['在「分析与建议」新建任务并提问，也可从看经营的指标卡点「分析原因」。', '按提示补充信息。旧任务可以从「最近记录」打开继续查看。'], link: '前往分析与建议' },
  { id: 'settings', page: 'analysis', title: '配置模型', terms: ['配置模型', '新增模型', '模型配置', '模型设置', '模型api', 'api key', '模型'],
    prerequisite: '准备服务商提供的 API 地址、模型名称和所需密钥。',
    steps: ['打开应用右上角「设置」，在「模型 API」点「新增模型」。', '填写模型名称、接口协议、地址及密钥，保存后可在分析输入框选择模型。'], link: '前往模型设置' },
  { id: 'profile', page: 'semantics', title: '维护门店档案与术语', terms: ['业务背景', '门店档案', '术语', '营业安排', '经营约束', '渠道别名', '商品别名', '门店管理'],
    prerequisite: '先选择要维护的门店。也可以在「门店管理」新建。',
    steps: ['从分析侧栏打开「业务背景与记忆管理」。', '在「门店档案」维护营业安排、别名和约束，在「行业知识」补充门店术语。'], link: '前往门店档案' },
  { id: 'slots', page: 'semantics', title: '设置下午茶等常用时段', terms: ['下午茶', '常用时段', '下午的时间', '修改下午', '时段设置', '设置时段', '时段'],
    prerequisite: '选择门店，并确认按当地时间使用的起止时刻。',
    steps: ['打开「业务背景与记忆管理」，进入「门店档案」，筛选「常用时段」。', '点击「新增配置」，选择「常用时段」和对应的标准时段，例如「下午」，填写名称、起止时刻后保存。'], link: '前往常用时段' },
  { id: 'metrics', page: 'semantics', title: '添加门店指标口径', terms: ['指标口径', '计算口径', '自定义指标', '回头客指标', '指标定义', '指标怎么算'],
    prerequisite: '准备指标的名称、单位、计算口径及所需字段。',
    steps: ['在「业务背景与记忆管理」打开「指标口径」，点击「新增指标口径」。', '保存口径说明供分析参考。看板仍按内置指标计算。'], link: '前往指标口径' },
  { id: 'memory', page: 'semantics', title: '管理门店记忆', terms: ['记忆管理', '长期记忆', '临时事件', '经营事实', '跟进事项', '记忆'],
    prerequisite: '选择门店。临时事件需有具体事项、日期、起止时段和渠道。',
    steps: ['在「业务背景与记忆管理」打开「记忆管理」。', '新增记忆，或打开已有条目核对来源、修改内容、确认或停用。'], link: '前往记忆管理' },
  { id: 'experience', page: 'experience', title: '查看和审核经验', terms: ['经验库', '经验卡', '自进化', '诊断经验', '行动经验', '审核经验'],
    prerequisite: '诊断经验和行动经验来自实际分析及反馈。',
    steps: ['从分析侧栏打开「经验库」，选择数据范围和门店。', '核对待审核经验的证据及适用条件，再通过、编辑或停用。'], link: '前往经验库' },
];
export const helpEntry = (id: HelpTarget) => assistantHelp.find((item) => item.id === id);

export function searchAssistantHelp(query: string, page: AssistantPage) {
  const text = normalizeTerm(query);
  const related = assistantHelp.map((entry) => ({
    entry, score: Math.max(0, ...entry.terms.map((term) => {
      const word = normalizeTerm(term);
      return text.includes(word) ? word.length : 0;
    })),
  })).filter(({ score }) => score).sort((a, b) => b.score - a.score || Number(b.entry.page === page) - Number(a.entry.page === page));
  if (related.length) return related.filter(({ score }) => score >= related[0].score - 1).slice(0, 3).map(({ entry }) => entry);
  return assistantHelp.filter((entry) => entry.page === page).slice(0, 3);
}

export function asksAssistantHow(prompt: string) {
  return /(?:怎么|如何|在哪|哪里|什么是|是什么意思|怎么算|步骤|教程)/.test(normalizeTerm(prompt));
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
  | { type: 'done'; help?: HelpTarget[]; question?: Clarification; draft?: FillDraft; fallback?: boolean; mode?: 'help' | 'fill' };
