@echo off
title Player - AirPlay setup
echo.
echo  Setting up AirPlay for Player (one-off).
echo.
where python >nul 2>nul
if errorlevel 1 (
  where py >nul 2>nul
  if errorlevel 1 (
    echo  Python was not found on this computer.
    echo.
    echo  1. Go to https://www.python.org/downloads/ and install Python.
    echo  2. On the first screen of the installer, TICK "Add python.exe to PATH".
    echo  3. Run this file again.
    echo.
    pause
    exit /b 1
  )
  py -3 -m pip install --upgrade pyatv
) else (
  python -m pip install --upgrade pyatv
)
echo.
if errorlevel 1 (
  echo  Something went wrong. Take a photo or copy the text above and send it to Claude.
) else (
  echo  Done. Close Player's black window, run start.bat again, and press Ctrl+F5 in the browser.
)
echo.
pause
