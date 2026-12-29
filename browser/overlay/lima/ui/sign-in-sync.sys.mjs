/* Sharing a linked container's sign-ins (its cookies) and saved passwords
 * with your other Macs: what's sent, what's taken in, and who wins. Pure,
 * for the node tests; LimaSignInSync.sys.mjs reads and writes the browser,
 * PrivateRecords.swift keeps and seals the records
 * (docs/architecture/sync.md, Sign-ins and passwords).
 *
 * Cookies travel as ordinary cookies, with every attribute they had. Nothing
 * else about this Mac goes with them: a site that ties a sign-in to one
 * device, or doesn't accept it from another, asks you to sign in there, and
 * that's the end of it. Passkeys, client certificates, one-time codes and
 * cards are never read here.
 *
 * A record's id is the container's channel, U+0003, then what it's for. */

export const CHANNEL_END = "\u0003";
const SEP = "\u0001";
const MAX_VALUE = 8192;
/** A session cookie another Mac last changed longer ago than this isn't
 * taken in when a container is first linked: that session is long over. */
export const SESSION_AGE_MS = 7 * 86_400_000;

export function channelOf(id) {
  return String(id ?? "").split(CHANNEL_END)[0];
}

// MARK: Cookies

const text = value => String(value ?? "");
const cleanHost = host => /^\.?[a-z0-9_-]+(\.[a-z0-9_-]+)*$/i.test(host) || /^\[?[0-9a-f:.]+\]?$/i.test(host);

export function cookieID(channel, cookie) {
  const attributes = cookie.originAttributes ?? {};
  return channel + CHANNEL_END + [cookie.host, cookie.path || "/", cookie.name, text(attributes.partitionKey), text(attributes.firstPartyDomain)].join(SEP);
}

/** Milliseconds; an expiry in seconds (older Gecko) is scaled. */
const inMs = expiry => { const raw = Number(expiry) || 0; return raw && raw < 1e11 ? raw * 1000 : raw; };

/** A cookie as its record { i, v, t }, or null for one that never goes: a
 * private window's, one past its time, or one too big to be real. `cookie`
 * is LimaVault's exportCookies shape, with `changed` (ms). */
export function cookieRecord(channel, cookie, now = Date.now()) {
  if (!channel || !cookie?.host || typeof cookie.name !== "string" || cookie.originAttributes?.privateBrowsingId) return null;
  const expiry = cookie.session ? 0 : inMs(cookie.expiry);
  if (!cookie.session && expiry <= now) return null;
  if (text(cookie.value).length + cookie.name.length > MAX_VALUE) return null;
  const { partitionKey, firstPartyDomain } = cookie.originAttributes ?? {};
  return { i: cookieID(channel, cookie), t: Math.min(Number(cookie.changed) || now, now), v: {
    host: text(cookie.host), path: text(cookie.path || "/"), name: cookie.name, value: text(cookie.value),
    secure: !!cookie.secure, httpOnly: !!cookie.httpOnly, session: !!cookie.session, expiry,
    sameSite: Number(cookie.sameSite) || 0, schemeMap: Number(cookie.schemeMap) || 0, partitioned: !!cookie.partitioned,
    ...(partitionKey ? { partitionKey: text(partitionKey) } : {}), ...(firstPartyDomain ? { firstPartyDomain: text(firstPartyDomain) } : {}) } };
}

/** The cookie in a record from another Mac, checked, or null. Its id must be
 * its own, so a record can't stand for a different cookie. */
export function cookieFromRecord({ i, v } = {}, now = Date.now()) {
  if (!v || typeof v.host !== "string" || typeof v.name !== "string" || typeof v.value !== "string" || typeof v.path !== "string") return null;
  if (!cleanHost(v.host) || !v.path.startsWith("/") || v.value.length + v.name.length > MAX_VALUE || /[\u0000-\u001f\u007f;]/.test(v.name + v.value + v.path)) return null;
  if (![v.sameSite, v.schemeMap].every(Number.isInteger)) return null;
  if (!v.session && !(Number(v.expiry) > now)) return null;
  const cookie = { host: v.host, path: v.path, name: v.name, value: v.value, secure: !!v.secure, httpOnly: !!v.httpOnly, session: !!v.session,
    expiry: v.session ? 0 : Number(v.expiry), sameSite: v.sameSite, schemeMap: v.schemeMap, partitioned: !!v.partitioned,
    originAttributes: { ...(v.partitionKey ? { partitionKey: text(v.partitionKey) } : {}), ...(v.firstPartyDomain ? { firstPartyDomain: text(v.firstPartyDomain) } : {}) } };
  return cookieID(channelOf(i), cookie) === i ? cookie : null;
}

/** Whether two values are the same cookie for another Mac's purposes. Sites
 * push a cookie's expiry on with every page, so one that only moved by less
 * than a tenth of the time it has left isn't worth sending. */
export function sameCookie(a, b, now = Date.now()) {
  if (!a || !b) return false;
  const { expiry: before, ...restA } = a, { expiry: after, ...restB } = b;
  const keys = [...new Set([...Object.keys(restA), ...Object.keys(restB)])];
  if (keys.some(key => restA[key] !== restB[key])) return false;
  return before === after || Math.abs(after - before) < Math.max(0, before - now) / 10;
}

/** What to do with a cookie another Mac changed. `mine` is when it changed
 * here, if that hasn't gone out yet; `had`, whether this Mac shared it. */
export function cookieVerdict(change, { mine = 0, had = false } = {}) {
  if (mine > change.t) return "keep";
  if (change.v) return "apply";
  return had ? "remove" : "keep";
}

const newest = records => {
  // A sign-in is in a site's HttpOnly cookies; the rest is mostly counters,
  // which change on every page and say nothing about when you signed in.
  const locked = records.filter(record => record.v.httpOnly);
  return Math.max(...(locked.length ? locked : records).map(record => record.t));
};

/** A container linked, or sharing turned on: this Mac's cookies there meet
 * the other Macs'. Site by site, the later sign-in wins whole, since half of
 * one session and half of another is neither. `siteOf(host)` is the
 * registrable domain. Nothing here is removed. */
export function planTakeIn(local, remote, siteOf, now = Date.now()) {
  const sites = new Map();
  const put = (record, side) => {
    const site = siteOf(record.v.host.replace(/^\./, ""));
    if (!sites.has(site)) sites.set(site, { local: [], remote: [] });
    sites.get(site)[side].push(record);
  };
  for (const record of local) put(record, "local");
  for (const record of remote) if (record.v && !(record.v.session && record.t < now - SESSION_AGE_MS)) put(record, "remote");
  const apply = [], send = [];
  for (const side of sites.values()) {
    if (!side.remote.length) send.push(...side.local);
    else if (!side.local.length || newest(side.remote) >= newest(side.local)) apply.push(...side.remote);
    else send.push(...side.local.map(record => ({ ...record, t: now })));
  }
  return { apply, send };
}

// MARK: Saved passwords

export function loginID(channel, login) {
  return channel + CHANNEL_END + [login.origin, login.httpRealm == null ? "" : `r${login.httpRealm}`, login.username].join(SEP);
}

/** A saved login ({ origin, formActionOrigin, httpRealm, username, password,
 * usernameField, passwordField, changed }) as its record, or null. Websites'
 * only, never Firefox's own. */
export function loginRecord(channel, login) {
  if (!channel || !/^https?:\/\//.test(text(login?.origin)) || !login.password) return null;
  const changed = Number(login.changed) || 0;
  return { i: loginID(channel, login), t: changed, v: { origin: text(login.origin), formActionOrigin: login.formActionOrigin ?? null,
    httpRealm: login.httpRealm ?? null, username: text(login.username), password: text(login.password),
    usernameField: text(login.usernameField), passwordField: text(login.passwordField), changed } };
}

/** The login in a record from another Mac, checked, or null. */
export function loginFromRecord({ i, v } = {}) {
  if (!v || !/^https?:\/\/[^/?#\s]+$/.test(text(v.origin)) || typeof v.username !== "string" || typeof v.password !== "string" || !v.password) return null;
  for (const part of [v.formActionOrigin, v.httpRealm]) if (part != null && typeof part !== "string") return null;
  if ((v.formActionOrigin == null) === (v.httpRealm == null)) return null;
  if ([v.username, v.password, v.formActionOrigin, v.httpRealm, v.usernameField, v.passwordField].some(part => text(part).length > 4096 || /[\u0000\r\n]/.test(text(part)))) return null;
  const login = { origin: v.origin, formActionOrigin: v.formActionOrigin ?? null, httpRealm: v.httpRealm ?? null, username: v.username, password: v.password,
    usernameField: text(v.usernameField), passwordField: text(v.passwordField), changed: Math.max(0, Number(v.changed) || 0) };
  return loginID(channelOf(i), login) === i ? login : null;
}

/** What to do with a login another Mac changed, for container `container`
 * here. `logins` are this Mac's, each with its `tags` (the containers it's
 * used in). Returns { action, login? }:
 *   add; update (this container's, and theirs changed later);
 *   remove, or untag when another container here uses it too;
 *   send: this Mac's password changed later, so it goes back;
 *   apart: saved here outside this container. Firefox keeps one login per
 *     site and user name, so taking theirs in would change that one: left be;
 *   none. */
export function planLogin(change, logins, container, { had = false } = {}) {
  const channel = channelOf(change.i);
  const same = logins.filter(login => loginID(channel, login) === change.i);
  const mine = same.filter(login => login.tags?.includes(container)).sort((a, b) => b.changed - a.changed)[0];
  if (!change.v) {
    if (!mine || !had) return { action: "none" };
    if (mine.changed > change.t) return { action: "send", login: mine };
    return { action: mine.tags.length > 1 ? "untag" : "remove", login: mine };
  }
  const theirs = loginFromRecord(change);
  if (!theirs) return { action: "none" };
  if (!mine) return { action: same.length ? "apart" : "add" };
  if (mine.changed > theirs.changed) return { action: "send", login: mine };
  const equal = ["formActionOrigin", "password", "usernameField", "passwordField", "changed"].every(key => (mine[key] ?? null) === (theirs[key] ?? null));
  return { action: equal ? "none" : "update", login: mine };
}

// MARK: A page that was signed out

/** Whether a cookie taken in may be a sign-in the open pages didn't have:
 * one only the site can read, new in the container. */
export function mayBeSignIn(cookie, hadOne) {
  return !!cookie?.httpOnly && !hadOne;
}

/** Whether an open page may load again by itself to show it: only behind
 * other tabs, untouched, with no typed text, sound, video or call, and at
 * most once in ten minutes. Everything else waits for you. */
export function mayRefresh({ visible = true, loaded = false, call = true, media = true, touched = true, typed = true, asks = true, posted = true, last = 0 } = {}, now = Date.now()) {
  return loaded && !visible && !call && !media && !touched && !typed && !asks && !posted && now - last > 10 * 60_000;
}
