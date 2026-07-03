export function createRenderLoop({
  grabFrame,
  send,
  drawResult,
  getParams,
  onFps,
  targetFps = 8,
  now = () => performance.now(),
  staleMs = 4000,
}) {
  let running = false;
  let inFlight = false;
  let sentAt = 0;
  let timer = null;
  let resultTimes = [];

  function tick() {
    if (inFlight) {
      if (now() - sentAt > staleMs) {
        inFlight = false;
      } else {
        return;
      }
    }
    const frame = grabFrame();
    if (!frame) return;
    inFlight = true;
    sentAt = now();
    try {
      send(frame, getParams());
    } catch (err) {
      inFlight = false;
    }
  }

  function notifyResult(dataUri) {
    inFlight = false;
    drawResult(dataUri);
    recordFps();
  }

  function notifyError() {
    inFlight = false;
  }

  function recordFps() {
    const t = now();
    resultTimes.push(t);
    resultTimes = resultTimes.filter((rt) => t - rt <= 1000);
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

  return { start, stop, tick, notifyResult, notifyError, get inFlight() { return inFlight; } };
}
