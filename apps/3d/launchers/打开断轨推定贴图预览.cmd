@echo off
setlocal
if /i "%~1"=="--check" (
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\open_model.ps1" --check 2
  exit /b
)
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\open_model.ps1" --open 2
exit /b %errorlevel%
