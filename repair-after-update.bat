@echo off
rem Run this after every LM Studio update to bring the bar back.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-bar.ps1"
pause
