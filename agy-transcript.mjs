// agy 遇到正文里的字面 `<thought>` 会把后面全当思考吞掉，群里只剩开头几句。
// 完整回答仍存在 agy 自己的会话库里：~/.gemini/antigravity-cli/conversations/<会话id>.db
// steps 表 step_type=15 是模型回答，step_payload（protobuf）的字段 20.1 是正文。
import fs from 'node:fs';
import path from 'node:path';

const RESPONSE_STEP_TYPE = 15;

function readVarint(buf, i) {
  let value = 0, shift = 0;
  for (;;) {
    if (i >= buf.length || shift > 49) throw new Error('bad varint');
    const byte = buf[i++];
    value += (byte & 0x7f) * 2 ** shift;
    shift += 7;
    if (!(byte & 0x80)) return [value, i];
  }
}

// 只取某个字段号的长度型子块（第一个）
function lengthField(buf, wanted) {
  let i = 0;
  while (i < buf.length) {
    let key;
    [key, i] = readVarint(buf, i);
    const field = Math.floor(key / 8), wire = key % 8;
    if (wire === 0) [, i] = readVarint(buf, i);
    else if (wire === 1) i += 8;
    else if (wire === 5) i += 4;
    else if (wire === 2) {
      let len;
      [len, i] = readVarint(buf, i);
      if (i + len > buf.length) throw new Error('bad length');
      if (field === wanted) return buf.subarray(i, i + len);
      i += len;
    } else throw new Error('bad wire type');
  }
  return null;
}

export function responseTextFromPayload(payload) {
  try {
    const buf = Buffer.from(payload);
    const response = lengthField(buf, 20);
    const text = response && lengthField(response, 1);
    return text ? text.toString('utf8') : '';
  } catch {
    return '';
  }
}

// 去掉模型漏出来的开头残标签（如 `</USER_REQUEST>`）；有残标签时，后面紧跟的英文自言自语
// （以英文句号结尾、紧接中文正文）也一起去掉
export function cleanLeakedPrefix(text) {
  const raw = String(text || '');
  const stripped = raw.replace(/^\s*<\/?[A-Z_]+>\s*/, '');
  if (stripped === raw) return raw.trim();
  const m = /[.!?]\s*(?=[一-鿿])/.exec(stripped);
  if (m) {
    const head = stripped.slice(0, m.index);
    const ascii = head.replace(/[^\x00-\x7f]/g, '').length;
    if (head.length && ascii / head.length >= 0.8) return stripped.slice(m.index + m[0].length).trim();
  }
  return stripped.trim();
}

const norm = s => String(s || '').replace(/\s+/g, '');

// 回复被截断时，从会话库取最后一条回答；只有它以群里收到的文字开头、且更长时才替换
export async function recoverTruncatedReply({ conversationsDir, conversationId, reply }) {
  if (!conversationId || !/^[0-9a-f-]{36}$/i.test(conversationId)) return null;
  const file = path.join(conversationsDir, `${conversationId}.db`);
  if (!fs.existsSync(file)) return null;
  let db;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    const row = db.prepare('SELECT step_payload FROM steps WHERE step_type = ? ORDER BY idx DESC LIMIT 1').get(RESPONSE_STEP_TYPE);
    const full = row?.step_payload ? responseTextFromPayload(row.step_payload).trim() : '';
    const got = norm(reply);
    if (!full || !got || !norm(full).startsWith(got) || norm(full).length <= got.length) return null;
    return cleanLeakedPrefix(full);
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
  }
}
