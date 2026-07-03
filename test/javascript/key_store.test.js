import { describe, expect, test } from "vitest";
import { createKeyStore } from "../../extension/key_store.js";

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

describe("createKeyStore", () => {
  test("getKey returns an empty string when nothing is saved", async () => {
    const store = createKeyStore(makeFakeStorage());
    expect(await store.getKey()).toBe("");
  });

  test("setKey then getKey round-trips the value", async () => {
    const storage = makeFakeStorage();
    const store = createKeyStore(storage);
    await store.setKey("sk-123");
    expect(await store.getKey()).toBe("sk-123");
  });

  test("reads a pre-existing key from storage", async () => {
    const storage = makeFakeStorage({ falKey: "sk-existing" });
    const store = createKeyStore(storage);
    expect(await store.getKey()).toBe("sk-existing");
  });
});
