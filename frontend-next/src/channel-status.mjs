// 通道能不能用、不能用时怎么接上。设置弹窗、输入框通道菜单、空群接入卡共用。
// 安装命令以各家官方说明为准（2026-11-19 核对）：Codex README、Claude Code 安装文档、Gemini CLI 安装文档。
import { T } from './i18n.mjs';

export const NOT_INSTALLED = T('没找到程序', 'Not installed');

export const cliKey = (type) => (type === 'cli-codex' ? 'codex' : type === 'cli-claude' ? 'claude' : type === 'cli-gemini' ? 'gemini' : '');

export function channelStatus(a, cli) {
  if (a.type === 'custom-api') return a.apiKeySet ? { text: T('密钥已填', 'Key added'), ok: true } : { text: T('还没填密钥', 'No key yet'), ok: false };
  const s = cli?.[cliKey(a.type)];
  if (!s) return { text: T('没检测', 'Not checked'), ok: false };
  if (s.loggedIn || s.ok) return { text: T('已登录', 'Signed in'), ok: true };
  return { text: s.installed ? T('没登录', 'Not signed in') : NOT_INSTALLED, ok: false };
}

const isAgy = (s) => /[\\/]agy(\.exe|\.cmd)?$/i.test(String(s?.bin || ''));
const isWin = (s) => s?.platform === 'win32';

// Windows 上体检页多写一句：用的哪个程序文件、怎么启动的，Windows 用户报问题时截图就能看出来。
const LAUNCH_TEXT = { exe: T('直接启动', 'Runs directly'), npm: T('npm 包装，用 node 启动', 'npm wrapper, runs via node'), cmd: T('经 cmd 启动，长消息可能出错', 'Runs via cmd, long messages may fail') };
export function launchLabel(s) {
  if (!isWin(s) || !s?.launch?.file) return '';
  return `${s.launch.file} · ${LAUNCH_TEXT[s.launch.kind] || s.launch.kind}`;
}

// 不能用时给的步骤：一句说明 + 可复制的命令；canLogin 表示可以让服务直接在终端里打开登录。
export function setupSteps(a, cli) {
  const key = cliKey(a.type);
  const s = cli?.[key] || {};
  // Windows：PowerShell 5 不认 &&，命令分开写；没有 Mac 上的桌面应用和 Gemini.app 可用。
  if (isWin(s)) {
    if (key === 'codex') return s.installed
      ? { note: T('在终端里登录一次 ChatGPT 账号：', 'Sign in to ChatGPT once in a terminal:'), cmds: ['codex login'], canLogin: true }
      : { note: T('在 PowerShell 里装上 Codex 命令行后登录一次（要先装 Node.js）：', 'Install the Codex CLI in PowerShell, then sign in once (requires Node.js):'), cmds: ['npm install -g @openai/codex', 'codex login'], sep: '; ' };
    if (key === 'claude') return s.installed
      ? { note: T('在终端里登录一次 Claude 账号：', 'Sign in to Claude once in a terminal:'), cmds: ['claude auth login'], canLogin: true }
      : { note: T('在 PowerShell 里装上 Claude Code，装完重开一个窗口运行 claude 按提示登录：', 'Install Claude Code in PowerShell, then open a new window, run claude and follow the sign-in prompts:'), cmds: ['irm https://claude.ai/install.ps1 | iex'] };
    if (key === 'gemini') return s.installed
      ? { note: T('在终端里运行一次 gemini，按提示登录：', 'Run gemini once in a terminal and follow the sign-in prompts:'), cmds: ['gemini'], canLogin: true }
      : { note: T('在 PowerShell 里装上 Gemini 命令行后运行一次登录（要先装 Node.js）：', 'Install the Gemini CLI in PowerShell, then run it once to sign in (requires Node.js):'), cmds: ['npm install -g @google/gemini-cli', 'gemini'], sep: '; ' };
  }
  if (key === 'codex') return s.installed
    ? { note: T('在终端里登录一次 ChatGPT 账号：', 'Sign in to ChatGPT once in a terminal:'), cmds: ['codex login'], canLogin: true }
    : { note: T('装上 Codex 命令行后登录一次（装了 ChatGPT 桌面应用也行）：', 'Install the Codex CLI, then sign in once (the ChatGPT desktop app also works):'), cmds: ['npm install -g @openai/codex', 'codex login'] };
  if (key === 'claude') return s.installed
    ? { note: T('在终端里登录一次 Claude 账号：', 'Sign in to Claude once in a terminal:'), cmds: ['claude auth login'], canLogin: true }
    : { note: T('装上 Claude Code 后运行它，按提示登录（装了 Claude 桌面应用也行）：', 'Install Claude Code, run it and follow the sign-in prompts (the Claude desktop app also works):'), cmds: ['curl -fsSL https://claude.ai/install.sh | bash', 'claude'] };
  if (key === 'gemini') {
    if (s.installed && isAgy(s)) return { note: T('打开 Gemini.app 登录 Google 账号，回来点「重新检查」。', 'Open Gemini.app, sign in with Google, then come back and click Check again.'), cmds: [] };
    if (s.installed) return { note: T('在终端里运行一次 gemini，按提示登录：', 'Run gemini once in a terminal and follow the sign-in prompts:'), cmds: ['gemini'] };
    return { note: T('有 Gemini.app 的话打开它登录就行（能用订阅额度里的模型）；没有就装 Gemini 命令行：', 'If you have Gemini.app, just open it and sign in (gives you subscription models). Otherwise install the Gemini CLI:'), cmds: ['npm install -g @google/gemini-cli', 'gemini'] };
  }
  return { note: T('在设置里填上这家的 API 密钥。', 'Add this provider’s API key in settings.'), cmds: [] };
}

// 订阅通道一家一行；API 通道合成一行（填了哪家都算能用）。
export function setupRows(agents, cli) {
  const base = (agents || []).filter((a) => !a.baseAgentId);
  const rows = base.filter((a) => a.type !== 'custom-api').map((a) => ({ id: a.id, agent: a, ...channelStatus(a, cli) }));
  const apis = base.filter((a) => a.type === 'custom-api');
  if (apis.length) {
    const filled = apis.filter((a) => a.apiKeySet).length;
    rows.push({ id: 'api', api: true, count: apis.length, names: apis.map((a) => a.handle), ok: filled > 0, text: filled ? T(`已填 ${filled} 家`, `${filled} key${filled === 1 ? '' : 's'} added`) : T('还没填密钥', 'No key yet') });
  }
  return rows;
}

export const anyChannelReady = (agents, cli) => setupRows(agents, cli).some((r) => r.ok);
