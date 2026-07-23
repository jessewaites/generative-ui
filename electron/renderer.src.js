import { createFalClient } from "../src/fal_client.js";
import { createRenderLoop } from "../src/render_loop.js";
import { STYLES, buildPrompt } from "../src/styles.js";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

const OSR_W = 1280, OSR_H = 720;

function mapKey(e) {
  switch (e.key) {
    case "Enter": return "Return";
    case "Backspace": return "Backspace";
    case "Tab": return "Tab";
    case "Escape": return "Escape";
    case " ": return "Space";
    case "ArrowLeft": return "Left";
    case "ArrowRight": return "Right";
    case "ArrowUp": return "Up";
    case "ArrowDown": return "Down";
    case "Delete": return "Delete";
    case "Home": return "Home";
    case "End": return "End";
    case "PageUp": return "PageUp";
    case "PageDown": return "PageDown";
    default:
      return e.key.length === 1 ? e.key : e.key;
  }
}

function btn(b) {
  if (b === 1) return "middle";
  if (b === 2) return "right";
  return "left";
}

function modifiersOf(e) {
  const m = [];
  if (e.shiftKey) m.push("shift");
  if (e.ctrlKey) m.push("control");
  if (e.altKey) m.push("alt");
  if (e.metaKey) m.push("meta");
  return m;
}

document.addEventListener("DOMContentLoaded", async () => {
  const view = document.getElementById("view");
  const addr = document.getElementById("addr");
  const back = document.getElementById("back");
  const fwd = document.getElementById("fwd");
  const reload = document.getElementById("reload");
  const styleSel = document.getElementById("style");
  const fps = document.getElementById("fps");
  const status = document.getElementById("status");

  // ---- In-app log pane (Developer panel) -----------------------------------
  // Mirror console.* and uncaught errors into the dev panel's Log pane so
  // debugging never needs Chromium DevTools. Everything that already calls
  // console.* — here and in fal_client.js (token mint, fal errors) — shows up.
  const devlogEl = document.getElementById("devlog");
  const DEVLOG_MAX = 300;
  function devLog(level, args) {
    if (!devlogEl) return;
    const msg = args.map((a) => {
      if (typeof a === "string") return a;
      if (a instanceof Error) return a.stack || a.message;
      try { return JSON.stringify(a); } catch (_) { return String(a); }
    }).join(" ");
    const atBottom = devlogEl.scrollHeight - devlogEl.scrollTop - devlogEl.clientHeight < 24;
    const line = document.createElement("div");
    line.className = "l-" + level;
    const t = document.createElement("span");
    t.className = "t";
    t.textContent = new Date().toTimeString().slice(0, 8) + " ";
    line.append(t, document.createTextNode(msg)); // textNode → no HTML injection
    devlogEl.appendChild(line);
    while (devlogEl.childElementCount > DEVLOG_MAX) devlogEl.removeChild(devlogEl.firstChild);
    if (atBottom) devlogEl.scrollTop = devlogEl.scrollHeight;
  }
  ["log", "warn", "error"].forEach((lvl) => {
    const orig = console[lvl].bind(console);
    console[lvl] = (...a) => { try { devLog(lvl, a); } catch (_) {} orig(...a); };
  });
  window.addEventListener("error", (e) =>
    devLog("error", [`${e.message} (${e.filename || "?"}:${e.lineno})`]));
  window.addEventListener("unhandledrejection", (e) =>
    devLog("error", ["unhandledrejection:", (e.reason && (e.reason.stack || e.reason.message)) || e.reason]));
  const devLogClear = document.getElementById("dev-log-clear");
  if (devLogClear) devLogClear.addEventListener("click", () => { devlogEl.innerHTML = ""; });
  console.log("[boot] renderer started");

  view.width = OSR_W;
  view.height = OSR_H;
  const ctx = view.getContext("2d");

  // Styles: built-in (styles.js) + user-created custom materials (localStorage).
  const FILTERS_KEY = "gub:filters";
  function loadCustomStyles() {
    try { const s = localStorage.getItem(FILTERS_KEY); if (s) return JSON.parse(s); } catch (_) {}
    return [];
  }
  function saveCustomStyles() { try { localStorage.setItem(FILTERS_KEY, JSON.stringify(customStyles)); } catch (_) {} }
  let customStyles = loadCustomStyles();
  const allStyles = () => [...STYLES, ...customStyles];
  const findStyle = (id) => allStyles().find((s) => s.id === id);

  function renderStyleOptions() {
    const cur = styleSel.value;
    styleSel.innerHTML = "";
    const addGroup = (list, label) => {
      if (!list.length) return;
      const g = document.createElement("optgroup");
      g.label = label;
      for (const s of list) {
        const o = document.createElement("option");
        o.value = s.id; o.textContent = s.label;
        g.appendChild(o);
      }
      styleSel.appendChild(g);
    };
    addGroup(STYLES, "Aesthetics");
    addGroup(customStyles, "Your aesthetics");
    if (cur && findStyle(cur)) styleSel.value = cur;
  }
  renderStyleOptions();
  styleSel.value = "felt-craft";

  // One-time boot breadcrumbs — cheap, and turn "stuck warming up" from a
  // mystery into a log line (which stage of frame flow never happened).
  const bootLog = (() => { const seen = new Set(); return (k, ...a) => { if (!seen.has(k)) { seen.add(k); console.log("[boot]", k, ...a); } }; })();

  let latestFrame = null;
  // ── Display state ──────────────────────────────────────────────────────────
  // Who owns the canvas right now — one explicit mode instead of a soup of
  // interacting booleans (formerly rawPreview / onBlankTab / webcamIntro):
  //
  //   blank  — the new-tab page. The loop is stopped (a static grid isn't worth
  //            API credits), raw frames show crisp, cursor parks in the address
  //            bar.
  //   system — a system page with no AI overlay (the webcam intro). The loop
  //            keeps sending so the model stays warm, but styled results are
  //            DROPPED and raw frames show crisp — "Enable camera" must stay
  //            readable. Peek tools are disabled (nothing to smash/peek under).
  //            The webcam page flips its URL hash to #live once the stream
  //            starts, which navigates this mode away.
  //   warmup — cold start / reconnect / just left a raw mode: show the REAL
  //            page while fal has nothing to give, so the app is usable
  //            immediately instead of black; the material visibly paints over
  //            it when the first styled frame lands. Mid-session blips do NOT
  //            re-enter warmup; they hold the last styled frame.
  //   live   — styled frames own the canvas.
  class DisplayState {
    constructor() { this.mode = "warmup"; }
    get showsRaw()    { return this.mode !== "live"; }  // raw frame owns the canvas
    get dropsStyled() { return this.mode === "blank" || this.mode === "system"; }
    get isBlank()     { return this.mode === "blank"; }
    get isSystem()    { return this.mode === "system"; }
    // The styled stream went away (reconnect) — fall back to the real page
    // until a styled frame lands. The raw modes already show raw; keep them.
    beginWarmup() { if (this.mode === "live") this.mode = "warmup"; }
    // A styled frame painted over a warm-up — styled output takes the canvas.
    goLive() { this.mode = "live"; }
    // Navigation: derive the mode from the (masked) URL the main process
    // reports, and run the side effects of entering/leaving modes.
    onNav(url) {
      const to = !url ? "blank"
        : url === "aesthetic://webcam" ? "system"
        : this.dropsStyled ? "warmup" // leaving a raw mode: real page until styled paints over
        : this.mode;                  // page→page while live/warmup: keep painting as before
      if (to === this.mode) return;
      const from = this.mode;
      this.mode = to;
      if (from === "blank") {
        // Left the blank tab with the address bar still focused (e.g. clicked a
        // real tab instead of typing) — release it so it shows that tab's URL.
        if (document.activeElement === addr) { addr.value = currentUrl; view.focus(); }
        if (rendering) {
          lastResultAt = Date.now(); // fresh grace window before the watchdog judges
          loop.start();
        }
      }
      if (to === "blank") {
        loop.stop();
        // A blank tab exists to receive a URL — put the cursor where it goes.
        // (Runs after this nav-state already cleared addr.value, so no stale URL.)
        addr.focus();
      }
      // Peek tools act on the AI overlay, so entering/leaving a system page
      // flips them off/on. An open curtain springs shut first so it can't be
      // stranded with its grip hidden.
      if ((from === "system" || to === "system") && styledReady) {
        if (to === "system" && revealTarget > 0) { revealTarget = 0; wakeCloth(); }
        toolsReady();
      }
    }
  }
  const display = new DisplayState();
  let previewLoading = false;
  // Clear-text overlay: rect of the focused text field on the real page (or
  // null). When set, that region is painted from the sharp real frame over the
  // AI layer so the user can read what they type.
  let focusField = null;
  window.unreal.onFrame((uri) => {
    bootLog("first OSR frame received");
    latestFrame = uri;
    // Keep the real-page side decoded whenever a peek tool needs it — including
    // during a warm-up, so an open reveal stays live instead of freezing.
    if (revealFrac > 0 || flashlightOn || hammerOn || shatter || laserOn || lasers.length || focusField || flameOn) updateRawImg(uri);
    // The full-canvas raw preview owns the warm-up ONLY when no reveal is open;
    // with the paint pulled back, the composite draws the seam instead.
    if (display.showsRaw && revealFrac <= 0) drawRawPreview(uri);
  });
  function drawRawPreview(uri) {
    if (previewLoading) return;
    previewLoading = true;
    const img = new Image();
    img.onload = () => { previewLoading = false; if (display.showsRaw) ctx.drawImage(img, 0, 0, view.width, view.height); };
    img.onerror = () => { previewLoading = false; };
    img.src = uri;
  }

  // Style / params state.
  const BASE = { num_inference_steps: 3, output_feedback_strength: 1, schedule_mu: 2.3 };
  const MAP = { steps: "num_inference_steps", feedback: "output_feedback_strength", scheduleMu: "schedule_mu" };
  let prompt = "", params = { ...BASE };
  // Developer-mode overrides win over the active style's params. Empty until a
  // dev knob is touched, so normal runs are unaffected.
  const devOverrides = {};
  // Per-tab material: each tab remembers its material; switching tabs restores
  // it. Session-only (tabs don't survive restart). New tabs inherit the current.
  const tabMaterials = new Map();
  let activeTabId = null;
  // The realtime klein model only supports square output (landscape is rejected),
  // so the styled square frame is drawn stretched to fill the wide canvas.
  let imageSize = "square";

  function applyStyle(s) {
    prompt = s.prompt;
    params = { ...BASE };
    for (const [k, v] of Object.entries(s.defaults || {})) if (MAP[k]) params[MAP[k]] = v;
    if (activeTabId != null) tabMaterials.set(activeTabId, s.id);
  }
  function getParams() {
    return { prompt, image_size: imageSize, ...params, ...devOverrides };
  }

  const initialStyle = findStyle("felt-craft") || STYLES[0];
  applyStyle(initialStyle);
  styleSel.addEventListener("change", () => {
    const found = findStyle(styleSel.value);
    if (found) applyStyle(found);
  });

  // Shuffle: pick a random style (never the current one) and select it in the
  // dropdown so the user sees which one it landed on. Two buttons share it:
  // the drawer's Shuffle and the toolbar's Quick Shuffle.
  function shuffleAesthetic() {
    const list = allStyles();
    const choices = list.length > 1 ? list.filter((s) => s.id !== styleSel.value) : list;
    const pick = choices[Math.floor(Math.random() * choices.length)];
    if (!pick) return;
    styleSel.value = pick.id;
    applyStyle(pick);
    updateEditBtn();
    view.focus();
  }
  document.getElementById("shuffle").addEventListener("click", shuffleAesthetic);
  document.getElementById("quickshuffle").addEventListener("click", shuffleAesthetic);

  // Quick Tool — jump to a random peek tool from the toolbar, no drawer needed.
  // Picks among the currently-available tools, preferring one not already armed
  // so a click always changes something. Disabled with the peek tools (see
  // updateToolAvailability) when there's no overlay to act on.
  const quickToolBtn = document.getElementById("quicktool");
  quickToolBtn.addEventListener("click", () => {
    const tools = [
      { arm: () => setFlashlight(true), active: () => flashlightOn, btn: flashBtn },
      { arm: () => setHammer(true),     active: () => hammerOn,     btn: hammerBtn },
      { arm: () => setLaser(true),      active: () => laserOn,      btn: laserBtn },
      { arm: () => setFlamethrower(true), active: () => flameOn,     btn: flameBtn },
    ];
    const usable = tools.filter((t) => !t.btn.disabled);
    const fresh = usable.filter((t) => !t.active());
    const pool = fresh.length ? fresh : usable;
    if (pool.length) pool[Math.floor(Math.random() * pool.length)].arm();
  });

  // Create / edit / delete custom materials. Built-ins are never editable — the
  // pencil button only appears when the current selection is a custom material.
  const filterModal = document.getElementById("filtermodal");
  const filterTitle = document.getElementById("filter-title");
  const filterName = document.getElementById("filter-name");
  const filterPrompt = document.getElementById("filter-prompt");
  const filterError = document.getElementById("filter-error");
  const filterSave = document.getElementById("filter-save");
  const filterDelete = document.getElementById("filter-delete");
  const editBtn = document.getElementById("editfilter");
  const OIL_EXAMPLE = (STYLES.find((s) => s.id === "oil-painting") || {}).material || "";
  const isCustom = (id) => customStyles.some((s) => s.id === id);
  let editingId = null;

  function updateEditBtn() { editBtn.hidden = !isCustom(styleSel.value); }

  function openFilterModal(editStyle) {
    editingId = editStyle ? editStyle.id : null;
    filterError.textContent = "";
    filterName.value = editStyle ? editStyle.label : "";
    // Fall back to `prompt` for customs saved before the buildPrompt() scaffold
    // existed (they stored the full prompt, no `material` field).
    filterPrompt.value = editStyle ? (editStyle.material || editStyle.prompt || "") : "";
    filterPrompt.placeholder = OIL_EXAMPLE;
    filterTitle.textContent = editStyle ? "Edit aesthetic" : "Create a custom aesthetic";
    filterSave.textContent = editStyle ? "Save changes" : "Create aesthetic";
    filterDelete.hidden = !editStyle;
    filterModal.hidden = false;
    filterName.focus();
  }
  function closeFilterModal() { filterModal.hidden = true; }

  document.getElementById("addfilter").addEventListener("click", () => openFilterModal(null));
  editBtn.addEventListener("click", () => {
    const s = findStyle(styleSel.value);
    if (s && isCustom(s.id)) openFilterModal(s);
  });
  document.getElementById("filter-close").addEventListener("click", closeFilterModal);
  document.getElementById("filter-cancel").addEventListener("click", closeFilterModal);
  filterModal.addEventListener("click", (e) => { if (e.target === filterModal) closeFilterModal(); });
  filterModal.addEventListener("keydown", (e) => { if (e.key === "Escape") closeFilterModal(); });
  styleSel.addEventListener("change", updateEditBtn);

  filterSave.addEventListener("click", () => {
    const label = filterName.value.trim();
    const material = filterPrompt.value.trim();
    if (!label) { filterError.textContent = "Give your aesthetic a name."; return; }
    if (material.length < 3) { filterError.textContent = "Describe the aesthetic."; return; }
    let style;
    if (editingId) {
      style = customStyles.find((x) => x.id === editingId);
      if (!style) { closeFilterModal(); return; }
      style.label = label; style.material = material; style.prompt = buildPrompt(material);
    } else {
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
      style = { id: `custom-${slug}-${Math.random().toString(36).slice(2, 6)}`, label, material, prompt: buildPrompt(material) };
      customStyles.push(style);
    }
    saveCustomStyles();
    renderStyleOptions();
    styleSel.value = style.id;
    applyStyle(style);
    updateEditBtn();
    closeFilterModal();
    view.focus();
  });

  filterDelete.addEventListener("click", () => {
    if (!editingId) return;
    customStyles = customStyles.filter((x) => x.id !== editingId);
    saveCustomStyles();
    renderStyleOptions();
    const fallback = findStyle("felt-craft") || STYLES[0];
    styleSel.value = fallback.id;
    applyStyle(fallback);
    updateEditBtn();
    closeFilterModal();
    view.focus();
  });

  updateEditBtn();

  // Crossfade smoothing (dev-toggleable): blend from the last styled frame to
  // the new one over `smooth.ms` so a fixed styled FPS looks less steppy. Off by
  // default → an instant draw, identical to before.
  const smooth = { on: false, ms: 90 };
  let curImg = null, fadeRaf = 0;
  // The peek tools (magnifier, hammer, reveal grip) are meaningless until the
  // first styled frame exists — there's no paint to peek under yet.
  let styledReady = false;
  // One slow crossfade from the live raw preview to the styled render — the
  // material visibly "paints over" the real page at the end of a warm-up.
  let paintFade = null;
  function paintOver(img) {
    const from = document.createElement("canvas");
    from.width = view.width; from.height = view.height;
    from.getContext("2d").drawImage(view, 0, 0);
    paintFade = { img };
    const start = performance.now(), dur = 700;
    cancelAnimationFrame(fadeRaf);
    const step = (t) => {
      const k = Math.min(1, (t - start) / dur);
      ctx.drawImage(from, 0, 0);
      ctx.globalAlpha = k;
      ctx.drawImage(paintFade.img, 0, 0, view.width, view.height);
      ctx.globalAlpha = 1;
      curImg = paintFade.img;
      if (k < 1) fadeRaf = requestAnimationFrame(step);
      else paintFade = null;
    };
    fadeRaf = requestAnimationFrame(step);
  }
  function drawResult(uri) {
    // Raw modes (blank tab, webcam intro): drop any styled frame — painting it
    // would stamp stale material over a page that must stay crisp, and leave it
    // as curImg so the peek tools reveal that ghost too. On the webcam intro we
    // still keep RECEIVING: the model stays warm for the moment the camera starts.
    if (display.dropsStyled) return;
    if (!styledReady) { styledReady = true; toolsReady(); }
    const img = new Image();
    img.onload = () => {
      if (display.showsRaw) {
        display.goLive();
        // An animation (shatter / laser cut / flamethrower) is mid-flight — let its
        // tick keep ownership of the canvas. A full-canvas paint-over here fights it
        // and can blank the whole overlay out from under the effect if a reconnect
        // warm-up lands during the heal.
        if (shatter || lasers.length || flamethrower.busy()) { curImg = img; return; }
        // With a reveal (or magnifier) open, drop straight into the composite —
        // a full-canvas paint-over here would slide the AI render back over the
        // real page the user has pulled aside.
        if (revealFrac > 0 || flashlightOn) { curImg = img; renderComposite(); return; }
        paintOver(img); return;
      }
      // A styled frame landing mid paint-over just becomes the fade's target —
      // cutting the fade short would kill the effect it exists for.
      if (paintFade) { paintFade.img = img; curImg = img; return; }
      // Mid-shatter/mid-cut the tick owns the canvas; the frame becomes the
      // base the animation draws (and the heal target).
      if (shatter || lasers.length || flamethrower.busy()) { curImg = img; return; }
      if (revealFrac > 0 || flashlightOn || focusField) { curImg = img; renderComposite(); return; }
      if (!smooth.on || smooth.ms <= 0 || !curImg) {
        ctx.drawImage(img, 0, 0, view.width, view.height);
        curImg = img;
        return;
      }
      const from = curImg, start = performance.now(), dur = smooth.ms;
      cancelAnimationFrame(fadeRaf);
      const step = (t) => {
        const k = Math.min(1, (t - start) / dur);
        ctx.globalAlpha = 1;
        ctx.drawImage(from, 0, 0, view.width, view.height);
        ctx.globalAlpha = k;
        ctx.drawImage(img, 0, 0, view.width, view.height);
        ctx.globalAlpha = 1;
        if (k < 1) fadeRaf = requestAnimationFrame(step);
        else curImg = img;
      };
      fadeRaf = requestAnimationFrame(step);
    };
    img.src = uri;
  }

  // Reveal slider: drag the grip to pull the styled "paint" aside like a
  // fabric sheet, exposing the REAL page left of the seam. The seam is
  // physical — it chases the grip on a slightly-underdamped spring, bows and
  // ripples with pull speed, and settles with a soft wobble on release. The
  // sheet near the seam stretches to follow the wavy edge. The raw OSR frame
  // is only decoded while the reveal is open, and the physics loop only runs
  // while the cloth is in motion — a parked or resting slider costs nothing.
  const revealGrip = document.getElementById("reveal-grip");
  let revealFrac = 0;      // animated seam position (0 = parked, fully styled)
  let revealTarget = 0;    // where the grip is — what the seam chases
  // Curtain past this fraction = the AI overlay is effectively gone (only the
  // real page shows). The peek tools act ON the overlay, so they switch off
  // here. Mirrors the 0.02 snap-shut margin at the opposite (left) edge.
  const CURTAIN_FULL = 0.98;
  const overlayVisible = () => revealFrac < CURTAIN_FULL;
  let revealVel = 0;       // seam velocity, fraction/s — drives bow + ripple
  let clothBow = 0;        // px the free ends trail behind the grip row
  let clothAmp = 0;        // px ripple amplitude
  let clothPhase = 0;      // ripple phase, advances while the cloth moves
  let revealDragging = false, clothRaf = 0, clothLastT = 0;
  const CLOTH = {
    K: 260, D: 22,          // spring: slightly underdamped → one soft overshoot
    wavelength: 170,        // px between ripple crests along the seam
    ampMax: 22, bowMax: 48, // deformation caps, px (canvas space)
    band: 150,              // px of sheet right of the seam that stretches
    row: 6,                 // stretch-slice height, px
  };
  const clothLive = () => clothAmp > 0.4 || Math.abs(clothBow) > 0.4;
  function seamXAt(y, seamPx) {
    // t is 0 at the grip row (vertical center — where your "hand" pinches the
    // sheet) and 1 at the top/bottom, so the free ends trail and flap the most.
    const t = (y - view.height / 2) / (view.height / 2);
    const flap = 0.35 + 0.65 * t * t;
    return seamPx + clothBow * t * t +
      clothAmp * flap * Math.sin((y / CLOTH.wavelength) * Math.PI * 2 + clothPhase);
  }
  function clothTick(t) {
    clothRaf = 0;
    const dt = Math.min(0.05, clothLastT ? (t - clothLastT) / 1000 : 0.016);
    clothLastT = t;
    revealVel += ((revealTarget - revealFrac) * CLOTH.K - revealVel * CLOTH.D) * dt;
    revealFrac += revealVel * dt;
    if (revealFrac < 0) { revealFrac = 0; revealVel = 0; }
    if (revealFrac > 1) { revealFrac = 1; revealVel = 0; }
    const velPx = revealVel * view.width;
    // Bow and ripple chase the pull speed, then bleed away once it stops —
    // amplitude rises fast (cloth catches the tug) and decays slow (settles).
    const bowT = Math.max(-CLOTH.bowMax, Math.min(CLOTH.bowMax, -velPx * 0.055));
    clothBow += (bowT - clothBow) * Math.min(1, dt * 10);
    const ampT = Math.min(CLOTH.ampMax, Math.abs(velPx) * 0.035);
    clothAmp += (ampT - clothAmp) * Math.min(1, dt * (ampT > clothAmp ? 14 : 3.5));
    clothPhase += dt * (2.5 + Math.abs(velPx) * 0.012);
    const settled = !revealDragging &&
      Math.abs(revealTarget - revealFrac) < 0.0015 && Math.abs(revealVel) < 0.004 &&
      clothAmp < 0.4 && Math.abs(clothBow) < 0.4;
    if (settled) {
      revealFrac = revealTarget; revealVel = 0; clothAmp = 0; clothBow = 0; clothLastT = 0;
    } else {
      clothRaf = requestAnimationFrame(clothTick);
    }
    positionReveal();
    renderComposite();
  }
  function wakeCloth() {
    if (!clothRaf) { clothLastT = 0; clothRaf = requestAnimationFrame(clothTick); }
  }
  let rawImg = null, rawLoading = false;
  function updateRawImg(uri) {
    if (rawLoading) return;
    rawLoading = true;
    const img = new Image();
    img.onload = () => { rawImg = img; rawLoading = false; if (revealFrac > 0 || focusField) renderComposite(); };
    img.onerror = () => { rawLoading = false; };
    img.src = uri;
  }
  function renderComposite() {
    // During a warm-up preview the canvas already shows the live real page —
    // peek holes in nonexistent paint would just stomp it with a stale frame.
    // Exception: an open reveal must keep compositing through the warm-up, or
    // the pulled-back page freezes (and a landing styled frame would re-cover it).
    if (display.showsRaw && revealFrac <= 0) return;
    if (shatter) return; // the shatter tick owns the canvas until the glass heals
    if (curImg) ctx.drawImage(curImg, 0, 0, view.width, view.height);
    if (revealFrac > 0 && rawImg) {
      const seamPx = view.width * revealFrac;
      const live = clothLive();
      // While the cloth is deformed, the sheet near the seam stretches to
      // follow the wavy edge: redraw it in thin rows, each squeezed between
      // the edge and an anchor `band` px right of the seam. Skipped at rest.
      if (live && curImg) {
        const kx = curImg.naturalWidth / view.width, ky = curImg.naturalHeight / view.height;
        const anchor = Math.min(seamPx + CLOTH.band, view.width);
        const srcX = seamPx * kx, srcW = (anchor - seamPx) * kx;
        if (srcW > 0) {
          for (let y = 0; y < view.height; y += CLOTH.row) {
            const rh = Math.min(CLOTH.row, view.height - y);
            const ex = seamXAt(y + rh / 2, seamPx);
            if (anchor - ex < 1) continue;
            ctx.drawImage(curImg, srcX, y * ky, srcW, rh * ky, ex, y, anchor - ex, rh);
          }
        }
      }
      // The real page, left of the seam curve.
      const pts = [];
      for (let y = 0; y <= view.height; y += 4) pts.push([live ? seamXAt(y, seamPx) : seamPx, y]);
      const region = new Path2D();
      region.moveTo(0, 0);
      for (const [x, y] of pts) region.lineTo(x, y);
      region.lineTo(0, view.height);
      region.closePath();
      ctx.save(); ctx.clip(region); ctx.drawImage(rawImg, 0, 0, view.width, view.height); ctx.restore();
      // Shadow the lifted sheet casts on the real page: fill the sheet's
      // silhouette while clipped to the raw side — the fill itself lands
      // outside the clip (invisible), only its offset blur shows through.
      const sheet = new Path2D();
      sheet.moveTo(view.width, 0);
      for (const [x, y] of pts) sheet.lineTo(x, y);
      sheet.lineTo(view.width, view.height);
      sheet.closePath();
      ctx.save();
      ctx.clip(region);
      ctx.shadowColor = "rgba(0,0,0,0.45)"; ctx.shadowBlur = 16; ctx.shadowOffsetX = -8;
      ctx.fillStyle = "#000"; ctx.fill(sheet);
      ctx.restore();
      // Amber seam line, drawn on-canvas so it rides the curve (the old
      // straight DOM divider can't follow the cloth).
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (const [x, y] of pts) ctx.lineTo(x, y);
      ctx.strokeStyle = "rgba(217,138,31,0.9)"; ctx.lineWidth = 2; ctx.stroke();
      ctx.restore();
    }
    // Clear-text field: when a text box is focused on the real page, paint that
    // field's region from the sharp real frame over the AI layer, so the user
    // can read what they're typing (the restyle renders small text illegibly).
    // Same rawImg the magnifier reads; a faint amber frame marks it as the real,
    // editable surface.
    if (focusField && focusField.length && rawImg) {
      const pad = 5;
      const kx = rawImg.naturalWidth / view.width, ky = rawImg.naturalHeight / view.height;
      for (const rc of focusField) {
        const fx = Math.max(0, rc.x - pad), fy = Math.max(0, rc.y - pad);
        const fw = Math.min(view.width - fx, rc.w + pad * 2);
        const fh = Math.min(view.height - fy, rc.h + pad * 2);
        if (fw <= 2 || fh <= 2) continue;
        ctx.save();
        ctx.shadowColor = "rgba(0,0,0,0.55)"; ctx.shadowBlur = 14;
        ctx.drawImage(rawImg, fx * kx, fy * ky, fw * kx, fh * ky, fx, fy, fw, fh);
        ctx.restore();
        ctx.save();
        ctx.strokeStyle = "rgba(217,138,31,0.85)"; ctx.lineWidth = 1.5;
        ctx.strokeRect(fx + 0.75, fy + 0.75, fw - 1.5, fh - 1.5);
        ctx.restore();
      }
    }
    // Magnifier: a circular window in the paint under the cursor showing the
    // real page — for reading the actual text without leaving the material.
    // Drawn as an actual magnifying glass: framed lens + handle at lower-right.
    // Only active over the overlay (right of the seam); over the already-exposed
    // real page there's no paint to peek under, so the lens is suppressed.
    if (flashlightOn && flashPos && rawImg && flashPos.x >= view.width * revealFrac) {
      const R = FLASHLIGHT_R;
      ctx.save();
      ctx.beginPath(); ctx.arc(flashPos.x, flashPos.y, R, 0, Math.PI * 2); ctx.clip();
      ctx.drawImage(rawImg, 0, 0, view.width, view.height);
      ctx.restore();
      ctx.save();
      // handle first so the rim overlaps its joint
      const a = Math.PI / 4; // down-right, like the toolbar icon
      const hx = Math.cos(a), hy = Math.sin(a);
      ctx.beginPath();
      // start so the handle's round cap just kisses the rim's outer edge
      ctx.moveTo(flashPos.x + hx * (R + 6), flashPos.y + hy * (R + 6));
      ctx.lineTo(flashPos.x + hx * (R + 6 + R * 0.62), flashPos.y + hy * (R + 6 + R * 0.62));
      ctx.lineCap = "round";
      ctx.lineWidth = 13; ctx.strokeStyle = "rgba(120,74,15,0.95)"; ctx.stroke();
      // lens frame: a soft dark outer edge under the amber rim gives it depth
      ctx.beginPath(); ctx.arc(flashPos.x, flashPos.y, R + 2.5, 0, Math.PI * 2);
      ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,0.35)"; ctx.stroke();
      ctx.beginPath(); ctx.arc(flashPos.x, flashPos.y, R, 0, Math.PI * 2);
      ctx.lineWidth = 4; ctx.strokeStyle = "rgba(217,138,31,0.9)"; ctx.stroke();
      // glass glint: a short highlight arc at the upper-left of the lens
      ctx.beginPath(); ctx.arc(flashPos.x, flashPos.y, R - 7, Math.PI * 1.05, Math.PI * 1.45);
      ctx.lineCap = "round";
      ctx.lineWidth = 2.5; ctx.strokeStyle = "rgba(255,255,255,0.55)"; ctx.stroke();
      ctx.restore();
    }
  }
  // Flashlight mode: toggled from the toolbar; the peek circle follows the cursor.
  const FLASHLIGHT_R = 75;
  const flashBtn = document.getElementById("flashlight");
  let flashlightOn = false;
  let flashPos = null; // cursor in OSR canvas coords
  let compRaf = 0;
  function scheduleComposite() {
    if (compRaf) return;
    compRaf = requestAnimationFrame(() => { compRaf = 0; renderComposite(); });
  }
  function setFlashlight(on) {
    flashlightOn = on;
    flashBtn.classList.toggle("on", on);
    if (on && hammerOn) setHammer(false); // one peek tool at a time
    if (on && laserOn) setLaser(false);
    if (on && flameOn) setFlamethrower(false);
    if (on && latestFrame) updateRawImg(latestFrame); // warm the raw side immediately
    if (!on) { flashPos = null; renderComposite(); }
  }
  flashBtn.addEventListener("click", () => setFlashlight(!flashlightOn));
  view.addEventListener("mouseleave", () => { if (flashlightOn) { flashPos = null; scheduleComposite(); } });
  view.addEventListener("mouseleave", () => cancelLaserCut()); // a cut can't continue off-canvas
  view.addEventListener("mouseleave", () => { if (flameOn) { flamethrower.up(); sfx.stopLoop(); } });

  // Webcam mode: opens (or re-activates) the local webcam tab; the live feed
  // flows through the same OSR→fal pipeline as any page, so the current
  // aesthetic applies. The button lights while that tab is active (see nav-state).
  const camBtn = document.getElementById("webcam");
  camBtn.addEventListener("click", () => window.unreal.openWebcam());

  // Controls drawer: the aesthetic + peek-tool controls live here, off the
  // toolbar, so the URL keeps its room. Overlays the canvas (nothing reflows,
  // so canvas coordinate math is untouched) and stays open while switching
  // styles so the live render reacts beside it.
  const drawer = document.getElementById("drawer");
  const drawerBtn = document.getElementById("drawerbtn");
  function setDrawer(open) {
    drawer.classList.toggle("open", open);
    drawerBtn.classList.toggle("on", open);
  }
  drawerBtn.addEventListener("click", () => setDrawer(!drawer.classList.contains("open")));
  document.getElementById("drawer-close").addEventListener("click", () => setDrawer(false));

  // Hammer mode: a click SHATTERS the whole canvas. A crack web races outward
  // from the impact point, then the styled paint breaks into glass shards that
  // fall away (closest to the hit letting go first), leaving the real page
  // bare. After a beat the material fades back in — the full cycle is ~7s.
  // Clicks are spent on smashing, not the page.
  const SHATTER = {
    crackMs: 180,  // crack web races from the hit to the edges
    stagger: 450,  // extra release delay for the farthest pieces
    holdMs: 2600,  // real page shown bare after the last shard falls
    healMs: 2200,  // styled paint fades back over the real page
    g: 1300,       // gravity, canvas px/s²
  };
  const hammerBtn = document.getElementById("hammer");
  let hammerOn = false;
  let shatter = null; // active full-canvas shatter, or null
  let shatterRaf = 0;
  function makeShatter(x, y) {
    const W = view.width, H = view.height;
    // Radial fracture: jittered spokes × jittered rings make a spider-web grid
    // of shared vertices, so the pieces tile the canvas with no gaps. The last
    // ring reaches past every corner so the whole sheet is covered.
    const maxR = Math.max(
      Math.hypot(x, y), Math.hypot(W - x, y),
      Math.hypot(x, H - y), Math.hypot(W - x, H - y));
    const NS = 14 + Math.floor(Math.random() * 4);
    const RINGS = [0.09, 0.2, 0.36, 0.56, 0.8, 1.12];
    const angles = [];
    for (let i = 0; i < NS; i++) angles.push((i / NS) * Math.PI * 2 + (Math.random() - 0.5) * (Math.PI / NS));
    const vgrid = angles.map((a) => RINGS.map((f) => {
      const r = f * maxR * (0.88 + Math.random() * 0.24);
      return [x + Math.cos(a) * r, y + Math.sin(a) * r];
    }));
    const pieces = [];
    for (let i = 0; i < NS; i++) {
      const i2 = (i + 1) % NS;
      for (let j = 0; j < RINGS.length; j++) {
        const pts = j === 0
          ? [[x, y], vgrid[i][0], vgrid[i2][0]]
          : [vgrid[i][j - 1], vgrid[i2][j - 1], vgrid[i2][j], vgrid[i][j]];
        // Skip pieces that lie entirely outside the canvas — nothing to draw.
        if (pts.every(([px]) => px < 0) || pts.every(([px]) => px > W) ||
            pts.every(([, py]) => py < 0) || pts.every(([, py]) => py > H)) continue;
        const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
        const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
        const dist = Math.hypot(cx - x, cy - y);
        pieces.push({
          pts, cx, cy,
          top: Math.min(...pts.map(([, py]) => py)),
          // shatter propagates outward: release order follows distance
          delay: SHATTER.crackMs + (dist / maxR) * SHATTER.stagger + Math.random() * 90,
          // small outward pop from the impact, then gravity takes over
          vx: (dist ? (cx - x) / dist : 0) * (40 + Math.random() * 100),
          vy: -(20 + Math.random() * 70),
          spin: (Math.random() - 0.5) * 3,
        });
      }
    }
    // Snapshot of the styled canvas at impact — this is the glass that falls.
    const snap = document.createElement("canvas");
    snap.width = W; snap.height = H;
    snap.getContext("2d").drawImage(view, 0, 0);
    // The glass is only the overlay: the seam (captured at impact) is the left
    // boundary. Everything left of it is the exposed real page and never breaks.
    const seam = view.width * revealFrac;
    return { born: performance.now(), x, y, maxR, pieces, snap, seam, fellAt: 0, healAt: 0 };
  }
  // Clip subsequent drawing to the overlay (right of the shatter's seam); a no-op
  // when the curtain was closed (seam at 0), so a normal full-canvas smash is
  // unchanged. Callers wrap this in their own save()/restore().
  function clipToOverlay(s) {
    if (s.seam > 0) { ctx.beginPath(); ctx.rect(s.seam, 0, view.width - s.seam, view.height); ctx.clip(); }
  }
  // The amber curtain seam, redrawn during the shatter (renderComposite, which
  // normally draws it, is bypassed while the glass is breaking).
  function drawShatterSeam(s) {
    if (s.seam <= 0) return;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(s.seam, 0); ctx.lineTo(s.seam, view.height);
    ctx.strokeStyle = "rgba(217,138,31,0.9)"; ctx.lineWidth = 2; ctx.stroke();
    ctx.restore();
  }
  function pieceEdges(p) {
    const path = new Path2D();
    path.moveTo(p.pts[0][0], p.pts[0][1]);
    for (const [px, py] of p.pts.slice(1)) path.lineTo(px, py);
    path.closePath();
    return path;
  }
  function shatterTick(t) {
    shatterRaf = 0;
    const s = shatter;
    if (!s) return;
    const el = t - s.born;
    if (el < SHATTER.crackMs) {
      // Phase 1: the crack web races outward over the intact styled sheet.
      // s.snap is the composite at impact (real page left of the seam, overlay
      // right), so drawing it whole keeps the exposed page intact; the cracks
      // are clipped to the overlay so they never spread onto the real page.
      ctx.drawImage(s.snap, 0, 0);
      const reach = (el / SHATTER.crackMs) * s.maxR * 1.05;
      ctx.save();
      clipToOverlay(s);
      ctx.strokeStyle = "rgba(255,255,255,0.85)";
      ctx.lineWidth = 1.2;
      for (const p of s.pieces) {
        const near = Math.min(...p.pts.map(([px, py]) => Math.hypot(px - s.x, py - s.y)));
        if (near < reach) ctx.stroke(pieceEdges(p));
      }
      ctx.restore();
      drawShatterSeam(s);
    } else if (!s.healAt) {
      // Phase 2: pieces let go (nearest first) and fall; the real page behind.
      // The real page fills the whole canvas as the backdrop; the falling shards
      // (overlay glass) are clipped to the overlay side so the exposed real page
      // on the left is never overpainted by a shard.
      if (rawImg) ctx.drawImage(rawImg, 0, 0, view.width, view.height);
      else { ctx.fillStyle = "#000"; ctx.fillRect(0, 0, view.width, view.height); }
      let alive = 0;
      ctx.save();
      clipToOverlay(s);
      for (const p of s.pieces) {
        const pt = el - p.delay;
        let dx = 0, dy = 0, rot = 0;
        if (pt > 0) {
          const dt = pt / 1000;
          dx = p.vx * dt;
          dy = p.vy * dt + 0.5 * SHATTER.g * dt * dt;
          rot = p.spin * dt;
          // Fallen past the bottom (rotation margin included) — this shard is gone.
          if (p.top + dy > view.height + s.maxR * 0.3) continue;
        }
        alive++;
        ctx.save();
        ctx.translate(p.cx + dx, p.cy + dy);
        ctx.rotate(rot);
        ctx.translate(-p.cx, -p.cy);
        const path = pieceEdges(p);
        ctx.clip(path);
        ctx.drawImage(s.snap, 0, 0);
        // glassy edge glint (doubles as the crack lines on unreleased pieces)
        ctx.strokeStyle = "rgba(255,255,255,0.55)";
        ctx.lineWidth = 1;
        ctx.stroke(path);
        ctx.restore();
      }
      ctx.restore();
      drawShatterSeam(s);
      if (!alive) {
        if (!s.fellAt) s.fellAt = el;
        // Phase 2.5: hold the bare real page, then start healing.
        else if (el - s.fellAt >= SHATTER.holdMs) s.healAt = el;
      }
    } else {
      // Phase 3: the material paints back over the real page.
      const k = Math.min(1, (el - s.healAt) / SHATTER.healMs);
      if (rawImg) ctx.drawImage(rawImg, 0, 0, view.width, view.height);
      const back = curImg || s.snap; // heal to the freshest styled frame we have
      ctx.save();
      // Heal the paint back only over the overlay side (right of the captured
      // seam); the pulled-back real page stays exposed the whole time.
      clipToOverlay(s);
      ctx.globalAlpha = k;
      ctx.drawImage(back, 0, 0, view.width, view.height);
      ctx.globalAlpha = 1;
      ctx.restore();
      drawShatterSeam(s);
      if (k >= 1) { curImg = back; shatter = null; if (revealFrac > 0) renderComposite(); return; }
    }
    shatterRaf = requestAnimationFrame(shatterTick);
  }
  function wakeShatter() { if (!shatterRaf) shatterRaf = requestAnimationFrame(shatterTick); }
  function setHammer(on) {
    hammerOn = on;
    hammerBtn.classList.toggle("on", on);
    if (on) {
      if (flashlightOn) setFlashlight(false);
      if (laserOn) setLaser(false);
      if (flameOn) setFlamethrower(false);
      if (latestFrame) updateRawImg(latestFrame); // warm the raw side for the first smash
    }
    updateCursorModel();                     // show/hide the 3D mallet cursor
    view.style.cursor = on ? "none" : "default"; // the mallet IS the cursor
  }
  hammerBtn.addEventListener("click", () => setHammer(!hammerOn));

  // ==========================================================================
  // Model cursor — a real 3D tool head (mallet or pistol) rendered with three.js
  // on a WebGL overlay (#hammer-layer) glued over #view, riding the pointer and
  // yawing with horizontal position. Decoupled from the fal frame pipeline
  // (works with rendering stopped). Shared by three tools: Hammer Test + the real
  // Hammer show the mallet and swing() on a smash; the Laser shows the pistol
  // and fires a red beam + sparks at the cut point while carving.
  //
  //   use(key)      key ∈ "mallet" | "pistol" | null   (null hides the overlay)
  //   swing()       mallet impact animation
  //   setFiring(on) pistol beam intensifies + throws sparks
  //   shownKey()    currently displayed model, or null
  //
  // TUNING lives in MODEL_DEFS: px (size), yaw (turn), anchorY (lift above the
  // cursor), basePitch (fixed tilt), basis (which local axis points where), and
  // — pistol only — muzzle (the beam's origin, a px offset from the pivot).
  // ==========================================================================
  const modelCursor = (() => {
    const layer = document.getElementById("hammer-layer");
    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    const MODEL_DEFS = {
      mallet: {
        file: "mallet.glb", px: 190, yaw: 0.55, anchorY: 40, basePitch: 0,
        // head long axis → into the screen; narrow face at you; handle down.
        basis: [V(0, 0, 1), V(-1, 0, 0), V(0, -1, 0)],
      },
      pistol: {
        file: "pistol.glb", px: 240, yaw: 0.5, anchorY: 20, basePitch: 0.1,
        // barrel (local +X, muzzle) → into the screen; rolled 90° about the barrel
        // so the gun sits upright (bottom down) instead of on its side. The beam
        // origin/direction come from barrel-tip markers computed at load, not here.
        basis: [V(0, 0, -1), V(0, 1, 0), V(1, 0, 0)],
      },
      flamethrower: {
        // yawed 180° so the barrel points INTO the screen, staying upright. The
        // flame exits the +X end (nozzleSign +1) — the front nozzle nearest the overlay.
        file: "flamethrower.glb", px: 300, yaw: 0.5, anchorY: 24, basePitch: 0.1, nozzleSign: 1,
        basis: [V(0, 0, -1), V(0, 1, 0), V(1, 0, 0)],
      },
    };
    const SWING_MS = 260, NSPARK = 60, BEAM_LEN = 170;
    const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), tmpC = new THREE.Vector3(),
          tmpD = new THREE.Vector3(), tmpE = new THREE.Vector3(), tmpF = new THREE.Vector3();

    let renderer, scene, camera, pivot, beam, sparks, initStarted = false;
    const models = {};      // key -> { group, ready, def }
    let shown = null, raf = 0, inside = false;
    let px = 0, py = 0, swingAt = 0, firing = false;
    const spark = [];       // live spark particles { x,y,z,vx,vy,born,life }

    function init() {
      initStarted = true;
      renderer = new THREE.WebGLRenderer({ canvas: layer, alpha: true, antialias: true });
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      scene = new THREE.Scene();
      camera = new THREE.OrthographicCamera(); // frustum set per-frame in fit()
      camera.position.z = 500;
      // Soft image-based env so the metallic materials reflect something (without
      // it, glTF metalness renders flat/grey).
      const pmrem = new THREE.PMREMGenerator(renderer);
      scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.add(new THREE.AmbientLight(0xffffff, 0.6));
      const key = new THREE.DirectionalLight(0xffffff, 1.2); key.position.set(-0.5, 0.9, 1.2); scene.add(key);
      const rim = new THREE.DirectionalLight(0x9ab8ff, 0.5); rim.position.set(0.7, 0.2, -0.8); scene.add(rim);
      pivot = new THREE.Group(); scene.add(pivot);
      buildBeam();
    }

    function loadModel(k) {
      const def = MODEL_DEFS[k];
      const group = new THREE.Group(); group.visible = false;
      pivot.add(group);
      models[k] = { group, ready: false, def };
      window.unreal.readAsset(def.file).then((buf) => {
        new GLTFLoader().parse(buf, "", (gltf) => {
          // Markers along the barrel (the model's long +X axis) in model-local
          // space: the muzzle at the front face, a tip marker one length beyond.
          // As children of the mesh they ride every later transform, so the beam
          // always starts at the real gun tip and points down the real barrel.
          const lb = new THREE.Box3().setFromObject(gltf.scene);
          const cy = (lb.min.y + lb.max.y) / 2, cz = (lb.min.z + lb.max.z) / 2;
          const blen = lb.max.x - lb.min.x;
          const sign = def.nozzleSign || 1;             // which end the barrel exits
          const nose = sign > 0 ? lb.max.x : lb.min.x;
          const muzzleM = new THREE.Object3D(); muzzleM.position.set(nose, cy, cz);
          const tipM = new THREE.Object3D(); tipM.position.set(nose + sign * blen, cy, cz);
          gltf.scene.add(muzzleM, tipM);
          models[k].muzzleM = muzzleM; models[k].tipM = tipM;
          // Re-pose via makeBasis (maps each model-local axis to a world axis),
          // then center + scale the posed bounds to fill def.px.
          const holder = new THREE.Group();
          holder.quaternion.setFromRotationMatrix(
            new THREE.Matrix4().makeBasis(def.basis[0], def.basis[1], def.basis[2]));
          holder.add(gltf.scene);
          const box = new THREE.Box3().setFromObject(holder);
          const size = new THREE.Vector3(); box.getSize(size);
          const center = new THREE.Vector3(); box.getCenter(center);
          holder.position.sub(center);
          const wrap = new THREE.Group(); wrap.add(holder);
          wrap.scale.setScalar(def.px / (Math.max(size.x, size.y, size.z) || 1));
          group.add(wrap);
          models[k].ready = true;
          wake();
        }, (err) => console.error("[cursor] parse failed", k, err));
      }).catch((err) => console.error("[cursor] read failed", k, err));
    }

    // Red laser: a thin additive cylinder (unit height along +Y, base at origin)
    // with a fatter soft-glow child, plus a pool of additive spark points.
    function buildBeam() {
      const core = new THREE.CylinderGeometry(2.4, 2.4, 1, 8, 1, true).translate(0, 0.5, 0);
      beam = new THREE.Mesh(core, new THREE.MeshBasicMaterial({
        color: 0xff2a17, transparent: true, opacity: 0.9,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      const glow = new THREE.Mesh(new THREE.CylinderGeometry(6, 6, 1, 8, 1, true).translate(0, 0.5, 0),
        new THREE.MeshBasicMaterial({ color: 0xff6a44, transparent: true, opacity: 0.3,
          blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      beam.add(glow);
      beam.visible = false;
      scene.add(beam);
      const pg = new THREE.BufferGeometry();
      pg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(NSPARK * 3).fill(1e6), 3));
      sparks = new THREE.Points(pg, new THREE.PointsMaterial({
        color: 0xff7a33, size: 5, transparent: true, opacity: 0.95,
        blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: false }));
      sparks.visible = false;
      scene.add(sparks);
    }
    function orientBeam(a, b) {
      const dir = new THREE.Vector3().subVectors(b, a);
      const len = dir.length() || 0.0001;
      beam.position.copy(a);
      beam.scale.set(1, len, 1);
      beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    }
    function stepSparks(target, emit) {
      const now = performance.now();
      if (emit && target) for (let i = 0; i < 3 && spark.length < NSPARK; i++) {
        const a = Math.random() * Math.PI * 2, sp = 50 + Math.random() * 180;
        spark.push({ x: target.x, y: target.y, z: 2, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp + 30,
          born: now, life: 220 + Math.random() * 320 });
      }
      for (let i = spark.length - 1; i >= 0; i--) if (now - spark[i].born >= spark[i].life) spark.splice(i, 1);
      const pos = sparks.geometry.attributes.position.array;
      for (let i = 0; i < NSPARK; i++) {
        if (i < spark.length) {
          const s = spark[i], dt = (now - s.born) / 1000;
          pos[i * 3] = s.x + s.vx * dt; pos[i * 3 + 1] = s.y + s.vy * dt - 220 * dt * dt; pos[i * 3 + 2] = s.z;
        } else { pos[i * 3] = 1e6; pos[i * 3 + 1] = 1e6; pos[i * 3 + 2] = 0; }
      }
      sparks.geometry.attributes.position.needsUpdate = true;
      sparks.visible = spark.length > 0;
    }

    // Match renderer + ortho camera to the displayed #view rect (world units == CSS px).
    function fit() {
      const r = view.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      Object.assign(layer.style, {
        left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
      renderer.setPixelRatio(dpr);
      renderer.setSize(r.width, r.height, false);
      camera.left = -r.width / 2; camera.right = r.width / 2;
      camera.top = r.height / 2; camera.bottom = -r.height / 2;
      camera.near = -1000; camera.far = 1000;
      camera.updateProjectionMatrix();
      return r;
    }
    function swingProgress() {
      if (!swingAt) return 0;
      const k = (performance.now() - swingAt) / SWING_MS;
      if (k >= 1) { swingAt = 0; return 0; }
      return k;
    }
    function frame() {
      raf = 0;
      const m = shown && models[shown];
      if (!m || !m.ready) return;
      const r = fit();
      const def = m.def;
      for (const k in models) models[k].group.visible = (k === shown && inside);
      let beamOn = false;
      if (inside) {
        const tilt = Math.max(-1, Math.min(1, (px / r.width - 0.5) * 2));
        const punch = Math.sin(swingProgress() * Math.PI); // 0→1→0
        pivot.position.set(px - r.width / 2, -(py - r.height / 2) + def.anchorY, 0);
        pivot.rotation.set(def.basePitch - punch * 0.5, tilt * def.yaw, 0);
        pivot.scale.setScalar(1 + punch * 0.12);
        // Pistol: re-anchor the whole gun so the beam TIP lands exactly under the
        // cursor rather than being projected ~45px ahead of it. This lets the cut
        // reach every margin — including the bottom, which the forward beam could
        // never touch — while the gun trails behind the tip at its angle. Measure the
        // pivot→tip offset with the pivot at the origin (so it's pure rotation/scale),
        // then subtract it from the cursor position.
        if (shown === "pistol" && m.muzzleM) {
          pivot.position.set(0, 0, 0);
          const a0 = m.muzzleM.getWorldPosition(tmpA);
          const d0 = tmpB.copy(m.tipM.getWorldPosition(tmpC)).sub(a0).normalize();
          pivot.position.set(
            (px - r.width / 2) - (a0.x + d0.x * BEAM_LEN),
            -(py - r.height / 2) - (a0.y + d0.y * BEAM_LEN),
            0,
          );
        }
        if (shown === "pistol" && firing && m.muzzleM) {
          beamOn = true;
          // Beam runs the real 3D barrel line; its on-screen length foreshortens
          // naturally with the gun's angle (head-on → short → cut near the cursor;
          // angled → reaches out). Draw the projected endpoints in a front plane.
          const a = m.muzzleM.getWorldPosition(tmpA);
          const dir = tmpB.copy(m.tipM.getWorldPosition(tmpC)).sub(a).normalize();
          const bEnd = tmpD.copy(a).addScaledVector(dir, BEAM_LEN);
          const aS = tmpE.set(a.x, a.y, 2), bS = tmpF.set(bEnd.x, bEnd.y, 2);
          orientBeam(aS, bS);
          beam.material.opacity = 0.85 + Math.random() * 0.15; // flicker
          beam.scale.x = beam.scale.z = 1.3;
          stepSparks(bS, true); // sparks where the beam meets the overlay
        } else {
          stepSparks(null, false);
        }
      } else {
        stepSparks(null, false);
      }
      beam.visible = beamOn;
      renderer.render(scene, camera);
      // Keep animating while there's motion to render: a swing, a live beam, or sparks.
      if (inside && (swingAt || beamOn || spark.length)) raf = requestAnimationFrame(frame);
    }
    function wake() { if (shown && !raf) raf = requestAnimationFrame(frame); }
    function onMove(e) {
      const r = view.getBoundingClientRect();
      px = e.clientX - r.left; py = e.clientY - r.top;
      inside = px >= 0 && py >= 0 && px <= r.width && py <= r.height;
      wake();
    }
    function onLeave() { inside = false; wake(); }
    function use(key) {
      if (key === shown) return;
      const wasOn = !!shown;
      shown = key;
      layer.style.display = key ? "block" : "none";
      if (key) {
        if (!initStarted) init();
        if (!models[key]) loadModel(key);
        if (!wasOn) {
          window.addEventListener("mousemove", onMove);
          view.addEventListener("mouseleave", onLeave);
        }
        fit();
        wake();
      } else {
        firing = false; spark.length = 0;
        window.removeEventListener("mousemove", onMove);
        view.removeEventListener("mouseleave", onLeave);
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        if (renderer) renderer.clear();
      }
    }
    function swing() { swingAt = performance.now(); wake(); }
    function setFiring(on) { firing = on; wake(); }
    // Where the pistol's beam would end on screen for a pointer at (cx,cy) — the
    // muzzle plus the barrel's on-screen direction × BEAM_LEN, in view CSS px.
    // The laser cut/sparks land here (the beam's tip), not at the gun. null when
    // the pistol isn't shown/ready.
    function beamEndView(cx, cy) {
      const m = shown === "pistol" && models.pistol;
      if (!m || !m.ready || !m.muzzleM) return null;
      // The pistol is now anchored so its beam ends exactly at the cursor (see the
      // pin in frame()), so the cut point IS the cursor — every margin is reachable.
      return { x: cx, y: cy };
    }
    // Nozzle + flame-hit point for the current model at pointer (cx,cy), returned
    // in CANVAS (OSR) coordinates so the 2D fire/burn can use them directly. The
    // hit foreshortens with the gun's angle (real 3D barrel line projected).
    function aimPoints(cx, cy, len) {
      const m = shown && models[shown];
      if (!m || !m.ready || !m.muzzleM) return null;
      const r = view.getBoundingClientRect();
      const def = m.def;
      const tilt = Math.max(-1, Math.min(1, (cx / r.width - 0.5) * 2));
      pivot.position.set(cx - r.width / 2, -(cy - r.height / 2) + def.anchorY, 0);
      pivot.rotation.set(def.basePitch, tilt * def.yaw, 0);
      pivot.scale.setScalar(1);
      const a = m.muzzleM.getWorldPosition(tmpA);
      const dir = tmpB.copy(m.tipM.getWorldPosition(tmpC)).sub(a).normalize();
      const b = tmpD.copy(a).addScaledVector(dir, len);
      const sx = view.width / r.width, sy = view.height / r.height;
      return {
        nozzle: { x: (a.x + r.width / 2) * sx, y: (r.height / 2 - a.y) * sy },
        hit:    { x: (b.x + r.width / 2) * sx, y: (r.height / 2 - b.y) * sy },
      };
    }
    return { use, swing, setFiring, shownKey: () => shown, beamEndView, aimPoints };
  })();
  // Pick the model shown by whichever tool is armed (mutually exclusive): the
  // Hammer shows the mallet, the Laser shows the pistol, the Flamethrower its rig.
  function updateCursorModel() {
    if (hammerOn) modelCursor.use("mallet");
    else if (laserOn) modelCursor.use("pistol");
    else if (flameOn) modelCursor.use("flamethrower");
    else modelCursor.use(null);
  }

  // Sound effects — decoded with Web Audio from the bundled mp3s (readAsset →
  // ArrayBuffer → decodeAudioData), so no <audio> element or CSP media-src is
  // needed and playback is low-latency. Toggled from the drawer; the choice
  // persists in localStorage. When off, nothing decodes or plays.
  const sfx = (() => {
    const FILES = { laser: "laser-sound.mp3", glass: "glass.mp3", flame: "flamethrower.mp3" };
    const buffers = {};                 // key -> AudioBuffer | "loading" | null
    let ctx = null, enabled = true, loopNode = null;
    try { enabled = localStorage.getItem("sfx") !== "off"; } catch (e) {}
    function ensureCtx() {
      if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} }
      if (ctx && ctx.state === "suspended") ctx.resume(); // needs a user gesture; smashes/cuts are clicks
      return ctx;
    }
    function load(key) {
      if (!ctx || buffers[key]) return;
      buffers[key] = "loading";
      window.unreal.readAsset(FILES[key])
        .then((buf) => ctx.decodeAudioData(buf))
        .then((audio) => { buffers[key] = audio; })
        .catch((err) => { buffers[key] = null; console.error("[sfx] load failed", key, err); });
    }
    function play(key) { // one-shot (e.g. the glass shatter)
      if (!enabled || !ensureCtx()) return;
      const b = buffers[key];
      if (!b || b === "loading") { load(key); return; } // not ready yet — warm for next time
      const src = ctx.createBufferSource();
      src.buffer = b; src.connect(ctx.destination); src.start();
    }
    function loop(key) { // sustained sound that plays until stopLoop() (the laser cut)
      if (!enabled || !ensureCtx()) return;
      const b = buffers[key];
      if (!b || b === "loading") { load(key); return; }
      stopLoop();
      const src = ctx.createBufferSource();
      src.buffer = b; src.loop = true; src.connect(ctx.destination); src.start();
      loopNode = src;
    }
    function stopLoop() {
      if (loopNode) { try { loopNode.stop(); } catch (e) {} loopNode.disconnect(); loopNode = null; }
    }
    function setEnabled(on) {
      enabled = on;
      try { localStorage.setItem("sfx", on ? "on" : "off"); } catch (e) {}
      if (!on) stopLoop();                                 // kill any active cut sound
      else if (ensureCtx()) { load("laser"); load("glass"); load("flame"); }
    }
    // Decode up front (the context starts suspended without a gesture, which is
    // fine for decoding) so the first smash/cut/burn isn't silent.
    if (enabled && ensureCtx()) { load("laser"); load("glass"); load("flame"); }
    return { play, loop, stopLoop, setEnabled, isEnabled: () => enabled };
  })();
  const sfxToggle = document.getElementById("sfxtoggle");
  sfxToggle.classList.toggle("on", sfx.isEnabled());
  sfxToggle.addEventListener("click", () => {
    const on = !sfx.isEnabled();
    sfx.setEnabled(on);
    sfxToggle.classList.toggle("on", on);
  });

  // Laser mode: hold the mouse and carve a freehand shape out of the styled
  // overlay — sparks fly off the cut as it burns. The moment the stroke
  // reconnects with its start, the enclosed piece lets go and falls away
  // (hammer physics), leaving the real page showing through the hole until
  // the material heals back over it — the same cycle as a shatter.
  const LASER = {
    closeR: 16,    // px — how near the start point counts as "connected"
    minTravel: 90, // px of cutting before a close can trigger (no instant dots)
    cancelMs: 180, // burn-line fade-out on an abandoned cut
    holdMs: 2600,  // real page shown through the hole after the piece falls
    healMs: 2200,  // material fades back over the hole
  };
  const laserBtn = document.getElementById("laser");
  let laserOn = false;
  let lasers = [];    // cuts in flight — each heals on its own timeline
  let cutting = null; // the cut currently being dragged (phase "cut"), or null
  let laserRaf = 0;
  function laserPath(pts, close) {
    const path = new Path2D();
    path.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) path.lineTo(pts[i][0], pts[i][1]);
    if (close) path.closePath();
    return path;
  }
  function spawnSparks(s, x, y, n) {
    const t = performance.now();
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, sp = 60 + Math.random() * 280;
      s.sparks.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 90,
                      size: 1.5 + Math.random() * 2.5, // px half-width of the streak
                      born: t, life: 300 + Math.random() * 450 });
    }
  }
  // Sparks render as short streaks along their flight path (welding-spark
  // look), white-hot when young and cooling to orange as they fade.
  function drawSparks(s, t) {
    ctx.save();
    ctx.lineCap = "round";
    for (let i = s.sparks.length - 1; i >= 0; i--) {
      const p = s.sparks[i];
      const age = t - p.born;
      if (age > p.life) { s.sparks.splice(i, 1); continue; }
      const dt = age / 1000, k = 1 - age / p.life;
      const x = p.x + p.vx * dt, y = p.y + p.vy * dt + 0.5 * 900 * dt * dt;
      const vy = p.vy + 900 * dt; // current fall speed — streaks point along the arc
      ctx.strokeStyle = `rgba(255,${170 + Math.floor(75 * k)},${Math.floor(150 * k)},${k})`;
      ctx.lineWidth = p.size * (0.5 + 0.5 * k);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - p.vx * 0.035, y - vy * 0.035);
      ctx.stroke();
    }
    ctx.restore();
  }
  // White-hot core inside an orange glow — the cut line while the laser burns.
  function drawBurnLine(s, alpha) {
    if (s.pts.length < 2) return;
    const path = laserPath(s.pts, s.phase !== "cut" && s.phase !== "cancel");
    ctx.save();
    clipToOverlay(s);
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.shadowColor = "rgba(255,80,0,0.9)"; ctx.shadowBlur = 10;
    ctx.strokeStyle = `rgba(255,120,30,${0.85 * alpha})`; ctx.lineWidth = 3;
    ctx.stroke(path);
    ctx.shadowBlur = 0;
    ctx.strokeStyle = `rgba(255,245,200,${0.95 * alpha})`; ctx.lineWidth = 1.1;
    ctx.stroke(path);
    ctx.restore();
  }
  function startLaserCut(p) {
    cutting = { phase: "cut", pts: [[p.x, p.y]], sparks: [], travel: 0,
                seam: view.width * revealFrac, closedAt: 0, fellAt: 0, healAt: 0,
                cancelAt: 0, snap: null, piece: null };
    lasers.push(cutting);
    if (latestFrame) updateRawImg(latestFrame); // the hole shows the real page
    modelCursor.setFiring(true); // pistol beam intensifies + throws sparks
    sfx.loop("laser");           // sustained cut sound until the drag ends
    wakeLaser();
  }
  function extendLaserCut(p) {
    const s = cutting;
    if (!s) return;
    const [lx, ly] = s.pts[s.pts.length - 1];
    const d = Math.hypot(p.x - lx, p.y - ly);
    if (d < 3) return;
    s.travel += d;
    s.pts.push([p.x, p.y]);
    spawnSparks(s, p.x, p.y, 5);
    // Reconnected with the start — the piece lets go.
    const [sx, sy] = s.pts[0];
    if (s.travel > LASER.minTravel && Math.hypot(p.x - sx, p.y - sy) <= LASER.closeR) closeLaserCut();
  }
  function cancelLaserCut() {
    if (cutting) { cutting.phase = "cancel"; cutting.cancelAt = performance.now(); cutting = null; }
    modelCursor.setFiring(false);
    sfx.stopLoop();
  }
  function closeLaserCut() {
    modelCursor.setFiring(false);
    sfx.stopLoop();
    const s = cutting;
    if (!s) return;
    cutting = null;
    s.phase = "fall";
    s.closedAt = performance.now();
    // Snapshot the styled sheet — this is the piece that falls.
    const snap = document.createElement("canvas");
    snap.width = view.width; snap.height = view.height;
    const sc = snap.getContext("2d");
    if (curImg) sc.drawImage(curImg, 0, 0, view.width, view.height);
    else sc.drawImage(view, 0, 0);
    s.snap = snap;
    const xs = s.pts.map((q) => q[0]), ys = s.pts.map((q) => q[1]);
    s.piece = {
      cx: xs.reduce((a, b) => a + b, 0) / xs.length,
      cy: ys.reduce((a, b) => a + b, 0) / ys.length,
      top: Math.min(...ys), h: Math.max(...ys) - Math.min(...ys),
      vx: (Math.random() - 0.5) * 60, vy: -30 - Math.random() * 40,
      spin: (Math.random() - 0.5) * 1.6,
    };
    // A shower of sparks along the seam as it releases.
    for (const [px, py] of s.pts) if (Math.random() < 0.6) spawnSparks(s, px, py, 4);
    // The laser is free immediately — start another cut while this piece falls
    // and heals. Each cut lives in `lasers` and animates on its own timeline.
  }
  // Draw one cut for this frame; returns true once it has fully healed (remove it).
  function drawCut(s, t) {
    const W = view.width, H = view.height;
    const base = curImg || s.snap;
    if (s.phase === "cut" || s.phase === "cancel") {
      const k = s.phase === "cut" ? 1 : 1 - Math.min(1, (t - s.cancelAt) / LASER.cancelMs);
      drawBurnLine(s, k);
      drawSparks(s, t);
      return s.phase === "cancel" && k <= 0 && !s.sparks.length;
    }
    const hole = laserPath(s.pts, true);
    let done = false;
    ctx.save();
    clipToOverlay(s); // the cut only exists on the overlay side of the seam
    ctx.save();
    ctx.clip(hole);
    if (rawImg) ctx.drawImage(rawImg, 0, 0, W, H);
    else { ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H); }
    ctx.restore();
    if (s.phase === "fall") {
      const dt = (t - s.closedAt) / 1000;
      const dx = s.piece.vx * dt, dy = s.piece.vy * dt + 0.5 * SHATTER.g * dt * dt;
      if (s.piece.top + dy > H + s.piece.h) { s.phase = "hold"; s.fellAt = t; }
      else {
        ctx.save();
        ctx.translate(s.piece.cx + dx, s.piece.cy + dy);
        ctx.rotate(s.piece.spin * dt);
        ctx.translate(-s.piece.cx, -s.piece.cy);
        ctx.clip(hole);
        ctx.drawImage(s.snap, 0, 0);
        ctx.restore();
      }
      ctx.strokeStyle = "rgba(255,110,20,0.8)"; ctx.lineWidth = 2;
      ctx.stroke(hole); // the freshly cut edge still glows
    } else if (s.phase === "hold") {
      const k = 1 - Math.min(1, (t - s.fellAt) / LASER.holdMs); // ember cools
      ctx.strokeStyle = `rgba(255,110,20,${0.7 * k})`; ctx.lineWidth = 2;
      ctx.stroke(hole);
      if (t - s.fellAt >= LASER.holdMs) { s.phase = "heal"; s.healAt = t; }
    } else { // heal — the material fades back over the hole
      const k = Math.min(1, (t - s.healAt) / LASER.healMs);
      ctx.save();
      ctx.clip(hole);
      ctx.globalAlpha = k;
      if (base) ctx.drawImage(base, 0, 0, W, H);
      ctx.globalAlpha = 1;
      ctx.restore();
      if (k >= 1) done = true;
    }
    ctx.restore();
    drawSparks(s, t);
    return done;
  }
  function laserTick(t) {
    laserRaf = 0;
    if (!lasers.length) return;
    const W = view.width, H = view.height;
    // Redraw the styled sheet once; every in-flight cut composites over it, so
    // holes/heals are independent — cut a new piece while an older one is healing.
    if (curImg) ctx.drawImage(curImg, 0, 0, W, H);
    for (let i = lasers.length - 1; i >= 0; i--) if (drawCut(lasers[i], t)) lasers.splice(i, 1);
    if (!lasers.length) { if (revealFrac > 0) renderComposite(); return; }
    laserRaf = requestAnimationFrame(laserTick);
  }
  function wakeLaser() { if (!laserRaf) laserRaf = requestAnimationFrame(laserTick); }
  function setLaser(on) {
    laserOn = on;
    laserBtn.classList.toggle("on", on);
    if (on) {
      if (flashlightOn) setFlashlight(false);
      if (hammerOn) setHammer(false);
      if (flameOn) setFlamethrower(false);
      if (latestFrame) updateRawImg(latestFrame); // warm the raw side for the cut
    } else {
      cancelLaserCut();
    }
    updateCursorModel();                     // show/hide the 3D pistol cursor
    view.style.cursor = on ? "none" : "default"; // the pistol IS the cursor
  }
  laserBtn.addEventListener("click", () => setLaser(!laserOn));

  // ==========================================================================
  // Flamethrower — the 3D flamethrower model (modelCursor) is the cursor; while
  // firing it jets flame from the nozzle to a hit point (modelCursor.aimPoints),
  // burning an irregular hole through the AI paint to the real page. The hole
  // gets BURNT-PAPER edges: a charred dark rim plus a glowing ember rim derived
  // from the reveal MASK, which decays so the paint re-coats. flamethrower.mp3
  // loops while firing (started/stopped by the pointer handlers, like the laser).
  // ==========================================================================
  const flamethrower = (() => {
    const W = view.width, H = view.height;
    const mk = () => { const c = document.createElement("canvas"); c.width = W; c.height = H; return c; };
    const tmp = mk(), tctx = tmp.getContext("2d");        // reveal scratch
    const edge = mk(), ectx = edge.getContext("2d");      // ring-extraction scratch
    const cmask = mk(), cmctx = cmask.getContext("2d");   // combined mask (all strokes, weighted by heal)
    const HOLD_MS = 2200, FADE_MS = 4800, RMAX = 92, FLAME_LEN = 150, MAX_STROKES = 6;

    function blob(rgb) {
      const s = 64, c = document.createElement("canvas"); c.width = c.height = s;
      const g = c.getContext("2d"), gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      gr.addColorStop(0, `rgba(${rgb},1)`); gr.addColorStop(0.5, `rgba(${rgb},0.5)`); gr.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = gr; g.fillRect(0, 0, s, s); return c;
    }
    const SP_HOT = blob("255,248,208"), SP_MID = blob("255,148,30"), SP_COOL = blob("200,44,16"), SP_SMOKE = blob("48,44,42");

    let active = false, firing = false, raf = 0, mx = 0, my = 0;
    const fire = [], embers = [], smoke = [];
    // Each burn is its OWN stroke object so it heals on its own timeline (burn the
    // corner, wait, burn elsewhere → the first heals first). A stroke keeps its own
    // reveal mask + cached char/ember edge layers, and its own release time.
    let strokes = [], cur = null;

    function newStroke() {
      const s = { mask: mk(), charCv: mk(), emberCv: mk(), burnR: 22, firing: true, releaseAt: 0, k: 1 };
      s.mctx = s.mask.getContext("2d"); s.charCtx = s.charCv.getContext("2d"); s.emberCtx = s.emberCv.getContext("2d");
      strokes.push(s);
      while (strokes.length > MAX_STROKES) strokes.shift(); // cap memory; the oldest drops
      return s;
    }
    // Hard-edged stamp → a crisp torn hole (solid to 82% of the radius, soft only
    // in the last sliver) instead of a fuzzy blob.
    function stamp(mctx, x, y, rad, a) {
      const g = mctx.createRadialGradient(x, y, rad * 0.72, x, y, rad);
      g.addColorStop(0, `rgba(255,255,255,${a})`); g.addColorStop(0.82, `rgba(255,255,255,${a})`); g.addColorStop(1, "rgba(255,255,255,0)");
      mctx.fillStyle = g; mctx.beginPath(); mctx.arc(x, y, rad, 0, Math.PI * 2); mctx.fill();
    }
    function points() { // nozzle + hit in canvas coords (falls back to the raw cursor)
      const r = view.getBoundingClientRect();
      const ap = modelCursor.aimPoints(mx - r.left, my - r.top, FLAME_LEN);
      if (ap) return ap;
      const p = { x: (mx - r.left) * W / r.width, y: (my - r.top) * H / r.height };
      return { nozzle: p, hit: p };
    }
    function burn(hx, hy) { // many small jittered blobs → lumpy torn edge
      const s = cur; if (!s) return;
      s.burnR = Math.min(RMAX, s.burnR + 130 / 60);
      for (let i = 0; i < 6; i++) {
        const a = Math.random() * Math.PI * 2, rr = Math.random() * s.burnR * 0.6;
        stamp(s.mctx, hx + Math.cos(a) * rr, hy + Math.sin(a) * rr, s.burnR * (0.32 + Math.random() * 0.4), 0.95);
      }
    }
    function emit(now, nz, hit) { // flame jet from the nozzle toward the hit
      const R = cur ? cur.burnR : 40;
      const dx = hit.x - nz.x, dy = hit.y - nz.y, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
      for (let i = 0; i < 11; i++) {
        const t = Math.random(), perp = (Math.random() - 0.5), spd = 90 + Math.random() * 200;
        fire.push({ x: nz.x + dx * t + -uy * perp * 18, y: nz.y + dy * t + ux * perp * 18,
          vx: ux * spd + -uy * perp * 70, vy: uy * spd + ux * perp * 70 - 20,
          born: now, life: 300 + Math.random() * 340, size: 12 + Math.random() * 22 });
      }
      if (Math.random() < 0.6) embers.push({ x: hit.x + (Math.random() - 0.5) * R, y: hit.y,
        vx: (Math.random() - 0.5) * 120, vy: -(150 + Math.random() * 160), born: now, life: 450 + Math.random() * 500, size: 1.4 + Math.random() * 1.8 });
      if (Math.random() < 0.3) smoke.push({ x: hit.x + (Math.random() - 0.5) * R * 0.6, y: hit.y - R * 0.6,
        vx: (Math.random() - 0.5) * 20, vy: -(28 + Math.random() * 28), born: now, life: 900 + Math.random() * 700, size: 16 + Math.random() * 18 });
    }
    // A rim hugging a mask's hole edge: blur it (soft halo), tint, then punch the
    // sharp hole back out so only the ring around the edge survives.
    function ringLayer(m, blurPx, rgb) {
      ectx.save(); ectx.globalCompositeOperation = "source-over"; ectx.clearRect(0, 0, W, H);
      ectx.filter = `blur(${blurPx}px)`; ectx.drawImage(m, 0, 0); ectx.filter = "none";
      ectx.globalCompositeOperation = "source-in"; ectx.fillStyle = rgb; ectx.fillRect(0, 0, W, H);
      ectx.globalCompositeOperation = "destination-out"; ectx.drawImage(m, 0, 0); ectx.restore();
    }
    function buildEdges(s) { // crisp black torn edge + soft brown scorch; ember rim
      s.charCtx.clearRect(0, 0, W, H);
      ringLayer(s.mask, 20, "rgba(74,40,17,0.45)"); s.charCtx.drawImage(edge, 0, 0); // soft brown scorch (wide)
      ringLayer(s.mask, 7,  "rgba(40,21,10,0.8)");  s.charCtx.drawImage(edge, 0, 0); // mid char
      ringLayer(s.mask, 2,  "rgba(9,5,3,1)");        s.charCtx.drawImage(edge, 0, 0); // crisp near-black at the torn edge
      s.emberCtx.clearRect(0, 0, W, H);
      ringLayer(s.mask, 2, "rgba(255,150,34,1)");   s.emberCtx.drawImage(edge, 0, 0); // hot rim
    }
    function healK(s, now) { // 1 while firing, hold, then fade to 0 over ~7s total
      if (s.firing) return 1;
      const e = now - s.releaseAt;
      return e < HOLD_MS ? 1 : Math.max(0, 1 - (e - HOLD_MS) / FADE_MS);
    }
    function drawReveal(seam) { // one composite: all masks weighted by their heal
      if (!rawImg || !strokes.length) return;
      cmctx.globalCompositeOperation = "source-over"; cmctx.clearRect(0, 0, W, H);
      for (const s of strokes) { cmctx.globalAlpha = s.k; cmctx.drawImage(s.mask, 0, 0); }
      cmctx.globalAlpha = 1;
      tctx.globalCompositeOperation = "source-over"; tctx.clearRect(0, 0, W, H); tctx.drawImage(rawImg, 0, 0, W, H);
      tctx.globalCompositeOperation = "destination-in"; tctx.drawImage(cmask, 0, 0); tctx.globalCompositeOperation = "source-over";
      ctx.save(); ctx.beginPath(); ctx.rect(seam, 0, W - seam, H); ctx.clip(); ctx.drawImage(tmp, 0, 0); ctx.restore();
    }
    function drawEdges(seam) {
      ctx.save(); ctx.beginPath(); ctx.rect(seam, 0, W - seam, H); ctx.clip();
      for (const s of strokes) {
        ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = s.k; ctx.drawImage(s.charCv, 0, 0);
        ctx.globalCompositeOperation = "lighter"; ctx.globalAlpha = (s.firing ? 0.7 : 0.2) * s.k * (0.7 + Math.random() * 0.3); ctx.drawImage(s.emberCv, 0, 0);
      }
      ctx.restore();
    }
    function drawParticles(now) {
      ctx.save();
      for (const p of smoke) { const age = (now - p.born) / p.life, rad = p.size * (1 + age * 2.4); ctx.globalAlpha = Math.max(0, 1 - age) * 0.16; ctx.drawImage(SP_SMOKE, p.x - rad, p.y - rad, rad * 2, rad * 2); }
      ctx.globalCompositeOperation = "lighter";
      for (const p of fire) { const age = Math.min(1, (now - p.born) / p.life), sp = age < 0.32 ? SP_HOT : age < 0.66 ? SP_MID : SP_COOL, rad = p.size * (0.7 + age); ctx.globalAlpha = (1 - age) * 0.55; ctx.drawImage(sp, p.x - rad, p.y - rad, rad * 2, rad * 2); }
      for (const p of embers) { const age = Math.min(1, (now - p.born) / p.life), rad = p.size * 1.8; ctx.globalAlpha = (1 - age) * (0.55 + 0.45 * Math.sin(now * 0.04 + p.x)); ctx.drawImage(SP_HOT, p.x - rad, p.y - rad, rad * 2, rad * 2); }
      ctx.restore();
    }
    function integrate(arr, now, gy, turb) {
      for (let i = arr.length - 1; i >= 0; i--) { const p = arr[i]; if (now - p.born >= p.life) { arr.splice(i, 1); continue; }
        const dt = 0.016; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += gy * dt; if (turb) p.vx += (Math.random() - 0.5) * turb * dt; }
    }
    function tick(t) {
      raf = 0; const now = t;
      if (firing && cur) { const pt = points(); if (pt) { burn(pt.hit.x, pt.hit.y); emit(now, pt.nozzle, pt.hit); } buildEdges(cur); }
      integrate(fire, now, 42, 70); integrate(embers, now, 150, 0); integrate(smoke, now, 0, 26);
      for (let i = strokes.length - 1; i >= 0; i--) { const s = strokes[i]; s.k = healK(s, now); if (!s.firing && s.k <= 0.002) strokes.splice(i, 1); }
      renderComposite();
      const seam = W * revealFrac;
      drawReveal(seam);
      drawEdges(seam);
      drawParticles(now);
      const alive = firing || fire.length || embers.length || smoke.length || strokes.length;
      if (alive) raf = requestAnimationFrame(tick);
      else renderComposite();
    }
    function wake() { if (active && !raf) raf = requestAnimationFrame(tick); }
    function down(e) { firing = true; mx = e.clientX; my = e.clientY; cur = newStroke(); if (latestFrame) updateRawImg(latestFrame); wake(); }
    function move(e) { if (firing) { mx = e.clientX; my = e.clientY; } }
    function up() { firing = false; if (cur) { cur.firing = false; cur.releaseAt = performance.now(); cur = null; } }
    function setActive(on) {
      active = on; firing = false; cur = null; strokes = [];
      if (on) { if (latestFrame) updateRawImg(latestFrame); }
      else { fire.length = embers.length = smoke.length = 0; if (raf) { cancelAnimationFrame(raf); raf = 0; } renderComposite(); }
    }
    return { setActive, down, move, up, busy: () => !!raf };
  })();
  const flameBtn = document.getElementById("flame");
  let flameOn = false;
  function setFlamethrower(on) {
    flameOn = on;
    flameBtn.classList.toggle("on", on);
    flamethrower.setActive(on);
    if (on) { // one peek tool at a time
      if (flashlightOn) setFlashlight(false);
      if (hammerOn) setHammer(false);
      if (laserOn) setLaser(false);
      if (latestFrame) updateRawImg(latestFrame);
    } else {
      sfx.stopLoop();
    }
    updateCursorModel();                       // show/hide the 3D flamethrower cursor
    view.style.cursor = on ? "none" : "default";
  }
  flameBtn.addEventListener("click", () => setFlamethrower(!flameOn));

  function toolsReady() {
    updateToolAvailability();
    positionReveal(); // un-hide the reveal grip
  }
  // The hammer and magnifier act ON the AI overlay, so they're only usable while
  // some overlay is visible. Pulled fully back (curtain at the right), there's
  // nothing to smash or peek under — disable both, and drop either if active.
  // Called whenever the curtain moves, so the buttons track the drag live.
  function updateToolAvailability() {
    if (!styledReady) return; // stay disabled until the first styled frame
    // System pages (webcam intro) are bare — no AI overlay on them, so there's
    // nothing to smash, magnify, or pull aside.
    const has = overlayVisible() && !display.isSystem;
    flashBtn.disabled = !has;
    hammerBtn.disabled = !has;
    laserBtn.disabled = !has;
    flameBtn.disabled = !has;
    quickToolBtn.disabled = !has;
    if (!has) {
      if (flashlightOn) setFlashlight(false);
      if (hammerOn) setHammer(false);
      if (laserOn) setLaser(false);
      if (flameOn) setFlamethrower(false);
    }
  }
  function positionReveal() {
    if (!styledReady || display.isSystem) { revealGrip.style.display = "none"; return; }
    updateToolAvailability();
    const r = view.getBoundingClientRect();
    // The grip rides the pointer (revealTarget); the seam catches up to it.
    const x = r.left + r.width * revealTarget;
    const parked = revealTarget <= 0.001 && revealFrac <= 0.001;
    revealGrip.style.display = "flex";
    revealGrip.classList.toggle("parked", parked);
    Object.assign(revealGrip.style, { left: (x - 12) + "px", top: (r.top + r.height / 2 - 12) + "px" });
  }
  revealGrip.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (latestFrame) updateRawImg(latestFrame); // warm the raw side immediately
    revealDragging = true;
    wakeCloth();
    const move = (ev) => {
      const r = view.getBoundingClientRect();
      revealTarget = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
      if (revealTarget < 0.02) revealTarget = 0; // snap shut at the edge
      if (revealTarget > CURTAIN_FULL) revealTarget = 1; // snap fully-back at the edge
      positionReveal();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", () => {
      revealDragging = false;
      window.removeEventListener("pointermove", move);
    }, { once: true });
  });
  positionReveal();

  // fal API key modal (first-run onboarding + change-key from the dev panel).
  const keymodal = document.getElementById("keymodal");
  const keyInput = document.getElementById("key-input");
  const keySave = document.getElementById("key-save");
  const keyCancel = document.getElementById("key-cancel");
  const keyError = document.getElementById("key-error");
  document.getElementById("key-link").addEventListener("click", (e) => {
    e.preventDefault();
    window.unreal.openExternal("https://fal.ai/dashboard/keys");
  });
  // Creator byline link → open the personal site in the OS default browser.
  const creatorLink = document.getElementById("creator-link");
  if (creatorLink) creatorLink.addEventListener("click", (e) => {
    e.preventDefault();
    window.unreal.openExternal("https://jessewaites.com");
  });
  const keyBrand = document.getElementById("key-brand");
  const keyTitle = document.getElementById("key-title");
  const keySub = document.getElementById("key-sub");
  // How the key is actually stored, resolved from the main process before the
  // modal is shown, so the copy never claims keychain encryption we couldn't do.
  let storageNote = "Stored locally on this machine, encrypted with your OS keychain.";
  function promptForKey({ cancelable = false, prefill = "", onboarding = false } = {}) {
    return new Promise((resolve) => {
      keyError.textContent = "";
      keyInput.value = prefill;
      keyCancel.hidden = !cancelable;
      keymodal.classList.toggle("onboarding", onboarding);
      keyBrand.hidden = !onboarding;
      if (onboarding) {
        keyTitle.textContent = "Welcome 👋 Let's get you set up";
        keySub.innerHTML = "Browse the real web, restyled in realtime. First, add your <strong>fal.ai</strong> API key — it powers the rendering. " + storageNote;
        keySave.textContent = "Save & Start";
      } else {
        keyTitle.textContent = "Enter your fal.ai API key";
        keySub.innerHTML = "The realtime style rendering runs on <strong>fal.ai</strong>. Paste your key. " + storageNote;
        keySave.textContent = "Save";
      }
      keymodal.hidden = false;
      keyInput.focus();
      const finish = (val) => {
        keySave.removeEventListener("click", onSave);
        keyCancel.removeEventListener("click", onCancel);
        keyInput.removeEventListener("keydown", onKey);
        keymodal.hidden = true;
        resolve(val);
      };
      const onSave = async () => {
        const v = keyInput.value.trim();
        if (!v) { keyError.textContent = "Please paste a key."; return; }
        try { await window.unreal.setFalKey(v); } catch (_) {}
        finish(v);
      };
      const onCancel = () => finish(null);
      const onKey = (e) => {
        if (e.key === "Enter") onSave();
        else if (e.key === "Escape" && cancelable) onCancel();
      };
      keySave.addEventListener("click", onSave);
      keyCancel.addEventListener("click", onCancel);
      keyInput.addEventListener("keydown", onKey);
    });
  }

  // Pipeline.
  let loop, falClient;
  // Resolve real storage state before any key modal so the copy is honest.
  try {
    if (!(await window.unreal.storageEncrypted())) {
      storageNote = "Stored locally on this machine. Your OS keychain isn't available, so the key is saved unencrypted in the app's data folder.";
    }
  } catch (_) {}
  let key = await window.unreal.getFalKey();
  if (!key) key = await promptForKey({ onboarding: true }); // first-run welcome screen
  status.textContent = key
    ? "Loading the AI model… (BTW the first load can take a while)"
    : "⚠ no fal key — open the dev panel to add one";

  // Cold-start notice: shown every launch (the warm-up is real every time and
  // can't be helped). Dismiss with the button, or it closes itself the moment
  // the first styled frame proves the model is ready.
  const warmupModal = document.getElementById("warmupmodal");
  document.getElementById("warmup-ok").addEventListener("click", () => { warmupModal.hidden = true; });
  if (key) warmupModal.hidden = false;

  let lastResultAt = Date.now();
  let reconnecting = false;
  let everConnected = false;
  let awaitingReady = true; // waiting for the first styled frame (cold start / reconnect)
  let rendering = true; // dev Stop/Start toggle — false = don't send frames to fal
  // What the status bar shows when nothing transient is happening: empty while
  // rendering, the stopped notice otherwise. Every writer that "clears" the
  // status restores this instead, so the stopped notice survives in-flight fal
  // results and expiring toasts until the user presses Play.
  const STOPPED_MSG = "⏸ Stopped, press Play to resume";
  const idleStatus = () => (rendering ? "" : STOPPED_MSG);
  let inspecting = false; // inspect-overlay mode (from right-click → Inspect Element)
  // Reconnect backoff: each realtime connection holds fal concurrency slots, and
  // a stalled one doesn't release them instantly. Hammering reconnect (the old
  // flat 20s) leaks connections until the account's concurrency cap is blown,
  // after which every new socket is starved — a death spiral. So we back off
  // exponentially and stop after a few tries to let the slots drain.
  let reconnectAttempts = 0;
  let reconnectStopped = false;
  function resetReconnect() { reconnectAttempts = 0; reconnectStopped = false; }

  const retryBtn = document.getElementById("retryfal");
  // Classify a fal error into a clear, actionable message. fal surfaces errors as
  // ApiError { message, status }. Credits and auth failures are TERMINAL — retrying
  // can't fix them — so we stop the reconnect loop and tell the user what to do.
  // (Balance exhaustion often arrives as silence instead; the watchdog covers that.)
  function classifyFalError(err) {
    const m = String((err && err.message) || err || "");
    const s = err && err.status;
    if (s === 402 || /\bbalance\b|\bcredit|insufficient|exhaust|out of funds|payment required/i.test(m))
      return { terminal: true, text: "You're out of fal credits. Add credits at fal.ai/dashboard, then reload." };
    if (s === 401 || s === 403 || /unauthorized|forbidden|invalid.*(key|token|credential)|api.?key/i.test(m))
      return { terminal: true, text: "Your fal API key was rejected. Update it in the dev panel, then reload." };
    if (s === 429 || /concurrency|too many|rate.?limit/i.test(m))
      return { terminal: false, text: "Over your fal rate/concurrency limit — close other sessions or wait a minute." };
    return null; // transient / unknown — let the reconnect watchdog handle it
  }

  function connectFal() {
    return createFalClient({
      onResult: (uri) => {
        bootLog("first styled result from fal");
        lastResultAt = Date.now();
        everConnected = true;
        reconnecting = false;
        resetReconnect(); // a frame arrived — the connection is healthy again
        retryBtn.hidden = true;
        status.textContent = idleStatus();
        if (awaitingReady) {
          awaitingReady = false;
          warmupModal.hidden = true; // the wait is over — no need to keep explaining it
          const mat = (styleSel.selectedOptions[0] && styleSel.selectedOptions[0].textContent) || "your aesthetic";
          console.log("[notify] first styled frame — firing OS 'ready' notification");
          window.unreal.notify({ title: "Aesthetic Browser is ready", body: `Your page is now rendering in ${mat}.` });
        }
        loop.notifyResult(uri);
      },
      onError: (err) => {
        loop.notifyError();
        const m = String((err && err.message) || err);
        console.error("[fal]", err);
        if (/image_size|landscape|size/i.test(m) && imageSize !== "square") { imageSize = "square"; return; }
        // Credits / auth / rate-limit: name the real cause immediately (even mid-
        // session), and on a TERMINAL error stop reconnecting — a rebuilt socket
        // fails identically until the user acts. Navigating/reloading resets it.
        const c = classifyFalError(err);
        if (c) {
          status.textContent = "⚠ " + c.text;
          if (c.terminal) { reconnectStopped = true; retryBtn.hidden = false; try { falClient.close(); } catch (_) {} }
          return;
        }
        // During the initial cold start, surface the error instead of sitting on
        // "warming up…" forever (e.g. a bad API key would otherwise look identical).
        if (!everConnected) status.textContent = "⚠ fal error: " + m.slice(0, 120);
        // Other errors: let the reconnect watchdog below rebuild the socket.
      },
      config: { credentials: key, suppressLocalCredentialsWarning: true },
    });
  }

  falClient = connectFal();

  bootLog("key " + (key ? "present (" + key.length + " chars)" : "MISSING"));
  loop = createRenderLoop({
    grabFrame: () => latestFrame,
    send: (frame, p) => { bootLog("first frame sent to fal"); falClient.send(frame, p); },
    drawResult,
    getParams,
    onFps: (n) => { fps.textContent = String(n); },
    targetFps: 10,
    // Pipeline two frames at once: overlaps fal's network round-trip (which is
    // the real bottleneck, ~370ms of RTT vs. ~110ms of compute) to lift styled
    // FPS ~2→3 with no quality cost. Tunable live in dev mode.
    maxInFlight: 2,
  });
  loop.start();

  // Auto-reconnect with exponential backoff. If styled frames stop arriving,
  // rebuild the connection — but space retries out (and cap them), because each
  // stalled connection ties up fal concurrency slots that take time to drain.
  // Backing off lets them drain instead of piling up past the account's cap.
  const RECONNECT_BASE_MS = 20000;   // first retry after ~20s of silence
  const RECONNECT_MAX_MS = 120000;   // cap the backoff gap at 2 min
  const COLD_GRACE_MS = 10000;       // extra slack for the very first handshake
  const MAX_RECONNECTS = 5;          // then stop and tell the user, rather than spiral
  function reconnectWaitMs() {
    const cold = everConnected ? 0 : COLD_GRACE_MS;
    return cold + Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * Math.pow(2, reconnectAttempts));
  }
  setInterval(() => {
    if (!key) return;
    if (!rendering) return;       // paused via dev toggle — don't rebuild the socket
    if (display.isBlank) return;  // parked on the new-tab page — nothing is being sent
    if (reconnectStopped) return; // gave up — waiting on the user to navigate/reload
    const silent = Date.now() - lastResultAt;
    if (silent < reconnectWaitMs()) return;
    if (reconnectAttempts >= MAX_RECONNECTS) {
      // Stop hammering — the most likely cause of sustained silence (with a valid
      // token) is being over the fal concurrency limit; more sockets make it worse.
      reconnectStopped = true;
      try { falClient.close(); } catch (_) {}
      status.textContent = "fal stopped responding — you may be out of credits or over your concurrency limit. Check fal.ai/dashboard, then retry.";
      retryBtn.hidden = false;
      console.warn(`[fal] gave up after ${MAX_RECONNECTS} silent reconnects — backing off. Silence with a valid key usually means out of credits or over the concurrency limit (check the dashboard). Navigate or reload to retry.`);
      return;
    }
    reconnectAttempts++;
    reconnecting = true;
    awaitingReady = true;         // notify again once frames come back after this warm-up
    display.beginWarmup();        // show the real page during the warm-up, then paint over
    status.textContent = `reconnecting to fal… (attempt ${reconnectAttempts}/${MAX_RECONNECTS})`;
    console.warn(`[fal] no styled frames for ${Math.round(silent / 1000)}s — rebuilding socket (attempt ${reconnectAttempts}/${MAX_RECONNECTS}, next backoff ~${Math.round(reconnectWaitMs() / 1000)}s)`);
    loop.noteReconnect();
    try { falClient.close(); } catch (_) {}
    falClient = connectFal();
    loop.notifyError();          // clear the in-flight guard so it resends immediately
    lastResultAt = Date.now();   // restart the (now longer) backoff window
  }, 2000);

  // Manual retry (status-bar button) — shown when we stopped auto-reconnecting on a
  // terminal error (credits/auth) or after the watchdog gave up. Rebuilds the socket
  // from a clean backoff: the same recovery a navigation does, without leaving the page.
  function retryFal() {
    retryBtn.hidden = true;
    resetReconnect();
    reconnecting = true;
    awaitingReady = true;
    display.beginWarmup();
    status.textContent = "reconnecting to fal…";
    loop.noteReconnect();
    try { falClient.close(); } catch (_) {}
    falClient = connectFal();
    loop.notifyError();
    lastResultAt = Date.now();
  }
  retryBtn.addEventListener("click", retryFal);

  // Bookmarks bar + star favoriting. The bar is a single persisted list seeded
  // with these defaults; the address-bar star adds/removes the current page.
  const DEFAULT_LINKS = [
    { label: "Reddit", url: "https://www.reddit.com" },
    { label: "Instagram", url: "https://www.instagram.com" },
    { label: "Wikipedia", url: "https://www.wikipedia.org" },
    { label: "The Guardian", url: "https://www.theguardian.com/us" },
  ];
  const normUrl = (u) => {
    try { const x = new URL(u); return (x.origin + x.pathname).replace(/\/$/, "").toLowerCase(); }
    catch (_) { return String(u || "").replace(/\/$/, "").toLowerCase(); }
  };
  const BM_KEY = "gub:bookmarks";
  const MAX_BOOKMARKS = 20; // hard cap so the bar can't be broken by hoarding
  const COMPACT_AT = 10;    // past this many, drop labels and show favicons only
  const isPinned = () => false; // no permanent bookmark anymore — all are deletable
  function loadBookmarks() {
    let list = null;
    try { const s = localStorage.getItem(BM_KEY); if (s) list = JSON.parse(s); } catch (_) {}
    if (!Array.isArray(list)) list = DEFAULT_LINKS.slice();
    return list.filter((b) => b && b.url).slice(0, MAX_BOOKMARKS);
  }
  function saveBookmarks() { try { localStorage.setItem(BM_KEY, JSON.stringify(bookmarksList)); } catch (_) {} }
  let bookmarksList = loadBookmarks();
  // One-time migration: drop the old force-pinned Jesse Waites bookmark now that
  // pinning is gone, and persist so it stays gone (re-addable like any other).
  if (!localStorage.getItem("gub:unpinned")) {
    bookmarksList = bookmarksList.filter((b) => normUrl(b.url) !== normUrl("https://jessewaites.com"));
    try { localStorage.setItem("gub:unpinned", "1"); } catch (_) {}
    saveBookmarks();
  }

  const isFav = (u) => !!u && bookmarksList.some((b) => normUrl(b.url) === normUrl(u));
  const labelFor = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (_) { return u; } };

  const bookmarks = document.getElementById("bookmarks");
  function renderBookmarks() {
    bookmarks.innerHTML = "";
    // Favicon-only once the bar gets crowded; labels move into tooltips.
    bookmarks.classList.toggle("compact", bookmarksList.length > COMPACT_AT);
    bookmarksList.forEach((link) => {
      let host = ""; try { host = new URL(link.url).hostname; } catch (_) {}
      const b = document.createElement("button");
      b.className = "bookmark" + (isPinned(link.url) ? " pinned" : "");
      b.__link = link;
      b.title = link.label;
      const img = document.createElement("img");
      img.src = `https://www.google.com/s2/favicons?domain=${host}&sz=32`;
      img.alt = ""; img.draggable = false;
      const span = document.createElement("span");
      span.textContent = link.label;
      b.append(img, span);
      b.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const idx = Array.prototype.indexOf.call(bookmarks.children, b);
        window.unreal.showBookmarkMenu({ index: idx, label: link.label, pinned: isPinned(link.url) });
      });
      bookmarks.appendChild(b);
    });
  }
  renderBookmarks();

  // Pointer-based sortable: grab one bookmark, a floating clone follows the
  // cursor while the rest slide out of the way (FLIP). A plain click (no drag)
  // navigates. Fixes the old HTML5-DnD behavior (native image-drag / whole-row ghost).
  let bmDrag = null;
  function flipMove(node, ref) {
    const kids = Array.prototype.slice.call(bookmarks.children);
    const firsts = kids.map((el) => [el, el.getBoundingClientRect().left]);
    bookmarks.insertBefore(node, ref);
    for (const [el, first] of firsts) {
      if (el === node) continue;
      const delta = first - el.getBoundingClientRect().left;
      if (!delta) continue;
      el.style.transition = "none";
      el.style.transform = `translateX(${delta}px)`;
      requestAnimationFrame(() => {
        el.style.transition = "transform 0.18s ease";
        el.style.transform = "";
      });
    }
  }
  function onBmMove(e) {
    if (!bmDrag) return;
    if (bmDrag.btn.classList.contains("pinned")) return; // pin never moves (click still navigates)
    const dx = e.clientX - bmDrag.startX, dy = e.clientY - bmDrag.startY;
    if (!bmDrag.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      bmDrag.moved = true;
      const r = bmDrag.btn.getBoundingClientRect();
      bmDrag.offsetX = bmDrag.startX - r.left;
      bmDrag.offsetY = bmDrag.startY - r.top;
      const clone = bmDrag.btn.cloneNode(true);
      clone.classList.add("bookmark-clone");
      clone.style.width = r.width + "px";
      clone.style.height = r.height + "px";
      document.body.appendChild(clone);
      bmDrag.clone = clone;
      bmDrag.btn.classList.add("drag-placeholder");
    }
    bmDrag.clone.style.left = (e.clientX - bmDrag.offsetX) + "px";
    bmDrag.clone.style.top = (e.clientY - bmDrag.offsetY) + "px";
    let ref = null;
    for (const el of bookmarks.children) {
      if (el === bmDrag.btn) continue;
      if (el.classList.contains("pinned")) continue; // nothing can land before the pin
      const rr = el.getBoundingClientRect();
      if (e.clientX < rr.left + rr.width / 2) { ref = el; break; }
    }
    if (ref !== bmDrag.btn && ref !== bmDrag.btn.nextSibling) flipMove(bmDrag.btn, ref);
  }
  // Tear down a drag: detach listeners, remove the floating clone, un-dim the
  // placeholder. Every exit path (drop, cancel, lost pointer) goes through here
  // so a clone can never be stranded mid-air.
  function finishBmDrag() {
    window.removeEventListener("pointermove", onBmMove);
    window.removeEventListener("pointerup", onBmUp);
    window.removeEventListener("pointercancel", onBmCancel);
    const d = bmDrag; bmDrag = null;
    if (d) {
      if (d.clone) d.clone.remove();
      d.btn.classList.remove("drag-placeholder");
    }
    return d;
  }
  function onBmUp(e) {
    const d = finishBmDrag();
    if (!d) return;
    if (!d.moved) {
      if (d.btn.__link) {
        // Chrome-style: Cmd/Ctrl+click opens the bookmark in a background tab
        // (add Shift to jump straight to it); a plain click navigates this tab.
        if (e && (e.metaKey || e.ctrlKey)) window.unreal.newTab(d.btn.__link.url, !!e.shiftKey);
        else { window.unreal.navigate(d.btn.__link.url); view.focus(); }
      }
      return;
    }
    bookmarksList = Array.prototype.map.call(bookmarks.children, (el) => el.__link).filter(Boolean);
    saveBookmarks();
    renderBookmarks();
    updateStar();
  }
  function onBmCancel() {
    // Aborted drag (OS stole the gesture, pointer lost): snap back, no reorder.
    const d = finishBmDrag();
    if (d && d.moved) renderBookmarks();
  }
  bookmarks.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const btn = e.target.closest(".bookmark");
    if (!btn) return;
    // Belt-and-suspenders: sweep up any clone a past drag failed to clean.
    document.querySelectorAll(".bookmark-clone").forEach((el) => el.remove());
    // Capture the pointer so the release is delivered even if it happens
    // outside the window — without this, an off-window mouseup strands the drag.
    try { btn.setPointerCapture(e.pointerId); } catch (_) {}
    bmDrag = { btn, startX: e.clientX, startY: e.clientY, moved: false, clone: null, offsetX: 0, offsetY: 0 };
    window.addEventListener("pointermove", onBmMove);
    window.addEventListener("pointerup", onBmUp);
    window.addEventListener("pointercancel", onBmCancel);
  });

  // Native bookmark menu actions (Open / Delete), dispatched from main.
  window.unreal.onBookmarkAction((a) => {
    if (!a || a.index == null) return;
    if (a.type === "delete" && a.index >= 0 && a.index < bookmarksList.length) {
      if (isPinned(bookmarksList[a.index].url)) return; // belt-and-suspenders
      bookmarksList.splice(a.index, 1); saveBookmarks(); renderBookmarks(); updateStar();
    } else if (a.type === "open") {
      const link = bookmarksList[a.index];
      if (link) { window.unreal.navigate(link.url); view.focus(); }
    }
  });

  // Address-bar star: filled = current page is bookmarked.
  const star = document.getElementById("star");
  let currentUrl = "";
  const STAR_PATH = "M11.48 3.499a.562.562 0 0 1 1.04 0l2.125 5.111a.563.563 0 0 0 .475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 0 0-.182.557l1.285 5.385a.562.562 0 0 1-.84.61l-4.725-2.885a.562.562 0 0 0-.586 0L6.982 20.54a.562.562 0 0 1-.84-.61l1.285-5.386a.562.562 0 0 0-.182-.557l-4.204-3.602a.562.562 0 0 1 .321-.988l5.518-.442a.563.563 0 0 0 .475-.345L11.48 3.5Z";
  function starSvg(filled) {
    const c = filled ? "#d98a1f" : "currentColor";
    return `<svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" fill="${filled ? "#d98a1f" : "none"}" viewBox="0 0 24 24" stroke-width="1.5" stroke="${c}" style="vertical-align:middle"><path stroke-linecap="round" stroke-linejoin="round" d="${STAR_PATH}" /></svg>`;
  }
  function updateStar() {
    const fav = isFav(currentUrl);
    star.innerHTML = starSvg(fav);
    star.title = isPinned(currentUrl) ? "Pinned bookmark" : fav ? "Remove bookmark" : "Bookmark this page";
    star.disabled = !currentUrl;
  }
  function flashStatus(msg) {
    status.textContent = msg;
    setTimeout(() => { if (status.textContent === msg) status.textContent = idleStatus(); }, 2500);
  }
  // OS notification was refused (unpackaged dev builds can't register with
  // macOS's notification center) — surface the message in-app instead.
  window.unreal.onNotifyFallback((p) => flashStatus(`🔔 ${p.body || p.title}`));
  star.addEventListener("click", () => {
    if (!currentUrl) return;
    if (isFav(currentUrl)) {
      if (isPinned(currentUrl)) return; // the creator's pin stays
      bookmarksList = bookmarksList.filter((b) => normUrl(b.url) !== normUrl(currentUrl));
    } else {
      if (bookmarksList.length >= MAX_BOOKMARKS) { flashStatus(`bookmark limit reached (${MAX_BOOKMARKS})`); return; }
      bookmarksList.push({ label: labelFor(currentUrl), url: currentUrl });
    }
    saveBookmarks(); renderBookmarks(); updateStar();
  });
  updateStar();

  // --- Site-info panel: Chrome-style lock icon + connection popover ----------
  const siteinfo = document.getElementById("siteinfo");
  const siteinfopop = document.getElementById("siteinfopop");
  const siHost = document.getElementById("si-host");
  const siIco = document.getElementById("si-ico");
  const siTitle = document.getElementById("si-title");
  const siSub = document.getElementById("si-sub");
  const siClose = document.getElementById("si-close");
  const siSvg = (path, sw = 1.7) => `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="none" viewBox="0 0 24 24" stroke-width="${sw}" stroke="currentColor" style="vertical-align:middle"><path stroke-linecap="round" stroke-linejoin="round" d="${path}" /></svg>`;
  const LOCK_SVG = siSvg("M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z");
  const WARN_SVG = siSvg("M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z");
  const FILE_SVG = siSvg("M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z");
  let siteInfoState = null;
  function siteInfoFor(url) {
    if (!url) return null; // blank / new-tab page — no site to describe
    let u; try { u = new URL(url); } catch (_) { return null; }
    if (u.protocol === "https:") return { state: "secure", host: u.hostname, icon: LOCK_SVG,
      title: "Connection is secure",
      sub: "Your information (for example, passwords or credit card numbers) is private when it's sent to this site." };
    if (u.protocol === "http:") return { state: "insecure", host: u.hostname, icon: WARN_SVG,
      title: "Connection is not secure",
      sub: "You shouldn't enter sensitive information on this site (for example, passwords or credit cards)." };
    if (u.protocol === "file:") return { state: "local", host: "Local file", icon: FILE_SVG,
      title: "This is a local page", sub: "Files opened from this device aren't sent over a network." };
    return { state: "local", host: u.hostname || u.protocol.replace(":", ""), icon: FILE_SVG,
      title: "Page information", sub: url };
  }
  function fillSiteInfoPop() {
    const info = siteInfoState; if (!info) return;
    siHost.textContent = info.host;
    siIco.innerHTML = info.icon;
    siTitle.textContent = info.title;
    siSub.textContent = info.sub;
    siteinfopop.classList.toggle("insecure", info.state === "insecure");
  }
  function openSiteInfo() {
    if (siteinfo.disabled || !siteInfoState) return;
    fillSiteInfoPop();
    siteinfopop.hidden = false;
    const r = siteinfo.getBoundingClientRect();
    siteinfopop.style.left = Math.round(r.left) + "px";
    siteinfopop.style.top = Math.round(r.bottom + 6) + "px";
  }
  function closeSiteInfo() { siteinfopop.hidden = true; }
  function updateSiteInfo() {
    siteInfoState = siteInfoFor(currentUrl);
    if (!siteInfoState) { siteinfo.disabled = true; siteinfo.innerHTML = LOCK_SVG; siteinfo.title = "View site information"; closeSiteInfo(); return; }
    siteinfo.disabled = false;
    siteinfo.innerHTML = siteInfoState.icon;
    siteinfo.title = siteInfoState.title;
    if (!siteinfopop.hidden) fillSiteInfoPop(); // live-refresh an open panel
  }
  siteinfo.addEventListener("click", (e) => { e.stopPropagation(); siteinfopop.hidden ? openSiteInfo() : closeSiteInfo(); });
  siClose.addEventListener("click", closeSiteInfo);
  document.addEventListener("click", (e) => {
    if (!siteinfopop.hidden && !siteinfopop.contains(e.target) && !siteinfo.contains(e.target)) closeSiteInfo();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSiteInfo(); });
  updateSiteInfo();

  // Page light/dark toggle — drives the browsed page's prefers-color-scheme.
  // Icon shows what a click switches TO. Starts on "system" (no forcing).
  const themeBtn = document.getElementById("theme");
  const MOON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" style="vertical-align:middle"><path stroke-linecap="round" stroke-linejoin="round" d="M21.752 15.002A9.72 9.72 0 0 1 18 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 0 0 3 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 0 0 9.002-5.998Z" /></svg>`;
  const SUN = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" style="vertical-align:middle"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-.386 6.364-1.591-1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z" /></svg>`;
  let pageDark = false;
  themeBtn.innerHTML = MOON; // click to go dark
  themeBtn.onclick = () => {
    pageDark = !pageDark;
    window.unreal.setTheme(pageDark ? "dark" : "light");
    themeBtn.innerHTML = pageDark ? SUN : MOON;
    themeBtn.title = pageDark ? "Switch page to light" : "Switch page to dark";
  };

  // Toolbar.
  back.onclick = () => window.unreal.goBack();
  fwd.onclick = () => window.unreal.goForward();
  // Shift+click = hard reload (bypass the HTTP cache), like Chrome.
  reload.onclick = (e) => window.unreal.reload(e.shiftKey);
  addr.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { window.unreal.navigate(addr.value); view.focus(); }
  });

  // Tab strip. Only the active tab is rendered by fal; switching just changes
  // which OSR page feeds the canvas.
  const tabstrip = document.getElementById("tabstrip");
  function renderTabs(list) {
    // Per-tab material: restore the newly-active tab's material, or record the
    // current one for a tab we haven't seen (new tabs inherit what's selected).
    const act = list.find((t) => t.active);
    if (act && act.id !== activeTabId) {
      activeTabId = act.id;
      const want = tabMaterials.get(act.id);
      const found = want && findStyle(want);
      if (found && styleSel.value !== want) {
        styleSel.value = want;
        applyStyle(found);
        updateEditBtn();
      } else if (!found) {
        tabMaterials.set(act.id, styleSel.value);
      }
    }
    // Chrome-style: strip always visible once tabs exist (starts hidden in the
    // HTML only to avoid a blank bar before the first tab list arrives).
    tabstrip.hidden = list.length === 0;
    tabstrip.innerHTML = "";
    for (const t of list) {
      let host = ""; try { host = new URL(t.url).hostname; } catch (_) {}
      const el = document.createElement("div");
      el.className = "tab" + (t.active ? " active" : "");
      const img = document.createElement("img");
      img.src = host ? `https://www.google.com/s2/favicons?domain=${host}&sz=32` : "";
      if (!host) img.style.display = "none"; // new-tab pages have no site favicon
      img.alt = "";
      const title = document.createElement("span");
      title.className = "title";
      title.textContent = t.title || host || "New Tab";
      const close = document.createElement("span");
      close.className = "close"; close.textContent = "×"; close.title = "Close tab";
      close.addEventListener("click", (e) => { e.stopPropagation(); window.unreal.closeTab(t.id); });
      el.append(img, title, close);
      el.addEventListener("click", () => window.unreal.activateTab(t.id));
      el.addEventListener("auxclick", (e) => { if (e.button === 1) { e.preventDefault(); window.unreal.closeTab(t.id); } });
      tabstrip.appendChild(el);
    }
    const add = document.createElement("button");
    add.className = "tab-new"; add.textContent = "+"; add.title = "New tab";
    add.addEventListener("click", () => window.unreal.newTab());
    tabstrip.appendChild(add);
  }
  window.unreal.onTabs(renderTabs);

  window.unreal.onNavState((s) => {
    if (document.activeElement !== addr) addr.value = s.url;
    // A navigation is a fresh user action — if we'd given up reconnecting (over
    // the concurrency cap), let the new page try again from a clean backoff.
    if (s.url && s.url !== currentUrl && reconnectStopped) { resetReconnect(); lastResultAt = Date.now(); }
    currentUrl = s.url;
    updateStar();
    updateSiteInfo();
    back.disabled = !s.canGoBack;
    fwd.disabled = !s.canGoForward;
    camBtn.classList.toggle("on", s.url.startsWith("aesthetic://webcam"));
    display.onNav(s.url); // blank / system / warmup / live — see DisplayState
  });

  // Mirror the real page's cursor (hand over links, I-beam over text, …).
  // Electron cursor types are camelCase; CSS wants kebab-case (notAllowed → not-allowed).
  window.unreal.onCursor((type) => {
    if (inspecting || hammerOn || laserOn || flameOn) return; // these modes force their own cursor
    const css = String(type || "default").replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
    view.style.cursor = css === "custom" ? "default" : css;
  });

  // Input forwarding — attached to the canvas.
  function toOsr(e) {
    const r = view.getBoundingClientRect();
    const x = (e.clientX - r.left) * (OSR_W / r.width);
    const y = (e.clientY - r.top) * (OSR_H / r.height);
    return {
      x: Math.round(Math.max(0, Math.min(OSR_W, x))),
      y: Math.round(Math.max(0, Math.min(OSR_H, y))),
    };
  }
  // The laser cuts where the red BEAM meets the overlay — the beam's tip, not the
  // cursor/muzzle (the gun is held back from the page). Falls back to the cursor
  // if the beam point isn't ready (pistol still loading).
  function laserPt(e) {
    const r = view.getBoundingClientRect();
    const bv = modelCursor.beamEndView(e.clientX - r.left, e.clientY - r.top);
    if (!bv) return toOsr(e);
    return {
      x: Math.round(Math.max(0, Math.min(OSR_W, bv.x * OSR_W / r.width))),
      y: Math.round(Math.max(0, Math.min(OSR_H, bv.y * OSR_H / r.height))),
    };
  }

  view.addEventListener("mousemove", (e) => {
    if (flashlightOn) { flashPos = toOsr(e); scheduleComposite(); }
    // Extend the cut only while the button is actually held — a release that
    // landed off-canvas (over the drawer, outside the window) never reaches
    // our mouseup, and the cut would otherwise follow the hover forever.
    if (cutting) {
      if (e.buttons & 1) extendLaserCut(laserPt(e));
      // Button released (a stray buttons:0 move that beat the mouseup): lasso-close
      // the shape if it's big enough — same as mouseup — so a completed circle/square
      // drops instead of getting cancelled out from under the release.
      else if (cutting.travel > LASER.minTravel) closeLaserCut();
      else cancelLaserCut();
    }
    // Flamethrower keeps burning while the button is held; a missed release ends it.
    if (flameOn) { if (e.buttons & 1) flamethrower.move(e); else { flamethrower.up(); sfx.stopLoop(); } }
    window.unreal.forwardInput({ type: "mouseMove", ...toOsr(e) });
  });
  view.addEventListener("mousedown", (e) => {
    view.focus();
    // Picked a tool from the drawer and clicked back into the page — the drawer
    // has served its purpose; dismiss it so it isn't in the way of using the
    // tool. The click itself still lands (smash/cut/navigate as normal).
    if (drawer.classList.contains("open")) setDrawer(false);
    // In inspect mode, clicks select/inspect rather than navigate — don't forward.
    if (inspecting && e.button === 0) return;
    // Hammer mode: the click shatters the canvas instead of reaching the page.
    if (hammerOn && e.button === 0) {
      const p = toOsr(e);
      // Only the AI overlay can be smashed: the click must land right of the
      // reveal seam (on the paint), and there must be overlay left to break.
      // A swing at the exposed real page, or with the curtain fully back, does
      // nothing. one shatter at a time — let the glass finish healing.
      if (!shatter && overlayVisible() && p.x >= view.width * revealFrac) {
        if (latestFrame) updateRawImg(latestFrame);
        shatter = makeShatter(p.x, p.y);
        wakeShatter();
        modelCursor.swing(); // the 3D mallet swings on the smash
        sfx.play("glass");
        // The hammer stays armed — swing again as soon as the glass heals.
        // (Clicks during the regeneration do nothing: one shatter at a time.)
      }
      return;
    }
    // Laser mode: the drag carves the overlay instead of reaching the page.
    // Same rules as the hammer: the cut must start on the paint, one at a time.
    if (laserOn && e.button === 0) {
      const p = laserPt(e);
      if (!cutting && overlayVisible() && p.x >= view.width * revealFrac) startLaserCut(p);
      return;
    }
    // Flamethrower: hold to jet flame and burn the overlay. Start on the paint.
    if (flameOn && e.button === 0) {
      const p = toOsr(e);
      if (overlayVisible() && p.x >= view.width * revealFrac) { flamethrower.down(e); sfx.loop("flame"); }
      return;
    }
    window.unreal.forwardInput({ type: "mouseDown", ...toOsr(e), button: btn(e.button), clickCount: e.detail || 1 });
    setTimeout(refreshFocusField, 60); // a click may focus/blur a field — refresh the clear-text overlay promptly
  });
  view.addEventListener("mouseup", (e) => {
    // Lasso-style release: letting go completes a real shape — the cut closes
    // itself with a straight seam back to the start and the piece drops. Only
    // a too-short scribble fades out. (Dragging through the start point still
    // closes mid-drag, in extendLaserCut.)
    if (laserOn && e.button === 0) {
      if (cutting) {
        if (cutting.travel > LASER.minTravel) closeLaserCut();
        else cancelLaserCut();
      }
      return;
    }
    if (flameOn && e.button === 0) { flamethrower.up(); sfx.stopLoop(); return; }
    if ((inspecting || hammerOn) && e.button === 0) return;
    window.unreal.forwardInput({ type: "mouseUp", ...toOsr(e), button: btn(e.button), clickCount: e.detail || 1 });
  });
  view.addEventListener("wheel", (e) => {
    e.preventDefault();
    // Normalize to pixels (line/page modes) and scale up — raw trackpad pixel
    // deltas are often too small for Chromium's OSR scroll to register.
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    const boost = 2.5;
    const deltaX = Math.round(-e.deltaX * unit * boost);
    const deltaY = Math.round(-e.deltaY * unit * boost);
    window.unreal.forwardInput({ type: "mouseWheel", ...toOsr(e), deltaX, deltaY, canScroll: true });
  }, { passive: false });

  const FORWARD_KEYS = new Set([" ", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Tab", "Backspace"]);
  view.addEventListener("keydown", (e) => {
    if (document.activeElement === addr) return;
    const keyCode = mapKey(e);
    const modifiers = modifiersOf(e);
    if (FORWARD_KEYS.has(e.key)) e.preventDefault();
    window.unreal.forwardInput({ type: "keyDown", keyCode, modifiers });
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey;
    if (printable) window.unreal.forwardInput({ type: "char", keyCode: e.key });
  });
  view.addEventListener("keyup", (e) => {
    if (document.activeElement === addr) return;
    const keyCode = mapKey(e);
    const modifiers = modifiersOf(e);
    window.unreal.forwardInput({ type: "keyUp", keyCode, modifiers });
  });

  // Right-click → the real browser's context menu, built from the OSR page.
  view.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    window.unreal.showContextMenu(toOsr(e));
  });

  // ---- Inspect overlay + native scrollbar ----------------------------------
  // Both are drawn as fixed DOM over the styled canvas, so they never enter the
  // frame we send to fal. Coordinates map the OSR page (1280×720) onto wherever
  // the canvas is currently displayed.
  const inspectBox = document.getElementById("inspect-box");
  const inspectLabel = document.getElementById("inspect-label");
  const scrollbar = document.getElementById("scrollbar");
  const scrollthumb = document.getElementById("scrollthumb");
  const inspector = document.getElementById("inspector");
  const inspCrumbs = document.getElementById("insp-crumbs");
  const inspHtml = document.getElementById("insp-html");
  const inspBox = document.getElementById("insp-box");
  const inspStyles = document.getElementById("insp-styles");
  const stageEl = document.querySelector(".stage");
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function renderInspector(info) {
    if (!info) return;
    const cr = info.crumbs || [];
    inspCrumbs.innerHTML = cr.map((c, i) => (i === cr.length - 1 ? "<b>" + esc(c) + "</b>" : esc(c))).join(" › ");
    inspHtml.textContent = info.openTag || "";
    const b = info.box || {};
    inspBox.innerHTML =
      '<div class="cap">top · right · bottom · left</div>' +
      '<div class="layer margin"><span class="lbl">margin</span>' + [b.mt, b.mr, b.mb, b.ml].join(" · ") +
        '<div class="layer border"><span class="lbl">border</span>' + [b.bt, b.br, b.bb, b.bl].join(" · ") +
          '<div class="layer padding"><span class="lbl">padding</span>' + [b.pt, b.pr, b.pb, b.pl].join(" · ") +
            '<div class="content">' + b.w + " × " + b.h + "</div>" +
          "</div></div></div>";
    inspStyles.innerHTML = (info.styles || []).map((s) =>
      '<div class="row"><span class="prop">' + esc(s.k) + "</span><span class=\"val\">" + esc(s.v) + "</span></div>").join("");
  }

  function osrRectToScreen(r) {
    const vr = view.getBoundingClientRect();
    const sx = vr.width / OSR_W, sy = vr.height / OSR_H;
    return { left: vr.left + r.x * sx, top: vr.top + r.y * sy, width: r.w * sx, height: r.h * sy };
  }

  function setInspect(on) {
    inspecting = on;
    view.style.cursor = on ? "crosshair" : "default";
    inspector.hidden = !on;
    if (stageEl) stageEl.classList.toggle("inspecting", on);
    if (!on) { inspectBox.style.display = "none"; inspectLabel.style.display = "none"; }
  }
  window.unreal.onToggleInspect(() => setInspect(!inspecting));
  document.getElementById("insp-close").onclick = () => setInspect(false);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && inspecting) setInspect(false);
    else if (e.key === "Escape" && flashlightOn) setFlashlight(false);
    else if (e.key === "Escape" && hammerOn) setHammer(false);
    else if (e.key === "Escape" && flameOn) setFlamethrower(false);
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "t") { e.preventDefault(); window.unreal.newTab(); }
  });

  let lastInspect = 0;
  view.addEventListener("mousemove", async (e) => {
    if (!inspecting) return;
    const t = performance.now();
    if (t - lastInspect < 55) return; // throttle the executeJavaScript round-trips
    lastInspect = t;
    const p = toOsr(e);
    const info = await window.unreal.inspectAt(p.x, p.y);
    if (!inspecting || !info || !info.rect) {
      inspectBox.style.display = "none"; inspectLabel.style.display = "none"; return;
    }
    const s = osrRectToScreen(info.rect);
    Object.assign(inspectBox.style, { display: "block", left: s.left + "px", top: s.top + "px", width: s.width + "px", height: s.height + "px" });
    const cls = String(info.cls || "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((c) => "." + c).join("");
    inspectLabel.textContent = `${info.tag}${info.id ? "#" + info.id : ""}${cls}  ${Math.round(info.rect.w)}×${Math.round(info.rect.h)}`;
    Object.assign(inspectLabel.style, { display: "block", left: s.left + "px", top: Math.max(16, s.top) + "px" });
    renderInspector(info);
  });

  async function updateScrollbar() {
    const info = await window.unreal.getScrollInfo();
    if (!info || info.h <= info.ih + 4) { scrollbar.style.display = "none"; return; }
    const vr = view.getBoundingClientRect();
    const trackH = vr.height;
    const thumbH = Math.max(24, trackH * (info.ih / info.h));
    const maxScroll = info.h - info.ih;
    const frac = maxScroll > 0 ? Math.min(1, info.y / maxScroll) : 0;
    Object.assign(scrollbar.style, { display: "block", top: vr.top + "px", height: trackH + "px", left: (vr.right - 10) + "px" });
    Object.assign(scrollthumb.style, { height: thumbH + "px", top: (frac * (trackH - thumbH)) + "px" });
  }
  setInterval(() => { updateScrollbar(); positionReveal(); }, 300);

  // Clear-text overlay: poll the real page for a focused text field. Cheap DOM
  // query (no extra fal frames). When the focus changes, recomposite so the
  // clear window appears/moves/clears; while focused, keep the raw side warm so
  // typed characters show up live.
  let lastFieldKey = "";
  async function refreshFocusField() {
    let info = null;
    try { info = await window.unreal.getFocusedField(); } catch (_) {}
    const rects = (info && info.rects && info.rects.length) ? info.rects : null;
    const key = rects ? rects.map((r) => `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)},${Math.round(r.h)}`).join("|") : "";
    focusField = rects; // array of rects (field + any autocomplete popup), or null
    if (focusField && latestFrame) updateRawImg(latestFrame);
    if (key !== lastFieldKey) { lastFieldKey = key; scheduleComposite(); }
  }
  setInterval(refreshFocusField, 180);

  // Save the current styled canvas (felt, wood, whatever's active) as a PNG.
  window.unreal.onSaveImageRequest(() => {
    try { window.unreal.saveImage(view.toDataURL("image/png")); } catch (_) {}
  });

  // ---- Developer mode ------------------------------------------------------
  // Hidden telemetry + live knobs. Toggle with ` (backtick) or Cmd/Ctrl+Shift+D.
  // Never shown to normal users; nothing here touches the default pipeline until
  // a knob is moved.
  const dev = document.getElementById("devpanel");
  const $ = (id) => document.getElementById(id);
  const ms = (n) => (n > 0 ? n + " ms" : "—");

  function toggleDev(force) {
    const show = force != null ? force : dev.hidden;
    dev.hidden = !show;
  }
  $("dev-close").onclick = () => toggleDev(false);
  document.getElementById("devbtn").onclick = () => toggleDev();

  // Change fal API key — persists it and reconnects the fal socket with the new key.
  $("dev-set-key").onclick = async () => {
    const nk = await promptForKey({ cancelable: true });
    if (!nk) return;
    key = nk;
    try { falClient.close(); } catch (_) {}
    loop.noteReconnect();
    falClient = connectFal();
    loop.notifyError();
    lastResultAt = Date.now();
    status.textContent = "Loading the AI model…";
  };

  // Start/Stop rendering — halts frame sends to fal (stops API cost) without
  // quitting the app. The OSR page keeps running; we just stop the render loop.
  // Two faces on the same state: the dev-panel button and the toolbar's
  // play/stop icon at the far right.
  const renderToggle = $("dev-render-toggle");
  const playStopBtn = document.getElementById("playstop");
  function setRendering(on) {
    rendering = on;
    if (on) { resetReconnect(); lastResultAt = Date.now(); loop.start(); }
    else { loop.stop(); }
    renderToggle.textContent = on ? "Stop rendering" : "Start rendering";
    renderToggle.classList.toggle("on", on);
    renderToggle.classList.toggle("off", !on);
    playStopBtn.classList.toggle("running", on);
    playStopBtn.title = on ? "Stop rendering — stop sending frames to fal"
                           : "Start rendering — resume sending frames to fal";
    if (!on) status.textContent = STOPPED_MSG;
    // Resume: the socket may have gone cold during the pause — say so instead of
    // looking frozen. The first styled frame to land clears this (onResult).
    else status.textContent = "Loading the AI model…";
  }
  renderToggle.onclick = () => setRendering(!rendering);
  playStopBtn.addEventListener("click", () => setRendering(!rendering));
  window.addEventListener("keydown", (e) => {
    const typing = document.activeElement === addr;
    if (e.key === "`" && !typing) { e.preventDefault(); toggleDev(); }
    else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "d") { e.preventDefault(); toggleDev(); }
    else if (e.key === "Escape" && drawer.classList.contains("open")) setDrawer(false);
  });

  // Live telemetry (only paints while the panel is open).
  setInterval(() => {
    if (dev.hidden) return;
    const s = loop.getStats();
    const p = getParams();
    $("d-fps").textContent = s.fps;
    $("d-lat-last").textContent = ms(s.latencyLast);
    $("d-lat-p50").textContent = ms(s.latencyP50);
    $("d-lat-p95").textContent = ms(s.latencyP95);
    const infl = $("d-inflight");
    infl.textContent = `${s.inFlight} / ${s.maxInFlight}`;
    infl.classList.toggle("hot", s.inFlight >= s.maxInFlight && s.maxInFlight > 0);
    $("d-sentrecv").textContent = `${s.sent} / ${s.received}`;
    $("d-dropped").textContent = s.dropped;
    $("d-reconnects").textContent = s.reconnects;
    window.unreal.getBlockCount().then((n) => { $("d-blocked-ads").textContent = n; });
    $("d-eff-steps").textContent = p.num_inference_steps;
    $("d-eff-feedback").textContent = Number(p.output_feedback_strength).toFixed(2);
  }, 250);

  // Knobs.
  const cSteps = $("c-steps"), cFeedback = $("c-feedback"), cPipeline = $("c-pipeline");
  const cTargetFps = $("c-targetfps"), cSmooth = $("c-smooth"), cSmoothMs = $("c-smoothms");
  cSteps.addEventListener("input", () => {
    devOverrides.num_inference_steps = parseInt(cSteps.value, 10);
    $("c-steps-v").textContent = cSteps.value;
  });
  cFeedback.addEventListener("input", () => {
    devOverrides.output_feedback_strength = parseFloat(cFeedback.value);
    $("c-feedback-v").textContent = parseFloat(cFeedback.value).toFixed(2);
  });
  cPipeline.addEventListener("input", () => {
    loop.setMaxInFlight(parseInt(cPipeline.value, 10));
    $("c-pipeline-v").textContent = cPipeline.value;
  });
  cTargetFps.addEventListener("input", () => {
    loop.setTargetFps(parseInt(cTargetFps.value, 10));
    $("c-targetfps-v").textContent = cTargetFps.value;
  });
  cSmooth.addEventListener("change", () => { smooth.on = cSmooth.checked; });
  cSmoothMs.addEventListener("input", () => {
    smooth.ms = parseInt(cSmoothMs.value, 10);
    $("c-smoothms-v").textContent = cSmoothMs.value;
  });

  $("dev-reset").onclick = () => {
    delete devOverrides.num_inference_steps;
    delete devOverrides.output_feedback_strength;
    loop.setMaxInFlight(2);
    loop.setTargetFps(10);
    smooth.on = false;
    smooth.ms = 90;
    cSteps.value = String(BASE.num_inference_steps); $("c-steps-v").textContent = cSteps.value;
    cFeedback.value = String(BASE.output_feedback_strength); $("c-feedback-v").textContent = Number(BASE.output_feedback_strength).toFixed(2);
    cPipeline.value = "2"; $("c-pipeline-v").textContent = "2";
    cTargetFps.value = "10"; $("c-targetfps-v").textContent = "10";
    cSmooth.checked = false;
    cSmoothMs.value = "90"; $("c-smoothms-v").textContent = "90";
  };
});
