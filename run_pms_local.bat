@echo off
title PMS Global Search (PC version)
cd /d "%~dp0"

where py >nul 2>nul
if %errorlevel%==0 (
  py -3 "%~dp0local\pms_local.py"
  goto :end
)
where python >nul 2>nul
if %errorlevel%==0 (
  python "%~dp0local\pms_local.py"
  goto :end
)
echo.
echo Python 3 was not found on this PC.
echo Install it from the Microsoft Store ("Python 3.12") or https://www.python.org/downloads/
echo then double-click this file again.
echo.
:end
pause
