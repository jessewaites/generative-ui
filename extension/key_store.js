const STORAGE_KEY = "falKey";

// Thin async wrapper around chrome.storage.local so it can be unit-tested
// with a fake `storage` implementation.
export function createKeyStore(storage = chrome.storage.local) {
  async function getKey() {
    const result = await storage.get(STORAGE_KEY);
    return result?.[STORAGE_KEY] ?? "";
  }

  async function setKey(key) {
    await storage.set({ [STORAGE_KEY]: key });
  }

  return { getKey, setKey };
}
