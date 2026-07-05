# server.py — realtime img2img over websockets, SDXL-Turbo via StreamDiffusion
#
# Adapted for streamdiffusion==0.1.1 (pip) + the StreamDiffusionWrapper that ships in the
# cumulo-autumn/StreamDiffusion GitHub repo (utils/wrapper.py) — the wrapper is NOT in the wheel.
#
# Deltas from the handoff's reference server.py, forced by this version's real API:
#   * StreamDiffusionWrapper lives in the repo, imported via SD_REPO/utils/wrapper.py.
#   * prepare() takes NO `strength` arg. Denoise strength in StreamDiffusion is set by
#     `t_index_list` at construction (+ compiled into the TRT engine), not per-frame. So the
#     wire-protocol `strength` maps to t_index_list ONCE at startup (via --strength / env);
#     live strength changes are accepted but only logged (would need an engine rebuild).
#   * Turbo models: use_lcm_lora=False, cfg_type="none", guidance_scale=1.0.
#
# Env / flags:
#   SD_MODEL   (default stabilityai/sdxl-turbo; fallback stabilityai/sd-turbo)
#   SD_ACCEL   (tensorrt | xformers | none ; default xformers)
#   SD_REPO    (path to the StreamDiffusion git checkout; default ~/StreamDiffusion)
#   --benchmark  model-only fps, no network
#   --accel X / --model X / --strength F  override env
import asyncio, io, time, sys, os, json

# --- locate the wrapper that ships in the git repo (not the wheel) ---
SD_REPO = os.environ.get("SD_REPO", os.path.expanduser("~/StreamDiffusion"))
sys.path.insert(0, SD_REPO)

from PIL import Image
from utils.wrapper import StreamDiffusionWrapper

WIDTH = HEIGHT = int(os.environ.get("SD_RES", "512"))
MODEL = os.environ.get("SD_MODEL", "stabilityai/sdxl-turbo")
ACCEL = os.environ.get("SD_ACCEL", "xformers")   # tensorrt | xformers | none
STRENGTH = float(os.environ.get("SD_STRENGTH", "0.65"))

# crude parse of --flag value overrides
_argv = sys.argv[1:]
def _flag(name, cast, cur):
    if name in _argv:
        try:
            return cast(_argv[_argv.index(name) + 1])
        except Exception:
            return cur
    return cur
MODEL = _flag("--model", str, MODEL)
ACCEL = _flag("--accel", str, ACCEL)
STRENGTH = _flag("--strength", float, STRENGTH)

# strength -> t_index_list. Higher strength = restyle more = start denoising earlier (lower indices).
# num_inference_steps is fixed at 50; indices are positions into that schedule.
# Two-step schedule keeps it fast while giving the model room to restyle.
def strength_to_t_index(s: float):
    s = max(0.0, min(1.0, s))
    # s=0.0 -> [40,45] (gentle), s=1.0 -> [20,35] (aggressive). Default 0.65 -> ~[28,40].
    lo = int(round(40 - 20 * s))
    hi = int(round(45 - 10 * s))
    return [lo, hi]

T_INDEX = strength_to_t_index(STRENGTH)

print(f"[init] model={MODEL} accel={ACCEL} res={WIDTH}x{HEIGHT} "
      f"strength={STRENGTH} t_index_list={T_INDEX}", flush=True)

stream = StreamDiffusionWrapper(
    model_id_or_path=MODEL,
    t_index_list=T_INDEX,
    frame_buffer_size=1,
    width=WIDTH, height=HEIGHT,
    warmup=10,
    acceleration=ACCEL,
    mode="img2img",
    use_denoising_batch=True,
    cfg_type="none",          # turbo models: guidance ~1.0, no CFG
    use_lcm_lora=False,       # turbo models don't use the LCM LoRA
    use_tiny_vae=True,        # TAESD — big speedup, fine for a live preview
    output_type="pil",
    seed=35,
)

_current_prompt = None
_warned_strength = False

def ensure_prompt(prompt, strength=None):
    """Re-encode the prompt embedding only when the prompt text actually changes."""
    global _current_prompt, _warned_strength
    if strength is not None and abs(strength - STRENGTH) > 1e-6 and not _warned_strength:
        print(f"[warn] live strength change ({strength}) ignored — t_index_list is fixed at "
              f"startup ({T_INDEX}); restart with --strength to change.", file=sys.stderr, flush=True)
        _warned_strength = True
    if prompt and prompt != _current_prompt:
        stream.prepare(prompt=prompt, num_inference_steps=50, guidance_scale=1.0)
        _current_prompt = prompt

def run_img2img(jpeg_bytes: bytes) -> bytes:
    img = Image.open(io.BytesIO(jpeg_bytes)).convert("RGB").resize((WIDTH, HEIGHT))
    out = stream(image=img)                      # PIL.Image out
    buf = io.BytesIO(); out.save(buf, format="JPEG", quality=80)
    return buf.getvalue()

async def handle(ws):
    ensure_prompt("a photo", STRENGTH)           # warm default
    async for msg in ws:
        if isinstance(msg, (bytes, bytearray)):
            try:
                await ws.send(run_img2img(bytes(msg)))
            except Exception as e:
                print("frame error:", e, file=sys.stderr, flush=True)
        else:
            try:
                p = json.loads(msg)
                ensure_prompt(p.get("prompt"), p.get("strength"))
            except Exception as e:
                print("control error:", e, file=sys.stderr, flush=True)

async def main():
    import websockets
    print("listening on ws://0.0.0.0:8765", flush=True)
    async with websockets.serve(handle, "0.0.0.0", 8765, max_size=8 * 1024 * 1024):
        await asyncio.Future()

if __name__ == "__main__":
    if "--benchmark" in sys.argv:                # model-only fps, no network
        ensure_prompt("a cinematic photo, wood carving", STRENGTH)
        img = Image.new("RGB", (WIDTH, HEIGHT), (128, 128, 128))
        for _ in range(10):
            stream(image=img)                    # warmup
        N, t0 = 100, time.time()
        for _ in range(N):
            stream(image=img)
        dt = time.time() - t0
        print(f"model-only: {N/dt:.1f} fps  ({1000*dt/N:.1f} ms/frame)  "
              f"{MODEL} {ACCEL} {WIDTH}x{HEIGHT} t_index={T_INDEX}", flush=True)
    else:
        asyncio.run(main())
