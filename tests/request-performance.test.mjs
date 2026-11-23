import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import { batchAgentSettings, readBoundedJson, createStaleCache, MAX_JSON_BODY_BYTES, swapAgentProvider } from '../request-utils.mjs';
import { publicPayload } from '../http-boundary.mjs';
function request(headers = {}) { const req = new PassThrough(); req.headers = headers; return req; }
test('bounded JSON counts UTF-8 bytes, rejects declared/chunked oversize, invalid JSON and aborts', async () => {
  let req = request(); let result = readBoundedJson(req, 15); req.end('{"x":"中文"}'); assert.deepEqual(await result, { x: '中文' });
  req = request({ 'content-length': '16' }); await assert.rejects(readBoundedJson(req, 15), e => e.status === 413);
  req = request(); result = readBoundedJson(req, 15); req.write(Buffer.alloc(16)); await assert.rejects(result, e => e.status === 413); req.end();
  for (const raw of ['{', 'null', '[]', '1']) { req = request(); result = readBoundedJson(req); req.end(raw); await assert.rejects(result, e => e.status === 400); }
  req = request(); result = readBoundedJson(req); req.emit('aborted'); await assert.rejects(result, e => e.status === 400); req.destroy();
});
test('body limit accepts maximum attachment text even with 6x JSON escaping', async () => {
  const raw = '{"attachments":[{"content":"' + '\\u0061'.repeat(3 * 1024 * 1024) + '"}]}';
  assert.ok(Buffer.byteLength(raw) < MAX_JSON_BODY_BYTES);
  const req = request({ 'content-length': String(Buffer.byteLength(raw)) }); const result = readBoundedJson(req); req.end(raw);
  assert.equal((await result).attachments[0].content.length, 3 * 1024 * 1024);
});
test('batch validates all entries on a copy: bad later entry never changes earlier agent/global fields', () => {
  const agents = [{ id: 'a', baseUrl: 'https://old.test', apiKey: 'saved', models: ['m1'], cleanPrompt: true }, { id: 'b', models: ['m2'] }];
  const before = structuredClone(agents);
  for (const invalid of [{ id: 'b', baseUrl: 123 }, { id: 'b', models: [] }, { id: 'b', systemPrompt: {} }, { id: 'b', cleanPrompt: 'false' }, { id: 'unknown' }]) {
    assert.throws(() => batchAgentSettings(agents, { globalCleanPrompt: false, updates: [{ id: 'a', baseUrl: 'https://new.test' }, invalid] }), e => e.status === 400);
    assert.deepEqual(agents, before);
  }
  assert.throws(() => batchAgentSettings(agents, { updates: {} }), e => e.status === 400);
  const next = batchAgentSettings(agents, { globalCleanPrompt: false, updates: [{ id: 'a', apiKey: '', models: ['m1', 'm3'] }] });
  assert.equal(next[0].apiKey, 'saved'); assert.equal(next[0].cleanPrompt, false); assert.deepEqual(next[0].models, ['m1', 'm3']); assert.deepEqual(agents, before);
});
test('bootstrap cache returns immediately, deduplicates background work and retains last good result on failure', async () => {
  let finish, count = 0, clock = 0;
  const cache = createStaleCache({ generation: 0 }, () => { count++; return new Promise(resolve => { finish = resolve; }); }, { ttl: 10, now: () => clock });
  assert.equal(cache.get().generation, 0); assert.equal(cache.get().generation, 0);
  await Promise.resolve(); assert.equal(count, 1); finish({ generation: 1 }); await cache.refresh();
  assert.equal(cache.get().generation, 1); clock = 11; assert.equal(cache.get().generation, 1); await Promise.resolve(); assert.equal(count, 2); finish({ generation: 2 }); await cache.refresh();
  const broken = createStaleCache({ ready: true }, async () => { throw Error('offline'); });
  assert.deepEqual(broken.get(), { ready: true }); await assert.rejects(broken.refresh()); assert.deepEqual(broken.get(), { ready: true });
});
test('bootstrap route contains no synchronous CLI/catalog discovery and batch commits only validated candidate', () => {
  const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const bootstrap = source.match(/if \(req.method === 'GET' && pathname === '\/api\/bootstrap'\) \{[^]*?\n    }/)[0];
  assert.match(bootstrap, /bootstrapMetadata.get\(\)/); assert.doesNotMatch(bootstrap, /refreshCliPaths|checkCliStatuses\(|loadGuguExtensions\(|loadCodexModels\(|syncAgentsWithDynamicCatalog/);
  const auth = source.match(/async function checkCliStatuses\(\) \{[^]*?\n}/)[0]; assert.doesNotMatch(auth, /execFileSync|existsSync|statSync/); assert.match(auth, /execFile\(/);
  const batch = source.match(/if \(req.method === 'POST' && pathname === '\/api\/agents\/batch-update'\) \{[^]*?\n    }/)[0];
  assert.ok(batch.indexOf('batchAgentSettings') < batch.indexOf('saveState(candidate)')); assert.ok(batch.indexOf('saveState(candidate)') < batch.indexOf('state.agents = agents'));
});
test('slow CLI auth probe yields to the event loop and reports status when it completes', async () => {
  const { default: vm } = await import('node:vm');
  const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const probe = source.match(/async function checkCliStatuses\(\) \{[^]*?\n}/)[0];
  let completeAuth;
  const context = vm.createContext({ TEST_MODE: false, CLI_PATHS: { codex: 'codex', claude: 'claude', agy: 'agy', gemini: 'gemini' }, HOME: '/mock', CHILD_ENV: {}, cliSelections: {}, process: { env: {} }, path: { join: (...x) => x.join('/') }, fileExists: async () => true, launchInfo: () => ({}), fs: { promises: { stat: async () => ({ size: 100 }) } }, execFile: (file, args, opts, done) => { completeAuth = () => done(null, '{"loggedIn":true}'); } });
  const result = vm.runInContext(`${probe}\ncheckCliStatuses()`, context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof completeAuth, 'function'); // unrelated I/O still runs while probe is pending
  completeAuth(); assert.equal((await result).claude.loggedIn, true);
});
test('swapAgentProvider swaps both ways, keeps handle and hides both keys', () => {
  const agent = { id: 'k', handle: 'Kimi', name: 'Kimi (API · 走百炼)', providerLabel: '百炼', baseUrl: 'https://b.test/v1', apiKey: 'sk-b', models: ['kimi-k3.1-pro'], defaultModel: 'kimi-k3.1-pro',
    altProvider: { name: 'Kimi (API)', providerLabel: '官方', baseUrl: 'https://o.test/v1', apiKey: 'sk-o', models: ['kimi-k3', 'kimi-k2.6'], defaultModel: 'kimi-k3' } };
  const once = swapAgentProvider(agent);
  assert.equal(once.handle, 'Kimi'); assert.equal(once.baseUrl, 'https://o.test/v1'); assert.equal(once.apiKey, 'sk-o'); assert.equal(once.defaultModel, 'kimi-k3');
  assert.equal(once.altProvider.apiKey, 'sk-b'); assert.equal(once.excludedModels, undefined);
  assert.deepEqual(swapAgentProvider(once), { ...agent, altProvider: { ...agent.altProvider, excludedModels: undefined } });
  assert.equal(agent.baseUrl, 'https://b.test/v1'); // 原对象不动
  const shown = publicPayload(once);
  assert.equal(JSON.stringify(shown).includes('sk-'), false); assert.equal(shown.altProvider.apiKeySet, true);
  assert.throws(() => swapAgentProvider({ id: 'x' }), e => e.status === 400);
});
