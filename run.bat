@echo off
rem Start AcornEmu in the browser, optionally loading a game.
rem   run.bat
rem   run.bat C:\games\mygame.ssd
rem   run.bat mygame.ssd model=electron roms=0 crt=0
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 18 or newer is needed: https://nodejs.org/
  exit /b 1
)
node "%~dp0tools\serve.mjs" --open %*
