import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { binNames, pathDirs, isExecutableFile, execFileCli } from './platform.mjs';

const versions = new Map();
const entries = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const versionPattern = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/;
function compareVersion(a, b) {
  const [ac, ap] = a.split(/-(.*)/s), [bc, bp] = b.split(/-(.*)/s);
  const an = ac.split('.').map(Number), bn = bc.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (an[i] !== bn[i]) return an[i] - bn[i];
  if (!ap || !bp) return ap === bp ? 0 : ap ? -1 : 1;
  return ap.localeCompare(bp, undefined, { numeric: true });
}

function candidates(kind, home, env = process.env, platform = process.platform) {
  const list = [];
  const add = (bin, source) => { if (!list.some(item => item.bin === bin)) list.push({ bin, source }); };
  const addNamed = (dir, source) => { for (const name of binNames(kind, platform)) add(path.join(dir, name), source); };
  if (kind !== 'claude' && kind !== 'codex') throw new Error('不支持的 CLI');
  if (platform === 'win32') {
    // Windows：原生安装在 %USERPROFILE%\.local\bin，WinGet 在 WinGet\Links，npm 全局在 %APPDATA%\npm，其余看 PATH。
    addNamed(path.join(home, '.local', 'bin'), kind === 'claude' ? 'Claude 原生安装' : '本机 CLI 安装');
    if (env.LOCALAPPDATA) addNamed(path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'), 'WinGet 安装');
    if (env.APPDATA) addNamed(path.join(env.APPDATA, 'npm'), 'npm 全局安装');
  } else {
    if (kind === 'claude') {
      // Only native macOS binaries, never the separate claude-code-vm Linux image.
      const desktop = path.join(home, 'Library/Application Support/Claude/claude-code');
      for (const version of entries(desktop).filter(e => e.isDirectory() && /^\d+\.\d+\.\d+/.test(e.name))) {
        for (const build of entries(path.join(desktop, version.name)).filter(e => e.isDirectory())) {
          add(path.join(desktop, version.name, build.name, 'claude.app/Contents/MacOS/claude'), 'Claude 桌面应用');
        }
      }
      for (const version of entries(path.join(home, '.local/share/claude/versions'))) {
        if (version.isFile() && /^\d+\.\d+\.\d+/.test(version.name)) add(path.join(home, '.local/share/claude/versions', version.name), 'Claude 原生安装');
      }
    } else {
      add('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex', 'ChatGPT 桌面应用');
      add('/Applications/Codex.app/Contents/Resources/codex', 'Codex 桌面应用');
    }
    for (const dir of [path.join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']) add(path.join(dir, kind), '本机 CLI 安装');
    add(path.join(home, '.gugu/agents/mise-bin', kind), '咕咕管理的 CLI');
  }
  for (const dir of pathDirs(env)) addNamed(dir, 'PATH 里找到的');
  return list;
}

async function inspect(candidate, env) {
  let realPath, stat;
  try {
    if (!isExecutableFile(candidate.bin)) return null;
    realPath = fs.realpathSync(candidate.bin);
    stat = fs.statSync(realPath);
    if (!stat.isFile()) return null;
  } catch { return null; }
  const key = `${realPath}:${stat.size}:${stat.mtimeMs}`;
  let version = versions.get(key);
  if (!version) {
    version = await new Promise(resolve => {
      execFileCli(candidate.bin, ['--version'], { env, timeout: 4000, maxBuffer: 64 * 1024, encoding: 'utf8' }, (error, stdout) => {
        resolve(error ? null : stdout.match(versionPattern)?.[1] || null);
      });
    });
    if (!version) return null;
    versions.set(key, version);
  }
  return { ...candidate, realPath, version, modifiedAt: stat.mtime.toISOString() };
}

// No installers, account changes, token reads or inference requests.
export async function discoverCli(kind, { home = os.homedir(), env = process.env } = {}) {
  const found = (await Promise.all(candidates(kind, home, env).map(candidate => inspect(candidate, env)))).filter(Boolean);
  found.sort((a, b) => compareVersion(b.version, a.version) || Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
  if (!found.length) throw new Error(`未发现可用的 ${kind} CLI，请检查本机安装`);
  return { ...found[0], checkedAt: new Date().toISOString() };
}

// Gemini 两种装法：Gemini.app 自带的 agy（有订阅额度模型），或单独装的 gemini 命令行。按顺序取第一个能执行的，都没有就返回首选路径（之后显示「没找到程序」）。
export function findExecutable(kind, { home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  const inDirs = dirs => dirs.flatMap(dir => binNames(kind, platform).map(name => path.join(dir, name)));
  const win = platform === 'win32';
  const list = kind === 'agy'
    ? (win ? inDirs(pathDirs(env)) : ['/Applications/Gemini.app/Contents/Helpers/agy', path.join(home, 'Applications/Gemini.app/Contents/Helpers/agy'), ...inDirs(pathDirs(env))])
    : kind === 'gemini'
      ? (win ? inDirs([env.APPDATA && path.join(env.APPDATA, 'npm'), ...pathDirs(env)].filter(Boolean)) : [path.join(home, '.local/bin/gemini'), '/opt/homebrew/bin/gemini', '/usr/local/bin/gemini', ...inDirs(pathDirs(env))])
      : (() => { throw new Error('不支持的 CLI'); })();
  for (const bin of list) if (isExecutableFile(bin)) return bin;
  return list[0] || '';
}
