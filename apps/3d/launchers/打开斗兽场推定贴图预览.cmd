@echo off
setlocal
if /i "%~1"=="--check" (
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\open_model.ps1" --check 4
  exit /b
)
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\open_model.ps1" --open 4
exit /b %errorlevel%
