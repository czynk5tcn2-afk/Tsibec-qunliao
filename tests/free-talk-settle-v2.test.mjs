import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const fn = name => source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^}`, 'm'))[0];
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(runAgentTurn) {
  const grp = { id: 'g', messages: [], freeTalk: { participants: ['a', 'b', 'c'], maxPerAgent: { a: 1, b: 1, c: 1 } } };
  const lv = { running: true, priority: [], controller: new AbortController(), spoken: {}, apiCostUsd: 0, costCap: 1, round: 0 };
  const liveRuns = new Map([['g', lv]]), notes = [], notices = [];
  const context = vm.createContext({ liveRuns, freeTalkConfig: g => g.freeTalk, latestSeqOf: () => 0, groupAgents: () => ['a', 'b', 'c'].map(id => ({ id, handle: id })), runAgentTurn: (g, a, options) => runAgentTurn(a, lv, options), pushSystemNote: (g, note) => notes.push(note), announceRunFinished: (g, run, result) => notices.push(result), console, withDocumentLease: { isBusy: () => false }, publicApprovals: () => [], storageFailure: null });
  vm.runInContext(fn('runFreeTalk') + '\n' + fn('publicLive'), context);
  return { grp, lv, liveRuns, context, notes, notices };
}
test('first failure cancels cancellable siblings but stays running until in-flight non-cancellable write settles', async () => {
  const storageError = new Error('simulated storageFailure');
  let releaseWrite, cancelled = false, writeDone = false;
  const write = new Promise(resolve => { releaseWrite = resolve; });
  const f = fixture(async (agent, lv) => {
    if (agent.id === 'a') throw storageError;
    if (agent.id === 'b') { await write; writeDone = true; return { skipped: false, apiCost: 0 }; }
    return new Promise((resolve, reject) => lv.controller.signal.addEventListener('abort', () => { cancelled = true; reject(new Error('sibling aborted')); }, { once: true }));
  });
  const outcome = f.context.runFreeTalk(f.grp).then(() => ({ ok: true }), error => ({ error }));
  await tick();
  assert.equal(cancelled, true); assert.equal(writeDone, false); assert.equal(f.lv.controller.signal.aborted, true);
  assert.equal(f.liveRuns.has('g'), true); assert.equal(f.context.publicLive(f.grp).running, true);
  assert.deepEqual([...f.lv.thinking], ['b']); assert.equal(f.notices.length, 0);
  releaseWrite();
  assert.equal((await outcome).error, storageError); // preserve original error, not abort error
  assert.equal(writeDone, true); assert.equal(f.liveRuns.has('g'), false); assert.equal(f.lv.running, false);
  assert.equal(f.notices.length, 1); assert.equal(f.notes.length, 0);
});
test('normal rounds retain counts and natural completion without aborting members', async () => {
  const f = fixture(async () => ({ skipped: false, apiCost: 0.1 }));
  await f.context.runFreeTalk(f.grp);
  assert.equal(f.lv.controller.signal.aborted, false); assert.equal(f.lv.spoken.a, 1); assert.equal(f.lv.spoken.b, 1); assert.equal(f.lv.spoken.c, 1);
  assert.equal(f.lv.round, 1); assert.match(f.notes[0], /每个人都说满/); assert.equal(f.notices.length, 1); assert.equal(f.liveRuns.has('g'), false);
});
test('user cancellation also waits for a non-cancellable sibling and remains an ordinary stop', async () => {
  let releaseWrite;
  const write = new Promise(resolve => { releaseWrite = resolve; });
  const f = fixture(async (agent, lv) => {
    if (agent.id === 'b') await write;
    return { skipped: true, cancelled: true, apiCost: 0 };
  });
  const running = f.context.runFreeTalk(f.grp); await tick(); f.lv.stopping = true; f.lv.controller.abort(new Error('已叫停'));
  assert.equal(f.liveRuns.has('g'), true); assert.equal(f.notices.length, 0);
  releaseWrite(); await running; assert.match(f.notes[0], /已立即叫停/); assert.equal(f.liveRuns.has('g'), false);
});
