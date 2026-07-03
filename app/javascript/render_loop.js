export function createRenderLoop({ grabFrame, send, drawResult, getParams, onFps, targetFps = 8 }) {
  let running = false;
  let inFlight = false;
  let timer = null;
  let resultTimes = [];

  function tick() {
    if (inFlight) return;
    const frame = grabFrame();
    if (!frame) return;
    inFlight = true;
    send(frame, getParams());
  }

  function notifyResult(dataUri) {
    inFlight = false;
    drawResult(dataUri);
    recordFps();
  }

  function recordFps() {
    const now = performance.now();
    resultTimes.push(now);
    resultTimes = resultTimes.filter((t) => now - t <= 1000);
    onFps?.(resultTimes.length);
  }

  function start() {
    if (running) return;
    running = true;
    inFlight = false;
    const interval = 1000 / targetFps;
    timer = setInterval(tick, interval);
  }

  function stop() {
    running = false;
    if (timer) clearInterval(timer);
    timer = null;
    inFlight = false;
  }

  return { start, stop, tick, notifyResult, get inFlight() { return inFlight; } };
}
