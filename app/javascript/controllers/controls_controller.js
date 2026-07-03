import { Controller } from "@hotwired/stimulus";

export default class extends Controller {
  static targets = [
    "output", "source", "prompt", "styles", "status", "fps",
    "steps", "stepsValue", "feedback", "feedbackValue", "scheduleMu", "scheduleMuValue",
  ];

  connect() {
    this.setStatus("ready");
  }

  updateSliderLabel(event) {
    const key = event.target.dataset.controlsTarget;
    this[`${key}ValueTarget`].textContent = event.target.value;
  }

  start() { /* Task 6 */ }
  stop() { /* Task 6 */ }

  setStatus(text) {
    this.statusTarget.textContent = text;
  }
}
