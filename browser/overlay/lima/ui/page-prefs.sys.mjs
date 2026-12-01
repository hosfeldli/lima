/* Settings and unsent text that Lima's pages keep. Firefox gives about: pages
 * no storage of their own, so the runtime keeps these, encrypted, and each
 * page works from a copy in memory. Pure (no Gecko APIs), so `browser/tests`
 * runs it in Node. */
const SAVE_MS = 150;

export function createPagePrefs({ setTimer = (run, ms) => setTimeout(run, ms), clearTimer = id => clearTimeout(id) } = {}) {
  const values = new Map();
  /** Changed here and not saved yet: newer than anything loaded. */
  const unsaved = new Set();
  let backend = null;
  let timer = 0;
  // One save at a time, so an older value never lands after a newer one.
  let saving = Promise.resolve();

  const flush = () => {
    clearTimer(timer);
    timer = 0;
    if (!backend) return saving;
    for (const key of [...unsaved]) {
      const value = values.get(key);
      saving = saving.then(async () => {
        try { await backend.save(key, value); } catch { return; /* kept here, and tried with the next change */ }
        // Changed again while this was saving: that value still has to go.
        if (values.get(key) === value) unsaved.delete(key);
      });
    }
    return saving;
  };

  return {
    get(key, fallback) { return values.get(key) ?? fallback; },
    set(key, value) {
      const text = String(value);
      if (values.get(key) === text) return;
      values.set(key, text);
      unsaved.add(key);
      clearTimer(timer);
      timer = setTimer(flush, SAVE_MS);
    },
    flush,
    /** Loads what's saved. After `limit` the page opens without waiting any
     * longer. What you've changed here meanwhile always wins. */
    async load(next, { limit = 800 } = {}) {
      backend = next;
      let expired = 0;
      const loaded = Promise.resolve().then(() => backend.load()).then(saved => {
        for (const [key, value] of Object.entries(saved ?? {})) {
          if (!unsaved.has(key) && typeof value === "string") values.set(key, value);
        }
      }).catch(() => {});
      await Promise.race([loaded, new Promise(resolve => { expired = setTimer(resolve, limit); })]);
      clearTimer(expired);
      if (unsaved.size) flush();
    },
    /** Another page saved this one. Unsaved changes here are kept. */
    update(key, value) {
      if (unsaved.has(key)) return;
      if (typeof value === "string") values.set(key, value); else values.delete(key);
    },
  };
}

export const pagePrefs = createPagePrefs();

/** The same settings under the names localStorage would have used. */
const keyFor = name => name.replace(/^lima\./, "");
export const pageStorage = {
  getItem(name) { return pagePrefs.get(keyFor(name)) ?? null; },
  setItem(name, value) { pagePrefs.set(keyFor(name), value); },
};
