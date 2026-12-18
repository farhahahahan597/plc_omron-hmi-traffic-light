"""
Omron CP1E-N20DR-A Customizable HMI Studio & Runtime Server
Provides Web UI + REST API for PLC Memory Read/Write, Layout Designer Save/Load,
and Serial/FINS/Simulator Management.
"""

import json
import os
import secrets
import socket
import sys
import threading
import webbrowser
from functools import wraps
from pathlib import Path

# Prevent Flask/Werkzeug crashes in PyInstaller --windowed mode where stdout/stderr are None
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")

from flask import Flask, jsonify, redirect, render_template, request, send_from_directory, session, url_for
from werkzeug.security import check_password_hash, generate_password_hash

from plc_driver import OmronCP1EDriver


def get_base_dir() -> Path:
    """Support both normal Python execution and PyInstaller bundled .exe."""
    if getattr(sys, "frozen", False):
        return Path(sys._MEIPASS)
    return Path(__file__).parent.resolve()


def get_data_dir() -> Path:
    """Writable directory next to executable or script for saving user HMI projects."""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).parent.resolve()
    return Path(__file__).parent.resolve()


BASE_DIR = get_base_dir()
DATA_DIR = get_data_dir()
PROJECTS_DIR = DATA_DIR / "projects"
PROJECTS_DIR.mkdir(exist_ok=True)

app = Flask(
    __name__,
    template_folder=str(BASE_DIR / "templates"),
    static_folder=str(BASE_DIR / "static"),
)


def _load_or_create_session_key() -> bytes:
    key_file = PROJECTS_DIR / ".session_key"
    if key_file.exists():
        try:
            raw = key_file.read_bytes()
            if len(raw) >= 32:
                return raw
        except Exception:
            pass
    new_key = secrets.token_bytes(32)
    try:
        key_file.write_bytes(new_key)
    except Exception:
        pass
    return new_key


app.secret_key = _load_or_create_session_key()
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    TEMPLATES_AUTO_RELOAD=not getattr(sys, "frozen", False),
)

AUTH_CONFIG_FILE = PROJECTS_DIR / "auth_config.json"


def load_auth_config() -> dict:
    """Load persisted Admin credentials or initialize default (admin / cp1e123)."""
    if AUTH_CONFIG_FILE.exists():
        try:
            with open(AUTH_CONFIG_FILE, "r", encoding="utf-8") as f:
                cfg = json.load(f)
                if cfg.get("username") and cfg.get("password_hash"):
                    return cfg
        except Exception:
            pass
    default_cfg = {
        "username": "admin",
        "password_hash": generate_password_hash("cp1e123"),
    }
    try:
        with open(AUTH_CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(default_cfg, f, indent=2)
    except Exception:
        pass
    return default_cfg


def save_auth_config(cfg: dict) -> None:
    with open(AUTH_CONFIG_FILE, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)


def require_session(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if session.get("role") not in ("admin", "operator"):
            return jsonify({"ok": False, "error": "Sesi belum aktif. Silakan masuk terlebih dahulu."}), 401
        return fn(*args, **kwargs)

    return wrapper


def require_admin(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if session.get("role") != "admin":
            return jsonify({"ok": False, "error": "Akses ditolak. Fitur ini hanya untuk Admin."}), 403
        return fn(*args, **kwargs)

    return wrapper


plc = OmronCP1EDriver()


def get_default_project() -> dict:
    """Default 4-Way Paired Traffic Light HMI layout (ISA-101 Neutral + Legal Eminence, Zero Nested Cards)."""
    return {
        "projectName": "Simpang 4 Traffic Light",
        "plcModel": "CP1E-N20DR-A (12 In / 8 Out)",
        "canvas": {
            "width": 1140,
            "height": 620,
            "showIntersectionBg": True,
            "showGrid": True,
            "gridSize": 10,
            "showCarsAnimation": True,
            "bgColor": "#F8F9FA",
        },
        "widgets": [
            # --- 4 SYMMETRIC TRAFFIC LIGHT ASSEMBLIES AROUND (400, 310) ---
            {
                "id": "tl_north",
                "type": "traffic_light",
                "label": "Utara",
                "direction": "N",
                "orientation": "vertical",
                "x": 244,
                "y": 52,
                "width": 72,
                "height": 172,
                "addrRed": "100.00",
                "addrYellow": "100.01",
                "addrGreen": "100.02",
                "addrTimer": "D0",
                "showTimer": True,
                "housingColor": "#343A40",
                "borderColor": "#212529",
                "colorRed": "#DC2626",
                "colorYellow": "#F59E0B",
                "colorGreen": "#22C55E",
            },
            {
                "id": "tl_south",
                "type": "traffic_light",
                "label": "Selatan",
                "direction": "S",
                "orientation": "vertical",
                "x": 484,
                "y": 396,
                "width": 72,
                "height": 172,
                "addrRed": "100.00",
                "addrYellow": "100.01",
                "addrGreen": "100.02",
                "addrTimer": "D0",
                "showTimer": True,
                "housingColor": "#343A40",
                "borderColor": "#212529",
                "colorRed": "#DC2626",
                "colorYellow": "#F59E0B",
                "colorGreen": "#22C55E",
            },
            {
                "id": "tl_west",
                "type": "traffic_light",
                "label": "Barat",
                "direction": "W",
                "orientation": "horizontal",
                "x": 144,
                "y": 396,
                "width": 172,
                "height": 72,
                "addrRed": "100.03",
                "addrYellow": "100.04",
                "addrGreen": "100.05",
                "addrTimer": "D1",
                "showTimer": True,
                "housingColor": "#343A40",
                "borderColor": "#212529",
                "colorRed": "#DC2626",
                "colorYellow": "#F59E0B",
                "colorGreen": "#22C55E",
            },
            {
                "id": "tl_east",
                "type": "traffic_light",
                "label": "Timur",
                "direction": "E",
                "orientation": "horizontal",
                "x": 484,
                "y": 152,
                "width": 172,
                "height": 72,
                "addrRed": "100.03",
                "addrYellow": "100.04",
                "addrGreen": "100.05",
                "addrTimer": "D1",
                "showTimer": True,
                "housingColor": "#343A40",
                "borderColor": "#212529",
                "colorRed": "#DC2626",
                "colorYellow": "#F59E0B",
                "colorGreen": "#22C55E",
            },

            # --- RIGHT OPERATOR ZONE (WHITESPACE-GROUPED, ZERO OUTER CARD WRAPPER) ---
            {
                "id": "hdr_ctrl",
                "type": "panel_box",
                "label": "Kontrol Siklus Simpang",
                "x": 832,
                "y": 32,
                "width": 272,
                "height": 34,
                "bgColor": "transparent",
                "borderColor": "#CED4DA",
                "textColor": "#343A40",
            },
            {
                "id": "num_ns",
                "type": "numeric_display",
                "label": "Utara & Selatan",
                "address": "D0",
                "unit": "s",
                "x": 832,
                "y": 80,
                "width": 130,
                "height": 76,
                "colorText": "#1F2E4A",
                "bgColor": "transparent",
            },
            {
                "id": "num_ew",
                "type": "numeric_display",
                "label": "Timur & Barat",
                "address": "D1",
                "unit": "s",
                "x": 974,
                "y": 80,
                "width": 130,
                "height": 76,
                "colorText": "#1F2E4A",
                "bgColor": "transparent",
            },
            {
                "id": "btn_start",
                "type": "button",
                "label": "Start Siklus",
                "labelOn": "Menjalankan…",
                "actionType": "momentary",
                "address": "W0.00",
                "x": 832,
                "y": 184,
                "width": 130,
                "height": 52,
                "colorOff": "#1F2E4A",
                "colorOn": "#2A3D61",
                "textColor": "#F8F9FA",
                "shape": "rounded",
            },
            {
                "id": "btn_stop",
                "type": "button",
                "label": "Stop",
                "labelOn": "Berhenti…",
                "actionType": "momentary",
                "address": "W0.01",
                "x": 974,
                "y": 184,
                "width": 130,
                "height": 52,
                "colorOff": "#EEF1F4",
                "colorOn": "#DC2626",
                "textColor": "#343A40",
                "shape": "rounded",
            },
            {
                "id": "btn_night",
                "type": "button",
                "label": "Mode Malam (Kuning Kedip)",
                "labelOn": "Mode Malam Aktif",
                "actionType": "alternate",
                "address": "W0.02",
                "x": 832,
                "y": 260,
                "width": 272,
                "height": 48,
                "colorOff": "#EEF1F4",
                "colorOn": "#D97706",
                "textColor": "#343A40",
                "shape": "rounded",
            },
            {
                "id": "btn_emerg",
                "type": "button",
                "label": "Darurat (Semua Merah)",
                "labelOn": "Darurat Aktif",
                "actionType": "alternate",
                "address": "W0.03",
                "x": 832,
                "y": 320,
                "width": 272,
                "height": 48,
                "colorOff": "#EEF1F4",
                "colorOn": "#DC2626",
                "textColor": "#343A40",
                "shape": "rounded",
            },
            {
                "id": "btn_step",
                "type": "button",
                "label": "Langkah ke Fase Berikutnya",
                "labelOn": "Berpindah…",
                "actionType": "momentary",
                "address": "W0.04",
                "x": 832,
                "y": 380,
                "width": 272,
                "height": 48,
                "colorOff": "#EEF1F4",
                "colorOn": "#1F2E4A",
                "textColor": "#343A40",
                "shape": "rounded",
            },
            {
                "id": "lamp_run",
                "type": "bit_lamp",
                "label": "Sistem Berjalan",
                "address": "100.06",
                "x": 832,
                "y": 460,
                "width": 272,
                "height": 44,
                "colorOff": "#CED4DA",
                "colorOn": "#16A34A",
                "shape": "pill",
            },
            {
                "id": "lamp_alarm",
                "type": "bit_lamp",
                "label": "Mode Override Aktif",
                "address": "100.07",
                "x": 832,
                "y": 514,
                "width": 272,
                "height": 44,
                "colorOff": "#CED4DA",
                "colorOn": "#D97706",
                "shape": "pill",
            },
        ],
    }


CURRENT_PROJECT_FILE = PROJECTS_DIR / "active_project.json"
if not CURRENT_PROJECT_FILE.exists():
    with open(CURRENT_PROJECT_FILE, "w", encoding="utf-8") as f:
        json.dump(get_default_project(), f, indent=2)


@app.route("/login")
def login_page():
    return render_template("login.html")


@app.route("/login-assets/<path:filename>")
def login_assets(filename: str):
    return send_from_directory(str(BASE_DIR / "login"), filename)


@app.route("/")
def index():
    role = session.get("role")
    if role not in ("admin", "operator"):
        return redirect(url_for("login_page"))
    return render_template(
        "index.html",
        role=role,
        username=session.get("user", "Admin" if role == "admin" else "Operator"),
    )


@app.route("/api/auth/status", methods=["GET"])
def api_auth_status():
    role = session.get("role")
    return jsonify({
        "authenticated": role in ("admin", "operator"),
        "role": role,
        "username": session.get("user", ""),
        "plc_mode": plc.mode,
        "plc_connected": plc.connected,
        "usb_sysmac": plc.detect_omron_usb_device(),
    })


@app.route("/api/auth/login", methods=["POST"])
def api_auth_login():
    body = request.get_json(silent=True) or {}
    username = str(body.get("username", "")).strip()
    password = str(body.get("password", ""))
    cfg = load_auth_config()

    if username == cfg.get("username") and check_password_hash(cfg.get("password_hash", ""), password):
        session["role"] = "admin"
        session["user"] = username
        return jsonify({"ok": True, "role": "admin", "redirect": "/"})

    return jsonify({"ok": False, "error": "Username atau kata sandi Admin tidak sesuai."}), 401


@app.route("/api/auth/operator", methods=["POST"])
def api_auth_operator():
    session["role"] = "operator"
    session["user"] = "Operator"
    return jsonify({"ok": True, "role": "operator", "redirect": "/"})


@app.route("/api/auth/logout", methods=["POST"])
def api_auth_logout():
    session.clear()
    return jsonify({"ok": True, "redirect": "/login"})


@app.route("/api/auth/password", methods=["POST"])
@require_admin
def api_auth_change_password():
    body = request.get_json(silent=True) or {}
    current_pw = str(body.get("current_password", ""))
    new_pw = str(body.get("new_password", ""))
    new_user = str(body.get("new_username", "")).strip()

    cfg = load_auth_config()
    if not check_password_hash(cfg.get("password_hash", ""), current_pw):
        return jsonify({"ok": False, "error": "Kata sandi saat ini tidak sesuai."}), 400
    if len(new_pw) < 4:
        return jsonify({"ok": False, "error": "Kata sandi baru minimal 4 karakter."}), 400

    if new_user:
        cfg["username"] = new_user
        session["user"] = new_user
    cfg["password_hash"] = generate_password_hash(new_pw)
    save_auth_config(cfg)
    return jsonify({"ok": True, "username": cfg["username"]})


@app.route("/api/project", methods=["GET"])
@require_session
def api_get_project():
    if CURRENT_PROJECT_FILE.exists():
        try:
            with open(CURRENT_PROJECT_FILE, "r", encoding="utf-8") as f:
                return jsonify(json.load(f))
        except Exception:
            pass
    return jsonify(get_default_project())


@app.route("/api/project", methods=["POST"])
@require_admin
def api_save_project():
    data = request.get_json(force=True)
    with open(CURRENT_PROJECT_FILE, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    return jsonify({"ok": True, "path": str(CURRENT_PROJECT_FILE)})


@app.route("/api/project/reset", methods=["POST"])
@require_admin
def api_reset_project():
    default_proj = get_default_project()
    with open(CURRENT_PROJECT_FILE, "w", encoding="utf-8") as f:
        json.dump(default_proj, f, indent=2)
    return jsonify(default_proj)


@app.route("/api/plc/state", methods=["POST"])
@require_session
def api_plc_state():
    body = request.get_json(silent=True) or {}
    watched = body.get("addresses", [])
    return jsonify(plc.get_state_snapshot(watched))


@app.route("/api/plc/write_bit", methods=["POST"])
@require_session
def api_write_bit():
    body = request.get_json(force=True)
    address = body.get("address", "W0.00")
    value = bool(body.get("value", False))
    plc.set_bit(address, value, from_user=True)
    return jsonify({"ok": True, "address": address, "value": plc.get_bit(address)})


@app.route("/api/plc/write_word", methods=["POST"])
@require_session
def api_write_word():
    body = request.get_json(force=True)
    address = body.get("address", "D0")
    value = int(body.get("value", 0))
    plc.set_word(address, value, from_user=True)
    return jsonify({"ok": True, "address": address, "value": plc.get_word(address)})


@app.route("/api/plc/ports", methods=["GET"])
@require_session
def api_list_ports():
    return jsonify({
        "ports": plc.list_serial_ports(),
        "usb_sysmac": plc.detect_omron_usb_device(),
    })


@app.route("/api/plc/open_devmgmt", methods=["POST"])
@require_admin
def api_open_devmgmt():
    import subprocess
    try:
        subprocess.Popen(["cmd", "/c", "start", "devmgmt.msc"], shell=False)
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)})


@app.route("/api/plc/connect", methods=["POST"])
@require_admin
def api_connect_plc():
    body = dict(request.get_json(silent=True) or {})
    mode = body.pop("mode", "SIMULATOR")
    res = plc.configure_connection(mode, **body)
    return jsonify(res)


@app.route("/api/plc/ladder_config", methods=["POST"])
@require_admin
def api_ladder_config():
    body = request.get_json(force=True)
    if "sim_ladder_enabled" in body:
        plc.sim_ladder_enabled = bool(body["sim_ladder_enabled"])
    if "ladder_cfg" in body and isinstance(body["ladder_cfg"], dict):
        plc.ladder_cfg.update(body["ladder_cfg"])
    return jsonify({
        "ok": True,
        "sim_ladder_enabled": plc.sim_ladder_enabled,
        "ladder_cfg": plc.ladder_cfg,
    })


def open_browser_window(port: int):
    url = f"http://127.0.0.1:{port}"
    # Try opening in app mode if Edge/Chrome available, else standard browser
    webbrowser.open(url)


def _is_port_listening(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.35)
        return sock.connect_ex(("127.0.0.1", port)) == 0


if __name__ == "__main__":
    port = int(os.environ.get("HMI_PORT", 5050))
    if _is_port_listening(port):
        if os.environ.get("NO_BROWSER") != "1":
            open_browser_window(port)
        sys.exit(0)
    if os.environ.get("NO_BROWSER") != "1":
        threading.Timer(1.0, open_browser_window, args=(port,)).start()
    print("============================================================")
    print(" OMRON CP1E-N20DR-A HMI STUDIO & RUNTIME")
    print(f" Running at: http://127.0.0.1:{port}")
    print("============================================================")
    app.run(host="127.0.0.1", port=port, debug=False)
