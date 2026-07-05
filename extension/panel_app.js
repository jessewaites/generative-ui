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

// The demo opens on "Felt" (the default style) and the first couple of
// Shuffle presses walk through a scripted sequence before handing off to
// random picks, so the live demo always shows Felt -> Wood -> Claymation ->
// random... regardless of how Math.random() would have shuffled otherwise.
const SHUFFLE_OPENERS = ["wood", "claymation"];

// Dependency-injected orchestrator for the side panel. Mirrors
// app/javascript/controllers/controls_controller.js but as plain JS with all
// browser/network dependencies passed in, so it can be unit tested with fakes.
export function createPanelApp({ document, keyStore, capture, makeFalClient, makeRenderLoop, styles, filterStore, sourceStore, openHelpTab }) {
  const els = {};
  let ctx = null;
  let falClient = null;
  let loop = null;

  let currentPrompt = "";
  let currentParams = { ...BASE_PARAMS };
  let customFilters = [];
  let activeFilterId = null;
  let currentFilterId = null;
  let running = false;
  let shuffleStep = 0;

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
    currentFilterId = style.id;
    currentParams = { ...BASE_PARAMS };
    const d = style.defaults ?? {};
    for (const [key, value] of Object.entries(d)) {
      const paramKey = DEFAULTS_MAP[key];
      if (!paramKey) continue;
      currentParams[paramKey] = value;
    }
    renderStyleButtons();
  }

  // Picks a random filter (built-in + custom) that isn't the currently
  // selected one and applies it, so users can cycle looks mid-recording
  // without opening Options. If there's only one filter total, just
  // (re)apply it.
  //
  // The first couple of presses are scripted (see SHUFFLE_OPENERS) so the
  // live demo reliably shows Felt -> Wood -> Claymation before handing off
  // to genuinely random picks. shuffleStep lives in this closure, so it
  // resets naturally every time createPanelApp() is called (fresh launch).
  function shuffleFilter() {
    const filters = allFilters();
    if (filters.length === 0) return;

    while (shuffleStep < SHUFFLE_OPENERS.length) {
      const scriptedId = SHUFFLE_OPENERS[shuffleStep];
      shuffleStep += 1;
      const scripted = filters.find((f) => f.id === scriptedId);
      if (scripted) {
        applyStyle(scripted);
        return;
      }
      // Scripted id isn't in the current filter list (e.g. removed) — skip
      // it and fall through to the next scripted id, or to random below.
    }

    const candidates = filters.filter((f) => f.id !== currentFilterId);
    const pool = candidates.length > 0 ? candidates : filters;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    applyStyle(pick);
  }

  function getParams() {
    return {
      prompt: currentPrompt || FALLBACK_PROMPT,
      ...currentParams,
    };
  }

  function drawResult(uri) {
    if (!ctx) return;
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0, els.output.width, els.output.height);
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

  function setToggleLabel(text) {
    if (els.toggle) els.toggle.textContent = text;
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

      await capture.start(els.source?.value || "screen");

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
      running = true;
      setToggleLabel("Stop");
      setStatus("running");
    } catch (err) {
      running = false;
      setToggleLabel("Start");
      setStatus(`error: ${err.message}`);
    }
  }

  function stop() {
    loop?.stop();
    falClient?.close();
    capture?.stop();
    els.fps.textContent = "0";
    running = false;
    setToggleLabel("Start");
    setStatus("stopped");
  }

  function handleSourceEnded() {
    stop();
    setStatus("source ended");
  }

  function toggleStartStop() {
    if (running) {
      stop();
    } else {
      start();
    }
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

  function switchTab(tabName) {
    const tabs = [
      { button: els.tabViewer, panel: els.viewerPanel },
      { button: els.tabOptions, panel: els.optionsPanel },
      { button: els.tabSettings, panel: els.settingsPanel },
    ];
    for (const { button, panel } of tabs) {
      if (!button || !panel) continue;
      const isActive = button.id === `tab${tabName}`;
      panel.hidden = !isActive;
      button.classList.toggle("active", isActive);
    }
  }

  async function boot() {
    els.status = el("status");
    els.fps = el("fps");
    els.output = el("output");
    els.source = el("source");
    els.apiKey = el("apiKey");
    els.grantCamera = el("grantCamera");
    els.saveKey = el("saveKey");
    els.keyStatus = el("keyStatus");
    els.toggle = el("toggle");
    els.shuffle = el("shuffle");
    els.styles = el("styles");
    els.newFilter = el("newFilter");
    els.newFilterForm = el("newFilterForm");
    els.newFilterName = el("newFilterName");
    els.newFilterPrompt = el("newFilterPrompt");
    els.saveFilter = el("saveFilter");
    els.cancelFilter = el("cancelFilter");
    els.newFilterStatus = el("newFilterStatus");
    els.tabViewer = el("tabViewer");
    els.tabOptions = el("tabOptions");
    els.tabSettings = el("tabSettings");
    els.viewerPanel = el("viewerPanel");
    els.optionsPanel = el("optionsPanel");
    els.settingsPanel = el("settingsPanel");

    ctx = els.output.getContext("2d");

    const existingKey = await keyStore.getKey();
    if (existingKey) {
      els.apiKey.value = existingKey;
      els.keyStatus.textContent = "key saved ✓";
    }

    const savedSource = sourceStore ? await sourceStore.getSource() : "screen";
    if (els.source) els.source.value = savedSource;
    if (els.source) els.source.addEventListener("change", () => sourceStore?.setSource(els.source.value));

    await loadCustomFilters();
    renderStyleButtons();

    const defaultStyle = allFilters().find((s) => s.id === "felt-craft") ?? allFilters()[0];
    if (defaultStyle) {
      applyStyle(defaultStyle);
    } else {
      currentPrompt = FALLBACK_PROMPT;
    }

    if (els.grantCamera) els.grantCamera.addEventListener("click", () => openHelpTab?.());

    els.saveKey.addEventListener("click", () => saveKey());
    if (els.toggle) {
      els.toggle.addEventListener("click", () => toggleStartStop());
    }
    if (els.shuffle) {
      els.shuffle.addEventListener("click", () => shuffleFilter());
    }

    if (els.tabViewer) {
      els.tabViewer.addEventListener("click", () => switchTab("Viewer"));
    }
    if (els.tabOptions) {
      els.tabOptions.addEventListener("click", () => switchTab("Options"));
    }
    if (els.tabSettings) {
      els.tabSettings.addEventListener("click", () => switchTab("Settings"));
    }
    switchTab("Viewer");

    if (els.newFilter) {
      els.newFilter.addEventListener("click", () => showNewFilterForm());
    }
    if (els.saveFilter) {
      els.saveFilter.addEventListener("click", () => saveNewFilter());
    }
    if (els.cancelFilter) {
      els.cancelFilter.addEventListener("click", () => hideNewFilterForm());
    }

    setStatus("ready");
  }

  return { boot, start, stop, handleSourceEnded, applyStyle, shuffleFilter, getParams, drawResult };
}
