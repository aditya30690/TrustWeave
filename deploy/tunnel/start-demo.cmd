@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0demo.ps1" start %*
rem Automatic recovery (backend crash, tunnel deleted by Cloudflare): runs hidden until stop-demo; log in .demo-tunnel\watch.log
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0demo.ps1" watch
pause
