import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function records(file) {
  if (!file || !fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

export function tokenDelta(total, before = {}) {
  return Object.fromEntries(['input_tokens', 'cached_input_tokens', 'output_tokens'].map(key =>
    [key, Math.max(0, (total[key] || 0) - (before[key] || 0))]));
}

// total_token_usage 是整个会话的累计计量；last_token_usage 是最近一次模型请求。
export function codexTurns(events) {
  const turns = [];
  let totals = {}, before = {}, context = null, beforeContext = null, hasSnapshot = false;
  for (const event of events) {
    const p = event.payload;
    if (event.type !== 'event_msg' || !p) continue;
    if (p.type === 'task_started') {
      before = totals;
      beforeContext = context;
      hasSnapshot = false;
    }
    if (p.type === 'token_count' && p.info) {
      totals = p.info.total_token_usage || totals;
      context = p.info.last_token_usage?.total_tokens ?? null;
      hasSnapshot = Number.isFinite(context) && context >= 0;
    }
    if (p.type === 'task_complete') {
      turns.push({ timestamp: event.timestamp, totals, delta: tokenDelta(totals, before),
        contextTokens: hasSnapshot ? context : null,
        contextDeltaTokens: !hasSnapshot || (turns.length && beforeContext == null) ? null : context - (beforeContext ?? 0) });
      if (!hasSnapshot) context = null;
    }
  }
  return turns;
}

export function readCodexTurns(sessionId) {
  if (!sessionId) return [];
  const root = path.join(os.homedir(), '.codex/sessions');
  if (!fs.existsSync(root)) return [];
  const file = [...fs.globSync(`**/*-${sessionId}.jsonl`, { cwd: root })][0];
  return codexTurns(records(file && path.join(root, file)));
}

export function claudeContext(events) {
  return events.flatMap(event => {
    const u = event.message?.usage;
    if (event.type !== 'assistant' || !u) return [];
    return [{ timestamp: event.timestamp,
      contextTokens: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0)
        + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0) }];
  });
}

export function readClaudeContexts(sessionId, filesDir) {
  if (!sessionId) return [];
  const project = filesDir.replace(/[^a-zA-Z0-9]/g, '-');
  return claudeContext(records(path.join(os.homedir(), '.claude/projects', project, `${sessionId}.jsonl`)));
}

export function previousUsage(group, agentId, sessionId) {
  if (!sessionId) return {};
  const last = usageRecords(group).filter(r => r.agentId === agentId && r.sessionId === sessionId).at(-1);
  return last?.usage || {};
}

// agy 报的用量是整段会话累计的（input_tokens 还不含缓存命中），按会话减去上一轮的累计才是这一轮
export function agyTotals(raw) {
  if (!raw || raw.input_tokens == null) return null;
  const cached = raw.cache_read_tokens || 0;
  return { source: 'agy', input: raw.input_tokens + cached, cached, output: raw.output_tokens || 0, thinking: raw.thinking_tokens || 0 };
}

export function previousAgyTotals(group, agentId, sessionId) {
  if (!sessionId) return null;
  return usageRecords(group).filter(r => r.agentId === agentId && r.sessionId === sessionId
    && r.usage?.sessionTotals?.source === 'agy').at(-1)?.usage.sessionTotals || null;
}

export function agyTurnUsage(totals, before) {
  const keys = ['input', 'cached', 'output', 'thinking'];
  const base = before && keys.every(k => totals[k] >= (before[k] || 0)) ? before : {};
  const d = Object.fromEntries(keys.map(k => [k, totals[k] - (base[k] || 0)]));
  return { inputTokens: d.input, cachedTokens: d.cached, outputTokens: d.output, thinkingTokens: d.thinking };
}

export function codexUsage(total, before, replyTokens, toolTokens, snapshot) {
  const delta = snapshot?.delta || tokenDelta(total, before);
  return {
    inputTokens: delta.input_tokens,
    cachedTokens: delta.cached_input_tokens,
    outputTokens: replyTokens,
    billableOutputTokens: delta.output_tokens,
    privateToolTokens: Math.max(toolTokens, delta.output_tokens - replyTokens, 0),
    sessionTotals: total,
    measurement: 'exact',
    contextTokens: snapshot?.contextTokens ?? null,
    contextDeltaTokens: snapshot?.contextDeltaTokens ?? null
  };
}

// 旧回复保留其时点的快照；补齐本机日志后按单轮计量重新算价。
export function repairUsageHistory(state, { filesDirFor, calculateCost, estimateTokens }) {
  const codexLogs = new Map(), claudeLogs = new Map();
  for (const group of state.groups) {
    const previous = new Map();
    for (const message of group.messages) {
      const meta = message.meta, usage = meta?.usage;
      if (!usage) continue;
      const agent = state.agents.find(a => a.id === message.agentId);
      const key = `${message.agentId}:${meta.sessionId}`;
      const before = previous.get(key) || {};
      if (agent?.type === 'cli-codex' && !usage.sessionTotals && meta.sessionId) {
        if (!codexLogs.has(meta.sessionId)) codexLogs.set(meta.sessionId, readCodexTurns(meta.sessionId));
        const snapshot = codexLogs.get(meta.sessionId).find(t => t.totals.input_tokens === usage.inputTokens
          && t.totals.cached_input_tokens === usage.cachedTokens);
        const total = snapshot?.totals || {
          input_tokens: usage.inputTokens, cached_input_tokens: usage.cachedTokens,
          output_tokens: (usage.outputTokens || 0) + (usage.privateToolTokens || 0)
        };
        Object.assign(usage, codexUsage(total, before.sessionTotals, usage.outputTokens || estimateTokens(message.content),
          (usage.privateToolCalls || []).reduce((n, c) => n + (c.tokens || 0), 0), snapshot));
        meta.costUsd = calculateCost(meta.model, usage);
      }
      if (agent?.type === 'cli-claude' && usage.sessionCostUsd === undefined && typeof usage.exactCostUsd === 'number') {
        usage.sessionCostUsd = usage.exactCostUsd;
        usage.exactCostUsd = Math.max(0, usage.sessionCostUsd - (before.sessionCostUsd || 0));
        if (!claudeLogs.has(meta.sessionId)) claudeLogs.set(meta.sessionId,
          readClaudeContexts(meta.sessionId, filesDirFor(group.id)));
        const snapshot = claudeLogs.get(meta.sessionId).findLast(t => t.timestamp <= message.createdAt);
        usage.contextTokens = snapshot?.contextTokens ?? null;
        usage.contextDeltaTokens = usage.contextTokens == null ? null
          : before.contextTokens == null && previous.has(key) ? null : usage.contextTokens - (before.contextTokens || 0);
        meta.costUsd = calculateCost(meta.model, usage);
      }
      // Reprice old fallback estimates under the current configured-model policy.
      // Reliable receipt fields survive; unknown models and missing measurements stay unknown.
      meta.costUsd = calculateCost(meta.model, usage);
      previous.set(key, usage);
    }
  }
}

const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

// A missing receipt is not a zero-token receipt. Zero itself remains valid.
export function normalizeApiUsage(raw) {
  const u = raw || {};
  const inputTokens = u.input_tokens ?? u.prompt_tokens;
  const billableOutputTokens = u.output_tokens ?? u.completion_tokens;
  const cachedTokens = u.input_tokens_details?.cached_tokens ?? u.prompt_tokens_details?.cached_tokens
    ?? u.prompt_cache_hit_tokens ?? 0;
  const reasoningTokens = u.output_tokens_details?.reasoning_tokens ?? u.completion_tokens_details?.reasoning_tokens ?? 0;
  const known = nonnegative(inputTokens) && nonnegative(billableOutputTokens);
  return {
    inputTokens: nonnegative(inputTokens) ? inputTokens : null,
    cachedTokens: nonnegative(cachedTokens) ? cachedTokens : null,
    outputTokens: nonnegative(billableOutputTokens) ? Math.max(0, billableOutputTokens - reasoningTokens) : null,
    billableOutputTokens: nonnegative(billableOutputTokens) ? billableOutputTokens : null,
    billablePrivateTokens: nonnegative(reasoningTokens) ? reasoningTokens : null,
    contextTokens: known ? inputTokens + billableOutputTokens : null,
    cacheKnown: known,
    measurement: known ? 'exact' : 'unknown'
  };
}

export function estimateUsageCost(model = '', usage = {}, pricing = {}) {
  if (!usage) return null;
  if (nonnegative(usage.exactCostUsd)) return usage.exactCostUsd;
  if (usage.measurement === 'unknown' || usage.cacheKnown === false) return null;
  // Exact model or a dated version suffix only: a similarly named model is not a price match.
  const key = Object.keys(pricing).sort((a, b) => b.length - a.length).find(k =>
    model.toLowerCase() === k.toLowerCase() ||
    (model.toLowerCase().startsWith(k.toLowerCase() + '-') && /^\d{4}-?\d{2}-?\d{2}$/.test(model.slice(k.length + 1))));
  const rate = key && pricing[key];
  const input = usage.inputTokens, cached = usage.cachedTokens ?? 0;
  const output = usage.billableOutputTokens;
  if (!rate || ![input, cached, output, rate.input, rate.output].every(nonnegative)
    || cached > input || (cached > 0 && !nonnegative(rate.cached))) return null;
  return Number((((input - cached) * rate.input + cached * (rate.cached || 0) + output * rate.output) / 1e6).toFixed(6));
}

// One durable ledger row per app invocation. Re-saving the same id updates, never doubles it.
export function recordUsageCall(group, record) {
  if (!record?.id || !record.agentId) throw new Error('Usage call requires id and agentId');
  if (!['success', 'skipped', 'failed', 'cancelled'].includes(record.status)) throw new Error('Invalid usage call status');
  group.usageLedger ||= [];
  const row = { ...record, usage: record.usage ? structuredClone(record.usage) : null,
    costUsd: nonnegative(record.costUsd) ? record.costUsd : null };
  const index = group.usageLedger.findIndex(r => r.id === row.id);
  if (index < 0) group.usageLedger.push(row);
  else group.usageLedger[index] = row;
  return row;
}

// Ledger rows supersede linked history. Legacy messages remain readable without a migration write.
export function usageRecords(group) {
  const ledger = [...new Map((group.usageLedger || []).filter(r => r?.id).map(r => [r.id, r])).values()];
  const ids = new Set(ledger.map(r => r.id));
  const messageIds = new Set(ledger.map(r => r.messageId).filter(Boolean));
  const history = (group.messages || []).flatMap((m, index) => {
    if (!m.agentId || (!m.meta?.usage && m.meta?.costUsd == null && !['assistant', 'error'].includes(m.role))) return [];
    if (ids.has(m.meta?.usageCallId) || messageIds.has(m.id)) return [];
    return [{ id: m.meta?.usageCallId || `legacy:${m.id || index}`, messageId: m.id, agentId: m.agentId,
      sessionId: m.meta?.sessionId, model: m.meta?.model, createdAt: m.createdAt,
      status: m.role === 'error' ? 'failed' : 'success', usage: m.meta?.usage || null,
      costUsd: nonnegative(m.meta?.costUsd) ? m.meta.costUsd : null, legacy: true }];
  });
  return [...history, ...ledger].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

export function summarizeAgentUsage(group, agentId, sessionId) {
  const rows = usageRecords(group).filter(r => r.agentId === agentId);
  const latest = sessionId ? rows.filter(r => r.sessionId === sessionId).at(-1) : null;
  const latestUsage = latest?.usage;
  const knownCostUsd = rows.reduce((sum, r) => sum + (nonnegative(r.costUsd) ? r.costUsd : 0), 0);
  const unknownCostCalls = rows.filter(r => !nonnegative(r.costUsd) || r.usage?.measurement === 'partial').length;
  const sum = key => rows.reduce((n, r) => n + (nonnegative(r.usage?.[key]) ? r.usage[key] : 0), 0);
  return {
    callCount: rows.length,
    knownCostUsd: Number(knownCostUsd.toFixed(6)),
    totalCostUsd: unknownCostCalls ? null : Number(knownCostUsd.toFixed(6)),
    unknownCostCalls,
    unknownUsageCalls: rows.filter(r => !r.usage || ['unknown', 'partial'].includes(r.usage.measurement)).length,
    contextTokens: nonnegative(latestUsage?.contextTokens) ? latestUsage.contextTokens : null,
    contextDeltaTokens: typeof latestUsage?.contextDeltaTokens === 'number' && Number.isFinite(latestUsage.contextDeltaTokens)
      ? latestUsage.contextDeltaTokens : null,
    contextMeasuredAt: nonnegative(latestUsage?.contextTokens) ? latest.createdAt || null : null,
    totalInputTokens: sum('inputTokens'), totalCachedTokens: sum('cachedTokens'),
    publicReplyTokens: sum('outputTokens'), privateToolTokens: sum('privateToolTokens'),
    billableOutputTokens: sum('billableOutputTokens'),
    toolCallCount: rows.reduce((n, r) => n + (r.usage?.privateToolCalls?.length || 0), 0)
  };
}
