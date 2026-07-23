export function createRenderLoop({
  grabFrame,
  send,
  drawResult,
  getParams,
  onFps,
  targetFps = 8,
  now = () => performance.now(),
  staleMs = 4000,
  maxInFlight = 1,
}) {
  let running = false;
  let timer = null;
  let resultTimes = [];
  // Sent-frame timestamps, oldest first. length == frames currently in flight.
  // A window > 1 lets frames pipeline (dev mode); default 1 == the old
  // strictly-serialized behavior.
  let pending = [];
  let latencies = []; // rolling round-trip times (ms)
  let _targetFps = targetFps;
  let _maxInFlight = Math.max(1, maxInFlight | 0);
  const stats = { sent: 0, received: 0, dropped: 0, errors: 0, reconnects: 0, maxInFlightSeen: 0 };

  function reclaimStale() {
    const t = now();
    let dropped = 0;
    while (pending.length && t - pending[0] > staleMs) { pending.shift(); dropped++; }
    if (dropped) stats.dropped += dropped;
  }

  function tick() {
    reclaimStale();
    if (pending.length >= _maxInFlight) return;
    const frame = grabFrame();
    if (!frame) return;
    const sentAt = now();
    pending.push(sentAt);
    if (pending.length > stats.maxInFlightSeen) stats.maxInFlightSeen = pending.length;
    try {
      send(frame, getParams());
      stats.sent++;
    } catch (err) {
      pending.pop();
      stats.errors++;
    }
  }

  function notifyResult(dataUri) {
    // Results aren't tagged with a frame id, so pair FIFO: the oldest in-flight
    // send is assumed to be the one that just returned. Good enough for latency
    // stats and for the in-flight count.
    const sentAt = pending.shift();
    if (sentAt != null) {
      latencies.push(now() - sentAt);
      if (latencies.length > 120) latencies.shift();
    }
    stats.received++;
    drawResult(dataUri);
    recordFps();
  }

  function notifyError() {
    // Free up one in-flight slot so the loop can resend. Used both for real fal
    // errors and by the reconnect watchdog to clear the guard, so it doesn't
    // count toward the error stat (send-throws do).
    if (pending.length) pending.shift();
  }

  function noteReconnect() { stats.reconnects++; }

  function recordFps() {
    const t = now();
    resultTimes.push(t);
    resultTimes = resultTimes.filter((rt) => t - rt <= 1000);
    onFps?.(resultTimes.length);
  }

  function percentile(arr, p) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]);
  }

  function getStats() {
    const t = now();
    const fps = resultTimes.filter((rt) => t - rt <= 1000).length;
    return {
      fps,
      inFlight: pending.length,
      maxInFlight: _maxInFlight,
      targetFps: _targetFps,
      latencyLast: latencies.length ? Math.round(latencies[latencies.length - 1]) : 0,
      latencyP50: percentile(latencies, 0.5),
      latencyP95: percentile(latencies, 0.95),
      ...stats,
    };
  }

  function setMaxInFlight(n) { _maxInFlight = Math.max(1, n | 0); }

  function setTargetFps(n) {
    _targetFps = Math.max(1, Number(n) || _targetFps);
    if (running) { clearInterval(timer); timer = setInterval(tick, 1000 / _targetFps); }
  }

  function start() {
    if (running) return;
    running = true;
    pending = [];
    timer = setInterval(tick, 1000 / _targetFps);
  }

  function stop() {
    running = false;
    if (timer) clearInterval(timer);
    timer = null;
    pending = [];
  }

  return {
    start, stop, tick, notifyResult, notifyError, noteReconnect,
    getStats, setMaxInFlight, setTargetFps,
    get inFlight() { return pending.length > 0; },
  };
}
