/* One set of tab-row states. A row shows at most one 12 px badge, chosen
 * in this order (the first that applies wins):
 *
 *   call      the page is using your camera, microphone or screen
 *   playing   the page is playing sound (Firefox's own mute button, restyled)
 *   loading   the page is loading (the thin ring around its icon)
 *   snoozed   it just came back from snooze, until you look at it
 *   learned   Lima learned you come back to it (on-device learning, when on)
 *   unloaded  no badge: the row dims
 *
 * Pure, so Node tests it; LimaTabStates applies it to Zen's rows. */

export const ROW_STATES = Object.freeze(["call", "playing", "loading", "snoozed", "learned", "unloaded"]);
/** States drawn as a badge at the end of the row (loading is the icon's
 * ring, playing is Firefox's mute button, unloaded only dims). */
export const BADGE_STATES = Object.freeze(["call", "snoozed", "learned"]);
/** How sure on-device learning must be that you come back to a page. */
export const LEARNED_SCORE = 0.6;

/** The one state a row shows, or null. */
export function rowState({ sharing = false, playing = false, busy = false, woke = false, revisit = 0, unloaded = false } = {}) {
  if (sharing) return "call";
  if (playing) return "playing";
  if (busy) return "loading";
  if (woke) return "snoozed";
  if (revisit >= LEARNED_SCORE) return "learned";
  if (unloaded) return "unloaded";
  return null;
}

/** What VoiceOver hears for a state. */
export function stateLabel(state) {
  return { call: "In a call", playing: "Playing sound", loading: "Loading", snoozed: "Back from snooze",
    learned: "One you come back to", unloaded: "Unloaded" }[state] ?? "";
}
