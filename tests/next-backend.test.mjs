import { serverContext } from './vm-fixture.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { AsyncLocalStorage } from 'node:async_hooks';
import { suppliedSecret } from "../http-boundary.mjs";
import * as core from '../next-core.mjs';
import * as accounting from '../usage-accounting.mjs';

const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const fn = name => source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^}`, 'm'))[0];
const plain = obj => JSON.parse(JSON.stringify(obj));

// Fixtures only: never import/start server or access user state/real Notion.
test('unread floors exclude own replies, hidden messages, system/errors and out-of-range floors', () => {
  const messages = [
    { seq: 1, role: 'user' }, { seq: 2, role: 'assistant', agentId: 'a' },
    { seq: 3, role: 'assistant', agentId: 'b', ignored: true }, { seq: 4, role: 'system' },
    { seq: 5, role: 'error' }, { seq: 6, role: 'assistant', agentId: 'b' }, { seq: 7, role: 'user' }
  ];
  assert.deepEqual(core.unreadPublicMessages({ messages }, 'a', 1, 6).map(m => m.seq), [6]);
});

test('explicit reply includes public floor across cursor but never private tools or disabled document bodies', () => {
  const c = serverContext({ ...core, estimateTokens: s => s.length });
  vm.runInContext(['buildCleanSystemInstructions', 'publicMessageText', 'buildIncrementalPrompt'].map(fn).join('\n'), c);
  const group = { sharedDocsEnabled: false, messages: [
    { seq: 1, role: 'assistant', agentId: 'a', senderHandle: 'A', content: '公开结论<file path="secret.md">文件秘密</file>', meta: { usage: { privateToolCalls: [{ text: '私人工具秘密' }] } } },
    { seq: 2, role: 'assistant', agentId: 'b', content: '其他旧消息' },
    { seq: 3, role: 'user', content: '请展开', meta: { replyToSeq: 1 } }
  ] };
  const args = { group, agent: { id: 'a' }, agentState: { sessionId: 's', lastReadSeq: 2, sharedDocsEnabled: false }, upToSeq: 3 };
  const prompt = c.buildIncrementalPrompt(args);
  assert.match(prompt.fullPrompt, /明确引用楼层 #1/);
  assert.match(prompt.fullPrompt, /公开结论/);
  assert.doesNotMatch(prompt.fullPrompt, /私人工具秘密|文件秘密|其他旧消息/);
  assert.equal(prompt.unreadCount, 0);
  group.messages[0].ignored = true;
  assert.doesNotMatch(c.buildIncrementalPrompt(args).fullPrompt, /明确引用/);
  group.messages[0].ignored = false;
  group.messages[2].ignored = true;
  assert.doesNotMatch(c.buildIncrementalPrompt(args).fullPrompt, /明确引用/);
});

test('long backlog spills older floors into readable files instead of being silently cut by agy', () => {
  const c = serverContext({ ...core, estimateTokens: s => s.length });
  vm.runInContext(['buildCleanSystemInstructions', 'publicMessageText', 'buildIncrementalPrompt'].map(fn).join('\n'), c);
  const messages = Array.from({ length: 69 }, (_, i) => ({ seq: i + 1, role: i % 2 ? 'assistant' : 'user', agentId: 'claude', senderHandle: 'Claude', content: `第${i + 1}楼` + '长'.repeat(i === 10 ? 60000 : 1100) }));
  messages.push({ seq: 70, role: 'user', content: '继续我刚才说的' });
  const group = { name: '分析', messages };
  const gemini = c.buildIncrementalPrompt({ group, agent: { id: 'g', type: 'cli-gemini', handle: 'Gemini' }, agentState: {}, upToSeq: 70, spillDir: '/tmp/x' });
  assert.ok(gemini.spillFiles.length > 1);
  assert.ok(Buffer.byteLength(gemini.fullPrompt) < core.BACKLOG_INLINE_LIMIT_BYTES['cli-gemini']);
  for (const f of gemini.spillFiles) assert.ok(Buffer.byteLength(f.content) <= core.BACKLOG_FILE_CHUNK_BYTES);
  for (const f of gemini.spillFiles) assert.match(gemini.fullPrompt, new RegExp(`/tmp/x/${f.name}`));
  const allText = gemini.spillFiles.map(f => f.content).join('') + gemini.fullPrompt;
  for (const m of messages.slice(0, 69)) assert.ok(allText.includes(m.content), `#${m.seq} 丢了`);
  assert.match(gemini.fullPrompt, /【当前楼层 #70 我】：\n继续我刚才说的$/);
  assert.match(gemini.fullPrompt, /已读补读文件 \d+ 个/);
  const claude = c.buildIncrementalPrompt({ group, agent: { id: 'c', type: 'cli-claude', handle: 'Claude' }, agentState: {}, upToSeq: 70 });
  assert.equal(claude.spillFiles.length, 0);
  const api = c.buildIncrementalPrompt({ group, agent: { id: 'a', type: 'api', handle: 'API' }, agentState: {}, upToSeq: 70 });
  assert.equal(api.spillFiles.length, 0);
});

test('keyed lease serializes same target, allows different targets and releases after rejection', async () => {
  const withKey = core.createKeyedQueue(), seen = [];
  let release;
  const first = withKey('a', async () => { seen.push('a1'); await new Promise(r => { release = r; }); throw new Error('failed'); });
  const rejected = assert.rejects(first, /failed/);
  const second = withKey('a', () => seen.push('a2'));
  await withKey('b', () => seen.push('b'));
  assert.deepEqual(seen, ['a1', 'b']);
  release();
  await rejected;
  await second;
  await withKey('a', () => seen.push('a3'));
  assert.deepEqual(seen, ['a1', 'b', 'a2', 'a3']);
});

test('Markdown pagination preserves long content and reports incomplete or unknown blocks', async () => {
  const urls = [], long = '长'.repeat(40000);
  const results = [{ markdown: long, has_more: true, next_cursor: 'a b' }, { markdown: '\n尾段', complete: true }];
  const complete = await core.readCompleteMarkdown(async (method, url) => { urls.push(url); return results.shift(); }, 'page', 'version');
  assert.equal(core.requireCompleteMarkdown(complete), long + '\n尾段');
  assert.match(urls[1], /start_cursor=a%20b/);
  for (const payload of [{ markdown: 'x', truncated: true }, { markdown: 'x', has_more: true }, { markdown: 'x', unknown_block_ids: ['id'] }]) {
    const result = await core.readCompleteMarkdown(async () => payload, 'page', 'version');
    assert.equal(result.complete, false);
    assert.throws(() => core.requireCompleteMarkdown(result), /不完整/);
  }
  assert.throws(() => core.requireCompleteMarkdown({ complete: true }), /不完整/);
  await assert.rejects(core.readCompleteMarkdown(async () => ({ markdown: 'x', next_cursor: 'same' }), 'page', 'v'), /游标重复/);
  await assert.rejects(core.readCompleteMarkdown(async () => ({}), 'page', 'v'), /没有返回/);
});

function undoFixture({ current = 'v2', failLatest = false, refuseRestore = false } = {}) {
  const writes = [
    { id: 'first', pageId: 'p', title: '同页', kind: 'notion_append', undoable: true },
    { id: 'second', pageId: 'p', title: '同页', kind: 'notion_append', undoable: true }
  ];
  const records = { first: { before: 'v0', after: 'v1' }, second: { before: 'v1', after: 'v2' } }, calls = [];
  const c = serverContext({ ...core, path, state: {}, saveState() {},
    atomicWrite: (p, value) => { records[path.basename(p, '.json')] = JSON.parse(value); },
    notionUndoDir: () => '/mock', fs: { readFileSync: file => JSON.stringify(records[path.basename(file, '.json')]) },
    notionGetMarkdown: async id => { calls.push(['read', id]); return { complete: true, markdown: current }; },
    notionPatchMarkdown: async (id, type, payload) => { calls.push(['write', id, payload.new_str]); if (failLatest && payload.new_str === 'v1') throw new Error('mock rejection'); if (!refuseRestore) current = payload.new_str; },
    notionRequest: async () => { throw new Error('unexpected operation'); }
  });
  vm.runInContext(fn('undoNotionWrites'), c);
  return { c, calls, writes, message: { meta: { notionWrites: writes } } };
}

test('same-page undo checks only final state then restores every operation in reverse order', async () => {
  const f = undoFixture();
  const result = await f.c.undoNotionWrites({ id: 'g' }, f.message, false);
  assert.equal(result.ok, true);
  assert.deepEqual(f.calls, [['read', 'p'], ['write', 'p', 'v1'], ['read', 'p'], ['write', 'p', 'v0'], ['read', 'p']]);
  assert.ok(f.writes.every(w => w.undone));
  assert.equal((await f.c.undoNotionWrites({ id: 'g' }, f.message, false)).ok, false);
});

test('external edit blocks undo without writes; explicit force uses saved backups', async () => {
  const f = undoFixture({ current: 'external edit' });
  const result = await f.c.undoNotionWrites({ id: 'g' }, f.message, false);
  assert.equal(result.needForce, true);
  assert.deepEqual(plain(result.changed), ['同页']);
  assert.equal(f.calls.filter(x => x[0] === 'write').length, 0);
  assert.equal((await f.c.undoNotionWrites({ id: 'g' }, f.message, true)).ok, true);
});

test('partial undo failure blocks older operations on same page but preserves successful flags', async () => {
  const f = undoFixture({ failLatest: true });
  const result = await f.c.undoNotionWrites({ id: 'g' }, f.message, false);
  assert.equal(result.ok, false);
  assert.equal(result.failed.length, 2);
  assert.deepEqual(f.calls, [['read', 'p'], ['write', 'p', 'v1']]);
  assert.ok(f.writes.every(w => !w.undone));
});

function writeFixture({ incomplete = false, failWrite = false, approve = true } = {}) {
  let markdown = 'before';
  const disk = new Map(), requests = [], writes = [];
  const group = { id: 'g', messages: [], nextSeq: 1 };
  const c = serverContext({ ...core, path, crypto, state: { groups: [group] }, saveState() {}, runContext: new AsyncLocalStorage(),
    withNotionPageLease: core.createKeyedQueue(), normalizeNotionId: x => x,
    atomicWrite: (p, value) => disk.set(p, JSON.parse(value)),
    notionUndoDir: () => '/mock', fs: { writeFileSync: (p, value) => disk.set(p, JSON.parse(value)) },
    notionTitleOf: () => '测试', notionPageUrl: () => 'https://notion.so/mock',
    notionWriteSettings: () => ({ confirm: true }), requestNotionApproval: async () => approve ? 'approve' : 'reject',
    notionRequest: async (method, url) => { assert.equal(method, 'GET'); requests.push([method, url]); return {}; },
    notionGetMarkdown: async () => ({ markdown, complete: !incomplete, truncated: incomplete }),
    notionPatchMarkdown: async (id, kind, payload) => {
      requests.push(['PATCH', id, kind, payload]);
      if (failWrite) throw new Error('mock transport lost');
      markdown += payload.content || '';
      return { markdown };
    }
  });
  vm.runInContext(['saveNotionReceipt', 'runNotionWriteTool', 'performNotionWriteTool'].map(fn).join('\n'), c);
  return { c, disk, requests, writes, ctx: { group, agent: { id: 'a' }, writes } };
}

test('Notion append preserves full long content and a pre-write backup with verified undo', async () => {
  const f = writeFixture(), long = '长'.repeat(45000);
  const result = await f.c.runNotionWriteTool('notion_append', { page_id: 'p', markdown: long }, f.ctx);
  assert.equal(result.ok, true);
  assert.equal(f.requests[1][3].content, long);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].undoable, true);
  const saved = [...f.disk.values()][0];
  assert.equal(saved.before, 'before');
  assert.equal(saved.after, 'before' + long);
  assert.equal(saved.status, 'completed');
});

test('incomplete source and rejected approval never write; transport uncertainty remains visible', async () => {
  const incomplete = writeFixture({ incomplete: true });
  await assert.rejects(incomplete.c.runNotionWriteTool('notion_append', { page_id: 'p', markdown: 'x' }, incomplete.ctx), /不完整/);
  assert.equal(incomplete.disk.size, 0);
  assert.equal(incomplete.requests.filter(r => r[0] === 'PATCH').length, 0);
  const rejected = writeFixture({ approve: false });
  assert.equal((await rejected.c.runNotionWriteTool('notion_append', { page_id: 'p', markdown: 'x' }, rejected.ctx)).ok, false);
  assert.equal(rejected.disk.size, 0);
  const failed = writeFixture({ failWrite: true });
  await assert.rejects(failed.c.runNotionWriteTool('notion_append', { page_id: 'p', markdown: 'x' }, failed.ctx), /结果不确定/);
  assert.equal(failed.writes[0].uncertain, true);
  assert.equal(failed.writes[0].undoable, false);
  assert.equal([...failed.disk.values()][0].before, 'before');
});

test('notion_create_page remains undoable even if post-create verification read fails or is incomplete', async () => {
  for (const mode of ['throw', 'incomplete']) {
    const disk = new Map(), writes = [], group = { id: 'g', messages: [], nextSeq: 1 };
    const c = serverContext({ ...core, path, crypto, state: { groups: [group] }, saveState() {}, runContext: new AsyncLocalStorage(),
      withNotionPageLease: core.createKeyedQueue(), normalizeNotionId: x => x,
      atomicWrite: (p, value) => disk.set(p, JSON.parse(value)),
      notionUndoDir: () => '/mock', fs: {},
      notionTitleOf: () => '父页', notionPageUrl: (_p, id) => `https://notion.so/${id}`,
      notionWriteSettings: () => ({ confirm: false }),
      NOTION_WRITE_VERSION: 'mock',
      notionRequest: async (method) => method === 'POST' ? { id: 'created123', url: 'https://notion.so/created123' } : {},
      notionGetMarkdown: async () => {
        if (mode === 'throw') throw new Error('readback timeout');
        return { markdown: 'partial', complete: false, truncated: true };
      },
      notionPatchMarkdown: async () => { throw new Error('unexpected'); }
    });
    vm.runInContext(['saveNotionReceipt', 'runNotionWriteTool', 'performNotionWriteTool'].map(fn).join('\n'), c);
    const result = await c.runNotionWriteTool('notion_create_page', { parent_id: 'p', title: '新章节', markdown: '正文' }, { group, agent: { id: 'a' }, writes });
    assert.equal(result.ok, true);
    assert.equal(writes[0].pageId, 'created123');
    assert.equal(writes[0].undoable, true);
    assert.equal(writes[0].uncertain, false);
    assert.doesNotMatch(result.text, /写入后的页面全文/);
  }
});

test('pending Notion approval does not block same-page lease and aborts cleanly if page changed meanwhile', async () => {
  let markdown = 'v1', resolveApproval;
  const lease = core.createKeyedQueue(), writes = [];
  const group = { id: 'g', messages: [], nextSeq: 1 };
  const c = serverContext({ ...core, path, crypto, state: { groups: [group] }, saveState() {}, runContext: new AsyncLocalStorage(),
    withNotionPageLease: lease, normalizeNotionId: x => x, atomicWrite() {}, notionUndoDir: () => '/mock', fs: {},
    notionTitleOf: () => '页', notionPageUrl: () => 'https://notion.so/p',
    notionWriteSettings: () => ({ confirm: true }),
    requestNotionApproval: () => new Promise(resolve => { resolveApproval = resolve; }),
    notionRequest: async () => ({}),
    notionGetMarkdown: async () => ({ markdown, complete: true }),
    notionPatchMarkdown: async () => { throw new Error('must not overwrite changed page'); }
  });
  vm.runInContext(['saveNotionReceipt', 'runNotionWriteTool', 'performNotionWriteTool'].map(fn).join('\n'), c);
  const waiting = c.runNotionWriteTool('notion_append', { page_id: 'p', markdown: '追加' }, { group, agent: { id: 'a' }, writes });
  while (!resolveApproval) await new Promise(r => setTimeout(r, 5));
  await lease('p', async () => { markdown = 'v2-changed-elsewhere'; });
  resolveApproval('approve');
  const result = await waiting;
  assert.equal(result.ok, false);
  assert.match(result.text, /等待确认期间页面已被修改/);
});

test('a resolved Notion replacement that did not restore content is not marked undone', async () => {
  const f = undoFixture({ refuseRestore: true });
  const result = await f.c.undoNotionWrites({ id: 'g' }, f.message, false);
  assert.equal(result.ok, false);
  assert.equal(result.done.length, 0);
  assert.ok(f.writes.every(w => !w.undone));
  assert.equal(f.calls.filter(x => x[0] === 'write').length, 1);
});

test('API tool round receipt survives later failure as partial ledger usage, never stale context', async () => {
  let requests = 0;
  const group = { id: 'g', messages: [], nextSeq: 1, agentStates: {} };
  const agent = { id: 'a', type: 'custom-api', handle: 'A', apiKey: 'mock-key', baseUrl: 'https://invalid.test/v1', defaultModel: 'model', models: ['model'] };
  const c = serverContext({ ...core, ...accounting, crypto, TEST_MODE: false, state: {},
    runContext: new AsyncLocalStorage(), NOTION_WRITE_AGENT_IDS: ['a'], NOTION_TOOLS: [], NOTION_WRITE_TOOLS: [], NOTION_PAGE_CHAR_LIMIT: 30000,
    getNotionToken: () => 'mock-notion', extractNotionIdsFromText: () => [],
    buildIncrementalPrompt: () => ({ fullPrompt: 'test', includedAttachmentSeqs: [] }), skillDirsFor: () => [],
    estimateTokens: s => s.length, saveState() {}, SKIP_RE: /^\[跳过\]$/,
    calculateCostUsd: (model, usage) => accounting.estimateUsageCost(model, usage, { model: { input: 10, cached: 1, output: 50 } }),
    runNotionTool: async () => ({ text: 'mock tool', summary: 'mock' }),
    requestText: async () => {
      requests++;
      if (requests === 1) return { ok: true, status: 200, text: JSON.stringify({
        choices: [{ message: { content: '', tool_calls: [{ id: 'tool', function: { name: 'notion_fetch', arguments: '{}' } }] } }],
        usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 500 } }
      }) };
      return { ok: false, status: 400, text: 'mock second-round failure' };
    }
  });
  vm.runInContext(['publicMessageText', 'invokeCustomApi', 'performAgentTurn'].map(fn).join('\n'), c);
  const result = await c.performAgentTurn(group, agent, { upToSeq: 1 });
  assert.match(result.error, /second-round failure/);
  assert.equal(requests, 2);
  assert.equal(group.usageLedger.length, 1);
  assert.equal(group.usageLedger[0].status, 'failed');
  assert.equal(group.usageLedger[0].usage.measurement, 'partial');
  assert.equal(group.usageLedger[0].usage.inputTokens, 1000);
  assert.equal(group.usageLedger[0].usage.contextTokens, null);
  assert.equal(group.usageLedger[0].costUsd, .0105);
  assert.equal(accounting.usageRecords(group).length, 1);
  const summary = accounting.summarizeAgentUsage(group, 'a', null);
  assert.equal(summary.totalCostUsd, null);
  assert.equal(summary.knownCostUsd, .0105);
  assert.deepEqual(plain(group.agentStates.a.apiHistory.map(m => m.role)), ['user', 'assistant', 'tool', 'assistant']);
  assert.equal(group.agentStates.a.apiHistory[1].tool_calls[0].id, 'tool');
  assert.equal(group.agentStates.a.apiHistory[2].tool_call_id, 'tool');
  assert.match(group.agentStates.a.apiHistory[2].content, /mock tool/);
});

test('failed CLI recovery preserves known receipts and deduplicates repeated Claude message usage', () => {
  const c = serverContext({ ...accounting });
  vm.runInContext(fn('recoverCliUsage'), c);
  const jsonl = rows => rows.map(r => JSON.stringify(r)).join('\n');
  const codex = c.recoverCliUsage(jsonl([{ type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 500, output_tokens: 100 } }]), 'cli-codex', { sessionTotals: { input_tokens: 400, cached_input_tokens: 100, output_tokens: 40 } });
  assert.equal(codex.inputTokens, 600);
  assert.equal(codex.billableOutputTokens, 60);
  assert.equal(codex.measurement, 'partial');
  assert.equal(codex.contextTokens, null);
  const claude = c.recoverCliUsage(jsonl([
    { type: 'assistant', message: { id: 'm', usage: { input_tokens: 100, output_tokens: 10 } } },
    { type: 'assistant', message: { id: 'm', usage: { input_tokens: 100, output_tokens: 20 } } },
    { type: 'assistant', message: { id: 'n', usage: { input_tokens: 200, output_tokens: 30 } } }
  ]), 'cli-claude');
  assert.equal(claude.inputTokens, 300);
  assert.equal(claude.billableOutputTokens, 50);
  const result = c.recoverCliUsage(jsonl([{ type: 'result', total_cost_usd: 1.2, usage: { input_tokens: 100, output_tokens: 20 } }]), 'cli-claude', { sessionCostUsd: 1 });
  assert.ok(Math.abs(result.exactCostUsd - .2) < 1e-10);
  assert.equal(c.recoverCliUsage('broken json', 'cli-codex').measurement, 'unknown');
});

test('unknown API cost stays null in live status and stops free discussion after the current round', async () => {
  const group = { id: 'g', messages: [] }, agents = [{ id: 'a', handle: 'A' }, { id: 'b', handle: 'B' }];
  const live = { running: true, mode: 'free', round: 0, thinking: new Set(), priority: [], spoken: {},
    apiCostUsd: .2, apiCostUnknown: true, costCap: 1, controller: new AbortController() };
  const completions = {}, calls = [], notes = [];
  const c = serverContext({ state: { agents }, liveRuns: new Map([['g', live]]), console,
    publicApprovals: () => [], activityStatus: x => x,
    freeTalkConfig: () => ({ participants: ['a', 'b'], maxPerAgent: { a: 5, b: 5 } }),
    runAgentTurn: (grp, agent) => { calls.push(agent.id); return new Promise(resolve => { completions[agent.id] = resolve; }); },
    pushSystemNote: (grp, text) => notes.push(text), announceRunFinished() {}
  });
  vm.runInContext(['publicLive', 'runFreeTalk', 'latestSeqOf'].map(fn).join('\n'), c);
  assert.equal(c.publicLive(group).apiCostUsd, null);
  assert.equal(c.publicLive(group).knownApiCostUsd, .2);
  live.apiCostUnknown = false;
  const running = c.runFreeTalk(group);
  assert.deepEqual(calls, ['a', 'b']);
  completions.a({ skipped: false, apiCost: 0, apiCostUnknown: true });
  await Promise.resolve();
  assert.equal(notes.length, 0, 'wait for the other current-round reply');
  completions.b({ skipped: false, apiCost: .1 });
  await running;
  assert.equal(live.round, 1);
  assert.equal(calls.length, 2);
  assert.match(notes[0], /费用未知.*当前轮已完成.*已停止/);
  assert.equal(c.liveRuns.size, 0);
});

test('runFreeTalk suppresses finish notifications when storageFailure is set', async () => {
  const group = { id: 'g', messages: [] }, live = { running: true, mode: 'free', round: 0, thinking: new Set(), priority: [], spoken: {}, apiCostUsd: 0, costCap: 1, controller: new AbortController() };
  let announced = 0;
  const c = serverContext({ state: { agents: [] }, liveRuns: new Map([['g', live]]), console, storageFailure: new Error('ENOSPC'),
    freeTalkConfig: () => ({ participants: [], maxPerAgent: {} }), groupAgents: () => [],
    latestSeqOf: () => 0, pushSystemNote: () => { throw c.storageFailure; }, announceRunFinished: () => { announced++; }
  });
  vm.runInContext(fn('runFreeTalk'), c);
  await assert.rejects(c.runFreeTalk(group), /ENOSPC/);
  assert.equal(announced, 0);
  assert.equal(c.liveRuns.size, 0);
});
