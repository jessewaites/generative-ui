const DEFAULT_PROMPT = "Turn this into a watercolor painting";
const NO_KEY_STATUS = "enter your fal key";

// Dependency-injected orchestrator for the side panel. Mirrors
// app/javascript/controllers/controls_controller.js but as plain JS with all
// browser/network dependencies passed in, so it can be unit tested with fakes.
export function createPanelApp({ document, keyStore, capture, makeFalClient, makeRenderLoop, styles }) {
  const els = {};
  let ctx = null;
  let falClient = null;
  let loop = null;

  function el(id) {
    return document.getElementById(id);
  }

  function setStatus(text) {
    els.status.textContent = text;
  }

  function renderStyleButtons() {
    els.styles.innerHTML = "";
    for (const style of styles) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = style.label;
      btn.addEventListener("click", () => applyStyle(style));
      els.styles.appendChild(btn);
    }
  }

  function applyStyle(style) {
    els.prompt.value = style.prompt;
    const d = style.defaults ?? {};
    for (const [key, value] of Object.entries(d)) {
      const input = els[key];
      const label = els[`${key}Value`];
      if (!input) continue;
      input.value = value;
      if (label) label.textContent = String(value);
    }
  }

  function updateSliderLabel(inputEl, labelEl) {
    labelEl.textContent = inputEl.value;
  }

  function params() {
    return {
      prompt: els.prompt.value || DEFAULT_PROMPT,
      num_inference_steps: Number(els.steps.value),
      output_feedback_strength: Number(els.feedback.value),
      schedule_mu: Number(els.scheduleMu.value),
    };
  }

  function drawResult(uri) {
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0, 704, 704);
    img.src = uri;
  }

  async function saveKey() {
    const trimmed = els.apiKey.value.trim();
    if (!trimmed) {
      els.keyStatus.textContent = "enter a key";
      return;
    }
    await keyStore.setKey(trimmed);
    els.keyStatus.textContent = "key saved ✓";
  }

  async function start() {
    if (loop || falClient) {
      stop();
    }
    try {
      const key = await keyStore.getKey();
      if (!key) {
        setStatus(NO_KEY_STATUS);
        return;
      }

      await capture.start("screen");

      falClient = makeFalClient({
        onResult: (uri) => loop.notifyResult(uri),
        onError: (err) => {
          loop?.notifyError();
          setStatus(`fal error: ${err?.message || err}`);
        },
        config: { credentials: key, suppressLocalCredentialsWarning: true },
      });

      loop = makeRenderLoop({
        grabFrame: () => capture.grabFrame(),
        send: (frame, p) => falClient.send(frame, p),
        drawResult,
        getParams: params,
        onFps: (n) => { els.fps.textContent = String(n); },
      });

      loop.start();
      setStatus("running");
    } catch (err) {
      setStatus(`error: ${err.message}`);
    }
  }

  function stop() {
    loop?.stop();
    falClient?.close();
    capture?.stop();
    els.fps.textContent = "0";
    setStatus("stopped");
  }

  function handleSourceEnded() {
    stop();
    setStatus("source ended");
  }

  async function boot() {
    els.status = el("status");
    els.fps = el("fps");
    els.output = el("output");
    els.apiKey = el("apiKey");
    els.saveKey = el("saveKey");
    els.keyStatus = el("keyStatus");
    els.start = el("start");
    els.stop = el("stop");
    els.prompt = el("prompt");
    els.styles = el("styles");
    els.steps = el("steps");
    els.stepsValue = el("stepsValue");
    els.feedback = el("feedback");
    els.feedbackValue = el("feedbackValue");
    els.scheduleMu = el("scheduleMu");
    els.scheduleMuValue = el("scheduleMuValue");

    ctx = els.output.getContext("2d");

    const existingKey = await keyStore.getKey();
    if (existingKey) {
      els.apiKey.value = existingKey;
      els.keyStatus.textContent = "key saved ✓";
    }

    renderStyleButtons();

    els.steps.addEventListener("input", () => updateSliderLabel(els.steps, els.stepsValue));
    els.feedback.addEventListener("input", () => updateSliderLabel(els.feedback, els.feedbackValue));
    els.scheduleMu.addEventListener("input", () => updateSliderLabel(els.scheduleMu, els.scheduleMuValue));

    els.saveKey.addEventListener("click", () => saveKey());
    els.start.addEventListener("click", () => start());
    els.stop.addEventListener("click", () => stop());

    const openViewer = el("openViewer");
    if (openViewer && typeof chrome !== "undefined" && chrome.tabs?.create) {
      openViewer.addEventListener("click", () =>
        chrome.tabs.create({ url: chrome.runtime.getURL("viewer.html") })
      );
    }

    setStatus("ready");
  }

  return { boot, start, stop, handleSourceEnded, applyStyle, params, drawResult };
}
