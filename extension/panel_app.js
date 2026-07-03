const FALLBACK_PROMPT = "Turn this into a watercolor painting";
const NO_KEY_STATUS = "enter your fal key";

// Base fal params. `applyStyle` resets to these before layering a style's
// `defaults` on top, so switching styles never leaks a previous style's
// tuning into the next one.
const BASE_PARAMS = {
  num_inference_steps: 3,
  output_feedback_strength: 1,
  schedule_mu: 2.3,
};

// Maps the style-authoring keys (used in app/javascript/styles.js) to the
// fal API param names.
const DEFAULTS_MAP = {
  steps: "num_inference_steps",
  feedback: "output_feedback_strength",
  scheduleMu: "schedule_mu",
};

// Dependency-injected orchestrator for the side panel. Mirrors
// app/javascript/controllers/controls_controller.js but as plain JS with all
// browser/network dependencies passed in, so it can be unit tested with fakes.
export function createPanelApp({ document, keyStore, capture, makeFalClient, makeRenderLoop, styles, filterStore, publishFrame }) {
  const els = {};
  let ctx = null;
  let falClient = null;
  let loop = null;
  let previewRafId = null;

  let currentPrompt = "";
  let currentParams = { ...BASE_PARAMS };
  let customFilters = [];
  let activeFilterId = null;

  function el(id) {
    return document.getElementById(id);
  }

  function setStatus(text) {
    els.status.textContent = text;
  }

  function allFilters() {
    return [...styles, ...customFilters];
  }

  function renderStyleButtons() {
    els.styles.innerHTML = "";
    for (const style of allFilters()) {
      const wrap = document.createElement("span");
      wrap.className = "style-btn";
      if (style.id === activeFilterId) wrap.classList.add("active");

      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = style.label;
      btn.addEventListener("click", () => applyStyle(style));
      wrap.appendChild(btn);

      const isCustom = customFilters.some((f) => f.id === style.id);
      if (isCustom) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "remove";
        remove.textContent = "×";
        remove.setAttribute("aria-label", `Delete ${style.label}`);
        remove.addEventListener("click", async (e) => {
          e.stopPropagation();
          await filterStore.removeFilter(style.id);
          if (activeFilterId === style.id) activeFilterId = null;
          await loadCustomFilters();
          renderStyleButtons();
        });
        wrap.appendChild(remove);
      }

      els.styles.appendChild(wrap);
    }
  }

  function applyStyle(style) {
    currentPrompt = style.prompt;
    activeFilterId = style.id;
    currentParams = { ...BASE_PARAMS };
    const d = style.defaults ?? {};
    for (const [key, value] of Object.entries(d)) {
      const paramKey = DEFAULTS_MAP[key];
      if (!paramKey) continue;
      currentParams[paramKey] = value;
    }
    renderStyleButtons();
  }

  function getParams() {
    return {
      prompt: currentPrompt || FALLBACK_PROMPT,
      ...currentParams,
    };
  }

  function drawResult(uri) {
    publishFrame?.(uri);
  }

  // Live raw preview: draws the current (unstyled) captured frame into
  // #output on every animation frame while a session is running, so the
  // panel shows the real page being captured. The styled result no longer
  // lands here — see drawResult(), which broadcasts it to the stage window.
  function startPreviewLoop() {
    if (typeof requestAnimationFrame !== "function") return;
    if (!ctx) return;
    const step = () => {
      capture.drawTo?.(ctx);
      previewRafId = requestAnimationFrame(step);
    };
    previewRafId = requestAnimationFrame(step);
  }

  function stopPreviewLoop() {
    if (previewRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(previewRafId);
    }
    previewRafId = null;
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
        getParams,
        onFps: (n) => { els.fps.textContent = String(n); },
      });

      loop.start();
      startPreviewLoop();
      setStatus("running");
    } catch (err) {
      setStatus(`error: ${err.message}`);
    }
  }

  function stop() {
    stopPreviewLoop();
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

  async function loadCustomFilters() {
    customFilters = filterStore ? await filterStore.getFilters() : [];
  }

  function showNewFilterForm() {
    els.newFilterName.value = "";
    els.newFilterPrompt.value = "";
    els.newFilterStatus.textContent = "";
    els.newFilterForm.hidden = false;
  }

  function hideNewFilterForm() {
    els.newFilterForm.hidden = true;
    els.newFilterStatus.textContent = "";
  }

  async function saveNewFilter() {
    const label = els.newFilterName.value.trim();
    const prompt = els.newFilterPrompt.value.trim();
    if (!label || !prompt) {
      els.newFilterStatus.textContent = "enter a name and a prompt";
      return;
    }
    const filter = await filterStore.addFilter({ label, prompt });
    hideNewFilterForm();
    await loadCustomFilters();
    applyStyle(filter);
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
    els.styles = el("styles");
    els.newFilter = el("newFilter");
    els.newFilterForm = el("newFilterForm");
    els.newFilterName = el("newFilterName");
    els.newFilterPrompt = el("newFilterPrompt");
    els.saveFilter = el("saveFilter");
    els.cancelFilter = el("cancelFilter");
    els.newFilterStatus = el("newFilterStatus");

    ctx = els.output.getContext("2d");

    const existingKey = await keyStore.getKey();
    if (existingKey) {
      els.apiKey.value = existingKey;
      els.keyStatus.textContent = "key saved ✓";
    }

    await loadCustomFilters();
    renderStyleButtons();

    const defaultStyle = allFilters()[0];
    if (defaultStyle) {
      applyStyle(defaultStyle);
    } else {
      currentPrompt = FALLBACK_PROMPT;
    }

    els.saveKey.addEventListener("click", () => saveKey());
    els.start.addEventListener("click", () => start());
    els.stop.addEventListener("click", () => stop());

    if (els.newFilter) {
      els.newFilter.addEventListener("click", () => showNewFilterForm());
    }
    if (els.saveFilter) {
      els.saveFilter.addEventListener("click", () => saveNewFilter());
    }
    if (els.cancelFilter) {
      els.cancelFilter.addEventListener("click", () => hideNewFilterForm());
    }

    const openViewer = el("openViewer");
    if (openViewer && typeof chrome !== "undefined" && chrome.windows?.create) {
      openViewer.addEventListener("click", () =>
        chrome.windows.create({
          url: chrome.runtime.getURL("viewer.html"),
          type: "popup",
          width: 1024,
          height: 900,
        })
      );
    }

    setStatus("ready");
  }

  return { boot, start, stop, handleSourceEnded, applyStyle, getParams, drawResult };
}
