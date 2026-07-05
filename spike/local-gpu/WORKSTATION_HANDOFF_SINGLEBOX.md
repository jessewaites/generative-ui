# Handoff — Local realtime img2img benchmark (single-box, RTX 4090 workstation AI)

**You are:** an AI coding agent on a Linux workstation with an **NVIDIA RTX 4090 (24 GB)**. You run
**everything** here — install the model, run the server, run the browser client, and report the fps.
No other machine is involved.

**Goal:** find out how fast a dedicated 4090 can do **realtime image-to-image** restyling. An existing
Chrome extension (*Generative UI*) restyles a live browser tab by sending ~512² JPEG frames to a model
and drawing the restyled frame back. Today it uses a hosted API (`fal-ai/flux-2/klein/realtime`) and
gets **~2–3 fps**. We want to know the local ceiling. **This is a benchmark spike — prove the frame
rate, don't polish.**

**Target model:** `stabilityai/sdxl-turbo` (SDXL-Turbo) via **StreamDiffusion**.
**Fallback if SDXL is troublesome in your StreamDiffusion version:** `stabilityai/sd-turbo` (SD-Turbo,
SD-1.5 based) — faster, slightly lower detail. Note which one you shipped.

This doc and the browser client live in the repo you just pulled, under `spike/local-gpu/`:
- `WORKSTATION_HANDOFF_SINGLEBOX.md` — this doc.
- `bench_client.html` — the browser client you'll run in Chrome on this box (details in step 4).

---

## The two numbers we want

1. **Model-only fps** — the model in a tight loop, no browser, no network. The GPU's true ceiling.
2. **Browser end-to-end fps** — `bench_client.html` in local Chrome, capturing the screen and streaming
   to the server over `ws://localhost:8765`. Includes JPEG encode/decode + WebSocket, but **no Wi-Fi**
   (it's all localhost). This is what the real extension would feel like on this machine.

Report both, plus: which model, which acceleration (tensorrt/xformers/none), resolution, and any
install pain.

---

## Steps

### 1. Install StreamDiffusion + SDXL-Turbo
Follow the StreamDiffusion README (https://github.com/cumulo-autumn/StreamDiffusion). Use a fresh
Python 3.10 venv/conda env. Install `websockets` and `pillow` too. **TensorRT acceleration is worth
the setup pain** — it's the biggest fps win on a 4090. If TensorRT fights you, fall back to
`acceleration="xformers"`, then `"none"`, and note which you used. First run downloads several GB of
weights and (with TensorRT) compiles engines for a few minutes; later starts are fast.

### 2. Get the model-only number
Run the reference server below with `--benchmark`. It loops the model on one image at 512×512 (after
warmup) and prints `model-only: N fps`. Report N.

### 3. Start the server
Run `python server.py` (no flag). It listens on `ws://0.0.0.0:8765` (localhost is fine — same box).

### 4. Get the browser end-to-end number
Open `spike/local-gpu/bench_client.html` in **Chrome on this box** (`google-chrome path/to/bench_client.html`).
- Set the **Server** field to `ws://localhost:8765`.
- Click **Start**, and in Chrome's picker share a tab or the screen (pick a normal webpage to restyle).
- The page shows **live end-to-end fps + latency** and draws captured-vs-styled side by side.
- Tweak the **prompt** and **strength** fields live to sanity-check quality.
Report the end-to-end fps and a subjective note on quality (esp. whether text stays readable).

---

## Wire protocol (v0) — the server must implement this exactly; `bench_client.html` already speaks it

WebSocket at `ws://localhost:8765`. Two kinds of messages:

- **Text message (JSON) = control / params.** Client sends on connect and whenever prompt/params change:
  ```json
  { "prompt": "Re-render this webpage in ...", "strength": 0.65, "seed": 35 }
  ```
  On receiving it, update the pipeline. **Only re-encode the prompt embedding when `prompt` actually
  changed** (re-encoding every frame kills fps). `strength` = img2img denoise strength (0=identity,
  1=ignore input); default `0.65`. Missing fields → keep current value.

- **Binary message = one input frame**, raw **JPEG bytes** (not base64, not a data URI), ~512×512.

For **every** binary input frame, run img2img and reply with:

- **Binary message = one output frame**, raw **JPEG bytes** (quality ~0.8), same resolution.

Rules: one output per input; drop an older queued frame if a newer one arrived (or just process each —
fine for v0); never crash on one bad frame.

---

## Reference server (`server.py`) — adapt to your installed StreamDiffusion version

```python
# server.py — realtime img2img over websockets, SDXL-Turbo via StreamDiffusion
import asyncio, io, time, sys
import websockets
from PIL import Image
from streamdiffusion.wrapper import StreamDiffusionWrapper  # import path may differ per version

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

Notes / tuning:
- `StreamDiffusionWrapper`'s import path and constructor args vary by version — check the `examples/`
  in the repo you install and **match its API.** The above is the common shape; fix it to yours.
- SDXL-Turbo is natively 1024 but we run **512** for fps — expected. If quality is poor at 512, try
  **704** (matches the app's capture) and report the fps cost.
- `t_index_list` is the main quality/speed dial. Shorter list / earlier indices = faster + preserves
  more of the input (good for "keep the webpage layout, restyle only materials"). Tune it.
- A sample prompt in the style the app uses (paste into `bench_client.html`'s prompt field):
  *"Re-render this exact webpage in carved and inlaid wood: keep the identical layout and readable
  text; change only surfaces to natural wood grain and marquetry. Don't rearrange, add, or remove
  anything."*

---

## When done, report back

- Model used + acceleration + resolution.
- **Model-only fps** (step 2) and **browser end-to-end fps** (step 4).
- Subjective quality note — especially **whether text stays legible** (that's the known weak spot of
  turbo models vs the FLUX model we use today).
- Any install/setup pain worth remembering.

If the fps is exciting, the next phase (done on a Mac, not here) is wiring this same protocol into the
Chrome extension as an optional "Local GPU" backend. Nothing for you to do on that — just get us the
numbers and the quality read.
