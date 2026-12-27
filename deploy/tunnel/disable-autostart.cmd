@echo off
rem Stops TrustWeave starting at Windows sign-in (removes the Startup shortcut). Running services keep running.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0demo.ps1" remove-autostart
pause
