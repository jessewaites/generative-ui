# Felt Realtime Style Filter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Rails web app that captures a webcam or shared screen/tab and re-renders it live in a chosen visual style using the FLUX.2 [klein] Realtime model on fal.ai.

**Architecture:** ~90% client-side JS. Rails serves one page and one backend endpoint — a fal proxy that injects the server-side `FAL_KEY` so the browser can mint a short-lived token and connect the realtime WebSocket **directly** to fal (Rails never touches the image stream). Frontend is five focused ES modules (capture, falClient, renderLoop, styles) wired by one Stimulus `controls` controller.

**Tech Stack:** Rails 8.1.3 (Postgres, propshaft), esbuild (jsbundling), Tailwind (cssbundling), Stimulus/Turbo, `@fal-ai/client`, vitest (JS unit tests), minitest + webmock (Ruby tests), **npm** (yarn is not installed).

## Global Constraints

Every task's requirements implicitly include these. Values are copied verbatim from the design spec.

- **Model ID:** `fal-ai/flux-2/klein/realtime`
- **Proxy URL (client → Rails):** `/fal/proxy`
- **Frame format:** 704×704 JPEG, quality `0.5`, as a base64 `data:` URI in `image_url`
- **Param ranges & defaults:** `num_inference_steps` 1–8 (default 3) · `output_feedback_strength` 0–1 (default 1) · `schedule_mu` 0.3–2.5 (default 2.3) · `seed` 35 (fixed) · `image_size` `"square"`
- **UI label → fal input:** Steps→`num_inference_steps`, Feedback→`output_feedback_strength`, Schedule Mu→`schedule_mu`
- **The fal key is server-side only** — stored in Rails credentials as top-level `FAL_API` (`Rails.application.credentials.FAL_API`); never referenced in any file under `app/javascript/` or sent to the browser.
- **Package manager is npm.** No `yarn` commands.
- **Allowlisted proxy targets only:** hosts matching `*.fal.ai` / `*.fal.run`.
- Project root for all paths below: `/Users/jessewaites/Code/felt/felt`.

---

### Task 1: fal proxy endpoint (backend)

Rails forwards a client request to the fal URL named in the `x-fal-target-url` header, injecting `Authorization: Key <FAL_KEY>`, but only for allowlisted fal hosts. This is the entire backend.

**Files:**
- Create: `app/controllers/fal_controller.rb`
- Modify: `config/routes.rb`
- Modify: `Gemfile` (add webmock to `:test`)
- Create: `test/test_helper.rb`
- Create: `test/controllers/fal_controller_test.rb`

**Interfaces:**
- Produces: route `POST /fal/proxy` → `FalController#proxy`. Reads request header `x-fal-target-url`; forwards method + raw body to that URL with `Authorization: Key <FAL_KEY>`; returns fal's status/body/content-type. Rejects non-allowlisted hosts with `403`, missing/invalid target with `400`.
- Consumes: `ENV["FAL_KEY"]` (fallback `Rails.application.credentials.dig(:fal, :key)`).

- [ ] **Step 1: Add webmock to the test group**

In `Gemfile`, inside the existing `group :development, :test do` block, add:

```ruby
  # Stub external HTTP in tests
  gem "webmock", require: false
```

Then run: `bundle install`

- [ ] **Step 2: Create the test harness (Rails --skip-test removed it)**

Create `test/test_helper.rb`:

```ruby
ENV["RAILS_ENV"] ||= "test"
ENV["FAL_API"] ||= "test-key" # controller prefers ENV over credentials, so tests inject here
require_relative "../config/environment"
require "rails/test_help"
require "webmock/minitest"

module ActiveSupport
  class TestCase
    parallelize(workers: 1)
  end
end
```

- [ ] **Step 3: Write the failing test**

Create `test/controllers/fal_controller_test.rb`:

```ruby
require "test_helper"

class FalControllerTest < ActionDispatch::IntegrationTest
  test "forwards POST to an allowlisted fal host with the auth header injected" do
    stubbed = stub_request(:post, "https://rest.alpha.fal.ai/tokens/")
      .with(
        body: '{"allowed_apps":["fal-ai/flux-2/klein/realtime"]}',
        headers: { "Authorization" => "Key test-key" }
      )
      .to_return(status: 200, body: '{"token":"abc"}',
                 headers: { "Content-Type" => "application/json" })

    post "/fal/proxy",
      params: '{"allowed_apps":["fal-ai/flux-2/klein/realtime"]}',
      headers: {
        "x-fal-target-url" => "https://rest.alpha.fal.ai/tokens/",
        "Content-Type" => "application/json"
      }

    assert_response :success
    assert_equal '{"token":"abc"}', response.body
    assert_requested stubbed
  end

  test "rejects a non-allowlisted target host" do
    post "/fal/proxy",
      headers: { "x-fal-target-url" => "https://evil.example.com/steal" }
    assert_response :forbidden
  end

  test "rejects a missing target url" do
    post "/fal/proxy"
    assert_response :bad_request
  end
end
```

- [ ] **Step 4: Run the test to verify it fails**

Run: `bin/rails test test/controllers/fal_controller_test.rb`
Expected: FAIL — routing error / no route matches `POST /fal/proxy`.

- [ ] **Step 5: Add the route**

In `config/routes.rb`, above the root-path comment, add:

```ruby
  post "fal/proxy" => "fal#proxy"
```

- [ ] **Step 6: Implement the controller**

Create `app/controllers/fal_controller.rb`:

```ruby
require "net/http"

class FalController < ApplicationController
  skip_forgery_protection

  ALLOWED_HOST = /\A([a-z0-9-]+\.)*fal\.(ai|run)\z/i

  def proxy
    target = request.headers["x-fal-target-url"].to_s
    return head(:bad_request) if target.blank?

    uri = URI.parse(target)
    return head(:forbidden) unless uri.is_a?(URI::HTTPS) && uri.host&.match?(ALLOWED_HOST)

    upstream = forward(uri)
    render body: upstream.body,
           status: upstream.code.to_i,
           content_type: upstream.content_type || "application/json"
  rescue URI::InvalidURIError
    head :bad_request
  end

  private

  def forward(uri)
    klass = Net::HTTP.const_get(request.request_method.capitalize)
    req = klass.new(uri)
    req["Authorization"] = "Key #{fal_key}"
    req["Content-Type"]  = request.content_type if request.content_type.present?
    req["Accept"]        = request.headers["Accept"].presence || "application/json"
    req.body = request.raw_post if request.raw_post.present?

    Net::HTTP.start(uri.host, uri.port, use_ssl: true) { |http| http.request(req) }
  end

  def fal_key
    ENV["FAL_API"].presence || Rails.application.credentials.FAL_API
  end
end
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `bin/rails test test/controllers/fal_controller_test.rb`
Expected: PASS (3 runs, 0 failures).

- [ ] **Step 8: Commit**

```bash
git add Gemfile Gemfile.lock config/routes.rb app/controllers/fal_controller.rb test/
git commit -m "feat: add fal proxy endpoint with host allowlist"
```

---

### Task 2: Frontend toolchain + page shell

Switch the dev workflow from yarn to npm, install `@fal-ai/client` and `vitest`, and build the page shell: header, output `<canvas>`, a controls panel, and a `controls` Stimulus controller skeleton that just confirms it connects.

**Files:**
- Modify: `Procfile.dev`
- Modify: `package.json`
- Create: `vitest.config.js`
- Create: `test/javascript/sanity.test.js`
- Create: `app/controllers/pages_controller.rb`
- Modify: `config/routes.rb`
- Create: `app/views/pages/index.html.erb`
- Create: `app/javascript/controllers/controls_controller.js`
- Modify: `app/javascript/controllers/index.js`

**Interfaces:**
- Produces: route `GET /` → `pages#index`. A Stimulus controller registered as `controls`. The view exposes DOM targets consumed by later tasks: `output` (canvas), `source` (select), `prompt` (input), `steps`/`feedback`/`scheduleMu` (range inputs) with `*Value` display spans, `styles` (button container), `status` (span), `fps` (span), plus Start/Stop buttons wired to actions `start`/`stop`.
- Consumes: nothing.

- [ ] **Step 1: Point the dev workflow at npm**

Replace `Procfile.dev` with:

```
web: env RUBY_DEBUG_OPEN=true bin/rails server
js: npm run build -- --watch
css: npm run build:css -- --watch
```

- [ ] **Step 2: Install JS dependencies with npm**

Run:

```bash
npm install
npm install @fal-ai/client
npm install -D vitest jsdom
```

- [ ] **Step 3: Add a test script and vitest config**

In `package.json`, add a `test` entry to `scripts`:

```json
    "test": "vitest run"
```

Create `vitest.config.js`:

```js
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["test/javascript/**/*.test.js"],
  },
});
```

- [ ] **Step 4: Write a sanity test and run it (proves vitest works)**

Create `test/javascript/sanity.test.js`:

```js
import { expect, test } from "vitest";

test("vitest runs", () => {
  expect(1 + 1).toBe(2);
});
```

Run: `npm test`
Expected: PASS (1 test).

- [ ] **Step 5: Add the root route**

In `config/routes.rb`, replace the `# root "posts#index"` comment line with:

```ruby
  root "pages#index"
```

- [ ] **Step 6: Create the pages controller**

Create `app/controllers/pages_controller.rb`:

```ruby
class PagesController < ApplicationController
  def index; end
end
```

- [ ] **Step 7: Build the page shell view**

Create `app/views/pages/index.html.erb`:

```erb
<div class="min-h-screen bg-neutral-950 text-neutral-100"
     data-controller="controls">
  <header class="border-b border-neutral-800 px-6 py-4 flex items-center gap-4">
    <h1 class="text-lg font-semibold tracking-tight">Felt</h1>
    <span class="text-sm text-neutral-400"
          data-controls-target="status">idle</span>
    <span class="ml-auto text-sm text-neutral-400">
      <span data-controls-target="fps">0</span> fps
    </span>
  </header>

  <main class="grid gap-6 p-6 lg:grid-cols-[1fr_20rem]">
    <section class="flex items-center justify-center rounded-xl bg-black p-4">
      <canvas data-controls-target="output" width="704" height="704"
              class="max-w-full rounded-lg"></canvas>
    </section>

    <aside class="space-y-6">
      <div class="space-y-2">
        <label class="block text-xs uppercase tracking-wide text-neutral-400">Source</label>
        <select data-controls-target="source"
                class="w-full rounded-md bg-neutral-800 px-3 py-2 text-sm">
          <option value="webcam">Webcam</option>
          <option value="screen">Screen share</option>
        </select>
      </div>

      <div class="flex gap-2">
        <button type="button" data-action="controls#start"
                class="flex-1 rounded-md bg-amber-400 px-3 py-2 text-sm font-semibold text-black">
          Start AI
        </button>
        <button type="button" data-action="controls#stop"
                class="flex-1 rounded-md bg-neutral-700 px-3 py-2 text-sm font-semibold">
          Stop AI
        </button>
      </div>

      <div class="space-y-2">
        <label class="block text-xs uppercase tracking-wide text-neutral-400">Prompt</label>
        <input type="text" data-controls-target="prompt"
               class="w-full rounded-md bg-neutral-800 px-3 py-2 text-sm"
               placeholder="Describe a style…">
      </div>

      <div data-controls-target="styles" class="grid grid-cols-2 gap-2"></div>

      <div class="space-y-4">
        <%= render "slider", key: "steps", label: "Steps", min: 1, max: 8, step: 1, value: 3 %>
        <%= render "slider", key: "feedback", label: "Feedback", min: 0, max: 1, step: 0.05, value: 1 %>
        <%= render "slider", key: "scheduleMu", label: "Schedule Mu", min: 0.3, max: 2.5, step: 0.1, value: 2.3 %>
      </div>
    </aside>
  </main>
</div>
```

Create `app/views/pages/_slider.html.erb`:

```erb
<div class="space-y-1">
  <div class="flex justify-between text-xs text-neutral-400">
    <span><%= label %></span>
    <span data-controls-target="<%= key %>Value"><%= value %></span>
  </div>
  <input type="range" min="<%= min %>" max="<%= max %>" step="<%= step %>" value="<%= value %>"
         data-controls-target="<%= key %>"
         data-action="input->controls#updateSliderLabel"
         class="w-full">
</div>
```

- [ ] **Step 8: Create the controls controller skeleton**

Create `app/javascript/controllers/controls_controller.js`:

```js
import { Controller } from "@hotwired/stimulus";

export default class extends Controller {
  static targets = [
    "output", "source", "prompt", "styles", "status", "fps",
    "steps", "stepsValue", "feedback", "feedbackValue", "scheduleMu", "scheduleMuValue",
  ];

  connect() {
    this.setStatus("ready");
  }

  updateSliderLabel(event) {
    const key = event.target.dataset.controlsTarget;
    this[`${key}ValueTarget`].textContent = event.target.value;
  }

  start() { /* Task 6 */ }
  stop() { /* Task 6 */ }

  setStatus(text) {
    this.statusTarget.textContent = text;
  }
}
```

- [ ] **Step 9: Register the controller**

In `app/javascript/controllers/index.js`, add below the Hello registration:

```js
import ControlsController from "./controls_controller"
application.register("controls", ControlsController)
```

- [ ] **Step 10: Verify the page boots and the controller connects**

Run (in one terminal): `bin/dev`
Then open `http://localhost:3000`.
Expected: dark page titled "Felt", the status text reads "ready" (proves the Stimulus controller connected), an empty black canvas, source selector, Start/Stop buttons, prompt field, and three sliders whose value labels update as you drag them.

- [ ] **Step 11: Commit**

```bash
git add Procfile.dev package.json package-lock.json vitest.config.js test/javascript \
        config/routes.rb app/controllers/pages_controller.rb app/views/pages \
        app/javascript/controllers/controls_controller.js app/javascript/controllers/index.js
git commit -m "feat: add app page shell, npm toolchain, and controls controller skeleton"
```

---

### Task 3: styles module

The style library: a data array where each entry is one button (id, label, prompt, optional slider defaults). Pure data + a vitest test guarding its shape.

**Files:**
- Create: `app/javascript/styles.js`
- Create: `test/javascript/styles.test.js`

**Interfaces:**
- Produces: `export const STYLES` — an array of `{ id: string, label: string, prompt: string, defaults?: { steps?, feedback?, scheduleMu? } }`. Consumed by the controls controller (Task 7) to render the button grid and apply prompt + defaults on click.
- Consumes: nothing.

- [ ] **Step 1: Write the failing test**

Create `test/javascript/styles.test.js`:

```js
import { describe, expect, test } from "vitest";
import { STYLES } from "../../app/javascript/styles.js";

describe("STYLES", () => {
  test("is a non-empty array", () => {
    expect(Array.isArray(STYLES)).toBe(true);
    expect(STYLES.length).toBeGreaterThan(0);
  });

  test("every entry has a unique id and non-empty label + prompt", () => {
    const ids = new Set();
    for (const s of STYLES) {
      expect(typeof s.id).toBe("string");
      expect(s.id.length).toBeGreaterThan(0);
      expect(ids.has(s.id)).toBe(false);
      ids.add(s.id);
      expect(s.label.trim().length).toBeGreaterThan(0);
      expect(s.prompt.trim().length).toBeGreaterThan(0);
    }
  });

  test("defaults, when present, stay within the model's ranges", () => {
    for (const s of STYLES) {
      const d = s.defaults ?? {};
      if (d.steps !== undefined) expect(d.steps).toBeGreaterThanOrEqual(1);
      if (d.steps !== undefined) expect(d.steps).toBeLessThanOrEqual(8);
      if (d.feedback !== undefined) expect(d.feedback).toBeGreaterThanOrEqual(0);
      if (d.feedback !== undefined) expect(d.feedback).toBeLessThanOrEqual(1);
      if (d.scheduleMu !== undefined) expect(d.scheduleMu).toBeGreaterThanOrEqual(0.3);
      if (d.scheduleMu !== undefined) expect(d.scheduleMu).toBeLessThanOrEqual(2.5);
    }
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test`
Expected: FAIL — cannot resolve `../../app/javascript/styles.js`.

- [ ] **Step 3: Create the styles module**

Create `app/javascript/styles.js`:

```js
// Each entry is one style button. `prompt` is what we send to fal as `prompt`.
// `defaults` optionally overrides slider values when the style is selected.
export const STYLES = [
  { id: "felt-craft", label: "Felt Craft",
    prompt: "Turn this into a handmade wool-felt craft scene: soft fuzzy felt textures, visible blanket-stitch edges, cut-felt shapes, cozy and tactile.",
    defaults: { feedback: 0.9 } },
  { id: "play-doh", label: "Play-Doh",
    prompt: "Turn this into colorful Play-Doh modeling clay: smooth rounded shapes, bright primary colors, soft fingerprints in the clay." },
  { id: "the-simpsons", label: "The Simpsons",
    prompt: "Turn this into a Simpsons cartoon: flat yellow-skinned characters, bold black outlines, simple 2D animation style." },
  { id: "toy-story", label: "Toy Story",
    prompt: "Turn this into a Pixar Toy Story 3D render: glossy plastic toys, warm cinematic lighting, playful and polished." },
  { id: "lego", label: "LEGO",
    prompt: "Turn this into LEGO bricks: everything built from plastic interlocking blocks and minifigures, studded surfaces, bright molded colors." },
  { id: "oil-painting", label: "Oil Painting",
    prompt: "Turn this into a classical oil painting: thick visible brushstrokes, rich impasto texture, painterly light." },
  { id: "watercolor", label: "Watercolor",
    prompt: "Turn this into a loose watercolor painting: soft washes, bleeding pigments, visible paper texture, gentle pastel tones." },
  { id: "cyberpunk", label: "Cyberpunk",
    prompt: "Turn this into a neon cyberpunk scene: glowing magenta and cyan lights, rain-slick reflections, futuristic dystopian mood." },
  { id: "claymation", label: "Claymation",
    prompt: "Turn this into stop-motion claymation: sculpted plasticine, thumbprint texture, slightly lumpy handmade charm." },
  { id: "x-ray", label: "X-Ray",
    prompt: "Turn this into an X-ray image: glowing translucent white structures on a black background, radiographic look." },
  { id: "cardboard", label: "Cardboard",
    prompt: "Turn this into a cardboard craft build: corrugated brown cardboard cut-outs, tape and glue, handmade DIY diorama." },
  { id: "knitted", label: "Knitted",
    prompt: "Turn this into a knitted wool sweater pattern: chunky yarn stitches, purl and knit texture, cozy fair-isle colors." },
  { id: "needle-felted", label: "Needle Felted",
    prompt: "Turn this into needle-felted wool sculpture: fuzzy matted fibers, soft rounded forms, handcrafted texture." },
  { id: "paper-diorama", label: "Paper Diorama",
    prompt: "Turn this into a layered paper-cut diorama: stacked cardstock layers, soft paper shadows, craft-paper colors." },
  { id: "sticker-book", label: "Sticker Book",
    prompt: "Turn this into glossy die-cut stickers: bold outlines, white borders, shiny vinyl sheen, sticker-book collage." },
  { id: "fisher-price", label: "Fisher-Price",
    prompt: "Turn this into a Fisher-Price toy set: chunky rounded plastic, primary colors, simple friendly toddler-toy shapes." },
  { id: "cheese", label: "Cheese",
    prompt: "Turn this into carved cheese: pale yellow cheese texture, little holes, waxy surface." },
  { id: "road-map", label: "Road Map",
    prompt: "Turn this into a printed road map: roads as colored lines, grid labels, folded-paper map texture, cartographic style." },
];
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test`
Expected: PASS (styles + sanity tests green).

- [ ] **Step 5: Commit**

```bash
git add app/javascript/styles.js test/javascript/styles.test.js
git commit -m "feat: add style library with prompts and defaults"
```

---

### Task 4: capture module + raw preview

Own the `MediaStream` (webcam or screen), and grab the current frame as a 704×704 JPEG data URI. Wire it into the controls controller so choosing a source and starting shows the **raw** captured feed in the output canvas — proving capture before any AI is involved.

**Files:**
- Create: `app/javascript/capture.js`
- Modify: `app/javascript/controllers/controls_controller.js`

**Interfaces:**
- Produces: `export function createCapture()` → object with:
  - `async start(kind)` — `kind` is `"webcam"` or `"screen"`; acquires the stream, resolves once the video has dimensions.
  - `stop()` — stops all tracks, clears the stream.
  - `grabFrame()` — returns a JPEG `data:` URI (704×704, quality 0.5) of the current frame, or `null` if inactive.
  - `get active()` — boolean.
- Consumes: nothing (browser `getUserMedia`/`getDisplayMedia`).

- [ ] **Step 1: Create the capture module**

Create `app/javascript/capture.js`:

```js
const SIZE = 704;
const QUALITY = 0.5;

export function createCapture() {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;

  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d");

  let stream = null;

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
  }

  function stop() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }

  // Center-crop the video to a square, then draw it at 704x704.
  function grabFrame() {
    if (!stream || !video.videoWidth) return null;
    const side = Math.min(video.videoWidth, video.videoHeight);
    const sx = (video.videoWidth - side) / 2;
    const sy = (video.videoHeight - side) / 2;
    ctx.drawImage(video, sx, sy, side, side, 0, 0, SIZE, SIZE);
    return canvas.toDataURL("image/jpeg", QUALITY);
  }

  return {
    start,
    stop,
    grabFrame,
    get active() { return stream !== null; },
  };
}
```

- [ ] **Step 2: Wire capture into the controls controller for a raw preview**

In `app/javascript/controllers/controls_controller.js`, replace the whole file with:

```js
import { Controller } from "@hotwired/stimulus";
import { createCapture } from "../capture";

export default class extends Controller {
  static targets = [
    "output", "source", "prompt", "styles", "status", "fps",
    "steps", "stepsValue", "feedback", "feedbackValue", "scheduleMu", "scheduleMuValue",
  ];

  connect() {
    this.capture = createCapture();
    this.previewTimer = null;
    this.setStatus("ready");
  }

  disconnect() {
    this.stop();
  }

  async start() {
    try {
      this.setStatus("requesting source…");
      await this.capture.start(this.sourceTarget.value);
      this.setStatus("previewing raw feed");
      this.startPreview();
    } catch (err) {
      this.setStatus(`error: ${err.message}`);
    }
  }

  stop() {
    if (this.previewTimer) cancelAnimationFrame(this.previewTimer);
    this.previewTimer = null;
    this.capture?.stop();
    this.setStatus("stopped");
  }

  // Temporary raw-feed preview (replaced by the AI render loop in Task 6).
  startPreview() {
    const ctx = this.outputTarget.getContext("2d");
    const tick = () => {
      const uri = this.capture.grabFrame();
      if (uri) {
        const img = new Image();
        img.onload = () => ctx.drawImage(img, 0, 0, 704, 704);
        img.src = uri;
      }
      this.previewTimer = requestAnimationFrame(tick);
    };
    tick();
  }

  updateSliderLabel(event) {
    const key = event.target.dataset.controlsTarget;
    this[`${key}ValueTarget`].textContent = event.target.value;
  }

  setStatus(text) {
    this.statusTarget.textContent = text;
  }
}
```

- [ ] **Step 3: Verify raw capture (driven)**

With `bin/dev` running, open `http://localhost:3000`.
- Select "Webcam", click **Start AI**, approve the camera prompt → your webcam appears (center-cropped square) in the output canvas, status reads "previewing raw feed".
- Click **Stop AI** → feed freezes/stops, status reads "stopped".
- Select "Screen share", click **Start AI**, pick a window/tab → that surface appears in the canvas.

- [ ] **Step 4: Commit**

```bash
git add app/javascript/capture.js app/javascript/controllers/controls_controller.js
git commit -m "feat: add capture module with webcam/screen raw preview"
```

---

### Task 5: falClient module + round-trip proof

Wrap `@fal-ai/client`'s realtime connection to the model, going through our `/fal/proxy`. Prove the entire path (capture → fal → back) with a single-shot console helper before building the continuous loop.

**Prerequisite:** the fal key is already stored in Rails credentials as top-level `FAL_API` (done). No further setup needed for local dev; the proxy reads it server-side.

**Files:**
- Create: `app/javascript/fal_client.js`
- Modify: `app/javascript/controllers/controls_controller.js`

**Interfaces:**
- Produces:
  - `export function createFalClient({ onResult, onError })` → object with `send(dataUri, params)` and `close()`. On each returned frame it calls `onResult(dataUri)` where `dataUri` is a drawable image `data:` URI.
  - `export function imageToDataUri(image)` → converts a fal result image (either `{ url }` or `{ content, content_type }`) into a `data:` URI string.
- Consumes: `createCapture()` from Task 4; the proxy route `/fal/proxy` from Task 1.

- [ ] **Step 1: Create the falClient module**

Create `app/javascript/fal_client.js`:

```js
import { fal } from "@fal-ai/client";

const MODEL_ID = "fal-ai/flux-2/klein/realtime";

fal.config({ proxyUrl: "/fal/proxy" });

// A fal realtime result image may arrive as a hosted URL or as raw base64 content.
export function imageToDataUri(image) {
  if (!image) return null;
  if (image.url) return image.url;
  if (image.content) {
    const type = image.content_type || "image/jpeg";
    return `data:${type};base64,${image.content}`;
  }
  return null;
}

export function createFalClient({ onResult, onError }) {
  const connection = fal.realtime.connect(MODEL_ID, {
    onResult: (result) => {
      const uri = imageToDataUri(result?.images?.[0]);
      if (uri) onResult(uri);
    },
    onError: (error) => onError?.(error),
  });

  return {
    send(dataUri, params) {
      connection.send({ image_url: dataUri, image_size: "square", seed: 35, ...params });
    },
    close() {
      connection.close?.();
    },
  };
}
```

- [ ] **Step 2: Add a single-shot proof helper to the controls controller**

In `app/javascript/controllers/controls_controller.js`, add the import at the top:

```js
import { createFalClient } from "../fal_client";
```

Then, inside the `connect()` method, after `this.setStatus("ready");`, append a dev-only console hook:

```js
    // Dev proof: run `window.feltTestFal()` in the console after starting a source.
    window.feltTestFal = () => this.testFal();
```

And add this method to the class:

```js
  // One-shot: grab a frame, send it once, draw whatever fal returns.
  testFal() {
    const uri = this.capture.grabFrame();
    if (!uri) { this.setStatus("no frame — start a source first"); return; }
    const ctx = this.outputTarget.getContext("2d");
    const client = createFalClient({
      onResult: (resultUri) => {
        const img = new Image();
        img.onload = () => { ctx.drawImage(img, 0, 0, 704, 704); this.setStatus("fal round-trip OK"); };
        img.src = resultUri;
        client.close();
      },
      onError: (err) => this.setStatus(`fal error: ${err?.message || err}`),
    });
    this.setStatus("sent one frame to fal…");
    client.send(uri, { prompt: "Turn this into a watercolor painting", num_inference_steps: 3 });
  }
```

- [ ] **Step 3: Verify the fal round-trip (driven)**

With `bin/dev` running (the fal key is already in credentials), open `http://localhost:3000`.
1. Select "Webcam", click **Start AI** (raw preview shows).
2. Open the browser console and run: `window.feltTestFal()`.
3. Expected: within ~1–2s the canvas replaces the raw frame with a **watercolor-styled** version and status reads "fal round-trip OK". This proves proxy auth + realtime WebSocket + result decoding all work end to end.

If the result image shape differs from what `imageToDataUri` assumes, inspect the `result` object logged from fal and adjust `imageToDataUri` — this is the one place the real API shape must be confirmed.

- [ ] **Step 4: Commit**

```bash
git add app/javascript/fal_client.js app/javascript/controllers/controls_controller.js
git commit -m "feat: add fal realtime client with single-shot round-trip proof"
```

---

### Task 6: renderLoop module + Start/Stop wiring

Replace the raw preview and the single-shot proof with a continuous render loop that sends frames to fal, guarded so a new frame is never sent while a previous one is still in flight (backpressure), and measures fps. The in-flight guard is unit-tested.

**Files:**
- Create: `app/javascript/render_loop.js`
- Create: `test/javascript/render_loop.test.js`
- Modify: `app/javascript/controllers/controls_controller.js`

**Interfaces:**
- Produces: `export function createRenderLoop({ grabFrame, send, drawResult, getParams, onFps, targetFps = 8 })` → object with:
  - `start()` / `stop()`
  - `tick()` — one loop iteration: if not in-flight and `grabFrame()` returns a frame, calls `send(frame, getParams())` and marks in-flight. (Called by the internal timer; exposed for unit tests.)
  - `notifyResult(dataUri)` — clears in-flight, calls `drawResult(dataUri)`, updates fps.
  - `get inFlight()`
- Consumes: `createCapture()` (`grabFrame`) and `createFalClient()` (`send`, plus its `onResult` is wired to `notifyResult`) from Tasks 4–5.

- [ ] **Step 1: Write the failing test for the in-flight guard**

Create `test/javascript/render_loop.test.js`:

```js
import { describe, expect, test, vi } from "vitest";
import { createRenderLoop } from "../../app/javascript/render_loop.js";

function makeLoop() {
  const send = vi.fn();
  const drawResult = vi.fn();
  const loop = createRenderLoop({
    grabFrame: () => "data:image/jpeg;base64,FRAME",
    send,
    drawResult,
    getParams: () => ({ prompt: "x", num_inference_steps: 3 }),
    onFps: () => {},
  });
  return { loop, send, drawResult };
}

describe("createRenderLoop in-flight guard", () => {
  test("sends on the first tick", () => {
    const { loop, send } = makeLoop();
    loop.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("data:image/jpeg;base64,FRAME", { prompt: "x", num_inference_steps: 3 });
    expect(loop.inFlight).toBe(true);
  });

  test("does not send again while a frame is in flight", () => {
    const { loop, send } = makeLoop();
    loop.tick();
    loop.tick();
    loop.tick();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("sends again after a result clears the in-flight flag", () => {
    const { loop, send, drawResult } = makeLoop();
    loop.tick();
    loop.notifyResult("data:image/jpeg;base64,RESULT");
    expect(drawResult).toHaveBeenCalledWith("data:image/jpeg;base64,RESULT");
    expect(loop.inFlight).toBe(false);
    loop.tick();
    expect(send).toHaveBeenCalledTimes(2);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test`
Expected: FAIL — cannot resolve `render_loop.js`.

- [ ] **Step 3: Implement the render loop**

Create `app/javascript/render_loop.js`:

```js
export function createRenderLoop({ grabFrame, send, drawResult, getParams, onFps, targetFps = 8 }) {
  let running = false;
  let inFlight = false;
  let timer = null;
  let resultTimes = [];

  function tick() {
    if (inFlight) return;
    const frame = grabFrame();
    if (!frame) return;
    inFlight = true;
    send(frame, getParams());
  }

  function notifyResult(dataUri) {
    inFlight = false;
    drawResult(dataUri);
    recordFps();
  }

  function recordFps() {
    const now = performance.now();
    resultTimes.push(now);
    resultTimes = resultTimes.filter((t) => now - t <= 1000);
    onFps?.(resultTimes.length);
  }

  function start() {
    if (running) return;
    running = true;
    inFlight = false;
    const interval = 1000 / targetFps;
    timer = setInterval(tick, interval);
  }

  function stop() {
    running = false;
    if (timer) clearInterval(timer);
    timer = null;
    inFlight = false;
  }

  return { start, stop, tick, notifyResult, get inFlight() { return inFlight; } };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test`
Expected: PASS (render_loop + styles + sanity green).

- [ ] **Step 5: Wire the loop into the controls controller**

In `app/javascript/controllers/controls_controller.js`, replace the whole file with:

```js
import { Controller } from "@hotwired/stimulus";
import { createCapture } from "../capture";
import { createFalClient } from "../fal_client";
import { createRenderLoop } from "../render_loop";

export default class extends Controller {
  static targets = [
    "output", "source", "prompt", "styles", "status", "fps",
    "steps", "stepsValue", "feedback", "feedbackValue", "scheduleMu", "scheduleMuValue",
  ];

  connect() {
    this.capture = createCapture();
    this.ctx = this.outputTarget.getContext("2d");
    this.setStatus("ready");
  }

  disconnect() {
    this.stop();
  }

  async start() {
    try {
      this.setStatus("requesting source…");
      await this.capture.start(this.sourceTarget.value);

      this.falClient = createFalClient({
        onResult: (uri) => this.loop.notifyResult(uri),
        onError: (err) => this.setStatus(`fal error: ${err?.message || err}`),
      });

      this.loop = createRenderLoop({
        grabFrame: () => this.capture.grabFrame(),
        send: (frame, params) => this.falClient.send(frame, params),
        drawResult: (uri) => this.drawResult(uri),
        getParams: () => this.params(),
        onFps: (n) => { this.fpsTarget.textContent = String(n); },
      });

      this.loop.start();
      this.setStatus("running");
    } catch (err) {
      this.setStatus(`error: ${err.message}`);
    }
  }

  stop() {
    this.loop?.stop();
    this.falClient?.close();
    this.capture?.stop();
    this.fpsTarget.textContent = "0";
    this.setStatus("stopped");
  }

  drawResult(uri) {
    const img = new Image();
    img.onload = () => this.ctx.drawImage(img, 0, 0, 704, 704);
    img.src = uri;
  }

  params() {
    return {
      prompt: this.promptTarget.value || "Turn this into a watercolor painting",
      num_inference_steps: Number(this.stepsTarget.value),
      output_feedback_strength: Number(this.feedbackTarget.value),
      schedule_mu: Number(this.scheduleMuTarget.value),
    };
  }

  updateSliderLabel(event) {
    const key = event.target.dataset.controlsTarget;
    this[`${key}ValueTarget`].textContent = event.target.value;
  }

  setStatus(text) {
    this.statusTarget.textContent = text;
  }
}
```

- [ ] **Step 6: Verify the continuous loop (driven)**

With `bin/dev` running, open `http://localhost:3000`.
- Type a prompt (e.g. "Turn this into an oil painting"), select "Webcam", click **Start AI**.
- Expected: the canvas shows a **continuously restyled** live feed, the fps counter climbs above 0, status reads "running". Dragging Steps/Feedback/Schedule Mu changes the look on subsequent frames.
- Click **Stop AI** → loop halts, fps resets to 0, status "stopped".

- [ ] **Step 7: Commit**

```bash
git add app/javascript/render_loop.js test/javascript/render_loop.test.js app/javascript/controllers/controls_controller.js
git commit -m "feat: add guarded render loop and wire continuous AI restyling"
```

---

### Task 7: style-button grid (full controls)

Render the style library as a button grid; clicking a style fills the prompt and applies its slider defaults. This completes v1.

**Files:**
- Modify: `app/javascript/controllers/controls_controller.js`

**Interfaces:**
- Consumes: `STYLES` from Task 3; the `styles`, `prompt`, `steps`, `feedback`, `scheduleMu` targets and `updateSliderLabel` from earlier tasks.
- Produces: nothing downstream (final task).

- [ ] **Step 1: Render style buttons and handle selection**

In `app/javascript/controllers/controls_controller.js`:

Add the import at the top:

```js
import { STYLES } from "../styles";
```

At the end of `connect()`, add:

```js
    this.renderStyleButtons();
```

Add these two methods to the class:

```js
  renderStyleButtons() {
    this.stylesTarget.innerHTML = "";
    for (const style of STYLES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = style.label;
      btn.className =
        "rounded-md border border-neutral-700 px-2 py-2 text-xs hover:bg-neutral-800";
      btn.addEventListener("click", () => this.applyStyle(style));
      this.stylesTarget.appendChild(btn);
    }
  }

  applyStyle(style) {
    this.promptTarget.value = style.prompt;
    const d = style.defaults ?? {};
    for (const [key, value] of Object.entries(d)) {
      if (!this[`${key}Target`]) continue;
      this[`${key}Target`].value = value;
      this[`${key}ValueTarget`].textContent = String(value);
    }
  }
```

- [ ] **Step 2: Verify the full flow (driven)**

With `bin/dev` running, open `http://localhost:3000`.
- The style grid now shows all buttons (Felt Craft, Play-Doh, Oil Painting, …).
- Select "Screen share", click **Start AI**, pick a browser tab showing any website UI.
- Click **Felt Craft** → the prompt fills with the felt prompt, Feedback jumps to 0.9, and within a couple of frames the shared UI renders as stitched wool felt (matching the reference screenshots).
- Click other styles → the live restyle changes accordingly.

- [ ] **Step 3: Run the full test suite**

Run: `bin/rails test` and `npm test`
Expected: both green.

- [ ] **Step 4: Commit**

```bash
git add app/javascript/controllers/controls_controller.js
git commit -m "feat: render style-button grid and apply style presets"
```

---

## Self-Review Notes

- **Spec coverage:** proxy (Task 1) · capture webcam+screen (Task 4) · realtime stream + result display (Tasks 5–6) · style grid backed by prompts+defaults (Tasks 3, 7) · prompt/steps/feedback/schedule-mu controls mapped to fal inputs (Tasks 2, 6) · key stays server-side (Task 1). Non-goals (split-screen, snapshot, persistence, extension) intentionally excluded.
- **Type consistency:** `createCapture().grabFrame()`, `createFalClient({onResult,onError}).send(dataUri, params)`, `createRenderLoop({grabFrame, send, drawResult, getParams, onFps}).{start,stop,tick,notifyResult,inFlight}` are used identically wherever referenced.
- **Known real-API risk:** the exact shape of a fal realtime result image is confirmed at Task 5 Step 3; `imageToDataUri` handles both `url` and base64 `content` forms, with an explicit instruction to adjust if neither matches.
