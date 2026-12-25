@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js est requis. Installe la version LTS depuis https://nodejs.org/ & pause & exit /b 1)
if not exist node_modules (
  echo Installation du compagnon Alia...
  call npm install
  if errorlevel 1 (pause & exit /b 1)
)
call npx playwright install chromium
if errorlevel 1 (pause & exit /b 1)
call npm start
pause
