@echo off
title Installer Driver USB PLC Omron CP1E (WinUSB via Zadig)
cd /d "%~dp0"
if not exist "drivers" mkdir "drivers"

echo =====================================================================
echo   INSTALASI DRIVER USB LANGSUNG PLC OMRON CP1E (VID_0590 ^& PID_005B)
echo =====================================================================
echo.
echo Status saat ini di Windows Device Manager:
echo   Perangkat : OMRON-PLC (USB\VID_0590^&PID_005B)
echo   Masalah   : Problem Code 28 (Driver USB belum terinstal di Windows)
echo.
echo Agar aplikasi Python HMI dapat berkomunikasi langsung melalui kabel
echo USB Type-B ke PLC Omron CP1E tanpa kartu tambahan, kita akan memasang
echo driver standar Microsoft WinUSB menggunakan utilitas resmi Zadig.
echo.

if not exist "drivers\zadig-2.9.exe" (
    echo [1/2] Mengunduh Zadig 2.9 ^(Official Release^)...
    powershell -Command "Invoke-WebRequest -Uri 'https://github.com/pbatard/libwdi/releases/download/v1.5.1/zadig-2.9.exe' -OutFile 'drivers\zadig-2.9.exe'"
)

if exist "drivers\zadig-2.9.exe" (
    echo [2/2] Membuka Zadig...
    echo.
    echo ---------------------------------------------------------------------
    echo   LANGKAH DI JENDELA ZADIG YANG MUNCUL:
    echo   1. Pastikan di kotak atas terpilih:  OMRON-PLC
    echo      ^(Jika tidak muncul, klik menu Options -^> List All Devices^)
    echo   2. Pastikan USB ID tertulis:         0590 : 005B
    echo   3. Di sebelah kanan panah hijau, pilih driver: WinUSB ^(v6.1...^)
    echo   4. Klik tombol besar:                "Install Driver"
    echo   5. Tunggu hingga muncul "The driver was installed successfully".
    echo   6. Kembali ke aplikasi HMI, pilih mode:
    echo      "1. Kabel USB Type-B Langsung CP1E (FINS USB Direct)"
    echo      lalu klik "Terapkan Konfigurasi"!
    echo ---------------------------------------------------------------------
    start "" "drivers\zadig-2.9.exe"
) else (
    echo Gagal mengunduh Zadig secara otomatis. Pastikan koneksi internet aktif.
)
echo.
pause
