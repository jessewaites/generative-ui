const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("unreal", {
  // Read a bundled binary asset (e.g. a .glb model) as an ArrayBuffer. The read
  // happens in the main process (the sandboxed preload has no fs), sidestepping
  // the page CSP / file:// fetch restrictions. Returns a Promise<ArrayBuffer>.
  readAsset: (name) => ipcRenderer.invoke("read-asset", name),
  onFrame:    (cb) => ipcRenderer.on("frame",     (_e, uri) => cb(uri)),
  onNavState: (cb) => ipcRenderer.on("nav-state", (_e, s)   => cb(s)),
  onCursor:   (cb) => ipcRenderer.on("cursor",    (_e, t)   => cb(t)),
  navigate:     (url) => ipcRenderer.send("navigate", url),
  goBack:       ()    => ipcRenderer.send("go-back"),
  goForward:    ()    => ipcRenderer.send("go-forward"),
  reload:       (hard) => ipcRenderer.send("reload", !!hard),
  newTab:       (url, activate = true) => ipcRenderer.send("new-tab", url, activate),
  openWebcam:   ()    => ipcRenderer.send("open-webcam"),
  closeTab:     (id)  => ipcRenderer.send("close-tab", id),
  activateTab:  (id)  => ipcRenderer.send("activate-tab", id),
  onTabs:       (cb)  => ipcRenderer.on("tabs", (_e, list) => cb(list)),
  forwardInput: (evt) => ipcRenderer.send("input-event", evt),
  getFalKey:    ()    => ipcRenderer.invoke("get-fal-key"),
  setFalKey:    (k)   => ipcRenderer.invoke("set-fal-key", k),
  storageEncrypted: () => ipcRenderer.invoke("storage-encrypted"),
  getBlockCount: ()   => ipcRenderer.invoke("get-block-count"),
  openExternal: (url) => ipcRenderer.send("open-external", url),
  // Inspect overlay + scrollbar: query the real (OSR) page.
  inspectAt:      (x, y) => ipcRenderer.invoke("inspect-at", { x, y }),
  getScrollInfo:  ()     => ipcRenderer.invoke("get-scroll-info"),
  getFocusedField: ()    => ipcRenderer.invoke("get-focused-field"),
  // Native right-click menu + save-as-image.
  setTheme:        (mode) => ipcRenderer.send("set-theme", mode),
  notify:          (payload) => ipcRenderer.send("notify", payload),
  onNotifyFallback: (cb) => ipcRenderer.on("notify-fallback", (_e, p) => cb(p)),
  showContextMenu: (info) => ipcRenderer.send("show-context-menu", info),
  showBookmarkMenu: (payload) => ipcRenderer.send("show-bookmark-menu", payload),
  onBookmarkAction: (cb) => ipcRenderer.on("bookmark-action", (_e, a) => cb(a)),
  saveImage:       (dataUrl) => ipcRenderer.send("save-image", dataUrl),
  onToggleInspect:    (cb) => ipcRenderer.on("toggle-inspect", () => cb()),
  onSaveImageRequest: (cb) => ipcRenderer.on("save-image-request", () => cb()),
});
