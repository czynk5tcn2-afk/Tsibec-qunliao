import { serverContext } from './vm-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { codexTurns, codexUsage, claudeContext, previousUsage, repairUsageHistory, estimateUsageCost } from '../usage-accounting.mjs';
import { claudeResult } from '../reply-runtime.mjs';

const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const serverFn = name => server.match(new RegExp(`^function ${name}\\([^]*?^}`, 'm'))[0];
const pricing = { 'gpt-6-astra': { input: 10, cached: 1, output: 50 } };
const costContext = serverContext({ estimateUsageCost, loadDynamicCatalog: () => ({ pricing }) });
vm.runInContext(serverFn('calculateCostUsd'), costContext);
const calculateCost = costContext.calculateCostUsd;

test('CLI 回复落盘前使用本轮 token 与费用，精确输出不受正文估算影响', async () => {
  const before = { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 100 };
  const after = { input_tokens: 3500, cached_input_tokens: 3100, output_tokens: 200 };
  const snapshot = { totals: after, delta: { input_tokens: 2500, cached_input_tokens: 2300, output_tokens: 100 },
    contextTokens: 1380, contextDeltaTokens: 280 };
  const group = { id: 'group', messages: [{ agentId: 'a', meta: { sessionId: 'session',
    usage: { sessionTotals: before, sessionCostUsd: 1, contextTokens: 1100 } } }] };
  let reads = 0;
  const c = serverContext({ fs, os, path, crypto, group, previousUsage, codexUsage, claudeResult,
    ensureGroupFilesDir: () => os.tmpdir(), estimateTokens: () => 150,
    CLI_PATHS: { codex: 'codex', claude: 'claude' }, CLAUDE_NOTION_READ_TOOLS: [],
    readCodexTurns: () => ++reads === 1 ? [{ totals: before }] : [snapshot],
    readClaudeContexts: () => [{ timestamp: new Date().toISOString(), contextTokens: 1380 }],
    runSpawn: async () => ({ code: 0, stderr: '', stdout: [
      { type: 'thread.started', thread_id: 'session' },
      { type: 'item.completed', item: { type: 'agent_message', text: '回答' } },
      { type: 'turn.completed', usage: after }
    ].map(x => JSON.stringify(x)).join('\n') }) });
  vm.runInContext(['invokeCodexCli', 'invokeClaudeCli'].map(name =>
    server.match(new RegExp(`^async function ${name}\\([^]*?^}`, 'm'))[0]).join('\n'), c);
  const args = { group, agent: { id: 'a', cleanPrompt: false }, agentState: { sessionId: 'session' },
    promptText: '问题', skillDirs: [] };
  const codex = await c.invokeCodexCli(args);
  assert.equal(codex.usage.inputTokens, 2500);
  assert.equal(codex.usage.billableOutputTokens, 100);
  assert.equal(codex.usage.contextTokens, 1380);
  c.runSpawn = async () => ({ code: 0, stderr: '', stdout: JSON.stringify({ type: 'result',
    result: '回答', session_id: 'session', total_cost_usd: 1.2,
    usage: { input_tokens: 20, cache_read_input_tokens: 1200, output_tokens: 100 } }) });
  const claude = await c.invokeClaudeCli(args);
  assert.equal(claude.usage.inputTokens, 1220);
  assert.ok(Math.abs(claude.usage.exactCostUsd - 0.2) < 1e-10);
  assert.equal(claude.usage.contextDeltaTokens, 280);
});

test('Codex 恢复会话按轮差分，工具多次请求不累加成上下文，压缩可减少上下文', () => {
  const event = (type, info) => ({ type: 'event_msg', payload: { type, info } });
  const usage = (input, cache, output, context) => event('token_count', {
    total_token_usage: { input_tokens: input, cached_input_tokens: cache, output_tokens: output },
    last_token_usage: { total_tokens: context }
  });
  const turns = codexTurns([
    event('task_started'), usage(1000, 800, 100, 1100), event('task_complete'),
    event('task_started'), usage(2200, 1900, 120, 1220), usage(3500, 3100, 200, 1380), event('task_complete'),
    event('task_started'), usage(4000, 3100, 250, 550), event('task_complete')
  ]);
  assert.deepEqual(turns[1].delta, { input_tokens: 2500, cached_input_tokens: 2300, output_tokens: 100 });
  assert.equal(turns[1].contextTokens, 1380);
  assert.equal(turns[1].contextDeltaTokens, 280);
  assert.equal(turns[2].contextDeltaTokens, -830);
  const result = codexUsage(turns[1].totals, turns[0].totals, 150, 4000, turns[1]);
  assert.equal(result.billableOutputTokens, 100);
  assert.equal(calculateCost('gpt-6-astra', result), 0.0093);
  assert.equal(calculateCost('gpt-6-astra', { ...result, exactCostUsd: 0 }), 0);
});

test('Claude 上下文只取一次请求的输入、缓存和输出', () => {
  const result = claudeContext([{ type: 'assistant', timestamp: 'now', message: { usage: {
    input_tokens: 4, cache_creation_input_tokens: 4444, cache_read_input_tokens: 150128, output_tokens: 2882
  } } }]);
  assert.equal(result[0].contextTokens, 157458);
});

test('历史累计按 AI 和会话拆开，Claude token 不做差分，重启不重复修正', () => {
  const m = (agentId, sessionId, inputTokens, cachedTokens, outputTokens, privateToolTokens, exactCostUsd) => ({
    agentId, content: '', meta: { sessionId, model: 'gpt-6-astra', costUsd: 999,
      usage: { inputTokens, cachedTokens, outputTokens, privateToolTokens, ...(exactCostUsd == null ? {} : { exactCostUsd }) } }
  });
  const state = { agents: [{ id: 'a', type: 'cli-codex' }, { id: 'b', type: 'cli-claude' }], groups: [{ id: 'group', messages: [
    m('a', 'test-usage-a', 1000, 800, 100, 0), m('b', 'test-usage-b', 500, 200, 100, 0, 1),
    m('a', 'test-usage-a', 3500, 3100, 150, 50), m('b', 'test-usage-b', 600, 300, 100, 0, 1.2),
    m('a', 'test-usage-new', 300, 0, 10, 0), m('b', 'test-usage-new', 600, 300, 100, 0, 0.3)
  ] }] };
  const options = { filesDirFor: () => '/nonexistent', calculateCost, estimateTokens: () => 0 };
  repairUsageHistory(state, options);
  const rows = state.groups[0].messages;
  assert.equal(rows[2].meta.usage.inputTokens, 2500);
  assert.equal(rows[3].meta.usage.inputTokens, 600);
  assert.ok(Math.abs(rows[3].meta.costUsd - 0.2) < 1e-10);
  assert.equal(rows[4].meta.usage.inputTokens, 300);
  assert.equal(rows[5].meta.costUsd, 0.3);
  assert.equal(rows[2].meta.usage.contextTokens, null);
  const once = structuredClone(state);
  repairUsageHistory(state, options);
  assert.deepEqual(state, once);
});
