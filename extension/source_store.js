const STORAGE_KEY = "source";

// Thin async wrapper around chrome.storage.local so it can be unit-tested
// with a fake `storage` implementation.
export function createSourceStore(storage = chrome.storage.local) {
  async function getSource() {
    const result = await storage.get(STORAGE_KEY);
    return result?.[STORAGE_KEY] ?? "screen";
  }

  async function setSource(v) {
    await storage.set({ [STORAGE_KEY]: v });
  }

  return { getSource, setSource };
}
