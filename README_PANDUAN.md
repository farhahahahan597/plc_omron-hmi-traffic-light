# Capstone HMI Studio & Runtime — Omron CP1E-N20DR-A

Aplikasi **HMI Studio & Runtime** berbasis standar **ISA-101** untuk modul praktikum PLC **Laboratorium Elektronika dan Divais (Lab ELVIS) — Departemen Teknik Elektro, Universitas Hasanuddin**.

---

## 1. Cara Menjalankan Aplikasi
1. Klik 2x **`JALANKAN_HMI.bat`** (atau jalankan `Omron_CP1E_HMI_Studio.exe` pada versi portable).
2. Aplikasi akan membuka halaman akses **`http://127.0.0.1:5050/login`**:
   - **Akses Admin** (Bawaan: Username **`admin`**, Kata Sandi **`cp1e123`** — dapat diubah melalui menu **Akun Admin**): Membuka akses penuh **Design Mode**, penyimpanan layout, dan konfigurasi driver PLC.
   - **Akses Cepat Operator**: Langsung masuk ke mode **Run** untuk mengoperasikan sistem tanpa risiko mengubah desain kanvas atau koneksi PLC.

---

## 2. Navigasi Kanvas Desain & Pintasan (Admin)
- **`Ctrl + Scroll`**: Zoom presisi mengarah ke kursor (`25% – 250%`) tanpa memperbesar toolbar atas.
- **Kontrol `- · 100% · + · Fit`** (pojok kanan bawah): Mengatur skala kanvas atau menyesuaikannya otomatis ke layar.
- **`Space + Drag`**: Menggeser area pandang kanvas (*Pan*).
- **Klik Komponen**: Membuka **Contextual Inspector** otomatis di sisi yang tidak menutupi komponen.
- **`Panah` / `Shift + Panah`**: Menggeser komponen terpilih `1 px` / `10 px`.
- **`Delete` / `Escape`**: Menghapus komponen terpilih / menutup panel aktif.

---

## 3. Koneksi Kabel USB Type-B ke PLC Omron CP1E (`0590:005B`)
1. Jika PC belum pernah terhubung ke PLC via aplikasi ini, jalankan **`PASANG_DRIVER_USB_PLC.bat`** satu kali -> pilih **`OMRON-PLC (0590:005B)`** pada Zadig -> pilih target **`WinUSB`** -> klik **Install Driver**.
2. Masuk sebagai **Admin** -> klik **`Menu (⋯)`** di kanan atas -> **Koneksi PLC & Simulator** -> pilih **1. Kabel USB Type-B langsung CP1E** -> **Terapkan Konfigurasi**.

---

## 4. Membuat Versi `.EXE` Portable untuk PC Lain
Jalankan **`BUILD_EXE_PORTABLE.bat`**. Seluruh aplikasi, aset logo, driver USB (`zadig`), dan pustaka komunikasi `libusb` akan dibungkus otomatis ke dalam folder:
`dist\Omron_CP1E_HMI_Studio\Omron_CP1E_HMI_Studio.exe`
