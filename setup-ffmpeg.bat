@echo off
title Player - get ffmpeg
echo.
echo   This downloads ffmpeg (a free tool) into the "ffmpeg" folder next to Player.
echo   Player uses it to send a film's sound to a network speaker such as a Powernode.
echo   Download source: https://www.gyan.dev/ffmpeg/builds/ (about 90 MB).
echo.
pause
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop'; $dir=Join-Path '%~dp0' 'ffmpeg'; New-Item -ItemType Directory -Force $dir | Out-Null; $zip=Join-Path $env:TEMP 'player-ffmpeg.zip'; $tmp=Join-Path $env:TEMP 'player-ffmpeg'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile $zip; if(Test-Path $tmp){Remove-Item $tmp -Recurse -Force}; Expand-Archive $zip -DestinationPath $tmp; $exe=Get-ChildItem $tmp -Recurse -Filter ffmpeg.exe | Select-Object -First 1; Copy-Item $exe.FullName (Join-Path $dir 'ffmpeg.exe') -Force; Remove-Item $zip,$tmp -Recurse -Force; Write-Host 'Done. ffmpeg is ready.'"
if errorlevel 1 (echo. & echo   That did not work. Check your internet connection and try again.) 
echo.
pause
