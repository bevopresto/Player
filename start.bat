@echo off
cd /d "%~dp0"
title Player
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js is not installed yet. Open README.md and follow step 1.
  echo.
  pause
  exit /b 1
)
node server.js --open
echo.
echo   Player has stopped.
pause
