# Handoff — Local realtime img2img server (for the RTX 4090 workstation AI)

**You are:** an AI coding agent running on a Linux workstation with an **NVIDIA RTX 4090 (24 GB)**.
**Your job:** stand up a **realtime image-to-image WebSocket endpoint** that another app (a Chrome
extension called *Generative UI*, running on a Mac on the same LAN) will stream video frames to. The
app captures a browser tab/webcam, sends ~512² JPEG frames, and expects a **restyled** JPEG frame
back for each one — as fast as possible.

Today this app uses a hosted API (`fal-ai/flux-2/klein/realtime`) and gets **~2–3 fps**. We want to
know how much faster a dedicated 4090 can go with a lightweight realtime model. **This is a benchmark
spike** — prove the frame rate, don't polish.

**Target model:** `stabilityai/sdxl-turbo` (SDXL-Turbo) via **StreamDiffusion**.
**Fallback if SDXL is troublesome in your StreamDiffusion version:** `stabilityai/sd-turbo` (SD-Turbo,
SD-1.5 based) — faster, slightly lower detail. Note which one you shipped.

---

## Deliverables (in priority order)

1. **A raw-model benchmark number.** Before any networking: run the model in a tight loop on one test
   image at 512×512 and print **model-only fps** (median over ≥100 iters, after warmup). This isolates
   GPU speed from the network. Report the number.
2. **A running WebSocket server** on `0.0.0.0:8765` implementing the protocol below.
3. **The LAN IP** of this workstation (e.g. `192.168.1.42`) so the Mac client can connect
   (`ws://192.168.1.42:8765`). Also confirm the firewall allows inbound TCP 8765 on the LAN.
4. A one-paragraph report: which model, which acceleration (tensorrt/xformers/none), resolution,
   model-only fps, and any install pain.

---

## Wire protocol (v0) — must match exactly, the Mac client depends on it

WebSocket at `ws://<workstation-ip>:8765`. Two kinds of messages:

- **Text message (JSON) = control / params.** Sent by the client on connect and whenever the prompt or
  params change:
  ```json
  { "prompt": "Re-render this webpage in ...", "strength": 0.65, "seed": 35 }
  ```
  On receiving this, update the pipeline. **Only re-encode the prompt embedding when `prompt`
  actually changed** (re-encoding every frame kills fps). `strength` is img2img denoise strength
  (0=identity, 1=ignore input); default `0.65`. Missing fields → keep current value.

- **Binary message = one input frame**, raw **JPEG bytes** (not base64, not a data URI). ~512×512.

For **every** binary input frame, run img2img and reply with:

- **Binary message = one output frame**, raw **JPEG bytes** (quality ~0.8), same resolution.

Rules:
- One output per input. The client draws the latest reply and does not assume strict ordering.
- If a new frame arrives while you're still processing the previous one, it's fine to drop the older
  queued frame (process newest) — but simplest correct behavior (process each) is acceptable for v0.
- Ignore/close cleanly on malformed input; never crash the server on one bad frame.

This protocol maps 1:1 onto the app's existing client interface, so getting it exact means the
extension integration is trivial later.

---

## Reference server (`server.py`) — adapt as needed, this is a starting point not gospel

Use the high-level `StreamDiffusionWrapper`. Install per the StreamDiffusion README
(https://github.com/cumulo-autumn/StreamDiffusion) — TensorRT acceleration is worth the setup pain
here (biggest fps win on a 4090); fall back to `acceleration="xformers"` if TensorRT install fights you.

```python
# server.py — realtime img2img over websockets, SDXL-Turbo via StreamDiffusion
import asyncio, io, time, sys
import websockets
from PIL import Image
from streamdiffusion.wrapper import StreamDiffusionWrapper  # path may differ per version

WIDTH = HEIGHT = 512
MODEL = "stabilityai/sdxl-turbo"      # fallback: "stabilityai/sd-turbo"
ACCEL = "tensorrt"                    # fallback: "xformers" then "none"

stream = StreamDiffusionWrapper(
    model_id_or_path=MODEL,
    t_index_list=[35, 45],            # tune: fewer/earlier indices = faster, less restyle
    frame_buffer_size=1,
    width=WIDTH, height=HEIGHT,
    warmup=10,
    acceleration=ACCEL,
    mode="img2img",
    use_denoising_batch=True,
    cfg_type="none",                  # turbo models: guidance ~1.0, no CFG
    seed=35,
)

_current_prompt = None
def ensure_prompt(prompt, strength):
    global _current_prompt
    if prompt and prompt != _current_prompt:
        stream.prepare(prompt=prompt, num_inference_steps=50, guidance_scale=1.0, strength=strength)
        _current_prompt = prompt

def run_img2img(jpeg_bytes: bytes) -> bytes:
    img = Image.open(io.BytesIO(jpeg_bytes)).convert("RGB").resize((WIDTH, HEIGHT))
    out = stream(image=img)                      # PIL.Image out
    buf = io.BytesIO(); out.save(buf, format="JPEG", quality=80)
    return buf.getvalue()

async def handle(ws):
    import json
    ensure_prompt("a photo", 0.65)               # warm default
    async for msg in ws:
        if isinstance(msg, (bytes, bytearray)):
            try:
                await ws.send(run_img2img(bytes(msg)))
            except Exception as e:
                print("frame error:", e, file=sys.stderr)
        else:
            try:
                p = json.loads(msg)
                ensure_prompt(p.get("prompt"), p.get("strength", 0.65))
            except Exception as e:
                print("control error:", e, file=sys.stderr)

async def main():
    print("listening on ws://0.0.0.0:8765")
    async with websockets.serve(handle, "0.0.0.0", 8765, max_size=8*1024*1024):
        await asyncio.Future()

if __name__ == "__main__":
    if "--benchmark" in sys.argv:                # model-only fps, no network
        ensure_prompt("a cinematic photo, wood carving", 0.65)
        img = Image.new("RGB", (WIDTH, HEIGHT), (128, 128, 128))
        for _ in range(10): stream(image=img)    # warmup
        N, t0 = 100, time.time()
        for _ in range(N): stream(image=img)
        dt = time.time() - t0
        print(f"model-only: {N/dt:.1f} fps  ({1000*dt/N:.1f} ms/frame)  {MODEL} {ACCEL} {WIDTH}x{HEIGHT}")
    else:
        asyncio.run(main())
```

Notes / gotchas:
- The exact import path and constructor args for `StreamDiffusionWrapper` vary by StreamDiffusion
  version — check the `examples/` in the repo you install and match its API. The above reflects the
  common wrapper shape; **fix it to whatever your installed version exposes.**
- SDXL-Turbo native res is 1024 but we run **512** for fps; that's fine and expected. If quality is
  poor at 512, try 704 (matches the app's capture) and report the fps cost.
- `t_index_list` is the main quality/speed dial. Shorter list / earlier indices = faster + preserves
  more of the input (good for "keep the webpage layout, restyle materials"). Tune it.
- First run downloads weights (several GB) and, with TensorRT, compiles engines (minutes). Subsequent
  starts are fast.

## How we'll validate (Mac side)

The Mac runs `bench_client.html` (a Chrome page in this same repo) that captures the screen, streams
JPEG frames to `ws://<your-ip>:8765`, draws the replies, and shows **end-to-end fps** (includes
Wi-Fi round trip + JPEG encode/decode). We compare that to your **model-only fps** to see how much the
network/Wi-Fi costs. If the gap is large, we'll try Ethernet or a smaller frame size.

**When done, report back:** model used, acceleration, resolution, model-only fps, the workstation LAN
IP, and confirmation port 8765 is reachable on the LAN.
