import { Controller } from "@hotwired/stimulus";
import { createCapture } from "../capture";
import { createFalClient } from "../fal_client";
import { createRenderLoop } from "../render_loop";
import { STYLES } from "../styles";

export default class extends Controller {
  static targets = [
    "output", "source", "prompt", "styles", "status", "fps",
    "steps", "stepsValue", "feedback", "feedbackValue", "scheduleMu", "scheduleMuValue",
  ];

  connect() {
    this.capture = createCapture({ onEnded: () => this.handleSourceEnded() });
    this.ctx = this.outputTarget.getContext("2d");
    this.setStatus("ready");
    this.renderStyleButtons();
  }

  disconnect() {
    this.stop();
  }

  async start() {
    this.stop();
    try {
      this.setStatus("requesting source…");
      await this.capture.start(this.sourceTarget.value);

      this.falClient = createFalClient({
        onResult: (uri) => this.loop.notifyResult(uri),
        onError: (err) => {
          this.loop?.notifyError();
          this.setStatus(`fal error: ${err?.message || err}`);
        },
        config: { proxyUrl: "/fal/proxy" },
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

  handleSourceEnded() {
    this.stop();
    this.setStatus("source ended");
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

  renderStyleButtons() {
    this.stylesTarget.innerHTML = "";
    for (const style of STYLES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = style.label;
      btn.className =
        "rounded-md border border-neutral-700 px-2 py-2 text-xs hover:bg-neutral-800";
      btn.addEventListener("click", () => this.applyStyle(style));
      this.stylesTarget.appendChild(btn);
    }
  }

  applyStyle(style) {
    this.promptTarget.value = style.prompt;
    const d = style.defaults ?? {};
    for (const [key, value] of Object.entries(d)) {
      if (!this[`${key}Target`]) continue;
      this[`${key}Target`].value = value;
      this[`${key}ValueTarget`].textContent = String(value);
    }
  }
}
