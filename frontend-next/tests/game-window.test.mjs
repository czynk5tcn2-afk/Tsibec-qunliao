import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createGameWindowController, createSendGate, insertMention, gameSender, gameSendHint } from '../src/game-window-core.mjs';
import { draftKey, read, write, clearIfUnchanged } from '../src/core.mjs';

function fakeWindow() {
  const listeners = new Set();
  return {
    closed: false, focuses: 0,
    focus() { this.focuses++; },
    addEventListener(type, fn) { assert.equal(type, 'pagehide'); listeners.add(fn); },
    removeEventListener(type, fn) { listeners.delete(fn); },
    close() { this.closed = true; for (const fn of [...listeners]) fn(); },
    get listeners() { return listeners.size; },
  };
}
function setup(request) {
  const changes = []; let mounts = 0; let cleanups = 0; let restores = 0;
  const c = createGameWindowController({request, mount() { mounts++; return () => cleanups++; }, change: w => changes.push(w), restore: () => restores++});
  return { c, changes, stats: () => ({mounts, cleanups, restores}) };
}

test('PiP calls request during click, coalesces pending opens, reuses existing window, cleans and reopens', async () => {
  let resolve; let requests = 0; let win = fakeWindow();
  const s = setup(() => { requests++; return new Promise(r => resolve = r); });
  const first = s.c.open();
  assert.equal(requests, 1, 'request is synchronous, preserving user activation');
  assert.equal(s.c.open(), first);
  resolve(win); await first;
  assert.equal(await s.c.open(), win); assert.equal(requests, 1); assert.equal(win.focuses, 1);
  win.close(); assert.equal(s.c.window, null); assert.equal(win.listeners, 0);
  assert.deepEqual(s.stats(), { mounts: 1, cleanups: 1, restores: 1 });
  const second = s.c.open(); win = fakeWindow(); resolve(win); await second;
  s.c.close(); s.c.close();
  assert.equal(win.closed, true); assert.equal(win.listeners, 0);
  assert.deepEqual(s.stats(), { mounts: 2, cleanups: 2, restores: 2 });
});

test('rejected request retains main page and permits retry', async () => {
  let count = 0; const win = fakeWindow();
  const s = setup(() => ++count === 1 ? Promise.reject(Error('denied')) : Promise.resolve(win));
  await assert.rejects(s.c.open(), /denied/);
  assert.equal(s.c.window, null); assert.equal(s.changes.length, 0);
  assert.equal(await s.c.open(), win); s.c.dispose();
});

test('unsupported API and synchronous errors reject without mounting', async () => {
  const s = setup(() => { throw Error('unsupported'); });
  await assert.rejects(s.c.open(), /unsupported/); assert.equal(s.stats().mounts, 0);
});

test('parent teardown while request is pending closes late window without mounting', async () => {
  let resolve; const s = setup(() => new Promise(r => resolve = r));
  const pending = s.c.open(); s.c.dispose();
  const win = fakeWindow(); resolve(win); assert.equal(await pending, null);
  assert.equal(win.closed, true); assert.equal(s.stats().mounts, 0);
  await assert.rejects(s.c.open(), /页面已经关闭/);
});

test('mount failure clears window state and closes failed child', async () => {
  const win = fakeWindow(); const changes = [];
  const c = createGameWindowController({ request: () => win, mount: () => { throw Error('styles'); }, change: w => changes.push(w), restore() {} });
  await assert.rejects(c.open(), /styles/); assert.equal(win.closed, true); assert.equal(c.window, null); assert.deepEqual(changes, [null]);
});

test('shared send gate blocks two views synchronously and unlocks after failure', async () => {
  const gate = createSendGate(); let calls = 0; let release;
  const send = async () => { if (!gate.enter()) return; try { calls++; await new Promise(r => release = r); throw Error('offline'); } finally { gate.leave(); } };
  const first = send(); const second = send(); assert.equal(calls, 1);
  release(); await assert.rejects(first, /offline/); await second;
  assert.equal(gate.enter(), true); gate.leave();
});

test('both views share a per-group draft and successful send preserves later edits', () => {
  const store = new Map(); globalThis.localStorage = { getItem: k => store.get(k), setItem: (k,v) => store.set(k,v) };
  const key = draftKey('same-group'); write(key, 'original');
  const sent = read(key, ''); write(key, 'edited in PiP');
  assert.equal(read(key, ''), 'edited in PiP');
  assert.deepEqual(clearIfUnchanged({[key]: read(key, '')}, key, sent), {[key]: 'edited in PiP'});
  assert.equal(read(draftKey('other-group'), ''), '');
});

test('mention inserts at the chosen input selection and preserves repeated mentions', () => {
  assert.deepEqual(insertMention('hello selected end', 'Claude', 6, 14), {text: 'hello @Claude  end', caret: 14});
  assert.deepEqual(insertMention('@Claude ', 'Claude'), {text: '@Claude @Claude ', caret: 16});
});

test('PiP is presentation-only: one App root, one poll and SSE; same send and draft callbacks', () => {
  const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
  const pip = readFileSync(new URL('../src/game-window.tsx', import.meta.url), 'utf8');
  const core = readFileSync(new URL('../src/game-window-core.mjs', import.meta.url), 'utf8');
  assert.equal((main.match(/new EventSource\(/g) || []).length, 1);
  assert.equal((main.match(/async function poll\(/g) || []).length, 1);
  assert.match(main, /timer = window.setTimeout\(poll, interval\)/);
  assert.match(main, /if \(busy\) \{ wakeAgain = true; return; \}/);
  assert.match(main, /clearTimeout\(timer\)/);
  assert.equal((main.match(/createRoot\(/g) || []).length, 1);
  assert.doesNotMatch(pip + core, /new EventSource|fetch\(|setInterval|createRoot|\/api\//);
  assert.match(pip, /createPortal\(/); assert.match(main, /send=\{send\}/);
  assert.match(main, /saveDraft=\{\(value: string\) => saveDraft\(draftKey\(gid\), value\)\}/);
  assert.match(main, /sendGate.current.enter\(\)/); assert.match(main, /sendGate.current.leave\(\)/);
  assert.match(pip, /<Markdown text=\{m.content\}/); assert.doesNotMatch(pip, /m.content.slice|responseStyle/);
  assert.match(pip, /<MentionInput[^>]+onSend=\{send\}/);
  const input = readFileSync(new URL('../src/mention-input.tsx', import.meta.url), 'utf8');
  assert.match(input, /e.nativeEvent.isComposing\|\|e.keyCode===229/);
});

test('PiP resolves assistant names from agentId like the desktop message view', () => {
  const agents = [{id: 'claude', handle: 'Claude'}, {id: 'codex', handle: 'ChatGPT'}];
  assert.equal(gameSender({role: 'assistant', agentId: 'claude'}, agents), 'Claude');
  assert.equal(gameSender({role: 'assistant', agentId: 'codex'}, agents), 'ChatGPT');
  assert.equal(gameSender({role: 'assistant', agentId: 'claude', senderHandle: 'Explicit'}, agents), 'Explicit');
  assert.equal(gameSender({role: 'user', senderName: 'Someone'}, agents), '你');
  assert.equal(gameSender({role: 'system'}, agents), '系统');
});

test('shared mention editor restores selection in its own document, including PiP', () => {
  const input = readFileSync(new URL('../src/mention-input.tsx', import.meta.url), 'utf8');
  assert.match(input, /el.ownerDocument.createRange\(\)/);
  assert.match(input, /el.ownerDocument.getSelection\(\)/);
  assert.match(input, /s\?\.removeAllRanges\(\);s\?\.addRange\(r\)/);
  assert.doesNotMatch(input, /(?<!owner)document\.(getSelection|createRange)/);
});

test('send hint respects free discussion and active-run interjections', () => {
  assert.match(gameSendHint({}, {}, 'Claude'), /未 @ 时由 Claude 回答/);
  assert.match(gameSendHint({freeTalk: {enabled: true}}, {}, 'Claude'), /自由讨论已开启/);
  assert.match(gameSendHint({}, {running: true}, 'Claude'), /作为插话/);
});
