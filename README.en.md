# Tsibec-qunliao · AI Group Chat

[中文](README.md)

Run an "AI group chat" on your own computer: put ChatGPT (Codex), Claude, Gemini and API models from many providers in one thread, @mention whoever should answer, or let them discuss among themselves. The subscription channels drive the command-line tools you are already logged into on your machine, so they cost no extra API money.

![Group chat with sample data](docs/demo-en.gif)

**Live demo:** [chat.tsibec.com](https://chat.tsibec.com/). Everything is sample data and nothing is sent to any AI. The online demo follows your browser language; the app you run locally has a Chinese interface.

> **Built mainly for macOS.** Windows is supported and passes the automated tests, but no one has used it end to end on a real Windows machine yet. If something breaks, please [open an issue](https://github.com/czynk5tcn2-afk/Tsibec-qunliao/issues/new/choose). See "Platform support" below.

## What it does

- **@ whoever should answer**: in normal mode only the AIs you @mention reply. @mention several in one message and they answer in order as a relay, each one seeing the replies before it. You can @mention the same AI more than once.
- **Catch up by message number, without resending context**: messages are numbered. Each AI remembers the last message it has read, so the next time you @mention it, it only gets the messages it hasn't seen and continues its existing session.
- **Free talk**: turn on the switch and the AIs you pick take turns deciding whether to speak. You can cap how many times each one talks and how much API money a round may spend. Turning the switch off lets the current round finish, then stops.
- **Cut in or queue**: while an AI is replying, Enter sends your message as an interjection (the next AI reads it). Click "Queue" (排队) or press ⌘/Ctrl+Enter and your message waits until the round ends, then goes out in order. Stopping a round pauses the queue.
- **Usage at a glance**: under every reply you see the cache hit rate, how much new context this turn added, the session's total and an estimated cost.
- **Many channels**:
  - Subscription: Codex CLI (ChatGPT account), Claude Code, Gemini (the `agy` that comes with `Gemini.app`, or a separately installed `gemini` CLI).
  - API: OpenAI, plus one-click presets for DeepSeek, Kimi, Qwen, Grok, GLM, MiniMax, Xiaomi MiMo and Doubao, or any OpenAI-compatible endpoint. It can fetch the model list from the endpoint.
- **Export**: export the whole group, or the messages you select, as Markdown.
- **Optional: let an AI write to Notion**: with a Notion integration key set, the `ChatGPT-API` channel can create pages, append and edit (it cannot delete content). An approval card pops up before every write, and each write can be undone in one click. Without a key it never touches Notion.

## Install

You need macOS or Windows 10/11 and [Node.js](https://nodejs.org/) 22.19 or later.

```bash
git clone https://github.com/czynk5tcn2-afk/Tsibec-qunliao.git
cd Tsibec-qunliao
npm ci
npm start
```

Open <http://127.0.0.1:3210> in your browser (if the port is taken, `PORT=3300 npm start` uses another). **You can look around before installing any AI tool**: <http://127.0.0.1:3210/?demo> is demo mode, all sample data, nothing sent to any AI.

**Windows**: after downloading or `git clone`, double-click `启动群聊.bat` (Start group chat) in the project. The first run installs dependencies, then starts the server in the background (no window left open) and opens the page. To stop it, double-click `停止群聊.bat` (Stop group chat). Logs are in `data\server.log` and `data\server-error.log`.

### Connect an AI (at least one)

| Channel | What you need | How to log in |
|---|---|---|
| ChatGPT | [Codex CLI](https://github.com/openai/codex); on a Mac the ChatGPT / Codex desktop app also works | run `codex login` in a terminal |
| Claude | [Claude Code](https://docs.claude.com/en/docs/claude-code); on a Mac the Claude desktop app also works | run `claude` in a terminal and follow the prompts |
| Gemini | `Gemini.app` on a Mac (it ships `agy`, which can use the models in your subscription), or a separately installed [Gemini CLI](https://github.com/google-gemini/gemini-cli) | open Gemini.app and log in, or run `gemini` in a terminal |
| API | an API key from the provider | enter it under Settings (设置) at the top right of the page |

If nothing is connected the first time you open it, the chat area shows a "Connect an AI first" card: what each provider is missing and which command to copy. Click "Check again" when you're done. After that, channels that aren't ready are greyed out in the channel menu at the bottom left of the input box, with the reason.

The app looks for these tools in the usual places itself: on a Mac, `/Applications`, `~/.local/bin`, the Homebrew folders and your `PATH`; on Windows, `%USERPROFILE%\.local\bin` (native Claude install), `%APPDATA%\npm` (global npm installs), the WinGet folders and your `PATH`, recognising both `.exe` and npm's `.cmd`. In Settings each channel shows "logged in", "not logged in" or "program not found".

### Mac: start at login (optional)

```bash
zsh launcher/install-autostart.sh
```

This installs it as a Mac background service: it starts when you log in and restarts within 10 seconds if it crashes. To turn it off completely, double-click `停止群聊.command` (Stop group chat).

For a launcher you can double-click: open `launcher/main.applescript` in Script Editor, save it as an Application and put it in the project folder (it finds the project from the folder it sits in).

## Platform support

Developed and used daily on macOS. The Windows port is written, and GitHub's automated tests run on Windows every time (finding programs, launching npm's `.cmd` files, Chinese and special characters in arguments, stopping, the start/stop scripts), but **no one has logged in with real accounts and used it end to end on Windows yet**.

| Feature | macOS | Windows |
|---|---|---|
| Web interface, group chat, catch-up by message number, free talk, export, demo mode, writing to Notion | ✅ | ✅ automated tests pass |
| API channels (OpenAI, DeepSeek, Kimi and others) | ✅ | ✅ automated tests pass |
| ChatGPT (Codex CLI) and Claude Code subscription channels | ✅ | should work: recognises `.exe` and npm's `.cmd`, not tested with real accounts |
| Gemini subscription channel | ✅ (`agy` from `Gemini.app`, or Gemini CLI) | only Gemini CLI installed via npm (there is no `Gemini.app` on Windows), not tested with real accounts |
| "Stop now" | ✅ | ✅ uses `taskkill` to stop child processes too, automated tests pass |
| Start / stop | launcher, start at login, `停止群聊.command` | `启动群聊.bat`, `停止群聊.bat` (no start at login) |
| "Open login in a terminal" | ✅ opens Terminal | opens a command prompt window |
| System notifications | ✅ | none; in-page notices still work |

If you hit a problem on Windows, please take a screenshot of the Channels page in Settings or of the "Connect an AI first" card (it shows which program was found and how it was started) and [open an issue](https://github.com/czynk5tcn2-afk/Tsibec-qunliao/issues/new/choose) with the exact error text. Linux isn't specifically supported. The automated tests also run on Linux, and command-line use is broadly the same as on a Mac.

## Security and privacy

- **Listens only on this machine** at `127.0.0.1:3210` and checks where requests come from, so other devices on your network can't connect.
- **All data stays on your machine**: chat history, session IDs, API and Notion keys are stored in the project's `data/` folder (plain-text JSON, never committed to git). Keys are stripped from everything the page receives.
- **Files the AIs can touch**: each group has its own folder where the AIs read and write attachments. Codex is confined to that folder by the `workspace-write` sandbox and Claude uses `acceptEdits`. **Gemini's `agy` runs with `--dangerously-skip-permissions`** (without it, it can't call tools in headless mode), so it won't ask you before each action. If that bothers you, don't use the Gemini channel.
- Subscription channels use your own accounts and limits. API channels are billed at the provider's prices, and the cost shown is an estimate.

## Development

```bash
npm test          # backend and frontend tests
npm run build     # rebuild public-next/ after changing frontend-next/
```

`MULTI_AI_TEST_MODE=1` (with `MULTI_AI_DATA_DIR` pointing to a temporary folder) blocks real sends, Notion writes, model fetching and system notifications, which is handy for running a test server.

## License

MIT, see [LICENSE](LICENSE). AI brand icons come from [Lobe Icons](https://github.com/lobehub/lobe-icons) (MIT, see `public/avatars/LICENSE`). Each AI's name and trademarks belong to its company; this project is not affiliated with any of them.
