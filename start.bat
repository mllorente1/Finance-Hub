@echo off
title Finance Hub
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js isn't installed yet.
  echo Download the LTS version from https://nodejs.org, install it, then double-click start.bat again.
  echo.
  pause
  exit /b 1
)
node server.js --open
pause
