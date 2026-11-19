// 各系统差异集中在这里：路径分隔符、到哪找命令行工具、怎么启动和叫停。Mac/Linux 行为与原来一致，只有 Windows 走另一套。
// Windows 要点（2026-11-19 核对）：Node 20.12 起不让直接启动 .cmd/.bat（CVE-2024-27980，报 EINVAL）；
// npm 装的 codex/claude/gemini 是 .cmd 包装，读出它指向的 .js 直接用 node 跑，参数（中文、引号、换行）原样传；
// 认不出的 .cmd 交给 cross-spawn 转义后经 cmd.exe 启动（参数里有换行可能被截断）；detached 在 Windows 会弹黑窗口，所以不用。
import fs from 'node:fs';
import path from 'node:path';
import { spawn as nodeSpawn, execFile as nodeExecFile, execFileSync as nodeExecFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const crossSpawn = createRequire(import.meta.url)('cross-spawn');

export const IS_WIN = process.platform === 'win32';
export const IS_MAC = process.platform === 'darwin';

// Windows 的环境变量名不分大小写，复制出来的对象里常是 Path；找到原来那个键再改，不然会出现两个 PATH。
export function pathKey(env = process.env) {
  return Object.keys(env).find(key => key.toUpperCase() === 'PATH') || 'PATH';
}

export function pathDirs(env = process.env, delimiter = path.delimiter) {
  return String(env[pathKey(env)] || '').split(delimiter).filter(Boolean);
}

export function withExtraPath(env, dirs, delimiter = path.delimiter) {
  const key = pathKey(env);
  return { ...env, [key]: [...dirs, env[key] || ''].filter(Boolean).join(delimiter) };
}

// 子进程额外加进 PATH 的目录：后台服务启动时 PATH 很短，这些是常见的安装位置。
export function extraPathDirs(home, env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    return [
      env.APPDATA && path.join(env.APPDATA, 'npm'),
      path.join(home, '.local', 'bin'),
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
    ].filter(Boolean);
  }
  return ['/usr/local/bin', '/opt/homebrew/bin', path.join(home, '.local/bin'), path.join(home, '.gugu/agents/mise-bin')];
}

// 一个目录里某个命令可能叫什么名字。
export function binNames(name, platform = process.platform) {
  return platform === 'win32' ? ['.exe', '.cmd', '.bat', '.com'].map(ext => name + ext) : [name];
}

export function isExecutableFile(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch { return false; }
}

// npm 生成的 .cmd 包装最后一行是 "%_prog%" "%dp0%\node_modules\…\bin\x.js" %*，取出那个 .js。
export function npmShimTarget(bin) {
  let text;
  try { text = fs.readFileSync(bin, 'utf8'); } catch { return null; }
  const match = text.match(/"%~?dp0%?\\?([^"%]+?\.[cm]?js)"\s+%\*/i);
  if (!match) return null;
  const script = path.join(path.dirname(bin), ...match[1].split(/[\\/]/).filter(Boolean));
  return fs.existsSync(script) ? script : null;
}

// 实际怎么启动：kind 给体检页看（exe 直接启动、npm 用 node 跑包装指向的脚本、cmd 经 cmd.exe、unix 原样）。
export function resolveLaunch(bin, args = [], options = {}, platform = process.platform) {
  if (platform !== 'win32') return { command: bin, args, options, kind: 'unix' };
  const winOptions = { ...options, windowsHide: true };
  delete winOptions.detached;
  if (!/\.(cmd|bat)$/i.test(bin)) return { command: bin, args, options: winOptions, kind: 'exe' };
  const script = npmShimTarget(bin);
  if (script) return { command: process.execPath, args: [script, ...args], options: winOptions, kind: 'npm' };
  const parsed = crossSpawn._parse(bin, args, winOptions);
  return { command: parsed.command, args: parsed.args, options: parsed.options, kind: 'cmd' };
}

export function describeLaunch(bin, platform = process.platform) {
  if (!bin) return null;
  const { kind } = resolveLaunch(bin, [], {}, platform);
  return { kind, file: path.basename(bin) };
}

export function spawnCli(bin, args = [], options = {}) {
  const launch = resolveLaunch(bin, args, options);
  return nodeSpawn(launch.command, launch.args, launch.options);
}

// 和 child_process.execFile 同样的用法；Mac/Linux 直接就是它。
export function execFileCli(bin, args, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  const launch = resolveLaunch(bin, args, options || {});
  return nodeExecFile(launch.command, launch.args, launch.options, callback);
}

export function execFileSyncCli(bin, args, options = {}) {
  const launch = resolveLaunch(bin, args, options);
  return nodeExecFileSync(launch.command, launch.args, launch.options);
}

// 结束一个 CLI 和它启动的所有子进程。Mac/Linux 靠 detached 建的进程组；Windows 用 taskkill /T。
// 进程已经没了（ESRCH）由调用方决定怎么处理。
export function killProcessTree(pid) {
  if (!pid) return;
  if (IS_WIN) {
    nodeExecFile('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true }, () => {});
    return;
  }
  process.kill(-pid, 'SIGKILL');
}

// Windows 上开一个新的命令行窗口跑登录命令；路径有空格也能用（外面再包一层引号给 cmd /k 剥）。
export function openWindowsTerminal(bin, args, env) {
  const quote = s => (/[\s"&|<>^()]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : s);
  const line = [bin, ...args].map(quote).join(' ');
  const child = nodeSpawn(process.env.comspec || 'cmd.exe', ['/d', '/c', `start "login" cmd /d /k "${line}"`], {
    env, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, detached: true,
  });
  child.unref();
}
