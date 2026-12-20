/* Settings → Integrations → AI apps, the pure parts: the apps Lima installs
 * itself in, how rows say when an app was last used, the activity's day
 * groups and filter chips, and an app's monogram. No DOM, so
 * browser/tests/mcp-activity.test.mjs runs them in Node. */

/** The apps Lima installs itself in with one click (ui/mcp-config.sys.mjs). */
export const INSTALLABLE = [["claude-desktop", "Claude Desktop"], ["claude-code", "Claude Code"], ["codex", "Codex"],
  ["opencode", "OpenCode"], ["cursor", "Cursor"]];

/** The activity's kind chips, as the runtime names each change. */
export const CHANGES = { read: "Read", created: "Created", edited: "Edited", arranged: "Arranged" };

const DAY = 86_400_000;

/** "just now", "2 min ago", "3 hours ago", "yesterday", or the date. */
export function lastUsed(ms, now = Date.now()) {
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  if (hours < 48) return "yesterday";
  return new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });
}

/** "Today", "Yesterday" or the day's date, for grouping activity. */
export function dayLabel(ms, now = Date.now()) {
  const start = new Date(now).setHours(0, 0, 0, 0);
  if (ms >= start) return "Today";
  if (ms >= start - DAY) return "Yesterday";
  return new Date(ms).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
}

/** Activity entries (newest first) in day groups: [[label, entries]]. */
export function groupByDay(entries, now = Date.now()) {
  const groups = new Map();
  for (const entry of entries) {
    const label = dayLabel(entry.at, now);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(entry);
  }
  return [...groups];
}

/** The two letters an app's row shows: "CD" for Claude Desktop. */
export function monogram(name) {
  const words = String(name ?? "?").replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2)).toUpperCase();
}

/** What a connected app's row says under its name. */
export function appLine(connection, { now = Date.now() } = {}) {
  if (!connection) return "Installed · not used yet";
  let line = !connection.enabled ? "Blocked" : connection.live ? "Connected now" : `Last used ${lastUsed(connection.lastSeen, now)}`;
  // An app Lima can't verify by its signature is listed apart from a
  // verified app of the same name.
  if (connection.verified === false) line += " · unverified";
  if (connection.enabled && connection.limited) line += " · limited";
  return line;
}

/** Advanced's line about the program that connects for an app. */
export function signerText(connection) {
  const signer = connection?.signer;
  if (connection?.verified === false) {
    const why = signer?.note ?? (signer ? `It connects through ${signer.program}` : "Lima can't tell which program connects for it");
    return `${why}, so Lima lists it as unverified, apart from any verified app with this name. It works the same unless you block unverified apps.`;
  }
  if (!signer) return "Lima hasn't seen which program it connects through yet.";
  if (signer.verified) return `Last connected through ${signer.program}, signed by ${signer.developer}. Blocking it also blocks anything else this program connects as.`;
  return `${signer.note ?? `Last connected through ${signer.program}`}. It works the same; Lima only shows who signed it.`;
}
