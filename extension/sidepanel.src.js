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

  app = createPanelApp({
    document,
    keyStore,
    capture,
    makeFalClient: createFalClient,
    makeRenderLoop: createRenderLoop,
    styles: STYLES,
    filterStore,
  });

  app.boot();
});
