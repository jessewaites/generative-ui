#!/usr/bin/env python3
# Headless end-to-end benchmark client — speaks the EXACT wire protocol of bench_client.html
# (serial: one JPEG frame in flight at a time; 512px; JPEG quality 0.5), against the live server.
#
# Measures everything the browser client measures EXCEPT getDisplayMedia screen capture + canvas draw:
#   client JPEG-encode -> WS(localhost) -> server(JPEG-decode + img2img + JPEG-encode) -> WS -> client JPEG-decode
# That round trip is the real end-to-end limiter, since the client is strictly serial.
#
# Also saves the first styled reply to styled_page.jpg for a quality / text-legibility read.
import asyncio, io, time, sys, json
import websockets
from PIL import Image

URL = "ws://localhost:8765"
SIZE = 512
QUALITY = 50          # matches bench_client.html's JPEG quality 0.5
N = 200               # frames to time (after warmup)
WARMUP = 20
PROMPT = ("Re-render this exact webpage in carved and inlaid wood: keep the identical layout "
          "and readable text; change only surfaces to natural wood grain and marquetry. "
          "Don't rearrange, add, or remove anything.")
SRC = sys.argv[1] if len(sys.argv) > 1 else "input_page.png"

def jpeg_frame(path):
    img = Image.open(path).convert("RGB").resize((SIZE, SIZE))
    buf = io.BytesIO(); img.save(buf, format="JPEG", quality=QUALITY)
    return buf.getvalue()

async def main():
    frame = jpeg_frame(SRC)
    print(f"[client] connecting to {URL}; input={SRC} ({len(frame)} bytes JPEG q{QUALITY})", flush=True)
    async with websockets.connect(URL, max_size=8 * 1024 * 1024) as ws:
        await ws.send(json.dumps({"prompt": PROMPT, "strength": 0.65, "seed": 35}))

        # warmup (also lets the server encode the prompt embedding once)
        for _ in range(WARMUP):
            await ws.send(frame)
            _ = await ws.recv()

        # save one styled reply for the quality artifact
        await ws.send(frame)
        styled = await ws.recv()
        with open("styled_page.jpg", "wb") as f:
            f.write(styled if isinstance(styled, (bytes, bytearray)) else styled.encode())
        print(f"[client] saved styled_page.jpg ({len(styled)} bytes)", flush=True)

        # timed serial loop
        lats = []
        t0 = time.time()
        for _ in range(N):
            s = time.time()
            await ws.send(frame)
            out = await ws.recv()
            lats.append((time.time() - s) * 1000.0)
        dt = time.time() - t0

        lats.sort()
        p50 = lats[len(lats)//2]
        p95 = lats[int(len(lats)*0.95)]
        print(f"end-to-end (over-the-wire, serial): {N/dt:.1f} fps  "
              f"(mean {1000*dt/N:.1f} ms, p50 {p50:.1f} ms, p95 {p95:.1f} ms)  "
              f"512x512 JPEGq{QUALITY}", flush=True)

if __name__ == "__main__":
    asyncio.run(main())
