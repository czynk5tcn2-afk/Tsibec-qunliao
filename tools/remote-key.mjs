// 生成手机远程访问的密钥：写 data/remote-access.json（只存密钥的哈希和 Cookie 签名用的随机串），
// 密钥原文写进 data/手机密钥.txt 给用户抄到手机上。重新跑一次就换新密钥，旧的登录全部失效。
// 用法：node tools/remote-key.mjs 你的域名   之后再换密钥可省略域名（沿用 data/remote-access.json 里的）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashKey } from '../remote-access.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dataDir = process.env.MULTI_AI_DATA_DIR ? path.resolve(process.env.MULTI_AI_DATA_DIR) : path.join(root, 'data');
const file = path.join(dataDir, 'remote-access.json');
let old = {};
try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
const host = process.argv[2] || old.host;
if (!host) { console.error('请带上手机访问用的域名，例如：node tools/remote-key.mjs chat.example.com'); process.exit(1); }
// 去掉容易看混的 0/o/1/l，手机上好输：5 组 × 5 位，约 120 位随机
const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
const bytes = crypto.randomBytes(25);
const key = Array.from({ length: 5 }, (_, g) => Array.from({ length: 5 }, (_, i) => alphabet[bytes[g * 5 + i] % alphabet.length]).join('')).join('-');
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(file, JSON.stringify({ host, keyHash: hashKey(key), secret: crypto.randomBytes(32).toString('base64url') }, null, 2) + '\n', { mode: 0o600 });
fs.writeFileSync(path.join(dataDir, '手机密钥.txt'), `手机打开 https://${host} ，输这个密钥（不分大小写，短横线可不输）：\n\n${key}\n`, { mode: 0o600 });
console.log(`已生成：${file}\n密钥原文在 ${path.join(dataDir, '手机密钥.txt')}`);
