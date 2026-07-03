import { createCapture } from "../app/javascript/capture.js";
import { createFalClient } from "../app/javascript/fal_client.js";
import { createRenderLoop } from "../app/javascript/render_loop.js";
import { STYLES } from "../app/javascript/styles.js";
import { createFilterStore } from "./filter_store.js";
import { createKeyStore } from "./key_store.js";
import { createPanelApp } from "./panel_app.js";

document.addEventListener("DOMContentLoaded", () => {
  let app;

  const keyStore = createKeyStore();
  const filterStore = createFilterStore();
  const capture = createCapture({
    onEnded: () => app.handleSourceEnded(),
  });

  // Styled frames are broadcast off this page entirely — the stage window
  // (viewer.html + stage.js) listens on the same channel and draws them big.
  const channel = new BroadcastChannel("felt-stream");

  app = createPanelApp({
    document,
    keyStore,
    capture,
    makeFalClient: createFalClient,
    makeRenderLoop: createRenderLoop,
    styles: STYLES,
    filterStore,
    publishFrame: (uri) => channel.postMessage(uri),
  });

  app.boot();
});
