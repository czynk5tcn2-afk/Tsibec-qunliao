// 手机页专用的轻量接口（2026-11-22）：整份存档有几十 MB，手机不走 /api/bootstrap，
// 只拿群列表和当前群最近几十楼。内容没变时只回一个版本号，省流量。
import crypto from 'node:crypto';

const snippet = (text, n = 60) => String(text || '').replace(/[#*`>|~_]+/g, '').replace(/\s+/g, ' ').trim().slice(0, n);

function slimMessage(m) {
  return {
    id: m.id, seq: m.seq, role: m.role, agentId: m.agentId, senderHandle: m.senderHandle, senderName: m.senderName,
    content: m.content || '', createdAt: m.createdAt, ignored: Boolean(m.ignored),
    attachments: (m.attachments || []).map(a => ({ name: a.name })),
    meta: m.meta ? { model: m.meta.model, effort: m.meta.effort, durationMs: m.meta.durationMs } : undefined,
  };
}

function slimAgent(a) {
  return {
    id: a.id, handle: a.handle, name: a.name, type: a.type, color: a.color, baseAgentId: a.baseAgentId,
    models: a.models, defaultModel: a.defaultModel, defaultEffort: a.defaultEffort, efforts: a.efforts,
    modelEfforts: a.modelEfforts, apiKeySet: a.type === 'custom-api' ? Boolean(a.apiKey) : undefined,
    // 只用来判断是不是 OpenAI 官方地址（决定 API 通道能选哪些档位），不含密钥
    baseUrl: a.type === 'custom-api' && /^https:\/\/api\.openai\.com\//i.test(a.baseUrl || '') ? 'https://api.openai.com/' : undefined,
    reservedHandles: a.reservedHandles,
  };
}

function slimLive(live) {
  return {
    running: Boolean(live?.running), thinking: live?.thinking || [], queue: live?.queue || [],
    activity: live?.activity || {}, startedAt: live?.startedAt, cancelling: Boolean(live?.cancelling),
    approvals: (live?.approvals || []).length, storageError: live?.storageError || null,
  };
}

const hash = value => crypto.createHash('sha1').update(JSON.stringify(value)).digest('base64url').slice(0, 16);
const lastAt = g => g.messages?.at(-1)?.createdAt || g.createdAt || '';

export function createMobileApi({ getState, groupAgents, publicLive, sendJson }) {
  return function handleMobile(req, res, url) {
    const state = getState();
    const pathname = url.pathname;
    if (req.method !== 'GET') return false;

    if (pathname === '/api/m/overview') {
      const groups = state.groups.map(g => {
        const last = g.messages?.at(-1);
        const who = !last ? '' : last.role === 'user' ? '我' : last.senderHandle || last.senderName || '';
        return { id: g.id, name: g.name, floors: g.messages?.length || 0, lastAt: lastAt(g), lastWho: who, lastText: snippet(last?.content) };
      }).sort((a, b) => (Date.parse(b.lastAt) || 0) - (Date.parse(a.lastAt) || 0));
      sendJson(res, 200, { ok: true, groups, activeGroupId: state.activeGroupId });
      return true;
    }

    if (pathname === '/api/m/live' || pathname === '/api/m/older') {
      const gid = url.searchParams.get('groupId') || state.activeGroupId;
      const grp = state.groups.find(g => g.id === gid);
      if (!grp) { sendJson(res, 404, { error: '群聊不存在' }); return true; }
      const limit = Math.min(80, Math.max(5, Number(url.searchParams.get('limit')) || 30));
      const all = grp.messages || [];

      if (pathname === '/api/m/older') {
        const before = Number(url.searchParams.get('before')) || Infinity;
        const older = all.filter(m => m.seq < before);
        sendJson(res, 200, { ok: true, messages: older.slice(-limit).map(slimMessage), hasMore: older.length > limit });
        return true;
      }

      const agents = groupAgents(grp);
      const payload = {
        group: { id: grp.id, name: grp.name, floors: all.length },
        messages: all.slice(-limit).map(slimMessage),
        hasMore: all.length > limit,
        agents: agents.map(slimAgent),
        agentStates: Object.fromEntries(Object.entries(grp.agentStates || {}).map(([id, s]) => [id, { lastModel: s.lastModel, lastEffort: s.lastEffort }])),
        live: slimLive(publicLive(grp)),
      };
      const rev = hash(payload);
      if (url.searchParams.get('since') === rev) sendJson(res, 200, { ok: true, unchanged: true, rev, live: payload.live });
      else sendJson(res, 200, { ok: true, rev, ...payload });
      return true;
    }
    return false;
  };
}
