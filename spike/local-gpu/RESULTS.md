# Results — Local realtime img2img benchmark (RTX 4090, single box)

Run 2026-07-05 on the CableKnit 4090 workstation (24 GB, driver 595.71.05 / CUDA 13.2 capable).
CableKnit vLLM stack was brought down for the run so the GPU was free.

## Headline

| Metric | Result |
|---|---|
| **Model shipped** | `stabilityai/sd-turbo` (SD-1.5 based) — **SDXL-Turbo does not work** on this StreamDiffusion version, see below |
| **Acceleration** | **TensorRT** (also measured xformers) |
| **Resolution** | 512×512, 2-step schedule (`t_index_list=[27,38]` at strength 0.65) |
| **Model-only fps (TensorRT)** | **54.7 fps** (18.3 ms/frame) |
| Model-only fps (xformers) | 32.8 fps (30.5 ms/frame) |
| **End-to-end fps (over-the-wire, TensorRT)** | **46.3 fps** (mean 21.6 ms, p50 20.9, p95 25.1) |
| Baseline being compared against | hosted `fal-ai/flux-2/klein/realtime` ≈ 2–3 fps |

**So the local 4090 ceiling is ~15–25× the hosted FLUX rate.** Even the end-to-end,
JPEG-round-tripped number (46 fps) is an order of magnitude above the current extension.

### About the "end-to-end" number
Measured with `bench_ws_client.py`, a headless client that speaks the **exact same serial
wire protocol** as `bench_client.html` (one 512px JPEG-q0.5 frame in flight at a time). It
includes client JPEG-encode → localhost WebSocket → server (JPEG-decode + img2img +
JPEG-encode) → WebSocket → client JPEG-decode. It does **not** include `getDisplayMedia`
screen capture + canvas draw, which only the real browser incurs. The true in-browser number
will be somewhat lower (screen-capture + main-thread `toBlob` overhead) but is bounded below
by this and above by nothing — expect roughly the mid-20s–40s fps in Chrome. Run the browser
client yourself (steps below) for the exact interactive figure.

## Quality read (the important caveat)

Test input: a real, text-heavy webpage (Wikipedia "Furniture") rendered to 512×512.
Artifacts in this dir: `input_page.png`, `styled_page.jpg` (strength 0.65),
`styled_page_s035.jpg` (strength 0.35), and side-by-sides `compare.png` / `compare_s035.png`.

- **Material / layout restyle: good.** Overall page structure is preserved and surfaces
  convincingly become wood / marquetry. The "restyle the materials, keep the layout" intent works.
- **Text legibility: poor — this is the known turbo weakness.** At strength 0.65 the WIKIPEDIA
  wordmark and all body text degrade into text-shaped-but-unreadable squiggles. Lowering
  strength to 0.35 preserves layout and link colors much better and gets text *closer*, but
  **small body text still never becomes crisply readable** — it can't survive the 512px SD-1.5
  VAE encode/decode roundtrip. This is materially worse than the hosted FLUX model on text.

  Takeaway: sd-turbo at 512 buys ~20× the frame rate but loses readable text. If legible text
  matters, options are (a) higher resolution (704–768, at an fps cost — see below), (b) a
  better base model with StreamDiffusion SDXL support, or (c) accept it for
  material/vibe-restyle use cases where text fidelity isn't the point.

## Install pain worth remembering

1. **Python.** Box has system Python 3.12; StreamDiffusion wants 3.10. Used `uv` (installed to
   `~/.local/bin`) to make an isolated 3.10 venv — no system changes. Venv at
   `spike/local-gpu/.venv`.
2. **StreamDiffusion 0.1.1 (pip) does NOT support SDXL.** Its core `pipeline.py` only loads
   `StableDiffusionPipeline` (SD-1.5). Passing `stabilityai/sdxl-turbo` crashes in the UNet with
   `TypeError: argument of type 'NoneType' is not iterable` (missing SDXL `added_cond_kwargs`).
   → fell back to **sd-turbo** (the handoff's documented fallback). SDXL would need a newer
   StreamDiffusion branch/build.
3. **The `StreamDiffusionWrapper` is NOT in the wheel** — it lives in the GitHub repo
   (`utils/wrapper.py`). Cloned the repo to `~/StreamDiffusion` and add it to `sys.path`.
   `server.py` does this via the `SD_REPO` env (default `~/StreamDiffusion`).
4. **Dependency skew.** The wheel pulled transformers 5.x / huggingface-hub 1.x, which break
   diffusers 0.24 (`ImportError: cannot import name 'hf_cache_home'`). Pinned:
   `huggingface-hub==0.20.3 transformers==4.36.2 accelerate==0.25.0 tokenizers==0.15.2
   peft==0.7.1`, plus `numpy<2` (torch 2.1 predates numpy 2) and `setuptools` (missing in the venv).
5. **TensorRT was the biggest time sink but worth it (+67% fps).** Needs the exact old pins from
   StreamDiffusion's installer: `tensorrt==9.0.1.post11.dev4`, `nvidia-cudnn-cu12==8.9.4.25`,
   `polygraphy==0.47.1`, `onnx-graphsurgeon==0.3.26`, plus **`cuda-python==12.1.0`** (the builder
   imports `cuda.cudart`; not pulled in automatically). Then two loader gotchas:
   - engines build fine but fail to *load* with `OSError: libcudart.so: cannot open shared object
     file` — the unversioned `libcudart.so` symlink is missing. Fixed by symlinking
     `trt_libpath/libcudart.so → torch/lib/libcudart-*.so.12` and putting it (plus `tensorrt_libs`,
     `torch/lib`, `nvidia/cudnn/lib`) on `LD_LIBRARY_PATH`. `run_server.sh` bakes this in.
   - First run exports ONNX + builds engines (~2.5 min: unet 107s, vae_decoder 21s, vae_encoder
     18s), cached under `engines/`. Later starts just load them (fast).
6. **HF cache.** `~/.cache/huggingface` is root-owned (from the dockerized vLLM stack), not
   writable by the user. Redirected to `HF_HOME=~/sd-hf-cache`.

## How to reproduce / run the real browser test

Server is likely still running (pid tracked in `/tmp/server_pid`). To (re)start it:

```bash
cd ~/generative-ui/spike/local-gpu
./run_server.sh                      # sd-turbo + TensorRT, strength 0.65, ws://0.0.0.0:8765
# ./run_server.sh --benchmark        # model-only fps
# ./run_server.sh --accel xformers   # no-TensorRT path
# ./run_server.sh --strength 0.35    # gentler restyle (more layout/text fidelity)
```

Headless over-the-wire benchmark:
```bash
.venv/bin/python bench_ws_client.py            # uses input_page.png, prints fps + saves styled_page.jpg
```

Real in-browser end-to-end (needs a human at the display — the screen-share picker can't be automated):
```bash
google-chrome-stable ~/generative-ui/spike/local-gpu/bench_client.html
# Server field already defaults to ws://localhost:8765. Click Start, share a tab (pick a normal
# webpage), read the live "end-to-end: N fps · latency ~M ms" line, tweak prompt/strength live.
```

## Files added by this spike
- `server.py` — adapted realtime img2img server (StreamDiffusionWrapper, wire protocol v0).
- `run_server.sh` — launcher that sets the venv + HF cache + TensorRT `LD_LIBRARY_PATH`.
- `bench_ws_client.py` — headless end-to-end benchmark speaking the browser client's protocol.
- `bench_client.html` — (only change: default server URL → `ws://localhost:8765`).
- `input_page.png`, `styled_page.jpg`, `styled_page_s035.jpg`, `compare*.png` — quality artifacts.
- `.venv/`, `engines/`, `bench_*.log`, `server_*.log` — venv, cached TRT engines, run logs (gitignored-worthy).

---

## VERDICT — CLOSED 2026-07-05 (staying on fal)

**Decision: abandon local-GPU realtime; the extension stays on the hosted fal endpoint.**

Why:
- **Speed was never the problem — quality was.** sd-turbo (SD-1.5) hit 46 fps end-to-end but looks
  bad, especially on text-heavy pages (garbled text, mush where there's no source imagery to restyle).
  Reddit test = near worst-case and confirmed it.
- **SDXL-Turbo won't run** on the pip StreamDiffusion 0.1.1 (SD-1.5-only pipeline; SDXL UNet crashes on
  missing `added_cond_kwargs`). Would need a newer StreamDiffusion fork = uncertain R&D.
- **Real quality needs FLUX**, which can't run *realtime* on a 4090.

**The one avenue not tested (left for future):** we were chasing *realtime* (20–40 fps), which forces
weak turbo models. But fal's own realtime endpoint is only ~2–3 fps. So a **sub-realtime local FLUX**
(FLUX.1-schnell or FLUX.2-klein via diffusers/ComfyUI img2img, NOT StreamDiffusion) could plausibly
match fal on *both* speed (~1–2 fps @ 512–768 on a 4090) *and* quality — for free. If we ever revisit
the local-GPU / Electron "unreal browser" idea, **that's the experiment to run**, not more turbo models.

SDXL-Turbo weights are cached at `~/sd-hf-cache` on the box; the endpoint + systemd notes are in
`ENDPOINT_HANDOFF.md` if needed later.
