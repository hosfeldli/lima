/* The music player's offer to follow the real beat (LimaMusicNotes).
 *
 * Without listening, the notes follow the song's tempo. Listening needs
 * macOS's System Audio Recording permission, so the player itself offers
 * it in a slim row above the bar while notes fly: one click on Allow
 * turns listening on and brings up macOS's prompt, which names Lima; ×
 * says no for good (the sound popover turns it back on). If macOS says no,
 * or its prompt was dismissed, the row says where to allow Lima instead.
 * Once Lima hears the music the row goes away. Pure, so it's tested in
 * Node. */

const DETAIL = "Lima listens to how loud your Mac's sound is, from any app, so the notes land on the beat and change with each part of the song. Nothing is recorded or kept.";

/**
 * What the row shows, or null for no row.
 * @param running whether the notes are flying (something plays, the player shows)
 * @param choice the listen pref: "ask" (not chosen), "on" or "off"
 * @param access macOS's answer: "granted", "denied", "unknown" or null (not known yet)
 * @param asked whether Lima asked macOS this session
 * @param asking whether macOS's prompt is up now
 * @param hearing whether Lima hears the music now
 */
export function offerFor({ running = false, choice = "ask", access = null, asked = false, asking = false, hearing = false } = {}) {
  if (!running || choice === "off" || hearing) return null;
  if (choice !== "on") return { kind: "ask", text: "Follow the real beat?", action: "Allow", detail: `${DETAIL} macOS asks once.` };
  if (asking) return { kind: "waiting", text: "Choose Allow in macOS", action: null, detail: DETAIL };
  if (access === "denied" || (access === "unknown" && asked)) {
    return { kind: "settings", text: "Allow Lima in macOS", action: "Settings",
      detail: `${DETAIL} Turn on Lima in System Settings → Privacy & Security → Screen & System Audio Recording, under System Audio Recording Only.` };
  }
  return null;
}
