import React from 'react';
import { searchMessages } from './core.mjs';
import { Any, Icon, SelectMenu, Face, whoColor } from './ui';
import { T, isEn } from './i18n.mjs';

// 去掉 Markdown 符号，只留能读的字
export function plainText(md: string) {
  return String(md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<file[^>]*>[\s\S]*?<\/file>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~`|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// 取命中关键词的那一句，太长就截两头
function hitSentence(text: string, q: string) {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text.slice(0, 120);
  const stops = /[。！？!?；;\n]/;
  let a = i, b = i + q.length;
  while (a > 0 && i - a < 70 && !stops.test(text[a - 1])) a--;
  while (b < text.length && b - i < 90 && !stops.test(text[b])) b++;
  if (b < text.length && stops.test(text[b])) b++;
  return (a > 0 ? '…' : '') + text.slice(a, b) + (b < text.length ? '…' : '');
}

function Highlight({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const parts = text.split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig'));
  return <>{parts.map((p, i) => (p.toLowerCase() === q.toLowerCase() ? <mark key={i}>{p}</mark> : <React.Fragment key={i}>{p}</React.Fragment>))}</>;
}

export function SearchDrawer({
  messages,
  agents,
  query,
  setQuery,
  filter,
  setFilter,
  jump,
}: Any) {
  const q = query.trim();
  const results = q ? searchMessages(messages, q, filter) : [];
  const recent = q ? [] : messages.filter((m: Any) => (m.role === 'user' || m.role === 'assistant') && (!filter || m.agentId === filter)).slice(-5).reverse();
  return (
    <div className="drawer-section-list">
      <div className="card-box space-y-3">
        <div className="search-input-box">
          <Icon name="search" size={15} />
          <input
            autoFocus
            data-drawer-autofocus
            aria-label={T('搜索正文', 'Search messages')}
            placeholder={T('搜索本群消息正文…', 'Search messages in this group…')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setQuery('')}>
              {T('清空', 'Clear')}
            </button>
          )}
        </div>
        <div className="row justify-between">
          <SelectMenu
            ariaLabel={T('按成员筛选', 'Filter by member')}
            value={filter}
            onChange={setFilter}
            options={[
              { value: '', label: T('全部成员', 'All members') },
              ...agents.map((a: Any) => ({
                value: a.id,
                label: a.handle,
                color: a.color,
              })),
            ]}
          />
          <small>{q ? T(`找到 ${results.length} 条`, `${results.length} found`) : T('只搜公共消息', 'Public messages only')}</small>
        </div>
      </div>

      <div className="space-y-2">
        {q && !results.length && <div className="empty-card">{T(<>没有楼层提到「{q}」</>, <>No messages mention “{q}”</>)}</div>}
        {!q && <div className="search-hint">{T('输入关键词，只显示提到它的那一句。下面是最近几条：', 'Type a keyword to see just the sentence that mentions it. Recent messages:')}</div>}
        {(q ? results : recent).map((m: Any) => {
          const sender = m.senderHandle || agents.find((a: Any) => a.id === m.agentId)?.handle || T('你', 'You');
          const color = agents.find((a: Any) => a.id === m.agentId)?.color;
          return (
            <button key={m.id || m.seq} type="button" className="search-result-card" onClick={() => jump(m.seq)}>
              <div className="row justify-between">
                <span className="search-result-head">
                  <span className="floor-badge">#{m.seq}</span>
                  {color && <span className="dot" style={{ background: color }} />}
                  <b>{sender}</b>
                </span>
                <span className="jump-hint">{T('定位楼层 →', 'Jump to →')}</span>
              </div>
              <p className="search-result-snippet"><Highlight text={hitSentence(plainText(m.content), q)} q={q} /></p>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const fmtTok = (n: Any) => {
  if (typeof n !== 'number' || !Number.isFinite(n)) return T('未知', 'N/A');
  if (isEn) return Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : Math.abs(n) >= 10000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : n.toLocaleString('en-US');
  return Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1).replace(/\.0$/, '')} 万` : n.toLocaleString();
};
const fmtUsd = (n: Any) => (typeof n === 'number' && Number.isFinite(n) ? `$${n.toFixed(2)}` : T('未知', 'N/A'));

export function ContextDrawer({ cur, g, agents, messages, reset, boot }: Any) {
  const sum = cur.contextSummary || {};
  const windows: Record<string, number> = Object.fromEntries(
    (boot?.codexModels || []).filter((m: Any) => m.contextWindow > 0).map((m: Any) => [m.id, m.contextWindow])
  );
  const maxSeq = sum.maxSeq || messages.reduce((x: number, m: Any) => Math.max(x, m.seq || 0), 0);
  const shown = agents.filter((a: Any) => {
    const per = sum.perAgent?.find((x: Any) => x.agentId === a.id);
    const session = g.agentStates?.[a.id];
    return per?.sessionId || session?.sessionId || per?.contextTokens > 0 || (session?.apiHistorySet ?? Boolean(session?.apiHistory?.length)) || messages.some((m: Any) => m.agentId === a.id && m.role === 'assistant');
  });
  return (
    <div className="drawer-section-list">
      <div className="ctx-sum">
        <div><b>{T(`${maxSeq} 层`, `${maxSeq}`)}</b><span>{T('聊到这里', `message${maxSeq === 1 ? '' : 's'} so far`)}</span></div>
        <div title={T('本群公共消息大约多少 token；每个 AI 的工具记录不算在内', "Approximate tokens in this group's public messages; each AI's tool logs aren't counted")}><b>{fmtTok(sum.totalPublicTokens)}</b><span>{T('公共内容 token', 'public tokens')}</span></div>
        <div title={T('订阅通道按 API 价格折算，不是实际扣款', 'Subscription channels are priced at API rates, not actual charges')}><b>{fmtUsd(sum.knownGroupCostUsd)}</b><span>{T('已知花费', 'known cost')}</span></div>
      </div>

      {!shown.length && <div className="empty-card">{T('这个群还没有 AI 说过话。', "No AI has spoken in this group yet.")}</div>}

      {shown.map((a: Any) => {
        const per = sum.perAgent?.find((x: Any) => x.agentId === a.id) || {};
        const lastRead = g.agentStates?.[a.id]?.lastReadSeq ?? per.lastReadSeq ?? 0;
        const lastReply = [...messages].reverse().find((m: Any) => m.agentId === a.id && m.role === 'assistant');
        const model = lastReply?.meta?.model || a.defaultModel || '';
        const cap = a.type === 'cli-codex' ? windows[model] : undefined;
        const used = typeof per.contextTokens === 'number' ? per.contextTokens : null;
        const unread = Number.isFinite(per.unreadCount)
          ? per.unreadCount
          : messages.filter((m: Any) => m.seq > lastRead && !m.ignored && m.agentId !== a.id && m.role !== 'system' && m.role !== 'error').length;
        const cache = per.totalInputTokens > 0 ? Math.round(((per.totalCachedTokens || 0) / per.totalInputTokens) * 1000) / 10 : null;
        const cost = typeof per.totalCostUsd === 'number' ? per.totalCostUsd : per.knownCostUsd;
        const pct = cap && used !== null ? Math.min(100, Math.round((used / cap) * 100)) : 0;
        return (
          <div className="ctx-who" key={a.id} style={{ '--who': whoColor(a) } as React.CSSProperties}>
            <div className="row gap-2">
              <Face agent={a} size={26} />
              <b className="ctx-who-name">{a.handle}<small>{model}</small></b>
              <button type="button" className="btn btn-secondary btn-xs" onClick={() => reset(a.id)} title={T('清掉这个 AI 的会话，从最新楼层重新开始读', "Clear this AI's session and start reading from the latest message")}>
                <Icon name="refresh" size={12} />
                {T('重开会话', 'New session')}
              </button>
            </div>
            {cap ? <div className={`ctx-bar ${pct >= 85 ? 'hot' : ''}`} role="img" aria-label={T(`已用 ${pct}%`, `${pct}% used`)}><i style={{ width: `${pct}%` }} /></div> : null}
            <p>
              {used === null ? T(<><b>会话占用未知</b>，还没读到这个通道的数据</>, <><b>Session usage unknown</b>, no data from this channel yet</>) : cap ? T(<><b>会话已用 {fmtTok(used)}</b>，上限 {fmtTok(cap)}（{pct}%）</>, <><b>Session used {fmtTok(used)}</b> of {fmtTok(cap)} ({pct}%)</>) : T(<><b>会话已用 {fmtTok(used)}</b>，这个模型没有上限数据</>, <><b>Session used {fmtTok(used)}</b>, no limit data for this model</>)}
            </p>
            <p>
              {T(<>读到 <b>#{lastRead}</b>，</>, <>Read up to <b>#{lastRead}</b>, </>)}
              {unread > 0 ? T(<>落下 {unread} 层{per.pendingUnreadTokens > 0 ? `，约 ${fmtTok(per.pendingUnreadTokens)} token` : ''}，下次 @ 时补上</>, <>{unread} behind{per.pendingUnreadTokens > 0 ? ` (~${fmtTok(per.pendingUnreadTokens)} tokens)` : ''}, caught up on next @</>) : T('没有落下的楼层', 'fully caught up')}
            </p>
            <div className="ctx-mini">
              <div title={a.isSubscription ? T('按 API 价格折算，不是实际扣款', 'Priced at API rates, not actual charges') : T('API 计费估算', 'Estimated API billing')}><b>{fmtUsd(cost)}{per.unknownCostCalls > 0 ? '+' : ''}</b>{a.isSubscription ? T('折算花费', 'est. cost') : T('API 花费', 'API cost')}</div>
              <div><b>{cache === null ? T('未知', 'N/A') : `${cache}%`}</b>{T('缓存命中', 'cache hits')}</div>
              <div><b>{T(`${per.callCount ?? 0} 次`, `${per.callCount ?? 0}`)}</b>{T('回复', (per.callCount ?? 0) === 1 ? 'reply' : 'replies')}</div>
              <div title={T('工具记录只在这个 AI 自己的会话里，不进群聊公共内容', "Tool logs stay in this AI's own session, not in the group's public context")}><b>{T(`${per.toolCallCount ?? 0} 次`, `${per.toolCallCount ?? 0}`)}</b>{T('用工具', (per.toolCallCount ?? 0) === 1 ? 'tool call' : 'tool calls')}</div>
            </div>
          </div>
        );
      })}

      <p className="ctx-foot">{T('订阅通道的花费按 API 价格折算，不是实际扣款；带「+」的表示有几次回复没拿到费用数据。', 'Subscription channel costs are priced at API rates, not actual charges. A “+” means some replies had no cost data.')}</p>
    </div>
  );
}
