@echo off
setlocal
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js is needed. Install Node.js 20.12 or newer, then open start.cmd again.
  pause
  exit /b 1
)
node "%~dp0launcher.mjs" %*
exit /b %errorlevel%
