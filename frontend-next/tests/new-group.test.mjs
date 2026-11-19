import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { defaultGroupName, createGroupFlow } from '../src/new-group.mjs';
test('new group uses sequential default without duplicate names', () => {
  assert.equal(defaultGroupName([]), '新策划群 1');
  assert.equal(defaultGroupName([{name: '旧群'}, {name: '别的群'}]), '新策划群 3');
  assert.equal(defaultGroupName([{name: '新策划群 3'}, {name: '新策划群 4'}]), '新策划群 5');
});
test('repeated clicks create and activate one group', async () => {
  const flow = createGroupFlow(); let resolve, calls = 0; const activated = [], busy = [];
  const options = { groups: [], request: name => { calls++; assert.equal(name, '新策划群 1'); return new Promise(r => resolve = r); }, activate: r => activated.push(r), busy: b => busy.push(b) };
  const first = flow.create(options), second = flow.create(options);
  assert.equal(first, second); await Promise.resolve(); assert.equal(calls, 1);
  resolve({group: {id: 'new'}}); await first;
  assert.equal(activated.length, 1); assert.deepEqual(busy, [true, false]);
});
test('creation failure leaves group unchanged and allows retry', async () => {
  const flow = createGroupFlow(); let count = 0, activated = 0;
  const options = { groups: [], request: () => { if (!count++) throw Error('offline'); return {group: {id: 'retry'}}; }, activate: () => activated++ };
  await assert.rejects(flow.create(options), /offline/); assert.equal(activated, 0);
  await flow.create(options); assert.equal(activated, 1);
});
test('direct group button bypasses name dialog and focuses after activation', () => {
  const s = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
  const create = s.slice(s.indexOf('  const createNewGroup ='), s.indexOf('  const renameGroup ='));
  assert.ok(!create.includes('await ask('));
  assert.match(s, /aria-label="新建群聊"[^>]+onClick=\{createNewGroup\}/);
  assert.match(create, /focusNewGroup.current = r.group.id/);
  assert.match(s, /focusNewGroup.current !== gid/);
});
test('demo new group is active, empty and preserves previous groups', async () => {
  const { request } = await import('../src/demo.mjs');
  const before = await request('/api/bootstrap');
  const created = await request('/api/groups', {name: '新策划群 测试'});
  assert.equal(created.group.messages.length, 0);
  const after = await request('/api/bootstrap');
  assert.equal(after.state.activeGroupId, created.group.id);
  assert.equal(after.state.groups.length, before.state.groups.length + 1);
  for (const old of before.state.groups) assert.deepEqual(after.state.groups.find(g => g.id === old.id), old);
});
