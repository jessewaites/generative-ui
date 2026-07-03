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
