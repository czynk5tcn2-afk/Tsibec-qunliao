#!/bin/zsh
# 彻底关掉群聊（连自动重开一起停）。下次登录 Mac 或双击「启动群聊」会再开。
launchctl bootout "gui/$(id -u)/com.forai.qunliao" 2>/dev/null
pids=$(lsof -tiTCP:3210 -sTCP:LISTEN 2>/dev/null)
[[ -n $pids ]] && kill $=pids
sleep 1
if nc -z 127.0.0.1 3210 2>/dev/null; then echo "群聊还开着，没关掉"; else echo "群聊已关闭"; fi
