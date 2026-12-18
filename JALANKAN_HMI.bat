@echo off
title Omron CP1E-N20DR-A HMI Studio ^& Runtime
cd /d "%~dp0"
echo ============================================================
echo   MENJALANKAN OMRON CP1E-N20DR-A HMI STUDIO (SIMPANG 4)
echo ============================================================
echo.
echo [1/2] Menutup semua server HMI lama di port 5050...
for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":5050" ^| findstr "LISTENING"') do (
    taskkill /F /PID %%a >nul 2>&1
)
echo [2/2] Membuka HMI Studio ^& menyambungkan otomatis ke PLC USB CP1E...
echo       (Biarkan jendela hitam ini tetap terbuka selama HMI dipakai!)
echo.
set NO_BROWSER=1
start "" msedge --app=http://127.0.0.1:5050 --window-size=1480,860 2>nul || start "" http://127.0.0.1:5050
python app.py
pause
