import { supportedEfforts } from './model-capabilities.mjs';
import { applyModelCatalog, selectModel } from './model-catalog.mjs';
import { splitModels } from './model-groups.mjs';
import { SettingsDialog } from './settings-dialog';
import { SetupGuide, SetupDialog, useRecheck } from './setup-guide';
import { channelStatus, anyChannelReady } from './channel-status.mjs';
import { T, isEn } from './i18n.mjs';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig, motion } from 'framer-motion';
import {
  api,
  read,
  write,
  mergeGroup,
  preferredGroupId,
  cumulativeCost,
  followScroll,
  draftKey,
  demoMode,
  demoOnly,
} from './core.mjs';
import {
  Any,
  Icon,
  Switch,
  Segmented,
  SelectMenu,
  Dialog,
  Markdown,
  PublicProgress,
  LivePublicProgress,
  money,
  avatarUrl,
  whoColor,
} from './ui';
import {
  SearchDrawer,
  ContextDrawer,
} from './drawers';
import './style.css';
import { GameWindow, useGameWindow } from './game-window';
import { createGroupFlow } from './new-group.mjs';
import { effortKey, resolveEffort, buildModelEffortOverrides } from './effort-core.mjs';
import { createSendGate } from './game-window-core.mjs';
import { normalizeQueues, queueOf, enqueue as enqueueItem, removeItem as removeQueued, setPaused as pauseQueue, nextToSend } from './send-queue.mjs';
import { InputHeightGrip, MentionInput, MentionInputHandle } from './mention-input';
import { useTheme } from './theme';
import { AttachmentPickerHandle, ChatAttachmentPicker, AttachmentCards, normalizeChatAttachments } from './chat-attachments';
import { activityLabel } from './activity-label.mjs';
import { shortModel, shortEffort, formatTime, groupActivity, isLongReply, exportMarkdown, downloadMarkdown } from './chat-convenience';

function App() {
  const [boot, setBoot] = useState<Any>();
  const [cache, setCache] = useState<Any>({});
  const [gid, setGid] = useState('');
  const [channels, setChannels] = useState<Record<string, string>>({});
  const channel = channels[gid] ?? read('channel:' + gid, 'gemini');
  const setChannel = (value: string) => {
    setChannels(current => ({ ...current, [gid]: value }));
    try { write('channel:' + gid, value); } catch { notify(T('默认通道暂时只在本页保留，浏览器存储不可用。', 'Browser storage is unavailable. The default channel is saved for this page only.')); }
  };
  const [model, setModel] = useState('');
  const [efforts, setEfforts] = useState<Any>(() => read('effortsByModel', {}));
  const [legacyEffort] = useState(() => read('effort', 'high'));
  const { themeMode, setThemeMode, resolvedTheme } = useTheme();
  // 在线演示站多是手机扫码进来的，窄屏先收起侧栏
  const [sidebar, setSidebar] = useState(() => !(demoOnly && globalThis.innerWidth < 760));
  const [panel, setPanel] = useState('');
  const [setupFor, setSetupFor] = useState<Any>(null); // 选了没接好的通道时弹出的接入小窗
  const recheck = useRecheck(setBoot);
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [creatingInstance, setCreatingInstance] = useState(false);
  const [freeTalkOpen, setFreeTalkOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [groupQuery, setGroupQuery] = useState('');
  const [expandedPresets, setExpandedPresets] = useState<Record<string, boolean>>({});
  const [drafts, setDrafts] = useState<Any>({});
  const [reply, setReply] = useState<Any>({});
  const [toastGroup, setToastGroup] = useState('');
  const [toast, setToast] = useState('');
  const [offline, setOffline] = useState(false);
  const [sending, setSending] = useState(false);
  const [queues, setQueues] = useState<Any>(() => normalizeQueues(read('sendQueues', {})));
  const [queueTick, setQueueTick] = useState(0);
  const [newBelow, setNewBelow] = useState(false);
  const [dialog, setDialog] = useState<Any>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [selecting, setSelecting] = useState(false);
  const [dragging, setDragging] = useState(false);

  const draftsRef = useRef<Any>({});
  draftsRef.current = drafts;
  const scroll = useRef<HTMLDivElement>(null);
  const input = useRef<MentionInputHandle>(null);
  const attachmentPicker = useRef<AttachmentPickerHandle>(null);
  const groupMenuRef = useRef<HTMLDivElement>(null);
  const freeTalkRef = useRef<HTMLDivElement>(null);
  const groupTriggerRef = useRef<HTMLButtonElement>(null);
  const freeTalkTriggerRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const near = useRef(true);
  const active = useRef(gid);
  const activeChannel = useRef(channel);
  activeChannel.current = channel;
  const bootref = useRef(boot);
  const askResolve = useRef<Any>(null);
  const requestVersion = useRef<Any>({});
  const pendingMutations = useRef<Any>({});
  const revisions = useRef<Record<string, string>>({});
  const unread = useRef(0);
  const queuesRef = useRef<Any>(queues);
  const dispatching = useRef<Record<string, boolean>>({});
  const fetchedLive = useRef<Record<string, boolean>>({});

  active.current = gid;
  bootref.current = boot;

  const notify = useCallback((s: string) => setToast(s), []);
  const game = useGameWindow(notify, () => input.current?.focus());
  const sendGate = useRef(createSendGate());
  const groupCreator = useRef(createGroupFlow());
  const instanceCreateGate = useRef(false);
  const focusNewGroup = useRef('');

  const merge = useCallback((id: string, r: Any) => {
    setCache((c: Any) => mergeGroup(c, id, r));
    if (r.group) {
      setBoot((b: Any) =>
        b
          ? {
              ...b,
              state: {
                ...b.state,
                groups: b.state.groups.some((g: Any) => g.id === id)
                  ? b.state.groups.map((g: Any) => (g.id === id ? r.group : g))
                  : [r.group, ...b.state.groups],
              },
            }
          : b
      );
    }
  }, []);

  const modelsUpdated = useCallback((catalog: Any) => {
    // Invalidate outstanding polls before updating both global and per-group rosters.
    for (const id of Object.keys(requestVersion.current)) requestVersion.current[id]++;
    revisions.current = {};
    setBoot((b: Any) => b ? { ...b, state: { ...b.state, agents: applyModelCatalog(b.state.agents, catalog) } } : b);
    setCache((current: Any) => Object.fromEntries(Object.entries(current).map(([id, value]: [string, Any]) => [id, value.agents ? { ...value, agents: applyModelCatalog(value.agents, catalog) } : value])));
    window.dispatchEvent(new Event('group-updated'));
  }, []);

  const load = useCallback(async () => {
    const b = await api('/api/bootstrap');
    for (const id of Object.keys(requestVersion.current)) requestVersion.current[id]++;
    revisions.current = {};
    setBoot(b);
    setCache((current: Any) => Object.fromEntries(Object.entries(current).map(([id, value]: [string, Any]) => [id, value.agents ? {
      ...value, agents: b.state.agents.reduce((roster: Any[], base: Any) => applyModelCatalog(roster, { agentId: base.id, models: base.models, modelEfforts: base.modelEfforts, discovery: base.modelDiscovery }), value.agents),
    } : value])));
    const id = preferredGroupId(b.state, active.current || read('activeGroupId', ''));
    setGid(id);
    const g = b.state.groups.find((g: Any) => g.id === id);
    if (id === b.state.activeGroupId) merge(id, { ...b, group: g });
    else merge(id, await api('/api/groups/live?groupId=' + encodeURIComponent(id)));
  }, [merge]);

  useEffect(() => {
    load().catch((e) => notify(e.message));
  }, [load, notify]);

  useEffect(() => {
    if (gid) {
      try { write('activeGroupId', gid); } catch { /* Storage may be blocked; switching still works. */ }
    }
  }, [gid]);

  useEffect(() => {
    if (!panel) return;
    const previous = document.activeElement as HTMLElement | null;
    const timer = setTimeout(() => (document.querySelector<HTMLElement>('.drawer [data-drawer-autofocus]') || document.querySelector<HTMLElement>('.drawer button, .drawer input'))?.focus(), 0);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) setPanel('');
    };
    document.addEventListener('keydown', key);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('keydown', key);
      previous?.focus();
    };
  }, [panel]);

  useEffect(() => {
    if (!groupMenuOpen && !freeTalkOpen && !moreOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (groupMenuOpen && !groupMenuRef.current?.contains(e.target as Node)) setGroupMenuOpen(false);
      if (freeTalkOpen && !freeTalkRef.current?.contains(e.target as Node)) setFreeTalkOpen(false);
      if (moreOpen && !moreRef.current?.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        if (groupMenuOpen) groupTriggerRef.current?.focus();
        if (freeTalkOpen) freeTalkTriggerRef.current?.focus();
        if (moreOpen) moreTriggerRef.current?.focus();
        setGroupMenuOpen(false);
        setFreeTalkOpen(false);
        setMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [groupMenuOpen, freeTalkOpen, moreOpen]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), toastGroup ? 6500 : 3500);
    return () => clearTimeout(t);
  }, [toast, toastGroup]);

  useEffect(() => {
    if (!gid) return;
    let disposed = false, busy = false, wakeAgain = false, running = false, failures = 0;
    let timer: number;
    async function poll() {
      if (disposed) return;
      if (busy) { wakeAgain = true; return; }
      if (pendingMutations.current[gid]) { timer = window.setTimeout(poll, 1200); return; }
      busy = true;
      const version = (requestVersion.current[gid] || 0) + 1;
      requestVersion.current[gid] = version;
      try {
        const since = revisions.current[gid];
        const r = await api('/api/groups/live?groupId=' + encodeURIComponent(gid) + (since ? '&since=' + encodeURIComponent(since) : ''));
        if (!disposed && !pendingMutations.current[gid] && version === requestVersion.current[gid]) {
          if (r.revision) revisions.current[gid] = r.revision;
          running = Boolean(r.live?.running);
          merge(gid, r);
          if (failures >= 3) notify(T('服务已恢复，已重新读取任务状态；如回复未完成，请检查后再发送。', 'Reconnected and reloaded task status. If a reply looks incomplete, check it before sending again.'));
          failures = 0;
          setOffline(false);
        }
      } catch {
        if (!disposed && ++failures >= 3) setOffline(true);
      } finally {
        busy = false;
        if (!disposed) {
          const interval = wakeAgain ? 0 : running || failures ? 1200 : document.hidden ? 15000 : 8000;
          wakeAgain = false;
          timer = window.setTimeout(poll, interval);
        }
      }
    }
    const wake = () => { clearTimeout(timer); void poll(); };
    poll();
    window.addEventListener('focus', wake);
    window.addEventListener('group-updated', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener('focus', wake);
      window.removeEventListener('group-updated', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [gid, merge, notify]);

  useEffect(() => {
    if (demoMode) return;
    const es = new EventSource('/api/events');
    const handler = (e: MessageEvent) => {
      try {
        const evt = JSON.parse(e.data);
        if (!['run-finished', 'run-idle', 'notion-approval'].includes(evt.type)) return;
        if (evt.groupId === active.current) window.dispatchEvent(new Event('group-updated'));
        else if (evt.type === 'run-finished' && evt.groupId) {
          const id = evt.groupId;
          const version = (requestVersion.current[id] || 0) + 1;
          requestVersion.current[id] = version;
          api('/api/groups/live?groupId=' + encodeURIComponent(id)).then(r => {
            if (version === requestVersion.current[id] && !pendingMutations.current[id] && bootref.current?.state.groups.some((group: Any) => group.id === id)) merge(id, r);
          }).catch(() => {});
        }
        const pip = game.controller.current?.window;
        const watching = !document.hidden || (pip && !pip.closed && !pip.document.hidden && pip.document.hasFocus());
        if (evt.groupId === active.current && watching && evt.type === 'run-finished') return;
        const cfg = bootref.current?.state.notify;
        if (cfg?.enabled === false) return;
        setToastGroup(evt.groupId || '');
        notify(evt.body || evt.title || T('有一轮回复完成', 'A round of replies finished'));
        unread.current++;
        document.title = T(`(${unread.current}) 多 AI 群聊`, `(${unread.current}) Multi-AI Group Chat`);
        if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
          const n = new Notification(evt.title || T('回复完成', 'Reply finished'), { body: evt.body });
          n.onclick = () => {
            window.focus();
            setGid(evt.groupId);
            n.close();
          };
        } else if (document.hidden) {
          api('/api/settings/notify', { mac: { title: evt.title, body: evt.body } }).catch(() => {});
        }
        if (cfg?.sound) {
          const ac = new AudioContext();
          const o = ac.createOscillator();
          const v = ac.createGain();
          o.connect(v);
          v.connect(ac.destination);
          v.gain.value = 0.035;
          o.frequency.value = 660;
          o.start();
          o.stop(ac.currentTime + 0.15);
          o.onended = () => ac.close();
        }
      } catch {}
    };
    es.onmessage = handler;
    es.addEventListener('run-finished', handler);
    es.addEventListener('run_finished', handler);
    es.addEventListener('inactivity', handler);
    return () => es.close();
  }, [notify]);

  const cur = cache[gid] || {};
  const g = cur.group || boot?.state.groups.find((x: Any) => x.id === gid);
  const baseAgents: Any[] = boot?.state.agents || [];
  const agents: Any[] = cur.agents || [...baseAgents, ...(g?.agentInstances || []).filter((a: Any) => !a.removedAt).flatMap((instance: Any) => {
    const base = baseAgents.find((a: Any) => a.id === instance.baseAgentId);
    return base ? [{ ...base, ...instance }] : [];
  })];
  const agent = agents.find((a: Any) => a.id === channel) || agents[0];
  const messages: Any[] = g?.messages || [];
  const live = cur.live || {};

  const getDraft = (key: string, fallback = '') =>
    Object.hasOwn(draftsRef.current, key) ? draftsRef.current[key] : read(key, fallback);

  const saveDraft = (key: string, value: string) => {
    draftsRef.current = { ...draftsRef.current, [key]: value };
    setDrafts(draftsRef.current);
    try {
      write(key, value);
    } catch {
      notify(T('浏览器存储已满，草稿暂时只在本页保留，请复制备份。', 'Browser storage is full. Your draft is kept on this page only, so copy it somewhere safe.'));
    }
  };

  const saveQueues = (update: (q: Any) => Any) => {
    queuesRef.current = update(queuesRef.current);
    setQueues(queuesRef.current);
    try { write('sendQueues', queuesRef.current); } catch { notify(T('浏览器存储不可用，排队的消息只在本页保留，关掉页面会丢。', 'Browser storage is unavailable. Queued messages live on this page only and are lost if you close it.')); }
  };
  const queue = queueOf(queues, gid);

  const draft = getDraft(draftKey(gid));
  const attachmentDraft = getDraft('attachments:' + gid, '[]');
  const { attachments, attachmentError } = useMemo(() => {
    try { return { attachments: normalizeChatAttachments(JSON.parse(attachmentDraft)), attachmentError: '' }; }
    catch { return { attachments: [], attachmentError: T('附件草稿无法读取，请重新选择文件；原草稿仍保留。', 'Draft attachments could not be loaded. Choose the files again; the draft itself is kept.') }; }
  }, [attachmentDraft]);
  const saveAttachments = (items: Any[]) => saveDraft('attachments:' + gid, JSON.stringify(items));

  useEffect(() => {
    if (!gid || !agents.length) return;
    if (!agents.some((a: Any) => a.id === channel)) setChannel(agents[0].id);
  }, [gid, agents.map((a: Any) => a.id).join('|')]);

  useEffect(() => {
    if (!agent) return;
    const selected = selectModel(agent, read('pick:' + agent.id, agent.defaultModel));
    setModel(selected);
    try { write('pick:' + agent.id, selected); } catch { /* Keep in-memory selection. */ }
  }, [agent?.id, JSON.stringify(agent?.models), agent?.defaultModel]);

  useEffect(() => {
    try { write('effortsByModel', efforts); } catch { notify(T('档位暂时只在本页保留，浏览器存储不可用。', 'Browser storage is unavailable. Effort is saved for this page only.')); }
  }, [efforts]);

  useEffect(() => {
    near.current = true;
    setNewBelow(false);
    requestAnimationFrame(() => {
      if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    });
    unread.current = 0;
    document.title = g?.name || T('多 AI 群聊', 'Multi-AI Group Chat');
  }, [gid, g?.name]);

  useEffect(() => {
    if (followScroll(near.current, Boolean(window.getSelection()?.toString()))) {
      if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    } else {
      setNewBelow(true);
    }
  }, [messages.length]);

  useEffect(() => {
    if (!gid || g?.id !== gid || focusNewGroup.current !== gid) return;
    const frame = requestAnimationFrame(() => {
      if (active.current !== gid) return;
      input.current?.focus();
      focusNewGroup.current = '';
    });
    return () => cancelAnimationFrame(frame);
  }, [gid, g?.id]);

  const ask = (title: string, desc = '', fields: Any[] = [], extra: Any = {}) =>
    new Promise<Any>((resolve) => {
      askResolve.current = resolve;
      setDialog({ key: crypto.randomUUID(), title, desc, fields, ...extra });
    });

  const closeAsk = (value: Any) => {
    setDialog(null);
    askResolve.current?.(value);
  };

  const action = async (path: string, body: Any = {}) => {
    const id = body.groupId || gid;
    requestVersion.current[id] = (requestVersion.current[id] || 0) + 1;
    pendingMutations.current[id] = (pendingMutations.current[id] || 0) + 1;
    try {
      const r = await api(path, body);
      merge(id, r);
      return r;
    } finally {
      pendingMutations.current[id]--;
      requestVersion.current[id] = (requestVersion.current[id] || 0) + 1;
      delete revisions.current[id];
      window.dispatchEvent(new Event('group-updated'));
    }
  };

  const safe = (fn: () => Promise<Any>) => fn().catch((e) => notify(e.message));

  // 自动发出排队的消息：哪一群这轮整个结束了，就发它队里的第一条；发出后服务端又进入回复中，等下一轮结束再发下一条
  useEffect(() => {
    if (!boot) return;
    for (const id of Object.keys(queues)) {
      if (!boot.state.groups.some((group: Any) => group.id === id)) { saveQueues((q: Any) => { const next = { ...q }; delete next[id]; return next; }); continue; }
      const lv = cache[id]?.live;
      if (!lv) {
        if (!fetchedLive.current[id]) {
          fetchedLive.current[id] = true;
          api('/api/groups/live?groupId=' + encodeURIComponent(id)).then(r => merge(id, r)).catch(() => {});
        }
        continue;
      }
      if (pendingMutations.current[id]) continue;
      const item = nextToSend(queues, id, lv, { offline, busy: dispatching.current[id] || (sending && id === gid) });
      if (!item) continue;
      dispatching.current[id] = true;
      action('/api/chat/send', item.payload)
        .then((sent: Any) => {
          saveQueues((q: Any) => removeQueued(q, id, item.id));
          if (sent?.unknownMentions?.length) notify(T(`${sent.unknownMentions.join('、')} 不是本群成员，当普通文字发出了`, `${sent.unknownMentions.join(', ')} ${sent.unknownMentions.length === 1 ? 'is not a member' : 'are not members'} of this group. Sent as plain text.`));
          if (id === active.current) near.current = true;
        })
        .catch((e: Any) => {
          saveQueues((q: Any) => pauseQueue(q, id, T('发送失败', 'Send failed')));
          notify(T(`排队的消息没发出去：${e.message}。队列已暂停，点「继续」重试。`, `Queued message failed to send: ${e.message}. Queue paused; click Resume to retry.`));
        })
        .finally(() => { dispatching.current[id] = false; setQueueTick(t => t + 1); });
    }
  }, [boot, cache, queues, offline, sending, queueTick]);

  const jump = (seq: number) => {
    near.current = false;
    setCollapsed(current => ({ ...current, [gid + ':' + seq]: false }));
    requestAnimationFrame(() => {
      const el = document.getElementById('floor-' + seq);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus({ preventScroll: true });
    });
  };

  // 发送前的检查和请求体：直接发送、排队共用
  const checkDraft = () => {
    if (offline || (!draft.trim() && !attachments.length)) return false;
    if (live.storageError) throw Error(live.storageError);
    if (attachmentError) throw Error(attachmentError);
    if (attachments.length && !boot?.capabilities?.chatAttachments) throw Error(T('当前服务尚未支持 Markdown 附件，请更新服务后再发送；文字和附件草稿已保留。', "This server doesn't support Markdown attachments yet. Update it and send again; your text and attachments are kept."));
    return true;
  };
  const buildPayload = (id: string, text: string) => ({
    groupId: id,
    content: text,
    attachments,
    replyToSeq: reply[id] || undefined,
    selectedAgentIds: [agent?.id],
    ...buildModelEffortOverrides(agents, agent?.id, model, efforts, legacyEffort, read),
  });
  const confirmLarge = async (payload: Any, verb = T('发送', 'Send')) => {
    if (!boot?.capabilities?.promptPreview) return true;
    const preview = await api('/api/chat/preview', payload);
    if (!preview.large) return true;
    if (game.win) game.back();
    const details = preview.members.map((m: Any) => T(`@${m.handle} 约 ${m.tokens.toLocaleString()} tokens（补读 ${m.unreadCount} 层）`, `@${m.handle} ~${m.tokens.toLocaleString()} tokens (${m.unreadCount} unread)`)).join(T('；', '; '));
    return Boolean(await ask(T(`向「${g?.name || '本群'}」${verb}长内容？`, `${verb} a long message in "${g?.name || 'this group'}"?`), T(`${details}。这是公开输入估算，不含个人会话历史及工具；可能超过所选模型窗口，每位 AI 会分别消耗额度。可以取消后拆分附件或将无关旧楼层设为对 AI 隐身。`, `${details}. This estimates the shared input only, not each AI's own session history or tools. It may exceed the selected model's context window, and each AI is billed separately. You can cancel, then split attachments or hide unrelated older messages from AI.`), [], { confirmText: T('继续' + verb, verb + ' anyway') }));
  };
  const clearComposer = (id: string, text: string) => {
    if (getDraft(draftKey(id)) === text) saveDraft(draftKey(id), '');
    if (getDraft('attachments:' + id, '[]') === attachmentDraft) saveDraft('attachments:' + id, '[]');
    setReply((r: Any) => ({ ...r, [id]: undefined }));
  };

  const send = () =>
    safe(async () => {
      if (!checkDraft()) return;
      if (!sendGate.current.enter()) return;
      const id = gid;
      const text = draft;
      setSending(true);
      try {
        const payload = buildPayload(id, text);
        if (!(await confirmLarge(payload))) return;
        const sent = await action('/api/chat/send', payload);
        if (sent?.unknownMentions?.length) notify(T(`${sent.unknownMentions.join('、')} 不是本群成员，当普通文字发出了`, `${sent.unknownMentions.join(', ')} ${sent.unknownMentions.length === 1 ? 'is not a member' : 'are not members'} of this group. Sent as plain text.`));
        clearComposer(id, text);
        near.current = true;
      } finally {
        sendGate.current.leave();
        setSending(false);
      }
    });

  // 排队：AI 正在回复时先存进本群待发列表，这轮整个结束后自动按顺序发出；没在回复时等同发送
  const queueMessage = () =>
    safe(async () => {
      if (!live.running) return send();
      if (!checkDraft()) return;
      const id = gid;
      const text = draft;
      const payload = buildPayload(id, text);
      if (!(await confirmLarge(payload, T('排队', 'Queue')))) return;
      const effort = payload.effortOverrides?.[agent?.id];
      saveQueues((q: Any) => enqueueItem(q, id, {
        id: crypto.randomUUID(),
        text,
        payload,
        label: `@${agent?.handle || '?'} · ${shortModel(model)}${effort ? ' · ' + shortEffort(effort) : ''}`,
        createdAt: Date.now(),
      }));
      clearComposer(id, text);
    });

  const pullBack = (item: Any) => {
    if (draft.trim() || attachments.length) return notify(T('输入框里还有内容，先发出或清空，再把排队的消息拉回来改。', "The input box isn't empty. Send or clear it before pulling a queued message back to edit."));
    saveDraft(draftKey(gid), item.text);
    saveAttachments(item.payload.attachments || []);
    if (item.payload.replyToSeq) setReply((r: Any) => ({ ...r, [gid]: item.payload.replyToSeq }));
    saveQueues((q: Any) => removeQueued(q, gid, item.id));
    input.current?.focus();
  };

  // 叫停时队列一起暂停，免得刚停下又自动发出下一条
  const stopRun = (immediate: boolean) =>
    safe(async () => {
      saveQueues((q: Any) => pauseQueue(q, gid, T('已叫停', 'Stopped')));
      await action('/api/groups/stop', immediate ? { groupId: gid, immediate: true } : { groupId: gid });
    });

  const latestSeq = messages.length ? messages[messages.length - 1].seq : 0;
  const startSeqField = () => ({ label: T('从第几楼开始读', 'Start reading from #'), value: '', type: 'number', placeholder: T(`留空＝从现在开始；填 1＝从头读（1–${latestSeq || 1}）`, `Blank = from now; 1 = from the start (1–${latestSeq || 1})`) });
  const readStartSeq = (raw: string) => {
    const text = String(raw || '').trim().replace(/^#/, '');
    if (!text) return undefined;
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1) throw Error(T('起始楼层要填正整数，留空表示从现在开始。', 'Enter a whole number of 1 or more, or leave it blank to start from now.'));
    return n;
  };

  const hideRange = () => safe(async () => {
    if (!latestSeq) return;
    const choice = await ask(T('一段楼层对 AI 隐身', 'Hide messages from AI'), T('隐身的楼层 AI 补读时会跳过，消息本身保留，随时能恢复。系统通知和报错本来就不给 AI 看，不受影响。', "AI skips hidden messages when catching up. The messages stay and can be restored anytime. System notices and errors are never shown to AI, so they aren't affected."), [
      { label: T('从第几楼', 'From #'), value: '1', type: 'number' },
      { label: T('到第几楼', 'To #'), value: String(latestSeq), type: 'number' },
      { label: T('操作', 'Action'), value: 'hide', options: [{ value: 'hide', label: T('对 AI 隐身', 'Hide from AI') }, { value: 'show', label: T('恢复可见', 'Make visible') }] },
    ], { confirmText: T('执行', 'Apply') });
    if (!choice) return;
    const from = readStartSeq(choice[0]), to = readStartSeq(choice[1]);
    if (!from || !to) throw Error(T('起止楼层都要填。', 'Fill in both the start and end messages.'));
    const r = await action('/api/messages/ignore-range', { groupId: gid, from, to, ignored: choice[2] === 'hide' });
    notify(T(`#${Math.min(from, to)}–#${Math.max(from, to)}：${r.changed ?? 0} 楼已${choice[2] === 'hide' ? '对 AI 隐身' : '恢复可见'}。`, `#${Math.min(from, to)}–#${Math.max(from, to)}: ${r.changed ?? 0} message${(r.changed ?? 0) === 1 ? '' : 's'} ${choice[2] === 'hide' ? 'hidden from AI' : 'made visible'}.`));
  });

  const createInstance = (baseAgentId: string) => safe(async () => {
    if (instanceCreateGate.current) return;
    instanceCreateGate.current = true;
    const id = gid;
    setCreatingInstance(true);
    try {
      if (live.running) throw Error(T('请等本群本轮回复结束后添加 AI。', 'Wait for this round of replies to finish before adding an AI.'));
      if (game.win) game.back();
      const base = agents.find(a => a.id === baseAgentId);
      const choice = await ask(T(`加一个 ${base?.handle || 'AI'}？`, `Add another ${base?.handle || 'AI'}?`), T(`个人会话、模型与原成员独立；不会自动发言，也不会继承其他 AI 的私人工具记录。本群现在到 #${latestSeq}。`, `It gets its own session and model, separate from the original. It won't speak on its own or inherit other AIs' private tool records. This group is at #${latestSeq}.`), [
        startSeqField(),
      ], { confirmText: T('添加 AI', 'Add AI') });
      if (!choice) return;
      const start = readStartSeq(choice[0]);
      const r = await action('/api/groups/instances', { groupId: id, baseAgentId, startSeq: start });
      if (!r.agent?.id) throw Error(T('服务未返回新会话，请更新服务后重试。', "The server didn't return a new session. Update it and try again."));
      if (active.current === id) setChannel(r.agent.id);
      notify(T(`已添加 @${r.agent.handle}，${start ? `首次发言从 #${start} 开始补读（隐身楼层跳过）` : '只读添加之后的新消息'}。`, `Added @${r.agent.handle}. ${start ? `Its first reply catches up from #${start} (hidden messages skipped).` : 'It only reads messages sent from now on.'}`));
    } finally { instanceCreateGate.current = false; setCreatingInstance(false); }
  });

  const manageInstance = (member: Any) => safe(async () => {
    const id = gid;
    if (live.running) throw Error(T('请等本群本轮回复结束后管理 AI。', 'Wait for this round of replies to finish before managing AIs.'));
    if (game.win) game.back();
    const choice = await ask(T(`管理 @${member.handle}`, `Manage @${member.handle}`), T('改名后请用新名字 @；移除成员会保留已有消息与用量记录。', 'After renaming, @ the new name. Removing a member keeps its messages and usage records.'), [
      { label: T('操作', 'Action'), value: 'rename', options: [{ value: 'rename', label: T('改名', 'Rename') }, { value: 'remove', label: T('移出本群', 'Remove from group') }] },
      { label: T('成员名（改名时使用）', 'Member name (for rename)'), value: member.handle },
    ]);
    if (!choice) return;
    const operation = choice[0];
    if (operation === 'remove' && !(await ask(T(`移除 @${member.handle}？`, `Remove @${member.handle}?`), T('移除后不能继续 @ 此成员；群里已有消息和用量记录保留。', "You won't be able to @ this member anymore. Existing messages and usage records are kept."), [], { danger: true, confirmText: T('移除成员', 'Remove member') }))) return;
    await action(`/api/groups/instances/${operation}`, { groupId: id, agentId: member.id, handle: choice[1] });
    if (operation === 'remove' && active.current === id && channel === member.id) setChannel(member.baseAgentId);
    notify(operation === 'remove' ? T('已移除成员，历史消息保留。', 'Member removed. Past messages are kept.') : T('成员已改名，请使用新名字 @。', 'Member renamed. Use the new name to @ it.'));
  });

  const reset = (agentId?: string) =>
    safe(async () => {
      if (live.running) {
        notify(T('请先立即叫停，等待本轮结束后再重开会话。', 'Stop the current round and wait for it to end before resetting sessions.'));
        return;
      }
      const targetName = agentId ? agents.find((a) => a.id === agentId)?.handle || T('这个 AI', 'this AI') : T('全员', 'everyone');
      const choice = await ask(T(`重开「${targetName}」会话？`, `Reset session for ${targetName}?`), T(`个人会话清空，群聊历史消息保留。本群现在到 #${latestSeq}。`, `Clears the AI's own session; group chat history is kept. This group is at #${latestSeq}.`), [startSeqField()], { confirmText: T('重开会话', 'Reset session') });
      if (!choice) return;
      const start = readStartSeq(choice[0]);
      await action('/api/groups/reset-agent', { groupId: gid, agentId: agentId || 'all', startSeq: start });
      notify(T(`已重开${targetName}会话${start ? `，下次从 #${start} 开始读` : ''}`, `Session reset for ${targetName}${start ? `. Next reply reads from #${start}` : ''}`));
    });

  const undoNotion = (msgId: string) =>
    safe(async () => {
      if (!(await ask(T('撤回 Notion 写入？', 'Undo Notion write?'), T('将恢复写入前备份正文；若是新建页面则移入回收站。', 'Restores the page body backed up before the write. A newly created page is moved to trash.')))) return;
      const r = await action('/api/notion/undo', { groupId: gid, msgId });
      if (r.needForce && (await ask(T('远端页面已有后续修改', 'The page has been edited since'), T('继续撤回会覆盖后来修改的内容，是否仍然强制撤回？', 'Undoing now overwrites those later edits. Force undo anyway?'), [], { danger: true }))) {
        const r2 = await action('/api/notion/undo', { groupId: gid, msgId, force: true });
        notify(r2.ok ? T('已撤回 Notion 写入', 'Notion write undone') : r2.error || T('部分写入未撤回', 'Some writes were not undone'));
      } else if (!r.needForce) {
        notify(r.ok ? T('已撤回 Notion 写入', 'Notion write undone') : r.error || T('部分写入未撤回', 'Some writes were not undone'));
      }
    });

  const createNewGroup = () =>
    safe(() => groupCreator.current.create({
      groups: bootref.current?.state.groups || [],
      request: (name: string) => api('/api/groups', { name }),
      busy: setCreatingGroup,
      activate: (r: Any) => {
        merge(r.group.id, r);
        focusNewGroup.current = r.group.id;
        setGid(r.group.id);
        setGroupMenuOpen(false);
        setFreeTalkOpen(false);
        setPanel('');
      },
    }));

  const renameGroup = (grp: Any) =>
    safe(async () => {
      const v = await ask(T('修改群聊名称', 'Rename group chat'), '', [{ label: T('名称', 'Name'), value: grp.name }]);
      if (v && v[0]?.trim()) {
        await api('/api/groups/rename', { groupId: grp.id, name: v[0].trim() });
        await load();
      }
    });

  const deleteGroup = (grp: Any) =>
    safe(async () => {
      if (
        await ask(
          T(`删除「${grp.name}」？`, `Delete "${grp.name}"?`),
          T('将永久删除该群的全部聊天记录，无法撤销。不会删除远端 Notion 页面。', "This permanently deletes the group's chat history and can't be undone. Notion pages are not deleted."),
          [],
          { danger: true, confirmText: T('确认删除', 'Delete') }
        )
      ) {
        await api('/api/groups/delete', { groupId: grp.id });
        await load();
      }
    });

  const jumpOwn = (direction: number) => {
    const rows = messages.filter(m => m.role === 'user');
    const focused = document.activeElement?.closest<HTMLElement>('article[id^="floor-"]');
    const focusedSeq = focused ? Number(focused.id.slice(6)) : null;
    const center = scroll.current ? scroll.current.getBoundingClientRect().top + scroll.current.clientHeight / 2 : 0;
    const candidates = rows.filter(m => focusedSeq !== null ? (direction < 0 ? m.seq < focusedSeq : m.seq > focusedSeq) : (() => {
      const rect = document.getElementById('floor-' + m.seq)?.getBoundingClientRect();
      return rect && (direction < 0 ? rect.top < center : rect.top > center);
    })());
    const target = direction < 0 ? candidates.at(-1) : candidates[0];
    if (target) jump(target.seq);
    else notify(direction < 0 ? T('前面没有你的消息了', 'No earlier messages from you') : T('后面没有你的消息了', 'No later messages from you'));
  };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || dialog || document.querySelector('[role="dialog"]')) return;
      // Ctrl+Alt avoids browser Cmd/Ctrl+K/F and macOS text navigation shortcuts.
      if (!event.ctrlKey || !event.altKey || event.metaKey || event.shiftKey) return;
      if (event.code === 'KeyF') {
        event.preventDefault();
        setPanel('search');
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.drawer input[data-drawer-autofocus]')?.focus());
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        if (panel || (event.target as HTMLElement)?.closest('input, textarea, [contenteditable="true"]')) return;
        event.preventDefault();
        jumpOwn(event.key === 'ArrowUp' ? -1 : 1);
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [gid, messages, panel, dialog]);

  const overrides = buildModelEffortOverrides(agents, agent?.id, model, efforts, legacyEffort, read);
  const quickModel = (a: Any) => `${shortModel(overrides.modelOverrides[a.id])} · ${shortEffort(overrides.effortOverrides[a.id])}`;
  const quickTitle = (a: Any) => T(`@${a.handle} · ${overrides.modelOverrides[a.id]} · ${overrides.effortOverrides[a.id] || '自动'}（下次发送）`, `@${a.handle} · ${overrides.modelOverrides[a.id]} · ${overrides.effortOverrides[a.id] || 'auto'} (next send)`);
  // 快捷 @ 悬停即显：模型全名 + 档位（下次发送用的）
  const QuickTip = ({ a }: Any) => (
    <span className="at-tip" role="tooltip">
      <b>@{a.handle}</b>
      <span>{overrides.modelOverrides[a.id] || T('默认模型', 'Default model')}</span>
      <span>{T('档位', 'Effort')} {shortEffort(overrides.effortOverrides[a.id])}</span>
    </span>
  );
  const selectedMessages = messages.filter(m => selected[gid + ':' + m.seq]);
  const longMessages = messages.filter(isLongReply);
  const allCollapsed = longMessages.length > 0 && longMessages.every(m => collapsed[gid + ':' + m.seq]);
  const exportChat = (selectionOnly: boolean) => {
    const rows = selectionOnly ? selectedMessages : messages;
    if (!rows.length) return;
    downloadMarkdown(g.name + (selectionOnly ? T('-所选楼层', '-selected') : T('-全部楼层', '-all')), exportMarkdown(g, rows, agents));
  };

  if (!boot || !g) {
    return (
      <div className="loading">
        <span className="brand-mark">✳</span>
        <h2>{T('把想法，放在一起。', 'Bring your ideas together.')}</h2>
        <p>{toast || T('正在连接本机多 AI 协同工作台…', 'Connecting to your local Multi-AI workspace…')}</p>
        <button type="button" className="btn btn-primary" onClick={() => safe(load)}>
          {T('重新连接', 'Reconnect')}
        </button>
      </div>
    );
  }

  const allModels = agent?.models || [];
  const filteredGroups = (boot.state.groups || []).filter((x: Any) =>
    x.name.toLowerCase().includes(groupQuery.toLowerCase())
  ).sort((a: Any, b: Any) => (Date.parse(groupActivity(b)) || 0) - (Date.parse(groupActivity(a)) || 0));

  // 没装、没登录、没填密钥的通道在菜单里灰掉，副标题写原因；选了就弹出怎么接（演示模式不管）
  const readyLabel = (a: Any, kind: string) => {
    const st = channelStatus(a, boot.cliStatuses);
    return demoMode || st.ok ? { sublabel: kind } : { sublabel: st.text, muted: true };
  };
  const pickChannel = (value: string) => {
    setChannel(value);
    const a = agents.find((x: Any) => x.id === value);
    if (a && !demoMode && !channelStatus(a, boot.cliStatuses).ok) setSetupFor(a);
  };
  const noChannelReady = !demoMode && !anyChannelReady(baseAgents, boot.cliStatuses);
  const channelOptions = [
    ...agents
      .filter((a: Any) => a.type !== 'custom-api')
      .map((a: Any) => ({
        value: a.id,
        label: a.handle,
        ...readyLabel(a, 'CLI'),
        color: a.color,
        group: T('常用通道', 'Common channels'),
      })),
    ...agents
      .filter((a: Any) => a.type === 'custom-api')
      .sort((a: Any, b: Any) => Number(b.handle === 'ChatGPT-API') - Number(a.handle === 'ChatGPT-API'))
      .map((a: Any) => ({
        value: a.id,
        label: a.handle,
        ...readyLabel(a, 'API'),
        color: a.color,
        group: T('更多 API 通道', 'More API channels'),
      })),
  ];

  const referencedMsg = reply[gid] ? messages.find((m: Any) => m.seq === reply[gid]) : null;
  const presets: Any[] = boot.state.promptPresets || [];
  const runAgent = agents.find((a: Any) => a.id === Object.keys(live.activity || {})[0]);
  const closePopovers = () => {
    setGroupMenuOpen(false);
    setFreeTalkOpen(false);
    setMoreOpen(false);
  };
  const togglePanel = (k: string) => {
    closePopovers();
    setPanel(panel === k ? '' : k);
  };
  const quickBadge = (a: Any) => (a.baseAgentId ? String(a.shortLabel || a.handle).slice(-2) : a.handle.includes('-') ? a.handle.split('-').pop().slice(0, 3) : '');

  return (
    <MotionConfig reducedMotion="user">
      {demoOnly && (
        <a className="demo-only-bar" href="https://github.com/czynk5tcn2-afk/Tsibec-qunliao" target="_blank" rel="noopener">
          <span className="demo-only-long">{T('这是在线演示，内容都是示例，不会发给任何 AI。', 'This is an online demo with sample content. Nothing is sent to any AI.')}</span><span className="demo-only-short">{T('在线演示，内容是示例。', 'Demo with sample content.')}</span><b>{T('想自己用，去 GitHub 下载', 'Get your own on GitHub')}</b>
        </a>
      )}
      <div className="app">
        {/* 左侧栏专用于预设提示词；群管理在顶栏群名入口 */}
        {sidebar && (
          <aside className="sidebar">
            <div className="sidebar-section-head">
              <h3>{T('预设提示词', 'Saved prompts')} <small>{presets.length}</small></h3>
              <button
                type="button"
                className="btn btn-secondary btn-sm icon-only round"
                aria-label={T('新增预设提示词', 'New saved prompt')}
                title={T('新增预设提示词', 'New saved prompt')}
                onClick={() =>
                  safe(async () => {
                    const v = await ask(T('新增预设提示词', 'New saved prompt'), T('点击「使用」会追加到当前输入框末尾，不会自动发送；点击标题可展开/收起详情。', 'Use adds it to the end of the input box without sending. Click a title to expand or collapse it.'), [
                      { label: T('标题', 'Title') },
                      { label: T('提示词内容', 'Prompt'), multiline: true },
                    ]);
                    if (v && v[0]?.trim()) {
                      await api('/api/prompt-presets/save', { title: v[0].trim(), content: v[1] || '' });
                      await load();
                    }
                  })
                }
              >
                <Icon name="plus" size={14} />
              </button>
            </div>

            <div className="sidebar-preset-list">
              {!presets.length && <p className="muted-note">{T('还没有预设提示词，点右上角的加号保存常用内容。', 'No saved prompts yet. Click + at the top right to save text you use often.')}</p>}
              {presets.map((p: Any) => (
                <div className={'preset-card' + (expandedPresets[p.id] ? ' is-open' : '')} key={p.id}>
                  <div className="preset-row">
                    <button
                      type="button"
                      className="preset-main"
                      aria-label={T(`预设「${p.title}」详情`, `Prompt details: ${p.title}`)}
                      aria-expanded={!!expandedPresets[p.id]}
                      aria-controls={`preset-content-${p.id}`}
                      onClick={() => setExpandedPresets((current) => ({ ...current, [p.id]: !current[p.id] }))}
                    >
                      <span className="preset-title">{p.title}</span>
                    </button>
                    <button
                      type="button"
                      className="preset-use"
                      aria-label={T(`使用预设「${p.title}」`, `Use prompt: ${p.title}`)}
                      onClick={() => {
                        saveDraft(draftKey(gid), draft + (draft ? '\n' : '') + p.content);
                        input.current?.focus();
                      }}
                    >
                      {T('使用', 'Use')}
                    </button>
                  </div>
                  <div id={`preset-content-${p.id}`} className="preset-content" hidden={!expandedPresets[p.id]}>
                    {p.content || T('暂无内容', 'No content')}
                  </div>
                  {expandedPresets[p.id] && (
                    <div className="preset-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        aria-label={T(`编辑预设「${p.title}」`, `Edit prompt: ${p.title}`)}
                        onClick={() =>
                          safe(async () => {
                            const v = await ask(T('编辑预设提示词', 'Edit saved prompt'), '', [
                              { label: T('标题', 'Title'), value: p.title },
                              { label: T('内容', 'Content'), value: p.content, multiline: true },
                            ]);
                            if (v && v[0]?.trim()) {
                              await api('/api/prompt-presets/save', { id: p.id, title: v[0].trim(), content: v[1] });
                              await load();
                            }
                          })
                        }
                      >
                        {T('编辑', 'Edit')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs danger-text"
                        aria-label={T(`删除预设「${p.title}」`, `Delete prompt: ${p.title}`)}
                        onClick={() =>
                          safe(async () => {
                            if (await ask(T(`删除预设「${p.title}」？`, `Delete prompt "${p.title}"?`))) {
                              await api('/api/prompt-presets/delete', { id: p.id });
                              await load();
                            }
                          })
                        }
                      >
                        {T('删除', 'Delete')}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="sidebar-bottom">
              <button type="button" className="btn btn-secondary w-full justify-center" onClick={() => reset()}>
                <Icon name="refresh" size={14} />
                {T('全员重开会话', 'Reset all sessions')}
              </button>
            </div>
          </aside>
        )}

        <div className="stage">
          {/* 顶栏：群名、模型、档位、阅读与面板入口 */}
          <header className="top-header">
            <div className="header-left" ref={groupMenuRef}>
              <button
                type="button"
                className={`btn btn-ghost btn-sm icon-only ${sidebar ? 'active' : ''}`}
                aria-label={T('切换左侧预设提示词栏', 'Toggle saved prompts sidebar')}
                title={T('收起/展开提示词栏', 'Show or hide saved prompts')}
                onClick={() => setSidebar(!sidebar)}
              >
                <Icon name="sidebar" size={16} />
              </button>

              <div className="group-switcher">
                <button
                  type="button"
                  ref={groupTriggerRef}
                  className={`group-trigger ${groupMenuOpen ? 'is-open' : ''}`}
                  title={T('切换或管理群聊', 'Switch or manage group chats')}
                  onClick={() => setGroupMenuOpen(!groupMenuOpen)}
                  aria-expanded={groupMenuOpen}
                  aria-haspopup="dialog"
                >
                  <span className="group-title-text">{g.name}</span>
                  <span className="floor-count-pill">{T(`${messages.length} 楼`, `${messages.length} msg${messages.length === 1 ? '' : 's'}`)}</span>
                  {demoMode && <em className="demo-badge">{T('安全演示', 'Safe demo')}</em>}
                  <Icon name="chevronDown" size={14} />
                </button>

                {groupMenuOpen && (
                  <div className="ui-popover group-popover" role="dialog" aria-label={T('切换或管理群聊', 'Switch or manage group chats')}>
                    <div className="row justify-between mb-2">
                      <b className="text-xs">{T('切换或管理对话', 'Switch or manage chats')}</b>
                      <button type="button" className="btn btn-primary btn-xs" disabled={creatingGroup} onClick={createNewGroup}>
                        <Icon name="plus" size={12} />
                        {T('新建群聊', 'New group chat')}
                      </button>
                    </div>
                    <div className="search-input-box compact mb-2">
                      <Icon name="search" size={13} />
                      <input
                        autoFocus
                        aria-label={T('搜索群聊名称', 'Search group chats')}
                        placeholder={T('搜索群聊名称…', 'Search group chats…')}
                        value={groupQuery}
                        onChange={(e) => setGroupQuery(e.target.value)}
                      />
                    </div>
                    <div className="group-popover-list">
                      {filteredGroups.map((x: Any) => {
                        const isCurrent = x.id === gid;
                        const lastAt = groupActivity(x);
                        return (
                          <div key={x.id} className={`group-pop-item ${isCurrent ? 'selected' : ''}`}>
                            <button
                              type="button"
                              className="group-pop-select"
                              onClick={() => {
                                setGid(x.id);
                                setGroupMenuOpen(false);
                                groupTriggerRef.current?.focus();
                              }}
                            >
                              <span className="group-pop-name">{x.name}</span>
                              <small>
                                {T(`${x.messages?.length || 0} 楼`, `${x.messages?.length || 0} msg${(x.messages?.length || 0) === 1 ? '' : 's'}`)}
                                {lastAt ? T('，', ', ') + formatTime(lastAt, true) : ''}
                              </small>
                            </button>
                            <div className="group-pop-actions">
                              <button type="button" className="btn btn-ghost btn-xs" onClick={() => renameGroup(x)}>
                                {T('改名', 'Rename')}
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-xs danger-text"
                                onClick={() => deleteGroup(x)}
                              >
                                {T('删除', 'Delete')}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
              <button type="button" className="btn btn-ghost btn-sm icon-only" aria-label="新建群聊" {...(isEn ? { 'aria-label': 'New group chat' } : {})} title={T('新建群聊：第一条消息会自动当群名', 'New group chat: the first message becomes its name')} disabled={creatingGroup} onClick={createNewGroup}>
                <Icon name="plus" size={16} />
              </button>
            </div>

            <div className="model-control">
              <SelectMenu
                ariaLabel={T('模型版本', 'Model')}
                title={T('切换模型版本', 'Switch model')}
                searchable
                allowCustom
                searchPlaceholder={T(`搜索模型，输入新 ID 会加入目录…`, 'Search models, or type a new ID to add it…')}
                value={model}
                onChange={(nextModel) => safe(async () => {
                  const target = agent;
                  if (!target.models.includes(nextModel)) {
                    const baseId = target.baseAgentId || target.id;
                    const result = await api('/api/agents/batch-update', { updates: [{ id: baseId, models: [...target.models, nextModel], expectedModels: target.models }] });
                    const saved = result.agents.find((item: Any) => item.id === baseId);
                    modelsUpdated({ agentId: baseId, models: saved.models, modelEfforts: saved.modelEfforts, discovery: saved.modelDiscovery });
                  }
                  try { write('pick:' + target.id, nextModel); } catch { notify(T('模型选择暂时只在本页保留。', 'Model choice is saved for this page only.')); }
                  if (active.current === gid && activeChannel.current === target.id) setModel(nextModel);
                })}
                prefix={
                  <span className="model-channel-tag">
                    <span className="dot" style={{ background: whoColor(agent) }} />
                    <span>{agent?.handle}</span>
                  </span>
                }
                foldGroup={T('更早的型号', 'Older models')}
                options={(() => {
                  const { recent, older } = splitModels(allModels, [agent?.defaultModel, model], agent?.baseAgentId || agent?.id);
                  const item = (m: string, group?: string) => ({ value: m, label: m, group, sublabel: m === agent?.defaultModel ? T('默认', 'Default') : undefined });
                  return [...recent.map((m) => item(m)), ...older.map((m) => item(m, T('更早的型号', 'Older models')))];
                })()}
              />

              <Segmented
                ariaLabel={T('推理档位', 'Reasoning effort')}
                value={resolveEffort(agent, model, efforts, legacyEffort) || ''}
                onChange={(value) => setEfforts((current: Any) => ({
                  ...current, [effortKey(agent?.id, model)]: value,
                }))}
                options={['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map((x) => {
                  const supported = supportedEfforts(agent, model).includes(x);
                  return {
                    value: x,
                    label: shortEffort(x),
                    disabled: !supported,
                    title: supported ? T(`推理档位：${shortEffort(x)}`, `Effort: ${shortEffort(x)}`) : T(`${model} 当前通道不支持「${shortEffort(x)}」档`, `${model} doesn't support ${shortEffort(x)} effort on this channel`),
                  };
                })}
              />
            </div>

            <span className="header-grow" />

            <nav className="header-nav" aria-label={T('阅读与面板', 'Reading and panels')}>
              <button type="button" className="btn btn-ghost btn-sm icon-only" aria-label={T('上一条我的消息', 'My previous message')} title={T('上一条我的消息（输入框外按 Ctrl+Alt+↑）', 'My previous message (Ctrl+Alt+↑ outside the input)')} onMouseDown={event => event.preventDefault()} onClick={() => jumpOwn(-1)}>
                <Icon name="arrowUp" size={16} />
              </button>
              <button type="button" className="btn btn-ghost btn-sm icon-only" aria-label={T('下一条我的消息', 'My next message')} title={T('下一条我的消息（输入框外按 Ctrl+Alt+↓）', 'My next message (Ctrl+Alt+↓ outside the input)')} onMouseDown={event => event.preventDefault()} onClick={() => jumpOwn(1)}>
                <Icon name="arrowDown" size={16} />
              </button>
              <button type="button" aria-label={T('搜索', 'Search')} title={T('搜索本群（Ctrl+Alt+F）', 'Search this group (Ctrl+Alt+F)')} aria-pressed={panel === 'search'} className={`btn btn-ghost btn-sm icon-only ${panel === 'search' ? 'active' : ''}`} onClick={() => togglePanel('search')}>
                <Icon name="search" size={16} />
              </button>
              <span className="nav-sep" />
              <button type="button" aria-label={T('上下文', 'Context')} aria-pressed={panel === 'context'} className={`btn btn-ghost btn-sm nav-pill ${panel === 'context' ? 'active' : ''}`} onClick={() => togglePanel('context')}>
                <Icon name="layers" size={15} />
                <span>{T('上下文', 'Context')}</span>
              </button>
              <span className="nav-sep" />
              <button type="button" className={`btn btn-ghost btn-sm icon-only ${game.win ? 'active' : ''}`} aria-label={T('游戏小窗', 'Mini window')} onClick={game.open} aria-pressed={!!game.win} title={T('游戏小窗：需要主标签保持打开，不保证覆盖独占全屏游戏', 'Mini window: keep the main tab open. May not show over exclusive fullscreen games.')}>
                <Icon name="pip" size={16} />
              </button>
              <button type="button" aria-label={T('设置', 'Settings')} title={T('设置', 'Settings')} aria-pressed={panel === 'settings'} className={`btn btn-ghost btn-sm icon-only ${panel === 'settings' ? 'active' : ''}`} onClick={() => togglePanel('settings')}>
                <Icon name="sliders" size={16} />
              </button>
              <SelectMenu
                ariaLabel={T('主题模式', 'Theme')}
                title={T('主题：跟随系统、日间或夜间', 'Theme: system, light or dark')}
                className="icon-select"
                value={themeMode}
                onChange={(value) => setThemeMode(value as 'system' | 'light' | 'dark')}
                align="right"
                prefix={<Icon name={resolvedTheme === 'dark' ? 'moon' : 'sun'} size={16} />}
                options={[
                  { value: 'system', label: T('跟随系统', 'System'), sublabel: T(`当前${resolvedTheme === 'dark' ? '夜间' : '日间'}`, `Now ${resolvedTheme === 'dark' ? 'dark' : 'light'}`) },
                  { value: 'light', label: T('日间', 'Light') },
                  { value: 'dark', label: T('夜间', 'Dark') },
                ]}
              />
              <div className="more-menu" ref={moreRef}>
                <button
                  type="button"
                  ref={moreTriggerRef}
                  className={`btn btn-ghost btn-sm icon-only ${moreOpen ? 'active' : ''}`}
                  aria-label={T('更多', 'More')}
                  title={T('更多：折叠长回复、导出、选择楼层、批量隐身', 'More: collapse long replies, export, select messages, bulk hide')}
                  aria-haspopup="menu"
                  aria-expanded={moreOpen}
                  onClick={() => setMoreOpen(!moreOpen)}
                >
                  <Icon name="more" size={16} />
                </button>
                {moreOpen && (
                  <div className="ui-popover more-popover" role="menu" aria-label={T('消息阅读与导出', 'Reading and export')}>
                    <button
                      type="button"
                      role="menuitem"
                      className="ui-select-option"
                      disabled={!longMessages.length}
                      onClick={() => {
                        setCollapsed(current => ({ ...current, ...Object.fromEntries(longMessages.map(m => [gid + ':' + m.seq, !allCollapsed])) }));
                        setMoreOpen(false);
                      }}
                    >
                      {allCollapsed ? T('展开全部长回复', 'Expand all long replies') : T('折叠全部长回复', 'Collapse all long replies')}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="ui-select-option"
                      disabled={!messages.length}
                      onClick={() => {
                        exportChat(false);
                        setMoreOpen(false);
                      }}
                    >
                      {T('导出本群 MD', 'Export group as MD')}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="ui-select-option"
                      onClick={() => {
                        setSelecting(!selecting);
                        setMoreOpen(false);
                      }}
                    >
                      {selecting ? T('结束选择楼层', 'Done selecting') : T('选择楼层导出', 'Select messages to export')}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="ui-select-option"
                      disabled={!messages.length}
                      onClick={() => {
                        setMoreOpen(false);
                        hideRange();
                      }}
                    >
                      {T('一段楼层对 AI 隐身…', 'Hide messages from AI…')}
                    </button>
                  </div>
                )}
              </div>
            </nav>
          </header>

          <div className="workspace">
            {/* 中间主对话区 */}
            <main className="chat-main">
              {selecting && (
                <div className="select-bar" role="toolbar" aria-label={T('选择楼层导出', 'Select messages to export')}>
                  <b>{T(`已选 ${selectedMessages.length} 楼`, `${selectedMessages.length} selected`)}</b>
                  <button type="button" className="btn btn-primary btn-xs" disabled={!selectedMessages.length} onClick={() => exportChat(true)}>{T('导出所选', 'Export selected')}</button>
                  <button type="button" className="btn btn-ghost btn-xs" onClick={() => setSelected(current => ({ ...current, ...Object.fromEntries(messages.map(m => [gid + ':' + m.seq, false])) }))}>{T('清空', 'Clear')}</button>
                  <button type="button" className="btn btn-ghost btn-xs" onClick={() => setSelecting(false)}>{T('结束', 'Done')}</button>
                </div>
              )}
              <div
                className="scroll"
                ref={scroll}
                onScroll={() => {
                  const s = scroll.current!;
                  near.current = s.scrollHeight - s.scrollTop - s.clientHeight < 100;
                  if (near.current) setNewBelow(false);
                }}
              >
                <div className="thread">
                  {!messages.length && noChannelReady && (
                    <div className="setup-wrap">
                      <h1>{T('先接上一个 AI', 'Connect an AI first')}</h1>
                      <p>{T('群聊直接用你电脑上已经登录的 AI 工具。下面接好任意一个，就能在输入框里 @ 它。', 'Group chat uses the AI tools already signed in on your computer. Connect any one below, then @ it in the input box.')}</p>
                      <SetupGuide agents={baseAgents} cli={boot.cliStatuses} recheck={recheck} onOpenSettings={() => { closePopovers(); setPanel('settings'); }} />
                    </div>
                  )}
                  {!messages.length && !noChannelReady && (
                    <div className="empty-state">
                      <span className="brand-mark">✳</span>
                      <h1>{T('从一个想法开始', 'Start with an idea')}</h1>
                      <p>
                        {T(<>在输入框左下角选默认回答的 AI，或点右下角的头像 <code>@</code> 几位，让他们按顺序接力。<br />每位 AI 有自己的会话，只补读还没读过的楼层。</>, <>Pick a default AI at the bottom left of the input, or tap avatars at the bottom right to <code>@</code> a few and they reply in turn.<br />Each AI has its own session and only catches up on messages it hasn't read.</>)}
                      </p>
                    </div>
                  )}

                  {messages.map((m: Any) => (
                    <Message
                      key={gid + ':' + (m.id || m.seq)}
                      m={m}
                      collapsed={!!collapsed[gid + ':' + m.seq]}
                      onCollapse={() => setCollapsed(current => ({ ...current, [gid + ':' + m.seq]: !current[gid + ':' + m.seq] }))}
                      selecting={selecting}
                      selected={!!selected[gid + ':' + m.seq]}
                      onSelect={() => setSelected(current => ({ ...current, [gid + ':' + m.seq]: !current[gid + ':' + m.seq] }))}
                      agents={agents}
                      cursors={agents.filter((a: Any) => g.agentStates?.[a.id]?.lastReadSeq === m.seq)}
                      total={cumulativeCost(g, m)}
                      onReply={() => {
                        setReply({ ...reply, [gid]: m.seq });
                        input.current?.focus();
                      }}
                      onJump={jump}
                      onHide={() => safe(() => action('/api/messages/toggle-ignore', { groupId: gid, seq: m.seq }))}
                      onReset={() => reset(m.agentId)}
                      onUndo={() => undoNotion(m.id)}
                    />
                  ))}

                  {/* Notion 写入审批卡 */}
                  {(live.approvals || live.notionApprovals || []).map((a: Any) => (
                    <div className={'approval-card ' + (a.danger ? 'is-danger' : '')} key={a.id}>
                      <div className="row justify-between wrap gap-2">
                        <div className="row gap-2">
                          <span className={`status-pill ${a.danger ? 'danger' : 'warn'}`}>
                            {a.danger ? T('整页覆盖审批', 'Full-page overwrite approval') : T('Notion 写入审批', 'Notion write approval')}
                          </span>
                          <b>
                            {a.agentHandle} {T('请求', 'requests')} {a.label}
                          </b>
                        </div>
                        {a.url && (
                          <a href={a.url} target="_blank" rel="noreferrer" className="btn btn-ghost btn-xs">
                            <span>{T('打开目标页面', 'Open page')}</span>
                            <Icon name="external" size={12} />
                          </a>
                        )}
                      </div>
                      <p className="muted-note">
                        {a.title} · {a.undoNote}
                        {a.danger ? T('（注意：整页正文将被覆盖）', ' (Note: the whole page body will be overwritten)') : ''}
                      </p>
                      <pre className="approval-preview">
                        {a.edits
                          ? a.edits
                              .map((e: Any) => T('删除：', 'Delete: ') + e.old_str + T('\n替换为：', '\nReplace with: ') + (e.new_str || T('（删除）', '(delete)')))
                              .join('\n\n')
                          : a.preview || a.markdown}
                      </pre>
                      <div className="row justify-between items-center pt-1">
                        <small>{T('一直等你确认，不会自动超时拒绝', 'Waits for you. Never auto-declines.')}</small>
                        <div className="row gap-2">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => safe(() => action('/api/notion/approval', { id: a.id, approve: false }))}
                          >
                            {T('拒绝', 'Decline')}
                          </button>
                          <button
                            type="button"
                            className={`btn ${a.danger ? 'btn-danger' : 'btn-primary'} btn-sm`}
                            onClick={() => safe(() => action('/api/notion/approval', { id: a.id, approve: true }))}
                          >
                            {T('允许写入', 'Allow write')}
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}

                  <LivePublicProgress live={live} />
                  {live.running && <Runtime live={live} agents={agents} />}
                </div>
              </div>

              {/* 底部输入区 */}
              <div className="composer-wrap">
                {newBelow && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm latest-pill"
                    onClick={() => {
                      scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'smooth' });
                      near.current = true;
                      setNewBelow(false);
                    }}
                  >
                    <span>{T('有新消息，回到最新', 'New messages. Jump to latest')}</span>
                    <Icon name="arrowDown" size={13} />
                  </button>
                )}

                {live.storageError && <div className="offline-banner" role="alert">{live.storageError}</div>}
                {offline && (
                  <div className="offline-banner">
                    <span>{T('服务已断开，正在自动重连… 未自动叫停任何后台任务。', 'Disconnected. Reconnecting… No background tasks were stopped.')}</span>
                  </div>
                )}

                {live.running && (
                  <div className="runbar" style={{ '--who': runAgent ? whoColor(runAgent) : 'var(--accent)' } as React.CSSProperties}>
                    <b>
                      {runAgent && live.mode !== 'free' && !(live.relayTotal > 1) ? runAgent.handle + ' ' : ''}
                      {live.mode === 'free'
                        ? T(`自由讨论，第 ${live.round || 1} 轮`, `Free talk, round ${live.round || 1}`)
                        : live.relayTotal > 1
                          ? T(`顺序接力 ${(live.relayDone || 0) + 1}/${live.relayTotal}`, `Relay ${(live.relayDone || 0) + 1}/${live.relayTotal}`)
                          : T('正在回复', 'Replying')}
                    </b>
                    {live.stopping && <span className="runbar-note">{T('本轮结束后停止', 'Stopping after this round')}</span>}
                    {(live.mode === 'free' || live.relayTotal > 1) && (
                      <button
                        type="button"
                        className="runbar-btn"
                        onClick={() => stopRun(false)}
                      >
                        {live.mode === 'free' ? T('这轮说完就停', 'Stop after this round') : T('停止接力', 'Stop relay')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="runbar-btn stop"
                      onClick={() => stopRun(true)}
                    >
                      {T('立即叫停', 'Stop now')}
                    </button>
                  </div>
                )}

                {/* 输入框主体卡片 */}
                <div className={'composer' + (dragging ? ' is-dragging' : '')}
                  onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = sending ? 'none' : 'copy'; setDragging(!sending); } }}
                  onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
                  onDrop={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(false); attachmentPicker.current?.addFiles(Array.from(event.dataTransfer.files)); } }}>
                  <InputHeightGrip storageKey="composer" />
                  {dragging && <div className="drop-hint">{T('松开以添加 Markdown 附件（最多 5 个）', 'Drop to attach Markdown files (up to 5)')}</div>}
                  {reply[gid] && (
                    <div className="reference-bar">
                      <div className="reference-info">
                        <span className="floor-badge">{T('回复', 'Reply to')} #{reply[gid]}</span>
                        <span className="reference-snippet">
                          {referencedMsg?.content?.slice(0, 90) || T(`引用第 #${reply[gid]} 楼内容`, `Quoting message #${reply[gid]}`)}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs icon-only"
                        aria-label={T('取消引用', 'Cancel quote')}
                        title={T('取消引用', 'Cancel quote')}
                        onClick={() => setReply({ ...reply, [gid]: undefined })}
                      >
                        <Icon name="close" size={13} />
                      </button>
                    </div>
                  )}

                  {queue.items.length > 0 && (
                    <div className={'queue-bar' + (queue.paused ? ' is-paused' : '')} role="region" aria-label={T('排队待发', 'Queued messages')}>
                      <div className="queue-head">
                        <span className="queue-title">
                          {T(`排队 ${queue.items.length} 条`, `${queue.items.length} queued`)}
                          <span className="queue-state">
                            {queue.paused ? T(`· ${queue.paused}，暂停自动发送`, `· ${queue.paused}, auto-send paused`) : live.running ? T('· 这轮结束后按顺序发出', '· sends in order after this round') : T('· 即将发出', '· sending soon')}
                          </span>
                        </span>
                        {queue.paused && (
                          <button type="button" className="btn btn-xs queue-resume" onClick={() => saveQueues((q: Any) => pauseQueue(q, gid, ''))}>
                            {T('继续', 'Resume')}
                          </button>
                        )}
                      </div>
                      <ol className="queue-list">
                        {queue.items.map((item: Any, index: number) => (
                          <li key={item.id} className="queue-item">
                            <span className="queue-num">{index + 1}</span>
                            <button type="button" className="queue-text" title={T('拉回输入框修改', 'Pull back to edit')} onClick={() => pullBack(item)}>
                              {item.text.trim() || T(`（${item.payload.attachments?.length || 0} 个附件）`, `(${item.payload.attachments?.length || 0} attachment${(item.payload.attachments?.length || 0) === 1 ? '' : 's'})`)}
                            </button>
                            <span className="queue-who">{item.label}</span>
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs icon-only"
                              aria-label={T('删除这条排队', 'Remove from queue')}
                              title={T('删除这条排队', 'Remove from queue')}
                              onClick={() => saveQueues((q: Any) => removeQueued(q, gid, item.id))}
                            >
                              <Icon name="close" size={13} />
                            </button>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}

                  <MentionInput
                    key={gid}
                    ariaLabel={T('聊天草稿', 'Message draft')}
                    ref={input}
                    value={draft}
                    onChange={(value) => saveDraft(draftKey(gid), value)}
                    agents={agents}
                    onSend={send}
                    onQueue={queueMessage}
                    placeholder={
                      live.running
                        ? T('讨论进行中，Enter 插话，⌘+Enter 排队到这轮结束后…', 'Discussion in progress. Enter to cut in, ⌘+Enter to queue for after this round…')
                        : T('写下你的想法，@ 多位 AI 按顺序接力…', 'Share an idea. @ several AIs to reply in turn…')
                    }
                  />
                  {attachmentError && <p className="muted-note" role="alert">{attachmentError}</p>}
                  <ChatAttachmentPicker ref={attachmentPicker} hideButton contextKey={gid} attachments={attachments} onChange={saveAttachments} notify={notify} disabled={sending} />

                  {/* 输入框底栏：通道、自由讨论、附件｜快捷 @、发送 */}
                  <div className="composer-footer">
                    <SelectMenu
                      ariaLabel={T('选择公司通道', 'Choose channel')}
                      title={T('没 @ 时由它回答（按群记住）', 'Replies when no one is @-mentioned (saved per group)')}
                      className="channel-select"
                      direction="up"
                      value={channel}
                      onChange={pickChannel}
                      options={channelOptions}
                    />

                    {/* 自由讨论开关 + 就地弹出规则卡片 */}
                    <div className="freetalk-control" ref={freeTalkRef}>
                      <Switch
                        ariaLabel={T('自由讨论', 'Free talk')}
                        checked={g.freeTalk?.enabled || false}
                        onChange={(checked) =>
                          safe(() => action('/api/groups/freetalk', { groupId: gid, enabled: checked }))
                        }
                        label={T('自由讨论', 'Free talk')}
                      />
                      <button
                        type="button"
                        ref={freeTalkTriggerRef}
                        aria-label={T('自由讨论设置', 'Free talk settings')}
                        aria-expanded={freeTalkOpen}
                        aria-haspopup="dialog"
                        title={T(`自由讨论设置：${(g.freeTalk?.participants || []).length || 4} 人，API 预算 $${g.freeTalk?.costCap ?? 1}`, `Free talk settings: ${(g.freeTalk?.participants || []).length || 4} AIs, API budget $${g.freeTalk?.costCap ?? 1}`)}
                        className={`btn btn-ghost btn-xs icon-only freetalk-gear ${freeTalkOpen ? 'active' : ''}`}
                        onClick={() => setFreeTalkOpen(!freeTalkOpen)}
                      >
                        <Icon name="sliders" size={14} />
                      </button>

                      {freeTalkOpen && (
                        <div className="ui-popover freetalk-popover" role="dialog" aria-label={T('自由讨论规则设置', 'Free talk rules')}>
                          <div className="row justify-between mb-1">
                            <b>{T('自由讨论规则', 'Free talk rules')}</b>
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs icon-only"
                              autoFocus
                              aria-label={T('关闭自由讨论设置', 'Close free talk settings')}
                              onClick={() => {
                                setFreeTalkOpen(false);
                                freeTalkTriggerRef.current?.focus();
                              }}
                            >
                              <Icon name="close" size={13} />
                            </button>
                          </div>
                          <p className="muted-note mb-2">
                            {T('打开开关后发消息开始。全员跳过、说满次数或达到预算后，完成当前轮再停止。', 'Turn it on, then send a message to start. Once everyone passes, hits their turn limit or the budget runs out, it finishes the current round and stops.')}
                          </p>
                          <div className="freetalk-agent-list">
                            {agents.map((a: Any) => {
                              const checked = (g.freeTalk?.participants || []).includes(a.id);
                              return (
                                <div key={a.id} className="freetalk-agent-row">
                                  <Switch
                                    ariaLabel={T(`允许 ${a.handle} 自由讨论`, `Let ${a.handle} join free talk`)}
                                    checked={checked}
                                    onChange={(next) =>
                                      safe(() =>
                                        action('/api/groups/freetalk', {
                                          groupId: gid,
                                          participants: next
                                            ? [...(g.freeTalk?.participants || []), a.id]
                                            : (g.freeTalk?.participants || []).filter((x: string) => x !== a.id),
                                        })
                                      )
                                    }
                                    label={
                                      <span className="row gap-1.5">
                                        <span className="dot" style={{ background: whoColor(a) }} />
                                        <span>{a.handle}</span>
                                      </span>
                                    }
                                  />
                                  <label className="freetalk-limit-input">
                                    <small>{T('上限', 'Max')}</small>
                                    <input
                                      type="number"
                                      aria-label={T(`${a.handle} 发言上限`, `${a.handle} turn limit`)}
                                      min="1"
                                      max="100"
                                      defaultValue={g.freeTalk?.maxPerAgent?.[a.id] || 5}
                                      onBlur={(e) =>
                                        safe(() =>
                                          action('/api/groups/freetalk', {
                                            groupId: gid,
                                            maxPerAgent: {
                                              ...g.freeTalk?.maxPerAgent,
                                              [a.id]: Number(e.target.value),
                                            },
                                          })
                                        )
                                      }
                                    />
                                    <small>{T('次', 'turns')}</small>
                                  </label>
                                </div>
                              );
                            })}
                          </div>
                          <div className="freetalk-budget-row">
                            <span>{T('API 预算上限（美元，订阅不计入）', 'API budget (USD, subscriptions excluded)')}</span>
                            <input
                              type="number"
                              aria-label={T('自由讨论 API 预算上限（美元）', 'Free talk API budget (USD)')}
                              min="0"
                              step="0.1"
                              defaultValue={g.freeTalk?.costCap ?? 1}
                              onBlur={(e) =>
                                safe(() =>
                                  action('/api/groups/freetalk', {
                                    groupId: gid,
                                    costCap: Number(e.target.value),
                                  })
                                )
                              }
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      className="btn btn-ghost btn-sm icon-only"
                      aria-label={T('添加 Markdown 文件', 'Add Markdown file')}
                      title={T('添加 Markdown 文件：最多 5 个，单个 1 MiB，也可以直接拖进来', 'Add Markdown files: up to 5, 1 MiB each. You can also drag them in.')}
                      disabled={sending}
                      onClick={() => attachmentPicker.current?.open()}
                    >
                      <Icon name="clip" size={16} />
                    </button>

                    <span className="footer-grow" />

                    {/* 快捷 @：头像按钮，悬停看模型和档位 */}
                    <div className="quick-mentions" aria-label={T('快捷 @', 'Quick @')}>
                      {agents
                        .filter((a: Any) => !a.baseAgentId && ['ChatGPT', 'Claude', 'Gemini'].includes(a.handle))
                        .map((a: Any) => (
                          <button
                            key={a.id}
                            type="button"
                            className="at-btn"
                            style={{ '--who': whoColor(a) } as React.CSSProperties}
                            aria-label={quickTitle(a)}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => input.current?.insertMention(a)}
                          >
                            <Avatar handle={a.handle} />
                            {quickBadge(a) && <span className="at-badge">{quickBadge(a)}</span>}
                            <QuickTip a={a} />
                          </button>
                        ))}
                      {agents.filter((a: Any) => a.baseAgentId).map((a: Any) => (
                        <span className="instance-pill" key={a.id}>
                          <button
                            type="button"
                            className="at-btn"
                            style={{ '--who': whoColor(a) } as React.CSSProperties}
                            aria-label={quickTitle(a)}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => input.current?.insertMention(a)}
                          >
                            <Avatar handle={a.handle} />
                            <span className="at-badge">{quickBadge(a)}</span>
                            <QuickTip a={a} />
                          </button>
                          <button type="button" className="instance-more" aria-label={T(`管理 ${a.handle}`, `Manage ${a.handle}`)} title={T(`管理 ${a.handle}：改名或移出本群`, `Manage ${a.handle}: rename or remove from group`)} onClick={() => manageInstance(a)}>
                            <Icon name="more" size={12} />
                          </button>
                        </span>
                      ))}
                      <SelectMenu
                        ariaLabel={T('加一个 AI', 'Add an AI')}
                        title={T('加一个 AI：在本群开一个独立的新会话', 'Add an AI: opens a separate new session in this group')}
                        className="add-ai"
                        value=""
                        placeholder={creatingInstance ? '…' : '＋'}
                        direction="up"
                        align="right"
                        onChange={createInstance}
                        options={baseAgents.filter((a: Any) => ['ChatGPT', 'Claude', 'Gemini'].includes(a.handle)).map((a: Any) => ({ value: a.id, label: a.handle, sublabel: T('本群独立新会话', 'New separate session') }))}
                      />
                    </div>

                    {demoMode && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs demo-tick"
                        title={T('模拟新增回复（不调用 AI）', 'Simulate a new reply (no AI call)')}
                        onClick={() => safe(() => action('/demo/tick', { groupId: gid }))}
                      >
                        {T('模拟回复', 'Mock reply')}
                      </button>
                    )}

                    <button
                      type="button"
                      className="queue-btn"
                      title={live.running ? T('排队：这轮回复结束后再发（⌘+Enter）', 'Queue: send after this round (⌘+Enter)') : T('AI 回复时才能排队', 'You can queue only while AI is replying')}
                      disabled={!live.running || sending || offline || !!live.storageError || (!draft.trim() && !attachments.length)}
                      onClick={queueMessage}
                    >
                      {T('排队', 'Queue')}
                    </button>
                    <button
                      type="button"
                      className="send-btn"
                      aria-label={sending ? T('发送中', 'Sending') : T('发送', 'Send')}
                      title={T('发送（Enter）；Shift+Enter 换行', 'Send (Enter). Shift+Enter for a new line')}
                      disabled={sending || offline || !!live.storageError || (!draft.trim() && !attachments.length)}
                      onClick={send}
                    >
                      <Icon name="send" size={17} />
                    </button>
                  </div>
                </div>
              </div>
            </main>

            {/* 右侧按需滑出抽屉（搜索、上下文） */}
            {panel && panel !== 'settings' && (
              <motion.aside
                key="drawer"
                className="drawer"
                initial={{ opacity: 0, x: 16 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.16 }}
              >
                <div className="drawer-head">
                  <h2>
                    {
                      {
                        search: T('群内搜索', 'Search group'),
                        context: T('上下文与会话', 'Context and sessions'),
                      }[panel]
                    }
                  </h2>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm icon-only"
                    aria-label={T('关闭面板', 'Close panel')}
                    onClick={() => setPanel('')}
                  >
                    <Icon name="close" size={16} />
                  </button>
                </div>

                <div className="drawer-body">
                  {panel === 'search' && (
                    <SearchDrawer
                      messages={messages}
                      agents={agents}
                      query={query}
                      setQuery={setQuery}
                      filter={filter}
                      setFilter={setFilter}
                      jump={jump}
                    />
                  )}
                  {panel === 'context' && (
                    <ContextDrawer cur={cur} g={g} agents={agents} messages={messages} reset={reset} boot={boot} />
                  )}
                </div>
              </motion.aside>
            )}
          </div>
        </div>

        {setupFor && (
          <SetupDialog
            agent={setupFor}
            agents={baseAgents}
            cli={boot.cliStatuses}
            recheck={recheck}
            onOpenSettings={() => { closePopovers(); setPanel('settings'); }}
            onClose={() => setSetupFor(null)}
          />
        )}

        {panel === 'settings' && (
          <SettingsDialog
            onModelsUpdated={modelsUpdated}
            boot={boot}
            load={load}
            notify={notify}
            ask={ask}
            onClose={() => setPanel('')}
          />
        )}

        {toast && (
          <div
            role="status"
            className="toast"
            onClick={() => {
              if (toastGroup) {
                setGid(toastGroup);
                setToastGroup('');
              }
              setToast('');
            }}
          >
            <span>{toast}</span>
            {toastGroup && <b>{T('点击跳转', 'Click to view')}</b>}
          </div>
        )}

        {game.win && <GameWindow key={gid} win={game.win} group={g} messages={messages} agents={agents} defaultChannel={agent?.handle} quickModel={quickModel} quickTitle={quickTitle}
          draft={draft} saveDraft={(value: string) => saveDraft(draftKey(gid), value)}
          attachments={attachments} saveAttachments={saveAttachments} notify={notify} manageInstance={manageInstance} createInstance={createInstance} creatingInstance={creatingInstance}
          send={send} sending={sending} offline={offline} live={live}
          back={game.back} stop={() => stopRun(true)} toast={toast} replySeq={reply[gid]}
          cancelReply={() => setReply((r: Any) => ({ ...r, [gid]: undefined }))}
          onToast={() => {
            if (toastGroup) { setGid(toastGroup); setToastGroup(''); }
            setToast('');
          }} />}
        {dialog && <Dialog key={dialog.key} spec={dialog} close={closeAsk} />}
      </div>
    </MotionConfig>
  );
}

function Avatar({ handle }: { handle?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed || !handle) return <span className="avatar avatar-letter">{(handle || '?').slice(0, 1)}</span>;
  return <img className="avatar" src={avatarUrl(handle)} alt="" onError={() => setFailed(true)} />;
}

function Message({ m, agents, cursors, total, onReply, onJump, onHide, onReset, onUndo, collapsed, onCollapse, selecting, selected, onSelect }: Any) {
  const [copied, setCopied] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const a = agents.find((x: Any) => x.id === m.agentId);
  const u = m.meta?.usage || {};
  const meta = m.meta || {};
  const sub = m.isSubscription ?? a?.isSubscription;
  const toolCalls: Any[] = meta.usage?.privateToolCalls || [];
  const isUser = m.role === 'user';
  const long = isLongReply(m);
  const hasLinks = Boolean(meta.notionWrites?.length);

  const cacheRate = u.cacheKnown !== false && u.inputTokens > 0 ? ((u.cachedTokens || 0) / u.inputTokens) * 100 : null;
  const delta = Number.isFinite(u.contextDeltaTokens)
    ? (u.contextDeltaTokens >= 0 ? '+' : '') + u.contextDeltaTokens.toLocaleString()
    : T('未知', 'n/a');
  const metaBits = [
    meta.model || meta.effort ? [shortModel(meta.model || ''), meta.effort ? shortEffort(meta.effort) : ''].filter(Boolean).join(' ') : '',
    Number.isFinite(meta.durationMs) ? T(`${Math.round(meta.durationMs / 1000)} 秒`, `${Math.round(meta.durationMs / 1000)}s`) : '',
    formatTime(m.createdAt),
  ].filter(Boolean);

  return (
    <article
      id={'floor-' + m.seq}
      tabIndex={-1}
      className={'message ' + m.role + (m.ignored ? ' ignored' : '') + (selecting && selected ? ' export-selected' : '')}
      style={{ '--who': isUser ? 'var(--c-me)' : whoColor(a) } as React.CSSProperties}
    >
      {/* 骑在卡片上沿的名牌、信息签和悬停工具 */}
      <div className="msg-top">
        <div className="who-tag">
          {a && <Avatar handle={a.handle} />}
          <b className="sender-name">{isUser ? T('我', 'Me') : m.senderHandle || a?.handle || T('系统', 'System')}</b>
          <span className="floor-num">#{m.seq}</span>
        </div>
        {metaBits.length > 0 && (
          <div className="msg-meta" title={[meta.model, meta.effort, formatTime(m.createdAt, true)].filter(Boolean).join(T('，', ', '))}>
            {metaBits.map((bit, i) => (
              <span key={i}>{bit}</span>
            ))}
          </div>
        )}
        {m.replyToSeq && (
          <button type="button" className="reply-ref-pill" title={T(`跳到第 ${m.replyToSeq} 楼`, `Jump to #${m.replyToSeq}`)} onClick={() => onJump(m.replyToSeq)}>
            {T('回复', 'Reply to')} #{m.replyToSeq}
          </button>
        )}
        {m.ignored && <span className="status-pill warn">{T('对 AI 隐身', 'Hidden from AI')}</span>}
        {selecting && (
          <button type="button" className={'select-pill' + (selected ? ' on' : '')} aria-label={T(`选择第 ${m.seq} 楼`, `Select #${m.seq}`)} aria-pressed={selected} onClick={onSelect}>
            {selected ? T('已选', 'Selected') : T('选择', 'Select')}
          </button>
        )}
        <div className="msg-tools">
          <button type="button" className="msg-tool" aria-label={T('回复这一楼', 'Reply to this message')} title={T('回复这一楼', 'Reply to this message')} onClick={onReply}>
            <Icon name="reply" size={15} />
          </button>
          <button
            type="button"
            className="msg-tool"
            aria-label={copied ? T('已复制', 'Copied') : T('复制', 'Copy')}
            title={copied ? T('已复制', 'Copied') : T('复制', 'Copy')}
            onClick={() => {
              navigator.clipboard
                .writeText(m.content)
                .then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                })
                .catch(() => {});
            }}
          >
            <Icon name={copied ? 'check' : 'copy'} size={15} />
          </button>
          <button type="button" className="msg-tool" aria-label={m.ignored ? T('恢复可见', 'Make visible') : T('对 AI 隐身', 'Hide from AI')} title={m.ignored ? T('恢复可见', 'Make visible') : T('对 AI 隐身', 'Hide from AI')} onClick={onHide}>
            <Icon name={m.ignored ? 'eye' : 'eyeOff'} size={15} />
          </button>
          {m.agentId && (
            <button type="button" className="msg-tool" aria-label={T('重开会话', 'Reset session')} title={T('重开这位 AI 的会话', "Reset this AI's session")} onClick={onReset}>
              <Icon name="refresh" size={15} />
            </button>
          )}
          {long && (
            <button type="button" className="msg-tool" aria-label={collapsed ? T('展开完整回复', 'Expand full reply') : T('收起长回复', 'Collapse long reply')} title={collapsed ? T('展开完整回复', 'Expand full reply') : T('收起长回复', 'Collapse long reply')} aria-expanded={!collapsed} aria-controls={'body-' + m.seq} onClick={onCollapse}>
              <Icon name={collapsed ? 'chevronDown' : 'chevronUp'} size={15} />
            </button>
          )}
          {toolCalls.length > 0 && (
            <button
              type="button"
              className={'msg-tool' + (toolsOpen ? ' active' : '')}
              aria-label={T(`工具明细（${toolCalls.length}）`, `Tool details (${toolCalls.length})`)}
              title={T(`工具明细（${toolCalls.length}）`, `Tool details (${toolCalls.length})`)}
              aria-expanded={toolsOpen}
              onClick={() => setToolsOpen(!toolsOpen)}
            >
              <Icon name="tool" size={15} />
            </button>
          )}
        </div>
      </div>

      <PublicProgress entries={meta.publicProgress} />
      {collapsed && long && (
        <>
          <p className="collapsed-preview">{String(m.content || '').slice(0, 180)}…</p>
          <button type="button" className="btn btn-secondary btn-xs collapse-toggle" aria-expanded={false} aria-controls={'body-' + m.seq} onClick={onCollapse}>
            {T('展开完整回复', 'Expand full reply')}
          </button>
        </>
      )}
      <div id={'body-' + m.seq} className="message-body" hidden={collapsed && long}>
        <Markdown text={m.content} preserveBreaks={isUser} writtenFiles={m.role === 'assistant' ? m.meta?.modifiedFiles : []} />
        <AttachmentCards attachments={m.attachments || []} />
      </div>

      {/* Notion 记录 */}
      {!!hasLinks && (
        <div className="message-links">
          {meta.notionWrites?.map((w: Any, i: number) => (
            <a
              key={i}
              href={w.url}
              target="_blank"
              rel="noreferrer"
              className="btn btn-secondary btn-xs"
            >
              <span>{T(<>Notion《{w.title || '页面'}》</>, <>Notion: {w.title || 'Page'}</>)}</span>
              <Icon name="external" size={11} />
            </a>
          ))}

          {meta.notionWrites?.some((w: Any) => !w.undone && w.undoable) && (
            <button type="button" className="btn btn-danger btn-xs" onClick={onUndo}>
              <Icon name="undo" size={12} />
              <span>{T('撤回 Notion 写入', 'Undo Notion write')}</span>
            </button>
          )}
        </div>
      )}

      {/* 统计：一行摘要，点开看全六项（仅属于该 AI） */}
      {m.agentId && (
        <button type="button" className="stat-line" aria-expanded={statsOpen} title={statsOpen ? T('收起', 'Collapse') : T('点开看全部六项', 'Show all six stats')} onClick={() => setStatsOpen(!statsOpen)}>
          <span>{T('这轮新占', 'Context')} {delta}</span>
          <span>{T('花费', 'Cost')} {typeof meta.costUsd === 'number' ? '$' + meta.costUsd.toFixed(2) : T('未知', 'n/a')}</span>
          <span>{T('缓存', 'Cache')} {cacheRate === null ? T('未知', 'n/a') : Math.round(cacheRate) + '%'}</span>
          <Icon name={statsOpen ? 'chevronUp' : 'chevronDown'} size={13} />
        </button>
      )}
      {m.agentId && statsOpen && (
        <dl className="stat-full">
          <div title={T('这次输入里有多少是缓存里现成的，越高越省', 'How much of this input was already cached. Higher is cheaper.')}><dt>{T('缓存命中', 'Cache hit')}</dt><dd>{cacheRate === null ? T('未知', 'n/a') : cacheRate.toFixed(1) + '%'}</dd></div>
          <div title={T('这一轮让它的会话多占了多少 token', 'Tokens this round added to its session')}><dt>{T('这轮新占', 'Context added')}</dt><dd>{delta}</dd></div>
          <div title={T('回完这条后，它的会话一共占了多少 token', 'Total tokens in its session after this reply')}><dt>{T('会话已用', 'Session used')}</dt><dd>{u.contextTokens !== undefined && u.contextTokens !== null ? u.contextTokens.toLocaleString() : T('未知', 'n/a')}</dd></div>
          <div title={sub ? T('按 API 价格折算，不是实际扣款', 'Converted at API prices, not an actual charge') : T('API 计费估算', 'Estimated API cost')}><dt>{T('这轮花费', 'Cost this round')}</dt><dd>{money(meta.costUsd)}</dd></div>
          <div title={T('它在本群到这条为止一共花了多少', 'Its total cost in this group up to this message')}><dt>{sub ? T('累计折算花费', 'Total (API-equivalent)') : T('累计 API 花费', 'Total API cost')}</dt><dd>{money(total)}</dd></div>
          <div title={T('回这条之前补读了哪些它没看过的楼层', 'Messages it caught up on before this reply')}><dt>{T('补读楼层', 'Caught up')}</dt><dd>{meta.unreadCount ? `#${meta.unreadFrom}–#${meta.unreadTo}` : T('无', 'None')}</dd></div>
        </dl>
      )}

      {toolCalls.length > 0 && toolsOpen && (
        <div className="tool-detail-box">
          <small className="tool-detail-head">{T('个人工具记录，只保存在该 AI 个人会话，不占群聊公共上下文', "Private tool log. Kept in this AI's own session, not in the shared group context.")}</small>
          {toolCalls.map((t: Any, i: number) => (
            <div className="tool-detail-row" key={i}>
              <code>{t.type}</code>
              <span>{t.summary}</span>
              <small>{T(`约 ${t.tokens} tok`, `~${t.tokens} tok`)}</small>
            </div>
          ))}
        </div>
      )}

      {/* AI 已读游标：贴在卡片下沿 */}
      {cursors.length > 0 && (
        <div className="read-cursors">
          {cursors.map((c: Any) => (
            <span className="cursor" key={c.id} style={{ background: whoColor(c) }} title={T(`${c.handle} 已读到 #${m.seq}`, `${c.handle} has read up to #${m.seq}`)}>
              {c.shortLabel || c.handle}
            </span>
          ))}
          <span className="cursor-note">{T('读到这里', 'Read up to here')}</span>
        </div>
      )}
    </article>
  );
}

function Runtime({ live, agents }: Any) {
  const [now, tick] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const activities = Object.entries(live.activity || {});
  const skipped: string[] = live.skippedRound || [];
  const spoken = Object.entries(live.spoken || live.turns || live.counts || {});
  const clock = (ms: number) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  return (
    <div className="runtime-card">
      {activities.map(([id, v]: [string, Any]) => {
        const ag = agents.find((a: Any) => a.id === id);
        return (
          <div className="runtime-row" key={id} style={{ '--who': whoColor(ag) } as React.CSSProperties}>
            <span className="typing"><i /><i /><i /></span>
            <b>{ag?.handle || id}</b>
            <span>
              {activityLabel(v)}
            </span>
            {v.startedAt && (
              <span className="runtime-timer">{T('已用', 'Elapsed')} {clock(now - v.startedAt)}</span>
            )}
          </div>
        );
      })}
      {!activities.length && (
        <div className="runtime-row">
          <span className="typing"><i /><i /><i /></span>
          <span>{T('正在准备回复…', 'Preparing reply…')}</span>
        </div>
      )}
      {(skipped.length > 0 || spoken.length > 0 || live.apiCostUsd !== undefined) && (
        <div className="runtime-meta">
          {skipped.map((id: string) => (
            <span key={id} className="status-pill neutral">
              {agents.find((a: Any) => a.id === id)?.handle} {T('本轮跳过', 'passed this round')}
            </span>
          ))}
          {spoken.map(([id, n]: [string, Any]) => (
            <span key={id} className="status-pill neutral">
              {agents.find((a: Any) => a.id === id)?.handle} {T(`已发言 ${n} 次`, `spoke ${n} time${n === 1 ? '' : 's'}`)}
            </span>
          ))}
          {live.apiCostUsd !== undefined && (
            <span className="status-pill warn">{T('本轮 API 花费', 'API cost this round')} {money(live.apiCostUsd)}</span>
          )}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
