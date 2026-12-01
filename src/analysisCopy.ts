export function analysisMessageText(text: string) {
  return text
    .replace(/\b(?:https?:\/\/)?(?:docs\.)?pi\.dev\b(?:\/[^\s<>"'\])}]*)?/gi, '小店参谋')
    .replace(/\bshop-advisor-pi-[a-z0-9]+\b/gi, '分析工作目录')
    .replace(/@?(?:earendil-works|mariozechner)\/pi(?:[-_][a-z0-9]+)*/gi, '分析组件')
    .replace(/\bPi\s*服务/gi, '分析服务')
    .replace(/\bpi(?:[-_ ]*(?:coding[-_ ]*agent|agent(?:[-_ ]*core)?|sdk|schema|tui|ai|cli|runtime|durable|telemetry)(?:[-_ ]+sdk)?)?\b/gi, '小店参谋');
}
