@echo off
rem Windows 关掉群聊：结束监听群聊端口的那个进程。
chcp 65001 >nul
setlocal
if "%PORT%"=="" set PORT=3210
powershell -NoProfile -Command "$p = Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique; if ($p) { Stop-Process -Id $p -Force; exit 0 } else { exit 1 }"
if errorlevel 1 (
  echo 群聊本来就没开
) else (
  echo 群聊已关闭
)
if "%QUNLIAO_NO_BROWSER%"=="" pause
