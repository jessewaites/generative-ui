import { Controller } from "@hotwired/stimulus";
import { createCapture } from "../capture";
import { createFalClient } from "../fal_client";

export default class extends Controller {
  static targets = [
    "output", "source", "prompt", "styles", "status", "fps",
    "steps", "stepsValue", "feedback", "feedbackValue", "scheduleMu", "scheduleMuValue",
  ];

  connect() {
    this.capture = createCapture();
    this.previewTimer = null;
    this.setStatus("ready");

    // Dev proof: run `window.feltTestFal()` in the console after starting a source.
    window.feltTestFal = () => this.testFal();
  }

  disconnect() {
    this.stop();
  }

  async start() {
    try {
      this.setStatus("requesting source…");
      await this.capture.start(this.sourceTarget.value);
      this.setStatus("previewing raw feed");
      this.startPreview();
    } catch (err) {
      this.setStatus(`error: ${err.message}`);
    }
  }

  stop() {
    if (this.previewTimer) cancelAnimationFrame(this.previewTimer);
    this.previewTimer = null;
    this.capture?.stop();
    this.setStatus("stopped");
  }

  // Temporary raw-feed preview (replaced by the AI render loop in Task 6).
  startPreview() {
    const ctx = this.outputTarget.getContext("2d");
    const tick = () => {
      const uri = this.capture.grabFrame();
      if (uri) {
        const img = new Image();
        img.onload = () => ctx.drawImage(img, 0, 0, 704, 704);
        img.src = uri;
      }
      this.previewTimer = requestAnimationFrame(tick);
    };
    tick();
  }

  // One-shot: grab a frame, send it once, draw whatever fal returns.
  testFal() {
    const uri = this.capture.grabFrame();
    if (!uri) { this.setStatus("no frame — start a source first"); return; }
    const ctx = this.outputTarget.getContext("2d");
    const client = createFalClient({
      onResult: (resultUri) => {
        const img = new Image();
        img.onload = () => { ctx.drawImage(img, 0, 0, 704, 704); this.setStatus("fal round-trip OK"); };
        img.src = resultUri;
        client.close();
      },
      onError: (err) => this.setStatus(`fal error: ${err?.message || err}`),
    });
    this.setStatus("sent one frame to fal…");
    client.send(uri, { prompt: "Turn this into a watercolor painting", num_inference_steps: 3 });
  }

  updateSliderLabel(event) {
    const key = event.target.dataset.controlsTarget;
    this[`${key}ValueTarget`].textContent = event.target.value;
  }

  setStatus(text) {
    this.statusTarget.textContent = text;
  }
}
