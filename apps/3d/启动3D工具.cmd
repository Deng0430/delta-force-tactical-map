@echo off
setlocal
if /I "%~1"=="--no-open" (
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-map-tool.ps1"
) else (
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-map-tool.ps1" -OpenBrowser
)
if errorlevel 1 pause
