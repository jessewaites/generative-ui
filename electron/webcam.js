// Standalone local page (loaded via loadFile, NOT bundled by esbuild). Uses
// only browser globals — no imports. This page runs inside an offscreen (OSR)
// tab, so whatever it paints flows through the normal frame→fal pipeline and
// comes back stylized in the currently selected aesthetic.
//
// The feed is drawn onto a full-viewport canvas via requestAnimationFrame
// rather than a bare <video>: OSR repaints on invalidation, and canvas draws
// guarantee continuous invalidation (a composited <video> may not). The draw
// is mirrored for a natural selfie view.

const intro = document.getElementById("intro");
const stage = document.getElementById("stage");
const paused = document.getElementById("paused");
const feed = document.getElementById("feed");
const enable = document.getElementById("enable");
const status = document.getElementById("status");
const ctx = feed.getContext("2d");

const video = document.createElement("video");
video.muted = true;
video.playsInline = true;

let stream = null;
let raf = 0;
let enabled = false; // user has granted at least once — allows silent auto-resume

function setStatus(text, isError) {
  status.textContent = text || "";
  status.className = isError ? "error" : "";
}

function stopStream() {
  if (raf) { cancelAnimationFrame(raf); raf = 0; }
  if (stream) { for (const t of stream.getTracks()) t.stop(); stream = null; }
}

// Cover-fit the video into the viewport canvas, mirrored horizontally.
function draw() {
  const w = window.innerWidth, h = window.innerHeight;
  if (feed.width !== w) feed.width = w;
  if (feed.height !== h) feed.height = h;
  const vw = video.videoWidth, vh = video.videoHeight;
  if (vw && vh) {
    const scale = Math.max(w / vw, h / vh);
    const sw = w / scale, sh = h / scale;
    const sx = (vw - sw) / 2, sy = (vh - sh) / 2;
    ctx.save();
    ctx.scale(-1, 1);
    ctx.drawImage(video, sx, sy, sw, sh, -w, 0, w, h);
    ctx.restore();
  }
  raf = requestAnimationFrame(draw);
}

async function start() {
  stopStream();
  setStatus("Requesting camera…");
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus("Camera access isn't available here.", true);
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    video.srcObject = stream;
    await video.play();
    enabled = true;
    setStatus("");
    intro.hidden = true;
    stage.hidden = false;
    paused.hidden = true;
    // Tell the browser chrome the feed is live (#live → "aesthetic://webcam/live")
    // so it starts painting styled frames — the intro stays unstylized until now.
    location.hash = "live";
    // Unplugged / OS-revoked mid-stream → back to the intro to re-enable.
    for (const t of stream.getTracks()) t.onended = () => backToIntro("Camera disconnected.");
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(draw);
  } catch (err) {
    if (err && err.name === "NotAllowedError") {
      backToIntro(
        "macOS blocked the camera. Open System Settings → Privacy & Security → Camera, " +
        "enable this app, then click Enable camera again."
      );
    } else {
      const name = (err && err.name) || "Error";
      const message = (err && err.message) || "Unknown error";
      backToIntro(`Couldn't access the camera (${name}: ${message}). Check your camera and try again.`);
    }
  }
}

function backToIntro(message) {
  stopStream();
  enabled = false;
  stage.hidden = true;
  intro.hidden = false;
  setStatus(message || "", !!message);
  location.hash = ""; // back to "aesthetic://webcam" → intro stays unstylized
}

// Called by the main process on tab switches (OSR background tabs get no
// reliable visibilitychange). Deactivated → release the camera so the OS
// indicator light goes off; reactivated → resume silently (our permission
// handler re-grants without any prompt).
window.__camActive = (active) => {
  if (!enabled) return;
  if (active) {
    if (!stream) start();
  } else {
    stopStream();
    paused.hidden = false;
  }
};

window.addEventListener("pagehide", stopStream);
enable.addEventListener("click", start);
