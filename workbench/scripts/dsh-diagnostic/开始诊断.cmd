@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title Test Agent - DSH Diagnostic
echo Starting read-only diagnostics. Please keep this window open...
if not exist "%~dp0collect.ps1" goto missing
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0collect.ps1"
set "diagnostic_exit=%errorlevel%"
if not "%diagnostic_exit%"=="0" echo Diagnostic collection was incomplete. See the message and saved results above.
echo.
echo Press any key to close this window.
pause >nul
exit /b %diagnostic_exit%
:missing
echo ERROR: collect.ps1 was not found. Extract ALL files from the ZIP first.
pause
exit /b 1
