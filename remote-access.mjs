// 手机远程访问（2026-11-22）：Cloudflare 隧道把 https://<host> 转到本机 3210。
// 登录用密钥（Cloudflare 的邮箱验证码要绑卡，用户选了密钥）：手机第一次输一次，之后靠签名 Cookie 记住 180 天。
// 外网只放行手机页要用的几个接口。配置在 data/remote-access.json，由 tools/remote-key.mjs 生成：
//   { "host": "chat.example.com", "keyHash": "<密钥的 sha256>", "secret": "<Cookie 签名用>" }
// 没有这个文件或 enabled:false 就完全关闭，只认本机。换密钥 = 重新跑脚本，旧 Cookie 全部失效。
import fs from 'node:fs';
import crypto from 'node:crypto';

const LOOPBACKS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export const COOKIE = 'qunliao_m';
const MAX_AGE_S = 180 * 24 * 3600;

export function loadRemoteConfig(file) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!c || c.enabled === false) return null;
    if (typeof c.host !== 'string' || !/^[0-9a-f]{64}$/.test(c.keyHash || '') || typeof c.secret !== 'string' || c.secret.length < 32) return null;
    return { host: c.host.trim().toLowerCase(), keyHash: c.keyHash, secret: c.secret };
  } catch {
    return null;
  }
}

export const hashKey = key => crypto.createHash('sha256').update(String(key).trim().toLowerCase().replace(/[\s-]+/g, '')).digest('hex');

// 外网只认 Host 等于配置的域名、且连接来自本机（cloudflared 在本机转发）的请求。
export function isRemoteRequest(req, cfg) {
  if (!cfg) return false;
  return String(req.headers.host || '').toLowerCase() === cfg.host && LOOPBACKS.has(req.socket?.remoteAddress);
}

const REMOTE_GET = new Set(['/', '/index.html', '/api/m/overview', '/api/m/live', '/api/m/older']);
const REMOTE_POST = new Set(['/api/chat/send', '/api/m/login']);

export function remoteRouteAllowed(method, pathname) {
  if (method === 'GET' || method === 'HEAD') {
    return REMOTE_GET.has(pathname) || /^\/(assets|avatars)\/[\w.-]+$/.test(pathname) || pathname === '/favicon.svg';
  }
  if (method === 'POST') return REMOTE_POST.has(pathname);
  return false;
}

export function remoteMutationOk(req, cfg) {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  if (req.headers.origin !== `https://${cfg.host}`) return false;
  const contentType = req.headers['content-type'];
  return typeof contentType === 'string' && contentType.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

const sign = (secret, issued) => crypto.createHmac('sha256', secret).update('qunliao-m:' + issued).digest('base64url');

export function sessionCookie(cfg, now = Date.now()) {
  const issued = String(Math.floor(now / 1000));
  return `${COOKIE}=${issued}.${sign(cfg.secret, issued)}; Path=/; Max-Age=${MAX_AGE_S}; HttpOnly; Secure; SameSite=Strict`;
}

export function hasSession(req, cfg, now = Date.now()) {
  const raw = String(req.headers.cookie || '').split(/;\s*/).find(p => p.startsWith(COOKIE + '='));
  if (!raw) return false;
  const [issued, mac] = raw.slice(COOKIE.length + 1).split('.');
  if (!/^\d{9,11}$/.test(issued || '') || !mac) return false;
  const age = now / 1000 - Number(issued);
  if (age < -60 || age > MAX_AGE_S) return false;
  const expected = Buffer.from(sign(cfg.secret, issued));
  const got = Buffer.from(mac);
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

// 输错太多次就锁一会儿：10 分钟内错 8 次，锁 30 分钟（只有一个人用，全局计数就够）
export function createLoginGuard({ window = 600_000, limit = 8, lock = 1_800_000 } = {}) {
  let fails = [], lockedUntil = 0;
  return {
    check(cfg, key, now = Date.now()) {
      if (now < lockedUntil) return { ok: false, status: 429, error: `输错太多次，${Math.ceil((lockedUntil - now) / 60000)} 分钟后再试` };
      const a = Buffer.from(hashKey(key || ''), 'hex');
      const b = Buffer.from(cfg.keyHash, 'hex');
      if (typeof key === 'string' && key.trim() && crypto.timingSafeEqual(a, b)) { fails = []; return { ok: true }; }
      fails = fails.filter(t => now - t < window);
      fails.push(now);
      if (fails.length >= limit) { lockedUntil = now + lock; fails = []; }
      return { ok: false, status: 401, error: '密钥不对' };
    },
  };
}

// 没登录时外网打开任何页面都给这个登录页
export const LOGIN_PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta name="color-scheme" content="light dark"><title>群聊</title>
<style>
:root{--bg:#f1f2fb;--card:#fff;--ink:#211c3b;--muted:#67628a;--accent:#6b4dff;--danger:#d92b2e;--line:#bdbce0}
@media (prefers-color-scheme:dark){:root{--bg:#15132a;--card:#24204a;--ink:#efecff;--muted:#9a94c4;--accent:#9a85ff;--danger:#ff6b6e;--line:#4a4482}}
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font-family:"Yuanti SC","PingFang SC",-apple-system,"Noto Sans SC",sans-serif;padding:16px}
form{width:100%;max-width:340px;background:var(--card);border:2px solid #211c3b;border-radius:22px;padding:22px 18px;box-shadow:4px 4px 0 var(--accent)}
h1{margin:0 0 6px;font-size:20px}p{margin:0 0 16px;color:var(--muted);font-size:14px;line-height:1.6}
input{width:100%;font:16px ui-monospace,Menlo,monospace;padding:11px 12px;border-radius:14px;border:1.5px solid var(--line);background:transparent;color:inherit;outline:none}
input:focus{border-color:var(--accent)}
button{margin-top:14px;width:100%;padding:12px;border:1.5px solid #211c3b;border-radius:16px;background:var(--accent);color:#fff;font-size:16px;font-weight:700;font-family:inherit;box-shadow:2px 2px 0 #211c3b}
button:disabled{opacity:.6}#err{color:var(--danger);font-size:13.5px;margin:10px 0 0;min-height:1em}
</style></head><body><form id="f"><h1>群聊</h1><p>输一次密钥，这台手机就记住了。</p>
<input id="k" type="password" autocomplete="current-password" placeholder="密钥" aria-label="密钥" required autofocus>
<button id="b">进入</button><p id="err" role="alert"></p></form>
<script>
document.getElementById('f').onsubmit=async e=>{e.preventDefault();const b=document.getElementById('b'),err=document.getElementById('err');b.disabled=true;err.textContent='';
try{const r=await fetch('/api/m/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:document.getElementById('k').value})});
const d=await r.json().catch(()=>({}));if(r.ok){location.replace('/');return}err.textContent=d.error||'登录失败'}catch{err.textContent='连不上电脑'}b.disabled=false};
</script></body></html>`;
