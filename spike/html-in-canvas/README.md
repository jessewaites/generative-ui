# Spike: html-in-canvas cross-origin readback

A throwaway, run-by-hand research spike to de-risk one question for the Chrome
extension:

> When the experimental **html-in-canvas** API (`ctx.drawElementImage()`)
> rasterizes a DOM subtree into a 2D canvas, does it **blank / exclude / taint**
> cross-origin image content?

If cross-origin images are blanked (the expected, security-designed behavior),
then a single-window canvas overlay cannot faithfully snapshot real third-party
web pages, and that approach is **not viable**. If they survive, it's worth
building the full content-script version.

Reference: WICG explainer — https://github.com/WICG/html-in-canvas

## Enable the flag

1. In Chrome (Chromium 133+ / Canary recommended) open:
   `chrome://flags/#canvas-draw-element`
2. Set it to **Enabled**.
3. **Relaunch Chrome** (the flag does nothing until relaunch).

## Run it

The same-origin image is generated as a `data:` URI so it is genuinely
same-origin regardless of how you serve the page. Still, prefer serving over
`http://localhost` rather than `file://`, because `file://` origins have quirky
CORS/taint semantics that can muddy the result:

```sh
cd spike/html-in-canvas
python3 -m http.server 8000
# then open:
open http://localhost:8000/
```

Then:

1. The page **auto-runs** the test a moment after the images load.
2. You can also click **Run test** to re-run.
3. Read the big color-coded **VERDICT** line and the **Results** panel.

The page shows two canvases side by side: the source canvas with its live DOM
child, and an output canvas that copies whatever `drawElementImage` produced —
so you can visually compare the DOM against the rasterized pixels.

## How the spike detects each thing

- **API present?** Feature-detects `typeof ctx.drawElementImage === 'function'`,
  and enumerates every `draw/capture/getElement*` method on the 2D context's
  prototype chain so you can adapt if the method was renamed. If absent it prints
  the available methods and stops.
- **Draw errored?** The `drawElementImage` call is wrapped in try/catch (with a
  `requestPaint()` / `paint`-event fallback path) and the error text is logged.
- **Tainted?** After drawing, it calls `ctx.getImageData()` and
  `canvas.toDataURL()` in try/catch. A `SecurityError` from either == the canvas
  was tainted by cross-origin content (readback blocked).
- **Rendered vs blanked?** It samples the pixel rectangle where each image sits
  and counts non-white opaque pixels. A region with real color = rendered; an
  empty/transparent region = blanked/excluded.
- **Load-gating (false-pass guard):** it samples a cross-origin region ONLY if
  that `<img>` actually loaded (`img.complete && img.naturalWidth > 0`). If the
  image failed to load, its region is not sampled and it is marked
  **IMAGE-DID-NOT-LOAD (inconclusive)** and excluded from PASS/FAIL. The RESULTS
  panel prints a per-image load-status line (`loaded/FAILED WxH`) up top.
- **Deterministic solid colors + mean RGB:** the cross-origin images are solid
  color fills (RED for no-CORS, BLUE for anon-CORS) from placehold.co, not random
  photos, so blank-vs-rendered is unambiguous (~0% vs ~100% colored). For each
  region the RESULTS panel prints the mean R,G,B — a blanked region reads
  near-white/bg, a survived region reads its solid color. "Rendered" now requires
  **>10% colored** pixels; a loaded cross-origin region below that is classified
  **BLANKED (excluded by drawElementImage)**.

## The two cross-origin variants test different things

- **no-CORS (plain `<img>`, solid RED):** how real webpages author `<img>` — the
  case that actually matters for the extension.
- **anon-CORS (`crossorigin="anonymous"`, solid BLUE):** only works for markup we
  control, so it does not generalize to arbitrary third-party pages.

The page therefore prints a dedicated **REAL-WEBSITE VERDICT** line driven solely
by the no-CORS image: if it is BLANKED, a single-window overlay is not viable for
real sites; if it survives, it is. The anon-CORS result is informational only.

## What each outcome means

- **FAIL / REAL-WEBSITE VERDICT: NOT VIABLE (expected):** the no-CORS (plain
  `<img>`, solid red) image that genuinely loaded was blanked/excluded (region
  reads ~0% colored / near-white), or the canvas is tainted so pixels can't be
  read back. This means the extension's single-window canvas-overlay approach
  **cannot** snapshot real cross-origin web pages — do not build on it. (The
  anon-CORS blue image surviving does not change this — we don't control real
  sites' markup.)
- **PASS / REAL-WEBSITE VERDICT: VIABLE:** the no-CORS cross-origin image that
  genuinely loaded survives the snapshot (region reads ~solid red, ~100% colored)
  and the canvas is readable. Worth proceeding to a full content-script build.
- **INCONCLUSIVE:** the API wasn't available, the draw threw with no pixels to
  judge, regions couldn't be sampled, or — importantly — **no cross-origin image
  actually loaded**, so the cross-origin question is untested. Fix the
  flag/serving/network and re-run.

### Watch out for the false-pass trap

A blocked or broken `<img>` renders the browser's broken-image icon plus its
`alt` text — black glyph pixels that a naive pixel-sampler will happily count as
"content present", producing a bogus **PASS** even though the cross-origin image
never loaded. This spike guards against that: it only samples a cross-origin
region when that image's `naturalWidth > 0`, and it prints a per-image
load-status line at the top of RESULTS. **Always check the load-status line
first** — if a cross-origin image shows `FAILED 0x0`, the verdict for it is
inconclusive, not a real result. (The cross-origin images use Lorem Picsum,
which allows hotlinking and sends `Access-Control-Allow-Origin: *`, with a
placehold.co fallback wired via `onerror`.)

## How to record the result

```
RESULT (fill in after running): PASS / FAIL — notes:
```
