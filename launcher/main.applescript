-- 项目文件夹 = 启动器 app 所在的文件夹，不写死位置
set appDir to POSIX path of ((path to me as text) & "::")
do shell script "export PATH=\"/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin:$HOME/.gugu/agents/mise-bin:$PATH\"
cd " & quoted form of appDir & "
label=com.forai.qunliao
plist=\"$HOME/Library/LaunchAgents/$label.plist\"
if ! nc -z 127.0.0.1 3210 2>/dev/null; then
  if launchctl print gui/$(id -u)/$label >/dev/null 2>&1; then
    launchctl kickstart gui/$(id -u)/$label
  elif [ -f \"$plist\" ]; then
    launchctl bootstrap gui/$(id -u) \"$plist\"
  else
    nohup /usr/local/bin/node server.mjs </dev/null >>data/server-manual.log 2>&1 &
  fi
  for i in $(seq 1 30); do
    nc -z 127.0.0.1 3210 2>/dev/null && break
    sleep 0.5
  done
fi
open \"http://127.0.0.1:3210\""
