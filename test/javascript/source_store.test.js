import { describe, expect, test } from "vitest";
import { createSourceStore } from "../../extension/source_store.js";

function makeFakeStorage(initial = {}) {
  let data = { ...initial };
  return {
    async get(key) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(obj) {
      data = { ...data, ...obj };
    },
  };
}

describe("createSourceStore", () => {
  test("getSource returns \"screen\" when nothing is saved", async () => {
    const store = createSourceStore(makeFakeStorage());
    expect(await store.getSource()).toBe("screen");
  });

  test("setSource then getSource round-trips the value", async () => {
    const storage = makeFakeStorage();
    const store = createSourceStore(storage);
    await store.setSource("webcam");
    expect(await store.getSource()).toBe("webcam");
  });

  test("reads a pre-existing source from storage", async () => {
    const storage = makeFakeStorage({ source: "webcam" });
    const store = createSourceStore(storage);
    expect(await store.getSource()).toBe("webcam");
  });
});
