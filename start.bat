@echo off
cd /d "%~dp0"
where node >nul 2>nul
if %errorlevel%==0 (
  echo Starting w4xx Cloud Portal via Node.js on http://127.0.0.1:4848/ ...
  set PORT=4848
  node server.js
) else (
  echo Node.js not found in PATH — starting Python local preview on http://127.0.0.1:4848/ ...
  python local_server.py
)
pause
