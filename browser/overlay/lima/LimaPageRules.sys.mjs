/* What about:lima pages may ask the runtime for, beyond LimaParent's
 * namespace allowlist. Pure, so node tests cover it.
 *
 * - A page never names a file for the runtime to read or write: Notebook
 *   sync's files and code go through Settings (noteHistory, which uses the
 *   Downloads folder or a picker), a picture from this Mac through a picker
 *   LimaParent shows (or the file input), and apps open from Lima Search.
 * - Screenshots from a page are the region you drag, never a whole display.
 * - Which page is asking comes from the address it was loaded with, never
 *   one it changed to with history.replaceState (LimaParent.#loadedSpec). */

/** Runtime methods no Lima page may call (Lima's own chrome still can). */
export const PAGE_REFUSED = new Set([
  "system.openApp",
  "notes.sync.code", "notes.sync.export", "notes.sync.import", "notes.sync.enable", "notes.sync.disable",
  "notes.sync.push", "notes.sync.pull", "notes.sync.ack", "notes.sync.adopt", "notes.sync.compact",
  "capture.put", "notes.attachment.capturePDF",
]);

export const isWebAddress = source => /^https?:\/\//i.test(String(source ?? "").trim());

/** Why a page may not make this call, or null. */
export function pageRefusal(method, params) {
  if (PAGE_REFUSED.has(method)) return `${method} is not available to Lima pages`;
  if (method === "capture.take" && (params?.mode ?? "region") !== "region") return "Lima pages can capture only an area you choose.";
  return null;
}

/** For defineESModuleGetters. */
export const LimaPageRules = { PAGE_REFUSED, isWebAddress, pageRefusal };
