#!/bin/zsh
# 手机远程访问的隧道（2026-11-22）：cloudflared 把 https://<你的域名> 转到本机 3210，登录自启、断了自动重连。
# 前提：已 `cloudflared tunnel login` 授权你的域名，并 `cloudflared tunnel create qunliao` + `cloudflared tunnel route dns qunliao <你的域名>`，
# 且跑过 `node tools/remote-key.mjs <你的域名>`（域名从 data/remote-access.json 读，也可以当第一个参数传）。
# 用法：zsh launcher/install-tunnel.sh [域名]        卸载：launchctl bootout gui/$(id -u)/com.forai.qunliao-tunnel
set -e
label=com.forai.qunliao-tunnel
name=qunliao
host=${1:-$(/usr/bin/python3 -c "import json;print(json.load(open('$(dirname "$0")/../data/remote-access.json')).get('host',''))" 2>/dev/null)}
[[ -n $host ]] || { echo "没有域名：先跑 node tools/remote-key.mjs <你的域名>，或者 zsh launcher/install-tunnel.sh <你的域名>"; exit 1; }
bin=$(command -v cloudflared || echo /opt/homebrew/bin/cloudflared)
id=$("$bin" tunnel list -o json | /usr/bin/python3 -c "import json,sys;print(next(t['id'] for t in json.load(sys.stdin) if t['name']=='$name'))")
cfg="$HOME/.cloudflared/$name.yml"
cat > "$cfg" <<YML
tunnel: $id
credentials-file: $HOME/.cloudflared/$id.json
ingress:
  - hostname: $host
    service: http://127.0.0.1:3210
  - service: http_status:404
YML
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array><string>$bin</string><string>tunnel</string><string>--no-autoupdate</string><string>--config</string><string>$cfg</string><string>run</string><string>$name</string></array>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/qunliao-tunnel.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/qunliao-tunnel.log</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
</dict>
</plist>
PLIST
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$plist"
echo "隧道已装好：https://$host → 127.0.0.1:3210（日志 ~/Library/Logs/qunliao-tunnel.log）"
