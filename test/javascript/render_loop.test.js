import { describe, expect, test, vi } from "vitest";
import { createRenderLoop } from "../../src/render_loop.js";

function makeLoop() {
  const send = vi.fn();
  const drawResult = vi.fn();
  const loop = createRenderLoop({
    grabFrame: () => "data:image/jpeg;base64,FRAME",
    send,
    drawResult,
    getParams: () => ({ prompt: "x", num_inference_steps: 3 }),
    onFps: () => {},
  });
  return { loop, send, drawResult };
}

describe("createRenderLoop in-flight guard", () => {
  test("sends on the first tick", () => {
    const { loop, send } = makeLoop();
    loop.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("data:image/jpeg;base64,FRAME", { prompt: "x", num_inference_steps: 3 });
    expect(loop.inFlight).toBe(true);
  });

  test("does not send again while a frame is in flight", () => {
    const { loop, send } = makeLoop();
    loop.tick();
    loop.tick();
    loop.tick();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("sends again after a result clears the in-flight flag", () => {
    const { loop, send, drawResult } = makeLoop();
    loop.tick();
    loop.notifyResult("data:image/jpeg;base64,RESULT");
    expect(drawResult).toHaveBeenCalledWith("data:image/jpeg;base64,RESULT");
    expect(loop.inFlight).toBe(false);
    loop.tick();
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("createRenderLoop watchdog + error recovery", () => {
  test("watchdog reclaims a stuck frame after staleMs", () => {
    let t = 0;
    const now = () => t;
    const send = vi.fn();
    const loop = createRenderLoop({
      grabFrame: () => "data:image/jpeg;base64,FRAME",
      send,
      drawResult: vi.fn(),
      getParams: () => ({}),
      onFps: () => {},
      now,
      staleMs: 4000,
    });

    loop.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(loop.inFlight).toBe(true);

    t = 3000;
    loop.tick();
    expect(send).toHaveBeenCalledTimes(1);

    t = 5000;
    loop.tick();
    expect(send).toHaveBeenCalledTimes(2);
  });

  test("notifyError clears inFlight so the loop can send again", () => {
    const { loop, send } = makeLoop();
    loop.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(loop.inFlight).toBe(true);

    loop.notifyError();
    expect(loop.inFlight).toBe(false);

    loop.tick();
    expect(send).toHaveBeenCalledTimes(2);
  });

  test("a synchronous throw from send clears inFlight (regression)", () => {
    const drawResult = vi.fn();
    const send = vi.fn()
      .mockImplementationOnce(() => { throw new Error("boom"); })
      .mockImplementationOnce(() => {});
    const loop = createRenderLoop({
      grabFrame: () => "data:image/jpeg;base64,FRAME",
      send,
      drawResult,
      getParams: () => ({}),
      onFps: () => {},
    });

    loop.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(loop.inFlight).toBe(false);

    loop.tick();
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("createRenderLoop pipelining window (dev mode)", () => {
  function pipelined(maxInFlight) {
    const send = vi.fn();
    const loop = createRenderLoop({
      grabFrame: () => "data:image/jpeg;base64,FRAME",
      send, drawResult: vi.fn(), getParams: () => ({}), onFps: () => {}, maxInFlight,
    });
    return { loop, send };
  }

  test("allows up to maxInFlight sends before a result comes back", () => {
    const { loop, send } = pipelined(2);
    loop.tick(); loop.tick(); loop.tick();
    expect(send).toHaveBeenCalledTimes(2);       // capped at the window
    expect(loop.getStats().inFlight).toBe(2);
    loop.notifyResult("data:image/jpeg;base64,R");
    loop.tick();
    expect(send).toHaveBeenCalledTimes(3);       // a freed slot lets one more go
  });

  test("setMaxInFlight raises/lowers the window at runtime", () => {
    const { loop, send } = pipelined(1);
    loop.tick(); loop.tick();
    expect(send).toHaveBeenCalledTimes(1);
    loop.setMaxInFlight(3);
    loop.tick(); loop.tick();
    expect(send).toHaveBeenCalledTimes(3);
    expect(loop.getStats().inFlight).toBe(3);
  });
});

describe("createRenderLoop telemetry", () => {
  test("tracks sent/received, in-flight, and round-trip latency", () => {
    let t = 0;
    const now = () => t;
    const loop = createRenderLoop({
      grabFrame: () => "data:image/jpeg;base64,FRAME",
      send: vi.fn(), drawResult: vi.fn(), getParams: () => ({}), onFps: () => {}, now,
    });

    loop.tick();                 // sent at t=0
    t = 120;
    loop.notifyResult("x");      // round trip = 120ms
    const s = loop.getStats();
    expect(s.sent).toBe(1);
    expect(s.received).toBe(1);
    expect(s.inFlight).toBe(0);
    expect(s.latencyLast).toBe(120);
    expect(s.latencyP50).toBe(120);
  });

  test("counts frames reclaimed by the stale watchdog as dropped", () => {
    let t = 0;
    const now = () => t;
    const loop = createRenderLoop({
      grabFrame: () => "data:image/jpeg;base64,FRAME",
      send: vi.fn(), drawResult: vi.fn(), getParams: () => ({}), onFps: () => {}, now, staleMs: 4000,
    });
    loop.tick();                 // sent at t=0
    t = 5000;
    loop.tick();                 // reclaims the stale frame, then sends a new one
    const s = loop.getStats();
    expect(s.dropped).toBe(1);
    expect(s.sent).toBe(2);
  });

  test("noteReconnect increments the reconnect counter", () => {
    const loop = createRenderLoop({
      grabFrame: () => "F", send: vi.fn(), drawResult: vi.fn(), getParams: () => ({}), onFps: () => {},
    });
    loop.noteReconnect();
    loop.noteReconnect();
    expect(loop.getStats().reconnects).toBe(2);
  });
});
