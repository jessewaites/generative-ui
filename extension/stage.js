// Display-only stage for the Felt fullscreen window. Plain, dependency-free
// script (no bundler, no imports) — MV3 extension pages run under the
// default `script-src 'self'` CSP, which forbids inline scripts, so this has
// to be loaded as a static file rather than inlined into viewer.html.
//
// It has no capture pipeline of its own: it just listens on the
// "felt-stream" BroadcastChannel that the side panel publishes styled
// frames to, and draws whatever arrives onto a big square canvas.
(function () {
  const canvas = document.getElementById("stage");
  const waiting = document.getElementById("waiting");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  let channel;
  try {
    channel = new BroadcastChannel("felt-stream");
  } catch (err) {
    return;
  }

  channel.onmessage = (event) => {
    const uri = event && event.data;
    if (typeof uri !== "string" || !uri) return;

    const img = new Image();
    img.onload = () => {
      if (waiting) waiting.style.display = "none";
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    };
    // Ignore malformed/undecodable payloads instead of throwing.
    img.onerror = () => {};
    img.src = uri;
  };
})();
