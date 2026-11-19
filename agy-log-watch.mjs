// agy 遇到服务端报错（如 INVALID_ARGUMENT 400）时只写进自己的日志，不退出也不往 stdout 报错，
// 群聊不设超时就会一直等。这里按进程号找到本次 agy 的日志，看到致命报错且之后一段时间没有新输出，就判定失败。
import fs from 'node:fs';
import path from 'node:path';

const FATAL_LINE = /^E\d{4} [\d:.]+\s+\d+ errorreport\.go:\d+\] agent executor error: (.+)$/;

export function agyFatalError(text = '') {
  for (const line of String(text).split('\n')) {
    const match = line.trim().match(FATAL_LINE);
    if (match) return match[1].trim();
  }
  return null;
}

function findLogFor(logDir, pid, startedAt) {
  let names;
  try { names = fs.readdirSync(logDir).filter(name => /^cli-.*\.log$/.test(name)); }
  catch { return null; }
  const marker = `language server process with pid ${pid}`;
  for (const name of names) {
    const file = path.join(logDir, name);
    try {
      if (fs.statSync(file).mtimeMs < startedAt - 5000) continue;
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(8192);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      if (buf.subarray(0, n).toString('utf8').includes(marker)) return file;
    } catch { /* 日志可能正被轮转，下次再找 */ }
  }
  return null;
}

// onFatal(message) 在报错后 graceMs 内没有新输出时调用一次；返回 { noteOutput, stop }。
export function watchAgyLog({ pid, logDir, startedAt = Date.now(), onFatal, intervalMs = 2000, graceMs = 20000 }) {
  let file = null;
  let offset = 0;
  let pending = '';
  let fatal = null;
  let fatalAt = 0;
  let done = false;
  const tick = () => {
    if (done) return;
    if (!file) file = findLogFor(logDir, pid, startedAt);
    if (file && !fatal) {
      try {
        const size = fs.statSync(file).size;
        if (size > offset) {
          const fd = fs.openSync(file, 'r');
          const buf = Buffer.alloc(size - offset);
          fs.readSync(fd, buf, 0, buf.length, offset);
          fs.closeSync(fd);
          offset = size;
          const text = pending + buf.toString('utf8');
          const cut = text.lastIndexOf('\n');
          pending = cut === -1 ? text : text.slice(cut + 1);
          const found = agyFatalError(cut === -1 ? '' : text.slice(0, cut));
          if (found) { fatal = found; fatalAt = Date.now(); }
        }
      } catch { /* 读失败就下次再试 */ }
    }
    if (fatal && Date.now() - fatalAt >= graceMs) {
      done = true;
      clearInterval(timer);
      onFatal(fatal);
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return {
    // agy 报错后又有输出，说明它自己恢复了，撤销这次判定。
    noteOutput() { if (fatal) { fatal = null; fatalAt = 0; } },
    stop() { done = true; clearInterval(timer); },
    tick
  };
}
