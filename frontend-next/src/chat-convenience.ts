import { Any } from './ui';
import { T, isEn } from './i18n.mjs';

export function shortModel(value = '') {
  return value.replace(/^claude-/, '').replace(/^gemini-/, '').replace(/^gpt-/, '')
    .replace(/-(\d{8}|\d{6})$/, '').replace(/(opus|sonnet|haiku)-(\d+)-(\d+)/, '$1 $2.$3')
    .replace(/-/g, ' ');
}
export const shortEffort = (value: string) => (isEn
  ? ({ low: 'Low', medium: 'Med', high: 'High', xhigh: 'XHigh', max: 'Max', ultra: 'Ultra' } as Record<string, string>)[value] || 'Auto'
  : ({ low: '低', medium: '中', high: '高', xhigh: '超高', max: 'Max', ultra: 'Ultra' } as Record<string, string>)[value] || '自动');
export function formatTime(value: string, date = false) {
  const time = new Date(value);
  if (!value || !Number.isFinite(time.getTime())) return '';
  if (isEn) return date
    ? time.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : time.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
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
  const exported = T(`导出 ${messages.length} 楼 · ${new Date().toLocaleString()}`, `Exported ${messages.length} message${messages.length === 1 ? '' : 's'} · ${formatTime(new Date().toISOString(), true)}`);
  return `# ${heading(group.name)}\n\n${exported}\n\n` + messages.map(m => {
    const sender = m.role === 'user' ? T('你', 'You') : m.senderHandle || m.senderName || agents.find(a => a.id === m.agentId)?.handle || T('系统', 'System');
    const info = [formatTime(m.createdAt, true), m.replyToSeq ? T(`回复 #${m.replyToSeq}`, `Reply to #${m.replyToSeq}`) : '', m.ignored ? T('对 AI 隐身', 'Hidden from AI') : '', m.meta?.model, m.meta?.effort].filter(Boolean).join(' · ');
    const progress = (m.meta?.publicProgress || []).map((p: Any) => p.text).join('\n\n');
    const progressSection = progress ? T(`### 过程说明\n\n${progress}\n\n### 正式回复\n\n`, `### Progress notes\n\n${progress}\n\n### Reply\n\n`) : '';
    const attachments = (m.attachments || []).map(a => T(`\n\n### 附件：${heading(a.name)}\n\n${literalBlock(a.content)}`, `\n\n### Attachment: ${heading(a.name)}\n\n${literalBlock(a.content)}`)).join('');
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
