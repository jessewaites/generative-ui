const { app, BrowserWindow, ipcMain, Menu, dialog, clipboard, nativeTheme, safeStorage, shell, nativeImage, session, Notification } = require("electron");
const path = require("path");
const fs = require("fs");
const OSR_W = 1280, OSR_H = 720, OSR_FPS = 15, JPEG_Q = 55, FRAME_THROTTLE_MS = 90;
const SPLASH_MS = 2600; // minimum time the launch screen stays up
// Squircle-masked (Big Sur spec: 824px art on a transparent 1024 canvas) —
// macOS does NOT round icons for you; the shape must be baked into the asset.
// Generated from public/wave-square.jpg; regenerate if the artwork changes.
const ICON_PATH = path.join(__dirname, "..", "public", "app-icon.png");
// Launch a bit narrower than 16:9: the styled output is square and gets
// stretched to fill the canvas, so a too-wide window smears everything
// horizontally. ~3:2 keeps the material looking natural. (The splash image is
// object-fit:cover, so it just crops the sides — no letterboxing.)
const WIN_W = 1140, WIN_H = 759;
let uiWin, splashWin, lastFrameAt = 0;
let forceDark = false, splashDone = false, mainReady = false;
// New tabs open a local blank-canvas page (grid + "enter a URL" hint) instead
// of a real site. Its file:// URL is hidden from the address bar and tab strip.
const NEWTAB_PATH = path.join(__dirname, "newtab.html");
// The very first tab at boot loads the pinned first bookmark instead, so fal
// has real content to render the moment the app appears.
const BOOT_URL = "https://jessewaites.com";
const isNewTabUrl = (u) => String(u || "").startsWith("file:") && String(u).includes("newtab.html");
// Webcam mode: a local page whose live feed rides the normal OSR→fal pipeline.
// Its file:// URL is shown as a friendly pseudo-URL — NOT masked to "" like the
// new-tab page, because an empty URL makes the renderer stop the render loop
// (setBlankTab) and the feed would never be stylized. The file: match is
// trustworthy: nav guards below stop websites from ever reaching a file: URL.
const WEBCAM_PATH = path.join(__dirname, "webcam.html");
const isWebcamUrl = (u) => String(u || "").startsWith("file:") && String(u).includes("webcam.html");
const WEBCAM_DISPLAY_URL = "aesthetic://webcam";
// One offscreen (OSR) window per tab. Only the ACTIVE tab paints/streams to fal;
// background tabs stay loaded but stop painting (zero fal cost, ~no GPU).
const tabs = new Map(); // id -> { id, win, wc }
let activeId = null, tabSeq = 0;
function activeTab() { return (activeId != null && tabs.get(activeId)) || null; }
function activeWc() { const t = activeTab(); return t && !t.win.isDestroyed() ? t.win.webContents : null; }

// IPC trust boundary: only the privileged UI window (which loads our own
// index.html and owns the preload bridge) may call our handlers. The OSR tab
// renderers load arbitrary, untrusted websites; a compromised one could forge
// IPC at the Mojo layer to steal the fal key, drive navigation, or inject input.
// Every handler below is wrapped so those messages are dropped.
function fromUi(e) {
  return !!uiWin && !uiWin.isDestroyed() && e && e.sender === uiWin.webContents;
}
// handle(): reply null to a rejected caller. on(): silently drop it.
const guardHandle = (fn) => (e, ...a) => (fromUi(e) ? fn(e, ...a) : null);
const guardOn = (fn) => (e, ...a) => { if (fromUi(e)) fn(e, ...a); };

app.setName("Aesthetic Browser"); // menu/About naming (bold app-menu title needs packaging)

// Lightweight ad/tracker blocker. Conservative, domain-based (matches a host or
// any subdomain of it) so it kills ad/analytics/cookie-sync requests without
// breaking real site content. Cleaner pages → better material renders + quiet logs.
const AD_HOSTS = [
  // ad exchanges / SSPs
  "doubleclick.net", "googlesyndication.com", "googletagservices.com", "adservice.google.com",
  "adnxs.com", "rubiconproject.com", "pubmatic.com", "openx.net", "casalemedia.com", "adform.net",
  "smartadserver.com", "3lift.com", "sharethrough.com", "yieldmo.com", "smaato.net", "adyoulike.com",
  "teads.tv", "gumgum.com", "media.net", "criteo.com", "criteo.net", "amazon-adsystem.com",
  "adsrvr.org", "bidswitch.net", "yieldlab.net", "improvedigital.com", "onetag-sys.com",
  "contextweb.com", "sonobi.com", "gammaplatform.com", "iqzone.com", "omnitagjs.com",
  "programmaticx.ai", "kueez.com", "taboola.com", "outbrain.com",
  // analytics / trackers / cookie-sync
  "google-analytics.com", "googletagmanager.com", "scorecardresearch.com", "quantserve.com",
  "quantcount.com", "moatads.com", "everesttech.net", "bluekai.com", "krxd.net", "demdex.net",
  "rlcdn.com", "agkn.com", "mathtag.com", "adroll.com", "hotjar.com", "mixpanel.com", "segment.com",
  "segment.io", "amplitude.com", "fullstory.com", "id5-sync.com", "tapad.com", "pippio.com",
  "crwdcntrl.net", "exelator.com", "connect.facebook.net",
];
let adBlockCount = 0;
function isBlockedHost(host) {
  host = String(host || "").toLowerCase();
  for (const d of AD_HOSTS) if (host === d || host.endsWith("." + d)) return true;
  return false;
}
function setupAdBlocker() {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["*://*/*"] }, (details, cb) => {
    let host = "";
    try { host = new URL(details.url).hostname; } catch (_) {}
    const blocked = host ? isBlockedHost(host) : false;
    if (blocked) adBlockCount++;
    cb({ cancel: blocked });
  });
}
ipcMain.handle("get-block-count", guardHandle(() => adBlockCount));
// Read a bundled binary asset (3D model, etc.) for the UI renderer. Locked to
// electron/assets by basename — no path traversal out of that dir.
ipcMain.handle("read-asset", guardHandle((_e, name) => {
  const buf = fs.readFileSync(path.join(__dirname, "assets", path.basename(String(name || ""))));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}));

// Session-wide hardening for the untrusted web content we load.
function setupSecurity() {
  const ses = session.defaultSession;
  // Deny every website permission request by default — a visited site gets
  // nothing (geolocation, clipboard-read, MIDI, USB, mic, …). The single
  // exception: camera (video only, never audio) for our own local webcam page,
  // which is the whole point of webcam mode. (The app's own notifications go
  // through the main-process Notification API and are unaffected.)
  ses.setPermissionRequestHandler((wc, perm, cb, details) => {
    const url = (details && details.requestingUrl) || (wc && wc.getURL());
    const videoOnly = !details || !details.mediaTypes || !details.mediaTypes.includes("audio");
    cb(perm === "media" && videoOnly && isWebcamUrl(url));
  });
  ses.setPermissionCheckHandler((wc, perm, _origin, details) => {
    // Sync twin of the above (enumerateDevices labels, permissions.query).
    const mediaOk = !details || !details.mediaType || details.mediaType === "video";
    return perm === "media" && mediaOk && !!wc && isWebcamUrl(wc.getURL());
  });
  ses.setDevicePermissionHandler(() => false); // WebUSB/HID/serial stay dead
}

// Every webContents (the UI window and every OSR tab) gets the same navigation
// guardrails: only real web URLs may be navigated to, and no <webview> may be
// attached. Registered before any window exists so nothing slips through.
app.on("web-contents-created", (_e, contents) => {
  const guardNav = (e, url) => { if (!isWebUrl(url)) e.preventDefault(); };
  contents.on("will-navigate", guardNav);
  contents.on("will-redirect", guardNav);
  contents.on("will-attach-webview", (e) => e.preventDefault());
});

// Enable Chromium's algorithmic force-dark so we can darken pages that have no
// dark mode of their own (toggled per-page via the DevTools Emulation domain).
app.commandLine.appendSwitch("enable-features", "WebContentsForceDark");

// Frameless launch screen shown while the main window boots.
function createSplashWin() {
  splashWin = new BrowserWindow({ width:WIN_W, height:WIN_H, frame:false, resizable:false,
    movable:false, center:true, backgroundColor:"#0a0a0a", alwaysOnTop:true, skipTaskbar:true,
    title:"Aesthetic Browser",
    webPreferences:{ contextIsolation:true, nodeIntegration:false }});
  splashWin.loadFile(path.join(__dirname,"splash.html"));
}

// Reveal the main window once BOTH the splash minimum has elapsed and the main
// window has painted its first frame — so the launch screen never flashes past
// and the browser never appears blank.
function finishSplash() {
  if (!splashDone || !mainReady || !uiWin || uiWin.isDestroyed()) return;
  if (splashWin && !splashWin.isDestroyed()) splashWin.close();
  splashWin = null;
  uiWin.show();
}

function createUiWin() {
  mainReady = false;
  uiWin = new BrowserWindow({ width:WIN_W, height:WIN_H, backgroundColor:"#0a0a0a", show:false, useContentSize:true,
    title:"Aesthetic Browser", icon: ICON_PATH,
    // sandbox:true — the preload only uses contextBridge/ipcRenderer, both
    // available in a sandboxed preload, so the privileged UI renderer runs with
    // no Node access. contextIsolation keeps the bridge off the page's globals.
    webPreferences:{ preload: path.join(__dirname,"preload.js"), contextIsolation:true, nodeIntegration:false, sandbox:true }});
  uiWin.loadFile(path.join(__dirname,"index.html"));
  uiWin.once("ready-to-show", () => { mainReady = true; finishSplash(); pushTabs(); });
  // Tabs/nav pushed before the UI finished loading are dropped — re-send once
  // it's ready, or the tab strip starts (and stays) empty. We re-send on both
  // did-finish-load and ready-to-show so whichever the renderer's onTabs
  // listener is ready for lands the boot tab; the extra push is idempotent.
  uiWin.webContents.on("did-finish-load", () => {
    pushTabs();
    const wc = activeWc();
    if (wc) pushNav(wc.isLoading());
  });
  // Closing the main window quits the whole app. This is a billed browser (every
  // rendered frame costs fal + holds a concurrency slot), so a closed-but-alive
  // background process is a footgun — the hidden OSR tab windows would otherwise
  // keep the app (and the fal stream) running after the visible window is gone.
  // So the red ✕ = quit, the behavior people expect.
  uiWin.on("closed", () => { uiWin = null; app.quit(); });
}

// True only for real web URLs we're willing to load in a tab. Everything else
// (file:, data:, javascript:, blob:, custom app schemes) is refused so page
// markup or a context-menu target can't drive the OSR view off the web.
function isWebUrl(u) {
  try { const p = new URL(u).protocol; return p === "https:" || p === "http:"; }
  catch (_) { return false; }
}

function normalizeUrl(s){
  s = String(s||"").trim();
  if (!s) return "https://example.com";
  if (/^https?:\/\//i.test(s)) return s;
  // Any other explicit scheme (javascript:, file:, data:, …) is not a web
  // address the user typed — treat the whole string as a search query.
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return "https://www.google.com/search?q="+encodeURIComponent(s);
  if (/^[^\s.]+(\.[^\s.]+)+(\/|$|:\d)/.test(s) || /^localhost(:\d+)?/.test(s)) return "https://"+s;
  return "https://www.google.com/search?q="+encodeURIComponent(s);
}
// Load a context-menu target only if it's a real web URL (blocks file:// etc.).
function safeLoad(wc, url) { if (wc && isWebUrl(url)) wc.loadURL(url); }

// Push nav-state (url + back/forward + loading) for the ACTIVE tab to the UI.
function pushNav(loading) {
  const wc = activeWc();
  if (!wc || !uiWin || uiWin.isDestroyed()) return;
  const canB = wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack();
  const canF = wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward();
  // Fall back to the intended URL while the page commits (mirrors pushTabs) —
  // without it a just-activated webcam tab reports "" and the renderer treats
  // it as a blank new tab (steals focus to the address bar, stops the loop).
  const t = activeTab();
  const live = wc.getURL() || (t ? t.url : "");
  // Webcam page: "/live" once the stream is running (#live hash) — the renderer
  // keeps the intro crisp/unstylized until then, without stopping the loop.
  const url = isNewTabUrl(live) ? ""
    : isWebcamUrl(live) ? WEBCAM_DISPLAY_URL + (live.includes("#live") ? "/live" : "")
    : live;
  uiWin.webContents.send("nav-state", { url, canGoBack: canB, canGoForward: canF, loading });
}

// Push the tab list (id/title/url/active) so the UI can render the tab strip.
function pushTabs() {
  if (!uiWin || uiWin.isDestroyed()) return;
  const list = [...tabs.values()].filter((t) => !t.win.isDestroyed()).map((t) => {
    // Fall back to the intended URL (t.url) until the OSR page commits its own.
    const live = t.wc.getURL() || t.url;
    const url = (isNewTabUrl(live) || isWebcamUrl(live)) ? "" : live;
    const title = isWebcamUrl(live) ? "Webcam" : ((url && t.wc.getTitle()) || url || "New Tab");
    return { id: t.id, title, url, active: t.id === activeId };
  });
  uiWin.webContents.send("tabs", list);
}

function applyForceDarkTo(wc) {
  try { wc.debugger.attach("1.3"); } catch (_) {}   // throws if already attached — fine
  try { wc.debugger.sendCommand("Emulation.setAutoDarkModeOverride", { enabled: forceDark }); } catch (_) {}
}

function createTab(url, activate = true, localFile = null) {
  const win = new BrowserWindow({ show:false, width:OSR_W, height:OSR_H,
    webPreferences:{ offscreen:true, contextIsolation:true, nodeIntegration:false, backgroundThrottling:false }});
  const wc = win.webContents;
  wc.setMaxListeners(30); // ad/redirect-heavy pages briefly exceed the default 10-listener cap
  wc.setFrameRate(OSR_FPS);
  wc.setAudioMuted(true); // muted until activated — only the active tab plays sound
  const id = ++tabSeq;
  // Remember the intended URL so the tab strip can label the tab the instant it
  // renders — the OSR page hasn't committed navigation yet at boot, so
  // wc.getURL() is still empty and would otherwise show a bare "New Tab".
  // Local pages (webcam) record their file: URL so activation shows the right
  // address immediately instead of flashing the blank-new-tab state.
  tabs.set(id, { id, win, wc, url: url || (localFile ? "file://" + localFile : "") });

  wc.on("paint", (event, dirty, image) => {
    if (id !== activeId) return; // only the active tab streams to fal
    const now = Date.now();
    if (now - lastFrameAt < FRAME_THROTTLE_MS) return;
    lastFrameAt = now;
    const uri = "data:image/jpeg;base64," + image.toJPEG(JPEG_Q).toString("base64");
    if (uiWin && !uiWin.isDestroyed()) uiWin.webContents.send("frame", uri);
  });
  wc.on("cursor-changed", (event, type) => {
    if (id === activeId && uiWin && !uiWin.isDestroyed()) uiWin.webContents.send("cursor", type);
  });
  const navIfActive = (loading) => { if (id === activeId) pushNav(loading); };
  wc.on("did-start-loading", () => navIfActive(true));
  wc.on("did-stop-loading",  () => navIfActive(false));
  wc.on("did-navigate",       () => { navIfActive(false); pushTabs(); });
  wc.on("did-navigate-in-page", () => { navIfActive(false); pushTabs(); });
  wc.on("page-title-updated", () => pushTabs());
  wc.on("page-favicon-updated", () => pushTabs());
  wc.on("did-finish-load", () => {
    if (forceDark) applyForceDarkTo(wc);
    // A static page (webcam intro, new-tab) paints exactly once when it loads.
    // If that lone frame lands inside the throttle window it's dropped and the
    // page never invalidates again — the canvas stays stuck on the previous
    // tab. Repaint now and once more past the throttle so a frame gets through.
    if (id === activeId) {
      try { wc.invalidate(); } catch (_) {}
      setTimeout(() => {
        if (id === activeId && !win.isDestroyed()) { try { wc.invalidate(); } catch (_) {} }
      }, FRAME_THROTTLE_MS * 2);
    }
  });
  // target=_blank / window.open → open as a background tab, never a real OS window.
  wc.setWindowOpenHandler(({ url }) => { if (url) createTab(url, false); return { action: "deny" }; });

  if (url) win.loadURL(normalizeUrl(url));
  else win.loadFile(localFile || NEWTAB_PATH);
  if (activate) activateTab(id);
  else { try { wc.stopPainting(); } catch (_) {} pushTabs(); }
  return id;
}

function activateTab(id) {
  const t = tabs.get(id);
  if (!t || t.win.isDestroyed()) return;
  activeId = id;
  for (const other of tabs.values()) {
    if (other.win.isDestroyed()) continue;
    try {
      if (other.id === id) { other.wc.startPainting(); other.wc.setAudioMuted(false); }
      else { other.wc.stopPainting(); other.wc.setAudioMuted(true); }
    } catch (_) {}
    // Tell the webcam page when its tab is (de)activated so it releases the
    // camera in the background — OSR pages get no reliable visibilitychange.
    if (isWebcamUrl(other.wc.getURL()))
      other.wc.executeJavaScript(`window.__camActive && window.__camActive(${other.id === id})`).catch(() => {});
  }
  try { t.wc.invalidate(); } catch (_) {} // force an immediate repaint of the newly active tab
  pushNav(t.wc.isLoading());
  pushTabs();
}

function closeTab(id) {
  const t = tabs.get(id);
  if (!t) return;
  const order = [...tabs.keys()];
  const wasActive = id === activeId;
  tabs.delete(id);
  // Webcam tab: release the camera first and defer the window teardown —
  // destroying a renderer mid-capture stalls noticeably, and doing it after
  // the neighbor tab is already active hides that cost entirely.
  const destroyIt = () => { try { if (!t.win.isDestroyed()) t.win.destroy(); } catch (_) {} };
  if (!t.win.isDestroyed() && isWebcamUrl(t.wc.getURL())) {
    try { t.wc.executeJavaScript("window.__camActive && window.__camActive(false)").catch(() => {}); } catch (_) {}
    setTimeout(destroyIt, 300);
  } else {
    destroyIt();
  }
  if (tabs.size === 0) { createTab(null, true); return; } // never leave zero tabs
  if (wasActive) {
    const i = order.indexOf(id);
    const nextId = tabs.has(order[i + 1]) ? order[i + 1] : (tabs.has(order[i - 1]) ? order[i - 1] : [...tabs.keys()][0]);
    activateTab(nextId);
  } else {
    pushTabs();
  }
}

app.whenReady().then(() => {
  if (process.platform === "darwin" && app.dock) {
    try { app.dock.setIcon(nativeImage.createFromPath(ICON_PATH)); } catch (_) {}
  }
  setupSecurity();
  setupAdBlocker();
  createSplashWin();
  createUiWin();
  createTab(BOOT_URL, true);
  setTimeout(() => { splashDone = true; finishSplash(); }, SPLASH_MS);
  // Hard fallback so a hung load never traps us on the splash forever.
  setTimeout(() => {
    if (splashWin && !splashWin.isDestroyed()) { splashWin.close(); splashWin = null; }
    if (uiWin && !uiWin.isDestroyed() && !uiWin.isVisible()) uiWin.show();
  }, 8000);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      splashDone = true; // reactivate has no splash — show as soon as it's ready
      createUiWin();
      createTab(BOOT_URL, true);
    }
  });
});
// Quit on all platforms (incl. macOS) once every window is gone — this app bills
// per frame, so it should never linger in the background holding a fal slot.
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  for (const t of tabs.values()) { try { if (!t.win.isDestroyed()) t.win.destroy(); } catch (_) {} }
});

// --- Inspect / context-menu helpers: interrogate the real OSR page ----------
// Runs in the browsed page's own JS context, so it works on any origin (the page
// inspects itself — no cross-origin barrier).
function elementInfoAt(x, y) {
  return `(() => {
    const el = document.elementFromPoint(${x}, ${y});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const px = (v) => Math.round(parseFloat(v) || 0);
    const desc = (n) => {
      if (!n || !n.tagName) return '';
      let s = n.tagName.toLowerCase();
      if (n.id) s += '#' + n.id;
      if (typeof n.className === 'string' && n.className.trim()) s += '.' + n.className.trim().split(/\\s+/).slice(0, 3).join('.');
      return s;
    };
    const crumbs = []; let p = el;
    for (let i = 0; i < 6 && p; i++) { crumbs.unshift(desc(p)); p = p.parentElement; }
    const attrs = Array.prototype.slice.call(el.attributes).slice(0, 12).map((a) => ({ name: a.name, value: String(a.value).slice(0, 120) }));
    const pick = ['display','color','background-color','font-family','font-size','font-weight','line-height','text-align','margin','padding','border','border-radius','width','height','position','opacity'];
    const styles = pick.map((k) => ({ k: k, v: cs.getPropertyValue(k) })).filter((s) => s.v && s.v.trim());
    const box = {
      mt: px(cs.marginTop), mr: px(cs.marginRight), mb: px(cs.marginBottom), ml: px(cs.marginLeft),
      bt: px(cs.borderTopWidth), br: px(cs.borderRightWidth), bb: px(cs.borderBottomWidth), bl: px(cs.borderLeftWidth),
      pt: px(cs.paddingTop), pr: px(cs.paddingRight), pb: px(cs.paddingBottom), pl: px(cs.paddingLeft),
      w: Math.round(r.width), h: Math.round(r.height)
    };
    const openTag = '<' + el.tagName.toLowerCase() + attrs.map((a) => ' ' + a.name + '=' + JSON.stringify(a.value)).join('') + '>';
    const link = el.closest && el.closest('a[href]');
    const img = el.closest && el.closest('img');
    return {
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
      tag: el.tagName.toLowerCase(), id: el.id || '',
      cls: (typeof el.className === 'string' ? el.className : ''),
      href: link ? link.href : '', src: img ? (img.currentSrc || img.src) : '',
      selection: String((window.getSelection && window.getSelection()) || ''),
      crumbs: crumbs, attrs: attrs, styles: styles, box: box, openTag: openTag
    };
  })()`;
}

async function activeElementInfo(x, y) {
  const wc = activeWc();
  if (!wc) return null;
  // Coerce to numbers — these are interpolated into executeJavaScript source.
  x = Math.round(Number(x) || 0); y = Math.round(Number(y) || 0);
  try { return await wc.executeJavaScript(elementInfoAt(x, y), true); }
  catch { return null; }
}

ipcMain.handle("inspect-at", guardHandle((_e, { x, y }) => activeElementInfo(x, y)));

// Focused text-field rects on the real page, or null. Returns { rects: [...] }:
// the field itself first, then any autocomplete popup linked to it (so the
// suggestion list is drawn clear too, not just the box). The popup is found via
// ARIA combobox wiring — aria-controls / aria-owns / aria-activedescendant —
// which well-built search widgets (Wikipedia included) set. A cross-origin
// iframe's inner field isn't reachable, so focus inside one returns null.
const FOCUSED_FIELD_JS = `(() => {
  const el = document.activeElement;
  if (!el || !el.tagName) return null;
  const tag = el.tagName.toLowerCase();
  const editable = !!el.isContentEditable;
  const type = ((el.getAttribute && el.getAttribute('type')) || '').toLowerCase();
  const textInput = tag === 'textarea' ||
    (tag === 'input' && ['', 'text', 'search', 'url', 'email', 'tel', 'password', 'number'].indexOf(type) !== -1);
  if (!editable && !textInput) return null;
  const vw = window.innerWidth, vh = window.innerHeight;
  const rects = [], seen = new Set();
  const push = (n) => {
    if (!n || seen.has(n) || !n.getBoundingClientRect) return;
    const cs = getComputedStyle(n);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return;
    const r = n.getBoundingClientRect();
    if (!r || r.width < 6 || r.height < 6) return;
    if (r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) return; // off-screen
    seen.add(n);
    rects.push({ x: r.x, y: r.y, w: r.width, h: r.height });
  };
  push(el); // the field itself, always first
  if (!rects.length) return null;
  // Resolve an id-referenced node to the suggestion list inside it (or itself).
  const asList = (n) => n && (n.matches('[role=listbox],[role=menu],[role=grid],[role=tree]')
    ? n : (n.querySelector('[role=listbox],[role=menu],[role=grid],[role=tree]') || n));
  // The ARIA combobox wiring may live on the input OR on a wrapper element
  // (Wikipedia's Codex search puts role=combobox + aria-controls on a parent,
  // not the input itself), so read the attributes from both.
  const combo = el.closest && el.closest('[role=combobox]');
  const ids = [];
  const addAttr = (node, a) => { const v = node && node.getAttribute && node.getAttribute(a); if (v) v.split(' ').forEach((id) => { if (id) ids.push(id); }); };
  [el, combo].forEach((node) => { addAttr(node, 'aria-controls'); addAttr(node, 'aria-owns'); });
  const activeId = (el.getAttribute && el.getAttribute('aria-activedescendant')) ||
    (combo && combo.getAttribute && combo.getAttribute('aria-activedescendant'));
  if (activeId) {
    const opt = document.getElementById(activeId);
    if (opt) push(opt.closest('[role=listbox],[role=menu],[role=grid],[role=tree]') || opt.parentElement);
  }
  for (const id of ids) { const node = document.getElementById(id); if (node) push(asList(node)); }
  // Fallback for sites that don't ARIA-link the popup: grab any visible
  // listbox/menu sitting right at the field — horizontally overlapping it and
  // starting near its bottom edge. Loose [role=option] items resolve to their
  // container. The proximity test keeps unrelated menus elsewhere out.
  const fr = el.getBoundingClientRect();
  const nearField = (r) => r.height >= 8 && r.left < fr.right && r.right > fr.left &&
    r.top >= fr.top - 6 && r.top <= fr.bottom + 22;
  const cont = new Set();
  // Role-based (Codex, YouTube) + class-based (legacy MediaWiki div.suggestions,
  // and common autocomplete/typeahead/dropdown widgets that ship no ARIA roles).
  document.querySelectorAll('[role=listbox],[role=menu],[role=grid],[role=tree],[class*=suggestion i],[class*=autocomplete i],[class*=typeahead i],[class*=dropdown i]').forEach((c) => cont.add(c));
  document.querySelectorAll('[role=option]').forEach((o) => {
    const c = (o.closest && o.closest('[role=listbox],[role=menu],[role=grid],[role=tree],ul,ol')) || o.parentElement;
    if (c) cont.add(c);
  });
  cont.forEach((c) => { if (!seen.has(c) && nearField(c.getBoundingClientRect())) push(c); });
  return { rects };
})()`;

async function focusedFieldInfo() {
  const wc = activeWc();
  if (!wc) return null;
  try { return await wc.executeJavaScript(FOCUSED_FIELD_JS, true); }
  catch { return null; }
}
ipcMain.handle("get-focused-field", guardHandle(() => focusedFieldInfo()));

ipcMain.handle("get-scroll-info", guardHandle(async () => {
  const wc = activeWc();
  if (!wc) return null;
  try {
    return await wc.executeJavaScript(
      `(() => ({ y: window.scrollY, h: document.documentElement.scrollHeight, ih: window.innerHeight }))()`, true);
  } catch { return null; }
}));

ipcMain.on("show-context-menu", guardOn(async (_e, { x, y }) => {
  const wc = activeWc();
  if (!wc) return;
  const canBack = () => wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack();
  const canFwd  = () => wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward();
  const back = () => (wc.navigationHistory ? wc.navigationHistory.goBack() : wc.goBack());
  const fwd  = () => (wc.navigationHistory ? wc.navigationHistory.goForward() : wc.goForward());
  const info = await activeElementInfo(x, y);
  const items = [
    { label: "Back", enabled: canBack(), click: back },
    { label: "Forward", enabled: canFwd(), click: fwd },
    { label: "Reload", click: () => wc.reload() },
    { type: "separator" },
  ];
  if (info && info.href) {
    const webHref = isWebUrl(info.href);
    if (webHref) items.push({ label: "Open Link in New Tab", click: () => createTab(info.href, false) });
    if (webHref) items.push({ label: "Open Link", click: () => safeLoad(wc, info.href) });
    items.push({ label: "Copy Link Address", click: () => clipboard.writeText(info.href) });
    if (webHref) items.push({ label: "Save Link As…", click: () => wc.downloadURL(info.href) });
    items.push({ type: "separator" });
  }
  if (info && info.src) {
    const webSrc = isWebUrl(info.src);
    if (webSrc) items.push({ label: "Open Image in New Tab", click: () => createTab(info.src, false) });
    if (webSrc) items.push({ label: "Save Image As…", click: () => wc.downloadURL(info.src) });
    items.push({ label: "Copy Image Address", click: () => clipboard.writeText(info.src) });
    items.push({ type: "separator" });
  }
  if (info && info.selection && info.selection.trim()) {
    const sel = info.selection.trim();
    const short = sel.length > 30 ? sel.slice(0, 30) + "…" : sel;
    items.push({ label: "Copy", click: () => wc.copy() });
    items.push({ label: `Search Google for “${short}”`, click: () => createTab("https://www.google.com/search?q=" + encodeURIComponent(sel), true) });
    items.push({ type: "separator" });
  }
  items.push({ label: "Inspect Element", click: () => uiWin && uiWin.webContents.send("toggle-inspect") });
  items.push({ label: "Save as Image…", click: () => uiWin && uiWin.webContents.send("save-image-request") });
  Menu.buildFromTemplate(items).popup({ window: uiWin });
}));

ipcMain.on("show-bookmark-menu", guardOn((_e, { index, pinned }) => {
  if (!uiWin) return;
  const send = (type) => { if (uiWin && !uiWin.isDestroyed()) uiWin.webContents.send("bookmark-action", { type, index }); };
  Menu.buildFromTemplate([
    { label: "Open", click: () => send("open") },
    { type: "separator" },
    pinned ? { label: "Pinned", enabled: false } : { label: "Delete Bookmark", click: () => send("delete") },
  ]).popup({ window: uiWin });
}));

ipcMain.on("save-image", guardOn(async (_e, dataUrl) => {
  if (!uiWin || typeof dataUrl !== "string") return;
  // Only accept a base64 PNG/JPEG data URL — this canvas export is the only
  // thing that legitimately arrives here; reject anything else.
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) return;
  const { canceled, filePath } = await dialog.showSaveDialog(uiWin, {
    title: "Save as Image",
    defaultPath: "facade.png",
    filters: [{ name: "PNG Image", extensions: ["png"] }],
  });
  if (canceled || !filePath) return;
  try { fs.writeFileSync(filePath, Buffer.from(m[2], "base64")); } catch (_) {}
}));

// Force the browsed page's light/dark rendering by driving the OS-level color
// scheme. Works live (no reload) for any site that respects
// `@media (prefers-color-scheme)`; sites that only toggle via their own button
// won't respond.
// Toggle the browsed page's dark rendering. Two layers, so it works everywhere:
//  - nativeTheme.themeSource → sites with a real `prefers-color-scheme` dark
//    mode use their own design;
//  - Chromium force-dark (Emulation.setAutoDarkModeOverride) algorithmically
//    darkens everything else (and backs off on pages already dark).
function setForceDark(on) {
  forceDark = on;
  for (const t of tabs.values()) if (!t.win.isDestroyed()) applyForceDarkTo(t.wc);
}

ipcMain.on("set-theme", guardOn((_e, mode) => {
  if (mode === "dark") { nativeTheme.themeSource = "dark"; setForceDark(true); }
  else if (mode === "light") { nativeTheme.themeSource = "light"; setForceDark(false); }
  else if (mode === "system") { nativeTheme.themeSource = "system"; setForceDark(false); }
}));

// fal API key persistence. Stored in userData, encrypted with the OS keychain
// via safeStorage when available (falls back to plaintext if not). The FAL_API
// env var (dev launch) always wins so nothing changes for local development.
const keyFile = () => path.join(app.getPath("userData"), "fal-key.bin");
function readStoredKey() {
  try {
    const buf = fs.readFileSync(keyFile());
    if (safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(buf);
    return buf.toString("utf8");
  } catch (_) { return ""; }
}
function writeStoredKey(k) {
  try {
    const data = safeStorage.isEncryptionAvailable()
      ? safeStorage.encryptString(k) : Buffer.from(k, "utf8");
    fs.writeFileSync(keyFile(), data);
    return true;
  } catch (_) { return false; }
}

ipcMain.on("notify", guardOn((_e, payload) => {
  const p = payload || {};
  // macOS refuses notifications from the unpackaged dev binary (UNErrorDomain
  // error 1 — the bare Electron.app can't register with the notification
  // center; a packaged+signed app gets the standard permission prompt and
  // works). When the OS won't show it, fall back to an in-app status toast.
  const fallback = () => {
    if (uiWin && !uiWin.isDestroyed())
      uiWin.webContents.send("notify-fallback", { title: String(p.title || ""), body: String(p.body || "") });
  };
  if (!Notification.isSupported()) { console.warn("[notify] OS notifications not supported"); fallback(); return; }
  try {
    const n = new Notification({ title: String(p.title || "Aesthetic Browser"), body: String(p.body || ""), icon: ICON_PATH });
    n.on("failed", (_e2, err) => { console.warn("[notify] show failed:", err); fallback(); });
    n.show();
    console.log("[notify] shown:", String(p.title || ""));
  } catch (e) { console.warn("[notify] error:", e); fallback(); }
}));

// Whether the stored key is actually encrypted at rest (OS keychain present).
// The onboarding copy uses this so it never claims encryption it didn't apply.
ipcMain.handle("storage-encrypted", guardHandle(() => {
  try { return safeStorage.isEncryptionAvailable(); } catch (_) { return false; }
}));
ipcMain.handle("get-fal-key", guardHandle(() => process.env.FAL_API || readStoredKey()));
ipcMain.handle("set-fal-key", guardHandle((_e, k) => writeStoredKey(String(k || "").trim())));
ipcMain.on("open-external", guardOn((_e, url) => {
  if (typeof url === "string" && /^https:\/\//i.test(url)) shell.openExternal(url);
}));
ipcMain.on("navigate", guardOn((_e, url) => { const wc = activeWc(); if (wc) wc.loadURL(normalizeUrl(url)); }));
ipcMain.on("go-back", guardOn(() => { const wc = activeWc(); if (!wc) return;
  if (wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack()) (wc.navigationHistory ? wc.navigationHistory.goBack() : wc.goBack()); }));
ipcMain.on("go-forward", guardOn(() => { const wc = activeWc(); if (!wc) return;
  if (wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward()) (wc.navigationHistory ? wc.navigationHistory.goForward() : wc.goForward()); }));
// hard=true bypasses the HTTP cache (Chrome's Shift+reload) — the escape hatch
// when a site was updated but the cached copy is still being served.
ipcMain.on("reload", guardOn((_e, hard) => {
  const wc = activeWc();
  if (wc) hard ? wc.reloadIgnoringCache() : wc.reload();
}));
ipcMain.on("input-event", guardOn((_e, evt) => { const wc = activeWc(); if (wc) wc.sendInputEvent(evt); }));

// Tab management.
// activate=false opens a background tab (Chrome-style Cmd+click on a bookmark).
ipcMain.on("new-tab", guardOn((_e, url, activate) => createTab(url || null, activate !== false)));
// One webcam tab at most — re-activating avoids duplicate camera streams.
ipcMain.on("open-webcam", guardOn(() => {
  for (const t of tabs.values())
    if (!t.win.isDestroyed() && isWebcamUrl(t.wc.getURL())) { activateTab(t.id); return; }
  createTab(null, true, WEBCAM_PATH);
}));
ipcMain.on("close-tab", guardOn((_e, id) => closeTab(id)));
ipcMain.on("activate-tab", guardOn((_e, id) => activateTab(id)));
