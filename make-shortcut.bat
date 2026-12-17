@echo off
title Player - make a shortcut
echo.
echo   This puts a "Player" shortcut with its own icon on your Desktop.
echo   Double-click that shortcut instead of start.bat from now on.
echo   (It can be pinned to the taskbar and Start too.)
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$d='%~dp0'; $s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Player.lnk')); $s.TargetPath=(Join-Path $env:SystemRoot 'System32\cmd.exe'); $s.Arguments='/c \"\"' + (Join-Path $d 'start.bat') + '\"\"'; $s.WorkingDirectory=$d; $s.IconLocation=(Join-Path $d 'player.ico'); $s.Description='Player'; $s.Save(); Write-Host '  Done: Player is on your Desktop.'"
if errorlevel 1 echo   That did not work.
echo.
pause
