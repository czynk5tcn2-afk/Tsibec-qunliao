import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';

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

function candidates(kind, home) {
  const list = [];
  const add = (bin, source) => list.push({ bin, source });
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
  } else if (kind === 'codex') {
    add('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex', 'ChatGPT 桌面应用');
    add('/Applications/Codex.app/Contents/Resources/codex', 'Codex 桌面应用');
  } else throw new Error('不支持的 CLI');
  for (const dir of [path.join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']) add(path.join(dir, kind), '本机 CLI 安装');
  add(path.join(home, '.gugu/agents/mise-bin', kind), '咕咕管理的 CLI');
  return list;
}

async function inspect(candidate, env) {
  let realPath, stat;
  try {
    fs.accessSync(candidate.bin, fs.constants.X_OK);
    realPath = fs.realpathSync(candidate.bin);
    stat = fs.statSync(realPath);
    if (!stat.isFile()) return null;
  } catch { return null; }
  const key = `${realPath}:${stat.size}:${stat.mtimeMs}`;
  let version = versions.get(key);
  if (!version) {
    version = await new Promise(resolve => {
      execFile(candidate.bin, ['--version'], { env, timeout: 4000, maxBuffer: 64 * 1024, encoding: 'utf8' }, (error, stdout) => {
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
  const found = (await Promise.all(candidates(kind, home).map(candidate => inspect(candidate, env)))).filter(Boolean);
  found.sort((a, b) => compareVersion(b.version, a.version) || Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
  if (!found.length) throw new Error(`未发现可用的 ${kind} CLI，请检查本机安装`);
  return { ...found[0], checkedAt: new Date().toISOString() };
}

// Gemini 两种装法：Gemini.app 自带的 agy（有订阅额度模型），或单独装的 gemini 命令行。按顺序取第一个能执行的，都没有就返回首选路径（之后显示「没找到程序」）。
export function findExecutable(kind, { home = os.homedir(), env = process.env } = {}) {
  const pathDirs = String(env.PATH || '').split(':').filter(Boolean);
  const list = kind === 'agy'
    ? ['/Applications/Gemini.app/Contents/Helpers/agy', path.join(home, 'Applications/Gemini.app/Contents/Helpers/agy'), ...pathDirs.map(d => path.join(d, 'agy'))]
    : kind === 'gemini'
      ? [path.join(home, '.local/bin/gemini'), '/opt/homebrew/bin/gemini', '/usr/local/bin/gemini', ...pathDirs.map(d => path.join(d, 'gemini'))]
      : (() => { throw new Error('不支持的 CLI'); })();
  for (const bin of list) {
    try { fs.accessSync(bin, fs.constants.X_OK); if (fs.statSync(bin).isFile()) return bin; } catch {}
  }
  return list[0];
}
