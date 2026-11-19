import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const root = new URL('../', import.meta.url);
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('独立测试服务：默认首页、路由清理、安全边界、禁止真实模型调用', { timeout: 30000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'multi-ai-next-http-'));
  const port = await freePort();
  const fixtureDir = path.join(dir, 'data');
  await fs.mkdir(fixtureDir);
  await fs.writeFile(path.join(fixtureDir, 'state.json'), JSON.stringify({
    notionToken: 'fixture-notion-secret',
    agents: [{ id: 'fixture-api', handle: 'Fixture', type: 'custom-api', apiKey: 'fixture-api-secret', models: ['fixture-model'], defaultModel: 'fixture-model' }],
    activeGroupId: 'fixture-group', groups: [{ id: 'fixture-group', name: 'Fixture', messages: [], nextSeq: 1, sharedDocsEnabled: false,
      notionConfig: { token: 'fixture-canvas-secret', pageId: 'p' }, agentStates: { 'fixture-api': { lastReadSeq: 0, apiHistory: [{ role: 'user', content: 'private-history-fixture' }] } } }]
  }));
  // Transport uses an isolated ephemeral port (PORT), and the Host boundary
  // follows that same port exactly, as it does in production.
  const localFetch = (url, options = {}) => new Promise((resolve, reject) => {
    const req = http.request(url, { method: options.method || 'GET', headers: { Host: `127.0.0.1:${port}`, ...options.headers } }, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', chunk => text += chunk);
      res.on('end', () => resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300,
        headers: { get: name => res.headers[name.toLowerCase()] }, text: async () => text, json: async () => JSON.parse(text) }));
    });
    req.on('error', reject); req.end(options.body);
  });
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir,
      MULTI_AI_TEST_MODE: '1', MULTI_AI_DATA_DIR: path.join(dir, 'data'), PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', b => log += b);
  child.stderr.on('data', b => log += b);
  t.after(async () => {
    child.kill('SIGTERM');
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(2000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
    await fs.rm(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error(`Test server exited: ${log}`);
    try { const r = await localFetch(base + '/'); if (r.ok) break; } catch {}
    await delay(50);
  }
  async function request(route, body) {
    const r = await localFetch(base + route, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const value = await r.json();
    return { status: r.status, value };
  }
  const rootPage = await localFetch(base + '/');
  assert.equal(rootPage.status, 200);
  const rootHtml = await rootPage.text();
  assert.equal(rootHtml, await fs.readFile(new URL('public-next/index.html', root), 'utf8'));
  assert.match(rootHtml, /<div id="root"><\/div>/);
  const bundle = rootHtml.match(/src="([^"]+\.js)"/);
  assert.ok(bundle, 'built JavaScript exists');
  const asset = await localFetch(base + bundle[1]);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type'), /javascript/);
  const init = await request('/api/bootstrap');
  assert.equal(init.status, 200);
  assert.equal(init.value.state.notionTokenSet, true);
  assert.equal(init.value.state.agents.find(a => a.id === 'fixture-api').apiKeySet, true);
  assert.equal(init.value.state.groups[0].notionConfig.tokenSet, true);
  assert.doesNotMatch(JSON.stringify(init.value), /fixture-(?:api|notion|canvas)-secret/);
  for (const route of ['/', '/api/bootstrap']) {
    assert.equal((await localFetch(base + route, { headers: { Host: 'evil.example:3210' } })).status, 403);
    if (port !== 3210) assert.equal((await localFetch(base + route, { headers: { Host: '127.0.0.1:3210' } })).status, 403);
  }
  for (const headers of [{ Origin: 'https://evil.example', 'Content-Type': 'application/json' }, { 'Content-Type': 'text/plain' }, { Origin: 'null', 'Content-Type': 'application/json' }]) {
    assert.equal((await localFetch(base + '/api/agents/batch-update', { method: 'POST', headers, body: '{}' })).status, 403);
  }
  for (const key of ['', '********']) {
    const updated = await request('/api/agents/batch-update', { updates: [{ id: 'fixture-api', apiKey: key }] });
    assert.equal(updated.status, 200);
    assert.equal(updated.value.agents.find(a => a.id === 'fixture-api').apiKeySet, true);
    assert.doesNotMatch(JSON.stringify(updated.value), /fixture-api-secret/);
  }
  const single = await request('/api/agents', { id: 'fixture-api', apiKey: '' });
  assert.equal(single.status, 200);
  assert.equal(single.value.agents.find(a => a.id === 'fixture-api').apiKeySet, true);
  assert.equal((await request('/api/agents', { id: 'missing-agent', apiKey: 'x' })).status, 404);
  assert.equal((await request('/api/agents', { id: 'fixture-api', baseUrl: 123 })).status, 400);
  assert.equal((await request('/api/agents', { handle: 'Mock', baseUrl: 'ftp://bad.example' })).status, 400);
  // 同名通道不能再加；新加成功会带回新通道（不含密钥）
  const fixtureHandle = (await request('/api/bootstrap')).value?.state?.agents?.find(a => a.id === 'fixture-api')?.handle;
  if (fixtureHandle) assert.equal((await request('/api/agents', { handle: fixtureHandle, baseUrl: 'https://example.invalid/v1', models: 'x' })).status, 400);
  const added = await request('/api/agents', { handle: 'ZzNew', baseUrl: 'https://example.invalid/v1', apiKey: 'zz-secret-key', models: 'm1' });
  assert.equal(added.status, 200);
  assert.equal(added.value.agent.handle, 'ZzNew');
  assert.doesNotMatch(JSON.stringify(added.value), /zz-secret-key/);
  const putRejected = await localFetch(base + '/api/groups', { method: 'PUT', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(putRejected.status, 403);
  assert.equal((await localFetch(base + '/%ZZ')).status, 400);
  assert.equal((await localFetch(base + '/.env')).status, 404);
  const redir = await localFetch(base + '/next', { redirect: 'manual' });
  assert.equal(redir.status, 302);
  assert.equal(redir.headers.get('location'), '/');
  assert.doesNotMatch(JSON.stringify(init.value), /fixture-(?:api|notion|canvas)-secret|private-history-fixture/);
  const groupId = init.value.state.groups[0].id;
  const state = JSON.parse(await fs.readFile(path.join(dir, 'data', 'state.json'), 'utf8'));
  assert.equal(state.agents.find(a => a.id === 'fixture-api').apiKey, 'fixture-api-secret');
  assert.equal(state.notionToken, 'fixture-notion-secret');
  const live = await request(`/api/groups/live?groupId=${encodeURIComponent(groupId)}`);
  assert.equal(live.status, 200);
  assert.equal(live.value.group.id, groupId);
  assert.equal(live.value.group.agentStates['fixture-api'].apiHistorySet, true);
  assert.equal(live.value.group.agentStates['fixture-api'].apiHistory, undefined);
  assert.doesNotMatch(JSON.stringify(live.value), /fixture-(?:api|notion|canvas)-secret|private-history-fixture/);
  assert.equal(live.value.live.running, false);
  // 认不出的 @（复制来的文字、角色名）不再拦截预检
  const unknownPreview = await request('/api/chat/preview', { groupId, content: '复制来的 @林晚 和 @Claude2 这段', selectedAgentIds: ['fixture-api'] });
  assert.equal(unknownPreview.status, 200, JSON.stringify(unknownPreview.value));
  const blocked = await request('/api/chat/send', { groupId, content: 'This must never invoke an AI.' });
  assert.ok([400, 403, 409, 503].includes(blocked.status), JSON.stringify(blocked.value));
  assert.equal((await request('/api/agents/refresh-models', { agentId: 'fixture-api' })).status, 403);
  assert.equal((await request('/api/settings/notify', { test: 'mac' })).status, 200);
  for (const deletedRoute of ['/api/models/refresh', '/api/groups/decisions', '/api/groups/shared-docs', '/api/groups/notion/sync']) {
    const r = await localFetch(base + deletedRoute, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 404);
  }
  const after = await request(`/api/groups/live?groupId=${encodeURIComponent(groupId)}`);
  assert.equal(after.value.group.messages.length, 0, 'test mode cannot invoke or append real conversations');
  assert.equal(after.value.live.running, false);
});
