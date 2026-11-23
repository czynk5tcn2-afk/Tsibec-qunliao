// 把一个通道的模型列表分成「常用」和「更早的型号」，只用于界面排列，不改模型目录。
// 两组都按版本号从新到旧排（新出的排最前），没有版本号的排最后。
// 用户指定了常用型号的通道（2026-11-18；Gemini 2026-11-23 加 Neon 并设为默认）：只露出这些型号，加上同家族里比它们更新的新型号，其余折叠。
// 没指定的通道：同家族里大版本等于最高的算新；新的太多（超过 12 个）时只留离最高版本 0.2 以内的。
// 默认型号和当前选中的型号总在常用一组。

export const PINNED_MODELS = {
  chatgpt: ['gpt-6.2-astra'],
  'chatgpt-api': ['gpt-6.2-astra'],
  claude: ['claude-opus-5-5'],
  gemini: ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-argon'],
};

export function modelVersion(id) {
  const s = String(id || '').toLowerCase();
  const family = (s.match(/^[a-z]+/) || [''])[0];
  const rest = s.slice(family.length);
  const m = rest.match(/(?<!\d)(\d+)(?:[.-](\d{1,2})(?!\d))?(?![\db])/);
  if (!m || Number(m[1]) >= 100) return { family, version: null }; // 日期后缀、参数量（120b）不算版本
  return { family, version: Number(m[1]) + (m[2] ? Number('0.' + m[2]) : 0) };
}

// 主家族（默认型号所在的）排前，其他家族按出现顺序；同家族按版本从新到旧，同版本按常用顺序。
export function newestFirst(list, prefer = []) {
  const main = modelVersion(prefer[0] || list[0]).family;
  const famRank = new Map([[main, 0]]);
  for (const id of list) { const f = modelVersion(id).family; if (!famRank.has(f)) famRank.set(f, famRank.size); }
  const pri = (id) => { const i = prefer.indexOf(id); return i < 0 ? prefer.length : i; };
  const info = list.map((id, i) => ({ id, i, ...modelVersion(id) }));
  info.sort((a, b) => famRank.get(a.family) - famRank.get(b.family)
    || (a.version === null) - (b.version === null) || (b.version ?? 0) - (a.version ?? 0)
    || pri(a.id) - pri(b.id) || a.i - b.i);
  return info.map((x) => x.id);
}

export function splitModels(models, keep = [], agentKey = '') {
  const list = Array.from(new Set((models || []).filter(Boolean)));
  const info = list.map((id) => ({ id, ...modelVersion(id) }));
  const freshSet = new Set();
  if (PINNED_MODELS[agentKey]) {
    // 「更新」以指定的常用型号为准，即使这个通道暂时还没有它（如 API 还没上 6.2）
    const top = {};
    for (const id of PINNED_MODELS[agentKey]) {
      const { family, version } = modelVersion(id);
      if (version !== null) top[family] = Math.max(top[family] ?? -1, version);
      if (list.includes(id)) freshSet.add(id);
    }
    for (const x of info) if (x.version !== null && top[x.family] !== undefined && x.version > top[x.family]) freshSet.add(x.id);
  } else {
    const top = {};
    for (const x of info) if (x.version !== null) top[x.family] = Math.max(top[x.family] ?? -1, x.version);
    let fresh = info.filter((x) => x.version !== null && Math.floor(x.version) === Math.floor(top[x.family]));
    if (fresh.length > 12) fresh = fresh.filter((x) => x.version >= top[x.family] - 0.2);
    for (const x of fresh) freshSet.add(x.id);
  }
  for (const k of keep) if (k && list.includes(k)) freshSet.add(k);
  const sorted = newestFirst(list, [...(PINNED_MODELS[agentKey] || []).filter((id) => list.includes(id)), ...keep.filter(Boolean)]);
  return {
    recent: sorted.filter((id) => freshSet.has(id)),
    older: sorted.filter((id) => !freshSet.has(id)),
  };
}
