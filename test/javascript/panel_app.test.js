import { beforeEach, describe, expect, test, vi } from "vitest";
import { createPanelApp } from "../../extension/panel_app.js";
import { STYLES } from "../../app/javascript/styles.js";

const PANEL_HTML = `
  <header>
    <h1>Generative UI</h1>
    <span id="status"></span>
    <span id="fps"></span>
  </header>

  <div class="toggle-bar">
    <button id="toggle" class="primary toggle-btn" type="button">Start</button>
    <button id="shuffle" class="secondary-btn toggle-btn" type="button">🔀 Shuffle</button>
  </div>

  <nav class="tab-bar">
    <button id="tabViewer" class="tab-btn active" type="button">Viewer</button>
    <button id="tabOptions" class="tab-btn" type="button">Options</button>
    <button id="tabSettings" class="tab-btn" type="button">Settings</button>
  </nav>

  <section id="viewerPanel">
    <canvas id="output" width="704" height="704"></canvas>
  </section>

  <section id="optionsPanel" hidden>
    <div id="styles"></div>
    <button id="newFilter">+ New filter</button>
    <div id="newFilterForm" hidden>
      <input id="newFilterName" type="text">
      <textarea id="newFilterPrompt"></textarea>
      <span id="newFilterStatus"></span>
      <button id="saveFilter">Save</button>
      <button id="cancelFilter">Cancel</button>
    </div>
  </section>

  <section id="settingsPanel" hidden>
    <label for="source">Source</label>
    <select id="source">
      <option value="screen">Screen share</option>
      <option value="webcam">Webcam</option>
    </select>
    <button id="grantCamera" type="button" class="secondary-btn">📷 Grant camera access</button>
    <input id="apiKey" type="password">
    <button id="saveKey">Save</button>
    <span id="keyStatus"></span>
  </section>

  <footer>
    Built in Boston by <a href="https://JesseWaites.com" target="_blank" rel="noopener">Jesse Waites</a>
  </footer>
`;

const FAKE_STYLES = [
  { id: "a", label: "Style A", prompt: "prompt a" },
  { id: "b", label: "Style B", prompt: "prompt b", defaults: { feedback: 0.9 } },
];

function makeFakeKeyStore(initialKey = "") {
  let key = initialKey;
  return {
    async getKey() { return key; },
    async setKey(k) { key = k; },
  };
}

function makeFakeSourceStore(initial = "screen") {
  let source = initial;
  return {
    async getSource() { return source; },
    async setSource(v) { source = v; },
  };
}

function makeFakeCapture() {
  return {
    start: vi.fn(async () => {}),
    stop: vi.fn(),
    grabFrame: vi.fn(() => "data:image/jpeg;base64,FRAME"),
    active: true,
  };
}

function makeFakeFilterStore(initial = []) {
  let filters = [...initial];
  return {
    async getFilters() { return filters; },
    addFilter: vi.fn(async ({ label, prompt }) => {
      const filter = { id: `custom-${filters.length}`, label, prompt };
      filters = [...filters, filter];
      return filter;
    }),
    removeFilter: vi.fn(async (id) => {
      filters = filters.filter((f) => f.id !== id);
    }),
  };
}

function buildApp({ key = "", customFilters = [], source = "screen", openHelpTab = vi.fn() } = {}) {
  document.body.innerHTML = PANEL_HTML;
  // jsdom doesn't implement canvas 2D contexts; stub it so getContext("2d")
  // returns a harmless fake instead of logging "Not implemented" noise.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() });
  const keyStore = makeFakeKeyStore(key);
  const capture = makeFakeCapture();
  const filterStore = makeFakeFilterStore(customFilters);
  const sourceStore = makeFakeSourceStore(source);

  const falClientStub = { send: vi.fn(), close: vi.fn() };
  const makeFalClient = vi.fn(() => falClientStub);

  const loopStub = { start: vi.fn(), stop: vi.fn(), notifyResult: vi.fn(), notifyError: vi.fn() };
  let capturedDrawResult;
  const makeRenderLoop = vi.fn((opts) => {
    capturedDrawResult = opts.drawResult;
    return loopStub;
  });

  const app = createPanelApp({
    document,
    keyStore,
    capture,
    makeFalClient,
    makeRenderLoop,
    styles: FAKE_STYLES,
    filterStore,
    sourceStore,
    openHelpTab,
  });

  return {
    app,
    keyStore,
    capture,
    makeFalClient,
    makeRenderLoop,
    falClientStub,
    loopStub,
    filterStore,
    sourceStore,
    openHelpTab,
    getDrawResult: () => capturedDrawResult,
  };
}

describe("createPanelApp boot", () => {
  test("renders one button per built-in style", async () => {
    const { app } = buildApp();
    await app.boot();
    const buttons = document.querySelectorAll("#styles button:not(.remove)");
    expect(buttons.length).toBe(FAKE_STYLES.length);
    expect(buttons[0].textContent).toBe("Style A");
    expect(buttons[1].textContent).toBe("Style B");
  });

  test("renders built-in and custom filters together", async () => {
    const { app } = buildApp({
      customFilters: [{ id: "custom-0", label: "My Filter", prompt: "my custom prompt" }],
    });
    await app.boot();
    const buttons = document.querySelectorAll("#styles button:not(.remove)");
    expect(buttons.length).toBe(FAKE_STYLES.length + 1);
    expect(buttons[2].textContent).toBe("My Filter");
  });

  test("custom filter buttons get a delete affordance, built-in ones do not", async () => {
    const { app } = buildApp({
      customFilters: [{ id: "custom-0", label: "My Filter", prompt: "my custom prompt" }],
    });
    await app.boot();
    const removeButtons = document.querySelectorAll("#styles .remove");
    expect(removeButtons.length).toBe(1);
  });

  test("pre-selects a default style on boot so a prompt exists before any click", async () => {
    const { app } = buildApp();
    await app.boot();
    expect(app.getParams().prompt).toBe("prompt a");
  });

  test("prefills the api key and key status when a key is already saved", async () => {
    const { app } = buildApp({ key: "sk-existing" });
    await app.boot();
    expect(document.getElementById("apiKey").value).toBe("sk-existing");
    expect(document.getElementById("keyStatus").textContent).toBe("key saved ✓");
  });

  test("leaves the api key and key status blank when no key is saved", async () => {
    const { app } = buildApp();
    await app.boot();
    expect(document.getElementById("apiKey").value).toBe("");
    expect(document.getElementById("keyStatus").textContent).toBe("");
  });
});

describe("createPanelApp source selector", () => {
  test("boot() restores the saved source into the #source select", async () => {
    const { app } = buildApp({ source: "webcam" });
    await app.boot();
    expect(document.getElementById("source").value).toBe("webcam");
  });

  test("start() passes the selected source to capture.start", async () => {
    const { app, capture } = buildApp({ key: "sk-abc", source: "webcam" });
    await app.boot();
    await app.start();
    expect(capture.start).toHaveBeenCalledWith("webcam");
  });
});

describe("createPanelApp grant camera button", () => {
  test("clicking #grantCamera opens the help tab once", async () => {
    const { app, openHelpTab } = buildApp();
    await app.boot();

    document.getElementById("grantCamera").click();

    expect(openHelpTab).toHaveBeenCalledTimes(1);
  });
});

describe("createPanelApp applyStyle", () => {
  test("sets the prompt used by getParams()", async () => {
    const { app } = buildApp();
    await app.boot();
    app.applyStyle(FAKE_STYLES[0]);
    expect(app.getParams().prompt).toBe("prompt a");
  });

  test("applies a style's defaults mapping onto the internal fal params", async () => {
    const { app } = buildApp();
    await app.boot();

    app.applyStyle(FAKE_STYLES[0]);
    expect(app.getParams().output_feedback_strength).toBe(1);

    app.applyStyle(FAKE_STYLES[1]);
    const params = app.getParams();
    expect(params.prompt).toBe("prompt b");
    expect(params.output_feedback_strength).toBe(0.9);
    // untouched base defaults remain
    expect(params.num_inference_steps).toBe(3);
    expect(params.schedule_mu).toBe(2.3);
  });

  test("switching back to a style without defaults resets params to base", async () => {
    const { app } = buildApp();
    await app.boot();
    app.applyStyle(FAKE_STYLES[1]);
    expect(app.getParams().output_feedback_strength).toBe(0.9);
    app.applyStyle(FAKE_STYLES[0]);
    expect(app.getParams().output_feedback_strength).toBe(1);
  });

  test("marks the selected style's button active and clears the others; re-renders preserve it", async () => {
    const { app } = buildApp();
    await app.boot();

    const wraps = () => document.querySelectorAll("#styles .style-btn");
    // boot() falls back to allFilters()[0] (FAKE_STYLES has no felt-craft id)
    expect(wraps()[0].classList.contains("active")).toBe(true);
    expect(wraps()[1].classList.contains("active")).toBe(false);

    app.applyStyle(FAKE_STYLES[1]);

    expect(wraps()[0].classList.contains("active")).toBe(false);
    expect(wraps()[1].classList.contains("active")).toBe(true);

    app.applyStyle(FAKE_STYLES[0]);

    expect(wraps()[0].classList.contains("active")).toBe(true);
    expect(wraps()[1].classList.contains("active")).toBe(false);
  });
});

describe("createPanelApp default style on boot", () => {
  test("boot() defaults to Felt Craft: marks its button active and applies its prompt", async () => {
    document.body.innerHTML = PANEL_HTML;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() });
    const keyStore = makeFakeKeyStore();
    const capture = makeFakeCapture();
    const filterStore = makeFakeFilterStore();
    const makeFalClient = vi.fn(() => ({ send: vi.fn(), close: vi.fn() }));
    const makeRenderLoop = vi.fn(() => ({ start: vi.fn(), stop: vi.fn(), notifyResult: vi.fn(), notifyError: vi.fn() }));

    const app = createPanelApp({
      document,
      keyStore,
      capture,
      makeFalClient,
      makeRenderLoop,
      styles: STYLES,
      filterStore,
    });

    await app.boot();

    const feltCraft = STYLES.find((s) => s.id === "felt-craft");
    expect(feltCraft).toBeTruthy();
    expect(app.getParams().prompt).toBe(feltCraft.prompt);

    const wraps = document.querySelectorAll("#styles .style-btn");
    expect(wraps[0].classList.contains("active")).toBe(true);
    expect(wraps[0].querySelector("button").textContent).toBe("Felt Craft");
    for (const wrap of Array.from(wraps).slice(1)) {
      expect(wrap.classList.contains("active")).toBe(false);
    }
  });
});

describe("createPanelApp new filter form", () => {
  test("clicking + New filter reveals the form", async () => {
    const { app } = buildApp();
    await app.boot();
    expect(document.getElementById("newFilterForm").hidden).toBe(true);
    document.getElementById("newFilter").click();
    expect(document.getElementById("newFilterForm").hidden).toBe(false);
  });

  test("saving with a name and prompt calls filterStore.addFilter, hides the form, re-renders, and selects the new filter", async () => {
    const { app, filterStore } = buildApp();
    await app.boot();

    document.getElementById("newFilter").click();
    document.getElementById("newFilterName").value = "My Filter";
    document.getElementById("newFilterPrompt").value = "my custom prompt";
    document.getElementById("saveFilter").click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(filterStore.addFilter).toHaveBeenCalledWith({ label: "My Filter", prompt: "my custom prompt" });
    expect(document.getElementById("newFilterForm").hidden).toBe(true);

    const buttons = document.querySelectorAll("#styles button:not(.remove)");
    expect(buttons.length).toBe(FAKE_STYLES.length + 1);
    expect(app.getParams().prompt).toBe("my custom prompt");
  });

  test("saving with an empty name or prompt shows a validation message and does not save", async () => {
    const { app, filterStore } = buildApp();
    await app.boot();

    document.getElementById("newFilter").click();
    document.getElementById("newFilterName").value = "";
    document.getElementById("newFilterPrompt").value = "";
    document.getElementById("saveFilter").click();
    await Promise.resolve();

    expect(filterStore.addFilter).not.toHaveBeenCalled();
    expect(document.getElementById("newFilterStatus").textContent.length).toBeGreaterThan(0);
    expect(document.getElementById("newFilterForm").hidden).toBe(false);
  });

  test("cancel hides the form without saving", async () => {
    const { app, filterStore } = buildApp();
    await app.boot();

    document.getElementById("newFilter").click();
    document.getElementById("newFilterName").value = "Whatever";
    document.getElementById("newFilterPrompt").value = "whatever prompt";
    document.getElementById("cancelFilter").click();

    expect(filterStore.addFilter).not.toHaveBeenCalled();
    expect(document.getElementById("newFilterForm").hidden).toBe(true);
  });

  test("clicking a custom filter's delete affordance removes it and re-renders", async () => {
    const { app, filterStore } = buildApp({
      customFilters: [{ id: "custom-0", label: "My Filter", prompt: "my custom prompt" }],
    });
    await app.boot();

    document.querySelector("#styles .remove").click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(filterStore.removeFilter).toHaveBeenCalledWith("custom-0");
    const buttons = document.querySelectorAll("#styles button:not(.remove)");
    expect(buttons.length).toBe(FAKE_STYLES.length);
  });
});

describe("createPanelApp start", () => {
  test("with no key: sets status and does not start capture", async () => {
    const { app, capture } = buildApp({ key: "" });
    await app.boot();
    await app.start();
    expect(document.getElementById("status").textContent).toBe("enter your fal key");
    expect(capture.start).not.toHaveBeenCalled();
  });

  test("with a key: starts capture, builds the fal client with credentials, and starts the loop", async () => {
    const { app, capture, makeFalClient, loopStub, makeRenderLoop } = buildApp({ key: "sk-abc" });
    await app.boot();
    await app.start();

    expect(capture.start).toHaveBeenCalledWith("screen");
    expect(makeFalClient).toHaveBeenCalledTimes(1);
    const falArgs = makeFalClient.mock.calls[0][0];
    expect(falArgs.config).toEqual({ credentials: "sk-abc", suppressLocalCredentialsWarning: true });
    expect(makeRenderLoop).toHaveBeenCalledTimes(1);
    expect(loopStub.start).toHaveBeenCalledTimes(1);
    expect(document.getElementById("status").textContent).toBe("running");
    expect(document.getElementById("toggle").textContent).toBe("Stop");
  });
});

describe("createPanelApp stop", () => {
  test("stops the loop, closes the fal client, stops capture, and resets fps", async () => {
    const { app, capture, loopStub, falClientStub } = buildApp({ key: "sk-abc" });
    await app.boot();
    await app.start();

    app.stop();

    expect(loopStub.stop).toHaveBeenCalledTimes(1);
    expect(falClientStub.close).toHaveBeenCalledTimes(1);
    expect(capture.stop).toHaveBeenCalledTimes(1);
    expect(document.getElementById("fps").textContent).toBe("0");
    expect(document.getElementById("status").textContent).toBe("stopped");
    expect(document.getElementById("toggle").textContent).toBe("Start");
  });
});

describe("createPanelApp toggle button", () => {
  test("clicking #toggle when stopped starts a session and flips the label to Stop", async () => {
    const { app, capture, makeFalClient, makeRenderLoop, loopStub } = buildApp({ key: "sk-abc" });
    await app.boot();

    const toggle = document.getElementById("toggle");
    expect(toggle.textContent).toBe("Start");

    toggle.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(capture.start).toHaveBeenCalledWith("screen");
    expect(makeFalClient).toHaveBeenCalledTimes(1);
    expect(makeRenderLoop).toHaveBeenCalledTimes(1);
    expect(loopStub.start).toHaveBeenCalledTimes(1);
    expect(toggle.textContent).toBe("Stop");
  });

  test("clicking #toggle again while running stops the session and resets the label to Start", async () => {
    const { app, capture, loopStub, falClientStub } = buildApp({ key: "sk-abc" });
    await app.boot();

    const toggle = document.getElementById("toggle");
    toggle.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(toggle.textContent).toBe("Stop");

    toggle.click();

    expect(loopStub.stop).toHaveBeenCalledTimes(1);
    expect(falClientStub.close).toHaveBeenCalledTimes(1);
    expect(capture.stop).toHaveBeenCalledTimes(1);
    expect(toggle.textContent).toBe("Start");
  });

  test("clicking #toggle with no key never flips it to Stop", async () => {
    const { app, capture } = buildApp({ key: "" });
    await app.boot();

    const toggle = document.getElementById("toggle");
    toggle.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(capture.start).not.toHaveBeenCalled();
    expect(toggle.textContent).toBe("Start");
  });
});

describe("createPanelApp double start", () => {
  test("calling start() twice tears down the first session before starting the second", async () => {
    document.body.innerHTML = PANEL_HTML;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() });
    const keyStore = makeFakeKeyStore("sk-abc");
    const capture = makeFakeCapture();
    const filterStore = makeFakeFilterStore();

    const falClients = [];
    const makeFalClient = vi.fn(() => {
      const client = { send: vi.fn(), close: vi.fn() };
      falClients.push(client);
      return client;
    });

    const loops = [];
    const makeRenderLoop = vi.fn(() => {
      const loop = { start: vi.fn(), stop: vi.fn(), notifyResult: vi.fn(), notifyError: vi.fn() };
      loops.push(loop);
      return loop;
    });

    const app = createPanelApp({
      document,
      keyStore,
      capture,
      makeFalClient,
      makeRenderLoop,
      styles: FAKE_STYLES,
      filterStore,
    });

    await app.boot();
    await app.start();
    await app.start();

    expect(makeFalClient).toHaveBeenCalledTimes(2);
    expect(makeRenderLoop).toHaveBeenCalledTimes(2);
    expect(loops[0].stop).toHaveBeenCalledTimes(1);
    expect(falClients[0].close).toHaveBeenCalledTimes(1);
    expect(loops[1].stop).not.toHaveBeenCalled();
    expect(falClients[1].close).not.toHaveBeenCalled();
    expect(document.getElementById("status").textContent).toBe("running");
    expect(document.getElementById("toggle").textContent).toBe("Stop");
  });
});

// Builds an app wired to the real STYLES list (which includes "wood" and
// "claymation") rather than FAKE_STYLES, so the scripted shuffle openers
// have something to find.
function buildRealApp({ key = "", source = "screen" } = {}) {
  document.body.innerHTML = PANEL_HTML;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() });
  const keyStore = makeFakeKeyStore(key);
  const capture = makeFakeCapture();
  const filterStore = makeFakeFilterStore();
  const sourceStore = makeFakeSourceStore(source);
  const makeFalClient = vi.fn(() => ({ send: vi.fn(), close: vi.fn() }));
  const makeRenderLoop = vi.fn(() => ({ start: vi.fn(), stop: vi.fn(), notifyResult: vi.fn(), notifyError: vi.fn() }));

  const app = createPanelApp({
    document,
    keyStore,
    capture,
    makeFalClient,
    makeRenderLoop,
    styles: STYLES,
    filterStore,
    sourceStore,
  });

  return { app };
}

describe("createPanelApp shuffle scripted openers", () => {
  test("launches on Felt Craft, then the first shuffle press selects Wood", async () => {
    const { app } = buildRealApp();
    await app.boot();

    const feltCraft = STYLES.find((s) => s.id === "felt-craft");
    const wood = STYLES.find((s) => s.id === "wood");
    expect(app.getParams().prompt).toBe(feltCraft.prompt);

    document.getElementById("shuffle").click();

    expect(app.getParams().prompt).toBe(wood.prompt);
  });

  test("the second shuffle press selects Claymation", async () => {
    const { app } = buildRealApp();
    await app.boot();

    const claymation = STYLES.find((s) => s.id === "claymation");
    document.getElementById("shuffle").click(); // consumes the "wood" opener
    document.getElementById("shuffle").click();

    expect(app.getParams().prompt).toBe(claymation.prompt);
  });

  test("the third shuffle press onward is random and never re-applies the currently-selected filter", async () => {
    const { app } = buildRealApp();
    await app.boot();

    document.getElementById("shuffle").click(); // wood (scripted)
    document.getElementById("shuffle").click(); // claymation (scripted)

    // Stub Math.random so the third press's pick is deterministic and prove
    // it's no longer following the scripted sequence.
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0);
    let afterThird;
    try {
      const before = app.getParams().prompt;
      document.getElementById("shuffle").click();
      afterThird = app.getParams().prompt;
      expect(afterThird).not.toBe(before);
    } finally {
      randomSpy.mockRestore();
    }

    // From here on it's the same "never repeats current" random behavior
    // as the pre-existing shuffle tests, using real (unstubbed) randomness.
    for (let i = 0; i < 10; i++) {
      const before = app.getParams().prompt;
      document.getElementById("shuffle").click();
      const after = app.getParams().prompt;
      expect(after).not.toBe(before);
    }
  });
});

describe("createPanelApp shuffle button", () => {
  test("clicking #shuffle applies a different filter, updates the active highlight, and changes the prompt", async () => {
    const { app } = buildApp({
      customFilters: [{ id: "custom-0", label: "My Filter", prompt: "my custom prompt" }],
    });
    await app.boot();

    // boot() falls back to allFilters()[0] (FAKE_STYLES has no felt-craft id),
    // so the current filter is "a" (prompt "prompt a").
    expect(app.getParams().prompt).toBe("prompt a");

    // allFilters() here is [a, b, custom-0]; excluding "a" leaves [b, custom-0].
    // Stub Math.random so the pick is deterministic: index 1 -> custom-0.
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.9);
    try {
      document.getElementById("shuffle").click();
    } finally {
      randomSpy.mockRestore();
    }

    expect(app.getParams().prompt).toBe("my custom prompt");
    expect(app.getParams().prompt).not.toBe("prompt a");

    const wraps = document.querySelectorAll("#styles .style-btn");
    expect(wraps[0].classList.contains("active")).toBe(false); // "a"
    expect(wraps[1].classList.contains("active")).toBe(false); // "b"
    expect(wraps[2].classList.contains("active")).toBe(true); // "custom-0"
  });

  test("clicking #shuffle repeatedly never re-applies the currently-selected filter", async () => {
    const { app } = buildApp({
      customFilters: [{ id: "custom-0", label: "My Filter", prompt: "my custom prompt" }],
    });
    await app.boot();

    for (let i = 0; i < 10; i++) {
      const before = app.getParams().prompt;
      document.getElementById("shuffle").click();
      const after = app.getParams().prompt;
      expect(after).not.toBe(before);
    }
  });
});

describe("createPanelApp tabs", () => {
  test("clicking a tab button shows its section and hides the others", async () => {
    const { app } = buildApp();
    await app.boot();

    expect(document.getElementById("viewerPanel").hidden).toBe(false);
    expect(document.getElementById("optionsPanel").hidden).toBe(true);
    expect(document.getElementById("settingsPanel").hidden).toBe(true);

    document.getElementById("tabOptions").click();

    expect(document.getElementById("optionsPanel").hidden).toBe(false);
    expect(document.getElementById("viewerPanel").hidden).toBe(true);
    expect(document.getElementById("settingsPanel").hidden).toBe(true);
    expect(document.getElementById("tabOptions").classList.contains("active")).toBe(true);
    expect(document.getElementById("tabViewer").classList.contains("active")).toBe(false);
  });
});

describe("createPanelApp saveKey", () => {
  test("with an empty key: does not persist and shows an empty-key status", async () => {
    const { app, keyStore } = buildApp();
    await app.boot();
    const setKeySpy = vi.spyOn(keyStore, "setKey");

    document.getElementById("apiKey").value = "   ";
    document.getElementById("saveKey").click();
    await Promise.resolve();

    expect(setKeySpy).not.toHaveBeenCalled();
    expect(document.getElementById("keyStatus").textContent).toBe("enter a key");
  });
});

describe("createPanelApp drawResult", () => {
  test("does not throw when #output has no 2D context", async () => {
    document.body.innerHTML = PANEL_HTML;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const keyStore = makeFakeKeyStore("sk-abc");
    const capture = makeFakeCapture();
    const filterStore = makeFakeFilterStore();
    const makeFalClient = vi.fn(() => ({ send: vi.fn(), close: vi.fn() }));
    const makeRenderLoop = vi.fn(() => ({ start: vi.fn(), stop: vi.fn(), notifyResult: vi.fn(), notifyError: vi.fn() }));

    const app = createPanelApp({
      document,
      keyStore,
      capture,
      makeFalClient,
      makeRenderLoop,
      styles: FAKE_STYLES,
      filterStore,
    });

    await app.boot();
    await expect(app.start()).resolves.not.toThrow();
    expect(() => app.drawResult("data:image/jpeg;base64,STYLED")).not.toThrow();
  });

  test("wires the styled frame into an Image whose onload draws it onto #output", async () => {
    const { app, getDrawResult } = buildApp({ key: "sk-abc" });
    await app.boot();
    await app.start();

    const drawResult = getDrawResult();
    const ctx = document.getElementById("output").getContext("2d");
    ctx.drawImage.mockClear();

    // jsdom doesn't actually decode data: URIs (no onload fires here), so
    // drive the Image's onload handler directly to verify the wiring draws
    // onto the real #output canvas at its full width/height.
    let capturedImg;
    const OriginalImage = globalThis.Image;
    globalThis.Image = class extends OriginalImage {
      constructor(...args) {
        super(...args);
        capturedImg = this;
      }
    };
    try {
      drawResult("data:image/jpeg;base64,STYLED");
      capturedImg.onload();
    } finally {
      globalThis.Image = OriginalImage;
    }

    expect(ctx.drawImage).toHaveBeenCalledWith(capturedImg, 0, 0, 704, 704);
  });
});
