import { describe, expect, test } from "vitest";
import { createFilterStore } from "../../extension/filter_store.js";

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

describe("createFilterStore", () => {
  test("getFilters returns an empty array when nothing is saved", async () => {
    const store = createFilterStore(makeFakeStorage());
    expect(await store.getFilters()).toEqual([]);
  });

  test("addFilter then getFilters round-trips the value", async () => {
    const storage = makeFakeStorage();
    const store = createFilterStore(storage);
    const added = await store.addFilter({ label: "Sketchy", prompt: "pencil sketch style" });

    expect(added.label).toBe("Sketchy");
    expect(added.prompt).toBe("pencil sketch style");
    expect(typeof added.id).toBe("string");
    expect(added.id.length).toBeGreaterThan(0);

    const filters = await store.getFilters();
    expect(filters).toEqual([added]);
  });

  test("addFilter assigns unique ids across multiple additions, including duplicate labels", async () => {
    const store = createFilterStore(makeFakeStorage());
    const a = await store.addFilter({ label: "Neon", prompt: "neon glow" });
    const b = await store.addFilter({ label: "Neon", prompt: "neon glow v2" });
    const c = await store.addFilter({ label: "Retro", prompt: "retro film grain" });

    const ids = [a.id, b.id, c.id];
    expect(new Set(ids).size).toBe(3);
  });

  test("removeFilter deletes the matching filter and leaves the rest", async () => {
    const store = createFilterStore(makeFakeStorage());
    const a = await store.addFilter({ label: "Neon", prompt: "neon glow" });
    const b = await store.addFilter({ label: "Retro", prompt: "retro film grain" });

    await store.removeFilter(a.id);

    const filters = await store.getFilters();
    expect(filters).toEqual([b]);
  });

  test("reads pre-existing custom filters from storage", async () => {
    const preset = [{ id: "custom-0", label: "Old", prompt: "old prompt" }];
    const storage = makeFakeStorage({ customFilters: preset });
    const store = createFilterStore(storage);
    expect(await store.getFilters()).toEqual(preset);
  });
});
