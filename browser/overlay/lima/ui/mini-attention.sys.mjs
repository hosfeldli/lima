/* How Mini Lima gets your attention when a page arrives, without taking
 * it from someone who's working in another app.
 *
 * Mini Lima opens because you asked (a link you clicked in another app, its
 * shortcut, ⌘K), so it comes to the front with the keyboard on it. It's a
 * panel on every Space that may sit over a full-screen app
 * (LimaMiniPanel), so a link from an app in full screen or on another
 * Space shows Mini Lima right there, over that app, instead of on the
 * desktop Lima's other windows are on. Lima makes itself the active app
 * (asking twice if macOS hands focus back to the app you clicked in). Only
 * if Mini Lima still isn't on screen in front of you does Lima bounce its
 * Dock icon once and post a notification, "Opened in Mini Lima", that
 * brings it forward; it never silently vanishes. Inside it, a page that
 * joins the open ones gets a pill in the pages row, which flashes. Pure, so it's
 * tested in Node. */

/** What to do a moment after a page arrives:
 *  "front"  Mini Lima has the keyboard: nothing more.
 *  "raise"  Lima is in front but another of its windows is on top: bring
 *           Mini Lima forward.
 *  "shown"  Another app has the keyboard, but Mini Lima is on screen in
 *           front of you (over it): nothing more.
 *  "bounce" Mini Lima isn't on screen where you are: bounce the Dock icon
 *           once and post "Opened in Mini Lima".
 * `onScreen` is whether the window is visible on the Space you're looking
 * at (null when that can't be known: then Lima in front is enough). */
export function arrivalCue({ appActive = false, miniActive = false, onScreen = null } = {}) {
  if (miniActive) return "front";
  if (appActive) return "raise";
  return onScreen === true ? "shown" : "bounce";
}

/** The notification posted when Mini Lima couldn't come forward. */
export function arrivalNotice({ title = "", app = "" } = {}) {
  const page = String(title ?? "").trim().slice(0, 80);
  const from = String(app ?? "").trim();
  return {
    title: "Opened in Mini Lima",
    text: [page || "A page", from ? `from ${from}` : ""].filter(Boolean).join(" ") + ". Click to see it.",
  };
}

/** The note for a page that arrived while you weren't looking, shown when
 * you switch to Lima: where it came from. */
export function arrivalHint({ app = "", joined = false } = {}) {
  const from = String(app ?? "").trim();
  if (joined) return from ? `New page from ${from}` : "New page";
  return from ? `From ${from}` : "";
}
