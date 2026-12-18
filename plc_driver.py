"""
Omron CP1E-N20DR-A Communication Driver & Built-in Ladder Simulator
Supports:
1. USB_DIRECT      : Direct USB Type-B Peripheral Port (VID 0x0590, PID 0x005B) via FINS-USB packet protocol
2. SERIAL_HOSTLINK : Omron Host Link (C-Mode) over Serial / Virtual COM Port (RS-232 / USB-Serial)
3. FINS_UDP        : Omron FINS over UDP (Ethernet Option Board / FINS Gateway)
4. SIMULATOR       : Built-in CP1E Simulator (with realistic 4-Way Paired Traffic Light Ladder Logic)
"""

import socket
import subprocess
import threading
import time
from typing import Dict, Any, List, Optional, Tuple
import serial
import serial.tools.list_ports

try:
    import usb.core
    import usb.util
    import libusb_package
    HAS_PYUSB = True
except ImportError:
    HAS_PYUSB = False


OMRON_VID = 0x0590
OMRON_PID = 0x005B


def compute_fcs(frame: str) -> str:
    """Compute Omron Host Link Frame Check Sequence (XOR of ASCII bytes)."""
    fcs = 0
    for ch in frame:
        fcs ^= ord(ch)
    return f"{fcs:02X}"


def parse_omron_address(addr_str: str) -> Tuple[str, int, Optional[int]]:
    """
    Parse Omron PLC address string into (area, word, bit).
    Examples:
      '100.00' or 'CIO 100.00' -> ('CIO', 100, 0)
      '0.01'   or 'CIO 0.01'   -> ('CIO', 0, 1)
      'W0.00'                  -> ('W', 0, 0)
      'H1.05'                  -> ('H', 1, 5)
      'D10'                    -> ('D', 10, None)
      'T0'                     -> ('T', 0, None)
    """
    raw = addr_str.strip().upper().replace(" ", "")
    if not raw:
        return ("CIO", 0, 0)

    area = "CIO"
    rest = raw
    for prefix in ("CIO", "WR", "HR", "DM", "TIM", "W", "H", "D", "T"):
        if raw.startswith(prefix):
            if prefix in ("WR", "W"):
                area = "W"
            elif prefix in ("HR", "H"):
                area = "H"
            elif prefix in ("DM", "D"):
                area = "D"
            elif prefix in ("TIM", "T"):
                area = "T"
            else:
                area = "CIO"
            rest = raw[len(prefix):]
            break

    if "." in rest:
        parts = rest.split(".", 1)
        try:
            word = int(parts[0])
            bit = int(parts[1])
            bit = max(0, min(15, bit))
            return (area, word, bit)
        except ValueError:
            return ("CIO", 0, 0)
    else:
        try:
            word = int(rest)
            return (area, word, None)
        except ValueError:
            return ("CIO", 0, 0)


def build_usb_fins_packet(fins_frame: bytes) -> bytes:
    """
    Encapsulate a standard FINS command frame into an Omron USB Peripheral packet (VID 0x0590, PID 0x005B):
    Format: 0xAB + (len(fins_frame) + 2)[2 bytes big-endian] + fins_frame + 16-bit additive checksum[2 bytes big-endian]
    """
    length = len(fins_frame) + 2
    packet = b"\xab" + length.to_bytes(2, "big") + fins_frame
    checksum = sum(packet) & 0xFFFF
    return packet + checksum.to_bytes(2, "big")


class OmronCP1EDriver:
    def __init__(self):
        # RLock (re-entrant): background loop holds the lock and calls set_bit() which locks again
        self.lock = threading.RLock()
        self.mode = "SIMULATOR"  # "USB_DIRECT", "SERIAL_HOSTLINK", "FINS_UDP", "SIMULATOR"
        self.connected = True
        self.last_error = ""
        self.comm_log: List[Dict[str, str]] = []

        # Direct USB Type-B handle (0x0590:0x005B)
        self.usb_dev = None

        # Serial config (Default Omron Host Link: 9600, 7, E, 2)
        self.serial_port = "COM3"
        self.baudrate = 9600
        self.unit_no = 0
        self.ser: Optional[serial.Serial] = None

        # FINS UDP config
        self.plc_ip = "192.168.250.1"
        self.plc_port = 9600
        self.udp_sock: Optional[socket.socket] = None

        # PLC Memory Map (Word level 16-bit integers: 0x0000 - 0xFFFF)
        self.memory: Dict[str, Dict[int, int]] = {
            "CIO": {0: 0, 100: 0, 101: 0},
            "W": {0: 0, 1: 0, 2: 0},
            "H": {0: 0},
            "D": {0: 0, 1: 0, 2: 0, 10: 8, 11: 2, 12: 8, 13: 2},
            "T": {0: 0, 1: 0},
        }

        # Built-in Traffic Light Ladder Simulator State
        self.sim_ladder_enabled = True
        self.sim_running = False
        self.sim_night_mode = False
        self.sim_emergency_mode = False
        self.sim_phase = 0
        self.sim_timer_sec = 0.0
        self.sim_blink_state = False

        # Configurable ladder addresses for simulator
        self.ladder_cfg = {
            "btn_start": "W0.00",
            "btn_stop": "W0.01",
            "btn_night": "W0.02",
            "btn_emergency": "W0.03",
            "btn_next_phase": "W0.04",
            "ns_red": "100.00",
            "ns_yellow": "100.01",
            "ns_green": "100.02",
            "ew_red": "100.03",
            "ew_yellow": "100.04",
            "ew_green": "100.05",
            "ind_run": "100.06",
            "ind_alarm": "100.07",
            "timer_ns_d": "D0",
            "timer_ew_d": "D1",
            "green_duration": 8,
            "yellow_duration": 3,
        }

        self._log_frame("SYS", "SIMULATOR READY", "Mode Simulator Internal CP1E-N20DR-A Aktif")

        # Auto-connect to USB_DIRECT on startup if CP1E USB (0590:005B) + WinUSB driver is ready
        if self.detect_omron_usb_device().get("driver_ready"):
            res = self.configure_connection("USB_DIRECT")
            if not res.get("ok"):
                self.mode = "SIMULATOR"
                self.connected = True

        self._stop_event = threading.Event()
        self._worker_thread = threading.Thread(target=self._background_loop, daemon=True)
        self._worker_thread.start()

    def _log_frame(self, direction: str, frame: str, desc: str = ""):
        entry = {
            "time": time.strftime("%H:%M:%S"),
            "dir": direction,
            "frame": frame,
            "desc": desc,
        }
        self.comm_log.append(entry)
        if len(self.comm_log) > 40:
            self.comm_log = self.comm_log[-40:]

    @staticmethod
    def list_serial_ports() -> List[Dict[str, str]]:
        ports = []
        for p in serial.tools.list_ports.comports():
            ports.append({
                "device": p.device,
                "description": f"{p.device} - {p.description}",
                "hwid": p.hwid or "",
            })
        return ports

    @staticmethod
    def detect_omron_usb_device() -> Dict[str, Any]:
        """
        Inspect both libusb access and Windows pnputil state for Omron USB Type-B PLC (VID_0590&PID_005B).
        Distinguishes between:
        - Not plugged in
        - Plugged in, but Windows driver missing (Problem Code 28 / CM_PROB_FAILED_INSTALL)
        - Plugged in with CX-One proprietary driver (needs WinUSB via Zadig for direct Python USB)
        - Plugged in and ready for Direct Python USB FINS (WinUSB/libusb ready)
        """
        # 1. Check if libusb can open 0x0590:0x005B directly
        libusb_ready = False
        if HAS_PYUSB:
            try:
                backend = libusb_package.get_libusb1_backend()
                dev = usb.core.find(idVendor=OMRON_VID, idProduct=OMRON_PID, backend=backend)
                if dev is not None:
                    libusb_ready = True
            except Exception:
                pass

        if libusb_ready:
            return {
                "detected": True,
                "driver_ready": True,
                "status_code": "READY",
                "info": "PLC Omron CP1E (USB 0590:005B) Terhubung & Driver WinUSB Siap!",
            }

        # 2. Check Windows pnputil to see if physically plugged in
        try:
            res = subprocess.run(
                ["pnputil", "/enum-devices", "/connected"],
                capture_output=True,
                text=True,
                encoding="cp1252",
                errors="ignore",
                timeout=3,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            out = res.stdout or ""
            if "VID_0590" in out.upper():
                # Check if Problem Code 28 (Driver not installed)
                idx = out.upper().find("VID_0590")
                block = out[max(0, idx - 100): min(len(out), idx + 450)]
                if "PROBLEM" in block.upper() or "28" in block or "UNKNOWN" in block.upper():
                    return {
                        "detected": True,
                        "driver_ready": False,
                        "status_code": "DRIVER_MISSING_CODE_28",
                        "info": "Kabel USB PLC Omron Terdeteksi (VID_0590&PID_005B), TETAPI Driver USB belum terinstal di Windows (Error Code 28 / Tanda Seru Kuning di Device Manager). Klik tombol 'Pasang Driver WinUSB (Zadig)' di bawah!",
                    }
                else:
                    return {
                        "detected": True,
                        "driver_ready": False,
                        "status_code": "OMRON_CX_DRIVER",
                        "info": "PLC Omron Terdeteksi dengan Driver CX-One. Untuk kontrol langsung via Python USB tanpa CX-Server, pasang driver WinUSB dengan Zadig.",
                    }
        except Exception:
            pass

        return {
            "detected": False,
            "driver_ready": False,
            "status_code": "NOT_CONNECTED",
            "info": "Kabel USB OMRON SYSMAC (VID_0590&PID_005B) belum terdeteksi di port USB laptop.",
        }

    def _find_usb_device(self):
        if not HAS_PYUSB:
            return None
        backend = libusb_package.get_libusb1_backend()
        return usb.core.find(idVendor=OMRON_VID, idProduct=OMRON_PID, backend=backend)

    def _close_usb(self):
        if self.usb_dev is not None:
            try:
                usb.util.dispose_resources(self.usb_dev)
            except Exception:
                pass
        self.usb_dev = None

    def _open_usb(self):
        self._close_usb()
        dev = self._find_usb_device()
        if dev is None:
            return
        try:
            dev.set_configuration()
        except Exception:
            pass
        usb.util.claim_interface(dev, 0)
        for ep in (0x01, 0x82):
            try:
                dev.clear_halt(ep)
            except Exception:
                pass
        self.usb_dev = dev
        self._drain_usb()

    def _drain_usb(self, max_packets: int = 8):
        """Buang paket balasan lama/sisa yang masih tertahan di endpoint IN PLC."""
        if self.usb_dev is None:
            return
        for _ in range(max_packets):
            try:
                self.usb_dev.read(0x82, 1024, timeout=60)
            except Exception:
                break

    def _usb_fins_transfer(self, command_code: bytes, payload: bytes = b"") -> Optional[bytes]:
        """
        Send a FINS command frame over the Omron CP1E native USB Type-B port (0x0590:0x005B)
        and return the FINS response frame (or None on error).
        """
        if self.usb_dev is None:
            self._open_usb()
        if self.usb_dev is None:
            raise RuntimeError("Perangkat USB Omron (0590:005B) tidak dapat dibuka oleh libusb (Pastikan driver WinUSB sudah dipasang via Zadig).")

        # Build 10-byte FINS Header + 2-byte Command Code + payload
        # ICF=0x80, RSV=0x00, GCT=0x07, DNA=0, DA1=0, DA2=0, SNA=0, SA1=0, SA2=0, SID (incrementing)
        self._sid = (getattr(self, "_sid", 0) + 1) & 0xFF
        sid = self._sid
        fins_header = bytes([0x80, 0x00, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, sid])
        fins_frame = fins_header + command_code + payload
        usb_packet = build_usb_fins_packet(fins_frame)

        # Endpoint 0x01 (Bulk OUT), Endpoint 0x82 (Bulk IN) — verified on CP1E-N20DR-A
        try:
            self.usb_dev.write(0x01, usb_packet, timeout=800)
            resp_raw = b""
            # Baca sampai dapat balasan dengan SID yang cocok (abaikan paket kosong / sisa lama)
            for _ in range(4):
                pk = bytes(self.usb_dev.read(0x82, 1024, timeout=800))
                if len(pk) >= 13 and pk[0] == 0xAB and pk[12] == sid:
                    resp_raw = pk
                    break
            # CP1E selalu mengirim Zero-Length Packet setelah balasan -> wajib dibaca
            try:
                self.usb_dev.read(0x82, 1024, timeout=100)
            except Exception:
                pass
        except Exception:
            # Release the stale handle properly, otherwise WinUSB refuses re-open (Access denied)
            self._close_usb()
            raise

        if len(resp_raw) < 5 or resp_raw[0] != 0xAB:
            return None

        calc_sum = sum(resp_raw[:-2]) & 0xFFFF
        recv_sum = int.from_bytes(resp_raw[-2:], "big")
        if calc_sum != recv_sum:
            self._log_frame("ERR", resp_raw.hex(" ").upper(), "Checksum USB tidak cocok")
            return None
        return resp_raw[3:-2]

    def _usb_fins_write_word(self, area: str, word: int, val16: int):
        """Write a 16-bit word to CP1E over Direct USB FINS (Command 0102)."""
        area_codes = {"CIO": 0xB0, "W": 0xB1, "H": 0xB2, "D": 0x82}
        code = area_codes.get(area, 0xB0)
        # Memory Area Write (01 02): Area(1B) + Word(2B) + Bit(1B=0x00) + Count(2B=0x0001) + Data(2B big-endian)
        payload = bytes([
            code,
            (word >> 8) & 0xFF, word & 0xFF,
            0x00,
            0x00, 0x01,
            (val16 >> 8) & 0xFF, val16 & 0xFF,
        ])
        try:
            resp = self._usb_fins_transfer(b"\x01\x02", payload)
            end_code = resp[12:14].hex().upper() if resp and len(resp) >= 14 else "----"
            if end_code == "0000":
                self._log_frame("TX-USB", f"WRITE {area}{word} = 0x{val16:04X}", "OK (End Code 0000)")
            else:
                self.last_error = f"PLC menolak tulis {area}{word} (FINS End Code {end_code})"
                self._log_frame("ERR", self.last_error, "Cek mode PLC (harus RUN/MONITOR) & proteksi")
        except Exception as e:
            self.last_error = f"USB FINS Write Error: {e}"
            self._log_frame("ERR", self.last_error, "USB Write Failed")

    def _usb_read_words(self, area_code: int, word: int, count: int) -> Optional[List[int]]:
        payload = bytes([area_code, (word >> 8) & 0xFF, word & 0xFF, 0x00, 0x00, count])
        resp = self._usb_fins_transfer(b"\x01\x01", payload)
        if resp and len(resp) >= 14 + 2 * count and resp[12:14] == b"\x00\x00":
            return [int.from_bytes(resp[14 + 2 * i:16 + 2 * i], "big") for i in range(count)]
        return None

    def _usb_fins_poll(self):
        """Poll CIO 0 (Input), CIO 100 (Output), W0 (tombol HMI) dan D0-D1 (timer) dari CP1E via USB."""
        try:
            v = self._usb_read_words(0xB0, 100, 1)
            if v is not None:
                self.memory["CIO"][100] = v[0]
            v = self._usb_read_words(0xB0, 0, 1)
            if v is not None:
                self.memory["CIO"][0] = v[0]
            v = self._usb_read_words(0xB1, 0, 1)
            if v is not None:
                self.memory["W"][0] = v[0]
            if not self.sim_ladder_enabled:
                v = self._usb_read_words(0x82, 0, 2)
                if v is not None:
                    self.memory["D"][0], self.memory["D"][1] = v[0], v[1]
            self._poll_err_logged = False
        except Exception as e:
            self.last_error = f"USB Poll Error: {e}"
            if not getattr(self, "_poll_err_logged", False):
                self._log_frame("ERR", self.last_error, "Gagal membaca PLC via USB")
                self._poll_err_logged = True

    def configure_connection(self, mode: str, **kwargs) -> Dict[str, Any]:
        with self.lock:
            # Close existing connections
            if self.ser and self.ser.is_open:
                try:
                    self.ser.close()
                except Exception:
                    pass
            self.ser = None
            self._close_usb()

            if self.udp_sock:
                try:
                    self.udp_sock.close()
                except Exception:
                    pass
            self.udp_sock = None

            self.mode = mode.upper()
            self.last_error = ""

            if self.mode == "SIMULATOR":
                self.connected = True
                self._log_frame("SYS", "SIMULATOR ACTIVE", "CP1E-N20DR-A Internal Simulator Mode")
                return {"ok": True, "mode": self.mode, "connected": True}

            elif self.mode == "USB_DIRECT":
                usb_status = self.detect_omron_usb_device()
                if not usb_status["detected"]:
                    self.connected = False
                    self.last_error = "Kabel USB PLC Omron (VID_0590&PID_005B) belum terdeteksi di port USB laptop."
                    self._log_frame("ERR", self.last_error, "USB Not Found")
                    return {"ok": False, "mode": self.mode, "connected": False, "error": self.last_error}

                if not usb_status["driver_ready"]:
                    self.connected = False
                    self.last_error = (
                        "PLC Omron CP1E sudah tercolok ke USB (VID_0590&PID_005B), tetapi Windows belum memiliki driver USB-nya "
                        "(Status Device Manager: Problem Code 28 / Tanda Seru Kuning).\n\n"
                        "SOLUSI MUDAH (1-Klik):\n"
                        "Klik tombol '🔧 Buka Zadig (Install Driver WinUSB)' di jendela ini, pilih 'OMRON-PLC', lalu klik 'Install Driver'."
                    )
                    self._log_frame("ERR", "Windows USB Driver Missing (Code 28)", "Install WinUSB via Zadig")
                    return {"ok": False, "mode": self.mode, "connected": False, "error": self.last_error}

                try:
                    self._open_usb()
                    # Switch PLC to MONITOR mode (04 01 FF FF 02) so FINS Write to CIO 100 / W0 / D0 is allowed while Ladder runs
                    try:
                        mode_resp = self._usb_fins_transfer(b"\x04\x01", b"\xff\xff\x02")
                        if mode_resp and len(mode_resp) >= 14 and mode_resp[12:14] == b"\x00\x00":
                            self._log_frame("SYS", "PLC MODE -> MONITOR (0401)", "PLC siap menerima kontrol HMI & menjalankan Ladder")
                    except Exception:
                        pass
                    test = self._usb_read_words(0xB0, 100, 1)
                    if test is None:
                        raise RuntimeError("PLC tidak membalas perintah baca CIO 100 dengan benar")
                    self.memory["CIO"][100] = test[0]
                    self.connected = True
                    self._log_frame("SYS", f"USB DIRECT CONNECTED (0590:005B) CIO100=0x{test[0]:04X}", "Komunikasi USB Langsung CP1E Aktif!")
                    return {"ok": True, "mode": self.mode, "connected": True}
                except Exception as e:
                    self._close_usb()
                    self.connected = False
                    msg = str(e)
                    if "Access denied" in msg or "Errno 13" in msg:
                        msg += "\n\nPort USB PLC sedang dipakai program lain (CX-Programmer / jendela HMI lain). Tutup program tersebut lalu coba lagi."
                    self.last_error = f"Gagal membuka komunikasi USB FINS: {msg}"
                    self._log_frame("ERR", self.last_error, "USB Init Error")
                    return {"ok": False, "mode": self.mode, "connected": False, "error": self.last_error}

            elif self.mode == "SERIAL_HOSTLINK":
                self.serial_port = kwargs.get("serial_port", self.serial_port)
                self.baudrate = int(kwargs.get("baudrate", self.baudrate))
                self.unit_no = int(kwargs.get("unit_no", self.unit_no))
                try:
                    parity = kwargs.get("parity", "E")
                    bytesize = int(kwargs.get("bytesize", 7))
                    stopbits = int(kwargs.get("stopbits", 2))
                    self.ser = serial.Serial(
                        port=self.serial_port,
                        baudrate=self.baudrate,
                        bytesize=bytesize,
                        parity=parity,
                        stopbits=stopbits,
                        timeout=0.4,
                    )
                    cmd_body = f"@{self.unit_no:02d}SC02"
                    fcs = compute_fcs(cmd_body)
                    full_cmd = f"{cmd_body}{fcs}*\r"
                    self.ser.write(full_cmd.encode("ascii"))
                    resp = self.ser.read_until(b"\r").decode("ascii", errors="ignore")
                    self._log_frame("TX", full_cmd.strip(), "Set PLC to MONITOR mode")
                    if resp:
                        self._log_frame("RX", resp.strip(), "PLC response")
                    self.connected = True
                    return {"ok": True, "mode": self.mode, "connected": True}
                except Exception as e:
                    self.connected = False
                    self.last_error = f"Gagal membuka port {self.serial_port}: {str(e)}"
                    self._log_frame("ERR", self.last_error, "Serial Connection Error")
                    return {"ok": False, "mode": self.mode, "connected": False, "error": self.last_error}

            elif self.mode == "FINS_UDP":
                self.plc_ip = kwargs.get("plc_ip", self.plc_ip)
                self.plc_port = int(kwargs.get("plc_port", self.plc_port))
                try:
                    self.udp_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                    self.udp_sock.settimeout(0.4)
                    self.connected = True
                    self._log_frame("SYS", f"FINS UDP -> {self.plc_ip}:{self.plc_port}", "FINS Socket Ready")
                    return {"ok": True, "mode": self.mode, "connected": True}
                except Exception as e:
                    self.connected = False
                    self.last_error = str(e)
                    return {"ok": False, "mode": self.mode, "connected": False, "error": self.last_error}

            return {"ok": False, "error": "Unknown connection mode"}

    def get_bit(self, addr_str: str) -> bool:
        area, word, bit = parse_omron_address(addr_str)
        if bit is None:
            bit = 0
        word_val = self.memory.get(area, {}).get(word, 0)
        return bool((word_val >> bit) & 1)

    def set_bit(self, addr_str: str, value: bool, from_user: bool = True) -> None:
        area, word, bit = parse_omron_address(addr_str)
        if bit is None:
            bit = 0
        with self.lock:
            if area not in self.memory:
                self.memory[area] = {}
            curr = self.memory[area].get(word, 0)
            if value:
                new_val = curr | (1 << bit)
            else:
                new_val = curr & ~(1 << bit)
            self.memory[area][word] = new_val & 0xFFFF

            if from_user:
                if self.mode == "SIMULATOR":
                    self._log_frame("SIM", f"WRITE BIT {addr_str} = {'ON (1)' if value else 'OFF (0)'}", f"{area}{word}=0x{self.memory[area][word]:04X}")
                elif self.mode == "USB_DIRECT" and self.connected:
                    self._usb_fins_write_word(area, word, self.memory[area][word])
                elif self.mode == "SERIAL_HOSTLINK" and self.connected and self.ser:
                    self._hostlink_write_word(area, word, self.memory[area][word])
                elif self.mode == "FINS_UDP" and self.connected and self.udp_sock:
                    self._fins_write_word(area, word, self.memory[area][word])

    def get_word(self, addr_str: str) -> int:
        area, word, _ = parse_omron_address(addr_str)
        return self.memory.get(area, {}).get(word, 0)

    def set_word(self, addr_str: str, value: int, from_user: bool = True) -> None:
        area, word, _ = parse_omron_address(addr_str)
        val16 = int(value) & 0xFFFF
        with self.lock:
            if area not in self.memory:
                self.memory[area] = {}
            self.memory[area][word] = val16
            if from_user:
                if self.mode == "USB_DIRECT" and self.connected:
                    self._usb_fins_write_word(area, word, val16)
                elif self.mode == "SERIAL_HOSTLINK" and self.connected and self.ser:
                    self._hostlink_write_word(area, word, val16)
                elif self.mode == "FINS_UDP" and self.connected and self.udp_sock:
                    self._fins_write_word(area, word, val16)

    def _hostlink_write_word(self, area: str, word: int, val16: int):
        """Send Omron Host Link Write Command (WD for DM, WR for CIO, WL for Work/Holding)."""
        try:
            if area == "D":
                cmd_code = "WD"
                body = f"@{self.unit_no:02d}{cmd_code}{word:04d}{val16:04X}"
            elif area == "CIO":
                cmd_code = "WR"
                body = f"@{self.unit_no:02d}{cmd_code}{word:04d}{val16:04X}"
            elif area == "H":
                cmd_code = "WH"
                body = f"@{self.unit_no:02d}{cmd_code}{word:04d}{val16:04X}"
            elif area == "W":
                fins_cmd = f"0102B1{word:04X}000001{val16:04X}"
                body = f"@{self.unit_no:02d}FA000000000{fins_cmd}"
            else:
                return

            fcs = compute_fcs(body)
            frame = f"{body}{fcs}*\r"
            self.ser.write(frame.encode("ascii"))
            resp = self.ser.read_until(b"\r").decode("ascii", errors="ignore")
            self._log_frame("TX", frame.strip(), f"Write {area}{word} = 0x{val16:04X}")
            if resp:
                self._log_frame("RX", resp.strip(), "ACK")
        except Exception as e:
            self.last_error = f"HostLink Write Error: {e}"

    def _hostlink_poll(self):
        """Poll CIO 100 (Outputs) from real CP1E via Host Link."""
        if not self.ser or not self.ser.is_open:
            return
        try:
            body = f"@{self.unit_no:02d}RR01000001"
            frame = f"{body}{compute_fcs(body)}*\r"
            self.ser.write(frame.encode("ascii"))
            resp = self.ser.read_until(b"\r").decode("ascii", errors="ignore")
            if len(resp) >= 11 and resp[3:5] == "RR" and resp[5:7] == "00":
                val = int(resp[7:11], 16)
                self.memory["CIO"][100] = val
        except Exception as e:
            self.last_error = f"Serial Poll Error: {e}"

    def _fins_write_word(self, area: str, word: int, val16: int):
        """Send Omron FINS UDP Memory Area Write (0102)."""
        area_codes = {"CIO": 0xB0, "W": 0xB1, "H": 0xB2, "D": 0x82}
        code = area_codes.get(area, 0xB0)
        try:
            plc_node = int(self.plc_ip.split(".")[-1]) if "." in self.plc_ip else 1
            header = bytes([
                0x80, 0x00, 0x02,
                0x00, plc_node, 0x00,
                0x00, 0xEF, 0x00,
                0x01,
                0x01, 0x02,
                code,
                (word >> 8) & 0xFF, word & 0xFF, 0x00,
                0x00, 0x01,
                (val16 >> 8) & 0xFF, val16 & 0xFF
            ])
            self.udp_sock.sendto(header, (self.plc_ip, self.plc_port))
            self._log_frame("TX", header.hex().upper(), f"FINS Write {area}{word}=0x{val16:04X}")
        except Exception as e:
            self.last_error = f"FINS UDP Error: {e}"

    def _background_loop(self):
        last_time = time.time()
        blink_acc = 0.0
        while not self._stop_event.is_set():
            now = time.time()
            dt = now - last_time
            last_time = now
            blink_acc += dt
            if blink_acc >= 0.5:
                blink_acc = 0.0
                self.sim_blink_state = not self.sim_blink_state

            if self.mode == "SIMULATOR" and self.sim_ladder_enabled:
                self._step_traffic_ladder(dt)
            elif self.mode == "USB_DIRECT" and self.connected:
                with self.lock:
                    self._usb_fins_poll()
                    if self.sim_ladder_enabled:
                        self._step_traffic_ladder(dt, write_to_hardware=True)
            elif self.mode == "SERIAL_HOSTLINK" and self.connected:
                with self.lock:
                    self._hostlink_poll()

            time.sleep(0.1)

    def _step_traffic_ladder(self, dt: float, write_to_hardware: bool = False):
        """
        Simulates standard Omron CP1E Ladder Program for 4-Way Paired Traffic Light.
        When write_to_hardware=True in USB_DIRECT mode, also writes output word CIO 100 directly to the physical PLC!
        """
        cfg = self.ladder_cfg
        btn_start = self.get_bit(cfg["btn_start"])
        btn_stop = self.get_bit(cfg["btn_stop"])
        btn_night = self.get_bit(cfg["btn_night"])
        btn_emerg = self.get_bit(cfg["btn_emergency"])
        btn_next = self.get_bit(cfg["btn_next_phase"])

        if btn_stop:
            self.sim_running = False
        elif btn_start:
            if not self.sim_running:
                self.sim_running = True
                self.sim_phase = 0
                self.sim_timer_sec = 0.0

        if btn_next and self.sim_running:
            self.sim_phase = (self.sim_phase + 1) % 4
            self.sim_timer_sec = 0.0
            self.set_bit(cfg["btn_next_phase"], False, from_user=False)

        self.sim_night_mode = btn_night
        self.sim_emergency_mode = btn_emerg

        g_dur = max(2, int(cfg.get("green_duration", 8)))
        y_dur = max(1, int(cfg.get("yellow_duration", 3)))

        ns_r = ns_y = ns_g = False
        ew_r = ew_y = ew_g = False
        ind_run = self.sim_running
        ind_alarm = self.sim_emergency_mode or self.sim_night_mode
        rem_ns = 0
        rem_ew = 0

        if not self.sim_running:
            self.sim_timer_sec = 0.0
        elif self.sim_emergency_mode:
            ns_r = True
            ew_r = True
            ind_alarm = self.sim_blink_state
        elif self.sim_night_mode:
            ns_y = self.sim_blink_state
            ew_y = self.sim_blink_state
        else:
            self.sim_timer_sec += dt
            if self.sim_phase == 0:
                ns_g = True
                ew_r = True
                rem_ns = max(0, int(round(g_dur - self.sim_timer_sec)))
                rem_ew = max(0, int(round((g_dur + y_dur) - self.sim_timer_sec)))
                if self.sim_timer_sec >= g_dur:
                    self.sim_phase = 1
                    self.sim_timer_sec = 0.0
            elif self.sim_phase == 1:
                ns_y = True
                ew_r = True
                rem_ns = max(0, int(round(y_dur - self.sim_timer_sec)))
                rem_ew = max(0, int(round(y_dur - self.sim_timer_sec)))
                if self.sim_timer_sec >= y_dur:
                    self.sim_phase = 2
                    self.sim_timer_sec = 0.0
            elif self.sim_phase == 2:
                ns_r = True
                ew_g = True
                rem_ew = max(0, int(round(g_dur - self.sim_timer_sec)))
                rem_ns = max(0, int(round((g_dur + y_dur) - self.sim_timer_sec)))
                if self.sim_timer_sec >= g_dur:
                    self.sim_phase = 3
                    self.sim_timer_sec = 0.0
            elif self.sim_phase == 3:
                ns_r = True
                ew_y = True
                rem_ew = max(0, int(round(y_dur - self.sim_timer_sec)))
                rem_ns = max(0, int(round(y_dur - self.sim_timer_sec)))
                if self.sim_timer_sec >= y_dur:
                    self.sim_phase = 0
                    self.sim_timer_sec = 0.0

        prev_cio100 = self.memory.get("CIO", {}).get(100, 0)

        self.set_bit(cfg["ns_red"], ns_r, from_user=False)
        self.set_bit(cfg["ns_yellow"], ns_y, from_user=False)
        self.set_bit(cfg["ns_green"], ns_g, from_user=False)
        self.set_bit(cfg["ew_red"], ew_r, from_user=False)
        self.set_bit(cfg["ew_yellow"], ew_y, from_user=False)
        self.set_bit(cfg["ew_green"], ew_g, from_user=False)
        self.set_bit(cfg["ind_run"], ind_run, from_user=False)
        self.set_bit(cfg["ind_alarm"], ind_alarm, from_user=False)
        self.set_word(cfg["timer_ns_d"], rem_ns, from_user=False)
        self.set_word(cfg["timer_ew_d"], rem_ew, from_user=False)

        new_cio100 = self.memory.get("CIO", {}).get(100, 0)
        if write_to_hardware and new_cio100 != prev_cio100 and self.mode == "USB_DIRECT" and self.connected:
            self._usb_fins_write_word("CIO", 100, new_cio100)

    def get_state_snapshot(self, watched_addresses: List[str]) -> Dict[str, Any]:
        """Return values for all watched addresses plus raw CIO 100 & W0 bit arrays."""
        values: Dict[str, Any] = {}
        for addr in watched_addresses:
            if not addr:
                continue
            area, word, bit = parse_omron_address(addr)
            if bit is not None:
                values[addr] = self.get_bit(addr)
            else:
                values[addr] = self.get_word(addr)

        cio100_bits = {f"100.{b:02d}": self.get_bit(f"100.{b:02d}") for b in range(8)}
        w0_bits = {f"W0.{b:02d}": self.get_bit(f"W0.{b:02d}") for b in range(8)}
        cio0_bits = {f"0.{b:02d}": self.get_bit(f"0.{b:02d}") for b in range(12)}

        phase_names = [
            "Fase 1: Utara-Selatan HIJAU | Timur-Barat MERAH",
            "Fase 2: Utara-Selatan KUNING | Timur-Barat MERAH",
            "Fase 3: Utara-Selatan MERAH | Timur-Barat HIJAU",
            "Fase 4: Utara-Selatan MERAH | Timur-Barat KUNING",
        ]

        return {
            "mode": self.mode,
            "connected": self.connected,
            "last_error": self.last_error,
            "sim_ladder_enabled": self.sim_ladder_enabled,
            "sim_running": self.sim_running,
            "sim_phase": self.sim_phase,
            "sim_phase_name": phase_names[self.sim_phase] if self.sim_running else "STOP (Menunggu Tombol START)",
            "values": values,
            "cio100": cio100_bits,
            "w0": w0_bits,
            "cio0": cio0_bits,
            "d_words": {
                "D0": self.get_word("D0"),
                "D1": self.get_word("D1"),
            },
            "ladder_cfg": self.ladder_cfg,
            "comm_log": self.comm_log[-15:],
        }
