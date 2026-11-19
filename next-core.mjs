// Side-effect-free helpers used by the new UI and the existing engine.
export function unreadPublicMessages(group, agentId, cursor = 0, upTo = Infinity) {
  return (group.messages || []).filter(m => m.seq > cursor && m.seq <= upTo
    && !m.ignored && m.agentId !== agentId && !['system', 'error'].includes(m.role));
}

export function createKeyedQueue() {
  const tails = new Map();
  async function withKey(key, work) {
    const previous = tails.get(key) || Promise.resolve();
    let release;
    const current = new Promise(resolve => { release = resolve; });
    tails.set(key, current);
    await previous;
    try { return await work(); }
    finally { release(); if (tails.get(key) === current) tails.delete(key); }
  }
  withKey.isBusy = key => tails.has(key);
  return withKey;
}

export async function readCompleteMarkdown(request, pageId, version) {
  let cursor = null, markdown = '', incomplete = false;
  const seen = new Set(), unknown = new Set();
  do {
    const result = await request('GET', `/pages/${pageId}/markdown?markdown_version=v2${cursor ? '&start_cursor=' + encodeURIComponent(cursor) : ''}`, null, version);
    if (typeof result.markdown !== 'string') throw new Error('Notion 没有返回 Markdown 正文');
    markdown += result.markdown;
    for (const id of result.unknown_block_ids || []) unknown.add(id);
    const next = result.next_cursor || null;
    if ((result.truncated || result.has_more) && !next) incomplete = true;
    if (next && seen.has(next)) throw new Error('Notion 分页游标重复，未读取完整内容');
    if (next) seen.add(next);
    cursor = next;
  } while (cursor);
  return { markdown, truncated: incomplete, unknown_block_ids: [...unknown], complete: !incomplete && !unknown.size };
}

export function requireCompleteMarkdown(result) {
  if (!result || typeof result.markdown !== 'string' || result.truncated || result.complete === false || result.unknown_block_ids?.length) {
    throw Object.assign(new Error('Notion 返回了不完整内容或无法还原的块；未覆盖本地文档或远端页面。请在 Notion 处理这些内容后再试。'), { status: 422, incomplete: true });
  }
  return result.markdown;
}

export function latestWritesPerPage(writes) {
  const latest = new Map();
  for (const write of writes) latest.set(write.pageId, write);
  return [...latest.values()];
}

// 一条消息里补读楼层太长时，较早的楼层改存成文件让 AI 自己读。
// agy 一条消息超过约 15 万字节会默默截掉后半截（2026-11-17 实测：23 万字节只给模型看了前 15 万），
// 它的读文件工具一次最多 46,080 字节；Codex 单条上限约 100 万字符（超了直接报错）。
export const BACKLOG_INLINE_LIMIT_BYTES = Object.freeze({ 'cli-gemini': 100_000, 'cli-codex': 900_000, 'cli-claude': 900_000 });
export const BACKLOG_FILE_CHUNK_BYTES = 40_000;

export const utf8Bytes = s => Buffer.byteLength(String(s), 'utf8');
const byteLen = utf8Bytes;

// 按字节切开超长文本，尽量在换行处断开，不切坏多字节字符
function splitTextBytes(text, maxBytes) {
  const pieces = [];
  let rest = text;
  while (byteLen(rest) > maxBytes) {
    let cut = Buffer.from(rest, 'utf8').subarray(0, maxBytes).toString('utf8').replace(/�$/, '').length;
    const nl = rest.lastIndexOf('\n', cut);
    if (nl > cut * 0.5) cut = nl + 1;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) pieces.push(rest);
  return pieces;
}

// floors: [{ seq, text }]，text 是这一楼完整的补读文字。
// 最新的楼层尽量留在消息里，其余的从旧到新装进不超过 chunkBytes 的文件。
export function planBacklogSpill(floors, { inlineBudgetBytes, chunkBytes = BACKLOG_FILE_CHUNK_BYTES } = {}) {
  const total = floors.reduce((n, f) => n + byteLen(f.text), 0);
  if (!Number.isFinite(inlineBudgetBytes) || total <= inlineBudgetBytes) return { inline: floors, files: [] };
  // 留一半预算给消息里直接给出的最新楼层，另一半给说明、当前楼层和系统提示
  const keepBudget = Math.max(0, Math.floor(inlineBudgetBytes / 2));
  let used = 0, split = floors.length;
  while (split > 0 && used + byteLen(floors[split - 1].text) <= keepBudget) used += byteLen(floors[--split].text);
  const inline = floors.slice(split);
  const files = [];
  let current = null;
  for (const floor of floors.slice(0, split)) {
    for (const piece of splitTextBytes(floor.text, chunkBytes)) {
      if (!current || byteLen(current.content) + byteLen(piece) > chunkBytes) {
        current = { fromSeq: floor.seq, toSeq: floor.seq, content: '' };
        files.push(current);
      }
      current.content += piece;
      current.toSeq = floor.seq;
    }
  }
  return { inline, files };
}
