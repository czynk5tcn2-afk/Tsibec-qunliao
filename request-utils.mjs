import { suppliedSecret } from './http-boundary.mjs';
import { modelIds, mergeModelEdits, editModelList } from './frontend-next/src/model-catalog.mjs';
export const MAX_JSON_BODY_BYTES = 20 * 1024 * 1024; // 3 MiB attachments, up to 6x JSON escaping, plus envelope.
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
export function readBoundedJson(req, limit = MAX_JSON_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let bytes = 0, chunks = [], settled = false;
    const fail = error => { if (settled) return; settled = true; chunks = []; reject(error); };
    // Even after early rejection keep an error listener while draining the socket.
    req.on('error', fail);
    const declared = req.headers?.['content-length'];
    if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
      fail(bad('请求体超过 20 MiB 上限', 413)); req.resume(); return;
    }
    req.on('data', chunk => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > limit) { fail(bad('请求体超过 20 MiB 上限', 413)); return; }
      chunks.push(buffer);
    });
    req.on('end', () => {
      if (settled) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const value = raw ? JSON.parse(raw) : {};
        if (!value || Array.isArray(value) || typeof value !== 'object') throw bad('JSON 请求体必须为对象');
        settled = true; chunks = []; resolve(value);
      } catch { fail(bad('请求体不是有效的 JSON 对象')); }
    });
    req.on('aborted', () => fail(bad('请求已中断')));
    req.on('close', () => { if (!req.complete) fail(bad('请求未完整接收')); });
  });
}
export function batchAgentSettings(agents, { updates, globalCleanPrompt } = {}) {
  if (updates !== undefined && !Array.isArray(updates)) throw bad('updates 必须为数组');
  if (globalCleanPrompt !== undefined && typeof globalCleanPrompt !== 'boolean') throw bad('globalCleanPrompt 必须为布尔值');
  const next = structuredClone(agents);
  if (globalCleanPrompt !== undefined) for (const agent of next) agent.cleanPrompt = globalCleanPrompt;
  for (const update of updates || []) {
    if (!update || Array.isArray(update) || typeof update !== 'object' || typeof update.id !== 'string') throw bad('通道更新格式错误');
    const agent = next.find(a => a.id === update.id);
    if (!agent) throw bad('通道不存在');
    for (const field of ['apiKey', 'baseUrl', 'systemPrompt']) if (update[field] !== undefined && typeof update[field] !== 'string') throw bad(`${field} 必须为文本`);
    if (update.cleanPrompt !== undefined && typeof update.cleanPrompt !== 'boolean') throw bad('cleanPrompt 必须为布尔值');
    for (const field of ['models', 'expectedModels']) {
      const value = update[field];
      if (value !== undefined && !(typeof value === 'string' || Array.isArray(value) && value.every(x => typeof x === 'string'))) throw bad(`${field} 必须为模型列表`);
    }
    const secret = suppliedSecret(update.apiKey);
    if (secret) agent.apiKey = secret;
    if (update.baseUrl !== undefined) agent.baseUrl = update.baseUrl.trim();
    if (update.models !== undefined) {
      const models = update.expectedModels !== undefined ? mergeModelEdits(agent.models, update.expectedModels, update.models) : modelIds(update.models);
      if (!models.length) throw bad('每个通道至少保留一个模型');
      editModelList(agent, models);
    }
    if (update.systemPrompt !== undefined) agent.systemPrompt = update.systemPrompt;
    if (update.cleanPrompt !== undefined) agent.cleanPrompt = update.cleanPrompt;
  }
  return next;
}
export function createStaleCache(initial, loader, { ttl = 30000, now = Date.now } = {}) {
  let value = initial, updatedAt = -Infinity, pending;
  const refresh = () => {
    if (!pending) pending = Promise.resolve().then(loader).then(next => { value = next; updatedAt = now(); return value; }).finally(() => { pending = undefined; });
    return pending;
  };
  return { get() { if (now() - updatedAt >= ttl) void refresh().catch(() => { updatedAt = now(); }); return value; }, refresh };
}

// 一个通道存两套接入（如官方 / 百炼），互换地址、密钥、模型和名字，@名字和群里的会话不变（2026-11-20 Kimi、GLM 官方额度用完改走百炼）
const PROVIDER_FIELDS = ['name', 'baseUrl', 'apiKey', 'models', 'excludedModels', 'defaultModel', 'providerLabel'];
export function swapAgentProvider(agent) {
  const alt = agent?.altProvider;
  if (!alt || !alt.baseUrl || !modelIds(alt.models).length) throw bad('这个通道没有备用接入');
  const current = Object.fromEntries(PROVIDER_FIELDS.map(key => [key, structuredClone(agent[key])]));
  const next = { ...agent };
  for (const key of PROVIDER_FIELDS) {
    if (alt[key] === undefined) delete next[key];
    else next[key] = structuredClone(alt[key]);
  }
  next.altProvider = current;
  return next;
}
