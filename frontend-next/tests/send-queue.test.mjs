import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeQueues, queueOf, enqueue, removeItem, setPaused, nextToSend } from '../src/send-queue.mjs';

const item = (id, text = id) => ({ id, text, payload: { groupId: 'g', content: text } });

test('排队按顺序进出，清空后连暂停状态一起清掉', () => {
  let q = enqueue({}, 'g', item('a'));
  q = enqueue(q, 'g', item('b'));
  assert.deepEqual(queueOf(q, 'g').items.map(i => i.id), ['a', 'b']);
  q = setPaused(q, 'g', '已叫停');
  q = removeItem(q, 'g', 'a');
  assert.equal(queueOf(q, 'g').paused, '已叫停');
  q = removeItem(q, 'g', 'b');
  assert.deepEqual(q, {});
  assert.deepEqual(setPaused({}, 'g', '已叫停'), {}, '空队列不记暂停');
});

test('只在这轮整个结束、没暂停、在线时才发第一条', () => {
  const q = enqueue(enqueue({}, 'g', item('a')), 'g', item('b'));
  assert.equal(nextToSend(q, 'g', { running: true }), null);
  assert.equal(nextToSend(q, 'g', undefined), null, '还没读到状态不发');
  assert.equal(nextToSend(q, 'g', {}), null);
  assert.equal(nextToSend(q, 'g', { running: false, storageError: '存档坏了' }), null);
  assert.equal(nextToSend(q, 'g', { running: false, approvals: [{ id: 1 }] }), null);
  assert.equal(nextToSend(q, 'g', { running: false }, { offline: true }), null);
  assert.equal(nextToSend(q, 'g', { running: false }, { busy: true }), null);
  assert.equal(nextToSend(setPaused(q, 'g', '发送失败'), 'g', { running: false }), null);
  assert.equal(nextToSend(q, 'g', { running: false, approvals: [] }).id, 'a');
  assert.equal(nextToSend(q, 'other', { running: false }), null);
});

test('读本地存档时丢掉坏数据', () => {
  assert.deepEqual(normalizeQueues(null), {});
  assert.deepEqual(normalizeQueues([1]), {});
  const q = normalizeQueues({ g: { items: [item('a'), { id: 'x' }, null], paused: 5 }, empty: { items: [] } });
  assert.deepEqual(Object.keys(q), ['g']);
  assert.deepEqual(q.g.items.map(i => i.id), ['a']);
  assert.equal(q.g.paused, '');
});
