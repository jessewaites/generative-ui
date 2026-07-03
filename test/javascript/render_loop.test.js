import { describe, expect, test, vi } from "vitest";
import { createRenderLoop } from "../../app/javascript/render_loop.js";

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

  test("a synchronous throw from send clears inFlight", () => {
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
