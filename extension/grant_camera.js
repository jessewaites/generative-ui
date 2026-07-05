// Standalone extension page (loaded directly, NOT bundled by esbuild). Uses
// only browser globals — no imports. Opening getUserMedia from a normal
// browser tab (rather than the side panel) lets Chrome surface its camera
// permission prompt in the address bar; the grant then persists for the
// extension origin, so the side panel's Webcam source works afterward.

const status = document.getElementById("status");
const preview = document.getElementById("preview");
const retry = document.getElementById("retry");

let currentStream = null;

function setStatus(text, kind) {
  status.textContent = text;
  status.className = kind || "";
}

function stopStream() {
  if (!currentStream) return;
  for (const track of currentStream.getTracks()) {
    track.stop();
  }
  currentStream = null;
}

async function requestCamera() {
  stopStream();
  preview.style.display = "none";
  setStatus("Requesting camera…");

  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus("This browser can't access the camera from here.", "error");
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    currentStream = stream;
    preview.srcObject = stream;
    preview.style.display = "block";
    setStatus(
      "✓ Camera enabled! You can close this tab — the Webcam source will now work in the side panel.",
      "success"
    );
  } catch (err) {
    preview.style.display = "none";
    if (err && err.name === "NotAllowedError") {
      setStatus(
        "Chrome blocked the camera. Click the camera icon at the right of the address bar → choose Allow → then click Try again. On a Mac, also check System Settings → Privacy & Security → Camera and make sure Google Chrome is turned on.",
        "error"
      );
    } else {
      const name = err?.name || "Error";
      const message = err?.message || "Unknown error";
      setStatus(`Couldn't access the camera (${name}: ${message}). Please check your camera and click Try again.`, "error");
    }
  }
}

retry.addEventListener("click", () => requestCamera());
requestCamera();
