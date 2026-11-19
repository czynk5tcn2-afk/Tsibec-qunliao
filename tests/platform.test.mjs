// 各系统通用的启动和叫停。用假的 AI 命令行测，不需要真装 codex/claude，也不登录任何账号。
// 只有 Windows 才跑的几条在 GitHub 自动测试的 windows-latest 上跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { binNames, withExtraPath, pathDirs, npmShimTarget, resolveLaunch, describeLaunch, spawnCli, execFileCli, killProcessTree, IS_WIN } from '../platform.mjs';
import { discoverCli, findExecutable } from '../cli-discovery.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qunliao-platform-'));
// 假 AI：把收到的参数和标准输入原样用 JSON 吐回来；带 --version 时报一个版本号。
const ECHO = `if (process.argv[2] === '--version') { console.log('9.9.9 (fake)'); process.exit(0); }
let input = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', d => input += d).on('end', () => console.log(JSON.stringify({ args: process.argv.slice(2), input })));`;
// npm 生成的 .cmd 包装（cmd-shim 的格式）
const npmShim = rel => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${rel}" %*\r\n`;

function fakeNpmInstall(dir, name) {
  const pkg = path.join(dir, 'node_modules', `fake-${name}`, 'bin');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, `${name}.js`), ECHO);
  fs.writeFileSync(path.join(dir, `${name}.cmd`), npmShim(`node_modules\\fake-${name}\\bin\\${name}.js`));
  return path.join(dir, `${name}.cmd`);
}

function run(child, input) {
  let out = '';
  child.stdout.setEncoding('utf8').on('data', d => out += d);
  child.stdin.end(input);
  return once(child, 'close').then(([code]) => ({ code, out }));
}

const TRICKY = ['中文参数 有空格', 'say "hi"', 'a&b|c^d<e>f%PATH%!x!', '第一行\n第二行', ''];

test('PATH：Windows 上沿用原来的 Path 键，不会多出第二个', () => {
  const env = withExtraPath({ Path: 'C:\\a;C:\\b' }, ['C:\\npm'], ';');
  assert.deepEqual(Object.keys(env), ['Path']);
  assert.deepEqual(pathDirs(env, ';'), ['C:\\npm', 'C:\\a', 'C:\\b']);
  assert.deepEqual(withExtraPath({ PATH: '/usr/bin' }, ['/x'], ':'), { PATH: '/x:/usr/bin' });
  assert.deepEqual(binNames('codex', 'win32'), ['codex.exe', 'codex.cmd', 'codex.bat', 'codex.com']);
  assert.deepEqual(binNames('codex', 'darwin'), ['codex']);
});

test('认得出 npm 的 .cmd 包装，改成用 node 直接跑它指向的脚本', () => {
  const dir = tmp();
  const bin = fakeNpmInstall(dir, 'codex');
  assert.equal(npmShimTarget(bin), path.join(dir, 'node_modules', 'fake-codex', 'bin', 'codex.js'));
  const launch = resolveLaunch(bin, ['exec', 'x'], { detached: true }, 'win32');
  assert.equal(launch.kind, 'npm');
  assert.equal(launch.command, process.execPath);
  assert.deepEqual(launch.args, [npmShimTarget(bin), 'exec', 'x']);
  assert.equal(launch.options.detached, undefined); // Windows 上 detached 会弹黑窗口
  assert.equal(launch.options.windowsHide, true);
  assert.equal(resolveLaunch('C:\\x\\claude.exe', [], {}, 'win32').kind, 'exe');
  assert.deepEqual(describeLaunch(bin, 'win32'), { kind: 'npm', file: 'codex.cmd' });
  assert.equal(resolveLaunch('/usr/local/bin/codex', ['a'], { detached: true }, 'darwin').options.detached, true);
});

test('叫停能结束 CLI 和它启动的子进程', { timeout: 10000 }, async () => {
  const program = `const { spawn } = require('node:child_process');
    const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    console.log(g.pid); setInterval(() => {}, 1000);`;
  const child = spawnCli(process.execPath, ['-e', program], { stdio: ['ignore', 'pipe', 'pipe'], detached: !IS_WIN });
  const [line] = await once(child.stdout.setEncoding('utf8'), 'data');
  const grandchild = Number(line.trim());
  const closed = once(child, 'close');
  killProcessTree(child.pid);
  await closed;
  const alive = () => { try { process.kill(grandchild, 0); return true; } catch { return false; } };
  for (let i = 0; i < 40 && alive(); i++) await delay(100);
  assert.equal(alive(), false);
});

test('Windows：npm 装的 .cmd 能启动，中文、引号、特殊符号、换行原样传过去', { skip: !IS_WIN, timeout: 20000 }, async () => {
  const bin = fakeNpmInstall(tmp(), 'claude');
  const { code, out } = await run(spawnCli(bin, TRICKY, { stdio: ['pipe', 'pipe', 'pipe'] }), '标准输入也是中文\n第二行');
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out), { args: TRICKY, input: '标准输入也是中文\n第二行' });
});

test('Windows：认不出的 .cmd 经 cmd.exe 启动，单行参数原样传', { skip: !IS_WIN, timeout: 20000 }, async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'echo.js'), ECHO);
  const bin = path.join(dir, 'custom tool.cmd');
  fs.writeFileSync(bin, `@set "SCRIPT=%~dp0echo.js"\r\n@node "%SCRIPT%" %*\r\n`);
  assert.equal(resolveLaunch(bin).kind, 'cmd');
  const args = ['中文 参数', 'say "hi"', 'a&b|c'];
  const { code, out } = await run(spawnCli(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] }), '');
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out).args, args);
});

test('Windows：在 npm 全局目录、原生安装位置和 PATH 里找到 codex/claude，并读出版本', { skip: !IS_WIN, timeout: 20000 }, async () => {
  const home = tmp(), appData = path.join(home, 'AppData', 'Roaming');
  fakeNpmInstall(path.join(appData, 'npm'), 'codex');
  const gemini = fakeNpmInstall(path.join(appData, 'npm'), 'gemini');
  const env = { ...process.env, APPDATA: appData, LOCALAPPDATA: path.join(home, 'AppData', 'Local') };
  const codex = await discoverCli('codex', { home, env });
  assert.equal(codex.bin, path.join(appData, 'npm', 'codex.cmd'));
  assert.equal(codex.version, '9.9.9');
  assert.equal(findExecutable('gemini', { home, env }), gemini);
  await new Promise((resolve, reject) => execFileCli(codex.bin, ['--version'], { encoding: 'utf8' }, (err, stdout) => err ? reject(err) : resolve(assert.match(stdout, /9\.9\.9/))));
});
