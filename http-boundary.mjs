// Keep the HTTP boundary independent from stored state: browser payloads must
// never double as credential storage, and Host checks precede every route.
const PORT = Number(process.env.PORT || 3210); // 和 server.mjs 一样，可用 PORT 换端口
const LOCAL_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const LOOPBACKS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function validLocalRequest(req) {
  const host = req.headers.host;
  if (!LOCAL_HOSTS.has(host)) return false;
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (origin !== `http://${host}`) return false;
  } else if (!LOOPBACKS.has(req.socket?.remoteAddress)) return false;
  const contentType = req.headers['content-type'];
  return typeof contentType === 'string' && contentType.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

// Empty fields mean “leave the stored secret alone”, including older clients
// that submit an unchanged password placeholder.
export function suppliedSecret(value) {
  if (typeof value !== 'string') return undefined;
  const secret = value.trim();
  if (!secret || /[*•●…]/u.test(secret) || /^(?:已填|密钥已填|\[redacted\]|<redacted>)$/i.test(secret)) return undefined;
  return secret;
}

const STRIPPED_KEYS = new Set([
  'apiKey', 'notionToken', 'apiHistory', 'pendingApiTurn', 'promptConfig',
  'promptFingerprint', 'notionPrefetched', 'pendingPublicProgress', 'notionSyncReceipts',
]);

export function publicPayload(value, parentKey = '') {
  if (Array.isArray(value)) return value.map(item => publicPayload(item));
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (STRIPPED_KEYS.has(key) || (parentKey === 'notionConfig' && key === 'token')) continue;
    result[key] = publicPayload(item, key);
  }
  // Set flags after copying, so persisted/stale flags cannot override truth.
  if (Object.hasOwn(value, 'apiKey')) result.apiKeySet = Boolean(value.apiKey);
  if (Object.hasOwn(value, 'notionToken')) result.notionTokenSet = Boolean(value.notionToken);
  if (Object.hasOwn(value, 'apiHistory') || Object.hasOwn(value, 'pendingApiTurn')) {
    result.apiHistorySet = Boolean(value.apiHistory?.length || value.pendingApiTurn?.messages?.length);
  }
  if (parentKey === 'notionConfig' && Object.hasOwn(value, 'token')) result.tokenSet = Boolean(value.token);
  return result;
}

// Only fields consumed by the browser UI. Personal model history, prompt
// fingerprints, full usage receipts and sync bookkeeping stay on the server.
export function liveGroupPayload(group) {
  const result = {};
  for (const key of ['id', 'name', 'createdAt', 'nextSeq', 'messages', 'notionConfig', 'freeTalk', 'agentInstances']) {
    if (Object.hasOwn(group, key)) result[key] = group[key];
  }
  // Historical messages without meta.totalCostUsd still calculate their running
  // total in the UI; keep only those ledger columns, never raw receipts.
  if (Array.isArray(group.usageLedger)) result.usageLedger = group.usageLedger.map(row => ({
    agentId: row.agentId, createdAt: row.createdAt, messageId: row.messageId, costUsd: row.costUsd,
  }));
  result.agentStates = Object.fromEntries(Object.entries(group.agentStates || {}).map(([id, state]) => [id, {
    sessionId: state.sessionId ?? null,
    lastReadSeq: state.lastReadSeq ?? 0,
    lastModel: state.lastModel,
    lastEffort: state.lastEffort,
    apiHistorySet: Boolean(state.apiHistory?.length || state.pendingApiTurn?.messages?.length),
  }]));
  return publicPayload(result);
}
