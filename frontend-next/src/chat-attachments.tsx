import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';

export type ChatAttachment = { name: string; content: string };
function tokenEstimate(text: string) {
  let cjk = 0;
  for (const char of text) if (/[\u4e00-\u9fff]/.test(char)) cjk++;
  return Math.round(cjk * 1.45 + (text.length - cjk) / 3.8);
}
const byteLength = (s: string) => new TextEncoder().encode(s).length;
export function normalizeChatAttachments(value: unknown): ChatAttachment[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 5) throw new Error('Markdown 附件最多 5 个');
  let total = 0;
  return value.map(item => {
    if (!item || typeof item.name !== 'string' || typeof item.content !== 'string') throw new Error('附件必须包含文件名和文本');
    const { name, content } = item;
    if (!/\.(md|markdown)$/i.test(name) || name.length > 255 || /[/\\\x00-\x1f\x7f]/.test(name)) throw new Error('只支持不含路径的 .md / .markdown 文件名');
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(content)) throw new Error('附件必须是纯文本 Markdown');
    const bytes = byteLength(content);
    if (bytes > 1024 * 1024) throw new Error('单个 Markdown 附件不能超过 1 MiB');
    total += bytes;
    if (total > 3 * 1024 * 1024) throw new Error('Markdown 附件合计不能超过 3 MiB');
    return { name, content };
  });
}
export type AttachmentPickerHandle = { addFiles(files: File[]): void; open(): void };
export const ChatAttachmentPicker = forwardRef<AttachmentPickerHandle, {
  attachments: ChatAttachment[]; onChange: (items: ChatAttachment[]) => void;
  notify: (message: string) => void; disabled?: boolean; contextKey?: string; hideButton?: boolean;
}>(function ChatAttachmentPicker({ attachments, onChange, notify, disabled = false, contextKey, hideButton = false }, ref) {
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef({ attachments, onChange, disabled, contextKey });
  latest.current = { attachments, onChange, disabled, contextKey };
  const alive = useRef(true);
  const busy = useRef(false);
  const [reading, setReading] = useState(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function readFiles(files: File[]) {
    if (!files.length || latest.current.disabled || busy.current) return;
    const start = latest.current;
    busy.current = true;
    setReading(true);
    try {
      if (files.length + start.attachments.length > 5) throw new Error('Markdown 附件最多 5 个');
      const added: ChatAttachment[] = [];
      for (const file of files) {
        normalizeChatAttachments([{ name: file.name, content: '' }]);
        if (file.size > 1024 * 1024) throw new Error(`${file.name} 超过 1 MiB`);
        let content: string;
        try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()); }
        catch { throw new Error(`${file.name} 无法读取为 UTF-8 文本`); }
        added.push({ name: file.name, content });
      }
      const next = normalizeChatAttachments([...start.attachments, ...added]);
      if (!alive.current) return;
      const now = latest.current;
      if (now.disabled || now.contextKey !== start.contextKey || now.attachments !== start.attachments) {
        notify('附件读取期间草稿已变化，本次未添加，请重新选择文件');
        return;
      }
      now.onChange(next);
    } catch (error) { if (alive.current) notify(error instanceof Error ? error.message : '附件读取失败'); }
    finally { busy.current = false; if (alive.current) setReading(false); }
  }
  useImperativeHandle(ref, () => ({ addFiles: files => { void readFiles(files); }, open: () => input.current?.click() }));
  return <div className="chat-attachment-picker" hidden={hideButton && !attachments.length && !reading} style={{ display: hideButton && !attachments.length && !reading ? 'none' : 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', minWidth: 0 }}>
    <input ref={input} type="file" accept=".md,.markdown" multiple hidden disabled={disabled || reading}
      onChange={event => { const files = Array.from(event.currentTarget.files || []); event.currentTarget.value = ''; void readFiles(files); }} />
    {!hideButton && <button type="button" className="btn btn-secondary btn-xs" disabled={disabled || reading} onClick={() => input.current?.click()} title="最多 5 个 UTF-8 Markdown 文件，单个 1 MiB，合计 3 MiB">{reading ? '读取附件…' : '添加 Markdown'}</button>}
    {hideButton && reading && <span className="muted-note">读取附件…</span>}
    {!!attachments.length && <span className="muted-note">合计 {attachments.reduce((sum, item) => sum + [...item.content].length, 0).toLocaleString()} 字符（含空白） · 约 {attachments.reduce((sum, item) => sum + tokenEstimate(item.content), 0).toLocaleString()} tokens / 每位 AI（估算）</span>}
    {attachments.map((item, index) => <span key={index} className="attachment-chip">
      <span title={item.name} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</span>
      <small>{[...item.content].length.toLocaleString()} 字符 · ≈{tokenEstimate(item.content).toLocaleString()} tokens（估算）</small>
      <button type="button" className="btn btn-ghost btn-xs" disabled={disabled} aria-label={`移除 ${item.name}`} onClick={() => onChange(attachments.filter((_, i) => i !== index))}>×</button>
    </span>)}
  </div>;
});
function AttachmentCard({ item, compact }: { item: ChatAttachment; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  return <div className="attachment-card" style={{ padding: compact ? 6 : 10 }}>
    <button type="button" className="btn btn-ghost btn-xs" aria-expanded={open} onClick={() => setOpen(!open)} style={{ maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere', textAlign: 'left' }}>
      {item.name} · {(byteLength(item.content) / 1024).toFixed(1)} KiB · {open ? '收起' : '查看原文'}
    </button>
    {open && <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 320, overflow: 'auto', fontSize: 12 }}>{item.content || '（空文件）'}</pre>}
  </div>;
}
export function AttachmentCards({ attachments = [], compact = false }: { attachments?: ChatAttachment[]; compact?: boolean }) {
  return <div className="chat-attachment-cards">{attachments.map((item, index) => <AttachmentCard key={`${index}:${item.name}`} item={item} compact={compact} />)}</div>;
}
