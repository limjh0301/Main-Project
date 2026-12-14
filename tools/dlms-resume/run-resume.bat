@echo off
rem Double-click: file dialogs ask for the base zip and the received HWP files.
rem Drag a folder onto this file: HWP files in that folder are found by name.
setlocal
set "PS1=%~dp0Resume-DlmsWork.ps1"
if "%~1"=="" (
  powershell -NoProfile -ExecutionPolicy Bypass -STA -File "%PS1%"
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -STA -File "%PS1%" -InputFolder "%~1"
)
echo.
pause
