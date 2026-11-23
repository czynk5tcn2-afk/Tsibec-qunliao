// 排队发送（2026-11-23）：AI 回复时把消息先放进本群的待发列表，等这轮整个结束再自动发出。
// 存在浏览器本地（键 sendQueues），结构 { [groupId]: { items: [...], paused: '' | '暂停原因' } }。

export function normalizeQueues(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, q] of Object.entries(raw)) {
    const items = Array.isArray(q?.items) ? q.items.filter(it => it && typeof it.id === 'string' && it.payload && typeof it.payload === 'object') : [];
    const paused = typeof q?.paused === 'string' ? q.paused : '';
    if (items.length || paused) out[id] = { items, paused };
  }
  return out;
}

export function queueOf(queues, id) {
  return queues[id] || { items: [], paused: '' };
}

function put(queues, id, q) {
  const next = { ...queues };
  // 队列清空就连暂停状态一起清掉，下次排队从头开始
  if (q.items.length) next[id] = q;
  else delete next[id];
  return next;
}

export function enqueue(queues, id, item) {
  const q = queueOf(queues, id);
  return put(queues, id, { ...q, items: [...q.items, item] });
}

export function removeItem(queues, id, itemId) {
  const q = queueOf(queues, id);
  return put(queues, id, { ...q, items: q.items.filter(it => it.id !== itemId) });
}

export function setPaused(queues, id, reason) {
  const q = queueOf(queues, id);
  if (!q.items.length) return queues;
  return { ...queues, [id]: { ...q, paused: reason || '' } };
}

// 该不该自动发出这一群的下一条：只看服务端的实时状态，群里没在回复、没暂停、服务在线才发
export function nextToSend(queues, id, live, { offline = false, busy = false } = {}) {
  const q = queues[id];
  if (!q?.items.length || q.paused || offline || busy) return null;
  if (!live || typeof live.running !== 'boolean') return null; // 还没读到这一群的状态，先不发
  if (live.running || live.storageError || live.approvals?.length) return null;
  return q.items[0];
}
