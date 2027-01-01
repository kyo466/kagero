@echo off
cd /d "%~dp0"
set KAGERO_RESTART=bat
start "" http://localhost:4680
:run
node --disable-warning=ExperimentalWarning server.js
if %errorlevel%==75 goto run
pause
