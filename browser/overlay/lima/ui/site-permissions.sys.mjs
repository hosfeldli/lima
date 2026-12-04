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

// MARK: The permission overview (Settings → Privacy & Security)

/** Permissions the overview lists beyond PERMISSIONS, with their names. */
export const OVERVIEW_TYPES = {
  ...Object.fromEntries(PERMISSIONS.map(permission => [permission.id, permission.label])),
  "midi-sysex": "MIDI Devices (full access)",
  cookie: "Cookies",
  trackingprotection: "Tracking Protection",
  "https-only-load-insecure": "HTTPS-Only",
  install: "Add-on Installs",
  canvas: "Canvas Reading",
  shortcuts: "Keyboard Shortcuts",
};

/** "Allow", "Block", "Ask" or a type's own words for a stored capability
 * (Services.perms: 1 allow, 2 deny, 3 prompt, 8 session; autoplay 5 blocks
 * all media). */
export function capabilityLabel(type, capability) {
  if (type === "cookie") return capability === 1 ? "Allow" : capability === 2 ? "Block" : capability === 8 ? "Allow for This Session" : "Ask";
  if (type === "trackingprotection" || type === "https-only-load-insecure") return capability === 1 || capability === 2 ? "Off for This Site" : "On";
  if (type === "autoplay-media") return capability === 1 ? "Allow Audio and Video" : capability === 5 ? "Block Audio and Video" : capability === 2 ? "Block Audio" : "Ask";
  return capability === 1 ? "Allow" : capability === 2 ? "Block" : "Ask";
}

/** The choices a type offers in the overview, as [capability, label]; an
 * empty list means it can only be removed. */
export function capabilityChoices(type) {
  if (type === "cookie") return [[1, "Allow"], [8, "Allow for This Session"], [2, "Block"]];
  if (type === "trackingprotection" || type === "https-only-load-insecure") return [];
  if (type === "autoplay-media") return [[1, "Allow Audio and Video"], [2, "Block Audio"], [5, "Block Audio and Video"]];
  if (type === "screen") return [[3, "Ask"], [2, "Block"]];
  return [[1, "Allow"], [3, "Ask"], [2, "Block"]];
}

/** Stored permissions ([{ origin, type, capability, expires, private }]) as
 * one row per site, sites by name, each site's permissions in a steady
 * order. Unknown types, private-window entries and non-web origins are left out. */
export function groupPermissions(entries) {
  const order = Object.keys(OVERVIEW_TYPES);
  const sites = new Map();
  for (const entry of entries ?? []) {
    if (!OVERVIEW_TYPES[entry?.type] || entry.private) continue;
    let url;
    try { url = new URL(entry.origin); } catch { continue; }
    if (!["http:", "https:"].includes(url.protocol)) continue;
    const site = sites.get(url.origin) ?? { origin: url.origin, host: url.host, permissions: [] };
    if (site.permissions.some(item => item.type === entry.type)) continue;
    site.permissions.push({ type: entry.type, label: OVERVIEW_TYPES[entry.type], capability: entry.capability,
      state: capabilityLabel(entry.type, entry.capability), expires: entry.expires ?? 0 });
    sites.set(url.origin, site);
  }
  const bare = host => host.replace(/^www\./, "");
  return [...sites.values()]
    .map(site => ({ ...site, permissions: site.permissions.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type)) }))
    .sort((a, b) => bare(a.host).localeCompare(bare(b.host)) || a.origin.localeCompare(b.origin));
}

/** Sites whose host or permissions match `query` ("notifications", "github", "block"). */
export function filterSites(sites, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return sites;
  return sites.filter(site => {
    const text = `${site.host} ${site.permissions.map(item => `${item.label} ${item.state}`).join(" ")}`.toLowerCase();
    const aliases = site.permissions.flatMap(item => PERMISSION[item.type]?.words ?? []).join(" ");
    return words.every(word => text.includes(word) || aliases.includes(word));
  });
}

/** The defaults every site starts with, each one Firefox preference. */
export const SITE_DEFAULTS = [
  { key: "camera", label: "Camera", pref: "permissions.default.camera", type: "int", fallback: 0,
    choices: [[0, "Ask"], [2, "Block"]], hint: "Block stops every site from using your camera, calls included." },
  { key: "microphone", label: "Microphone", pref: "permissions.default.microphone", type: "int", fallback: 0,
    choices: [[0, "Ask"], [2, "Block"]], hint: "Block stops every site from using your microphone, calls included." },
  { key: "notifications", label: "Notifications", pref: "permissions.default.desktop-notification", type: "int", fallback: 0,
    choices: [[0, "Ask"], [2, "Block"]], hint: "Block, and sites can't ask to send you notifications." },
  { key: "location", label: "Location", pref: "permissions.default.geo", type: "int", fallback: 0,
    choices: [[0, "Ask"], [2, "Block"]], hint: "" },
  { key: "autoplay", label: "Autoplay", pref: "media.autoplay.default", type: "int", fallback: 1,
    choices: [[0, "Allow Audio and Video"], [1, "Block Audio"], [5, "Block Audio and Video"]],
    hint: "Block Audio lets videos start silently until you click. A site you allow plays as it likes." },
  { key: "tracking", label: "Tracking Protection", pref: "browser.contentblocking.category", type: "string", fallback: "standard",
    choices: [["standard", "Standard"], ["strict", "Strict"]],
    hint: "Standard blocks known trackers and keeps each site's cookies to that site (Total Cookie Protection). Strict also blocks trackers inside pages and fingerprinting, and can break some sites." },
];
export const SITE_DEFAULT = Object.fromEntries(SITE_DEFAULTS.map(item => [item.key, item]));

// MARK: Blocked sites

/** The sites a block list names: "example.com", "news.example.org", one
 * per line or comma-separated; "https://www.x.com/feed" reads as "x.com". */
export function parseBlockList(text) {
  const out = [];
  for (const part of String(text ?? "").split(/[\s,]+/)) {
    const host = part.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^\*\./, "").replace(/^www\./, "")
      .replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) && !out.includes(host)) out.push(host);
  }
  return out.slice(0, 500);
}

/** The rule in `rules` that blocks `host` (the host itself or a parent), or null. */
export function blockingRule(host, rules) {
  const name = String(host ?? "").toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  if (!name) return null;
  return (rules ?? []).find(rule => name === rule || name.endsWith(`.${rule}`)) ?? null;
}

/** Whether a temporary exception (rule → until, in ms) still lets `rule` through at `now`. */
export function excepted(exceptions, rule, now = Date.now()) {
  const until = exceptions instanceof Map ? exceptions.get(rule) : exceptions?.[rule];
  return Number.isFinite(until) && until > now;
}

/** When "Allow for Today" ends: the coming midnight after `now`. */
export function endOfDay(now = Date.now()) {
  const date = new Date(now);
  return +new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
}
