/* The last-seen picture of each tab (LimaTabPreview): which pages may have
 * one, and the small capped cache that holds them. Pure, so node tests it.
 *
 * A picture is kept only for a web page in a normal window, outside the
 * vault and excluded or throwaway containers, on no excluded site, and not
 * for a sensitive page (sign-in, bank, mail, health; ui/rewind-privacy):
 * the same pages Browsing Rewind and LimaReadIndex skip. The cache holds at
 * most `max` pictures and `budget` bytes, dropping the least recently seen. */

/** About 10 KB a picture, so the budget holds a few hundred tabs. */
export const PREVIEW_BUDGET = 8 * 1024 * 1024;
export const PREVIEW_MAX = 400;

/**
 * Whether a tab showing `url` may keep a picture. `reason` is what
 * LimaRecall's featuresFor says about the page (private, address, vault,
 * container, site, sensitive; nothing for an ordinary page); `sensitive`
 * and `excluded` are Rewind's own picture rules for the address.
 */
export function previewAllowed({ url = "", reason = null, sensitive = false, excluded = false } = {}) {
  if (!/^https?:\/\//i.test(String(url))) return false;
  if (reason) return false;
  return !sensitive && !excluded;
}

/** A data URL's size in bytes, near enough (two bytes a character). */
export const pictureBytes = data => String(data ?? "").length * 2;

/** An insertion-ordered map from a key (a tab) to { url, data, at }, kept
 * under `max` entries and `budget` bytes: reading or replacing an entry
 * makes it the newest; the oldest go first. */
export class PictureCache {
  constructor({ budget = PREVIEW_BUDGET, max = PREVIEW_MAX } = {}) {
    this.budget = budget;
    this.max = max;
    this.entries = new Map();
    this.bytes = 0;
  }

  get size() { return this.entries.size; }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  /** Keeps `entry` for `key`. A picture larger than the whole budget isn't kept. */
  set(key, { url, data, at = Date.now() }) {
    this.delete(key);
    const bytes = pictureBytes(data);
    if (!data || bytes > this.budget) return false;
    this.entries.set(key, { url, data, at, bytes });
    this.bytes += bytes;
    while (this.entries.size > this.max || this.bytes > this.budget) {
      const [oldest] = this.entries.keys();
      this.delete(oldest);
    }
    return true;
  }

  delete(key) {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.entries.delete(key);
    this.bytes -= entry.bytes;
    return true;
  }

  /** Drops every entry `matches(entry)` says to, or all of them. */
  forget(matches = () => true) {
    for (const [key, entry] of [...this.entries]) if (matches(entry)) this.delete(key);
  }
}
