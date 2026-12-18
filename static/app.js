/**
 * Omron CP1E-N20DR-A Customizable HMI Studio & Runtime Frontend Engine
 * v2.0 — Borderless Infinite Canvas, Zoom-to-Cursor Camera, Pan & Contextual Inspector
 */

let appMode = "run"; // "run" | "design"
let projectData = null;
let selectedWidgetId = null;

// Independent Canvas Zoom & Pan Camera State (Never scales UI chrome/toolbars!)
let canvasZoom = 1.0;
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 2.50;
const ZOOM_STEPS = [0.25, 0.35, 0.5, 0.67, 0.75, 0.85, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0, 2.5];

let isSpaceHeld = false;
let panState = null;
let dragState = null;
let inspectorDragState = null;
let inspectorCustomPos = null; // null = auto-avoid selected widget, {left, top} = user dragged
let toastTimer = null;

let plcState = {
  mode: "SIMULATOR",
  connected: true,
  sim_running: false,
  sim_phase_name: "",
  values: {},
  cio100: {},
  w0: {},
  d_words: { D0: 0, D1: 0 },
  comm_log: [],
};

// Animated Vehicles (ISA-101 Neutral Legal Eminence Palette: Deep Navy & Charcoal accents on #CED4DA road)
const cars = [
  { dir: "N", x: 362, y: 585, speed: 2.2, color: "#1F2E4A", w: 20, h: 36 },
  { dir: "N", x: 362, y: 500, speed: 2.2, color: "#343A40", w: 20, h: 36 },
  { dir: "S", x: 418, y: 24, speed: 2.1, color: "#343A40", w: 20, h: 36 },
  { dir: "S", x: 418, y: 112, speed: 2.1, color: "#5C646D", w: 20, h: 36 },
  { dir: "E", x: 36, y: 338, speed: 2.3, color: "#1F2E4A", w: 36, h: 20 },
  { dir: "E", x: 140, y: 338, speed: 2.3, color: "#5C646D", w: 36, h: 20 },
  { dir: "W", x: 730, y: 262, speed: 2.2, color: "#343A40", w: 36, h: 20 },
  { dir: "W", x: 625, y: 262, speed: 2.2, color: "#1F2E4A", w: 36, h: 20 },
];

const CIO100_LABELS = {
  "100.00": "U/S R",
  "100.01": "U/S Y",
  "100.02": "U/S G",
  "100.03": "T/B R",
  "100.04": "T/B Y",
  "100.05": "T/B G",
  "100.06": "Run",
  "100.07": "Ovr",
};

const W0_LABELS = {
  "W0.00": "Start",
  "W0.01": "Stop",
  "W0.02": "Malam",
  "W0.03": "Darurat",
  "W0.04": "Step",
};

window.addEventListener("DOMContentLoaded", async () => {
  await loadProjectFromServer();
  setupCanvasEvents();
  setupZoomAndPanEvents();
  setupInspectorDrag();
  fitCanvasIfNeededOnBoot();
  startPlcPolling();
  requestAnimationFrame(renderIntersectionLoop);
});

function showToast(message) {
  const el = document.getElementById("statusToast");
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2400);
}

async function loadProjectFromServer() {
  const res = await fetch("/api/project");
  if (res.status === 401) {
    window.location.href = "/login";
    return;
  }
  projectData = await res.json();
  applyProjectToUI();
}

function getCanvasDimensions() {
  const w = Math.max(640, Number(projectData?.canvas?.width) || 1140);
  const h = Math.max(420, Number(projectData?.canvas?.height) || 620);
  return { w, h };
}

function applyProjectToUI() {
  if (!projectData) return;
  const titleEl = document.getElementById("projectTitleDisplay");
  if (titleEl) {
    titleEl.textContent = projectData.projectName || "Simpang 4 Traffic Light";
  }

  const chkRoad = document.getElementById("chkShowRoad");
  const chkCars = document.getElementById("chkShowCars");
  const chkGrid = document.getElementById("chkSnapGrid");
  const inpW = document.getElementById("inpCanvasW");
  const inpH = document.getElementById("inpCanvasH");

  if (chkRoad) chkRoad.checked = projectData.canvas?.showIntersectionBg !== false;
  if (chkCars) chkCars.checked = projectData.canvas?.showCarsAnimation !== false;
  if (chkGrid) chkGrid.checked = projectData.canvas?.showGrid !== false;

  const { w, h } = getCanvasDimensions();
  if (inpW) inpW.value = w;
  if (inpH) inpH.value = h;

  syncCanvasZoomLayout();
  renderAllWidgets();
  renderPropertyInspector();
}

/* =========================================================================
   PRECISION CANVAS ZOOM & PAN ENGINE (ZERO CLIPPING, INDEPENDENT OF UI)
   ========================================================================= */
function syncCanvasZoomLayout() {
  const sizeBox = document.getElementById("canvasSizeBox");
  const canvasEl = document.getElementById("hmiCanvas");
  const bgCvs = document.getElementById("intersectionBgCanvas");
  const readout = document.getElementById("btnZoomReset");
  if (!sizeBox || !canvasEl) return;

  const { w, h } = getCanvasDimensions();
  canvasEl.style.width = `${w}px`;
  canvasEl.style.height = `${h}px`;
  canvasEl.style.transform = `scale(${canvasZoom})`;

  sizeBox.style.width = `${Math.round(w * canvasZoom)}px`;
  sizeBox.style.height = `${Math.round(h * canvasZoom)}px`;

  if (bgCvs) {
    const dpr = Math.min(3, (window.devicePixelRatio || 1) * Math.max(1, canvasZoom));
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (bgCvs.width !== targetW || bgCvs.height !== targetH) {
      bgCvs.width = targetW;
      bgCvs.height = targetH;
      bgCvs.dataset.dpr = String(dpr);
    }
  }

  if (readout) {
    readout.textContent = `${Math.round(canvasZoom * 100)}%`;
  }
}

function setCanvasZoom(nextZoom, centerViewport = false, clientX = null, clientY = null) {
  const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(nextZoom * 100) / 100));
  const scrollEl = document.getElementById("canvasScroll");
  const sizeBox = document.getElementById("canvasSizeBox");
  if (!scrollEl || !sizeBox) {
    canvasZoom = clamped;
    syncCanvasZoomLayout();
    return;
  }

  const prevZoom = canvasZoom;
  if (Math.abs(clamped - prevZoom) < 0.001 && !centerViewport) return;

  // Compute exact canvas coordinate under anchor point before changing scale
  const scrollRect = scrollEl.getBoundingClientRect();
  const boxRectBefore = sizeBox.getBoundingClientRect();

  const anchorClientX = clientX !== null ? clientX : scrollRect.left + scrollRect.width / 2;
  const anchorClientY = clientY !== null ? clientY : scrollRect.top + scrollRect.height / 2;

  const canvasFocusX = (anchorClientX - boxRectBefore.left) / prevZoom;
  const canvasFocusY = (anchorClientY - boxRectBefore.top) / prevZoom;

  canvasZoom = clamped;
  syncCanvasZoomLayout();

  // Re-measure sizeBox after layout resize and adjust scroll so canvasFocus stays under anchorClient
  const boxRectAfter = sizeBox.getBoundingClientRect();
  const desiredBoxLeft = anchorClientX - canvasFocusX * canvasZoom;
  const desiredBoxTop = anchorClientY - canvasFocusY * canvasZoom;

  scrollEl.scrollLeft += boxRectAfter.left - desiredBoxLeft;
  scrollEl.scrollTop += boxRectAfter.top - desiredBoxTop;
}

function stepCanvasZoom(direction) {
  let target = canvasZoom;
  if (direction > 0) {
    target = ZOOM_STEPS.find((z) => z > canvasZoom + 0.01) ?? ZOOM_MAX;
  } else {
    for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
      if (ZOOM_STEPS[i] < canvasZoom - 0.01) {
        target = ZOOM_STEPS[i];
        break;
      }
    }
    if (target === canvasZoom) target = ZOOM_MIN;
  }
  setCanvasZoom(target, true);
}

function fitCanvasToViewport() {
  const scrollEl = document.getElementById("canvasScroll");
  if (!scrollEl) return;
  const { w, h } = getCanvasDimensions();
  const padX = appMode === "design" ? 96 : 48;
  const padY = appMode === "design" ? 112 : 48;
  const availW = Math.max(320, scrollEl.clientWidth - padX);
  const availH = Math.max(240, scrollEl.clientHeight - padY);
  const fit = Math.min(1.25, availW / w, availH / h);
  canvasZoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.floor(fit * 100) / 100));
  syncCanvasZoomLayout();

  // Center scroll neatly
  requestAnimationFrame(() => {
    scrollEl.scrollLeft = Math.max(0, (scrollEl.scrollWidth - scrollEl.clientWidth) / 2);
    scrollEl.scrollTop = Math.max(0, (scrollEl.scrollHeight - scrollEl.clientHeight) / 2);
  });
}

function fitCanvasIfNeededOnBoot() {
  const scrollEl = document.getElementById("canvasScroll");
  if (!scrollEl) return;
  const { w, h } = getCanvasDimensions();
  if (scrollEl.clientWidth < w + 40 || scrollEl.clientHeight < h + 40) {
    fitCanvasToViewport();
  } else {
    syncCanvasZoomLayout();
  }
}

function setupZoomAndPanEvents() {
  const viewport = document.getElementById("main");
  const scrollEl = document.getElementById("canvasScroll");
  if (!viewport || !scrollEl) return;

  // 1. Global Ctrl + Wheel / Trackpad Pinch Zoom-to-Cursor (Anywhere in window so browser never zooms top header!)
  window.addEventListener(
    "wheel",
    (ev) => {
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        const factor = ev.deltaY < 0 ? 1.1 : 1 / 1.1;
        setCanvasZoom(canvasZoom * factor, false, ev.clientX, ev.clientY);
      }
    },
    { passive: false }
  );

  // 2. Keyboard Shortcuts: Zoom (Ctrl +/-/0), Space-Pan, Esc, Arrow Nudge, Delete
  window.addEventListener("keydown", (ev) => {
    const tag = document.activeElement?.tagName;
    const isTyping = tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA";

    if ((ev.ctrlKey || ev.metaKey) && !isTyping) {
      if (ev.key === "=" || ev.key === "+") {
        ev.preventDefault();
        stepCanvasZoom(1);
        return;
      }
      if (ev.key === "-") {
        ev.preventDefault();
        stepCanvasZoom(-1);
        return;
      }
      if (ev.key === "0") {
        ev.preventDefault();
        setCanvasZoom(1.0, true);
        return;
      }
    }

    if (ev.code === "Space" && !isTyping) {
      isSpaceHeld = true;
      scrollEl.classList.add("is-panning-ready");
      ev.preventDefault();
      return;
    }

    if (ev.key === "Escape") {
      closeHeaderMenu();
      closeCanvasOptsPopover();
      document.querySelectorAll(".drawer-backdrop.open").forEach((d) => d.classList.remove("open"));
      if (selectedWidgetId) {
        clearWidgetSelection();
      }
      return;
    }

    if (appMode === "design" && selectedWidgetId && !isTyping) {
      const w = projectData?.widgets?.find((item) => item.id === selectedWidgetId);
      if (!w) return;
      const step = ev.shiftKey ? 10 : 1;
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        w.y = Math.max(0, w.y - step);
        renderAllWidgets();
        updateInspectorPositionFields(w);
      } else if (ev.key === "ArrowDown") {
        ev.preventDefault();
        w.y += step;
        renderAllWidgets();
        updateInspectorPositionFields(w);
      } else if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        w.x = Math.max(0, w.x - step);
        renderAllWidgets();
        updateInspectorPositionFields(w);
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault();
        w.x += step;
        renderAllWidgets();
        updateInspectorPositionFields(w);
      } else if (ev.key === "Delete" || ev.key === "Backspace") {
        ev.preventDefault();
        deleteSelectedWidget();
      }
    }
  });

  window.addEventListener("keyup", (ev) => {
    if (ev.code === "Space") {
      isSpaceHeld = false;
      scrollEl.classList.remove("is-panning-ready", "is-panning");
      panState = null;
    }
  });

  // 3. Space + Drag or Middle-Mouse Pan + Empty Canvas Deselect
  scrollEl.addEventListener("mousedown", (ev) => {
    if (isSpaceHeld || ev.button === 1) {
      ev.preventDefault();
      panState = {
        startX: ev.clientX,
        startY: ev.clientY,
        origLeft: scrollEl.scrollLeft,
        origTop: scrollEl.scrollTop,
      };
      scrollEl.classList.add("is-panning");
      return;
    }

    // Clicking empty sheet in Design mode clears selection & hides inspector
    if (ev.button === 0 && !ev.target.closest(".hmi-widget")) {
      closeCanvasOptsPopover();
      if (selectedWidgetId) {
        clearWidgetSelection();
      }
    }
  });

  window.addEventListener("mousemove", (ev) => {
    if (!panState) return;
    scrollEl.scrollLeft = panState.origLeft - (ev.clientX - panState.startX);
    scrollEl.scrollTop = panState.origTop - (ev.clientY - panState.startY);
  });

  window.addEventListener("mouseup", () => {
    if (panState) {
      panState = null;
      scrollEl.classList.remove("is-panning");
    }
  });
}

/* =========================================================================
   MODE SWITCHING, FLOATING DOCK & CONTEXTUAL INSPECTOR POPOVER
   ========================================================================= */
function toggleBottomDock() {
  const dock = document.getElementById("ioDock");
  const btn = document.getElementById("btnToggleDock");
  if (!dock) return;
  const nextVisible = dock.classList.contains("collapsed");
  dock.classList.toggle("collapsed", !nextVisible);
  if (btn) btn.classList.toggle("active", nextVisible);
}

function toggleHeaderMenu(ev) {
  ev?.stopPropagation();
  const pop = document.getElementById("headerMenuPopover");
  const btn = document.getElementById("btnHeaderMenu");
  if (!pop || !btn) return;
  const willOpen = pop.hidden;
  closeCanvasOptsPopover();
  pop.hidden = !willOpen;
  btn.setAttribute("aria-expanded", String(willOpen));
}

function closeHeaderMenu() {
  const pop = document.getElementById("headerMenuPopover");
  const btn = document.getElementById("btnHeaderMenu");
  if (pop) pop.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

window.addEventListener("mousedown", (ev) => {
  if (!ev.target.closest(".header-menu-anchor")) {
    closeHeaderMenu();
  }
});

function toggleCanvasOptsPopover(ev) {
  ev?.stopPropagation();
  closeHeaderMenu();
  const pop = document.getElementById("canvasOptsPopover");
  const btn = document.getElementById("btnCanvasOpts");
  if (!pop || !btn) return;
  const willOpen = pop.hidden;
  pop.hidden = !willOpen;
  btn.setAttribute("aria-expanded", String(willOpen));
}

function closeCanvasOptsPopover() {
  const pop = document.getElementById("canvasOptsPopover");
  const btn = document.getElementById("btnCanvasOpts");
  if (pop) pop.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function clearWidgetSelection() {
  selectedWidgetId = null;
  highlightSelectedWidget();
  renderPropertyInspector();
}

function setAppMode(mode) {
  if (mode === "design" && window.HMI_AUTH?.role !== "admin") {
    return;
  }
  appMode = mode;
  const viewportEl = document.getElementById("main");
  const canvasEl = document.getElementById("hmiCanvas");
  const btnRun = document.getElementById("btnModeRun");
  const btnDesign = document.getElementById("btnModeDesign");
  const banner = document.getElementById("modeBannerText");
  const toolDock = document.getElementById("floatingToolDock");

  if (mode === "design") {
    viewportEl?.classList.add("design-active");
    canvasEl.classList.remove("run-mode");
    canvasEl.classList.add("design-mode");
    btnRun?.classList.remove("active");
    btnDesign?.classList.add("active");
    if (banner) banner.textContent = "Mode desain aktif";
    if (toolDock) toolDock.hidden = false;
  } else {
    viewportEl?.classList.remove("design-active");
    canvasEl.classList.remove("design-mode");
    canvasEl.classList.add("run-mode");
    btnDesign?.classList.remove("active");
    btnRun?.classList.add("active");
    if (banner) banner.textContent = "Mode operasi konsol HMI";
    if (toolDock) toolDock.hidden = true;
    closeCanvasOptsPopover();
    selectedWidgetId = null;
  }
  syncCanvasZoomLayout();
  renderAllWidgets();
  renderPropertyInspector();
}

function setupInspectorDrag() {
  const handle = document.getElementById("inspectorDragHandle");
  const popover = document.getElementById("inspectorPopover");
  const viewport = document.getElementById("main");
  if (!handle || !popover || !viewport) return;

  handle.addEventListener("mousedown", (ev) => {
    if (ev.target.closest("button")) return;
    ev.preventDefault();
    const popRect = popover.getBoundingClientRect();
    const vpRect = viewport.getBoundingClientRect();
    inspectorDragState = {
      startX: ev.clientX,
      startY: ev.clientY,
      origLeft: popRect.left - vpRect.left,
      origTop: popRect.top - vpRect.top,
    };
  });

  window.addEventListener("mousemove", (ev) => {
    if (!inspectorDragState) return;
    const vpRect = viewport.getBoundingClientRect();
    const maxLeft = Math.max(12, vpRect.width - popover.offsetWidth - 12);
    const maxTop = Math.max(12, vpRect.height - 80);
    const left = Math.min(maxLeft, Math.max(12, inspectorDragState.origLeft + (ev.clientX - inspectorDragState.startX)));
    const top = Math.min(maxTop, Math.max(12, inspectorDragState.origTop + (ev.clientY - inspectorDragState.startY)));
    inspectorCustomPos = { left, top };
    popover.classList.remove("dock-left");
    popover.style.right = "auto";
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  });

  window.addEventListener("mouseup", () => {
    inspectorDragState = null;
  });
}

function positionInspectorNearOrOppositeWidget(widgetId) {
  const popover = document.getElementById("inspectorPopover");
  const viewport = document.getElementById("main");
  if (!popover || !viewport) return;

  if (inspectorCustomPos) {
    popover.style.right = "auto";
    popover.style.left = `${inspectorCustomPos.left}px`;
    popover.style.top = `${inspectorCustomPos.top}px`;
    return;
  }

  popover.style.left = "";
  popover.style.right = "";
  popover.style.top = "";

  const el = document.querySelector(`.hmi-widget[data-id="${widgetId}"]`);
  if (!el) return;
  const elRect = el.getBoundingClientRect();
  const vpRect = viewport.getBoundingClientRect();
  const widgetCenterX = elRect.left + elRect.width / 2 - vpRect.left;

  // Automatically dock on the LEFT when editing a widget on the right half so it NEVER blocks what you edit!
  popover.classList.toggle("dock-left", widgetCenterX > vpRect.width * 0.54);
}

/* =========================================================================
   PLC POLLING & MEMORY READ/WRITE
   ========================================================================= */
function collectWatchedAddresses() {
  const set = new Set([
    "100.00", "100.01", "100.02", "100.03", "100.04", "100.05", "100.06", "100.07",
    "W0.00", "W0.01", "W0.02", "W0.03", "W0.04", "D0", "D1"
  ]);
  if (projectData && projectData.widgets) {
    for (const w of projectData.widgets) {
      if (w.address) set.add(w.address);
      if (w.addrRed) set.add(w.addrRed);
      if (w.addrYellow) set.add(w.addrYellow);
      if (w.addrGreen) set.add(w.addrGreen);
      if (w.addrTimer) set.add(w.addrTimer);
    }
  }
  return Array.from(set);
}

function startPlcPolling() {
  setInterval(async () => {
    try {
      const addresses = collectWatchedAddresses();
      const res = await fetch("/api/plc/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ addresses }),
      });
      if (res.ok) {
        plcState = await res.json();
        updateLiveWidgetsState();
        updateSidebarIoTables();
        updateHeaderStatus();
      }
    } catch (_) {
      // ignore transient errors
    }
  }, 120);
}

function getPlcBit(addr) {
  if (!addr) return false;
  if (addr in (plcState.values || {})) return Boolean(plcState.values[addr]);
  if (addr in (plcState.cio100 || {})) return Boolean(plcState.cio100[addr]);
  if (addr in (plcState.w0 || {})) return Boolean(plcState.w0[addr]);
  return false;
}

function getPlcWord(addr) {
  if (!addr) return 0;
  if (addr in (plcState.values || {})) return Number(plcState.values[addr]) || 0;
  if (addr in (plcState.d_words || {})) return Number(plcState.d_words[addr]) || 0;
  return 0;
}

async function writePlcBit(address, value) {
  if (!address) return;
  try {
    await fetch("/api/plc/write_bit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address, value: Boolean(value) }),
    });
  } catch (e) {
    console.error("Failed writing bit", e);
  }
}

/* =========================================================================
   RENDER CUSTOMIZABLE HMI WIDGETS
   ========================================================================= */
function renderAllWidgets() {
  const container = document.getElementById("widgetsLayer");
  if (!container) return;
  container.innerHTML = "";
  if (!projectData || !projectData.widgets) return;

  for (const w of projectData.widgets) {
    const el = document.createElement("div");
    el.className = "hmi-widget" + (w.id === selectedWidgetId ? " selected" : "");
    el.dataset.id = w.id;
    el.style.left = `${w.x}px`;
    el.style.top = `${w.y}px`;
    el.style.width = `${w.width}px`;
    el.style.height = `${w.height}px`;

    const addrTag = document.createElement("div");
    addrTag.className = "addr-tag";
    if (w.type === "traffic_light") {
      addrTag.textContent = `R:${w.addrRed} Y:${w.addrYellow} G:${w.addrGreen}`;
    } else if (w.address) {
      addrTag.textContent = `${w.address}`;
    } else {
      addrTag.textContent = w.label || w.type;
    }
    el.appendChild(addrTag);

    if (w.type === "traffic_light") {
      const isHoriz = w.orientation === "horizontal";
      const box = document.createElement("div");
      box.className = "tl-box" + (isHoriz ? " horizontal" : "");
      // Map legacy dark housing colors cleanly to Charcoal #343A40 unless customized
      const housing = (!w.housingColor || w.housingColor === "#0B0D10") ? "#343A40" : w.housingColor;
      box.style.background = housing;
      box.style.borderColor = "#212529";

      const hdr = document.createElement("div");
      hdr.className = "tl-header";
      hdr.textContent = w.label || "Simpang";
      box.appendChild(hdr);

      const lampsWrap = document.createElement("div");
      lampsWrap.className = "tl-lamps";

      const bulbR = document.createElement("div");
      bulbR.className = "tl-bulb bulb-r";
      const bulbY = document.createElement("div");
      bulbY.className = "tl-bulb bulb-y";
      const bulbG = document.createElement("div");
      bulbG.className = "tl-bulb bulb-g";

      lampsWrap.appendChild(bulbR);
      lampsWrap.appendChild(bulbY);
      lampsWrap.appendChild(bulbG);
      box.appendChild(lampsWrap);

      if (w.showTimer !== false && String(w.addrTimer ?? "D0").trim() !== "") {
        const tBadge = document.createElement("div");
        tBadge.className = "tl-timer-badge";
        tBadge.textContent = "00";
        box.appendChild(tBadge);
      }

      el.appendChild(box);
    } else if (w.type === "button") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "hmi-btn";
      btn.style.borderRadius = w.shape === "pill" ? "999px" : w.shape === "square" ? "4px" : "8px";
      btn.innerHTML = `
        <span class="btn-main-lbl">${w.label || "Tombol"}</span>
        <span class="btn-sub">${w.address || "W0.00"} · ${w.actionType || "momentary"}</span>
      `;

      btn.addEventListener("mousedown", (ev) => {
        if (appMode !== "run" || isSpaceHeld) return;
        ev.stopPropagation();
        const act = w.actionType || "momentary";
        if (act === "momentary" || act === "set") {
          writePlcBit(w.address, true);
        } else if (act === "reset") {
          writePlcBit(w.address, false);
        } else if (act === "alternate") {
          const cur = getPlcBit(w.address);
          writePlcBit(w.address, !cur);
        }
      });

      const releaseMomentary = () => {
        if (appMode !== "run") return;
        if ((w.actionType || "momentary") === "momentary") {
          writePlcBit(w.address, false);
        }
      };
      btn.addEventListener("mouseup", releaseMomentary);
      btn.addEventListener("mouseleave", releaseMomentary);

      el.appendChild(btn);
    } else if (w.type === "bit_lamp") {
      const box = document.createElement("div");
      box.className = "hmi-bit-lamp";
      const lens = document.createElement("div");
      lens.className = "lamp-lens " + (w.shape || "circle");
      const cap = document.createElement("div");
      cap.className = "lamp-caption";
      cap.innerHTML = `${w.label || "Indikator"} <span class="lamp-caption-addr">${w.address || ""}</span>`;
      box.appendChild(lens);
      box.appendChild(cap);
      el.appendChild(box);
    } else if (w.type === "numeric_display") {
      const box = document.createElement("div");
      box.className = "hmi-num-box";
      if (w.bgColor && w.bgColor !== "#0B0D10" && w.bgColor !== "transparent" && w.bgColor !== "#EEF1F4") {
        box.style.background = w.bgColor;
      }
      const digitColor = (!w.colorText || w.colorText === "#68B5F3") ? "#1F2E4A" : w.colorText;
      box.innerHTML = `
        <div class="num-title">${w.label || "Timer"}</div>
        <div class="num-readout-row">
          <div class="num-digits" style="color:${digitColor}">00</div>
          <div class="num-footer">${w.address || "D0"} (${w.unit || "s"})</div>
        </div>
      `;
      el.appendChild(box);
    } else if (w.type === "panel_box") {
      const box = document.createElement("div");
      box.className = "hmi-panel-box";
      const hdrColor = (!w.textColor || w.textColor === "#E8ECF2") ? "#343A40" : w.textColor;
      box.innerHTML = `
        <div class="panel-box-header" style="color:${hdrColor}">${w.label || "Kelompok Kontrol"}</div>
      `;
      el.appendChild(box);
    }

    const rh = document.createElement("div");
    rh.className = "resize-handle";
    rh.dataset.resizeId = w.id;
    el.appendChild(rh);

    el.addEventListener("mousedown", (ev) => {
      if (isSpaceHeld || ev.button === 1) return;
      if (appMode !== "design") return;

      ev.stopPropagation();
      if (ev.target.dataset.resizeId) {
        selectedWidgetId = w.id;
        highlightSelectedWidget();
        renderPropertyInspector();
        startResizeWidget(ev, w);
        return;
      }
      selectedWidgetId = w.id;
      highlightSelectedWidget();
      renderPropertyInspector();
      startDragWidget(ev, w);
    });

    container.appendChild(el);
  }

  updateLiveWidgetsState();
}

function highlightSelectedWidget() {
  document.querySelectorAll(".hmi-widget").forEach((el) => {
    el.classList.toggle("selected", el.dataset.id === selectedWidgetId);
  });
}

function normalizeButtonColors(w, isOn) {
  // Upgrade legacy dark-console button colors cleanly to ISA-101 + Legal Eminence unless user picked custom colors
  const legacyDarkOff = new Set(["#1E222A", "#181B20", "#334155"]);
  let offBg = w.colorOff || "#EEF1F4";
  if (legacyDarkOff.has(offBg.toUpperCase())) offBg = "#EEF1F4";
  if (offBg.toUpperCase() === "#E5A922") offBg = "#1F2E4A"; // Primary Start button -> Legal Eminence Deep Navy!

  let onBg = w.colorOn || "#1F2E4A";
  if (onBg.toUpperCase() === "#68B5F3" || onBg.toUpperCase() === "#F6C445") onBg = "#2A3D61";

  const bg = isOn ? onBg : offBg;
  const darkFills = new Set(["#1F2E4A", "#2A3D61", "#162238", "#343A40", "#DC2626", "#EF4444", "#16A34A"]);
  const textColor = darkFills.has(bg.toUpperCase()) ? "#F8F9FA" : "#343A40";
  const borderColor = darkFills.has(bg.toUpperCase()) ? bg : "#CED4DA";
  return { bg, textColor, borderColor };
}

function updateLiveWidgetsState() {
  if (!projectData || !projectData.widgets) return;

  for (const w of projectData.widgets) {
    const el = document.querySelector(`.hmi-widget[data-id="${w.id}"]`);
    if (!el) continue;

    if (w.type === "traffic_light") {
      const rOn = getPlcBit(w.addrRed);
      const yOn = getPlcBit(w.addrYellow);
      const gOn = getPlcBit(w.addrGreen);

      const bulbR = el.querySelector(".bulb-r");
      const bulbY = el.querySelector(".bulb-y");
      const bulbG = el.querySelector(".bulb-g");

      const cRed = w.colorRed || "#DC2626";
      const cYel = w.colorYellow || "#F59E0B";
      const cGrn = w.colorGreen || "#22C55E";

      if (bulbR) {
        bulbR.classList.toggle("is-on", rOn);
        bulbR.style.background = rOn ? cRed : "#25292E";
        bulbR.style.boxShadow = rOn ? `0 0 14px ${cRed}` : "none";
        bulbR.style.borderColor = rOn ? "#F8F9FA" : "rgba(255,255,255,0.14)";
      }
      if (bulbY) {
        bulbY.classList.toggle("is-on", yOn);
        bulbY.style.background = yOn ? cYel : "#25292E";
        bulbY.style.boxShadow = yOn ? `0 0 14px ${cYel}` : "none";
        bulbY.style.borderColor = yOn ? "#F8F9FA" : "rgba(255,255,255,0.14)";
      }
      if (bulbG) {
        bulbG.classList.toggle("is-on", gOn);
        bulbG.style.background = gOn ? cGrn : "#25292E";
        bulbG.style.boxShadow = gOn ? `0 0 14px ${cGrn}` : "none";
        bulbG.style.borderColor = gOn ? "#F8F9FA" : "rgba(255,255,255,0.14)";
      }

      const tBadge = el.querySelector(".tl-timer-badge");
      if (tBadge && w.addrTimer) {
        const val = getPlcWord(w.addrTimer);
        tBadge.textContent = String(val).padStart(2, "0");
        tBadge.style.color = gOn ? "#86EFAC" : yOn ? "#FDE68A" : rOn ? "#FCA5A5" : "#F8F9FA";
      }
    } else if (w.type === "button") {
      const isOn = getPlcBit(w.address);
      const btn = el.querySelector(".hmi-btn");
      const mainLbl = el.querySelector(".btn-main-lbl");
      if (btn) {
        const { bg, textColor, borderColor } = normalizeButtonColors(w, isOn);
        btn.style.background = bg;
        btn.style.color = textColor;
        btn.style.borderColor = borderColor;
        btn.classList.toggle("active-state", isOn);
      }
      if (mainLbl) {
        mainLbl.textContent = isOn && w.labelOn ? w.labelOn : w.label;
      }
    } else if (w.type === "bit_lamp") {
      const isOn = getPlcBit(w.address);
      const lens = el.querySelector(".lamp-lens");
      if (lens) {
        const cOn = w.colorOn || "#16A34A";
        const legacyOff = (!w.colorOff || w.colorOff === "#181B20" || w.colorOff === "#12151A") ? "#CED4DA" : w.colorOff;
        lens.classList.toggle("is-on", isOn);
        lens.style.background = isOn ? cOn : legacyOff;
        lens.style.boxShadow = isOn ? `0 0 10px ${cOn}` : "none";
        lens.style.borderColor = isOn ? cOn : "#ADB5BD";
      }
    } else if (w.type === "numeric_display") {
      const val = getPlcWord(w.address);
      const dig = el.querySelector(".num-digits");
      if (dig) {
        dig.textContent = String(val).padStart(2, "0");
      }
    }
  }
}

/* =========================================================================
   ZOOM-COMPENSATED DRAG & RESIZE IN DESIGN MODE
   ========================================================================= */
function setupCanvasEvents() {
  window.addEventListener("mousemove", (ev) => {
    if (!dragState) return;
    const snap = document.getElementById("chkSnapGrid")?.checked ? 10 : 1;
    // Divide screen pixel delta by canvasZoom so 50% or 250% zoom tracks mouse 1:1!
    const dx = (ev.clientX - dragState.startX) / canvasZoom;
    const dy = (ev.clientY - dragState.startY) / canvasZoom;
    const w = dragState.widget;

    if (dragState.mode === "move") {
      w.x = Math.max(0, Math.round((dragState.origX + dx) / snap) * snap);
      w.y = Math.max(0, Math.round((dragState.origY + dy) / snap) * snap);
    } else if (dragState.mode === "resize") {
      w.width = Math.max(40, Math.round((dragState.origW + dx) / snap) * snap);
      w.height = Math.max(36, Math.round((dragState.origH + dy) / snap) * snap);
    }

    const el = document.querySelector(`.hmi-widget[data-id="${w.id}"]`);
    if (el) {
      el.style.left = `${w.x}px`;
      el.style.top = `${w.y}px`;
      el.style.width = `${w.width}px`;
      el.style.height = `${w.height}px`;
    }
    updateInspectorPositionFields(w);
  });

  window.addEventListener("mouseup", () => {
    if (dragState) {
      const wid = dragState.widget?.id;
      dragState = null;
      if (wid) positionInspectorNearOrOppositeWidget(wid);
    }
  });
}

function startDragWidget(ev, widget) {
  dragState = {
    mode: "move",
    widget,
    startX: ev.clientX,
    startY: ev.clientY,
    origX: widget.x,
    origY: widget.y,
  };
}

function startResizeWidget(ev, widget) {
  dragState = {
    mode: "resize",
    widget,
    startX: ev.clientX,
    startY: ev.clientY,
    origW: widget.width,
    origH: widget.height,
  };
}

function updateInspectorPositionFields(w) {
  const inpX = document.getElementById("propX");
  const inpY = document.getElementById("propY");
  const inpW = document.getElementById("propW");
  const inpH = document.getElementById("propH");
  if (inpX) inpX.value = w.x;
  if (inpY) inpY.value = w.y;
  if (inpW) inpW.value = w.width;
  if (inpH) inpH.value = w.height;
}

/* =========================================================================
   ON-DEMAND CONTEXTUAL PROPERTY INSPECTOR POPOVER
   ========================================================================= */
function findSharedAddressWidgets(targetWidget) {
  if (!projectData || !projectData.widgets) return [];
  const myAddrs = new Set();
  if (targetWidget.type === "traffic_light") {
    if (targetWidget.addrRed) myAddrs.add(targetWidget.addrRed.toUpperCase());
    if (targetWidget.addrYellow) myAddrs.add(targetWidget.addrYellow.toUpperCase());
    if (targetWidget.addrGreen) myAddrs.add(targetWidget.addrGreen.toUpperCase());
  } else if (targetWidget.address) {
    myAddrs.add(targetWidget.address.toUpperCase());
  }
  if (myAddrs.size === 0) return [];

  const matches = [];
  for (const other of projectData.widgets) {
    if (other.id === targetWidget.id) continue;
    const otherAddrs = [other.address, other.addrRed, other.addrYellow, other.addrGreen]
      .filter(Boolean)
      .map((a) => a.toUpperCase());
    const common = otherAddrs.filter((a) => myAddrs.has(a));
    if (common.length > 0) {
      matches.push(`${other.label} (${common.join(", ")})`);
    }
  }
  return matches;
}

function renderPropertyInspector() {
  const popoverEl = document.getElementById("inspectorPopover");
  const contentEl = document.getElementById("inspectorContent");
  const titleEl = document.getElementById("inspectorWidgetTitle");
  if (!popoverEl || !contentEl) return;

  const w = appMode === "design"
    ? projectData?.widgets?.find((item) => item.id === selectedWidgetId)
    : null;

  if (!w) {
    popoverEl.hidden = true;
    return;
  }

  popoverEl.hidden = false;
  if (titleEl) {
    titleEl.textContent = w.label || "Properti Komponen";
  }
  requestAnimationFrame(() => positionInspectorNearOrOppositeWidget(w.id));

  const sharedPeers = findSharedAddressWidgets(w);
  const sharedHtml =
    sharedPeers.length > 0
      ? `<div class="insp-shared-note">
          <span class="insp-shared-dot" aria-hidden="true"></span>
          <span>Paralel: ${sharedPeers.join(", ")}</span>
        </div>`
      : "";

  let typeSpecificHtml = "";

  if (w.type === "traffic_light") {
    typeSpecificHtml = `
      <div class="insp-row">
        <label for="inspOrient">Orientasi</label>
        <div class="insp-row-right">
          <select id="inspOrient" class="insp-inline-select" onchange="updateWidgetProp('orientation', this.value, true)">
            <option value="vertical" ${w.orientation === "vertical" ? "selected" : ""}>Vertikal (U/S)</option>
            <option value="horizontal" ${w.orientation === "horizontal" ? "selected" : ""}>Horizontal (T/B)</option>
          </select>
        </div>
      </div>
      <div class="insp-row">
        <label for="inspAddrR">Merah</label>
        <div class="insp-row-right">
          <input id="inspAddrR" class="insp-inline-input insp-addr" value="${w.addrRed || ""}" oninput="updateWidgetProp('addrRed', this.value, true)" />
          <input type="color" class="color-dot-input" aria-label="Warna lampu merah" value="${w.colorRed || "#DC2626"}" oninput="updateWidgetProp('colorRed', this.value, false)" />
        </div>
      </div>
      <div class="insp-row">
        <label for="inspAddrY">Kuning</label>
        <div class="insp-row-right">
          <input id="inspAddrY" class="insp-inline-input insp-addr" value="${w.addrYellow || ""}" oninput="updateWidgetProp('addrYellow', this.value, true)" />
          <input type="color" class="color-dot-input" aria-label="Warna lampu kuning" value="${w.colorYellow || "#F59E0B"}" oninput="updateWidgetProp('colorYellow', this.value, false)" />
        </div>
      </div>
      <div class="insp-row">
        <label for="inspAddrG">Hijau</label>
        <div class="insp-row-right">
          <input id="inspAddrG" class="insp-inline-input insp-addr" value="${w.addrGreen || ""}" oninput="updateWidgetProp('addrGreen', this.value, true)" />
          <input type="color" class="color-dot-input" aria-label="Warna lampu hijau" value="${w.colorGreen || "#22C55E"}" oninput="updateWidgetProp('colorGreen', this.value, false)" />
        </div>
      </div>
      <div class="insp-row">
        <label for="inspShowTimer">Angka Timer</label>
        <div class="insp-row-right">
          ${w.showTimer !== false ? `<input id="inspAddrT" class="insp-inline-input insp-addr" placeholder="D0" value="${w.addrTimer ?? "D0"}" oninput="updateWidgetProp('addrTimer', this.value, true)" />` : `<span style="font-size:var(--text-2xs);color:var(--color-muted);">Nonaktif</span>`}
          <input id="inspShowTimer" type="checkbox" style="accent-color:var(--color-accent);width:16px;height:16px;cursor:pointer;" ${w.showTimer !== false ? "checked" : ""} onchange="toggleTrafficTimer(this.checked)" title="Tampilkan atau sembunyikan angka hitung mundur pada lampu" />
        </div>
      </div>
      <div class="insp-row">
        <label>Warna Bodi</label>
        <div class="insp-row-right">
          <input type="color" class="color-dot-input" aria-label="Warna bodi lampu" value="${(!w.housingColor || w.housingColor === "#0B0D10") ? "#343A40" : w.housingColor}" oninput="updateWidgetProp('housingColor', this.value, true)" />
        </div>
      </div>
      <div class="insp-preset-bar">
        <span class="insp-preset-label">Preset pin</span>
        <div class="insp-preset-links">
          <button type="button" class="insp-link-btn" onclick="applyPresetPair('NS')">U/S (100.00–02)</button>
          <button type="button" class="insp-link-btn" onclick="applyPresetPair('EW')">T/B (100.03–05)</button>
        </div>
      </div>
    `;
  } else if (w.type === "button") {
    typeSpecificHtml = `
      <div class="insp-row">
        <label for="inspBtnAddr">Alamat Bit</label>
        <div class="insp-row-right">
          <input id="inspBtnAddr" class="insp-inline-input insp-addr" value="${w.address || "W0.00"}" oninput="updateWidgetProp('address', this.value, true)" />
        </div>
      </div>
      <div class="insp-row">
        <label for="inspBtnAct">Tipe Aksi</label>
        <div class="insp-row-right">
          <select id="inspBtnAct" class="insp-inline-select" onchange="updateWidgetProp('actionType', this.value, true)">
            <option value="momentary" ${w.actionType === "momentary" ? "selected" : ""}>Momentary</option>
            <option value="alternate" ${w.actionType === "alternate" ? "selected" : ""}>Toggle</option>
            <option value="set" ${w.actionType === "set" ? "selected" : ""}>Set (1)</option>
            <option value="reset" ${w.actionType === "reset" ? "selected" : ""}>Reset (0)</option>
          </select>
        </div>
      </div>
      <div class="insp-row">
        <label for="inspBtnLblOn">Teks Aktif</label>
        <div class="insp-row-right">
          <input id="inspBtnLblOn" class="insp-inline-input" value="${w.labelOn || ""}" oninput="updateWidgetProp('labelOn', this.value, false)" />
        </div>
      </div>
      <div class="insp-row">
        <label>Warna OFF / ON</label>
        <div class="insp-row-right">
          <input type="color" class="color-dot-input" aria-label="Warna tombol saat OFF" value="${w.colorOff === "#E5A922" ? "#1F2E4A" : (w.colorOff || "#EEF1F4")}" oninput="updateWidgetProp('colorOff', this.value, false)" />
          <input type="color" class="color-dot-input" aria-label="Warna tombol saat ON" value="${w.colorOn || "#1F2E4A"}" oninput="updateWidgetProp('colorOn', this.value, false)" />
        </div>
      </div>
    `;
  } else if (w.type === "bit_lamp") {
    typeSpecificHtml = `
      <div class="insp-row">
        <label for="inspLampAddr">Alamat Bit</label>
        <div class="insp-row-right">
          <input id="inspLampAddr" class="insp-inline-input insp-addr" value="${w.address || "100.00"}" oninput="updateWidgetProp('address', this.value, true)" />
        </div>
      </div>
      <div class="insp-row">
        <label for="inspLampShape">Bentuk Lensa</label>
        <div class="insp-row-right">
          <select id="inspLampShape" class="insp-inline-select" onchange="updateWidgetProp('shape', this.value, true)">
            <option value="circle" ${w.shape === "circle" ? "selected" : ""}>Bulat</option>
            <option value="pill" ${w.shape === "pill" ? "selected" : ""}>Bar Vertikal</option>
            <option value="square" ${w.shape === "square" ? "selected" : ""}>Kotak</option>
          </select>
        </div>
      </div>
      <div class="insp-row">
        <label>Warna ON / OFF</label>
        <div class="insp-row-right">
          <input type="color" class="color-dot-input" aria-label="Warna indikator ON" value="${w.colorOn || "#16A34A"}" oninput="updateWidgetProp('colorOn', this.value, false)" />
          <input type="color" class="color-dot-input" aria-label="Warna indikator OFF" value="${w.colorOff || "#CED4DA"}" oninput="updateWidgetProp('colorOff', this.value, false)" />
        </div>
      </div>
    `;
  } else if (w.type === "numeric_display") {
    typeSpecificHtml = `
      <div class="insp-row">
        <label for="inspNumAddr">Alamat Word</label>
        <div class="insp-row-right">
          <input id="inspNumAddr" class="insp-inline-input insp-addr" value="${w.address || "D0"}" oninput="updateWidgetProp('address', this.value, true)" />
        </div>
      </div>
      <div class="insp-row">
        <label for="inspNumUnit">Satuan &amp; Warna</label>
        <div class="insp-row-right">
          <input id="inspNumUnit" class="insp-inline-input" value="${w.unit || "s"}" oninput="updateWidgetProp('unit', this.value, true)" />
          <input type="color" class="color-dot-input" aria-label="Warna angka" value="${(!w.colorText || w.colorText === "#68B5F3") ? "#1F2E4A" : w.colorText}" oninput="updateWidgetProp('colorText', this.value, true)" />
        </div>
      </div>
    `;
  } else if (w.type === "panel_box") {
    typeSpecificHtml = `
      <div class="insp-row">
        <label>Warna Judul</label>
        <div class="insp-row-right">
          <input type="color" class="color-dot-input" aria-label="Warna teks judul" value="${(!w.textColor || w.textColor === "#E8ECF2") ? "#343A40" : w.textColor}" oninput="updateWidgetProp('textColor', this.value, true)" />
        </div>
      </div>
    `;
  }

  contentEl.innerHTML = `
    ${sharedHtml}
    <div class="insp-geom-grid" role="group" aria-label="Koordinat dan ukuran komponen">
      <div class="insp-geom-cell">
        <label for="propX">X</label>
        <input id="propX" type="number" value="${w.x}" oninput="updateWidgetProp('x', Number(this.value), true)" />
      </div>
      <div class="insp-geom-cell">
        <label for="propY">Y</label>
        <input id="propY" type="number" value="${w.y}" oninput="updateWidgetProp('y', Number(this.value), true)" />
      </div>
      <div class="insp-geom-cell">
        <label for="propW">W</label>
        <input id="propW" type="number" value="${w.width}" oninput="updateWidgetProp('width', Number(this.value), true)" />
      </div>
      <div class="insp-geom-cell">
        <label for="propH">H</label>
        <input id="propH" type="number" value="${w.height}" oninput="updateWidgetProp('height', Number(this.value), true)" />
      </div>
    </div>
    <div class="insp-row">
      <label for="inspLabel">Label</label>
      <div class="insp-row-right">
        <input id="inspLabel" class="insp-inline-input" value="${w.label || ""}" oninput="updateWidgetProp('label', this.value, true)" />
      </div>
    </div>
    ${typeSpecificHtml}
    <div class="inspector-actions">
      <button type="button" class="insp-link-btn" onclick="duplicateSelectedWidget()">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
        </svg>
        <span>Duplikat</span>
      </button>
      <button type="button" class="insp-link-btn insp-link-btn--danger" onclick="deleteSelectedWidget()">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
        </svg>
        <span>Hapus</span>
      </button>
    </div>
  `;
}

function updateWidgetProp(key, val, fullRerender) {
  const w = projectData?.widgets?.find((item) => item.id === selectedWidgetId);
  if (!w) return;
  w[key] = val;
  if (key === "label") {
    const titleEl = document.getElementById("inspectorWidgetTitle");
    if (titleEl) titleEl.textContent = val || "Properti Komponen";
  }
  if (fullRerender) {
    renderAllWidgets();
  } else {
    updateLiveWidgetsState();
  }
}

function toggleTrafficTimer(enabled) {
  const w = projectData?.widgets?.find((item) => item.id === selectedWidgetId);
  if (!w || w.type !== "traffic_light") return;
  w.showTimer = Boolean(enabled);
  if (w.showTimer && !w.addrTimer) {
    w.addrTimer = "D0";
  }
  renderAllWidgets();
  renderPropertyInspector();
}

function applyPresetPair(pairType) {
  const w = projectData?.widgets?.find((item) => item.id === selectedWidgetId);
  if (!w || w.type !== "traffic_light") return;
  if (pairType === "NS") {
    w.addrRed = "100.00";
    w.addrYellow = "100.01";
    w.addrGreen = "100.02";
    w.addrTimer = "D0";
  } else {
    w.addrRed = "100.03";
    w.addrYellow = "100.04";
    w.addrGreen = "100.05";
    w.addrTimer = "D1";
  }
  renderAllWidgets();
  renderPropertyInspector();
}

function addNewWidget(kind) {
  if (!projectData.widgets) projectData.widgets = [];
  const id = "w_" + Date.now();
  let newW = null;

  if (kind === "traffic_light_v") {
    newW = {
      id,
      type: "traffic_light",
      label: "Simpang V",
      orientation: "vertical",
      x: 360,
      y: 220,
      width: 72,
      height: 172,
      addrRed: "100.00",
      addrYellow: "100.01",
      addrGreen: "100.02",
      addrTimer: "D0",
      showTimer: true,
      housingColor: "#343A40",
      borderColor: "#212529",
      colorRed: "#DC2626",
      colorYellow: "#F59E0B",
      colorGreen: "#22C55E",
    };
  } else if (kind === "traffic_light_h") {
    newW = {
      id,
      type: "traffic_light",
      label: "Simpang H",
      orientation: "horizontal",
      x: 310,
      y: 270,
      width: 172,
      height: 72,
      addrRed: "100.03",
      addrYellow: "100.04",
      addrGreen: "100.05",
      addrTimer: "D1",
      showTimer: true,
      housingColor: "#343A40",
      borderColor: "#212529",
      colorRed: "#DC2626",
      colorYellow: "#F59E0B",
      colorGreen: "#22C55E",
    };
  } else if (kind === "button") {
    newW = {
      id,
      type: "button",
      label: "Tombol Baru",
      labelOn: "Aktif",
      actionType: "momentary",
      address: "W0.05",
      x: 420,
      y: 280,
      width: 150,
      height: 50,
      colorOff: "#EEF1F4",
      colorOn: "#1F2E4A",
      textColor: "#343A40",
      shape: "rounded",
    };
  } else if (kind === "bit_lamp") {
    newW = {
      id,
      type: "bit_lamp",
      label: "Indikator",
      address: "100.06",
      x: 420,
      y: 280,
      width: 160,
      height: 52,
      colorOff: "#CED4DA",
      colorOn: "#16A34A",
      shape: "circle",
    };
  } else if (kind === "numeric_display") {
    newW = {
      id,
      type: "numeric_display",
      label: "Counter",
      address: "D0",
      unit: "s",
      x: 420,
      y: 280,
      width: 132,
      height: 84,
      colorText: "#1F2E4A",
      bgColor: "#EEF1F4",
    };
  } else if (kind === "panel_box") {
    newW = {
      id,
      type: "panel_box",
      label: "Kelompok Baru",
      x: 320,
      y: 200,
      width: 240,
      height: 160,
      bgColor: "transparent",
      borderColor: "#CED4DA",
      textColor: "#343A40",
    };
  }

  if (newW) {
    setAppMode("design");
    projectData.widgets.push(newW);
    selectedWidgetId = newW.id;
    renderAllWidgets();
    renderPropertyInspector();
  }
}

function duplicateSelectedWidget() {
  const w = projectData?.widgets?.find((item) => item.id === selectedWidgetId);
  if (!w) return;
  const copy = JSON.parse(JSON.stringify(w));
  copy.id = "w_" + Date.now();
  copy.x += 20;
  copy.y += 20;
  copy.label = copy.label + " (2)";
  projectData.widgets.push(copy);
  selectedWidgetId = copy.id;
  renderAllWidgets();
  renderPropertyInspector();
}

function deleteSelectedWidget() {
  if (!selectedWidgetId || !projectData?.widgets) return;
  projectData.widgets = projectData.widgets.filter((item) => item.id !== selectedWidgetId);
  selectedWidgetId = null;
  renderAllWidgets();
  renderPropertyInspector();
}

/* =========================================================================
   TERMINAL I/O STRIP & HEADER TELEMETRY
   ========================================================================= */
function updateSidebarIoTables() {
  const cioGrid = document.getElementById("cio100Grid");
  const w0Grid = document.getElementById("w0Grid");

  if (cioGrid) {
    cioGrid.innerHTML = "";
    for (let b = 0; b < 8; b++) {
      const addr = `100.0${b}`;
      const isOn = Boolean(plcState.cio100?.[addr]);
      let activeClass = "";
      if (isOn) {
        if (b === 0 || b === 3) activeClass = "active-red";
        else if (b === 1 || b === 4 || b === 7) activeClass = "active-yellow";
        else activeClass = "active-green";
      }
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `io-bit-chip ${activeClass}`;
      chip.title = `Klik untuk toggle ${addr}`;
      chip.innerHTML = `
        <span class="addr">${addr}</span>
        <span class="desc">${CIO100_LABELS[addr] || "Out"}</span>
      `;
      chip.onclick = () => writePlcBit(addr, !isOn);
      cioGrid.appendChild(chip);
    }
  }

  if (w0Grid) {
    w0Grid.innerHTML = "";
    for (let b = 0; b < 5; b++) {
      const addr = `W0.0${b}`;
      const isOn = Boolean(plcState.w0?.[addr]);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `io-bit-chip ${isOn ? "active-blue" : ""}`;
      chip.title = `Klik untuk toggle ${addr}`;
      chip.innerHTML = `
        <span class="addr">${addr}</span>
        <span class="desc">${W0_LABELS[addr] || "Work"}</span>
      `;
      chip.onclick = () => writePlcBit(addr, !isOn);
      w0Grid.appendChild(chip);
    }
  }
}

function updateHeaderStatus() {
  const dot = document.getElementById("connDot");
  const txt = document.getElementById("connStatusText");
  const phaseBanner = document.getElementById("simPhaseBanner");
  const cycleChip = document.getElementById("cycleChip");
  const busTicker = document.getElementById("busTickerText");

  if (dot && txt) {
    dot.classList.toggle("disconnected", !plcState.connected);
    if (plcState.mode === "SIMULATOR") {
      txt.textContent = "Simulator CP1E";
    } else if (plcState.mode === "USB_DIRECT") {
      txt.textContent = plcState.connected ? "USB 0590:005B Online" : "USB Cek Driver";
    } else if (plcState.mode === "SERIAL_HOSTLINK") {
      txt.textContent = plcState.connected ? "Host Link Online" : "Host Link Error";
    } else {
      txt.textContent = `${plcState.mode}: ${plcState.connected ? "Online" : "Offline"}`;
    }
  }

  if (phaseBanner && plcState.sim_phase_name) {
    phaseBanner.textContent = plcState.sim_phase_name;
    if (cycleChip) cycleChip.classList.toggle("is-stopped", !plcState.sim_running);
  }

  if (busTicker && plcState.comm_log && plcState.comm_log.length > 0) {
    const last = plcState.comm_log[plcState.comm_log.length - 1];
    busTicker.textContent = `${last.time} ${last.dir}: ${last.frame}`;
  }

  const logBox = document.getElementById("commLogBox");
  if (logBox && plcState.comm_log && plcState.comm_log.length > 0) {
    logBox.textContent = plcState.comm_log
      .map((item) => `[${item.time}] ${item.dir}: ${item.frame} (${item.desc})`)
      .join("\n");
  }
}

/* =========================================================================
   ISA-101 NEUTRAL GREY 4-WAY INTERSECTION DIAGRAM (HiDPI + ZOOM SHARP)
   ========================================================================= */
function renderIntersectionLoop() {
  const cvs = document.getElementById("intersectionBgCanvas");
  if (cvs) {
    const ctx = cvs.getContext("2d");
    const dpr = Number(cvs.dataset.dpr || 1);
    const { w, h } = getCanvasDimensions();

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const showRoad = document.getElementById("chkShowRoad")?.checked !== false;
    const showCars = document.getElementById("chkShowCars")?.checked !== false;

    if (showRoad) {
      drawIntersectionRoad(ctx);
    }
    if (showRoad && showCars) {
      updateAndDrawCars(ctx);
    }
    ctx.restore();
  }
  requestAnimationFrame(renderIntersectionLoop);
}

function drawIntersectionRoad(ctx) {
  const cx = 400;
  const cy = 310;
  const rw = 132;
  const half = rw / 2;

  // Subtle 1px vertical hairline separating intersection zone from operator control zone
  ctx.strokeStyle = "#CED4DA";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(796, 20);
  ctx.lineTo(796, 600);
  ctx.stroke();

  // ISA-101 Cool Neutral Road Surface (#CED4DA from Legal Eminence palette!)
  ctx.fillStyle = "#CED4DA";
  ctx.fillRect(cx - half, 12, rw, 596);
  ctx.fillRect(16, cy - half, 764, rw);

  // Crisp #343A40 Charcoal Road Curbs (corner arcs/lines)
  ctx.strokeStyle = "#7B848E";
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  // Top-left curb
  ctx.moveTo(16, cy - half);
  ctx.lineTo(cx - half, cy - half);
  ctx.lineTo(cx - half, 12);
  // Top-right curb
  ctx.moveTo(cx + half, 12);
  ctx.lineTo(cx + half, cy - half);
  ctx.lineTo(780, cy - half);
  // Bottom-left curb
  ctx.moveTo(16, cy + half);
  ctx.lineTo(cx - half, cy + half);
  ctx.lineTo(cx - half, 608);
  // Bottom-right curb
  ctx.moveTo(cx + half, 608);
  ctx.lineTo(cx + half, cy + half);
  ctx.lineTo(780, cy + half);
  ctx.stroke();

  // Center Lane Dividers (#F8F9FA crisp road paint on #CED4DA asphalt)
  ctx.strokeStyle = "#F8F9FA";
  ctx.lineWidth = 2;
  ctx.setLineDash([12, 10]);
  ctx.beginPath();
  ctx.moveTo(cx, 20);
  ctx.lineTo(cx, cy - half - 22);
  ctx.moveTo(cx, cy + half + 22);
  ctx.lineTo(cx, 600);
  ctx.moveTo(24, cy);
  ctx.lineTo(cx - half - 22, cy);
  ctx.moveTo(cx + half + 22, cy);
  ctx.lineTo(772, cy);
  ctx.stroke();
  ctx.setLineDash([]);

  // Crosswalk Bars (#F8F9FA)
  ctx.fillStyle = "rgba(248, 249, 250, 0.82)";
  for (let i = -52; i <= 44; i += 16) {
    ctx.fillRect(cx + i, cy - half - 18, 9, 13);
    ctx.fillRect(cx + i, cy + half + 5, 9, 13);
    ctx.fillRect(cx - half - 18, cy + i, 13, 9);
    ctx.fillRect(cx + half + 5, cy + i, 13, 9);
  }

  // Live Stop-Line Signal Bars (Strict ISA-101 Process State Colors)
  const nsRed = getPlcBit("100.00");
  const nsYel = getPlcBit("100.01");
  const nsGrn = getPlcBit("100.02");
  const nsColor = nsGrn ? "#16A34A" : nsYel ? "#D97706" : nsRed ? "#DC2626" : "#7B848E";

  const ewRed = getPlcBit("100.03");
  const ewYel = getPlcBit("100.04");
  const ewGrn = getPlcBit("100.05");
  const ewColor = ewGrn ? "#16A34A" : ewYel ? "#D97706" : ewRed ? "#DC2626" : "#7B848E";

  ctx.save();
  ctx.lineWidth = 3.5;
  ctx.lineCap = "round";
  ctx.strokeStyle = nsColor;
  ctx.beginPath();
  ctx.moveTo(cx - half + 5, cy - half - 22);
  ctx.lineTo(cx + half - 5, cy - half - 22);
  ctx.moveTo(cx - half + 5, cy + half + 22);
  ctx.lineTo(cx + half - 5, cy + half + 22);
  ctx.stroke();

  ctx.strokeStyle = ewColor;
  ctx.beginPath();
  ctx.moveTo(cx - half - 22, cy - half + 5);
  ctx.lineTo(cx - half - 22, cy + half - 5);
  ctx.moveTo(cx + half + 22, cy - half + 5);
  ctx.lineTo(cx + half + 22, cy + half - 5);
  ctx.stroke();
  ctx.restore();

  // Readable Approach Captions in Poppins (#5C646D, >= 13px)
  ctx.fillStyle = "#5C646D";
  ctx.font = "500 13px 'Poppins', 'Segoe UI', system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("Utara", cx, 28);
  ctx.fillText("Selatan", cx, 600);
  ctx.fillText("Barat", 62, cy - half - 10);
  ctx.fillText("Timur", 734, cy + half + 22);
}

function updateAndDrawCars(ctx) {
  const nsGo = getPlcBit("100.02");
  const ewGo = getPlcBit("100.05");
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

  for (const c of cars) {
    let canMove = !reducedMotion;

    if (c.dir === "N") {
      if (!nsGo && c.y > 400 && c.y < 432) canMove = false;
      for (const other of cars) {
        if (other !== c && other.dir === "N" && other.y < c.y && c.y - other.y < 50) canMove = false;
      }
      if (canMove) c.y -= c.speed;
      if (c.y < 16) c.y = 580;
    } else if (c.dir === "S") {
      if (!nsGo && c.y + c.h > 188 && c.y + c.h < 220) canMove = false;
      for (const other of cars) {
        if (other !== c && other.dir === "S" && other.y > c.y && other.y - c.y < 50) canMove = false;
      }
      if (canMove) c.y += c.speed;
      if (c.y > 576) c.y = 18;
    } else if (c.dir === "E") {
      if (!ewGo && c.x + c.w > 278 && c.x + c.w < 312) canMove = false;
      for (const other of cars) {
        if (other !== c && other.dir === "E" && other.x > c.x && other.x - c.x < 50) canMove = false;
      }
      if (canMove) c.x += c.speed;
      if (c.x > 744) c.x = 20;
    } else if (c.dir === "W") {
      if (!ewGo && c.x > 490 && c.x < 524) canMove = false;
      for (const other of cars) {
        if (other !== c && other.dir === "W" && other.x < c.x && c.x - other.x < 50) canMove = false;
      }
      if (canMove) c.x -= c.speed;
      if (c.x < 20) c.x = 744;
    }

    ctx.save();
    ctx.fillStyle = c.color;
    ctx.beginPath();
    ctx.roundRect(c.x, c.y, c.w, c.h, 5);
    ctx.fill();
    ctx.fillStyle = "rgba(248, 249, 250, 0.78)";
    ctx.fillRect(c.x + 4, c.y + 5, c.w - 8, c.h - 10);
    ctx.restore();
  }
}

/* =========================================================================
   SAVE / EXPORT / IMPORT / RESET & AUTH / PLC MODALS
   ========================================================================= */
function updateCanvasSettings() {
  if (!projectData) return;
  if (!projectData.canvas) projectData.canvas = {};
  const chkRoad = document.getElementById("chkShowRoad");
  const chkCars = document.getElementById("chkShowCars");
  const chkGrid = document.getElementById("chkSnapGrid");
  const inpW = document.getElementById("inpCanvasW");
  const inpH = document.getElementById("inpCanvasH");

  if (chkRoad) projectData.canvas.showIntersectionBg = chkRoad.checked;
  if (chkCars) projectData.canvas.showCarsAnimation = chkCars.checked;
  if (chkGrid) projectData.canvas.showGrid = chkGrid.checked;
  if (inpW) projectData.canvas.width = Math.max(640, Number(inpW.value) || 1140);
  if (inpH) projectData.canvas.height = Math.max(420, Number(inpH.value) || 620);

  syncCanvasZoomLayout();
}

async function saveProjectToServer() {
  updateCanvasSettings();
  const btn = document.getElementById("btnSaveProject");
  if (btn) btn.disabled = true;
  try {
    const res = await fetch("/api/project", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(projectData),
    });
    if (res.ok) {
      showToast("Tata letak HMI berhasil disimpan");
    } else {
      showToast("Gagal menyimpan tata letak (khusus Admin)");
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function resetToDefaultProject() {
  if (!confirm("Kembalikan tampilan HMI ke tata letak bawaan Simpang 4?")) return;
  const res = await fetch("/api/project/reset", { method: "POST" });
  if (res.ok) {
    projectData = await res.json();
    selectedWidgetId = null;
    closeCanvasOptsPopover();
    applyProjectToUI();
    showToast("Tata letak dikembalikan ke setelan bawaan");
  }
}

function exportProjectJson() {
  updateCanvasSettings();
  const blob = new Blob([JSON.stringify(projectData, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "omron_cp1e_hmi_layout.json";
  a.click();
  URL.revokeObjectURL(url);
}

function importProjectJson(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const imported = JSON.parse(e.target.result);
      if (imported && Array.isArray(imported.widgets)) {
        projectData = imported;
        selectedWidgetId = null;
        applyProjectToUI();
        await saveProjectToServer();
      } else {
        showToast("Format file JSON tidak valid");
      }
    } catch (_) {
      showToast("Gagal membaca file JSON");
    }
  };
  reader.readAsText(file);
}

async function logoutSession() {
  try {
    const res = await fetch("/api/auth/logout", { method: "POST" });
    const data = await res.json();
    window.location.href = data.redirect || "/login";
  } catch (_) {
    window.location.href = "/login";
  }
}

async function submitAdminPasswordChange(ev) {
  ev.preventDefault();
  const msgEl = document.getElementById("adminPwMsg");
  const new_username = document.getElementById("cfgAdminUser")?.value.trim() || "";
  const current_password = document.getElementById("cfgCurrentPw")?.value || "";
  const new_password = document.getElementById("cfgNewPw")?.value || "";
  if (msgEl) {
    msgEl.classList.remove("is-ready", "is-warn");
    msgEl.textContent = "Menyimpan perubahan…";
  }
  try {
    const res = await fetch("/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ new_username, current_password, new_password }),
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      if (msgEl) {
        msgEl.classList.add("is-ready");
        msgEl.textContent = "Kredensial Admin berhasil diperbarui.";
      }
      document.getElementById("cfgCurrentPw").value = "";
      document.getElementById("cfgNewPw").value = "";
    } else if (msgEl) {
      msgEl.classList.add("is-warn");
      msgEl.textContent = data.error || "Gagal memperbarui kata sandi.";
    }
  } catch (_) {
    if (msgEl) {
      msgEl.classList.add("is-warn");
      msgEl.textContent = "Gagal menghubungi server.";
    }
  }
}

function openConnectionOrGuide() {
  if (window.HMI_AUTH?.role === "admin") {
    openModal("modalPlcConfig");
  } else {
    openModal("modalLadderGuide");
  }
}

function openModal(id) {
  document.getElementById(id)?.classList.add("open");
  if (id === "modalPlcConfig") {
    const modeSel = document.getElementById("cfgCommMode");
    if (modeSel && plcState.mode) {
      modeSel.value = plcState.mode;
      toggleCommFields();
    }
    const simChk = document.getElementById("cfgSimLadderEnabled");
    if (simChk && typeof plcState.sim_ladder_enabled === "boolean") {
      simChk.checked = plcState.sim_ladder_enabled;
    }
    const gInp = document.getElementById("cfgGreenDur");
    const yInp = document.getElementById("cfgYellowDur");
    if (gInp && plcState.ladder_cfg?.green_duration) gInp.value = plcState.ladder_cfg.green_duration;
    if (yInp && plcState.ladder_cfg?.yellow_duration) yInp.value = plcState.ladder_cfg.yellow_duration;
    refreshSerialPorts();
  }
}

function closeModal(id) {
  document.getElementById(id)?.classList.remove("open");
}

function handleBackdropClick(ev, id) {
  if (ev.target.id === id) {
    closeModal(id);
  }
}

function toggleCommFields() {
  const mode = document.getElementById("cfgCommMode")?.value;
  const serialEl = document.getElementById("serialConfigFields");
  const finsEl = document.getElementById("finsConfigFields");
  if (serialEl) serialEl.hidden = mode !== "SERIAL_HOSTLINK";
  if (finsEl) finsEl.hidden = mode !== "FINS_UDP";
}

async function refreshSerialPorts() {
  try {
    const res = await fetch("/api/plc/ports");
    const data = await res.json();
    const usbTxt = document.getElementById("usbSysmacText");
    const helpBox = document.getElementById("usbDriverHelpBox");
    if (usbTxt && data.usb_sysmac) {
      usbTxt.textContent = data.usb_sysmac.info;
      usbTxt.classList.remove("is-ready", "is-warn");
      if (data.usb_sysmac.driver_ready) {
        usbTxt.classList.add("is-ready");
        if (helpBox) helpBox.hidden = true;
      } else if (data.usb_sysmac.detected) {
        usbTxt.classList.add("is-warn");
        if (helpBox) helpBox.hidden = false;
      } else if (helpBox) {
        helpBox.hidden = true;
      }
    }
    const sel = document.getElementById("cfgSerialPort");
    if (!sel) return;
    sel.innerHTML = "";
    if (data.ports && data.ports.length > 0) {
      for (const p of data.ports) {
        const opt = document.createElement("option");
        opt.value = p.device;
        opt.textContent = p.description;
        sel.appendChild(opt);
      }
    } else {
      for (const fallback of ["COM1", "COM2", "COM3", "COM4", "COM5"]) {
        const opt = document.createElement("option");
        opt.value = fallback;
        opt.textContent = `${fallback} (Manual)`;
        sel.appendChild(opt);
      }
    }
  } catch (e) {
    console.error(e);
  }
}

async function applyPlcConnection() {
  const mode = document.getElementById("cfgCommMode").value;
  const serial_port = document.getElementById("cfgSerialPort").value;
  const baudrate = Number(document.getElementById("cfgBaudrate").value);
  const plc_ip = document.getElementById("cfgPlcIp").value;
  const plc_port = Number(document.getElementById("cfgPlcPort").value);
  const sim_ladder_enabled = document.getElementById("cfgSimLadderEnabled").checked;
  const green_duration = Number(document.getElementById("cfgGreenDur").value);
  const yellow_duration = Number(document.getElementById("cfgYellowDur").value);

  await fetch("/api/plc/ladder_config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sim_ladder_enabled,
      ladder_cfg: { green_duration, yellow_duration },
    }),
  });

  const res = await fetch("/api/plc/connect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode, serial_port, baudrate, plc_ip, plc_port }),
  });
  const data = await res.json();
  plcState.mode = data.mode || mode;
  plcState.connected = Boolean(data.connected);
  plcState.sim_ladder_enabled = sim_ladder_enabled;
  if (plcState.ladder_cfg) {
    plcState.ladder_cfg.green_duration = green_duration;
    plcState.ladder_cfg.yellow_duration = yellow_duration;
  }
  updateHeaderStatus();

  if (!data.ok && data.error) {
    showToast("Gagal menerapkan koneksi: " + data.error);
  } else {
    closeModal("modalPlcConfig");
    showToast("Konfigurasi koneksi PLC diterapkan");
  }
}

async function openWindowsDeviceManager() {
  try {
    await fetch("/api/plc/open_devmgmt", { method: "POST" });
  } catch (e) {
    console.error(e);
  }
}
