/* One set of tab-row states. A row shows at most one 12 px badge, chosen
 * in this order (the first that applies wins):
 *
 *   call      the page is using your camera, microphone or screen
 *   playing   the page is playing sound (Firefox's own mute button, restyled)
 *   loading   the page is loading (the thin ring around its icon)
 *   snoozed   it just came back from snooze, until you look at it
 *   unloaded  no badge: the row dims
 *
 * No row carries an AI-looking mark (decided 2026-12-08): what an app
 * connected over MCP looked at is in Settings → Integrations activity, and
 * what on-device learning noticed is in What Lima learned, not on the tab.
 *
 * Pure, so Node tests it; LimaTabStates applies it to Zen's rows. */

export const ROW_STATES = Object.freeze(["call", "playing", "loading", "snoozed", "unloaded"]);
/** States drawn as a badge at the end of the row (loading is the icon's
 * ring, playing is Firefox's mute button, unloaded only dims). */
export const BADGE_STATES = Object.freeze(["call", "snoozed"]);

/** The one state a row shows, or null. */
export function rowState({ sharing = false, playing = false, busy = false, woke = false, unloaded = false } = {}) {
  if (sharing) return "call";
  if (playing) return "playing";
  if (busy) return "loading";
  if (woke) return "snoozed";
  if (unloaded) return "unloaded";
  return null;
}

/** What VoiceOver hears for a state. */
export function stateLabel(state) {
  return { call: "In a call", playing: "Playing sound", loading: "Loading", snoozed: "Back from snooze",
    unloaded: "Unloaded" }[state] ?? "";
}
