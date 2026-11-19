import test from 'node:test';
import assert from 'node:assert/strict';
import { channelStatus, setupSteps, setupRows, anyChannelReady, launchLabel } from '../src/channel-status.mjs';

const agents = [
  { id: 'chatgpt', handle: 'ChatGPT', type: 'cli-codex' },
  { id: 'claude', handle: 'Claude', type: 'cli-claude' },
  { id: 'gemini', handle: 'Gemini', type: 'cli-gemini' },
  { id: 'deepseek', handle: 'DeepSeek', type: 'custom-api', apiKeySet: false },
  { id: 'kimi', handle: 'Kimi', type: 'custom-api', apiKeySet: false },
  { id: 'claude-2', handle: 'Claude-2', type: 'cli-claude', baseAgentId: 'claude' },
];

test('新用户什么都没装：没有能用的通道，每家给出安装命令', () => {
  const cli = { codex: { installed: false }, claude: { installed: false }, gemini: { installed: false } };
  assert.equal(anyChannelReady(agents, cli), false);
  const rows = setupRows(agents, cli);
  assert.deepEqual(rows.map(r => [r.id, r.text]), [['chatgpt', '没找到程序'], ['claude', '没找到程序'], ['gemini', '没找到程序'], ['api', '还没填密钥']]);
  assert.match(setupSteps(agents[0], cli).cmds[0], /@openai\/codex/);
  assert.match(setupSteps(agents[1], cli).cmds[0], /claude\.ai\/install\.sh/);
  assert.match(setupSteps(agents[2], cli).cmds[0], /@google\/gemini-cli/);
});

test('装了没登录：给登录命令；Gemini.app 的 agy 让去应用里登录', () => {
  const cli = { codex: { installed: true }, claude: { installed: true }, gemini: { installed: true, bin: '/Applications/Gemini.app/Contents/Helpers/agy' } };
  assert.deepEqual(setupSteps(agents[0], cli), { note: '在终端里登录一次 ChatGPT 账号：', cmds: ['codex login'], canLogin: true });
  assert.equal(setupSteps(agents[1], cli).canLogin, true);
  assert.deepEqual(setupSteps(agents[2], cli).cmds, []);
  assert.equal(channelStatus(agents[2], cli).text, '没登录');
});

test('任何一个能用就不显示接入卡；分身不重复算，API 合成一行', () => {
  const cli = { codex: { installed: false }, claude: { installed: true, loggedIn: true }, gemini: { installed: false } };
  assert.equal(anyChannelReady(agents, cli), true);
  assert.equal(setupRows(agents, cli).length, 4);
  const onlyApi = agents.map(a => a.id === 'kimi' ? { ...a, apiKeySet: true } : a);
  assert.equal(anyChannelReady(onlyApi, {}), true);
  assert.equal(setupRows(onlyApi, {}).find(r => r.id === 'api').text, '已填 1 家');
});

test('Windows：安装命令换成 PowerShell 版，体检行写出程序文件和启动方式', () => {
  const win = { platform: 'win32' };
  const cli = { codex: { ...win, installed: false }, claude: { ...win, installed: false }, gemini: { ...win, installed: true, bin: 'C:\\Users\\u\\AppData\\Roaming\\npm\\gemini.cmd', launch: { kind: 'npm', file: 'gemini.cmd' } } };
  assert.match(setupSteps(agents[1], cli).cmds[0], /install\.ps1/);
  assert.equal(setupSteps(agents[0], cli).sep, '; ');
  assert.equal(setupSteps(agents[2], cli).canLogin, true);
  assert.equal(launchLabel(cli.gemini), 'gemini.cmd · npm 包装，用 node 启动');
  assert.equal(launchLabel({ platform: 'darwin', launch: { kind: 'unix', file: 'claude' } }), '');
  assert.equal(setupSteps(agents[2], { gemini: { ...win, installed: true, bin: 'C:\\tools\\agy.exe' } }).canLogin, true);
});
