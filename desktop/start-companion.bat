@echo off
where node >nul 2>nul
if errorlevel 1 (
    echo Node.js is required to run the LinkDeck PC companion.
    pause
    exit /b 1
)
node "%~dp0companion.js"
if errorlevel 1 (
    echo.
    echo LinkDeck could not connect. Make sure your phone is connected,
    echo USB debugging is enabled, and this PC is authorized on the phone.
    pause
    exit /b 1
)
