import { Controller } from "@hotwired/stimulus";
import { createCapture } from "../capture";

export default class extends Controller {
  static targets = [
    "output", "source", "prompt", "styles", "status", "fps",
    "steps", "stepsValue", "feedback", "feedbackValue", "scheduleMu", "scheduleMuValue",
  ];

  connect() {
    this.capture = createCapture();
    this.previewTimer = null;
    this.setStatus("ready");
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

  updateSliderLabel(event) {
    const key = event.target.dataset.controlsTarget;
    this[`${key}ValueTarget`].textContent = event.target.value;
  }

  setStatus(text) {
    this.statusTarget.textContent = text;
  }
}
