@echo off
setlocal
cd /d "%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0relay.ps1" %*
if errorlevel 1 (
  echo.
  echo Relay could not start. Please read the instructions.
  pause
)
