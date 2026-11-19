#!/bin/zsh
# 装/重装开机自启：登录后自动开群聊，崩了 10 秒内自动重开。
set -e
label=com.forai.qunliao
dir="${0:A:h:h}"
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array><string>/usr/local/bin/node</string><string>$dir/launcher/run-server.mjs</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin:$HOME/.gugu/agents/mise-bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StandardOutPath</key><string>$dir/data/server.log</string>
  <key>StandardErrorPath</key><string>$dir/data/server.log</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
PLIST
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
# 把手动开的那份先关掉，免得抢端口
pids=$(lsof -tiTCP:3210 -sTCP:LISTEN 2>/dev/null || true)
[[ -n $pids ]] && kill $=pids && sleep 1
launchctl bootstrap "gui/$(id -u)" "$plist"
echo "已装好开机自启：$plist"
