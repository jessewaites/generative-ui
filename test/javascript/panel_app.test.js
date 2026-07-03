import { beforeEach, describe, expect, test, vi } from "vitest";
import { createPanelApp } from "../../extension/panel_app.js";

const PANEL_HTML = `
  <span id="status"></span>
  <span id="fps"></span>
  <canvas id="output" width="704" height="704"></canvas>
  <input id="apiKey" type="password">
  <button id="saveKey">Save</button>
  <span id="keyStatus"></span>
  <button id="start">Start</button>
  <button id="stop">Stop</button>
  <div id="styles"></div>
  <button id="newFilter">+ New filter</button>
  <div id="newFilterForm" hidden>
    <input id="newFilterName" type="text">
    <textarea id="newFilterPrompt"></textarea>
    <span id="newFilterStatus"></span>
    <button id="saveFilter">Save</button>
    <button id="cancelFilter">Cancel</button>
  </div>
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

function buildApp({ key = "", customFilters = [] } = {}) {
  document.body.innerHTML = PANEL_HTML;
  // jsdom doesn't implement canvas 2D contexts; stub it so getContext("2d")
  // returns a harmless fake instead of logging "Not implemented" noise.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() });
  const keyStore = makeFakeKeyStore(key);
  const capture = makeFakeCapture();
  const filterStore = makeFakeFilterStore(customFilters);

  const falClientStub = { send: vi.fn(), close: vi.fn() };
  const makeFalClient = vi.fn(() => falClientStub);

  const loopStub = { start: vi.fn(), stop: vi.fn(), notifyResult: vi.fn(), notifyError: vi.fn() };
  let capturedDrawResult;
  const makeRenderLoop = vi.fn((opts) => {
    capturedDrawResult = opts.drawResult;
    return loopStub;
  });

  const publishFrame = vi.fn();

  const app = createPanelApp({
    document,
    keyStore,
    capture,
    makeFalClient,
    makeRenderLoop,
    styles: FAKE_STYLES,
    filterStore,
    publishFrame,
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
    publishFrame,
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

describe("createPanelApp openViewer wiring", () => {
  test("boot() does not throw when #openViewer is absent and chrome is undefined", async () => {
    const { app } = buildApp();
    await expect(app.boot()).resolves.not.toThrow();
  });

  test("clicking #openViewer opens the stage as a popup window, not a tab", async () => {
    document.body.innerHTML = PANEL_HTML + `<button id="openViewer">Fullscreen</button>`;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() });
    const keyStore = makeFakeKeyStore();
    const capture = makeFakeCapture();
    const filterStore = makeFakeFilterStore();
    const makeFalClient = vi.fn();
    const makeRenderLoop = vi.fn();

    const fakeChrome = {
      runtime: { getURL: vi.fn((path) => `chrome-extension://abc/${path}`) },
      windows: { create: vi.fn() },
    };
    vi.stubGlobal("chrome", fakeChrome);

    try {
      const app = createPanelApp({
        document,
        keyStore,
        capture,
        makeFalClient,
        makeRenderLoop,
        styles: FAKE_STYLES,
        filterStore,
        publishFrame: vi.fn(),
      });
      await app.boot();

      document.getElementById("openViewer").click();

      expect(fakeChrome.windows.create).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "chrome-extension://abc/viewer.html",
          type: "popup",
        })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("createPanelApp raw preview loop", () => {
  test("does not throw when requestAnimationFrame is unavailable (guarded for jsdom/tests)", async () => {
    const originalRAF = globalThis.requestAnimationFrame;
    // eslint-disable-next-line no-undef
    delete globalThis.requestAnimationFrame;
    try {
      const { app } = buildApp({ key: "sk-abc" });
      await app.boot();
      await expect(app.start()).resolves.not.toThrow();
    } finally {
      globalThis.requestAnimationFrame = originalRAF;
    }
  });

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
      publishFrame: vi.fn(),
    });

    await app.boot();
    await expect(app.start()).resolves.not.toThrow();
  });
});

describe("createPanelApp drawResult broadcast", () => {
  test("routes styled frames to publishFrame instead of drawing them onto #output", async () => {
    const { app, getDrawResult, publishFrame } = buildApp({ key: "sk-abc" });
    await app.boot();
    await app.start();

    const drawResult = getDrawResult();
    const ctxDrawImage = document.getElementById("output").getContext("2d").drawImage;
    ctxDrawImage.mockClear();

    drawResult("data:image/jpeg;base64,STYLED");

    expect(publishFrame).toHaveBeenCalledWith("data:image/jpeg;base64,STYLED");
    expect(ctxDrawImage).not.toHaveBeenCalled();
  });
});
