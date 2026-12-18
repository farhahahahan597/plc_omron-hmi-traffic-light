@echo off
title Build Portable EXE - Omron CP1E HMI Studio
cd /d "%~dp0"
echo ============================================================
echo   MEMBUAT FILE .EXE PORTABLE (UNTUK DIBERIKAN KE PC LAIN)
echo ============================================================
echo.

pyinstaller --noconfirm --clean --onedir --windowed --name "Omron_CP1E_HMI_Studio" ^
  --add-data "templates;templates" ^
  --add-data "static;static" ^
  --add-data "login;login" ^
  --collect-all "libusb_package" ^
  --hidden-import "usb.backend.libusb1" ^
  --hidden-import "serial.tools.list_ports" ^
  app.py

if exist "dist\Omron_CP1E_HMI_Studio" (
  if exist "PASANG_DRIVER_USB_PLC.bat" copy /Y "PASANG_DRIVER_USB_PLC.bat" "dist\Omron_CP1E_HMI_Studio\" >nul
  if exist "README_PANDUAN.md" copy /Y "README_PANDUAN.md" "dist\Omron_CP1E_HMI_Studio\" >nul
  if exist "drivers" xcopy /E /I /Y "drivers" "dist\Omron_CP1E_HMI_Studio\drivers" >nul
)

echo.
echo ============================================================
echo   SELESAI! Folder aplikasi siap dibagikan ke PC lain ada di:
echo   dist\Omron_CP1E_HMI_Studio\Omron_CP1E_HMI_Studio.exe
echo ============================================================
pause
