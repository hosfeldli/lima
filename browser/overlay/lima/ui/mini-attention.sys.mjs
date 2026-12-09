/* How Mini Lima gets your attention when a page arrives, without taking
 * it from someone who's working in another app.
 *
 * Mini Lima opens because you asked (a link you clicked in another app, its
 * shortcut, ⌘K), so it comes to the front with the keyboard on it: for a
 * link from another app, Lima makes itself the active app (LimaMini
 * activateLima), asking twice if macOS hands focus back to the app you
 * clicked in. Only if macOS still keeps another app in front does Lima
 * bounce its Dock icon once instead, and Mini Lima comes forward the moment
 * you switch to Lima. Inside it, a page that joins one already open gets a brief accent
 * ring on its tab and a short note saying where it came from. Pure, so it's
 * tested in Node. */

/** What to do a moment after a page arrives, from where focus is:
 *  "front"  Mini Lima has it: nothing more.
 *  "raise"  Lima is in front but another of its windows is on top: bring
 *           Mini Lima forward.
 *  "bounce" Another app is in front: bounce the Dock icon once and wait. */
export function arrivalCue({ appActive = false, miniActive = false } = {}) {
  if (miniActive) return "front";
  return appActive ? "raise" : "bounce";
}

/** The note at the bottom for a page that arrived: where it came from, and
 * the shortcuts the first time. */
export function arrivalHint({ app = "", joined = false, first = false } = {}) {
  const from = String(app ?? "").trim();
  if (joined) return from ? `New page from ${from}` : "New page";
  const keys = "Esc closes · ⌘O opens in Lima";
  if (!first) return from ? `From ${from}` : "";
  return from ? `From ${from} · ${keys}` : keys;
}
