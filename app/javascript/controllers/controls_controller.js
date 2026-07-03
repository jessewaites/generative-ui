import { Controller } from "@hotwired/stimulus";
import { createCapture } from "../capture";
import { createFalClient } from "../fal_client";
import { createRenderLoop } from "../render_loop";

export default class extends Controller {
  static targets = [
    "output", "source", "prompt", "styles", "status", "fps",
    "steps", "stepsValue", "feedback", "feedbackValue", "scheduleMu", "scheduleMuValue",
  ];

  connect() {
    this.capture = createCapture();
    this.ctx = this.outputTarget.getContext("2d");
    this.setStatus("ready");
  }

  disconnect() {
    this.stop();
  }

  async start() {
    try {
      this.setStatus("requesting source…");
      await this.capture.start(this.sourceTarget.value);

      this.falClient = createFalClient({
        onResult: (uri) => this.loop.notifyResult(uri),
        onError: (err) => this.setStatus(`fal error: ${err?.message || err}`),
      });

      this.loop = createRenderLoop({
        grabFrame: () => this.capture.grabFrame(),
        send: (frame, params) => this.falClient.send(frame, params),
        drawResult: (uri) => this.drawResult(uri),
        getParams: () => this.params(),
        onFps: (n) => { this.fpsTarget.textContent = String(n); },
      });

      this.loop.start();
      this.setStatus("running");
    } catch (err) {
      this.setStatus(`error: ${err.message}`);
    }
  }

  stop() {
    this.loop?.stop();
    this.falClient?.close();
    this.capture?.stop();
    this.fpsTarget.textContent = "0";
    this.setStatus("stopped");
  }

  drawResult(uri) {
    const img = new Image();
    img.onload = () => this.ctx.drawImage(img, 0, 0, 704, 704);
    img.src = uri;
  }

  params() {
    return {
      prompt: this.promptTarget.value || "Turn this into a watercolor painting",
      num_inference_steps: Number(this.stepsTarget.value),
      output_feedback_strength: Number(this.feedbackTarget.value),
      schedule_mu: Number(this.scheduleMuTarget.value),
    };
  }

  updateSliderLabel(event) {
    const key = event.target.dataset.controlsTarget;
    this[`${key}ValueTarget`].textContent = event.target.value;
  }

  setStatus(text) {
    this.statusTarget.textContent = text;
  }
}
