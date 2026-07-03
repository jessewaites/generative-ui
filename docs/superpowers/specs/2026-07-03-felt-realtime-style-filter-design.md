# Felt — Realtime UI Style Filter (Web App v1) — Design

**Date:** 2026-07-03
**Status:** Approved design, pre-implementation

## Summary

Felt is a tool that captures a live video source (webcam or a shared screen/tab)
and re-renders it in real time in a chosen visual style (Felt Craft, Play-Doh,
Oil Painting, etc.) using the **FLUX.2 [klein] Realtime** image-to-image model on
fal.ai. The user picks a style, hits Start, and watches their webcam feed or a
website UI restyled live.

This spec covers **v1: the web app.** A Chrome extension is a planned follow-on
that reuses this app's core; module boundaries are drawn so that port is a
repackaging, not a rewrite. The extension is explicitly out of scope here.

## Goals

- Capture webcam **or** a shared screen/tab as a live frame source.
- Stream frames to FLUX.2 [klein] Realtime and display the stylized result live.
- Provide a grid of one-click styles, each backed by a prompt + slider defaults.
- Expose the model's live controls: prompt, steps, feedback strength, schedule mu.
- Keep the `FAL_KEY` server-side; never ship it to the browser.

## Non-Goals (v1 — YAGNI)

- Split-screen, snapshot, finger-frame, wipe-away, fps picker (visible in the
  reference UI, deferred).
- Persistence (saved snapshots, user-defined styles). Styles are hardcoded.
- The Chrome extension itself.
- Auth / multi-user. This is a single-user local/personal tool for now.

## Stack

- **Rails 8.1.3** — Postgres, Tailwind (cssbundling), esbuild (jsbundling),
  Stimulus. Already scaffolded in the `felt/` project root.
- The app is ~90% client-side JavaScript. Rails serves one page and one backend
  endpoint (the fal proxy). Postgres is present but unused in v1.
- **`@fal-ai/client`** npm package for the realtime WebSocket connection.

## Architecture

### Backend — the fal proxy (one controller action)

The realtime image stream does **not** flow through Rails. fal's realtime model
is a WebSocket that the browser connects to **directly**. Rails' only job is the
auth handshake: the `@fal-ai/client`, configured with `proxyUrl`, sends its REST
requests (including the realtime token request) to our proxy, which forwards them
to fal with the server-side key injected.

**`POST /fal/proxy`** (implements fal's standard server-proxy contract):

1. Read the target URL from the `x-fal-target-url` request header.
2. Forward the request (method, body, relevant headers) to that URL, adding
   `Authorization: Key <ENV['FAL_KEY']>`.
3. Return fal's response (status, body, headers) verbatim to the browser.

Guardrails:
- Only forward to allowlisted fal hosts (e.g. `*.fal.ai`, `*.fal.run`) to avoid
  an open proxy.
- `FAL_KEY` comes from Rails encrypted credentials or `ENV`; it is never sent to
  the client.

This is intentionally the entire backend. No models, no DB writes in v1.

### Frontend — five focused modules (esbuild bundles)

Each module has one purpose, a small interface, and can be reasoned about alone.

1. **`capture`** — owns the `MediaStream`.
   - `startWebcam()` → `getUserMedia({ video })`.
   - `startScreen()` → `getDisplayMedia({ video })`.
   - `stop()` → releases tracks.
   - `grabFrame()` → draws the current video frame to an offscreen 704×704 canvas
     and returns a JPEG data URI at ~0.5 quality (per fal's realtime perf note:
     704×704 JPEG q50 is optimal; other sizes are resized server-side).
   - **This is the only module the Chrome extension replaces** (source becomes
     `chrome.tabCapture`). Its `grabFrame()` contract stays identical.

2. **`falClient`** — wraps the realtime connection.
   - Configures `fal.config({ proxyUrl: '/fal/proxy' })`.
   - `connect({ onResult, onError })` → opens `fal.realtime.connect(
     'fal-ai/flux-2/klein/realtime', ...)`; auto-reconnects on drop.
   - `send(dataUri, params)` → sends one frame + current model params.
   - `close()`.

3. **`renderLoop`** — the cadence brain.
   - On a throttled tick (target fps cap), calls `capture.grabFrame()` and
     `falClient.send(...)`, **but only if the previous frame's result has
     returned** — an in-flight guard so we never flood the socket (backpressure).
   - On each result frame, draws it to the visible output canvas.
   - Tracks and exposes measured fps.
   - `start()` / `stop()`.

4. **`styles`** — the style library.
   - Exports an array of `{ id, label, prompt, defaults }` where `defaults` may
     override slider values (steps / feedback / schedule mu) for that style.
   - Seeded with the reference set (Felt Craft, Play-Doh, The Simpsons, Toy
     Story, LEGO, Oil Painting, Watercolor, Cyberpunk, Claymation, Cardboard,
     Knitted, Needle Felted, Paper Diorama, Sticker Book, X-Ray, etc.). Prompt
     text is editable data, not logic.

5. **`controls`** (Stimulus controller) — the UI, wiring the above together.
   - Source selector: Webcam / Screen share → `capture`.
   - Style-button grid → sets prompt (+ applies style `defaults`).
   - Prompt text field (free-form override).
   - Start AI / Stop AI → `renderLoop`.
   - Three sliders mapped to fal inputs:
     - **Steps** → `num_inference_steps` (1–8).
     - **Feedback** → `output_feedback_strength` (0–1).
     - **Schedule Mu** → `schedule_mu` (0.3–2.5).
   - Displays connection status + measured fps.

### Data flow

```
webcam | screen
   → capture (704×704 JPEG data URI, q~0.5)
      → falClient.send()  --WS, direct to fal, token minted via /fal/proxy-->
         → result frame
            → renderLoop draws to output <canvas>
```

### Model input mapping

| UI control      | fal input                  | Range / value        |
|-----------------|----------------------------|----------------------|
| Prompt / style  | `prompt`                   | string               |
| Steps           | `num_inference_steps`      | 1–8 (default 3)      |
| Feedback        | `output_feedback_strength` | 0–1 (default 1)      |
| Schedule Mu     | `schedule_mu`              | 0.3–2.5 (default 2.3)|
| (fixed)         | `image_size`               | `"square"` (768)     |
| (fixed/random)  | `seed`                     | fixed default        |
| frame           | `image_url`                | 704² JPEG data URI   |

`enable_interpolation` left at default (false) for v1.

## Error handling

- **No camera/screen permission** → surface a clear message in the controls;
  don't start the loop.
- **Proxy / token failure** → show status "Couldn't reach fal", keep Stop
  available.
- **WebSocket drop** → `falClient` auto-reconnects with backoff; `renderLoop`
  pauses sends until reconnected.
- **fal error frames** → logged and surfaced as status text; loop keeps running.
- **Open-proxy protection** → proxy rejects non-allowlisted target hosts.

## Testing

`--skip-test` was used at scaffold; v1 is verified primarily by driving the real
flow (webcam → style → visible stylized output). Targeted checks worth adding:
- Proxy action: forwards to allowlisted host with auth header; rejects others.
- `styles`: every entry has a non-empty `prompt` and a unique `id`.
- `renderLoop`: in-flight guard prevents overlapping sends (unit-testable with a
  fake `falClient`).

## Chrome extension (future, not this spec)

The extension reuses `falClient`, `renderLoop`, `styles`, and `controls`
unchanged. Only `capture` is swapped to `chrome.tabCapture`, and `controls` is
rendered as a slide-in panel injected into the page (per the reference: controls
slide in/out from the right). Captured here only to justify the module
boundaries; no extension work happens in v1.

## Prerequisites

- A fal.ai API key, stored in Rails credentials as top-level `FAL_API`
  (`Rails.application.credentials.FAL_API`). Already configured.
