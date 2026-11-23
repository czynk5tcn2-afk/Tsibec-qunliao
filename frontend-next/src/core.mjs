// 在线演示站（npm run build:demo）打包时 __DEMO_ONLY__ 为 true：整站只有演示模式，不连本机服务
// eslint-disable-next-line no-undef
export const demoOnly = typeof __DEMO_ONLY__ !== 'undefined' && __DEMO_ONLY__ === true;
export const demoMode = demoOnly || new URLSearchParams(globalThis.location?.search || '').has('demo');
export const PREFIX = demoMode ? 'multi-ai-next:demo:v1:' : 'multi-ai-next:v1:';

export function read(key, fallback) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null || raw === undefined ? fallback : (JSON.parse(raw) ?? fallback);
  } catch {
    return fallback;
  }
}

export function write(key, value) {
  localStorage.setItem(PREFIX + key, JSON.stringify(value));
}

export function mergeGroup(cache, id, res) {
  return {
    ...cache,
    [id]: {
      ...cache[id],
      ...res,
      group: res.group || cache[id]?.group,
    },
  };
}

export function clamp(agent, wanted) {
  const all = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const supported = agent?.efforts || all;
  return supported.includes(wanted)
    ? wanted
    : [...supported].reverse().find((x) => all.indexOf(x) <= all.indexOf(wanted)) || supported[0];
}

export function searchMessages(messages, q, agent) {
  const keyword = String(q || '').toLowerCase();
  return (messages || []).filter(
    (m) => (!agent || m.agentId === agent) && String(m.content || '').toLowerCase().includes(keyword)
  );
}

export function followScroll(nearBottom, selection) {
  return nearBottom && !selection;
}

export function draftKey(group, file) {
  return file ? `document:${group}:${file}` : `chat:${group}`;
}


let demo;
export async function api(path, body) {
  if (demoMode) {
    demo ??= await import('./demo.mjs');
    return demo.request(path, body);
  }
  const r = await fetch(
    path,
    body
      ? {
          cache: 'no-store',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : { cache: 'no-store' }
  );
  const data = await r.json();
  if (!r.ok) throw Error(data.error || `请求失败 ${r.status}`);
  return data;
}

export function clearIfUnchanged(current, key, sent) {
  if (current[key] !== sent) return current;
  const next = { ...current };
  delete next[key];
  return next;
}

export function cumulativeCost(group, message) {
  if (Object.hasOwn(message.meta || {}, 'totalCostUsd')) return message.meta.totalCostUsd;
  const rows = (group.usageLedger || []).filter(
    (r) => r.agentId === message.agentId && r.createdAt <= message.createdAt
  );
  const linked = new Set(rows.map((r) => r.messageId).filter(Boolean));
  const old = (group.messages || []).filter(
    (m) => m.agentId === message.agentId && m.seq <= message.seq && !linked.has(m.id)
  );
  const costs = [...rows.map((r) => r.costUsd), ...old.map((m) => m.meta?.costUsd)];
  return costs.some((v) => typeof v !== 'number') ? null : costs.reduce((a, b) => a + b, 0);
}

// Restore the browser's group only while it still exists.
export function preferredGroupId(state, remembered) {
  const groups = state.groups || [];
  return groups.find(g => g.id === remembered)?.id
    || groups.find(g => g.id === state.activeGroupId)?.id
    || groups[0]?.id || '';
}
