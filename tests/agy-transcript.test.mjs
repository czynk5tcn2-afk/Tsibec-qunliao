import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { responseTextFromPayload, cleanLeakedPrefix, recoverTruncatedReply } from '../agy-transcript.mjs';

const varint = n => { const out = []; while (n > 127) { out.push((n & 127) | 128); n >>>= 7; } out.push(n); return Buffer.from(out); };
const field = (no, body) => Buffer.concat([varint(no * 8 + 2), varint(body.length), body]);
const payload = (text, thinking = '思考') => Buffer.concat([
  field(5, field(12, Buffer.from('id'))),
  field(20, Buffer.concat([field(1, Buffer.from(text)), field(3, Buffer.from(thinking))]))
]);

test('从回答步骤取出正文（字段 20.1）', () => {
  assert.equal(responseTextFromPayload(payload('完整回答 <thought> 后半段')), '完整回答 <thought> 后半段');
  assert.equal(responseTextFromPayload(Buffer.from([0xff, 0xff])), '');
});

test('去掉开头漏出的残标签', () => {
  assert.equal(cleanLeakedPrefix('\n\n</USER_REQUEST>\nWait 正文'), 'Wait 正文');
  assert.equal(cleanLeakedPrefix('</USER_REQUEST>\nWait, stray ("值得注意的是" etc.). Checked! Send it.下面是正文。'), '下面是正文。');
  assert.equal(cleanLeakedPrefix('Fine. 中文正文'), 'Fine. 中文正文');
  assert.equal(cleanLeakedPrefix('正文 </USER_REQUEST>'), '正文 </USER_REQUEST>');
});

test('回复被截断时从会话库捞回，没截断不动', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-conv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const id = '706f58a7-0be7-49c8-9327-9b75b2068663';
  const db = new DatabaseSync(path.join(dir, `${id}.db`));
  db.exec('CREATE TABLE steps (idx integer primary key, step_type integer, step_payload blob)');
  const insert = db.prepare('INSERT INTO steps VALUES (?, ?, ?)');
  insert.run(1, 15, payload('旧回答'));
  insert.run(2, 14, payload('别的步骤'));
  insert.run(3, 15, payload('\n\n</USER_REQUEST>\n开头的中文正文 `<thought>`. 下面是完整方案 2A 2B'));
  db.close();
  const full = await recoverTruncatedReply({ conversationsDir: dir, conversationId: id, reply: '</USER_REQUEST>\n开头的中文正文 `' });
  assert.equal(full, '开头的中文正文 `<thought>`. 下面是完整方案 2A 2B');  // 前缀不是英文，残标签后照留
  assert.equal(await recoverTruncatedReply({ conversationsDir: dir, conversationId: id, reply: '对不上的回复' }), null);
  assert.equal(await recoverTruncatedReply({ conversationsDir: dir, conversationId: 'agy_x', reply: '开头' }), null);
});
