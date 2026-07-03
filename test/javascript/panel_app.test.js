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
  <input id="prompt" type="text">
  <div id="styles"></div>
  <input id="steps" type="range" min="1" max="8" step="1" value="3">
  <span id="stepsValue">3</span>
  <input id="feedback" type="range" min="0" max="1" step="0.05" value="1">
  <span id="feedbackValue">1</span>
  <input id="scheduleMu" type="range" min="0.3" max="2.5" step="0.1" value="2.3">
  <span id="scheduleMuValue">2.3</span>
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

function buildApp({ key = "" } = {}) {
  document.body.innerHTML = PANEL_HTML;
  // jsdom doesn't implement canvas 2D contexts; stub it so getContext("2d")
  // returns a harmless fake instead of logging "Not implemented" noise.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() });
  const keyStore = makeFakeKeyStore(key);
  const capture = makeFakeCapture();

  const falClientStub = { send: vi.fn(), close: vi.fn() };
  const makeFalClient = vi.fn(() => falClientStub);

  const loopStub = { start: vi.fn(), stop: vi.fn(), notifyResult: vi.fn(), notifyError: vi.fn() };
  const makeRenderLoop = vi.fn(() => loopStub);

  const app = createPanelApp({
    document,
    keyStore,
    capture,
    makeFalClient,
    makeRenderLoop,
    styles: FAKE_STYLES,
  });

  return { app, keyStore, capture, makeFalClient, makeRenderLoop, falClientStub, loopStub };
}

describe("createPanelApp boot", () => {
  test("renders one button per style", async () => {
    const { app } = buildApp();
    await app.boot();
    const buttons = document.querySelectorAll("#styles button");
    expect(buttons.length).toBe(FAKE_STYLES.length);
    expect(buttons[0].textContent).toBe("Style A");
    expect(buttons[1].textContent).toBe("Style B");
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
