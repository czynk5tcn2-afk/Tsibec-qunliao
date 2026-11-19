import { Any } from './ui';

export function shortModel(value = '') {
  return value.replace(/^claude-/, '').replace(/^gemini-/, '').replace(/^gpt-/, '')
    .replace(/-(\d{8}|\d{6})$/, '').replace(/(opus|sonnet|haiku)-(\d+)-(\d+)/, '$1 $2.$3')
    .replace(/-/g, ' ');
}
export const shortEffort = (value: string) => ({ low: '低', medium: '中', high: '高', xhigh: '超高', max: 'Max', ultra: 'Ultra' }[value] || '自动');
export function formatTime(value: string, date = false) {
  const time = new Date(value);
  if (!value || !Number.isFinite(time.getTime())) return '';
  return date ? time.toLocaleString([], { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
export function groupActivity(group: Any) {
  return group.messages?.at(-1)?.createdAt || group.createdAt || '';
}
export const isLongReply = (message: Any) => message.role === 'assistant' && ((message.content || '').length > 1200 || (message.content || '').split('\n').length > 24);

const heading = (value: string) => String(value || '').replace(/[\r\n]+/g, ' ');
function literalBlock(text: string) {
  const runs = text.match(/`+/g) || [];
  const fence = '`'.repeat(Math.max(3, ...runs.map(run => run.length + 1)));
  return `${fence}markdown\n${text}\n${fence}`;
}
export function exportMarkdown(group: Any, messages: Any[], agents: Any[]) {
  return `# ${heading(group.name)}\n\n导出 ${messages.length} 楼 · ${new Date().toLocaleString()}\n\n` + messages.map(m => {
    const sender = m.role === 'user' ? '你' : m.senderHandle || m.senderName || agents.find(a => a.id === m.agentId)?.handle || '系统';
    const info = [formatTime(m.createdAt, true), m.replyToSeq ? `回复 #${m.replyToSeq}` : '', m.ignored ? '对 AI 隐身' : '', m.meta?.model, m.meta?.effort].filter(Boolean).join(' · ');
    const progress = (m.meta?.publicProgress || []).map((p: Any) => p.text).join('\n\n');
    const progressSection = progress ? `### 过程说明\n\n${progress}\n\n### 正式回复\n\n` : '';
    const attachments = (m.attachments || []).map(a => `\n\n### 附件：${heading(a.name)}\n\n${literalBlock(a.content)}`).join('');
    return `## #${m.seq} · ${heading(sender)}\n\n${info}\n\n${progressSection}${m.content || ''}${attachments}`;
  }).join('\n\n---\n\n') + '\n';
}
export function downloadMarkdown(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name.replace(/[/\\:*?"<>|\x00-\x1f]/g, '_').slice(0, 160) + '.md';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
