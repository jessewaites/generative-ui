const SIZE = 704;
const QUALITY = 0.5;

export function createCapture({ onEnded } = {}) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;

  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d");

  let stream = null;

  function handleEnded() {
    onEnded?.();
  }

  async function start(kind) {
    stop();
    stream = kind === "screen"
      ? await navigator.mediaDevices.getDisplayMedia({ video: true })
      : await navigator.mediaDevices.getUserMedia({ video: true });
    video.srcObject = stream;
    await video.play();
    // Wait until dimensions are known so grabFrame can crop correctly.
    if (!video.videoWidth) {
      await new Promise((r) => video.addEventListener("loadedmetadata", r, { once: true }));
    }
    stream.getVideoTracks().forEach((t) => t.addEventListener("ended", handleEnded, { once: true }));
  }

  function stop() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }

  // Shared center-crop math: the largest centered square within the current
  // video frame, as a source rect ready for drawImage.
  function squareCropRect() {
    if (!stream || !video.videoWidth) return null;
    const side = Math.min(video.videoWidth, video.videoHeight);
    const sx = (video.videoWidth - side) / 2;
    const sy = (video.videoHeight - side) / 2;
    return { sx, sy, side };
  }

  // Center-crop the video to a square, then draw it at 704x704.
  function grabFrame() {
    const rect = squareCropRect();
    if (!rect) return null;
    ctx.drawImage(video, rect.sx, rect.sy, rect.side, rect.side, 0, 0, SIZE, SIZE);
    return canvas.toDataURL("image/jpeg", QUALITY);
  }

  // Draw the current raw video frame, center-cropped to a square, into an
  // external 2D context at size×size. Used for a live raw preview separate
  // from the encoded/styled pipeline. Returns true if it drew, false if
  // capture is inactive.
  function drawTo(targetCtx, size = SIZE) {
    const rect = squareCropRect();
    if (!rect || !targetCtx) return false;
    targetCtx.drawImage(video, rect.sx, rect.sy, rect.side, rect.side, 0, 0, size, size);
    return true;
  }

  return {
    start,
    stop,
    grabFrame,
    drawTo,
    get active() { return stream !== null; },
  };
}
