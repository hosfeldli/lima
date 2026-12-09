/* When a site won't load: what Lima noticed, what it can change for that
 * site alone, and what Report Issue says about the page.
 *
 * LimaSiteHealth keeps the last few failures of each open tab in memory
 * (error responses and failed requests, by site; never addresses, bodies or
 * successful loads) and forgets them when the tab closes. When a page
 * answers 503, or the same site fails twice in a row, it offers "Try Again
 * with Fewer Protections": the changes in `relaxPlan`, for that site only,
 * then a reload. If the site loads, they're kept and listed in the site
 * panel with Restore; if it still fails, they're put back.
 *
 * Pure, so it's tested in Node. */

// Gateway and proxy answers: the server or something in front of it.
const GATEWAY = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530]);
// Error pages that mean the connection itself failed (Gecko's about:neterror codes).
const CONNECTION = new Set(["netReset", "netTimeout", "netInterrupt", "connectionFailure", "dnsNotFound",
  "nssFailure2", "proxyConnectFailure", "proxyResolveFailure", "httpErrorPage", "contentEncodingError", "unknownProtocolFound"]);

export const REPEAT_MS = 2 * 60 * 1000;
export const KEEP_MS = 30 * 60 * 1000;
export const KEEP_ENTRIES = 30;

/** Why a page didn't load, or null when it did: "server" (a gateway answer
 * like 503), "connection" (an error page), "error" (another 4xx/5xx). */
export function troubleKind({ status = 0, error = "" } = {}) {
  if (error && CONNECTION.has(error)) return "connection";
  if (GATEWAY.has(status)) return "server";
  if (status >= 500) return "error";
  return null;
}

/** Whether to offer the fix for `host`, given its recent page failures
 * ([{ time, status, error }], oldest first) at `now`: a 503 at once, a
 * gateway or connection failure when it happens again within two minutes. */
export function shouldOffer(failures, now = Date.now()) {
  const recent = (failures ?? []).filter(item => now - item.time <= REPEAT_MS && troubleKind(item));
  const last = recent.at(-1);
  if (!last || now - last.time > 15000) return false;
  if (last.status === 503) return true;
  return recent.filter(item => ["server", "connection"].includes(troubleKind(item))).length >= 2;
}

/** The changes "fewer protections" makes for one site, from what's on now:
 * [{ id, label }]. Each is something Lima does that Chrome doesn't. */
export function relaxPlan({ adblock = false, tracking = false, doh = false } = {}) {
  const plan = [];
  if (adblock) plan.push({ id: "adblock", label: "Ad blocker paused" });
  if (tracking) plan.push({ id: "tracking", label: "Tracking and cookie protection off" });
  if (doh) plan.push({ id: "dns", label: "Normal DNS instead of DNS over HTTPS" });
  // Always: open connections to the site are dropped, so the next try starts
  // fresh (a stuck HTTP/3 or HTTP/2 connection falls back on its own).
  plan.push({ id: "connections", label: "Fresh connections" });
  return plan;
}

/** A comma list of domains (network.trr.excluded-domains) with `host` in or out. */
export function withDomain(list, host, present) {
  const site = String(host ?? "").toLowerCase().replace(/^www\./, "");
  const items = String(list ?? "").split(",").map(item => item.trim()).filter(Boolean);
  const without = items.filter(item => item.toLowerCase() !== site);
  return (present && site ? [...without, site] : without).join(",");
}

/** Sites with changes kept (the lima.siteFix.sites pref): { host: { changes: [id], at } }. */
export function readFixes(text) {
  try {
    const value = JSON.parse(text || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

/** The kept changes that apply to `host` (its own entry, or a parent domain's). */
export function fixFor(fixes, host) {
  const site = String(host ?? "").toLowerCase().replace(/^www\./, "");
  if (!site) return null;
  for (let name = site; name.includes("."); name = name.slice(name.indexOf(".") + 1)) {
    if (fixes[name]) return { host: name, ...fixes[name] };
  }
  return null;
}

const LABELS = { adblock: "ad blocker paused", tracking: "tracking and cookie protection off", dns: "normal DNS", connections: "fresh connections" };
export const changeLabel = id => LABELS[id] ?? id;

/** "how long ago" for a report line. */
function ago(time, now) {
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.round(seconds / 60)} min ago`;
}

/** One stored failure as a report line: when, what kind, the answer and
 * who answered ("503 page · server: envoy · “no healthy upstream”"). */
export function failureLine(entry, now = Date.now()) {
  const what = entry.type === "document" ? "page" : entry.type || "request";
  const answer = entry.status ? String(entry.status) : entry.error || "failed";
  const parts = [`${ago(entry.time, now)}: ${what} on ${entry.host || "this site"} → ${answer}`];
  if (entry.protocol) parts.push(entry.protocol);
  if (entry.server) parts.push(`server: ${entry.server}`);
  if (entry.via) parts.push(`via: ${entry.via}`);
  if (entry.text) parts.push(`“${entry.text}”`);
  return parts.join(" · ");
}

const PROTOCOLS = { h3: "HTTP/3", h2: "HTTP/2", "http/1.1": "HTTP/1.1", "http/1.0": "HTTP/1.0" };
const DOH = { 0: "off (system DNS)", 1: "off", 2: "on, with system DNS as fallback", 3: "on, DNS over HTTPS only", 5: "off (turned off)" };
const COOKIES = { 0: "all cookies allowed", 1: "third-party cookies blocked", 3: "cookies from unvisited sites blocked", 4: "cross-site tracking cookies blocked", 5: "Total Cookie Protection" };

/** Report Issue's "This page" part, every line one a person can read and
 * delete: the site, how the page answered, its recent failures, and the
 * settings that differ from Chrome. */
export function pageLines({ site, page = {}, failures = [], settings = {}, fix = null, tried = null, now = Date.now() } = {}) {
  const lines = [`Site: ${site || "unknown"}`];
  if (page.error) lines.push(`Page: error page (${page.error})`);
  else if (page.status) lines.push(`Page: answered ${page.status}${page.protocol ? ` over ${PROTOCOLS[page.protocol] ?? page.protocol}` : ""}`);
  else if (page.protocol) lines.push(`Page: loaded over ${PROTOCOLS[page.protocol] ?? page.protocol}`);
  if (page.text) lines.push(`Page says: “${page.text}”`);
  const recent = failures.filter(item => now - item.time <= KEEP_MS).slice(-12);
  lines.push(recent.length ? `Failed requests (last 30 min): ${failures.length}` : "Failed requests (last 30 min): none");
  for (const entry of recent) lines.push(failureLine(entry, now));
  if (settings.blockedTracking != null) lines.push(`Requests blocked by tracking protection: ${settings.blockedTracking}`);
  if (settings.adblock) lines.push(settings.adblock.on
    ? `uBlock Origin: ${settings.adblock.allowed ? "off for this site" : `on (${settings.adblock.count ?? 0} blocked here)`}`
    : "uBlock Origin: off or not installed");
  if (settings.doh != null) lines.push(`DNS over HTTPS: ${DOH[settings.doh] ?? `mode ${settings.doh}`}${settings.dohExcluded ? " (not for this site)" : ""}`);
  if (settings.cookies != null) lines.push(`Cookies: ${COOKIES[settings.cookies] ?? `behaviour ${settings.cookies}`}${settings.trackingAllowed ? " (protection off for this site)" : ""}`);
  if (settings.http3 != null) lines.push(`HTTP/3: ${settings.http3 ? "on" : "off"}; WebSockets over HTTP/2: ${settings.h2WebSockets ? "on" : "off"}`);
  if (settings.container) lines.push(`Tab is in a container (${settings.container})`);
  if (settings.private) lines.push("Private window");
  if (fix) lines.push(`Fewer protections kept for ${fix.host}: ${(fix.changes ?? []).map(changeLabel).join(", ")}`);
  if (tried) lines.push(`Tried fewer protections ${ago(tried.time, now)}: ${tried.worked ? "it loaded" : `still failing${tried.status ? ` (${tried.status})` : ""}`}`);
  return lines;
}

/** The start of an error page's text, short and on one line. */
export function snippet(text, limit = 90) {
  const line = String(text ?? "").replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}
