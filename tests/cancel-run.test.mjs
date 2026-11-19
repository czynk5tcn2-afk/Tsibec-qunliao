import { serverContext } from './vm-fixture.mjs';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnCli as spawn, killProcessTree } from '../platform.mjs';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import vm from 'node:vm';
import crypto from 'node:crypto';
import * as nextCore from '../next-core.mjs';
import * as accounting from '../usage-accounting.mjs';
import { activityContext, markActivity, activityStatus, shouldNotifyIdle, requestText } from '../reply-runtime.mjs';

const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const functionSource = name => source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^}`, 'm'))[0];
const names = ['runSpawn', 'stopRun', 'publicLive', 'runAgentTurn', 'runAgentTurnWithLease', 'performAgentTurn', 'pushSystemNote',
  'runRelay', 'runFreeTalk', 'latestSeqOf', 'requestNotionApproval', 'notionRequest', 'recoverCliUsage'];

function fixture(overrides = {}) {
  const group = { id: 'one', messages: [], nextSeq: 1, agentStates: {},
    freeTalk: { participants: ['a', 'b'], maxPerAgent: {}, costCap: 1 } };
  const agents = ['a', 'b'].map(id => ({ id, handle: id, type: 'custom-api', defaultEffort: 'high' }));
  const context = serverContext({ ...nextCore, ...accounting, crypto, TEST_MODE: false, withDocumentLease: nextCore.createKeyedQueue(), withNotionPageLease: nextCore.createKeyedQueue(),
    group, state: { groups: [group], agents }, liveRuns: new Map(), runContext: new AsyncLocalStorage(), notionTokenContext: new AsyncLocalStorage(),
    AbortController, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval, delay, spawn, killProcessTree, process, console,
    activityContext, markActivity, activityStatus, shouldNotifyIdle, requestText,
    CHILD_ENV: process.env, SKIP_RE: /^\[跳过\]$/,
    saveState() {}, snapshotGroupFiles: () => ({}), skillDirsFor: () => [],
    buildIncrementalPrompt: () => ({ fullPrompt: '测试', promptTokensEst: 1, includedAttachmentSeqs: [] }),
    calculateCostUsd: () => 0, applyInlineFileBlocks() {}, recordFileChanges: () => [],
    announceRunFinished() {}, freeTalkConfig: grp => grp.freeTalk, publicApprovals: () => [],
    invokeCustomApi: async () => ({ reply: '完成', sessionId: 'test', usage: {} }),
    notionApprovals: new Map(),
    broadcastEvent() {}, eventClients: new Set([1]), NOTION_VERSION: 'test',
    getNotionToken: () => '', NOTION_WRITE_AGENT_IDS: [], NOTION_TOOLS: [],
    estimateTokens: () => 1, fetch,
    ...overrides
  });
  vm.runInContext(names.map(functionSource).join('\n'), context);
  context.lv = { running: true, controller: new AbortController(), mode: 'relay',
    queue: [...agents], thinking: new Set(), relayDone: 0, relayTotal: 2, overrides: {},
    priority: [], spoken: {}, apiCostUsd: 0, costCap: 1, round: 0 };
  context.liveRuns.set(group.id, context.lv);
  context.start = mode => context.runContext.run(context.lv.controller.signal,
    () => mode === 'free' ? context.runFreeTalk(group) : context.runRelay(group));
  return context;
}

test('回复计时按接力每一棒重置，重复成员不累计排队时间', async () => {
  let now = 1000;
  const c = fixture({ Date: class extends Date { static now() { return now; } } });
  c.lv.queue.push(c.state.agents[0]);
  const starts = [], durations = [2300, 7500, 1400];
  c.invokeCustomApi = async ({ agent }) => {
    starts.push(c.publicLive(c.group).activity[agent.id].startedAt);
    now += durations[starts.length - 1];
    return { reply: '完成', usage: {} };
  };
  await c.start();
  assert.deepEqual(starts, [1000, 3300, 10800]);
  assert.deepEqual(c.group.messages.map(m => m.meta.durationMs), durations);
});

test('回复计时在并发成员之间独立，活动更新不重置开始时间', async () => {
  let now = 1000;
  const finishes = {};
  const c = fixture({ Date: class extends Date { static now() { return now; } } });
  c.invokeCustomApi = ({ agent }) => new Promise(resolve => { finishes[agent.id] = resolve; });
  const first = c.runAgentTurn(c.group, c.state.agents[0], { upToSeq: 0 });
  now = 2000;
  const second = c.runAgentTurn(c.group, c.state.agents[1], { upToSeq: 0 });
  activityContext.run(c.lv.activity.a, () => markActivity('tool'));
  assert.equal(c.publicLive(c.group).activity.a.startedAt, 1000);
  assert.equal(c.publicLive(c.group).activity.b.startedAt, 2000);
  now = 5000;
  finishes.b({ reply: '完成', usage: {} });
  await second;
  assert.equal(c.publicLive(c.group).activity.b, undefined);
  assert.equal(c.publicLive(c.group).activity.a.startedAt, 1000);
  now = 8000;
  finishes.a({ reply: '完成', usage: {} });
  await first;
  assert.deepEqual(c.group.messages.map(m => [m.agentId, m.meta.durationMs]), [['b', 3000], ['a', 7000]]);
});

test('回复计时在失败和叫停时保留耗时', async () => {
  for (const cancelled of [false, true]) {
    let now = 1000;
    const c = fixture({ Date: class extends Date { static now() { return now; } } });
    c.invokeCustomApi = async () => {
      now = 4500;
      if (cancelled) c.stopRun(c.group, true);
      throw new Error('调用结束');
    };
    await c.runContext.run(c.lv.controller.signal,
      () => c.runAgentTurn(c.group, c.state.agents[0], { upToSeq: 0 }));
    assert.equal(c.group.messages[0].role, cancelled ? 'system' : 'error');
    assert.equal(c.group.messages[0].meta.durationMs, 3500);
  }
});

test('立即叫停终止 CLI 及其子进程，正常调用仍能结束', { timeout: 5000 }, async t => {
  let child;
  const c = fixture({ spawn: (...args) => (child = spawn(...args)) });
  const controller = new AbortController();
  const program = `const { spawn } = require('node:child_process');
    spawn(process.execPath, ['-e', 'console.log("ready"); setInterval(() => {}, 1000)'], { stdio: 'inherit' });
    setInterval(() => {}, 1000);`;
  const running = c.runContext.run(controller.signal, () => c.runSpawn(process.execPath, ['-e', program]));
  t.after(() => { try { killProcessTree(child.pid); } catch {} });
  await once(child.stdout, 'data');
  const rejected = assert.rejects(running, /已叫停/);
  controller.abort(new Error('已叫停'));
  await rejected;
  assert.ok(process.platform === 'win32' ? child.exitCode !== null : child.signalCode === 'SIGKILL');
  const normal = await c.runSpawn(process.execPath, ['-e', 'console.log("ok")']);
  assert.equal(normal.code, 0);
  assert.equal(normal.stdout.trim(), 'ok');
});

test('立即叫停不启动排队成员，不推进已读位置，下一轮可以正常回复', async () => {
  let calls = 0;
  const c = fixture();
  c.invokeCustomApi = async () => {
    calls++;
    await delay(10000, undefined, { signal: c.runContext.getStore() });
  };
  const running = c.start();
  c.stopRun(c.group, true);
  await running;
  assert.equal(calls, 1);
  assert.equal(c.group.agentStates.a.lastReadSeq, 0);
  assert.equal(c.group.messages[0].role, 'system');
  assert.match(c.group.messages[0].content, /已叫停/);
  assert.equal(c.liveRuns.size, 0);
  c.invokeCustomApi = async () => ({ reply: '下一轮', sessionId: 'new', usage: {} });
  const next = await c.runAgentTurn(c.group, c.state.agents[0], { upToSeq: 2 });
  assert.equal(next.skipped, false);
  assert.equal(c.group.messages.at(-1).content, '下一轮');
});

test('说完再停保留当前回复，并允许升级为立即叫停', async () => {
  const c = fixture();
  let finish;
  c.invokeCustomApi = () => new Promise(resolve => { finish = resolve; });
  const running = c.start();
  c.stopRun(c.group);
  assert.equal(c.lv.controller.signal.aborted, false);
  finish({ reply: '完整回复', usage: {} });
  await running;
  assert.equal(c.group.messages.filter(m => m.role === 'assistant').length, 1);
  assert.equal(c.lv.queue.length, 1);
  const other = fixture();
  other.stopRun(other.group);
  other.stopRun(other.group, true);
  assert.equal(other.publicLive(other.group).cancelling, true);
});

test('自由讨论取消所有并发回复和插话队列，其他群保持运行', async () => {
  const c = fixture();
  const other = { controller: new AbortController(), running: true };
  c.liveRuns.set('other', other);
  c.lv.mode = 'free';
  let calls = 0;
  c.invokeCustomApi = async () => {
    calls++;
    await delay(10000, undefined, { signal: c.runContext.getStore() });
  };
  const running = c.start('free');
  c.lv.priority.push(c.state.agents[0]);
  c.stopRun(c.group, true);
  await running;
  assert.equal(calls, 2);
  assert.equal(c.group.messages.filter(m => /本次回复/.test(m.content)).length, 2);
  assert.match(c.group.messages.at(-1).content, /已立即叫停/);
  assert.equal(c.liveRuns.has('one'), false);
  assert.equal(other.controller.signal.aborted, false);
});

test('叫停移除待审批卡，之后不会执行写入', async () => {
  const c = fixture();
  const waiting = c.runContext.run(c.lv.controller.signal,
    () => c.requestNotionApproval(c.group, c.state.agents[0], { label: '写入', title: '测试' }));
  assert.equal(c.notionApprovals.size, 1);
  c.stopRun(c.group, true);
  assert.equal(await waiting, 'cancel');
  assert.equal(c.notionApprovals.size, 0);
});

test('API 请求收到响应头后仍可叫停，不写入半截个人历史', { timeout: 5000 }, async t => {
  let received;
  const ready = new Promise(resolve => { received = resolve; });
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"choices":');
    received();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const c = fixture();
  vm.runInContext(functionSource('invokeCustomApi'), c);
  const agent = { id: 'api', apiKey: 'test', baseUrl: `http://127.0.0.1:${server.address().port}`, defaultModel: 'test' };
  const agentState = { apiHistory: [] };
  const running = c.runContext.run(c.lv.controller.signal,
    () => c.invokeCustomApi({ group: c.group, agent, agentState, promptText: '测试' }));
  await ready;
  const rejected = assert.rejects(running, /已叫停/);
  c.stopRun(c.group, true);
  await rejected;
  assert.equal(agentState.apiHistory.length, 0);
});

test('API 等待重试时叫停，不再发出第二次请求', async () => {
  let calls = 0, waiting;
  const ready = new Promise(resolve => { waiting = resolve; });
  const c = fixture({
    requestText: async () => { calls++; return { status: 500 }; },
    delay: (...args) => { waiting(); return delay(...args); }
  });
  vm.runInContext(functionSource('invokeCustomApi'), c);
  const running = c.runContext.run(c.lv.controller.signal, () => c.invokeCustomApi({
    group: c.group, agent: { apiKey: 'test', baseUrl: 'https://example.invalid' }, agentState: {}, promptText: '测试'
  }));
  await ready;
  const rejected = assert.rejects(running, { name: 'AbortError' });
  c.stopRun(c.group, true);
  await rejected;
  assert.equal(calls, 1);
});

test('已开始的 Notion 写入保留结果，叫停后不再发起新写入', async () => {
  let finish, calls = 0;
  const c = fixture({ getNotionToken: () => 'test', requestText: () => {
    calls++;
    return new Promise(resolve => { finish = () => resolve({ ok: true, text: JSON.stringify({ markdown: '已写入' }) }); });
  } });
  const running = c.runContext.run(c.lv.controller.signal, () => c.notionRequest('PATCH', '/pages/test/markdown', {}));
  c.stopRun(c.group, true);
  finish();
  assert.equal((await running).markdown, '已写入');
  await assert.rejects(c.runContext.run(c.lv.controller.signal,
    () => c.notionRequest('PATCH', '/pages/test/markdown', {})), /已叫停/);
  assert.equal(calls, 1);
});

test('叫停时保留本次 Notion 写入记录，取消原因不混入其他成员的写入', async () => {
  const c = fixture({ getNotionToken: () => 'test', NOTION_WRITE_AGENT_IDS: ['a'],
    NOTION_WRITE_TOOLS: [], NOTION_PAGE_CHAR_LIMIT: 30000, extractNotionIdsFromText: () => [],
    requestText: async () => ({ ok: true, text: JSON.stringify({ choices: [{ message: {
      tool_calls: [{ id: 'call', function: { name: 'notion_append', arguments: '{}' } }]
    } }] }) })
  });
  c.runNotionTool = async (name, args, ctx) => {
    ctx.writes.push({ id: 'write', title: '测试', undoable: true });
    c.stopRun(c.group, true);
    return { text: '已写入', summary: '已写入' };
  };
  Object.assign(c.state.agents[0], { apiKey: 'test', baseUrl: 'https://example.invalid' });
  vm.runInContext(functionSource('invokeCustomApi'), c);
  await c.start();
  assert.equal(c.group.messages[0].role, 'system');
  assert.equal(c.group.messages[0].meta.notionWrites[0].id, 'write');
  assert.equal(c.lv.controller.signal.reason.notionWrites, undefined);
});

test('stopRun(immediate) 在收尾阶段仍可升级为立即取消并在 publicLive 反映 cancelling 状态', () => {
  const controller = new AbortController();
  const group = { id: 'one', messages: [], pendingPublicProgress: {} };
  const lv = { running: true, mode: 'relay', controller, thinking: new Set(['a']), queue: [], relayDone: 0, relayTotal: 1, stopping: false, startedAt: Date.now() };
  const c = serverContext({ ...nextCore, liveRuns: new Map([['one', lv]]), publicApprovals: () => [], activityStatus: x => x });
  vm.runInContext(['stopRun', 'publicLive'].map(functionSource).join('\n'), c);
  c.stopRun(group, false);
  assert.equal(lv.stopping, true);
  assert.equal(c.publicLive(group).cancelling, false);
  c.stopRun(group, true);
  assert.equal(lv.cancelling || c.publicLive(group).cancelling, true);
  assert.equal(controller.signal.aborted, true);
});

test('agy 报错后卡住不退出：外部检测判定失败，结束进程并带上原因', { timeout: 5000 }, async t => {
  let child;
  const c = fixture({ spawn: (...args) => (child = spawn(...args)) });
  const running = c.runContext.run(new AbortController().signal, () => c.runSpawn(process.execPath, ['-e', 'console.log("ready"); setInterval(() => {}, 1000)'], {
    failureWatch: (pid, fail) => {
      const timer = setTimeout(() => fail('Gemini 服务端报错：INVALID_ARGUMENT (code 400)'), 100);
      return { stop: () => clearTimeout(timer), noteOutput() {} };
    }
  }));
  t.after(() => { try { killProcessTree(child.pid); } catch {} });
  await assert.rejects(running, err => /INVALID_ARGUMENT/.test(err.message) && /ready/.test(err.stdout));
  assert.ok(process.platform === 'win32' ? child.exitCode !== null : child.signalCode === 'SIGKILL');
});
