import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Any, Markdown, SelectMenu, PublicProgress, LivePublicProgress } from './ui';
import { createGameWindowController, gameSender, gameSendHint } from './game-window-core.mjs';
import { InputHeightGrip, MentionInput, MentionInputHandle } from './mention-input';
import { AttachmentPickerHandle, ChatAttachmentPicker, AttachmentCards } from './chat-attachments';
import { activityLabel } from './activity-label.mjs';
import { formatTime } from './chat-convenience';
import { T } from './i18n.mjs';

function mirrorStyles(win: Window) {
  const target = win.document;
  target.title = T('游戏小窗 · 多 AI 群聊', 'Mini window · Multi-AI Group Chat');
  target.documentElement.lang = 'zh-CN';
  target.body.classList.add('game-window-body');
  const base = target.createElement('base');
  base.href = document.baseURI;
  base.target = '_blank';
  target.head.append(base);
  const sync = () => {
    target.documentElement.dataset.theme = document.documentElement.dataset.theme || 'light';
    target.head.querySelectorAll('[data-game-style]').forEach(el => el.remove());
    document.head.querySelectorAll('style, link[rel="stylesheet"]').forEach(node => {
      const copy = node.cloneNode(true) as HTMLElement;
      copy.setAttribute('data-game-style', '');
      if (node instanceof HTMLLinkElement) (copy as HTMLLinkElement).href = node.href;
      target.head.append(copy);
    });
  };
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

export function useGameWindow(onError: (message: string) => void, restore: () => void) {
  const [win, setWin] = useState<Window | null>(null);
  const controller = useRef<Any>(null);
  const callbacks = useRef({ onError, restore });
  callbacks.current = { onError, restore };
  useEffect(() => {
    const c = createGameWindowController({
      request: () => {
        const api = (window as Any).documentPictureInPicture;
        if (!api?.requestWindow) throw Error(T('此浏览器不支持游戏小窗，请在支持 Document Picture-in-Picture 的桌面 Chrome 中打开。', "This browser doesn't support the mini window. Open it in desktop Chrome, which supports Document Picture-in-Picture."));
        return api.requestWindow({ width: 420, height: 600 });
      },
      mount: mirrorStyles,
      change: setWin,
      restore: () => callbacks.current.restore(),
    });
    controller.current = c;
    return () => { c.dispose(); controller.current = null; };
  }, []);
  return {
    win,
    controller,
    open: () => controller.current?.open().catch((e: Error) => callbacks.current.onError(T('无法打开游戏小窗：', "Couldn't open the mini window: ") + e.message)),
    back: () => { window.focus(); controller.current?.close(); },
  };
}

export function GameWindow({ win, group, messages, agents, defaultChannel, draft, saveDraft, send, sending, offline, live, back, stop, toast, onToast, replySeq, cancelReply, attachments, saveAttachments, notify, createInstance, creatingInstance, manageInstance, quickModel, quickTitle }: Any) {
  const input = useRef<MentionInputHandle>(null);
  const attachmentPicker = useRef<AttachmentPickerHandle>(null);
  const [dragging, setDragging] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const near = useRef(true);
  const seen = useRef(messages.at(-1)?.seq || 0);
  const [unread, setUnread] = useState(0);
  const rows = messages.slice(-30);
  const bottom = () => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    near.current = true;
    seen.current = messages.at(-1)?.seq || 0;
    setUnread(0);
  };
  useEffect(() => { bottom(); input.current?.focus(); }, [group.id]);
  useEffect(() => {
    if (near.current && !win.getSelection()?.toString() && win.document.hasFocus()) bottom();
    else setUnread(messages.filter((m: Any) => m.seq > seen.current).length);
  }, [messages.at(-1)?.seq]);
  useEffect(() => {
    const focused = () => { if (near.current && !win.getSelection()?.toString()) bottom(); };
    win.addEventListener('focus', focused);
    return () => win.removeEventListener('focus', focused);
  }, [win, messages]);
  const approvals = live.approvals || live.notionApprovals || [];
  const waiting = approvals.length > 0 || Object.values(live.activity || {}).some((v: Any) => v.stage === 'approval');
  return createPortal(
    <main className="game-window">
      <header className="game-header"><strong>{group.name}</strong><button className="btn btn-secondary btn-xs" onClick={back}>{T('回桌面', 'Back')}</button></header>
      <div className="game-hint">{T('主标签需保持打开 · 不保证覆盖游戏全屏', 'Keep the main tab open · may not stay above fullscreen games')}</div>
      <section className="game-messages" ref={scroll} aria-label={T('最近群消息', 'Recent group messages')} onScroll={() => {
        const el = scroll.current;
        near.current = !!el && el.scrollHeight - el.scrollTop - el.clientHeight < 70;
        if (near.current && win.document.hasFocus()) { seen.current = messages.at(-1)?.seq || 0; setUnread(0); }
      }}>
        {messages.length > rows.length && <button className="btn btn-ghost btn-xs" onClick={back}>{T('回主窗口查看更早消息', 'See earlier messages in the main window')}</button>}
        {!rows.length && <p className="muted-note">{T('还没有消息，写下你的问题吧。', 'No messages yet. Ask your question.')}</p>}
        {rows.map((m: Any) => <article className={'game-message ' + m.role} key={m.id}>
          <div className="game-message-head"><b>{gameSender(m, agents)}</b><span>#{m.seq} · <time dateTime={m.createdAt} title={formatTime(m.createdAt, true)}>{formatTime(m.createdAt)}</time></span></div>
          <PublicProgress entries={m.meta?.publicProgress} />
          <Markdown text={m.content} preserveBreaks={m.role === 'user'} writtenFiles={m.role === 'assistant' ? m.meta?.modifiedFiles : []} />
          <AttachmentCards attachments={m.attachments || []} compact />
        </article>)}
      </section>
      {unread > 0 && <button className="game-unread btn btn-secondary btn-xs" onClick={bottom}>{T(`${unread} 条新消息 · 回到最新 ↓`, `${unread} new · Jump to latest ↓`)}</button>}
      {toast && <button className="game-notice" role="status" onClick={onToast}>{toast}</button>}
      {live.storageError && <div className="game-notice" role="alert">{live.storageError}</div>}
      {offline && <div className="game-notice" role="status">{T('服务已断开，正在自动重连；后台任务未自动停止。', 'Disconnected. Reconnecting automatically; background tasks keep running.')}</div>}
      {waiting && <button className="game-notice" onClick={back}>{T('等待你确认 Notion 写入 · 回桌面处理', 'Notion write needs your approval · Handle in main window')}</button>}
      <LivePublicProgress live={live} />
      {live.running && <div className="game-running" role="status"><span>{waiting ? T('等待确认', 'Awaiting approval') : live.stopping ? T('正在停止…', 'Stopping…') : live.mode === 'free' ? T('自由讨论进行中', 'Free talk in progress') : T('正在回复…', 'Replying…')}</span><button className="btn btn-danger btn-xs" onClick={stop}>{T('立即叫停', 'Stop now')}</button></div>}
      {Object.entries(live.activity || {}).map(([id, activity]: [string, Any]) => <div className="game-activity" key={id}>{agents.find((a: Any) => a.id === id)?.handle || id}：{activityLabel(activity)}</div>)}
      <div className={'game-composer' + (dragging ? ' is-dragging' : '')}
        onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = sending ? 'none' : 'copy'; setDragging(!sending); } }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
        onDrop={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(false); attachmentPicker.current?.addFiles(Array.from(event.dataTransfer.files)); } }}>
        <InputHeightGrip storageKey="game" />
        {dragging && <div className="drop-hint">{T('松开以添加 Markdown 附件', 'Drop to attach Markdown')}</div>}
        <div className="game-mentions">
          {agents.filter((a: Any) => !a.baseAgentId && ['ChatGPT', 'Claude', 'Gemini'].includes(a.handle)).map((a: Any) => <button className="btn btn-ghost btn-xs" key={a.id} onMouseDown={e => e.preventDefault()} title={quickTitle(a)} onClick={() => input.current?.insertMention(a)}>@{a.handle} <small className="quick-model">{quickModel(a)}</small></button>)}
          <SelectMenu ariaLabel={T('加一个 AI', 'Add an AI')} value="" placeholder={creatingInstance ? T('正在创建…', 'Creating…') : T('＋ 加一个 AI', '＋ Add an AI')} direction="up" onChange={createInstance} options={agents.filter((a: Any) => !a.baseAgentId && ['ChatGPT', 'Claude', 'Gemini'].includes(a.handle)).map((a: Any) => ({ value: a.id, label: a.handle }))} />
          {agents.filter((a: Any) => a.baseAgentId).map((a: Any) => <span className="instance-pill" key={a.id}><button className="btn btn-ghost btn-xs" onMouseDown={e => e.preventDefault()} title={quickTitle(a)} onClick={() => input.current?.insertMention(a)}>@{a.handle} <small className="quick-model">{quickModel(a)}</small></button><button className="btn btn-ghost btn-xs" aria-label={T(`管理 ${a.handle}`, `Manage ${a.handle}`)} onClick={() => manageInstance(a)}>···</button></span>)}
        </div>
        {replySeq && <div className="game-running"><span>{T(`回复 #${replySeq}`, `Replying to #${replySeq}`)}</span><button className="btn btn-ghost btn-xs" onClick={cancelReply}>{T('取消引用', 'Cancel')}</button></div>}
        <MentionInput ariaLabel={T('游戏小窗聊天草稿', 'Mini window chat draft')} ref={input} value={draft} onChange={saveDraft} onSend={send} agents={agents} placeholder={T('写下问题，@ 成员…', 'Ask something, @ a member…')} />
        <ChatAttachmentPicker ref={attachmentPicker} contextKey={group.id} attachments={attachments || []} onChange={saveAttachments} notify={notify} disabled={sending} />
        <div className="game-send"><span>{gameSendHint(group, live, defaultChannel)}<br />{T('Enter 发送 · Shift+Enter 换行 · 拖右下角调高', 'Enter to send · Shift+Enter for new line · drag corner to resize')}</span><button className="btn btn-primary btn-sm" disabled={sending || offline || !!live.storageError || (!draft.trim() && !attachments?.length)} onClick={send}>{sending ? T('发送中…', 'Sending…') : T('发送', 'Send')}</button></div>
      </div>
    </main>, win.document.body
  );
}
