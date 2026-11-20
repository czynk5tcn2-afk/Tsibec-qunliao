import test from 'node:test';
import assert from 'node:assert/strict';
import { agyTotals, agyTurnUsage, previousAgyTotals } from '../usage-accounting.mjs';

test('agy 累计用量减去上一轮才是这一轮', () => {
  const before = agyTotals({ input_tokens: 387695, cache_read_tokens: 2577907, output_tokens: 98541, thinking_tokens: 50000 });
  const now = agyTotals({ input_tokens: 393038, cache_read_tokens: 2747398, output_tokens: 103023, thinking_tokens: 53000 });
  assert.deepEqual(agyTurnUsage(now, before), { inputTokens: 174834, cachedTokens: 169491, outputTokens: 4482, thinkingTokens: 3000 });
  assert.equal(agyTurnUsage(now, null).inputTokens, now.input);
  // 累计值变小（会话被重置）就不减
  assert.equal(agyTurnUsage(before, now).inputTokens, before.input);
});

test('只拿同一通道同一会话、带 agy 累计值的上一条', () => {
  const t = { source: 'agy', input: 10, cached: 5, output: 2, thinking: 1 };
  const group = { messages: [], usageLedger: [
    { id: 'a', agentId: 'gemini', sessionId: 's1', status: 'success', createdAt: '1', usage: { sessionTotals: t } },
    { id: 'b', agentId: 'gemini', sessionId: 's1', status: 'failed', createdAt: '2', usage: null },
    { id: 'c', agentId: 'gemini', sessionId: 's2', status: 'success', createdAt: '3', usage: { sessionTotals: { ...t, input: 99 } } }
  ] };
  assert.deepEqual(previousAgyTotals(group, 'gemini', 's1'), t);
  assert.equal(previousAgyTotals(group, 'gemini', 's3'), null);
});
