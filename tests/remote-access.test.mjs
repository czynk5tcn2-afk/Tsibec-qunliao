// 手机远程访问：密钥登录、签名 Cookie、外网接口白名单
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRemoteConfig, isRemoteRequest, remoteRouteAllowed, remoteMutationOk, hashKey, sessionCookie, hasSession, createLoginGuard, COOKIE } from '../remote-access.mjs';

const cfg = { host: 'qunliao.example.com', keyHash: hashKey('abcde-fghij'), secret: 'x'.repeat(43) };
const req = (headers = {}) => ({ method: 'GET', headers: { host: cfg.host, ...headers }, socket: { remoteAddress: '127.0.0.1' } });
const cookieOf = setCookie => setCookie.split(';')[0];

test('密钥：大小写、空格、短横线都不影响；输错太多次会锁', () => {
  const guard = createLoginGuard({ limit: 3 });
  assert.equal(guard.check(cfg, 'ABCDE FGHIJ').ok, true);
  assert.equal(guard.check(cfg, 'abcdefghij').ok, true);
  assert.equal(guard.check(cfg, '').status, 401);
  assert.equal(guard.check(cfg, undefined).status, 401);
  assert.equal(guard.check(cfg, 'wrong').status, 401); // 第三次错，开始锁
  assert.equal(guard.check(cfg, 'abcde-fghij').status, 429);
  assert.equal(guard.check(cfg, 'abcde-fghij', Date.now() + 31 * 60_000).ok, true);
});

test('Cookie：签名对、没过期才算登录；换签名串就全部失效', () => {
  const now = Date.now();
  const c = cookieOf(sessionCookie(cfg, now));
  assert.match(sessionCookie(cfg, now), /HttpOnly; Secure; SameSite=Strict/);
  assert.equal(hasSession(req({ cookie: 'a=1; ' + c }), cfg, now), true);
  assert.equal(hasSession(req({ cookie: c }), cfg, now + 181 * 86400_000), false);
  assert.equal(hasSession(req({ cookie: c }), { ...cfg, secret: 'y'.repeat(43) }, now), false);
  const [issued] = c.slice(COOKIE.length + 1).split('.');
  assert.equal(hasSession(req({ cookie: `${COOKIE}=${Number(issued) + 100}.${c.split('.')[1]}` }), cfg, now), false);
  assert.equal(hasSession(req({ cookie: `${COOKIE}=garbage` }), cfg, now), false);
  assert.equal(hasSession(req(), cfg, now), false);
});

test('外网只认配置的域名，且连接来自本机隧道', () => {
  assert.equal(isRemoteRequest(req(), cfg), true);
  assert.equal(isRemoteRequest(req(), null), false);
  assert.equal(isRemoteRequest({ ...req(), socket: { remoteAddress: '192.168.1.5' } }, cfg), false);
  assert.equal(isRemoteRequest(req({ host: '127.0.0.1:3210' }), cfg), false);
});

test('外网接口白名单：看群、翻旧楼、发消息、登录，其余一律拒绝', () => {
  for (const p of ['/', '/api/m/overview', '/api/m/live', '/api/m/older', '/assets/mobile-abc.js', '/avatars/claude.svg']) assert.equal(remoteRouteAllowed('GET', p), true, p);
  for (const p of ['/api/chat/send', '/api/m/login']) assert.equal(remoteRouteAllowed('POST', p), true, p);
  for (const p of ['/api/bootstrap', '/api/events', '/api/groups/live', '/next', '/assets/../server.mjs']) assert.equal(remoteRouteAllowed('GET', p), false, p);
  for (const p of ['/api/agents', '/api/groups/delete', '/api/settings/notion', '/api/cli-login', '/api/notion/approval', '/api/groups/select']) assert.equal(remoteRouteAllowed('POST', p), false, p);
  assert.equal(remoteRouteAllowed('DELETE', '/api/chat/send'), false);
});

test('外网发消息要同源 JSON', () => {
  const post = headers => ({ method: 'POST', headers });
  assert.equal(remoteMutationOk(post({ origin: 'https://qunliao.example.com', 'content-type': 'application/json' }), cfg), true);
  assert.equal(remoteMutationOk(post({ origin: 'https://evil.com', 'content-type': 'application/json' }), cfg), false);
  assert.equal(remoteMutationOk(post({ 'content-type': 'application/json' }), cfg), false);
  assert.equal(remoteMutationOk(post({ origin: 'https://qunliao.example.com', 'content-type': 'text/plain' }), cfg), false);
});

test('配置文件缺字段或关掉就当没开', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-cfg-'));
  const file = path.join(dir, 'remote-access.json');
  assert.equal(loadRemoteConfig(file), null);
  fs.writeFileSync(file, JSON.stringify({ host: 'A.example.com', keyHash: cfg.keyHash, secret: cfg.secret }));
  assert.deepEqual(loadRemoteConfig(file), { host: 'a.example.com', keyHash: cfg.keyHash, secret: cfg.secret });
  fs.writeFileSync(file, JSON.stringify({ host: 'a.example.com', keyHash: cfg.keyHash, secret: cfg.secret, enabled: false }));
  assert.equal(loadRemoteConfig(file), null);
  fs.writeFileSync(file, JSON.stringify({ host: 'a.example.com', keyHash: 'short', secret: cfg.secret }));
  assert.equal(loadRemoteConfig(file), null);
  fs.writeFileSync(file, JSON.stringify({ host: 'a.example.com', keyHash: cfg.keyHash, secret: 'short' }));
  assert.equal(loadRemoteConfig(file), null);
});
