import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateUsageCost, normalizeApiUsage, recordUsageCall, usageRecords, summarizeAgentUsage, previousUsage, codexTurns } from '../usage-accounting.mjs';

const pricing = { model: { input: 10, cached: 1, output: 50 } };
const usage = { inputTokens: 1000, cachedTokens: 500, billableOutputTokens: 100, outputTokens: 80,
  contextTokens: 1100, contextDeltaTokens: 100, measurement: 'exact' };
const makeRow = (id, overrides = {}) => ({ id, agentId: 'a', sessionId: 's', model: 'model', status: 'success',
  createdAt: `2026-01-01T00:00:0${id}.000Z`, usage, costUsd: .01, ...overrides });

test('only configured prices and measured outputs produce estimates; explicit zero is valid', () => {
  assert.equal(estimateUsageCost('model', usage, pricing), .0105);
  assert.equal(estimateUsageCost('model-2026-01-01', usage, pricing), .0105);
  for (const name of ['unknown', 'other-model', 'model-mini']) assert.equal(estimateUsageCost(name, usage, pricing), null);
  assert.equal(estimateUsageCost('model', { ...usage, billableOutputTokens: null }, pricing), null);
  assert.equal(estimateUsageCost('model', { ...usage, measurement: 'unknown' }, pricing), null);
  assert.equal(estimateUsageCost('model', { ...usage, cacheKnown: false }, pricing), null);
  assert.equal(estimateUsageCost('model', { ...usage, exactCostUsd: NaN }, pricing), .0105);
  assert.equal(estimateUsageCost('unknown', { exactCostUsd: 0 }, pricing), 0);
  assert.equal(estimateUsageCost('model', { inputTokens: 0, cachedTokens: 0, billableOutputTokens: 0 }, pricing), 0);
  assert.equal(estimateUsageCost('model', { ...usage, cachedTokens: 1001 }, pricing), null);
});

test('API receipts distinguish missing counts from actual zero and keep context separate from reasoning', () => {
  assert.equal(normalizeApiUsage(undefined).measurement, 'unknown');
  assert.equal(normalizeApiUsage({ prompt_tokens: 5 }).contextTokens, null);
  const zero = normalizeApiUsage({ prompt_tokens: 0, completion_tokens: 0 });
  assert.equal(zero.measurement, 'exact');
  assert.equal(zero.contextTokens, 0);
  const api = normalizeApiUsage({ input_tokens: 1000, output_tokens: 100,
    input_tokens_details: { cached_tokens: 500 }, output_tokens_details: { reasoning_tokens: 20 } });
  assert.equal(api.contextTokens, 1100);
  assert.equal(api.outputTokens, 80);
  assert.equal(api.billableOutputTokens, 100);
});

test('success, skip and partial failure persist once alongside legacy history', () => {
  const group = { messages: [{ id: 'old', agentId: 'a', role: 'assistant', createdAt: '2025-01-01',
    meta: { sessionId: 's', usage, costUsd: .5 } }] };
  recordUsageCall(group, makeRow('1', { messageId: 'm1' }));
  group.messages.push({ id: 'm1', role: 'assistant', agentId: 'a', meta: { usageCallId: '1', usage, costUsd: .01 } });
  recordUsageCall(group, makeRow('1', { messageId: 'm1' }));
  recordUsageCall(group, makeRow('2', { status: 'skipped' }));
  recordUsageCall(group, makeRow('3', { status: 'failed', usage: { ...usage, measurement: 'partial', contextTokens: null } }));
  assert.equal(usageRecords(group).length, 4);
  const summary = summarizeAgentUsage(group, 'a', 's');
  assert.equal(summary.callCount, 4);
  assert.equal(summary.knownCostUsd, .53);
  assert.equal(summary.totalCostUsd, null);
  assert.equal(summary.unknownCostCalls, 1);
  assert.equal(summary.contextTokens, null);
  assert.equal(previousUsage(group, 'a', 's').measurement, 'partial');
  const restored = JSON.parse(JSON.stringify(group));
  assert.deepEqual(summarizeAgentUsage(restored, 'a', 's'), summary);
});

test('latest snapshot belongs to current session and never falls back past an unknown call', () => {
  const group = { messages: [] };
  recordUsageCall(group, makeRow('1'));
  recordUsageCall(group, makeRow('2', { agentId: 'b', usage: { ...usage, contextTokens: 9999 } }));
  assert.equal(summarizeAgentUsage(group, 'a', 's').contextTokens, 1100);
  assert.equal(summarizeAgentUsage(group, 'a', null).contextTokens, null);
  assert.equal(summarizeAgentUsage(group, 'a', 'new').contextTokens, null);
  recordUsageCall(group, makeRow('3', { status: 'cancelled', usage: null, costUsd: null }));
  assert.equal(summarizeAgentUsage(group, 'a', 's').contextTokens, null);
  assert.deepEqual(previousUsage(group, 'a', 's'), {});
});

test('recording clones usage so subsequent mutation cannot alter saved receipts', () => {
  const group = {};
  const row = makeRow('1', { usage: { ...usage } });
  recordUsageCall(group, row);
  row.usage.inputTokens = 999;
  assert.equal(group.usageLedger[0].usage.inputTokens, 1000);
});

test('Codex completion without a fresh snapshot cannot reuse the prior context', () => {
  const e = (type, info) => ({ type: 'event_msg', payload: { type, info } });
  const result = codexTurns([e('task_started'), e('token_count', { total_token_usage: { input_tokens: 100 },
    last_token_usage: { total_tokens: 120 } }), e('task_complete'), e('task_started'), e('task_complete'),
    e('task_started'), e('token_count', { last_token_usage: { total_tokens: 200 } }), e('task_complete')]);
  assert.equal(result[1].contextTokens, null);
  assert.equal(result[2].contextDeltaTokens, null);
});
