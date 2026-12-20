@echo off
rem First-time install: the token-tracker plugin, then the bar.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-plugin.ps1"
if errorlevel 1 goto end
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-bar.ps1"
:end
pause
