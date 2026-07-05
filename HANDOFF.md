# HANDOFF — Generative UI (Chrome extension)

**Last updated:** 2026-07-04 · **Status:** Extension built & working. Next step = polish + submit to Chrome Web Store (paused; Jesse on vacation, resuming after).

---

## TL;DR for whoever picks this up (probably future-Claude + Jesse)

We built a Chrome extension, **Generative UI**, that restyles any browser tab live using a realtime image-diffusion model. It works end-to-end and Jesse loves it. It's on branch **`felt-extension`** (NOT merged to `main` yet). The remaining work is **Chrome Web Store submission prep** — Jesse is deliberately NOT rushing the screenshots. When he's back: finalize assets + text + package, then submit.

**Do NOT re-litigate the layout.** We went in circles on this (see "Hard-won decisions" below). The final, approved design is: side panel shows the styled AI (resizable); real page stays in the browser tab. That's settled.

---

## What it is

Capture a tab via `getDisplayMedia` → send 704×704 JPEG frames to fal.ai's `fal-ai/flux-2/klein/realtime` → draw the restyled result in a Chrome **side panel**, live (~2–3 fps). Pick a "filter" (Felt Craft, Wood, LEGO, Claymation, Oil Painting, etc.) or make your own. **Each user brings their own fal API key** (stored in `chrome.storage.local`) — so there is **NO backend/server**; the extension calls fal directly. Nothing for us to host.

## Repo layout (monorepo)

- `app/javascript/` — shared ES modules (bundled into the extension by esbuild):
  - `styles.js` — the filter library (`STYLES = [{id,label,prompt,defaults?}]`). **Editing prompts happens here.**
  - `render_loop.js` — send/receive cadence, in-flight guard + stale-frame watchdog.
  - `fal_client.js` — `@fal-ai/client` realtime wrapper; `createFalClient({onResult,onError,config})` (extension passes `config:{credentials:userKey, suppressLocalCredentialsWarning:true}`). `imageToDataUri` decodes fal's raw-byte result to a data URI.
  - `capture.js` — MediaStream + `grabFrame()` (704² JPEG q0.5, center-cropped).
- `extension/` — the MV3 extension:
  - `manifest.json` (name "Generative UI", v0.1.0, permissions sidePanel+storage, host_permissions rest.fal.ai)
  - `background.js` (opens side panel on toolbar click)
  - `sidepanel.html` + `panel_app.js` (the UI + orchestration) + `sidepanel.src.js` (esbuild entry)
  - `key_store.js`, `filter_store.js`, `source_store.js` (chrome.storage wrappers for key + custom filters + Source choice)
  - `grant_camera.html` + `grant_camera.js` (standalone camera-permission helper page opened in a tab; NOT part of the esbuild bundle — loaded directly)
  - `icons/` (16/32/48/128 — **PLACEHOLDER amber squares; need a real logo before store submit**)
  - `build/` (gitignored; `npm run build:ext` output → `build/sidepanel.js`)
- `docs/superpowers/` — v1 web-app spec + plan (historical).
- v1 Rails web app (the `localhost:3000` demo) is on `main`, independent, uses a Rails fal proxy. **The extension does NOT need it.**

## How to build / run / test

```
cd /Users/jessewaites/Code/felt/felt
npm run build:ext          # builds extension/build/sidepanel.js
npm test                   # 64 tests, all green
```
Load: `chrome://extensions` → Developer mode → Load unpacked → select `extension/`. Click the toolbar icon → side panel opens.
**User flow:** Settings tab (paste fal key, Save) → Options tab (pick a filter) → Viewer tab (Start, watch). Or just Start (defaults to Felt Craft) then hit Shuffle.

## Current feature set (branch `felt-extension`, HEAD `fec9a05`, ahead of `main` by 17 commits)

- BYO fal key (Settings tab), stored locally, no server.
- **Source selector (Settings tab): Screen share (default) or Webcam** — parity with the Rails v1 app. Choice persists in `chrome.storage.local` (`extension/source_store.js`, key `"source"`); `capture.js` already routed `"webcam"` → `getUserMedia`. Screen share is unaffected (getDisplayMedia uses its own picker).
- **📷 Grant camera access helper (Settings tab).** `getUserMedia` from the side panel can't reliably surface Chrome's camera prompt, so first-time Webcam use failed with "Permission denied/dismissed". The Settings tab now has a **Grant camera access** button (+ hint) that opens `grant_camera.html` in a normal tab via `chrome.tabs.create` (no new manifest permission needed). That page requests the camera (prompt shows in the address bar), shows a live preview + green "✓ Camera enabled" on success, and plain-language recovery steps on failure (including the macOS System Settings → Privacy & Security → Camera check). The grant persists for the extension origin, so Webcam then works in the panel. Wired via an injected `openHelpTab` dep (`sidepanel.src.js` → `panel_app.js`).
- Tab capture via getDisplayMedia; styled render in a **resizable** side panel.
- **3 tabs:** Viewer (canvas + status/fps), Options (filter grid + "+ New filter"), Settings (API key).
- **Start/Stop as a half-width toggle** above the tabs + a **🔀 Shuffle** button beside it.
- **Shuffle:** scripted demo opener — press 1 → Wood, press 2 → Claymation, then truly random (excludes current). Resets each launch. Launch default filter = **Felt Craft**.
- **Active filter is highlighted** (amber).
- ~19 built-in filters + user-created custom filters (persist in chrome.storage, deletable).
- All prompts rewritten for **webpage fidelity** ("keep the exact layout + text, change only materials"). LEGO specially tuned (text on smooth tiles). Joan Miró was added then removed.
- Footer on every tab: "Built in Boston by Jesse Waites" → https://JesseWaites.com.
- 64 JS unit tests passing.

---

## ▶ RESUME HERE — Chrome Web Store submission checklist

Jesse handles: the **$5 developer account** (needs 2FA on the Google account), the **screenshots** (he wants to take his time and get great ones), and deciding on a **real icon**.

**Claude can do immediately on resume:**
1. **Build + zip** the extension (include `build/sidepanel.js`!) → upload-ready package.
2. Draft the **store listing text**: 132-char summary, detailed description, **single-purpose statement**, **permission justifications** (sidePanel / storage / rest.fal.ai host), and **data-use disclosures** (screen frames **and, if the user picks Webcam, camera frames** sent to fal.ai; API key stored locally; nothing sold/collected by us). NOTE: the extension now uses `getUserMedia` (camera) as an optional Source — disclose camera capture and add it to the privacy policy. Still no `tabs`/host-permission additions (the camera helper uses `chrome.tabs.create`, which needs no permission).
3. Draft a **privacy policy** (required — we handle a user key + send screen **and optional webcam** content to a third party) for Jesse to host.
4. Bump version if needed, final manifest review, replace placeholder icons if Jesse provides/approves a logo.

**Jesse's assets to prepare:**
- **Screenshots** 1–5 at **1280×800** (or 640×400), PNG/JPEG. Use best Felt/Wood/Claymation renders next to the real page. (His demo shots are already great — just crop.)
- **Real 128×128 icon** (current ones are placeholder amber squares).
- **Demo video** (the LinkedIn one) — optional but strong for the listing.
- Category suggestion: "Fun" or "Developer Tools".

**Review notes / things that help us pass:** MV3 ✅, no remote code (everything bundled) ✅. Reviewers scrutinize screen-capture + data-transmission, so the privacy policy + data disclosures must be clear and honest.

---

## Also pending / decisions

- **Merge `felt-extension` → `main`?** Not done yet — Jesse never gave the final "go." Safe to merge whenever; do it before/at submission time.
- **LinkedIn post** — drafted (in chat), Jesse liked it. He'll post with a demo video.
- **Nice-to-haves discussed, not built:** wider (non-square) capture so more of the page shows; fal `enable_interpolation` for smoother motion; a `feedback: ~0.95` middle-ground for Felt if it flickers now (we removed its `0.9` because it made scrolling stick — Wood at 1.0 tracks great, Felt now matches).
- **Cosmetic:** fal logs a "default token provider is deprecated" `console.warn` — harmless; could silence later with a `tokenProvider`.

## Security (audited 2026-07-03 — PASSED)

Full line-by-line audit of `extension/` + the built bundle. **Verdict: user's fal key is NOT leaked; safe to submit. No Critical/Important findings.**
- Key lives only in `chrome.storage.local` (extension's isolated origin). **No content scripts / no web_accessible_resources / no main-world injection** → captured websites cannot read the key or extension memory. This is the key isolation property.
- Raw key sent ONLY to `https://rest.fal.ai/tokens/` (HTTPS) to mint a 120s JWT; the `wss://fal.run` websocket uses the JWT, not the key. Never logged, never in the DOM as text, never hardcoded (only dummy `test-key` in tests).
- No XSS (custom-filter input via `textContent`, not `innerHTML`). Minimal permissions (`sidePanel`, `storage`, `rest.fal.ai` only). All egress to fal.ai only — no analytics, no our-server.
- **Data-flow for store disclosures:** "Website content" (captured tab frames) + "Authentication information" (user's own fal key) → fal.ai only, to provide the feature. Developer collects nothing.

**Two OPTIONAL hardenings to address on return (not blockers):**
- **M1** — `panel_app.js` re-populates the actual saved key into the `#apiKey` password field (`~line 298`). It's masked, but the value is in the DOM. Nicer to show a "saved ✓" state / masked placeholder instead of the real value.
- **M2** — add an explicit `content_security_policy` with `connect-src https://rest.fal.ai wss://fal.run` to lock network egress (currently MV3 default CSP, which is safe but doesn't restrict connect-src).

## R&D: single-window overlay via html-in-canvas — CLOSED, NOT VIABLE (2026-07-04)

**Question:** Can we collapse the two-viewport setup (real page in tab + AI in side panel) into a
single window by overlaying the returned frames on top of the page? The blocker has always been the
feedback loop: `getDisplayMedia` re-captures its own overlaid output. The idea was to sidestep it
with the WICG **html-in-canvas** proposal (`chrome://flags/#canvas-draw-element`,
`ctx.drawElementImage(el, dx, dy)`) — capture the **DOM** into a canvas instead of the **screen**, so
the overlay is never in the captured pixels.

**Verdict: NOT VIABLE for real websites.** We built a throwaway spike (`spike/html-in-canvas/`, kept
for reference) and ran it in Chrome with the flag on. Findings:
- The API works and does **not** taint the canvas (readback via `getImageData`/`toDataURL` succeeds).
- A **same-origin** image and a cross-origin image loaded with `crossorigin="anonymous"` (CORS-clean)
  **survive** the snapshot (~76–88% colored).
- A **plain** cross-origin `<img>` (no `crossorigin` attribute) is **blanked** (~2%, i.e. excluded)
  — `drawElementImage` strips non-readback-clean cross-origin content to prevent pixel leaks.
- **Every `<img>` on a real third-party webpage is authored as plain `<img src="https://cdn…">`**
  with no `crossorigin` attr, already loaded in non-CORS mode. We can't retroactively make them
  CORS-clean, so a DOM snapshot of a real page would blank essentially all its imagery.

Also fatal even if the above weren't: the API is **flag-gated/experimental** (never available to
normal Web Store users), and an overlay would require **content scripts + broad host permissions**,
breaking the no-content-script isolation that is the extension's key security property (see Security
section). **Do not revisit unless the spec ships unflagged AND relaxes the cross-origin exclusion.**
The single-panel AI view remains the shipping design.

## R&D: local-GPU realtime (RTX 4090) — CLOSED, staying on fal (2026-07-05)

Explored running the image model on Jesse's own RTX 4090 (LAN) for a higher frame rate + an optional
"own-a-GPU" mode / future Electron "unreal browser." **Verdict: abandoned — staying on the hosted fal
endpoint.** StreamDiffusion + sd-turbo hit 46 fps but quality is bad (garbled text, weak on text-heavy
pages); SDXL-Turbo won't run on the pip StreamDiffusion; FLUX-class quality can't run realtime on a
4090. Full write-up + the one untested avenue (sub-realtime local FLUX img2img, ~1–2 fps, could match
fal) in `spike/local-gpu/RESULTS.md`. **Do not re-run the turbo experiments.**

## Hard-won decisions (do NOT redo)

- **Chrome side panels are right-only**, and the main tab area is the captured surface — so we **cannot** overlay the AI on the same tab (feedback loop: it'd capture its own output). The AI therefore lives in the (resizable) side panel; the real page is the tab. We tried a mirror/broadcast-to-a-separate-window/AI-in-main-tab model (`07cdb2b`, `091b096`) — the broadcast to a separate window/tab didn't work reliably and Jesse didn't like the split. **Reverted and settled on single-panel AI view.** Don't rebuild the window/mirror stuff.
- **BYO-key, no proxy** for the extension (that's why there's no backend).

## Working-style notes (from Jesse's preferences / memories)

- **Do NOT use the `superpowers` skills.** Use normal **plan mode** for non-trivial work. (Superpowers plugin was disabled in `~/.claude/settings.json`.)
- **Always implement via subagents** (Agent tool) — Jesse asked for this explicitly. Coordinator drafts briefs, subagents build + test + commit.
- Jesse is a **Rails/Postgres/Tailwind** dev (Applied AI / Creative Technologist, Boston). Minimize rebuild cycles — the extension build+reload loop is time-consuming, so **batch changes into single builds**.
