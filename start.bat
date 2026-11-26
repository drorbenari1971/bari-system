@echo off
setlocal
chcp 65001 >nul
title Bari - Server
cd /d "%~dp0"

if not exist "backend\node_modules" (
  echo First run detected - running setup...
  call setup.bat
)
rem Stop an older copy of the server that is still running (it would keep the ports busy
rem and keep serving the old code and the old settings).
for %%P in (4000 4100) do (
  for /f "tokens=5" %%I in ('netstat -ano ^| findstr /r /c:":%%P .*LISTENING"') do (
    echo Stopping an older Bari server ^(process %%I^)...
    taskkill /f /pid %%I >nul 2>nul
  )
)

rem Build the screens when they were never built, or when frontend\src changed since the last build.
node -e "const fs=require('fs'),p=require('path');const d='frontend/dist/index.html';if(!fs.existsSync(d))process.exit(1);const t=fs.statSync(d).mtimeMs;const w=x=>fs.readdirSync(x,{withFileTypes:true}).some(e=>{const f=p.join(x,e.name);return e.isDirectory()?w(f):fs.statSync(f).mtimeMs>t});process.exit(w('frontend/src')?1:0)"
if errorlevel 1 (
  echo Building the frontend...
  pushd frontend
  call npm run build
  popd
)

rem Webhook tunnel (optional): if ngrok is installed, start the endpoint named "bari-webhooks" from
rem ngrok's own local config (its address is kept there, not in the project), unless already running.
rem Without ngrok the app runs as usual and Morning data still arrives through the periodic sync.
where ngrok >nul 2>nul && (
  tasklist /fi "imagename eq ngrok.exe" | find /i "ngrok.exe" >nul || (
    echo Starting the webhook tunnel...
    start "Bari - Webhook tunnel" /min ngrok start bari-webhooks
  )
)

rem Open the browser a few seconds after the server starts
start "" cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:4000"

echo Starting Bari on http://localhost:4000  (close this window to stop)
cd backend
node server.js
pause
