/* Site settings from ⌘K: reading "meet camera", "camera for
 * meet.google.com", "block notifications github" or "site settings" as a
 * site and a permission. Pure (no Gecko APIs), so `browser/tests` runs it in
 * Node; LimaSiteSettings.sys.mjs turns the result into commands that use
 * Gecko's SitePermissions. */

/** Gecko permission ids, the words people use for them, and their names. */
export const PERMISSIONS = [
  { id: "camera", label: "Camera", words: ["camera", "cameras", "webcam", "video"] },
  { id: "microphone", label: "Microphone", words: ["microphone", "microphones", "mic", "mics", "audio input"] },
  { id: "screen", label: "Screen Sharing", words: ["screen sharing", "screen share", "share screen", "screen"] },
  { id: "desktop-notification", label: "Notifications", words: ["notifications", "notification", "notify", "alerts", "push"] },
  { id: "geo", label: "Location", words: ["location", "geolocation", "gps", "where i am"] },
  { id: "popup", label: "Pop-ups", words: ["popups", "pop-ups", "pop ups", "popup", "pop-up"] },
  { id: "autoplay-media", label: "Autoplay", words: ["autoplay", "auto-play", "auto play", "sound"] },
  { id: "persistent-storage", label: "Storage", words: ["storage", "persistent storage"] },
  { id: "midi", label: "MIDI Devices", words: ["midi"] },
  { id: "xr", label: "Virtual Reality", words: ["vr", "xr", "virtual reality"] },
];
export const PERMISSION = Object.fromEntries(PERMISSIONS.map(permission => [permission.id, permission]));

/** What "site settings" lists for a site. */
export const COMMON_PERMISSIONS = ["camera", "microphone", "screen", "desktop-notification", "geo", "popup", "autoplay-media"];

const WORDS = PERMISSIONS.flatMap(permission => permission.words.map(word => [word, permission.id])).sort((a, b) => b[0].length - a[0].length);
const FILLER = new Set(["for", "on", "at", "in", "of", "to", "from", "the", "permission", "permissions", "access", "setting", "settings", "site", "website", "page", "use", "using", "my", "change", "set"]);
const INTENTS = { allow: "allow", enable: "allow", unblock: "allow", block: "block", deny: "block", disable: "block", ask: "ask", reset: "ask", prompt: "ask" };

/** "meet camera" → { permission: "camera", site: "meet", intent: null };
 * "site settings" → { siteSettings: true, site: "" }; otherwise null. */
export function parseSiteQuery(text) {
  let query = ` ${String(text ?? "").trim().toLowerCase().replace(/\s+/g, " ")} `;
  if (query.length > 120 || query.trim().length < 3) return null;
  const settings = /\s(?:site|website) (?:settings|permissions)\s|\spermissions\s/.test(query);
  let permission = null;
  for (const [word, id] of WORDS) {
    const at = query.indexOf(` ${word} `);
    if (at < 0) continue;
    permission = id;
    query = `${query.slice(0, at)} ${query.slice(at + word.length + 1)}`;
    break;
  }
  let intent = null;
  const words = query.trim().split(" ").filter(Boolean).filter(word => {
    if (INTENTS[word] && !intent) { intent = INTENTS[word]; return false; }
    return !FILLER.has(word);
  });
  const site = words.join(" ").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (permission) {
    // "windows", "screen" and "sound" alone are too common to mean a permission.
    if (!site || /\s/.test(site)) return null;
    return { permission, site, intent };
  }
  if (settings && !/\s/.test(site)) return { siteSettings: true, site, intent: null };
  return null;
}

const hostLabels = host => host.split(".").slice(0, -1);

/** The host `site` means among `hosts` (open tabs first, then history):
 * the exact host, one that starts with it, or one with it as a whole label
 * ("google" → meet.google.com). Null when nothing fits. */
export function matchSite(site, hosts) {
  const want = String(site ?? "").toLowerCase().replace(/^www\./, "");
  if (!want || want.length < 2) return null;
  const clean = [...new Set((hosts ?? []).map(host => String(host).toLowerCase()).filter(Boolean))];
  const bare = host => host.replace(/^www\./, "");
  return clean.find(host => bare(host) === want)
    ?? clean.find(host => bare(host).startsWith(want))
    ?? clean.find(host => hostLabels(bare(host)).includes(want))
    ?? null;
}

/** "Allow", "Ask" or "Block" for a SitePermissions state number. */
export function stateLabel(state, { ALLOW = 1, BLOCK = 2, PROMPT = 3, UNKNOWN = 0, AUTOPLAY_BLOCKED_ALL = -8 } = {}) {
  if (state === ALLOW) return "Allow";
  if (state === BLOCK || state === AUTOPLAY_BLOCKED_ALL) return "Block";
  if (state === PROMPT || state === UNKNOWN) return "Ask";
  return "Ask";
}
