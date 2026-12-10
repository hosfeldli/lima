/* The page inspector's logic (⌘I, LimaPageInspector): plain answers about
 * the page in front of you, and the files it exports. Pure, so the node
 * tests run it:
 *
 * - the overview's lines: security, who the page talks to, weight, storage
 *   and health;
 * - the network log: requests merged from the page's own timings, the live
 *   capture and site health's failures, grouped by site with failures,
 *   slow requests and repeated 503s marked; HAR 1.2;
 * - privacy by default: cookies, sign-in headers, query-string tokens and
 *   long random-looking values are taken out of every export unless you
 *   ask for them;
 * - the console: errors and warnings grouped, with plain words for the
 *   common ones and "Copy for developer";
 * - technology: server, CDN, HTTP version and frameworks from a small
 *   signature list;
 * - page data: Open Graph and schema.org recognised as an article,
 *   product, recipe or event; the heading outline;
 * - the accessibility summary: missing alt text, contrast, heading
 *   structure and unlabeled fields;
 * - a store-only zip writer for the diagnostics bundle. */

import { siteName } from "./report-issue.sys.mjs";
import { toCSV } from "./table-data.sys.mjs";

export { siteName, toCSV };

// MARK: Words

export const plural = (count, noun, many = `${noun}s`) => `${count} ${count === 1 ? noun : many}`;

/** 1536 → "1.5 KB". */
export function bytesText(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1000) return `${Math.round(value)} B`;
  if (value < 1_000_000) return `${value < 10_000 ? (value / 1000).toFixed(1) : Math.round(value / 1000)} KB`;
  if (value < 1_000_000_000) return `${(value / 1_000_000).toFixed(1)} MB`;
  return `${(value / 1_000_000_000).toFixed(2)} GB`;
}

/** 640 → "640 ms", 1234 → "1.2 s". */
export function msText(ms) {
  const value = Math.max(0, Number(ms) || 0);
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)} s`;
  return `${Math.floor(value / 60_000)} min ${Math.round((value % 60_000) / 1000)} s`;
}

const DAY = 24 * 60 * 60 * 1000;

// MARK: Overview

/**
 * The security line: { text, tone, memory }. `facts` is { scheme, secure,
 * broken, issuer, notAfter (ms), mixedActive, mixedPassive, change (cert
 * memory's words or null), remembered, private }.
 */
export function securityLine(facts = {}, now = Date.now()) {
  const scheme = String(facts.scheme ?? "");
  if (scheme !== "https" && scheme !== "http") {
    return { text: scheme === "file" ? "A file on this Mac" : "A page inside Lima", tone: "ok", memory: null };
  }
  if (scheme === "http") {
    return { text: "Not secure · Anything you type here can be read on the way", tone: "bad", memory: null };
  }
  if (facts.broken) return { text: "Not secure · The certificate isn't trusted", tone: "bad", memory: null };
  const parts = [facts.mixedActive ? "Partly secure" : "Secure"];
  if (facts.issuer) parts.push(facts.issuer);
  if (facts.notAfter) {
    const days = Math.floor((facts.notAfter - now) / DAY);
    parts.push(days < 0 ? "expired" : days === 0 ? "expires today" : `expires in ${plural(days, "day")}`);
  }
  if (facts.mixedPassive && !facts.mixedActive) parts.push("some pictures load insecurely");
  let memory = null;
  if (facts.change) memory = facts.change.title;
  else if (facts.private) memory = "Certificates aren't remembered in private windows";
  else if (facts.remembered === "same") memory = "Same certificate Lima saw last time";
  else if (facts.remembered === "renewed") memory = "Renewed since your last visit, from the same authority";
  else if (facts.remembered === "new") memory = "First visit Lima has seen, so it remembers this certificate from now on";
  else if (facts.remembered === "off") memory = "Certificate memory is off";
  const tone = facts.change ? facts.change.tone ?? "caution" : facts.mixedActive ? "caution" : "ok";
  return { text: parts.join(" · "), tone, memory };
}

/** "Talks to 6 other sites · 12 trackers blocked". `sites` is [{ site, count }] other than the page's. */
export function talksToLine({ sites = [], trackers = 0, ads = null } = {}) {
  const parts = [sites.length ? `Talks to ${plural(sites.length, "other site")}` : "Talks only to its own site"];
  if (trackers) parts.push(`${plural(trackers, "tracker")} blocked`);
  if (ads != null && Number(ads) > 0) parts.push(`uBlock Origin blocked ${ads}`);
  return parts.join(" · ");
}

/** "Loaded in 1.2 s · 2.4 MB · 48 requests · Low energy use". */
export function weightLine({ loadMs = 0, bytes = 0, requests = 0, energy = "" } = {}) {
  const parts = [];
  if (loadMs > 0) parts.push(`Loaded in ${msText(loadMs)}`);
  parts.push(bytesText(bytes), plural(requests, "request"));
  if (energy) parts.push(energy);
  return parts.join(" · ");
}

/** "Cookies 12 (4.1 KB) · Local storage 3.2 KB · 2 databases · Cache 1.1 MB · 1 service worker". */
export function storageLine(storage = {}) {
  const parts = [];
  const cookies = storage.cookies ?? [];
  parts.push(cookies.length ? `${plural(cookies.length, "cookie")} (${bytesText(cookies.reduce((sum, item) => sum + (item.size ?? 0), 0))})` : "No cookies");
  const local = storage.local ?? [];
  if (local.length) parts.push(`Local storage ${bytesText(local.reduce((sum, item) => sum + (item.size ?? 0), 0))}`);
  const databases = storage.indexedDB ?? [];
  if (databases.length) parts.push(plural(databases.length, "database"));
  const cacheBytes = (storage.httpCache?.bytes ?? 0);
  if (cacheBytes) parts.push(`Cache ${bytesText(cacheBytes)}`);
  if ((storage.caches ?? []).length) parts.push(plural(storage.caches.length, "offline cache"));
  const workers = storage.serviceWorkers ?? [];
  if (workers.length) parts.push(plural(workers.length, "service worker"));
  return parts.join(" · ");
}

/** "2 failed requests · 1 script error". */
export function healthLine({ failed = 0, scriptErrors = 0, warnings = 0 } = {}) {
  if (!failed && !scriptErrors) return { text: warnings ? `No failed requests or script errors · ${plural(warnings, "warning")}` : "No failed requests or script errors", tone: "ok" };
  const parts = [];
  if (failed) parts.push(plural(failed, "failed request"));
  if (scriptErrors) parts.push(plural(scriptErrors, "script error"));
  return { text: parts.join(" · "), tone: "caution" };
}

// MARK: Network

export const SLOW_MS = 1500;

function sameSite(a, b) {
  return !!a && !!b && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));
}

/** A request as the inspector keeps it. */
export function normalizeRequest(item = {}) {
  const url = String(item.url ?? "");
  return {
    url,
    site: item.site ?? siteName(url),
    type: String(item.type ?? "other"),
    method: String(item.method ?? "GET"),
    status: Number(item.status) || 0,
    statusText: String(item.statusText ?? ""),
    protocol: String(item.protocol ?? ""),
    start: Number(item.start) || 0,
    duration: Math.max(0, Number(item.duration) || 0),
    transfer: Math.max(0, Number(item.transfer) || 0),
    size: Math.max(0, Number(item.size) || 0),
    mime: String(item.mime ?? ""),
    error: String(item.error ?? ""),
    fromCache: !!item.fromCache,
    timings: item.timings ?? null,
    requestHeaders: item.requestHeaders ?? [],
    responseHeaders: item.responseHeaders ?? [],
    time: Number(item.time) || 0,
  };
}

/**
 * One list from the page's own timings, the live capture (status, protocol
 * and headers) and site health's failures (which have a site, not an
 * address). Captured details win; a failure nothing else explains is added.
 */
export function mergeRequests({ timings = [], captured = [], failures = [] } = {}) {
  const byUrl = new Map();
  // The same address can be asked for more than once (a retry): each
  // captured request completes the next timing entry for its address.
  const list = [];
  for (const item of timings) {
    const entry = normalizeRequest(item);
    if (!entry.url) continue;
    list.push(entry);
    if (!byUrl.has(entry.url)) byUrl.set(entry.url, []);
    byUrl.get(entry.url).push(list.length - 1);
  }
  for (const item of captured) {
    const entry = normalizeRequest(item);
    const index = byUrl.get(entry.url)?.shift();
    if (index === undefined) { list.push(entry); continue; }
    const before = list[index];
    list[index] = {
      ...before,
      method: entry.method || before.method,
      status: entry.status || before.status,
      statusText: entry.statusText || before.statusText,
      protocol: entry.protocol || before.protocol,
      transfer: before.transfer || entry.transfer,
      size: before.size || entry.size,
      mime: entry.mime || before.mime,
      error: entry.error || before.error,
      fromCache: before.fromCache || entry.fromCache,
      duration: before.duration || entry.duration,
      timings: before.timings ?? entry.timings,
      requestHeaders: entry.requestHeaders.length ? entry.requestHeaders : before.requestHeaders,
      responseHeaders: entry.responseHeaders.length ? entry.responseHeaders : before.responseHeaders,
    };
  }
  for (const failure of failures) {
    const status = Number(failure.status) || 0;
    const error = String(failure.error ?? "");
    const explained = list.some(entry => entry.site === failure.host && (status ? entry.status === status : !!entry.error));
    if (explained) continue;
    list.push(normalizeRequest({ url: "", site: failure.host, type: failure.type, status, error, protocol: failure.protocol, time: failure.time }));
  }
  return list.sort((a, b) => a.start - b.start);
}

export const failed = entry => entry.status >= 400 || !!entry.error;

/** Each request with its marks: failed, slow, and a 503 its site answered more than once. */
export function markRequests(entries) {
  const unavailable = new Map();
  for (const entry of entries) if (entry.status === 503) unavailable.set(entry.site, (unavailable.get(entry.site) ?? 0) + 1);
  return entries.map(entry => ({
    ...entry,
    failed: failed(entry),
    slow: entry.duration >= SLOW_MS,
    repeated503: entry.status === 503 && (unavailable.get(entry.site) ?? 0) > 1,
  }));
}

/** Requests by site: the page's own first, then the busiest. */
export function groupBySite(entries, pageSite = "") {
  const groups = new Map();
  for (const entry of markRequests(entries)) {
    const site = entry.site || "(no site)";
    let group = groups.get(site);
    if (!group) groups.set(site, group = { site, own: sameSite(site, pageSite), entries: [], transfer: 0, failed: 0, slow: 0, repeated503: false });
    group.entries.push(entry);
    group.transfer += entry.transfer;
    if (entry.failed) group.failed++;
    if (entry.slow) group.slow++;
    if (entry.repeated503) group.repeated503 = true;
  }
  return [...groups.values()].sort((a, b) => (b.own - a.own) || (b.failed - a.failed) || (b.entries.length - a.entries.length) || a.site.localeCompare(b.site));
}

/** The other sites a page talks to: [{ site, count }]. */
export function otherSites(entries, pageSite) {
  return groupBySite(entries, pageSite).filter(group => !group.own && group.site !== "(no site)").map(group => ({ site: group.site, count: group.entries.length }));
}

/** "HTTP/2" from "h2", "HTTP/3" from "h3", "HTTP/1.1" from "http/1.1". */
export function httpVersion(protocol) {
  const value = String(protocol ?? "").toLowerCase();
  if (!value) return "";
  if (value === "h2" || value === "http/2" || value === "http/2.0") return "HTTP/2";
  if (value.startsWith("h3")) return "HTTP/3";
  if (value === "http/1.1") return "HTTP/1.1";
  if (value === "http/1.0") return "HTTP/1.0";
  return value.toUpperCase();
}

// MARK: Privacy

/** Query parameters that carry sign-in or personal values. */
export const TOKEN_PARAMS = new Set([
  "access_token", "accesstoken", "id_token", "refresh_token", "token", "auth", "auth_token", "authorization", "bearer",
  "code", "state", "session", "sessionid", "session_id", "sid", "ssid", "key", "api_key", "apikey", "api-key",
  "signature", "sig", "x-amz-signature", "x-amz-credential", "x-amz-security-token", "x-goog-signature", "x-goog-credential",
  "password", "pass", "passwd", "pwd", "secret", "client_secret", "jwt", "otp", "nonce", "ticket", "email", "e-mail",
  "phone", "csrf", "csrf_token", "_csrf", "xsrf", "oauth_token", "oauth_verifier", "saml", "samlresponse", "samlrequest",
]);

/** Request and response headers that sign you in or set cookies. */
export const SENSITIVE_HEADERS = new Set([
  "authorization", "proxy-authorization", "cookie", "set-cookie", "set-cookie2", "x-csrf-token", "x-xsrf-token",
  "x-api-key", "x-auth-token", "x-amz-security-token", "x-goog-authenticated-user-email",
]);

export const REMOVED = "REMOVED";

function entropy(text) {
  const counts = new Map();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) { const p = count / text.length; bits -= p * Math.log2(p); }
  return bits;
}

/** A value that looks like a token: a JWT, a long hex string, or a long
 * mix of letters and digits with little repetition. */
export function looksRandom(value) {
  let text = String(value ?? "");
  try { text = decodeURIComponent(text); } catch {}
  if (/^eyJ[\w-]{8,}\.[\w-]{8,}\./.test(text)) return true;
  if (text.length < 20 || /\s/.test(text)) return false;
  if (/^[0-9a-f]{32,}$/i.test(text)) return true;
  if (!/^[\w\-+/=.~%:]+$/.test(text)) return false;
  // Words and paths ("open-source-browser-for-mac", "2026/12/10/news") aren't tokens.
  if (/^[a-z]+(?:[-_/.][a-z0-9]+)+$/i.test(text) && !/\d{4,}[a-z]|[a-z]\d[a-z]\d/i.test(text)) return false;
  const letters = /[a-z]/i.test(text), digits = /\d/.test(text);
  return letters && digits && entropy(text) >= 3.6;
}

function redactParams(params) {
  let changed = false;
  for (const [name, value] of [...params]) {
    if (TOKEN_PARAMS.has(name.toLowerCase()) || looksRandom(value)) {
      if (value !== REMOVED) { params.set(name, REMOVED); changed = true; }
    }
  }
  return changed;
}

/** An address with sign-in details, tokens and long random values taken out. */
export function redactURL(url) {
  const text = String(url ?? "");
  let parsed;
  try { parsed = new URL(text); } catch { return text; }
  if (!/^(https?|wss?|ftp):$/.test(parsed.protocol)) return text;
  let changed = false;
  if (parsed.username || parsed.password) { parsed.username = ""; parsed.password = ""; changed = true; }
  const params = new URLSearchParams(parsed.search);
  if (redactParams(params)) { parsed.search = params.toString(); changed = true; }
  // Sign-in flows put tokens after the # too.
  if (parsed.hash.includes("=")) {
    const hash = new URLSearchParams(parsed.hash.slice(1));
    if (redactParams(hash)) { parsed.hash = hash.toString(); changed = true; }
  }
  // A path segment that's a token (a magic link, a signed download).
  const segments = parsed.pathname.split("/");
  const cleaned = segments.map(segment => (looksRandom(segment) && segment.length >= 32 ? REMOVED : segment));
  if (cleaned.some((segment, index) => segment !== segments[index])) { parsed.pathname = cleaned.join("/"); changed = true; }
  return changed ? parsed.href : text;
}

/** Headers without cookies and sign-in headers (unless `include`). */
export function redactHeaders(headers, { include = false } = {}) {
  const list = (headers ?? []).map(({ name, value }) => ({ name: String(name), value: String(value ?? "") }));
  if (include) return list;
  return list.filter(header => !SENSITIVE_HEADERS.has(header.name.toLowerCase()))
    .map(header => (/^(referer|location|content-location|origin)$/i.test(header.name) ? { ...header, value: redactURL(header.value) } : header));
}

const URL_IN_TEXT = /\b(?:https?|wss?):\/\/[^\s"'<>)\]]+/gi;

/** Free text (a console message) with the tokens in its addresses and any bearer tokens taken out. */
export function redactText(text) {
  return String(text ?? "")
    .replace(URL_IN_TEXT, url => redactURL(url))
    .replace(/\b(Bearer|Basic)\s+[\w\-.~+/]+=*/g, "$1 REMOVED")
    .replace(/\b(token|password|secret|api[_-]?key|session(?:id)?)(["']?\s*[=:]\s*["']?)[^\s,"'&;]{4,}/gi, "$1$2REMOVED");
}

// MARK: HAR

function parseCookieHeader(value) {
  return String(value ?? "").split(";").map(part => part.trim()).filter(Boolean)
    .map(part => { const at = part.indexOf("="); return { name: at < 0 ? part : part.slice(0, at), value: at < 0 ? "" : part.slice(at + 1) }; });
}

function headerValue(headers, name) {
  return headers.find(header => header.name.toLowerCase() === name)?.value ?? "";
}

const STATUS_TEXT = { 200: "OK", 201: "Created", 204: "No Content", 206: "Partial Content", 301: "Moved Permanently", 302: "Found", 303: "See Other",
  304: "Not Modified", 307: "Temporary Redirect", 308: "Permanent Redirect", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found",
  405: "Method Not Allowed", 408: "Request Timeout", 409: "Conflict", 410: "Gone", 429: "Too Many Requests", 500: "Internal Server Error",
  501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout" };

const nonNegative = value => (Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) / 1000 : -1);

/**
 * The network log as HAR 1.2. `page` is { url, title, startedDateTime (ms),
 * onContentLoad, onLoad (ms from the start) }; `entries` are merged
 * requests. Cookies, sign-in headers and tokens are removed unless
 * `includeSensitive`.
 */
export function buildHAR({ page = {}, entries = [], version = "", includeSensitive = false } = {}) {
  const started = Number(page.startedDateTime) || 0;
  const pageref = "page_1";
  const scrub = url => (includeSensitive ? String(url ?? "") : redactURL(url));
  const harEntries = entries.filter(entry => entry.url).map(raw => {
    const entry = normalizeRequest(raw);
    const url = scrub(entry.url);
    let query = [];
    try { query = [...new URL(url).searchParams].map(([name, value]) => ({ name, value })); } catch {}
    const requestHeaders = redactHeaders(entry.requestHeaders, { include: includeSensitive });
    const responseHeaders = redactHeaders(entry.responseHeaders, { include: includeSensitive });
    const t = entry.timings ?? {};
    const timings = {
      blocked: nonNegative(t.blocked ?? -1), dns: nonNegative(t.dns ?? -1), connect: nonNegative(t.connect ?? -1), ssl: nonNegative(t.ssl ?? -1),
      send: Math.max(0, nonNegative(t.send ?? 0)), wait: Math.max(0, nonNegative(t.wait ?? entry.duration)), receive: Math.max(0, nonNegative(t.receive ?? 0)),
    };
    const total = ["blocked", "dns", "connect", "send", "wait", "receive"].reduce((sum, key) => sum + Math.max(0, timings[key]), 0);
    const version = httpVersion(entry.protocol) || "";
    return {
      pageref,
      startedDateTime: new Date(started + entry.start).toISOString(),
      time: Math.round((total || entry.duration) * 1000) / 1000,
      request: {
        method: entry.method, url, httpVersion: version, cookies: includeSensitive ? parseCookieHeader(headerValue(requestHeaders, "cookie")) : [],
        headers: requestHeaders, queryString: query, headersSize: -1, bodySize: entry.method === "GET" ? 0 : -1,
      },
      response: {
        status: entry.status, statusText: entry.statusText || STATUS_TEXT[entry.status] || "", httpVersion: version,
        cookies: includeSensitive ? responseHeaders.filter(header => header.name.toLowerCase() === "set-cookie").map(header => parseCookieHeader(header.value.split(";")[0])[0]).filter(Boolean) : [],
        headers: responseHeaders,
        content: { size: entry.size, mimeType: entry.mime || headerValue(responseHeaders, "content-type") || "x-unknown" },
        redirectURL: scrub(headerValue(responseHeaders, "location")), headersSize: -1, bodySize: entry.transfer || -1,
        ...(entry.error ? { _error: entry.error } : {}),
      },
      cache: {},
      timings,
      _initiatorType: entry.type,
      ...(entry.fromCache ? { _fromCache: true } : {}),
    };
  });
  return {
    log: {
      version: "1.2",
      creator: { name: "Lima", version: String(version || "") },
      pages: [{
        startedDateTime: new Date(started).toISOString(), id: pageref, title: String(page.title || scrub(page.url) || ""),
        pageTimings: { onContentLoad: page.onContentLoad > 0 ? Math.round(page.onContentLoad) : -1, onLoad: page.onLoad > 0 ? Math.round(page.onLoad) : -1 },
      }],
      entries: harEntries,
      comment: includeSensitive ? "Includes cookies and sign-in headers." : "Lima removed cookies, sign-in headers and tokens in addresses. Response bodies aren't included.",
    },
  };
}

// MARK: Console

/** Plain words for common errors, matched in order. */
export const EXPLANATIONS = [
  { id: "mixed", pattern: /mixed (?:active |passive |display )?content|blocked loading mixed|loaded over https, but requested an insecure|insecure .* on a secure page/i,
    title: "Insecure content on a secure page",
    plain: "The page is secure (https) but asked for something over plain http, so Lima blocked it or warned about it.",
    fix: "Only the site can fix it, by loading that file over https." },
  { id: "csp", pattern: /content[- ]security[- ]policy|\bCSP\b/i,
    title: "Blocked by the site's own security rules",
    plain: "The site's Content Security Policy didn't allow something to load or run, so it was stopped.",
    fix: "The site's developer has to allow it in their policy. It usually doesn't affect you." },
  { id: "cors", pattern: /cross-origin request blocked|\bCORS\b|same origin policy|access-control-allow-origin/i,
    title: "Another site didn't let this page read its data",
    plain: "The page asked another site for data, and that site didn't say this page may read the answer (CORS).",
    fix: "Only the other site's owner can allow it." },
  { id: "module404", pattern: /module .*(?:disallowed mime type|was blocked)|loading (?:failed|module) .*module|failed to load module script|error loading dynamically imported module|failed to fetch dynamically imported module/i,
    title: "Part of the page's code is missing",
    plain: "A JavaScript module couldn't load: usually a file that's gone (404) since the site was updated.",
    fix: "Reload the page. If it persists, the site needs fixing." },
  { id: "quota", pattern: /quotaexceedederror|exceeded the quota|quota (?:has been )?exceeded|storage (?:is )?full|persistent storage maximum size/i,
    title: "The site's storage is full",
    plain: "The site tried to save data on your Mac, but the space it may use is full.",
    fix: "Remove this site's storage in Storage, then reload." },
  { id: "script", pattern: /loading failed for the <script>|was blocked due to mime type|script from .* was blocked/i,
    title: "A script didn't load",
    plain: "A script file the page needs was missing, blocked or sent as the wrong kind of file.",
    fix: "If a blocker stopped it on purpose, that's expected; otherwise the site needs fixing." },
  { id: "tracking", pattern: /tracking protection|known to (?:track|fingerprint)|blocked because .*track|was blocked because it is classified/i,
    title: "Lima blocked a tracker",
    plain: "Tracking protection stopped something that follows you between sites. That's intended.",
    fix: "Nothing to do. If the page breaks, Try Again with Fewer Protections." },
  { id: "cookie", pattern: /samesite|cookie .*(?:rejected|will be soon rejected|has been rejected)|partitioned cookie|third-party cookie/i,
    title: "A cookie was limited",
    plain: "A cookie was rejected or kept to this site by privacy rules. Sign-in inside embedded parts of a page may not stick.",
    fix: "Usually nothing. For a sign-in that won't stay, try the site in its own tab." },
  { id: "undefined", pattern: /referenceerror|is not defined/i,
    title: "The page's code used something that isn't there",
    plain: "A script referred to something that doesn't exist, often because another script failed to load first.",
    fix: "Reload. If a blocker stopped that other script, that may be the cause." },
  { id: "null", pattern: /typeerror: .*(?:is (?:null|undefined)|can't access property|cannot read propert)/i,
    title: "A bug in the page's code",
    plain: "A script expected something that wasn't there. It's the site's bug, or a part of the page didn't load.",
    fix: "Reload; otherwise only the site can fix it." },
  { id: "network", pattern: /networkerror when attempting to fetch|failed to fetch|net::err|ns_error_/i,
    title: "A request didn't get an answer",
    plain: "The page asked for data and the connection failed or was refused.",
    fix: "Check your connection, or Check Connection in the site panel." },
  { id: "sourcemap", pattern: /source map error/i,
    title: "A developer file is missing",
    plain: "A file that only helps developers debug (a source map) wasn't found.",
    fix: "Harmless." },
];

/** The plain words for a console message, or null. */
export function explain(text) {
  const message = String(text ?? "");
  const found = EXPLANATIONS.find(entry => entry.pattern.test(message));
  return found ? { id: found.id, title: found.title, plain: found.plain, fix: found.fix } : null;
}

/** A console message as the inspector keeps it. */
export function normalizeMessage(item = {}) {
  const level = ["error", "warn", "warning", "info", "log", "debug"].includes(item.level) ? (item.level === "warning" ? "warn" : item.level) : "log";
  return {
    level, text: String(item.text ?? "").slice(0, 4000), source: String(item.source ?? ""),
    line: Number(item.line) || 0, column: Number(item.column) || 0, category: String(item.category ?? ""),
    time: Number(item.time) || 0, kind: item.kind === "console" ? "console" : "script",
  };
}

/** Errors and warnings, each once with a count: errors first, then the most repeated. */
export function groupConsole(messages) {
  const groups = new Map();
  for (const raw of messages ?? []) {
    const message = normalizeMessage(raw);
    if (message.level !== "error" && message.level !== "warn") continue;
    const key = `${message.level}\u0000${message.text}\u0000${message.source}\u0000${message.line}`;
    const group = groups.get(key);
    if (group) {
      group.count++;
      group.first = Math.min(group.first, message.time || group.first);
      group.last = Math.max(group.last, message.time);
      continue;
    }
    groups.set(key, { ...message, count: 1, first: message.time, last: message.time, explanation: explain(message.text) });
  }
  return [...groups.values()].sort((a, b) => ((a.level === "error" ? 0 : 1) - (b.level === "error" ? 0 : 1)) || (b.count - a.count) || (a.first - b.first));
}

const clock = ms => (ms ? new Date(ms).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC") : "");

/** One group as a developer wants it pasted into an issue. */
export function developerText(group, { url = "", includeSensitive = false } = {}) {
  const scrub = text => (includeSensitive ? String(text) : redactText(text));
  const where = group.source ? `${scrub(group.source)}${group.line ? `:${group.line}${group.column ? `:${group.column}` : ""}` : ""}` : "";
  return [
    `[${group.level}] ${scrub(group.text)}`,
    where ? `  at ${where}` : null,
    group.category ? `  category: ${group.category}` : null,
    `  seen ${plural(group.count, "time")}${group.first ? `, first ${clock(group.first)}` : ""}${group.count > 1 && group.last ? `, last ${clock(group.last)}` : ""}`,
    url ? `  page: ${scrub(url)}` : null,
    group.explanation ? `  likely: ${group.explanation.title}` : null,
  ].filter(Boolean).join("\n");
}

/** The console as a text file. */
export function consoleText(groups, options = {}) {
  if (!groups.length) return "No errors or warnings.\n";
  return `${groups.map(group => developerText(group, options)).join("\n\n")}\n`;
}

/** The console as JSON. */
export function consoleJSON(groups, { url = "", includeSensitive = false } = {}) {
  const scrub = text => (includeSensitive ? String(text) : redactText(text));
  return {
    page: scrub(url),
    messages: groups.map(group => ({
      level: group.level, text: scrub(group.text), source: scrub(group.source), line: group.line, column: group.column,
      category: group.category, count: group.count, first: group.first ? new Date(group.first).toISOString() : null,
      last: group.last ? new Date(group.last).toISOString() : null, explanation: group.explanation,
    })),
  };
}

// MARK: Technology

/** Signatures: global names, script addresses, markers (CSS selectors the
 * page answers), headers and the generator tag. */
export const SIGNATURES = [
  { name: "React", kind: "framework", globals: ["React"], markers: ["[data-reactroot]"], version: "React.version" },
  { name: "Next.js", kind: "framework", globals: ["__NEXT_DATA__", "next"], markers: ["#__next", "script#__NEXT_DATA__"], scripts: [/\/_next\/static\//], headers: { "x-powered-by": /next\.js/i } },
  { name: "Vue", kind: "framework", globals: ["Vue", "__VUE__"], markers: ["[data-v-app]"], version: "Vue.version" },
  { name: "Nuxt", kind: "framework", globals: ["__NUXT__", "$nuxt"], markers: ["#__nuxt"], scripts: [/\/_nuxt\//] },
  { name: "Angular", kind: "framework", globals: ["ng", "getAllAngularRootElements"], markers: ["[ng-version]"], version: "attr:ng-version" },
  { name: "AngularJS", kind: "framework", globals: ["angular"], markers: ["[ng-app]", "[data-ng-app]"] },
  { name: "Svelte", kind: "framework", globals: ["__svelte"], markers: ["[data-svelte-h]", "[class*='svelte-']"] },
  { name: "SvelteKit", kind: "framework", globals: ["__sveltekit_dev"], markers: ["[data-sveltekit-preload-data]"], scripts: [/\/_app\/immutable\//] },
  { name: "Astro", kind: "framework", markers: ["astro-island"], generator: /^astro/i },
  { name: "Remix", kind: "framework", globals: ["__remixContext"] },
  { name: "Gatsby", kind: "framework", globals: ["___gatsby"], markers: ["#___gatsby"], generator: /gatsby/i },
  { name: "Ember", kind: "framework", globals: ["Ember", "EmberENV"] },
  { name: "Preact", kind: "framework", globals: ["preact"] },
  { name: "Solid", kind: "framework", globals: ["_$HY"] },
  { name: "Alpine.js", kind: "library", globals: ["Alpine"], markers: ["[x-data]"] },
  { name: "htmx", kind: "library", globals: ["htmx"], markers: ["[hx-get]", "[hx-post]"] },
  { name: "Hotwire Turbo", kind: "library", globals: ["Turbo"], markers: ["turbo-frame"] },
  { name: "jQuery", kind: "library", globals: ["jQuery"], scripts: [/jquery[.-]?\d*[\w.-]*\.js/i], version: "jQuery.fn.jquery" },
  { name: "Bootstrap", kind: "library", globals: ["bootstrap"], scripts: [/bootstrap(?:\.bundle)?(?:\.min)?\.js/i] },
  { name: "Tailwind CSS", kind: "library", markers: ["[class*='tw-']"], scripts: [/cdn\.tailwindcss\.com/] },
  { name: "WordPress", kind: "cms", globals: ["wp"], generator: /wordpress/i, scripts: [/\/wp-(?:content|includes)\//] },
  { name: "Drupal", kind: "cms", globals: ["Drupal"], generator: /drupal/i, headers: { "x-generator": /drupal/i } },
  { name: "Joomla", kind: "cms", globals: ["Joomla"], generator: /joomla/i },
  { name: "Ghost", kind: "cms", generator: /ghost/i },
  { name: "Hugo", kind: "cms", generator: /hugo/i },
  { name: "Jekyll", kind: "cms", generator: /jekyll/i },
  { name: "Squarespace", kind: "cms", globals: ["Squarespace"], generator: /squarespace/i },
  { name: "Wix", kind: "cms", globals: ["wixBiSession"], generator: /wix\.com/i, headers: { "x-wix-request-id": /./ } },
  { name: "Shopify", kind: "commerce", globals: ["Shopify"], scripts: [/cdn\.shopify\.com/], headers: { "x-shopid": /./ } },
  { name: "Webflow", kind: "cms", globals: ["Webflow"], generator: /webflow/i },
  { name: "Google Tag Manager", kind: "analytics", globals: ["google_tag_manager"], scripts: [/googletagmanager\.com\/gtm\.js/] },
  { name: "Google Analytics", kind: "analytics", globals: ["gtag", "ga"], scripts: [/google-analytics\.com|googletagmanager\.com\/gtag\/js/] },
  { name: "Matomo", kind: "analytics", globals: ["_paq", "Matomo"], scripts: [/matomo\.js|piwik\.js/] },
  { name: "Plausible", kind: "analytics", globals: ["plausible"], scripts: [/plausible\.io\/js/] },
  { name: "Segment", kind: "analytics", globals: ["analytics"], scripts: [/cdn\.segment\.com/] },
  { name: "Sentry", kind: "monitoring", globals: ["__SENTRY__", "Sentry"], scripts: [/browser\.sentry-cdn\.com|sentry\.io/] },
  { name: "Stripe", kind: "payments", globals: ["Stripe"], scripts: [/js\.stripe\.com/] },
  { name: "reCAPTCHA", kind: "security", globals: ["grecaptcha"], scripts: [/recaptcha/] },
  { name: "hCaptcha", kind: "security", globals: ["hcaptcha"], scripts: [/hcaptcha\.com/] },
];

/** Every global name a signature checks, for the page to answer. */
export const SIGNATURE_GLOBALS = [...new Set(SIGNATURES.flatMap(signature => signature.globals ?? []))];
/** Every marker selector, likewise. */
export const SIGNATURE_MARKERS = [...new Set(SIGNATURES.flatMap(signature => signature.markers ?? []))];

/** CDNs and hosts, from response headers. */
export const CDN_HEADERS = [
  { name: "Cloudflare", headers: { "cf-ray": /./, server: /cloudflare/i } },
  { name: "Fastly", headers: { "x-served-by": /cache-/i, "x-fastly-request-id": /./, via: /varnish|fastly/i } },
  { name: "Amazon CloudFront", headers: { "x-amz-cf-id": /./, via: /cloudfront/i } },
  { name: "Akamai", headers: { "x-akamai-transformed": /./, server: /akamai/i, "akamai-grn": /./ } },
  { name: "Vercel", headers: { "x-vercel-id": /./, server: /vercel/i } },
  { name: "Netlify", headers: { "x-nf-request-id": /./, server: /netlify/i } },
  { name: "GitHub Pages", headers: { "x-github-request-id": /./, server: /github\.com/i } },
  { name: "Fly.io", headers: { "fly-request-id": /./, server: /fly\/?/i } },
  { name: "Google Cloud", headers: { via: /1\.1 google/i, server: /^(gws|gse|esf|google frontend)$/i } },
  { name: "Azure Front Door", headers: { "x-azure-ref": /./ } },
  { name: "Bunny CDN", headers: { server: /bunnycdn/i, "cdn-requestid": /./ } },
];

function headerMap(headers) {
  if (!headers) return new Map();
  if (Array.isArray(headers)) return new Map(headers.map(({ name, value }) => [String(name).toLowerCase(), String(value ?? "")]));
  return new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value ?? "")]));
}

function headersMatch(map, wanted) {
  return Object.entries(wanted ?? {}).find(([name, pattern]) => map.has(name) && pattern.test(map.get(name)));
}

/**
 * What the page runs on: { server, poweredBy, cdn: [names], http,
 * frameworks: [{ name, kind, version, evidence }] }. `facts` is { headers,
 * protocol, globals: [names present], versions: { name: version },
 * markers: [selectors present], scripts: [addresses], generator }.
 */
export function detectTechnology(facts = {}) {
  const headers = headerMap(facts.headers);
  const globals = new Set(facts.globals ?? []);
  const markers = new Set(facts.markers ?? []);
  const scripts = (facts.scripts ?? []).map(String);
  const generator = String(facts.generator ?? "");
  const frameworks = [];
  for (const signature of SIGNATURES) {
    let evidence = null;
    const global = (signature.globals ?? []).find(name => globals.has(name));
    if (global) evidence = `window.${global}`;
    const marker = !evidence && (signature.markers ?? []).find(selector => markers.has(selector));
    if (marker) evidence = `page has ${marker}`;
    const script = !evidence && scripts.find(url => (signature.scripts ?? []).some(pattern => pattern.test(url)));
    if (script) evidence = `loads ${siteName(script) || "a script"}`;
    if (!evidence && signature.generator?.test(generator)) evidence = `generator "${generator.slice(0, 60)}"`;
    const header = !evidence && headersMatch(headers, signature.headers);
    if (header) evidence = `${header[0]} header`;
    if (!evidence) continue;
    frameworks.push({ name: signature.name, kind: signature.kind, version: String(facts.versions?.[signature.name] ?? "").slice(0, 24), evidence });
  }
  // A framework built on another names both (Next.js on React): keep both, the more specific first.
  const cdn = CDN_HEADERS.filter(entry => headersMatch(headers, entry.headers)).map(entry => entry.name);
  return {
    server: headers.get("server") ?? "",
    poweredBy: headers.get("x-powered-by") ?? "",
    cdn,
    http: httpVersion(facts.protocol),
    altSvc: /h3/.test(headers.get("alt-svc") ?? "") ? "Offers HTTP/3" : "",
    frameworks,
  };
}

// MARK: Page data

const ARTICLE = /^(?:Article|NewsArticle|BlogPosting|Report|TechArticle|ScholarlyArticle|AnalysisNewsArticle|OpinionNewsArticle|LiveBlogPosting|SocialMediaPosting)$/;
const PRODUCT = /^(?:Product|ProductGroup|IndividualProduct|ProductModel|Vehicle|Book)$/;
const EVENT = /Event$/;

function typesOf(node) {
  return [].concat(node?.["@type"] ?? []).map(type => String(type).replace(/^.*[/#:]/, "").trim());
}

/** Every node in parsed JSON-LD (arrays and @graph flattened). */
export function jsonldNodes(objects) {
  const out = [];
  const visit = (value, depth = 0) => {
    if (!value || depth > 6 || out.length > 200) return;
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
    if (typeof value !== "object") return;
    if (value["@type"]) out.push(value);
    if (value["@graph"]) visit(value["@graph"], depth + 1);
  };
  visit(objects);
  return out;
}

const textOf = value => {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join(", ");
  if (typeof value === "object") return textOf(value.name ?? value["@value"] ?? value.text ?? "");
  return "";
};

/**
 * What the page is, from its structured data: [{ kind: "article" |
 * "product" | "recipe" | "event", title, details: [[label, value]] }].
 * `recipe` is the recipe parser's answer (or null).
 */
export function structuredKinds({ jsonld = [], og = {}, recipe = null } = {}) {
  const found = [];
  const seen = new Set();
  const add = (kind, title, details) => {
    const key = `${kind}:${title}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ kind, title: String(title || "").slice(0, 200), details: details.filter(([, value]) => value) });
  };
  for (const node of jsonldNodes(jsonld)) {
    const types = typesOf(node);
    if (types.some(type => ARTICLE.test(type))) {
      add("article", textOf(node.headline ?? node.name), [["Author", textOf(node.author)], ["Published", textOf(node.datePublished)], ["Publisher", textOf(node.publisher)]]);
    } else if (types.some(type => PRODUCT.test(type))) {
      const offer = [].concat(node.offers ?? [])[0] ?? {};
      const price = textOf(offer.price ?? offer.lowPrice);
      add("product", textOf(node.name), [["Brand", textOf(node.brand)], ["Price", price ? `${price} ${textOf(offer.priceCurrency)}`.trim() : ""],
        ["Availability", textOf(offer.availability).replace(/^.*\//, "")], ["Rating", textOf(node.aggregateRating?.ratingValue)]]);
    } else if (types.some(type => EVENT.test(type))) {
      add("event", textOf(node.name), [["Starts", textOf(node.startDate)], ["Ends", textOf(node.endDate)], ["Where", textOf(node.location)]]);
    }
  }
  if (recipe?.title) {
    add("recipe", recipe.title, [["Serves", textOf(recipe.servings ?? recipe.yield)], ["Ingredients", recipe.ingredients?.length ? String(recipe.ingredients.length) : ""],
      ["Time", textOf(recipe.totalTime ?? recipe.time)]]);
  }
  const ogType = String(og["og:type"] ?? "").toLowerCase();
  const ogTitle = og["og:title"] ?? "";
  if (!found.length) {
    if (ogType === "article" || ogType.startsWith("article")) add("article", ogTitle, [["Author", og["article:author"]], ["Published", og["article:published_time"]]]);
    else if (ogType === "product" || ogType.startsWith("product")) add("product", ogTitle, [["Price", [og["product:price:amount"], og["product:price:currency"]].filter(Boolean).join(" ")]]);
    else if (ogType === "event") add("event", ogTitle, []);
  }
  return found;
}

/** Headings as an indented outline. */
export function outlineText(headings) {
  return (headings ?? []).map(({ level, text }) => `${"  ".repeat(Math.max(0, (Number(level) || 1) - 1))}H${level} ${String(text ?? "").trim() || "(empty)"}`).join("\n");
}

/** The page data export. */
export function pageDataJSON(data = {}, { includeSensitive = false } = {}) {
  const scrub = url => (includeSensitive ? String(url ?? "") : redactURL(url));
  return {
    url: scrub(data.url), title: data.title ?? "", description: data.description ?? "", canonical: scrub(data.canonical ?? ""),
    language: data.lang ?? "", feeds: (data.feeds ?? []).map(feed => ({ ...feed, href: scrub(feed.href) })),
    headings: data.headings ?? [], openGraph: data.og ?? {}, twitter: data.twitter ?? {},
    recognised: structuredKinds({ jsonld: data.jsonld, og: data.og, recipe: data.recipe }),
    structuredData: data.jsonld ?? [],
    links: (data.links ?? []).map(link => ({ ...link, href: scrub(link.href) })),
    images: (data.images ?? []).map(image => ({ ...image, src: scrub(image.src) })),
    tables: (data.tables ?? []).map(table => ({ caption: table.caption, rows: table.rows })),
  };
}

/** Links or images as a plain list, one address per line. */
export function addressList(items, key, { includeSensitive = false } = {}) {
  const seen = new Set();
  const lines = [];
  for (const item of items ?? []) {
    const url = includeSensitive ? String(item[key] ?? "") : redactURL(item[key]);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    lines.push(url);
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/** A short file name for a table: "table-2-prices.csv". */
export function tableFileName(table, index) {
  const slug = String(table?.caption ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32);
  return `table-${index + 1}${slug ? `-${slug}` : ""}.csv`;
}

// MARK: Accessibility

/** "rgb(1, 2, 3)" or "rgba(1, 2, 3, 0.5)" or "#abc" → { r, g, b, a } or null. */
export function parseColor(text) {
  const value = String(text ?? "").trim().toLowerCase();
  if (value === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  let match = value.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/);
  if (match) {
    let a = match[4] == null ? 1 : match[4].endsWith("%") ? parseFloat(match[4]) / 100 : parseFloat(match[4]);
    if (!Number.isFinite(a)) a = 1;
    return { r: +match[1], g: +match[2], b: +match[3], a: Math.max(0, Math.min(1, a)) };
  }
  match = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (match) {
    const hex = match[1].length === 3 ? [...match[1]].map(char => char + char).join("") : match[1];
    return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16), a: 1 };
  }
  return null;
}

/** `top` drawn over `bottom` (opaque). */
export function blend(top, bottom) {
  const a = top.a ?? 1;
  return { r: top.r * a + bottom.r * (1 - a), g: top.g * a + bottom.g * (1 - a), b: top.b * a + bottom.b * (1 - a), a: 1 };
}

function luminance({ r, g, b }) {
  const channel = value => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio between two opaque colours, 1–21. */
export function contrastRatio(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** The background behind text: its ancestors' colours, nearest first, over white. */
export function effectiveBackground(layers) {
  let color = { r: 255, g: 255, b: 255, a: 1 };
  for (const layer of [...(layers ?? [])].reverse()) {
    const parsed = typeof layer === "string" ? parseColor(layer) : layer;
    if (parsed && parsed.a > 0) color = blend(parsed, color);
  }
  return color;
}

/** Large text (WCAG): at least 24px, or 18.66px and bold. */
export const isLargeText = (size, weight) => size >= 24 || (size >= 18.66 && Number(weight) >= 700);

/** A text sample's contrast problem, or null. `sample` is { text, color, backgrounds, size, weight, image }. */
export function contrastProblem(sample) {
  if (sample?.image) return null; // text over a picture can't be judged from colours
  const background = effectiveBackground(sample?.backgrounds);
  const fg = parseColor(sample?.color);
  if (!fg) return null;
  const ratio = contrastRatio(blend(fg, background), background);
  const needed = isLargeText(Number(sample.size) || 16, sample.weight) ? 3 : 4.5;
  return ratio + 1e-9 < needed ? { text: String(sample.text ?? "").slice(0, 80), ratio: Math.round(ratio * 100) / 100, needed } : null;
}

/** Heading structure problems: no H1, several H1s, skipped levels, empty headings. */
export function headingProblems(headings) {
  const list = (headings ?? []).map(({ level, text }) => ({ level: Number(level) || 1, text: String(text ?? "").trim() }));
  const problems = [];
  if (!list.length) return ["The page has no headings, so it can't be skimmed by heading with a screen reader."];
  const ones = list.filter(item => item.level === 1).length;
  if (!ones) problems.push("There's no top-level heading (H1).");
  if (ones > 1) problems.push(`There are ${ones} top-level headings (H1); one is usual.`);
  let previous = 0;
  for (const item of list) {
    if (previous && item.level > previous + 1) problems.push(`"${item.text.slice(0, 50) || "(empty)"}" jumps from H${previous} to H${item.level}.`);
    previous = item.level;
  }
  const empty = list.filter(item => !item.text).length;
  if (empty) problems.push(`${plural(empty, "heading")} ${empty === 1 ? "has" : "have"} no text.`);
  return problems;
}

/**
 * The accessibility summary: { counts, missingAlt, contrast, headings,
 * unlabeled, lines }. `facts` is { images: [{ src, alt, decorative }],
 * samples, headings, fields: [{ type, name, labelled, placeholder }], lang }.
 */
export function accessibilityReport(facts = {}) {
  const missingAlt = (facts.images ?? []).filter(image => !image.decorative && (image.alt == null)).map(image => image.src);
  const contrast = (facts.samples ?? []).map(contrastProblem).filter(Boolean);
  const headings = headingProblems(facts.headings);
  const unlabeled = (facts.fields ?? []).filter(field => !field.labelled).map(field => ({
    type: field.type, name: field.name, placeholderOnly: !!field.placeholder,
  }));
  const lines = [];
  lines.push(missingAlt.length ? `${plural(missingAlt.length, "image")} without alt text` : "Every image has alt text");
  lines.push(contrast.length ? `${plural(contrast.length, "piece")} of text with low contrast` : "Text contrast looks fine");
  lines.push(headings.length ? `Heading structure: ${headings[0]}${headings.length > 1 ? ` (+${headings.length - 1} more)` : ""}` : "Headings are in order");
  lines.push(unlabeled.length ? `${plural(unlabeled.length, "form field")} without a label` : "Every form field has a label");
  if (!facts.lang) lines.push("The page doesn't say what language it's in");
  return {
    counts: { missingAlt: missingAlt.length, contrast: contrast.length, headings: headings.length, unlabeled: unlabeled.length, noLanguage: facts.lang ? 0 : 1 },
    missingAlt, contrast, headings, unlabeled, lines,
  };
}

/** The accessibility summary as a text file. */
export function accessibilityText(report, { url = "", includeSensitive = false } = {}) {
  const scrub = value => (includeSensitive ? String(value ?? "") : redactURL(value));
  const out = ["Accessibility summary", url ? `Page: ${scrub(url)}` : "", "", ...report.lines.map(line => `- ${line}`)];
  if (report.missingAlt.length) out.push("", "Images without alt text:", ...report.missingAlt.slice(0, 200).map(src => `  ${scrub(src)}`));
  if (report.contrast.length) out.push("", "Low contrast (ratio / needed):", ...report.contrast.slice(0, 200).map(item => `  ${item.ratio}:1 / ${item.needed}:1  "${item.text}"`));
  if (report.headings.length) out.push("", "Headings:", ...report.headings.map(line => `  ${line}`));
  if (report.unlabeled.length) out.push("", "Fields without a label:", ...report.unlabeled.map(field => `  ${field.type}${field.name ? ` "${field.name}"` : ""}${field.placeholderOnly ? " (placeholder only)" : ""}`));
  return `${out.filter((line, index) => line || index > 1).join("\n")}\n`;
}

// MARK: Zip

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const encoder = new TextEncoder();
export const toBytes = data => (data instanceof Uint8Array ? data : encoder.encode(String(data ?? "")));

function dosTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** A zip of `files` ([{ name, data: Uint8Array | string }]), stored without
 * compression (the bundle is small, and the pictures already compressed). */
export function zipStore(files, when = new Date()) {
  const { time, date } = dosTime(when);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(String(file.name).replace(/^\/+/, ""));
    const data = toBytes(file.data);
    const crc = crc32(data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 names
    lv.setUint16(8, 0, true); // stored
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 0x0314, true); // made by Unix, 2.0
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(38, (0o100644 << 16) >>> 0, true); // -rw-r--r--
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + end.length);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) { out.set(part, at); at += part.length; }
  return out;
}

/** Reads a stored zip back: [{ name, data }]. For the tests and the bundle preview. */
export function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const out = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("bad central directory");
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    const offset = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const localName = view.getUint16(offset + 26, true);
    const localExtra = view.getUint16(offset + 28, true);
    const data = bytes.subarray(offset + 30 + localName + localExtra, offset + 30 + localName + localExtra + size);
    if (crc32(data) !== crc) throw new Error(`bad checksum for ${name}`);
    out.push({ name, data });
    at += 46 + nameLength + extra + comment;
  }
  return out;
}

// MARK: The diagnostics bundle

/** The largest zip Report Issue can carry (its base64 stays under 1.5 MB). */
export const ATTACH_LIMIT = 1_100_000;

/** About how big a zip of these parts is. */
export function bundleSize(parts) {
  return 22 + parts.reduce((sum, part) => sum + 76 + 2 * toBytes(part.name).length + (part.size ?? toBytes(part.data).length), 0);
}

/** The bundle's README: what each part is and what was left out. */
export function bundleReadme({ site = "", parts = [], includeSensitive = false, includeForms = false, version = "", when = new Date() } = {}) {
  return [
    `Lima diagnostics bundle for ${site || "a page"}`,
    `Made ${when.toISOString()} by Lima ${version}`.trim(),
    "",
    ...parts.map(part => `${part.name}  ${bytesText(part.size ?? toBytes(part.data).length)}  ${part.label ?? ""}`.trimEnd()),
    "",
    includeSensitive ? "Includes cookies and sign-in headers." : "Cookies, sign-in headers (Authorization, Cookie, Set-Cookie) and tokens in addresses were removed.",
    includeForms ? "Includes what was typed in the page's forms." : "What was typed in the page's forms was removed.",
    "",
  ].join("\n");
}

/** A file name for an export: "lima-example.com-network-2026-12-10.har". */
export function exportName(site, what, extension, when = new Date()) {
  const day = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(when.getDate()).padStart(2, "0")}`;
  const safeSite = String(site || "page").replace(/[^\w.-]+/g, "-").slice(0, 60);
  return `lima-${safeSite}-${what}-${day}.${extension}`;
}
