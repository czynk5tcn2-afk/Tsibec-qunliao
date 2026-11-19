import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secretFields } from '../src/settings-secrets.mjs';
import { preferredGroupId, read, write } from '../src/core.mjs';

test('next: blank and masked credentials are omitted', () => {
  for (const value of [undefined, null, '', '  ', '********', 'sk-••••', 'sk-…', '●●●●']) {
    assert.equal(JSON.stringify(secretFields(value)), '{}');
    assert.equal(JSON.stringify(secretFields(value, 'token')), '{}');
  }
});
test('next: actual credential replacement is trimmed and explicit', () => {
  assert.equal(JSON.stringify(secretFields(' sk-test-only ')), '{"apiKey":"sk-test-only"}');
  assert.equal(JSON.stringify(secretFields(' ntn_test-only ', 'token')), '{"token":"ntn_test-only"}');
});
test('restores locally selected group across reload, ahead of server selection', () => {
  const store = new Map();
  globalThis.localStorage = { getItem: k => store.get(k), setItem: (k,v) => store.set(k,v) };
  write('activeGroupId', 'B');
  assert.equal(preferredGroupId({ groups: [{id:'A'}, {id:'B'}], activeGroupId:'A' }, read('activeGroupId', '')), 'B');
});
test('deleted local group falls back to valid server selection then first group', () => {
  assert.equal(preferredGroupId({ groups: [{id:'A'}, {id:'B'}], activeGroupId:'B' }, 'deleted'), 'B');
  assert.equal(preferredGroupId({ groups: [{id:'A'}], activeGroupId:'deleted' }, 'deleted'), 'A');
  assert.equal(preferredGroupId({ groups: [], activeGroupId:'deleted' }, 'deleted'), '');
});
test('storage failure does not block restored server selection', () => {
  globalThis.localStorage = { getItem() { throw Error('blocked'); } };
  assert.equal(preferredGroupId({ groups: [{id:'A'}], activeGroupId:'A' }, read('activeGroupId', '')), 'A');
});
