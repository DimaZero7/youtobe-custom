@echo off
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "TARGET=%~dp0start-sync-hidden.vbs"
powershell -NoProfile -Command "$s=(New-Object -COM WScript.Shell).CreateShortcut('%STARTUP%\YouTubeCustomSync.lnk'); $s.TargetPath='wscript.exe'; $s.Arguments='\"%TARGET%\"'; $s.WorkingDirectory='%~dp0'; $s.Save()"
echo Autostart shortcut created in Startup folder!
echo Also starting sync server now...
start "" wscript.exe "%TARGET%"
timeout /t 2 >nul
