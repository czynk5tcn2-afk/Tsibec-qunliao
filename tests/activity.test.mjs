import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { spawnCli as spawn, killProcessTree } from '../platform.mjs';
import { once } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import test from 'node:test';
import vm from 'node:vm';
import { createKeyedQueue } from '../next-core.mjs';
import { activityContext, markActivity, activityStatus, shouldNotifyIdle, requestText, claudeResult, IDLE_NOTICE_MS } from '../reply-runtime.mjs';

const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const extract = name => source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^}`, 'm'))[0];

test('无活动满五分钟才提醒，同一等待只提醒一次，新活动后重新计时', () => {
  const activity = { stage: 'cli', lastActivityAt: 1000, idleNotified: false };
  assert.equal(shouldNotifyIdle(activity, 1000 + IDLE_NOTICE_MS - 1), false);
  assert.equal(shouldNotifyIdle(activity, 1000 + IDLE_NOTICE_MS), true);
  assert.equal(shouldNotifyIdle(activity, 1000 + IDLE_NOTICE_MS * 2), false);
  activityContext.run(activity, () => markActivity('cli'));
  assert.equal(activityStatus(activity).quiet, false);
  assert.equal(shouldNotifyIdle(activity, activity.lastActivityAt + IDLE_NOTICE_MS), true);
});

test('长时间等审批不视为停滞，确认后重新等待工具活动', () => {
  const activity = { stage: 'approval', lastActivityAt: 1000, idleNotified: false };
  assert.equal(shouldNotifyIdle(activity, 1000 + 86400000), false);
  activityContext.run(activity, () => markActivity('tool'));
  assert.equal(activityStatus(activity).quiet, false);
  assert.equal(shouldNotifyIdle(activity, activity.lastActivityAt + IDLE_NOTICE_MS), true);
});

test('无活动通知不会结束任务或推进队列，任务完成后清理监测', async () => {
  let tick, finish, cleared = false;
  const events = [];
  const lv = { controller: new AbortController(), running: true, queue: ['b'] };
  const c = vm.createContext({
    liveRuns: new Map([['one', lv]]), runContext: new AsyncLocalStorage(),
    notionTokenContext: new AsyncLocalStorage(), getNotionToken: () => '', withDocumentLease: createKeyedQueue(),
    activityContext, activityStatus, shouldNotifyIdle,
    setInterval: fn => { tick = fn; return { unref() {} }; }, clearInterval: () => { cleared = true; },
    eventClients: new Set([1]), broadcastEvent: event => events.push(event),
    performAgentTurn: () => new Promise(resolve => { finish = resolve; })
  });
  vm.runInContext(extract('runAgentTurn') + '\n' + extract('runAgentTurnWithLease'), c);
  const pending = c.runContext.run(lv.controller.signal,
    () => c.runAgentTurn({ id: 'one', name: '测试群' }, { id: 'a', handle: 'Claude' }, {}));
  lv.activity.a.lastActivityAt -= IDLE_NOTICE_MS;
  tick();
  tick();
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'run-idle');
  assert.equal(lv.controller.signal.aborted, false);
  assert.equal(lv.running, true);
  assert.deepEqual(lv.queue, ['b']);
  activityContext.run(lv.activity.a, () => markActivity('cli'));
  tick();
  assert.equal(events.length, 1);
  finish('完成');
  assert.equal(await pending, '完成');
  assert.equal(cleared, true);
  assert.equal(Object.keys(lv.activity).length, 0);
});

test('CLI 超过原时长上限仍正常完成，输出更新活动时间', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let child;
  const c = vm.createContext({
    runContext: new AsyncLocalStorage(), markActivity, process, killProcessTree, CHILD_ENV: process.env,
    setTimeout, clearTimeout, spawn: (...args) => (child = spawn(...args))
  });
  vm.runInContext(extract('runSpawn'), c);
  const activity = { lastActivityAt: 0, stage: 'starting', idleNotified: true };
  const running = activityContext.run(activity, () => c.runSpawn(process.execPath,
    ['-e', 'console.log("ready"); setTimeout(() => console.log("done"), 80)']));
  t.after(() => { try { killProcessTree(child.pid); } catch {} });
  await once(child.stdout, 'data');
  t.mock.timers.tick(11 * 60000);
  const result = await running;
  assert.equal(result.code, 0);
  assert.match(result.stdout, /done/);
  assert.equal(activity.stage, 'cli');
  assert.ok(activity.lastActivityAt > 0);
  assert.equal(activity.idleNotified, false);
});

test('API 长等不取消，响应数据恢复活动，返回完整 JSON', { timeout: 5000 }, async t => {
  let received, respond;
  const ready = new Promise(resolve => { received = resolve; });
  const server = http.createServer((req, res) => {
    respond = () => res.end('{"ok":true}');
    received();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const signal = new AbortController().signal;
  const activity = { lastActivityAt: 0, stage: 'starting', idleNotified: false };
  const running = activityContext.run(activity,
    () => requestText(`http://127.0.0.1:${server.address().port}`, { method: 'POST', signal }));
  await ready;
  activity.lastActivityAt -= 11 * 60000;
  assert.equal(shouldNotifyIdle(activity), true);
  assert.equal(activity.stage, 'api');
  assert.equal(signal.aborted, false);
  respond();
  const result = await running;
  assert.equal(JSON.parse(result.text).ok, true);
  assert.equal(activityStatus(activity).quiet, false);
  assert.equal(activity.stage, 'api-response');
});

test('Claude 仅取完整结果，内部事件不进入群聊正文，失败结果如实报错', () => {
  const output = [
    { type: 'system', session_id: 'session' },
    { type: 'stream_event', event: { type: 'content_block_delta' } },
    { type: 'result', result: '正式回复', session_id: 'session', usage: { output_tokens: 25 } }
  ].map(x => JSON.stringify(x)).join('\n');
  const result = claudeResult(output);
  assert.equal(result.result, '正式回复');
  assert.equal(result.usage.output_tokens, 25);
  assert.throws(() => claudeResult('{"type":"stream_event"}'), /未返回完整结果/);
  assert.throws(() => claudeResult('{"type":"result","is_error":true,"errors":["额度不足"]}'), /额度不足/);
});

test('前端 activityLabel 区分无响应、工具活动、重试和等审批', async () => {
  const { activityLabel } = await import('../frontend-next/src/activity-label.mjs');
  assert.match(activityLabel({ stage: 'api', quiet: true, quietMinutes: 5 }), /内部进度不可见/);
  assert.match(activityLabel({ stage: 'approval', quiet: false }), /等你确认/);
  assert.match(activityLabel({ stage: 'tool', quiet: false }), /正在调用工具/);
  assert.match(activityLabel({ stage: 'retry', quiet: false }), /等待重试/);
});
