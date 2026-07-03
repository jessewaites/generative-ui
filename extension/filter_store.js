const STORAGE_KEY = "customFilters";

// Thin async wrapper around chrome.storage.local for user-created filters, so
// it can be unit-tested with a fake `storage` implementation (mirrors
// key_store.js).
export function createFilterStore(storage = chrome.storage.local) {
  async function getFilters() {
    const result = await storage.get(STORAGE_KEY);
    return result?.[STORAGE_KEY] ?? [];
  }

  // Derive an id from the label + current filter count rather than
  // Date.now()/Math.random, so ids are deterministic and easy to test. Falls
  // back to bumping the suffix on the rare collision (e.g. two filters with
  // the same label saved back-to-back).
  function nextId(filters, label) {
    const slug = String(label || "filter")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "") || "filter";
    const existingIds = new Set(filters.map((f) => f.id));
    let suffix = filters.length;
    let candidate = `${slug}-${suffix}`;
    while (existingIds.has(candidate)) {
      suffix += 1;
      candidate = `${slug}-${suffix}`;
    }
    return candidate;
  }

  async function addFilter({ label, prompt }) {
    const filters = await getFilters();
    const id = nextId(filters, label);
    const filter = { id, label, prompt };
    const next = [...filters, filter];
    await storage.set({ [STORAGE_KEY]: next });
    return filter;
  }

  async function removeFilter(id) {
    const filters = await getFilters();
    const next = filters.filter((f) => f.id !== id);
    await storage.set({ [STORAGE_KEY]: next });
  }

  return { getFilters, addFilter, removeFilter };
}
