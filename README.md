# Tsibec-qunliao · 群聊

在自己电脑上开一个「AI 群聊」：把 ChatGPT（Codex）、Claude、Gemini 和各家 API 模型拉进同一个群，@ 谁谁回答，也能让它们自由讨论。订阅版直接用你本机已经登录的命令行工具，不另外花 API 的钱。

![群聊界面（演示数据）](docs/screenshot.png)

*A local multi-AI group chat for macOS and Windows: @mention Codex, Claude Code, Gemini and any OpenAI-compatible API in one thread. Subscription channels drive the CLIs you are already logged into.*

> **主要在 macOS 上用。** Windows 已做适配，自动测试通过，但还没有真人在 Windows 上完整用过，遇到问题欢迎[提 Issue](https://github.com/czynk5tcn2-afk/Tsibec-qunliao/issues/new/choose)。详见下面的「系统支持」。

## 能做什么

- **@ 谁谁说话**：普通模式下只有被 @ 的 AI 回复；一句里 @ 好几个就按顺序接力，后一个能看到前一个的回复，同一个 AI 可以 @ 多次。
- **楼层补读，不重复花上下文**：消息按楼层编号，每个 AI 记着自己读到第几楼，下次 @ 它只补发没读过的楼层，接着用原来的会话。
- **自由讨论**：打开开关后，选中的 AI 轮流自己决定要不要发言；可以设每人发言上限和 API 花费上限，关掉开关会把这一轮说完再停。
- **插话或排队**：AI 回复时按 Enter 是插话（下一位就能读到）；点「排队」或按 ⌘/Ctrl+Enter，消息等这一轮结束后再按顺序自动发出，叫停时排队会暂停。
- **用量一眼看清**：每条回复下面有缓存命中、这轮新占的上下文、会话已用、花费估算。
- **多种通道**：
  - 订阅通道：Codex CLI（ChatGPT 账号）、Claude Code、Gemini（`Gemini.app` 自带的 `agy`，或单独装的 `gemini` 命令行）。
  - API 通道：OpenAI 以及 DeepSeek、Kimi、Qwen、Grok、GLM、MiniMax、小米 MiMo、豆包一键预设，也能填任何 OpenAI 兼容接口，可从接口拉模型列表。
- **导出**：整个群或选中的楼层导出成 Markdown。
- **可选：让 AI 写 Notion**：填了 Notion 集成密钥后，`ChatGPT-API` 通道可以建页、追加、修改（不能删内容）；每次写之前弹审批卡，写完可以一键撤回。没填密钥就完全不碰 Notion。

## 安装

需要 macOS 或 Windows 10/11，以及 [Node.js](https://nodejs.org/) 22.19 以上。

```bash
git clone https://github.com/czynk5tcn2-afk/Tsibec-qunliao.git
cd Tsibec-qunliao
npm ci
npm start
```

浏览器打开 <http://127.0.0.1:3210>（端口被占了可以 `PORT=3300 npm start` 换一个）。**还没装任何 AI 工具也能先看看**：打开 <http://127.0.0.1:3210/?demo> 是演示模式，全是示例数据，不会真的发给任何 AI。

**Windows**：下载或 `git clone` 后双击项目里的 `启动群聊.bat`，第一次会自动装依赖，然后在后台开服务（不留窗口）并打开网页；关掉双击 `停止群聊.bat`。日志在 `data\server.log`、`data\server-error.log`。

### 接上 AI（至少接一个）

| 通道 | 需要什么 | 怎么登录 |
|---|---|---|
| ChatGPT | [Codex CLI](https://github.com/openai/codex)，Mac 上装了 ChatGPT / Codex 桌面应用也行 | 终端运行 `codex login` |
| Claude | [Claude Code](https://docs.claude.com/en/docs/claude-code)，Mac 上装了 Claude 桌面应用也行 | 终端运行 `claude`，按提示登录 |
| Gemini | Mac 上的 `Gemini.app`（自带 `agy`，能用订阅额度里的模型），或单独装的 [Gemini CLI](https://github.com/google-gemini/gemini-cli) | 打开 Gemini.app 登录；或终端运行 `gemini` |
| API | 对应厂商的 API 密钥 | 页面右上角「设置」里填 |

第一次打开时如果一个都还没接好，聊天区会显示「先接上一个 AI」卡片：每家缺什么、该复制哪条命令都写在上面，接好后点「重新检查」。之后输入框左下角的通道菜单里，没接好的通道会灰掉并写明原因。

程序会自己在常见位置找这些工具：Mac 上是 `/Applications`、`~/.local/bin`、Homebrew 目录和你的 `PATH`；Windows 上是 `%USERPROFILE%\.local\bin`（Claude 原生安装）、`%APPDATA%\npm`（npm 全局安装）、WinGet 目录和你的 `PATH`，`.exe` 和 npm 的 `.cmd` 都认。设置里每个通道旁边会显示「已登录 / 没登录 / 没找到程序」。

### Mac：开机自动运行（可选）

```bash
zsh launcher/install-autostart.sh
```

装成 Mac 的后台服务：登录后自动开，崩了 10 秒内自动重开。想彻底关掉，双击 `停止群聊.command`。

想要一个双击就能打开的启动器：用「脚本编辑器」打开 `launcher/main.applescript`，存储为「应用程序」，放在项目文件夹里（它按自己所在的文件夹找项目）。

## 系统支持

在 macOS 上开发和日常使用。Windows 版写好了适配，GitHub 自动测试每次都在 Windows 上跑（找程序、启动 npm 装的 `.cmd`、中文和特殊符号参数、叫停、启动/停止脚本），但**还没有真人在 Windows 上登录真账号完整用过**。

| 功能 | macOS | Windows |
|---|---|---|
| 网页界面、群聊、楼层补读、自由讨论、导出、演示模式、写 Notion | ✅ | ✅ 自动测试通过 |
| API 通道（OpenAI、DeepSeek、Kimi 等） | ✅ | ✅ 自动测试通过 |
| ChatGPT（Codex CLI）、Claude Code 订阅通道 | ✅ | 应该能用：认得 `.exe` 和 npm 的 `.cmd`，没用真账号测过 |
| Gemini 订阅通道 | ✅（`Gemini.app` 的 `agy` 或 Gemini CLI） | 只能用 npm 装的 Gemini CLI（Windows 没有 `Gemini.app`），没用真账号测过 |
| 「立即叫停」 | ✅ | ✅ 用 `taskkill` 连子进程一起停，自动测试通过 |
| 启动 / 停止 | 启动器、开机自启、`停止群聊.command` | `启动群聊.bat`、`停止群聊.bat`（不做开机自启） |
| 「在终端里打开登录」 | ✅ 打开「终端」 | 打开一个命令行窗口 |
| 系统通知 | ✅ | 没有，网页内提示照常 |

在 Windows 上碰到问题，请截一张设置里「通道」页或「先接上一个 AI」卡片的图（会写出找到的是哪个程序、怎么启动的），连同报错原文一起[提 Issue](https://github.com/czynk5tcn2-afk/Tsibec-qunliao/issues/new/choose)。Linux 没专门适配，自动测试也在 Linux 上跑，大体和 Mac 的命令行用法一样。

## 安全和隐私

- **只在本机监听** `127.0.0.1:3210`，并检查请求来源，局域网里的其他设备连不上。
- **数据都在本机**：聊天记录、会话 ID、API 和 Notion 密钥都存在项目的 `data/` 文件夹里（明文 JSON，不会进 git）。页面拿到的数据里密钥都被去掉了。
- **AI 能动的文件**：每个群有自己的文件夹，AI 在里面读写附件。Codex 用 `workspace-write` 沙盒限制在这个文件夹，Claude 用 `acceptEdits`；**Gemini 的 `agy` 用了 `--dangerously-skip-permissions`**（不这样它在无头模式下没法调用工具），它能执行的操作不会逐个问你。介意的话别用 Gemini 通道。
- 订阅通道用的是你自己的账号和额度；API 通道按厂商价格计费，花费显示是估算。

## 开发

```bash
npm test          # 后端和前端测试
npm run build     # 改了 frontend-next/ 后重新构建到 public-next/
```

`MULTI_AI_TEST_MODE=1`（配合 `MULTI_AI_DATA_DIR` 指定一个临时文件夹）会挡住真实发送、Notion 写入、拉模型和系统通知，适合开一个测试用的服务。

## 许可

MIT，见 [LICENSE](LICENSE)。AI 品牌图标来自 [Lobe Icons](https://github.com/lobehub/lobe-icons)（MIT，见 `public/avatars/LICENSE`）。各 AI 的名称和商标属于各自公司，本项目与它们没有关系。
