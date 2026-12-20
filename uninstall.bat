@echo off
rem Removes the bar and the plugin. Your token numbers are kept.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\uninstall.ps1"
pause
