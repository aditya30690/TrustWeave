@echo off
rem Starts the TrustWeave watchdog (backend + tunnel recovery) hidden at Windows sign-in.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0demo.ps1" install-autostart
pause
