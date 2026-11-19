@echo off
rem Windows 启动群聊：没开就在后台开服务（不留窗口），再打开网页。日志在 data\server.log 和 data\server-error.log。
chcp 65001 >nul
setlocal
cd /d "%~dp0"
if "%PORT%"=="" set PORT=3210
where node >nul 2>nul
if errorlevel 1 (
  echo 没找到 Node.js，请先装 22.19 以上版本：https://nodejs.org/
  pause
  exit /b 1
)
if not exist node_modules\cross-spawn (
  echo 第一次运行，正在安装依赖……
  call npm ci
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
call :alive
if not errorlevel 1 goto open
if not exist data mkdir data
powershell -NoProfile -Command "Start-Process -FilePath node -ArgumentList 'server.mjs' -WorkingDirectory (Get-Location) -WindowStyle Hidden -RedirectStandardOutput 'data\server.log' -RedirectStandardError 'data\server-error.log'"
for /l %%i in (1,1,30) do (
  call :alive
  if not errorlevel 1 goto open
  rem 等 1 秒（timeout 命令在没有键盘输入的环境里会直接报错，用 ping 代替）
  ping -n 2 127.0.0.1 >nul
)
echo 群聊没起来，看看 data\server-error.log 里的报错
pause
exit /b 1

:open
echo 群聊已开：http://127.0.0.1:%PORT%/
if "%QUNLIAO_NO_BROWSER%"=="" start "" http://127.0.0.1:%PORT%/
exit /b 0

:alive
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:%PORT%/api/runtime/status | Out-Null; exit 0 } catch { exit 1 }"
exit /b %errorlevel%
