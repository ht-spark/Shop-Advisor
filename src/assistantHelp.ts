import type { AssistantPage } from './assistantProtocol';
import { normalizeTerm } from './semantics';

const topics = [
  { id: 'overview', page: 'dashboard', title: '浏览小店参谋的功能', section: '功能入口', terms: ['使用说明', '操作手册', '怎么开始', '怎么用', '有什么功能', '怎么上手', '能做什么', '新手'] },
  { id: 'stores', page: 'dashboard', title: '新增、切换和管理店铺', section: '新增、切换和管理店铺', terms: ['店铺管理', '门店管理', '新增店铺', '新建门店', '添加门店', '切换门店', '切换店铺', '换一家店', '删除店铺', '时区', '店铺改名'], navigation: ['stores', '打开店铺管理'] },
  { id: 'import', page: 'dashboard', title: '导入订单', section: '导入订单', terms: ['导入', '上传订单', '订单文件', '订单模板', '重新导入', '更新订单', '匹配字段', '完整日期', '导入excel', '导入csv'], navigation: ['import', '前往订单导入入口'] },
  { id: 'period', page: 'dashboard', title: '本期和对比期', section: '日期范围与对比期', terms: ['对比期', '本期', '怎么比较', '日期范围', '近7天', '近14天', '选日期', '改日期'], navigation: ['period', '查看对比日期'] },
  { id: 'trend', page: 'dashboard', title: '查看经营趋势与分项对比', section: '趋势与分项对比', terms: ['经营趋势', '分项对比', '数据表', '图表', '明细数据', '看经营', '经营概览', '切换指标'], navigation: ['overview', '前往经营概览'] },
  { id: 'calculation', page: 'dashboard', title: '营业额、订单量和客单价怎么算', section: '内置指标口径', terms: ['营业额怎么算', '订单量怎么算', '客单价怎么算', '怎么计算营业额', '怎么计算客单价', '退款', '内置指标', '有效订单'], navigation: ['overview', '前往经营概览'] },
  { id: 'filters', page: 'dashboard', title: '看板筛选', section: '按渠道或时段筛选看板', terms: ['看板筛选', '筛选', '切换时段', '切换渠道', '筛选条件', '只看外卖', '筛选渠道', '筛选时段'], navigation: ['boards', '前往智能看板'] },
  { id: 'boards', page: 'dashboard', title: '生成经营看板', section: '智能看板', terms: ['生成看板', '设计看板', '新建看板', '智能看板', '新建一个看板', '自定义看板', '看板样式', '编辑副本', '保存看板', '导入数据'], navigation: ['boards', '前往智能看板'] },
  { id: 'analysis', page: 'analysis', title: '开始或接续分析', section: '发起分析、补充信息和继续追问', terms: ['新建分析', '分析任务', '最近记录', '怎么分析', '开始分析', '分析原因', '取消分析', '继续分析', '继续之前的分析', '补充信息', '稍后回答', '停止生成'], navigation: ['analysis', '前往分析与建议'] },
  { id: 'trace', page: 'analysis', title: '查看诊断和查数过程', section: '阅读结论和核对查数', terms: ['查数过程', '分析过程', '看参数', '诊断结果', '查询失败', '重试明细', '工具调用', '查看依据', '返回结果', '子任务', '覆盖不足', '数据不足', '缺数据', '数据缺失', '先核查'], navigation: ['analysis', '前往分析与建议'] },
  { id: 'attachments', page: 'analysis', title: '上传附件与查询商品明细', section: '上传附件与查询商品明细', terms: ['附件', '上传文件', '上传图片', '上传pdf', '扫描版', '商品明细', '上传表格', '上传excel', '工作表', '工作簿', '商品销量', '单品销量', '文件大小'], navigation: ['analysis', '前往分析与建议'] },
  { id: 'skills', page: 'analysis', title: '选择与上传技能', section: '选择与上传技能', terms: ['技能', 'skill', '上传技能', '技能压缩包', '管理技能', '重新加载技能'], navigation: ['analysis', '前往分析与建议'] },
  { id: 'commands', page: 'analysis', title: '会话与导出命令', section: '会话与导出命令', terms: ['会话命令', '导出对话', '导出分析', '导出会话', '/export', '/help', '/reload', '/compact', '压缩上下文'], navigation: ['analysis', '前往分析与建议'] },
  { id: 'progress', page: 'progress', title: '跟踪行动并回看效果', section: '跟踪行动效果', terms: ['进度监控', '大屏模式', '回看日程', '已逾期', '待补数据', '回看', '方案新版', '后续订单', '导入后续订单', '跟踪行动', '行动进度', '确认有效', '方案有效', '已执行', '试做', '方案版本', '行动效果', '结束跟踪', '补录订单', '跟踪记录'], navigation: ['progress', '前往进度监控'] },
  { id: 'profile', page: 'semantics', title: '维护门店档案与术语', section: '业务背景', terms: ['业务背景', '门店档案', '术语', '营业安排', '经营约束', '渠道别名', '商品别名', '绑定到所选门店'], navigation: ['profile', '前往门店档案'] },
  { id: 'slots', page: 'semantics', title: '设置下午茶等常用时段', section: '设置常用时段', terms: ['下午茶', '常用时段', '下午的时间', '修改下午', '时段设置', '设置时段', '时段'], navigation: ['slots', '前往常用时段'] },
  { id: 'knowledge', page: 'semantics', title: '补充行业知识', section: '业务背景', terms: ['行业知识', '新增补充条目', '商品分类'], navigation: ['knowledge', '前往行业知识'] },
  { id: 'metrics', page: 'semantics', title: '添加门店指标口径', section: '业务背景', terms: ['指标口径', '计算口径', '自定义指标', '回头客指标', '指标定义', '指标怎么算'], navigation: ['metrics', '前往指标口径'] },
  { id: 'memory', page: 'memory', title: '管理分析偏好', section: '记忆管理', terms: ['记忆管理', '长期记忆', '分析偏好', '记忆', '核心摘要', '整理本店记忆', '最近整理', '临时事件'], navigation: ['memory', '前往记忆管理'] },
  { id: 'experience', page: 'experience', title: '查看和审核经验', section: '验证诊断并管理经验', terms: ['经验库', '经验卡', '自进化', '诊断经验', '行动经验', '审核经验', '诊断反馈', '纠偏', '经验入库'], navigation: ['experience', '前往经验库'] },
  { id: 'assistant', page: 'semantics', title: '用全局助手填写资料或查看历史', section: '使用全局助手', terms: ['全局助手', '填写资料', '填写门店', '填写草稿', '确认并填写', '历史会话', '助手门店', '怎么记录临时事件'] },
  { id: 'settings', page: 'analysis', title: '配置模型', section: '配置模型和参数', terms: ['配置模型', '新增模型', '模型配置', '选模型', '模型设置', '模型api', 'api key', '模型', '思考程度', '最大输出', 'temperature'], navigation: ['settings', '前往模型设置'] },
  { id: 'appearance', page: 'dashboard', title: '调整字体和字号', section: '字体和字号', terms: ['字体', '字号', '字太小', '字体大小', '字大一点', '放大文字'], navigation: ['appearance', '前往字体设置'] },
  { id: 'web-search', page: 'analysis', title: '启用联网搜索', section: '联网搜索', terms: ['联网搜索', '联网', '搜索公开资料', 'tavily', '测试连接'], navigation: ['web-search', '前往联网搜索设置'] },
  { id: 'data', page: 'dashboard', title: '订单和附件如何使用', section: '数据与服务商', terms: ['数据安全', '数据隐私', '会上传吗', '发给谁', '本地数据', '发送给谁', '数据在哪里', '上传到哪里'] },
  { id: 'demo', page: 'dashboard', title: '体验演示场景', section: '快速走一遍演示', terms: ['演示场景', '演示版', '示例订单', '模拟数据', '规则演示', '样例', 'demo'] },
  { id: 'faq', page: 'dashboard', title: '排查常见问题', section: '常见问题', terms: ['常见问题', '没有数字', '发送不了', '发不出去', '发送键', '没有回复', '没数据', '没有显示', '没显示', '找不到实测'] },
] as const;

type Topic = typeof topics[number];
export type HelpTarget = Topic['id'];
export type HelpDestination = Extract<Topic, { navigation: unknown }>['navigation'][0];
export type HelpArticle = { id: HelpTarget; title: string; content: string };

export const assistantHelp: readonly { id: HelpTarget; title: string; navigation?: readonly [HelpDestination, string] }[] = topics;

export function guideSections(markdown: string) {
  const headings = [...markdown.matchAll(/^(#{2,4}) (?:\d+\. )?([^\n\r]+)\r?$/gm)];
  return new Map(headings.map(([line, level, title], index) => {
    const next = headings.slice(index + 1).find(([, nextLevel]) => nextLevel.length <= level.length);
    const start = headings[index].index + line.length;
    const content = markdown.slice(start, next?.index).replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1').trim();
    return [title, content];
  }));
}

export function guideArticle(id: HelpTarget, sections: ReadonlyMap<string, string>): HelpArticle | undefined {
  const topic = topics.find((item) => item.id === id);
  const content = topic && sections.get(topic.section);
  if (topic && content) return { id, title: topic.title, content };
}

export function searchAssistantHelp(query: string, page: AssistantPage, sections: ReadonlyMap<string, string>, usePageFallback = true) {
  const text = normalizeTerm(query).replace(/[?!？。！]+$/u, '');
  const related = topics.filter((topic) => sections.has(topic.section)).map((topic) => ({ topic, score: normalizeTerm(topic.title) === text ? 1000 : Math.max(0, ...topic.terms.map((term) => {
    const word = normalizeTerm(term);
    return text.includes(word) ? word.length : 0;
  })) })).filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || Number(b.topic.page === page) - Number(a.topic.page === page));
  const candidates = related.length ? related.filter(({ score }) => score >= related[0].score - 1).map(({ topic }) => topic)
    : usePageFallback ? topics.filter((topic) => topic.page === page).slice(0, 2) : [];
  const seen = new Set<string>();
  return candidates.flatMap(({ id, section }) => {
    if (seen.has(section)) return [];
    seen.add(section);
    return guideArticle(id, sections) ?? [];
  }).slice(0, 3);
}
