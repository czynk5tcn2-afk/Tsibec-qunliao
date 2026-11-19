// launchd 后台服务入口。必须由 node 直接启动：launchd 里的 zsh 读不了「文稿」文件夹，node 可以。
// 日志由 launchd 追加写入 data/server.log；启动时超过 5 MB 先复制成 server.log.1 再清空。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root); // plist 里不能写 WorkingDirectory：launchd 切进「文稿」会被拦，退出码 78
const log = path.join(root, 'data', 'server.log');
try {
  if (fs.statSync(log).size > 5 * 1024 * 1024) {
    fs.copyFileSync(log, `${log}.1`);
    fs.truncateSync(log, 0);
  }
} catch {}
console.log(`[launcher] ${new Date().toLocaleString('zh-CN', { hour12: false })} 启动服务`);
await import('../server.mjs');
