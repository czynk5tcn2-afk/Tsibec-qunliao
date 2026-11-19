import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { validLocalRequest, publicPayload, liveGroupPayload, suppliedSecret } from '../http-boundary.mjs';
import { saveStateFile, parseSavedState } from '../state-storage.mjs';
import { refreshAgentModels } from '../model-refresh.mjs';

const req = (headers = {}, method = 'POST', remoteAddress = '127.0.0.1') => ({ method, headers: { host: '127.0.0.1:3210', 'content-type': 'application/json', ...headers }, socket: { remoteAddress } });
test('HTTP source boundary accepts exact local Host, same origin or local originless JSON only', () => {
  assert.equal(validLocalRequest(req()), true);
  assert.equal(validLocalRequest(req({ origin: 'http://127.0.0.1:3210', 'content-type': 'application/json; charset=utf-8' })), true);
  assert.equal(validLocalRequest(req({ host: 'localhost:3210', origin: 'http://localhost:3210' })), true);
  for (const host of ['evil.example:3210', '127.0.0.1:80', '127.0.0.1', 'localhost:3210.evil', undefined]) {
    assert.equal(validLocalRequest(req({ host }, 'GET')), false);
    assert.equal(validLocalRequest(req({ host })), false);
  }
  for (const origin of ['https://evil.test', 'null', '', 'http://localhost:3210', 'http://127.0.0.1:3210/']) assert.equal(validLocalRequest(req({ origin })), false);
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', undefined, 'multipart/form-data']) assert.equal(validLocalRequest(req({ 'content-type': type })), false);
  assert.equal(validLocalRequest(req({}, 'POST', '192.168.1.10')), false);
  assert.equal(validLocalRequest(req({}, 'POST', '::ffff:127.0.0.1')), true);
  assert.equal(validLocalRequest(req({ 'content-type': undefined }, 'GET')), true);
  assert.equal(validLocalRequest(req({ 'content-type': undefined }, 'HEAD')), true);
  assert.equal(validLocalRequest(req({ origin: 'https://evil.test' }, 'PUT')), false);
  assert.equal(validLocalRequest(req({ 'content-type': 'text/plain' }, 'DELETE')), false);
  assert.equal(validLocalRequest(req({ origin: 'http://127.0.0.1:3210' }, 'PUT')), true);
});

test('all JSON payload envelopes redact credentials, strip private turn histories, preserve flags and never mutate storage', () => {
  const agent = { id: 'a', apiKey: 'secret-api', apiKeySet: false };
  const agentStates = { a: { sessionId: 's', lastReadSeq: 1, apiHistory: [{ content: 'secret history' }], pendingApiTurn: { messages: [{ role: 'assistant' }] }, notionPrefetched: ['p'] } };
  const group = { id: 'g', notionConfig: { token: 'secret-canvas', pageId: 'p' }, agentInstances: [{ apiKey: 'secret-instance' }], agentStates };
  const stored = { notionToken: 'secret-notion', notionTokenSet: false, agents: [agent], groups: [group] };
  const result = publicPayload({ state: stored, agents: [agent], group });
  assert.doesNotMatch(JSON.stringify(result), /secret-|secret history/);
  assert.equal(result.state.notionTokenSet, true);
  assert.equal(result.agents[0].apiKeySet, true);
  assert.equal(result.group.notionConfig.tokenSet, true);
  assert.equal(result.group.agentStates.a.apiHistorySet, true);
  assert.equal(Object.hasOwn(result.group.agentStates.a, 'apiHistory'), false);
  assert.equal(Object.hasOwn(result.group.agentStates.a, 'pendingApiTurn'), false);
  assert.equal(Object.hasOwn(result.group.agentStates.a, 'notionPrefetched'), false);
  assert.equal(Object.hasOwn(result.state, 'notionToken'), false);
  assert.equal(Object.hasOwn(result.agents[0], 'apiKey'), false);
  assert.equal(stored.notionToken, 'secret-notion');
  assert.equal(agent.apiKey, 'secret-api');
  assert.equal(agentStates.a.apiHistory.length, 1);
});

test('blank or placeholder secrets preserve existing credentials', () => {
  for (const value of [undefined, '', '  ', '********', '••••••', 'sk-****123', '已填', '[redacted]']) assert.equal(suppliedSecret(value), undefined);
  assert.equal(suppliedSecret(' sk-real-secret '), 'sk-real-secret');
});

test('live group DTO keeps UI cursors and settings but excludes private histories and full ledgers', () => {
  const group = { id: 'g', name: '群', createdAt: 'now', nextSeq: 4, messages: [{ seq: 3, content: '公开正文' }],
    agentStates: { a: { sessionId: 's', lastReadSeq: 3, lastModel: 'm', lastEffort: 'high', apiHistory: [{ content: 'private body' }], promptFingerprint: 'private' }, b: { sessionId: null, lastReadSeq: 1, pendingApiTurn: { messages: [{ role: 'assistant' }] } } },
    freeTalk: { enabled: true }, notionConfig: { token: 'notion-secret', pageId: 'p' }, usageLedger: [{ private: true }],
    pendingPublicProgress: { call: { entries: [] } }, unknownFutureHistory: ['private'] };
  const result = liveGroupPayload(group);
  assert.equal(result.agentStates.a.lastReadSeq, 3);
  assert.equal(result.agentStates.a.apiHistorySet, true);
  assert.equal(result.agentStates.b.apiHistorySet, true);
  assert.deepEqual(result.messages, group.messages);
  assert.equal(result.notionConfig.tokenSet, true);
  assert.doesNotMatch(JSON.stringify(result), /apiHistory"|pendingApiTurn|private|pendingPublicProgress|notion-secret|unknownFutureHistory/);
  assert.equal(group.agentStates.a.apiHistory.length, 1);
});

test('compact save retains state semantics and previous valid backup, refuses corrupt primary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-ai-compact-'));
  try {
    const file = path.join(dir, 'state.json');
    const old = { agents: [{ apiKey: 'fixture' }], groups: [{ id: 'g', messages: [] }] };
    const pretty = JSON.stringify(old, null, 2);
    fs.writeFileSync(file, pretty);
    const next = { ...old, notionToken: 'test', groups: [{ id: 'g', messages: [{ content: 'line1\nline2' }] }] };
    saveStateFile(file, next);
    assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify(next));
    assert.equal(fs.readFileSync(file + '.bak', 'utf8'), pretty);
    assert.deepEqual(parseSavedState(fs.readFileSync(file, 'utf8')), next);
    fs.writeFileSync(file, '{broken');
    assert.throws(() => saveStateFile(file, old));
    assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
    assert.equal(fs.readFileSync(file + '.bak', 'utf8'), pretty);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('model discovery uses saved server credential when request omits a key (mock fetch only)', async () => {
  const original = globalThis.fetch;
  let bearer;
  globalThis.fetch = async (url, options) => { bearer = options.headers.Authorization; return { ok: true, json: async () => ({ data: [{ id: 'model-fixture' }] }) }; };
  try {
    const result = await refreshAgentModels({ agent: { type: 'custom-api', baseUrl: 'https://example.invalid/v1', apiKey: 'saved-fixture' } });
    assert.equal(bearer, 'Bearer saved-fixture');
    assert.deepEqual(result.models, ['model-fixture']);
  } finally { globalThis.fetch = original; }
});

test('progress updates remain live but do not synchronously persist each event', () => {
  const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const publish = source.match(/  const publishProgress = \(id, text\) => \{([\s\S]*?)\n  \};/)[1];
  const progress = { entries: [] }, group = {};
  const ctx = vm.createContext({ progress, grp: group, storageFailure: null, usageCallId: 'call', saveState: () => { throw Error('unexpected disk save'); } });
  vm.runInContext(`function publish(id, text) {${publish}\n}`, ctx);
  ctx.publish('one', '读取中'); ctx.publish('one', '已读取');
  assert.equal(group.pendingPublicProgress.call.entries[0].text, '已读取');
});

test('Notion settings route preserves omitted/blank/masked token; explicit clear remains available (mock only)', async () => {
  const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const start = source.indexOf("    if (req.method === 'POST' && pathname === '/api/settings/notion') {");
  const end = source.indexOf('    // Read-only size preview:', start);
  const route = source.slice(start, end);
  for (const body of [{}, { token: '' }, { token: '********' }, { token: 'ntn_…' }, { token: ' replacement ' }, { clear: true }]) {
    const state = { notionToken: 'stored-fixture' };
    const ctx = vm.createContext({ state, suppliedSecret, req: { method: 'POST' }, res: {}, pathname: '/api/settings/notion',
      readJsonBody: async () => body, saveState: () => {}, getNotionToken: () => state.notionToken,
      notionSearch: async () => ({ items: [] }), sendJson: (res, code, value) => ({ code, value }) });
    const result = await vm.runInContext(`(async () => {${route}})()`, ctx);
    assert.equal(result.code, 200);
    assert.equal(state.notionToken, body.clear ? '' : body.token?.trim() === 'replacement' ? 'replacement' : 'stored-fixture');
  }
});
