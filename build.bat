@echo off
rem Build an itch.io package in dist\.
rem   build.bat                                  package web\ as configured in web\config.js
rem   build.bat C:\games\mygame.ssd              bundle a game (package named after the file)
rem   build.bat mygame.ssd title="My Game" joykeys=1 --name mygame
rem   build.bat --release                       minified package (run "npm install" once first)
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 18 or newer is needed: https://nodejs.org/
  exit /b 1
)
node "%~dp0tools\build.mjs" %*
