// 手机页（2026-11-22，样图 B「头像贴纸栏」）：只做看回复、换群、发消息、@ 模型、换型号和档位。
// 走 /api/m/* 轻量接口，不读整份存档。模型和档位记在这台手机的浏览器里，只影响下一次发送。
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown, avatarUrl, whoColor, Any } from './ui';
import { mentionTokens, mentionHandle } from './mention-core.mjs';
import { supportedEfforts, effectiveEffort } from './model-capabilities.mjs';
import { selectModel } from './model-catalog.mjs';
import { splitModels } from './model-groups.mjs';
import { shortModel, shortEffort, formatTime } from './chat-convenience';
import { activityLabel } from './activity-label.mjs';
import './mobile.css';

const KEY = 'qunliao-m:';
const load = (k: string, fallback: Any) => { try { const v = localStorage.getItem(KEY + k); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } };
const save = (k: string, v: Any) => { try { localStorage.setItem(KEY + k, JSON.stringify(v)); } catch { /* 隐私模式存不了就只在本次有效 */ } };

class HttpError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
async function api(path: string, body?: Any) {
  const res = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status, data.error || `请求失败 ${res.status}`);
  return data;
}

const shortName = (h: string) => ({ 'ChatGPT-API': 'API', ChatGPT: 'GPT', DeepSeek: 'DS' } as Any)[h] || h;
const usable = (a: Any) => a.type !== 'custom-api' || a.apiKeySet;
const seconds = (ms?: number) => (ms ? (ms >= 60000 ? `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒` : `${Math.round(ms / 1000)} 秒`) : '');

function Face({ agent, size = 40 }: { agent: Any; size?: number }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="m-face" style={{ '--who': whoColor(agent), width: size, height: size } as React.CSSProperties}>
      {failed ? <b>{agent.handle.slice(0, 1)}</b> : <img src={avatarUrl(agent.handle)} alt="" style={{ width: size * 0.52, height: size * 0.52 }} onError={() => setFailed(true)} />}
    </span>
  );
}

function Elapsed({ since }: { since?: string | number }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(t); }, []);
  const start = typeof since === 'number' ? since : Date.parse(since || '');
  if (!Number.isFinite(start)) return null;
  const s = Math.max(0, Math.floor((Date.now() - start) / 1000));
  return <>{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</>;
}

function App() {
  const [groups, setGroups] = useState<Any[] | null>(null);
  const [gid, setGid] = useState<string>(() => load('gid', ''));
  const [data, setData] = useState<Any>(null);
  const [older, setOlder] = useState<Any[]>([]);
  const [olderMore, setOlderMore] = useState<boolean | null>(null);
  const [offline, setOffline] = useState(false);
  const [authLost, setAuthLost] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [query, setQuery] = useState('');
  const [card, setCard] = useState<string>('');
  const [showOlderModels, setShowOlderModels] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState('');
  const [prefs, setPrefs] = useState<Any>(() => load('prefs', {}));
  const [newBelow, setNewBelow] = useState(false);
  const streamRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const revRef = useRef('');
  const gidRef = useRef(gid);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const notify = useCallback((text: string) => setToast(text), []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 3500); return () => clearTimeout(t); }, [toast]);

  const fail = useCallback((e: Any) => {
    if (e?.status === 401) setAuthLost(true);
    else if (e?.status) notify(e.message);
  }, [notify]);

  const loadGroups = useCallback(async () => {
    const r = await api('/api/m/overview');
    setGroups(r.groups);
    if (!gidRef.current || !r.groups.some((g: Any) => g.id === gidRef.current)) {
      const id = r.activeGroupId && r.groups.some((g: Any) => g.id === r.activeGroupId) ? r.activeGroupId : r.groups[0]?.id || '';
      gidRef.current = id;
      setGid(id);
    }
  }, []);

  useEffect(() => { loadGroups().catch(fail); }, [loadGroups, fail]);
  useEffect(() => { gidRef.current = gid; if (gid) save('gid', gid); }, [gid]);
  useEffect(() => { setDraft(gid ? load('draft:' + gid, '') : ''); setOlder([]); setOlderMore(null); setData(null); revRef.current = ''; nearBottom.current = true; }, [gid]);
  useEffect(() => { if (gid) save('draft:' + gid, draft); }, [gid, draft]);

  // 轮询：有人在回复时 1.5 秒一次，平时 6 秒，切到后台就停，回来立刻补一次
  useEffect(() => {
    if (!gid) return;
    let disposed = false, timer = 0, failures = 0, running = false;
    async function poll() {
      if (disposed) return;
      try {
        const id = gid;
        const r = await api(`/api/m/live?groupId=${encodeURIComponent(id)}${revRef.current ? '&since=' + encodeURIComponent(revRef.current) : ''}`);
        if (disposed || id !== gidRef.current) return;
        revRef.current = r.rev;
        running = Boolean(r.live?.running);
        if (r.unchanged) setData((d: Any) => d ? { ...d, live: r.live } : d);
        else setData(r);
        failures = 0;
        setOffline(false);
      } catch (e: Any) {
        if (e?.status === 401) { setAuthLost(true); return; }
        if (++failures >= 2) setOffline(true);
      }
      if (!disposed && !document.hidden) timer = window.setTimeout(poll, running ? 1500 : failures ? 4000 : 6000);
    }
    const wake = () => { if (document.hidden) return; clearTimeout(timer); void poll(); };
    poll();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('m-refresh', wake);
    return () => { disposed = true; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', wake); window.removeEventListener('m-refresh', wake); };
  }, [gid]);

  const agents: Any[] = useMemo(() => (data?.agents || []).filter(usable), [data?.agents]);
  const messages: Any[] = useMemo(() => {
    const tail = data?.messages || [];
    const first = tail[0]?.seq ?? Infinity;
    return [...older.filter(m => m.seq < first), ...tail];
  }, [older, data?.messages]);
  const hasMore = olderMore ?? data?.hasMore;
  const live = data?.live || {};
  const agentOf = (id?: string) => (data?.agents || []).find((a: Any) => a.id === id);

  // 新楼层到了：在底部附近就跟着滚，否则亮「新回复」
  const lastSeq = messages.at(-1)?.seq;
  const busyKey = (live.thinking || []).join(',');
  useEffect(() => {
    const el = streamRef.current;
    if (!el) return;
    if (nearBottom.current) requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
    else if (lastSeq) setNewBelow(true);
  }, [lastSeq, busyKey]);
  const onScroll = () => {
    const el = streamRef.current;
    if (!el) return;
    nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    if (nearBottom.current) setNewBelow(false);
  };
  const toBottom = () => { const el = streamRef.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }); setNewBelow(false); };

  const loadOlder = async () => {
    const first = messages[0]?.seq;
    if (!first) return;
    const el = streamRef.current;
    const before = el ? el.scrollHeight - el.scrollTop : 0;
    try {
      const r = await api(`/api/m/older?groupId=${encodeURIComponent(gid)}&before=${first}&limit=30`);
      setOlder(o => [...r.messages, ...o]);
      setOlderMore(r.hasMore);
      requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - before; });
    } catch (e) { fail(e); }
  };

  // 每个 AI 下次用的型号和档位：先看这台手机记的，再看这个群上次用的，最后用默认
  const pickFor = (a: Any) => {
    const st = data?.agentStates?.[a.id] || {};
    const model = selectModel(a, prefs[a.id]?.model || st.lastModel || a.defaultModel);
    const wantedEffort = prefs[a.id]?.efforts?.[model] || (st.lastModel === model && st.lastEffort) || a.defaultEffort || 'high';
    return { model, effort: effectiveEffort(a, model, wantedEffort) };
  };
  const setPick = (a: Any, patch: { model?: string; effort?: string }) => {
    setPrefs((p: Any) => {
      const cur = p[a.id] || {};
      const model = patch.model ?? pickFor(a).model;
      const next = { ...p, [a.id]: { model, efforts: { ...(cur.efforts || {}), ...(patch.effort ? { [model]: patch.effort } : {}) } } };
      save('prefs', next);
      return next;
    });
  };

  const tokens = useMemo(() => mentionTokens(draft, data?.agents || []), [draft, data?.agents]);
  const order = (a: Any) => {
    const ids: string[] = [];
    for (const t of tokens) if (!ids.includes(t.agent.id)) ids.push(t.agent.id);
    const i = ids.indexOf(a.id);
    return i < 0 ? 0 : i + 1;
  };
  const toggleMention = (a: Any) => {
    const mine = tokens.filter(t => t.agent.id === a.id);
    if (mine.length) {
      let text = draft;
      for (const t of [...mine].reverse()) text = text.slice(0, t.start) + text.slice(t.end).replace(/^ /, '');
      setDraft(text.replace(/^\s+/, ''));
    } else {
      // 新的 @ 接在已有 @ 后面、正文前面，保持「先点的先说」
      const lead = draft.match(/^(\s*@\S+\s+)*/)?.[0] || '';
      const known = mentionTokens(lead, data?.agents || []).length;
      const at = known ? lead.length : 0;
      setDraft(draft.slice(0, at) + mentionHandle(a) + ' ' + draft.slice(at));
    }
    navigator.vibrate?.(8);
  };

  // 框里只有点出来的 @ 时，点输入框把光标放到最后，免得字打进 @ 中间
  const caretAfterMentions = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if (!/^(\s*@\S+)+\s*$/.test(el.value)) return;
    const end = el.value.length;
    if (el.selectionStart !== end) el.setSelectionRange(end, end);
    setTimeout(() => { if (document.activeElement === el && el.selectionStart !== el.value.length) el.setSelectionRange(el.value.length, el.value.length); }, 0);
  };

  const press = useRef<{ timer: number; fired: boolean }>({ timer: 0, fired: false });
  const pressStart = (a: Any) => {
    press.current.fired = false;
    clearTimeout(press.current.timer);
    press.current.timer = window.setTimeout(() => { press.current.fired = true; navigator.vibrate?.(15); setShowOlderModels(false); setCard(a.id); }, 450);
  };
  const pressEnd = () => clearTimeout(press.current.timer);
  const stickerClick = (a: Any) => { if (press.current.fired) { press.current.fired = false; return; } toggleMention(a); };

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    const first = tokens[0]?.agent;
    if (!first) { notify('先点头像选谁回答'); return; }
    if (offline) { notify('电脑离线，连上后再发'); return; }
    setSending(true);
    try {
      const modelOverrides: Any = {}, effortOverrides: Any = {};
      for (const a of data?.agents || []) { const p = pickFor(a); modelOverrides[a.id] = p.model; effortOverrides[a.id] = p.effort; }
      const r = await api('/api/chat/send', { groupId: gid, content: text, selectedAgentIds: [first.id], modelOverrides, effortOverrides });
      if (r?.unknownMentions?.length) notify(`${r.unknownMentions.join('、')} 不是本群成员，当普通文字发出了`);
      setDraft('');
      nearBottom.current = true;
      window.dispatchEvent(new Event('m-refresh'));
      inputRef.current?.blur();
    } catch (e) { fail(e); } finally { setSending(false); }
  };

  // 输入框随内容长高，最多 6 行
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 150) + 'px';
  }, [draft]);

  const group = groups?.find(g => g.id === gid);
  const cardAgent = agents.find(a => a.id === card);
  const busy: string[] = live.thinking || [];
  const shownGroups = (groups || []).filter(g => g.name.toLowerCase().includes(query.trim().toLowerCase()));

  if (authLost) return (
    <div className="m-empty"><h2>登录过期了</h2><p>重新输一次密钥就好。</p><button className="m-primary" onClick={() => location.reload()}>去输密钥</button></div>
  );

  return (
    <div className="m-app">
      <header className="m-top">
        <button className="m-icon" aria-label="换群" onClick={() => { setDrawer(true); loadGroups().catch(fail); }}>
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
        </button>
        <button className="m-title" onClick={() => { setDrawer(true); loadGroups().catch(fail); }}>{data?.group?.name || group?.name || '群聊'}</button>
        <span className={'m-status' + (offline ? ' off' : busy.length ? ' busy' : '')}>
          <i />{offline ? '电脑离线' : busy.length ? `${busy.length} 个在回复` : '在线'}
        </span>
      </header>

      <div className="m-body">
      <main className="m-stream" ref={streamRef} onScroll={onScroll}>
        {!data && !offline && <p className="m-hint">正在读取…</p>}
        {offline && !data && <div className="m-empty"><h2>连不上电脑</h2><p>电脑可能睡着了，或者群聊服务没开。电脑醒着时会自动连上。</p></div>}
        {hasMore && <button className="m-older" onClick={loadOlder}>看更早的楼层</button>}
        {data && !messages.length && <p className="m-hint">这个群还没有消息。点下面的头像 @ 谁，开始聊。</p>}
        {messages.map(m => {
          const a = agentOf(m.agentId);
          if (m.role === 'user') return (
            <article key={m.id} className="m-msg me">
              <span className="m-tag"><span className="m-who">我 <small>#{m.seq}</small></span></span>
              <Markdown text={m.content} preserveBreaks />
              {!!m.attachments?.length && <p className="m-attach">附件：{m.attachments.map((x: Any) => x.name).join('、')}</p>}
            </article>
          );
          if (m.role === 'assistant') return (
            <article key={m.id} className={'m-msg' + (m.ignored ? ' ignored' : '')} style={{ '--who': whoColor(a || { handle: m.senderHandle }) } as React.CSSProperties}>
              <span className="m-tag">
                <span className="m-who">{m.senderHandle || m.senderName} <small>#{m.seq}</small></span>
                {m.meta?.model && <span className="m-meta">{[shortModel(m.meta.model), m.meta.effort && shortEffort(m.meta.effort), seconds(m.meta.durationMs)].filter(Boolean).join(' · ')}</span>}
              </span>
              <Markdown text={m.content} />
            </article>
          );
          return (
            <article key={m.id} className={'m-msg note' + (m.role === 'error' ? ' error' : '')}>
              <span className="m-tag"><span className="m-who">{m.role === 'error' ? '出错' : m.senderName || '系统'} <small>#{m.seq}</small></span></span>
              <Markdown text={m.content} />
            </article>
          );
        })}
        {busy.map(id => {
          const a = agentOf(id);
          const act = live.activity?.[id] || {};
          return (
            <article key={'busy-' + id} className="m-msg busy" style={{ '--who': whoColor(a) } as React.CSSProperties}>
              <span className="m-tag"><span className="m-who">{a?.handle || id}</span><span className="m-live"><i />正在回复 <Elapsed since={act.startedAt || live.startedAt} /></span></span>
              <p className="m-activity">{act.stage === 'approval' ? '在等你确认写 Notion，回电脑上批准' : activityLabel(act)}</p>
            </article>
          );
        })}
        {!!live.queue?.length && <p className="m-hint">接下来：{live.queue.filter((id: string) => !busy.includes(id)).map((id: string) => agentOf(id)?.handle || id).join(' → ') || '—'}</p>}
        {live.storageError && <p className="m-hint warn">电脑上的存档出错了：{live.storageError}</p>}
      </main>
      {newBelow && <button className="m-jump" onClick={toBottom}>↓ 新回复</button>}
      </div>

      <footer className="m-dock">
        <div className="m-stickers" role="toolbar" aria-label="轻点 @ 它，长按换型号和档位">
          {agents.map(a => {
            const n = order(a);
            const p = pickFor(a);
            return (
              <button key={a.id} className={'m-stk' + (n ? ' on' : '')}
                onClick={() => stickerClick(a)}
                onPointerDown={() => pressStart(a)} onPointerUp={pressEnd} onPointerLeave={pressEnd} onPointerCancel={pressEnd}
                onContextMenu={e => { e.preventDefault(); pressEnd(); press.current.fired = true; setShowOlderModels(false); setCard(a.id); }}
                aria-label={`@${a.handle}，${shortModel(p.model)} ${p.effort ? shortEffort(p.effort) : ''}`} aria-pressed={!!n}>
                <span className="m-stk-face"><Face agent={a} />{n > 0 && <b className="m-order">{n}</b>}</span>
                <span className="m-stk-name">{shortName(a.handle)}</span>
                <span className="m-stk-tier">{p.effort ? shortEffort(p.effort) : ' '}</span>
              </button>
            );
          })}
        </div>
        <div className="m-input">
          <textarea ref={inputRef} rows={1} value={draft} placeholder="轻点头像 @ 它，长按换档位" onChange={e => setDraft(e.target.value)} onFocus={caretAfterMentions} onClick={caretAfterMentions} enterKeyHint="enter" />
          <button className="m-send" aria-label="发送" disabled={!draft.trim() || sending} onClick={send}>
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M9 15V3M4 8l5-5 5 5" stroke="currentColor" strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </div>
      </footer>

      {cardAgent && (() => {
        const p = pickFor(cardAgent);
        const { recent, older: olderModels } = splitModels(cardAgent.models, [cardAgent.defaultModel, p.model], cardAgent.baseAgentId || cardAgent.id);
        const efforts: string[] = supportedEfforts(cardAgent, p.model);
        return (
          <div className="m-scrim" onClick={() => setCard('')}>
            <section className="m-card" role="dialog" aria-label={`${cardAgent.handle} 的型号和档位`} style={{ '--who': whoColor(cardAgent) } as React.CSSProperties} onClick={e => e.stopPropagation()}>
              <div className="m-card-head"><Face agent={cardAgent} size={30} /><b>{cardAgent.handle}</b><button className="m-close" onClick={() => setCard('')} aria-label="关闭">完成</button></div>
              <div className="m-models">
                {[...recent, ...(showOlderModels ? olderModels : [])].map((id: string) => (
                  <button key={id} className={'m-model' + (id === p.model ? ' on' : '')} onClick={() => setPick(cardAgent, { model: id })}>
                    <span>{id}</span>{id === cardAgent.defaultModel && <small>默认</small>}
                  </button>
                ))}
                {olderModels.length > 0 && <button className="m-more" onClick={() => setShowOlderModels(v => !v)}>{showOlderModels ? '收起更早的型号' : `更早的 ${olderModels.length} 个型号`}</button>}
              </div>
              {efforts.length > 0 ? (<>
                <h4>思考档位</h4>
                <div className="m-seg">{efforts.map(e => <button key={e} className={e === p.effort ? 'on' : ''} onClick={() => setPick(cardAgent, { effort: e })}>{shortEffort(e)}</button>)}</div>
              </>) : <p className="m-note">这个型号没有档位可选。</p>}
              <p className="m-note">只改这台手机下次发送用的，不动电脑上的设置。</p>
            </section>
          </div>
        );
      })()}

      {drawer && (
        <div className="m-scrim" onClick={() => setDrawer(false)}>
          <nav className="m-drawer" aria-label="群聊" onClick={e => e.stopPropagation()}>
            <h3>群聊</h3>
            <input className="m-search" value={query} onChange={e => setQuery(e.target.value)} placeholder="找群" />
            <div className="m-groups">
              {!groups && <p className="m-hint">正在读取…</p>}
              {shownGroups.map(g => (
                <button key={g.id} className={'m-group' + (g.id === gid ? ' on' : '')} onClick={() => { setGid(g.id); setDrawer(false); setQuery(''); }}>
                  <span className="l1"><b>{g.name}</b><span>{g.floors} 楼 · {when(g.lastAt)}</span></span>
                  {g.lastText && <span className="l2">{g.lastWho}：{g.lastText}</span>}
                </button>
              ))}
              {groups && !shownGroups.length && <p className="m-hint">没有叫这个名字的群。</p>}
            </div>
            <p className={'m-drawer-foot' + (offline ? ' off' : '')}><i />{offline ? '电脑离线' : '电脑在线'}</p>
          </nav>
        </div>
      )}

      {toast && <div className="m-toast" role="status">{toast}</div>}
    </div>
  );
}

// 今天只写时间，往前写「11-21 23:02」
function when(value: string) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  const hm = formatTime(value);
  return d.toDateString() === new Date().toDateString() ? hm : `${d.getMonth() + 1}-${d.getDate()} ${hm}`;
}

createRoot(document.getElementById('root')!).render(<App />);
