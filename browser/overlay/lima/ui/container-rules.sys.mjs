/* Container rules and settings: the plain decisions LimaContainerRules and
 * LimaContainerPolicy follow, kept here so node can test them.
 *
 *  - Site rules ("Always open github.com in Work"): a site, its subdomains
 *    or a path, the most specific winning, and when a page load is reopened
 *    in another container (GET page loads only, never twice in a row).
 *  - Routing by source app, from Mini Lima's per-app rules.
 *  - Per-container settings: account label, toolbar tint, throwaway,
 *    stricter blocking, tracking protection, Forget on Close, secure DNS
 *    and a proxy.
 *  - The container setup as a file (names, colours, labels, settings,
 *    rules), for sync and for moving to another Mac: never cookies.
 *  - Passwords suggested per container, ⌃1–⌃5, and the chip's words. */

import { CONTAINER_COLORS, containerColor, containerName } from "./containers.sys.mjs";

// MARK: Site rules

export const RULE_KINDS = Object.freeze(["site", "subdomains", "path"]);
export const MAX_RULES = 500;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const cleanHost = host => String(host ?? "").trim().toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
const cleanPath = path => {
  let text = String(path ?? "").split(/[?#]/)[0];
  if (!text.startsWith("/")) text = `/${text}`;
  text = text.replace(/\/{2,}/g, "/").replace(/\/$/, "");
  return text.slice(0, 300);
};

/** What you typed in Settings, or a page's address, as a rule's place:
 * "github.com" (that site, with or without www), "*.github.com" (it and
 * every subdomain), "github.com/acme" (pages under that path). Returns
 * { host, kind, path } or null. `kind` overrides what the text implies. */
export function parseRuleInput(text, kind = null) {
  let value = String(text ?? "").trim();
  if (!value) return null;
  let wildcard = false;
  if (/^\*\./.test(value) || /^\./.test(value)) { wildcard = true; value = value.replace(/^\*?\./, ""); }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `https://${value}`;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = cleanHost(url.hostname);
  if (!HOST.test(host) || !host.includes(".") && host !== "localhost") return null;
  const path = cleanPath(url.pathname);
  let chosen = kind && RULE_KINDS.includes(kind) ? kind : wildcard ? "subdomains" : path && path !== "/" && path !== "" ? "path" : "site";
  if (chosen === "path" && (!path || path === "/")) chosen = "site";
  return { host, kind: chosen, path: chosen === "path" ? path : "" };
}

/** A saved rule list, cleaned: [{ host, kind, path, container }]. */
export function normalizeRules(list) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    const container = Number(item?.container);
    if (!Number.isInteger(container) || container <= 0) continue;
    const place = parseRuleInput(item?.kind === "path" ? `${item?.host ?? ""}${item?.path ?? ""}` : item?.host, item?.kind);
    if (!place) continue;
    const key = ruleKey(place);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...place, container });
    if (out.length >= MAX_RULES) break;
  }
  return out;
}

export const ruleKey = rule => `${rule.kind}:${rule.host}${rule.kind === "path" ? rule.path : ""}`;

/** Whether `rule` covers the page at `url`. */
export function ruleMatches(rule, url) {
  let parsed;
  try { parsed = new URL(String(url)); } catch { return false; }
  if (!/^https?:$/.test(parsed.protocol)) return false;
  const host = cleanHost(parsed.hostname);
  if (rule.kind === "subdomains") return host === rule.host || host.endsWith(`.${rule.host}`);
  if (host !== rule.host) return false;
  if (rule.kind === "site") return true;
  const path = cleanPath(parsed.pathname);
  return path === rule.path || path.startsWith(`${rule.path}/`);
}

/** The rule for `url`: a path beats a site, a site beats subdomains, and a
 * longer path or host beats a shorter one. */
export function matchRule(rules, url) {
  let best = null;
  const weight = rule => (rule.kind === "path" ? 2_000_000 + rule.path.length * 1000 : rule.kind === "site" ? 1_000_000 : 0) + rule.host.length;
  for (const rule of rules ?? []) {
    if (ruleMatches(rule, url) && (!best || weight(rule) > weight(best))) best = rule;
  }
  return best;
}

/** Adds or replaces the rule for the same place. */
export function upsertRule(rules, rule) {
  const key = ruleKey(rule);
  return normalizeRules([...(rules ?? []).filter(item => ruleKey(item) !== key), rule]);
}

export function removeRule(rules, rule) {
  const key = ruleKey(rule);
  return (rules ?? []).filter(item => ruleKey(item) !== key);
}

/** "github.com", "github.com and its subdomains", "github.com/acme". */
export function ruleLabel(rule) {
  if (rule.kind === "subdomains") return `${rule.host} and its subdomains`;
  if (rule.kind === "path") return `${rule.host}${rule.path}`;
  return rule.host;
}

/** What "Remember for this site" offers for the page at `url`: the site,
 * and its subdomains when it has a parent (docs.github.com → github.com). */
export function rulePlacesFor(url, baseDomain = null) {
  const page = parseRuleInput(url);
  if (!page) return [];
  const places = [{ host: page.host, kind: "site", path: "" }];
  const base = cleanHost(baseDomain ?? "");
  if (base && base !== page.host && page.host.endsWith(`.${base}`)) places.push({ host: base, kind: "subdomains", path: "" });
  else places.push({ host: page.host, kind: "subdomains", path: "" });
  return places;
}

// MARK: Routing

/** A tab a route opened carries how many routes led to it; routes within
 * this long of each other count as one chain (a sign-in redirect bouncing
 * between two sites whose rules name different containers), which stops
 * after ROUTE_CHAIN_LIMIT. Unrelated loads always route. */
export const ROUTE_WINDOW_MS = 10_000;
export const ROUTE_CHAIN_LIMIT = 3;

/**
 * Whether a top-level page load should be reopened in another container,
 * and which. `load`: { url, method, from (the tab's container), glance,
 * inCall, privateWindow, appContainer (a source app's rule, external links
 * only), chain: { count, at } (the routes that led to this tab, if a route
 * opened it) }. Returns { container, rule?, by: "site" | "app", host,
 * chain } or null (load where it is); `chain` is what the new tab carries.
 */
export function routeFor(load, rules, now = Date.now()) {
  if (!load || load.privateWindow || load.glance || load.inCall) return null;
  if (String(load.method ?? "GET").toUpperCase() !== "GET") return null;
  if (!/^https?:\/\//i.test(String(load.url ?? ""))) return null;
  const rule = matchRule(rules, load.url);
  const by = rule ? "site" : load.appContainer ? "app" : null;
  const container = rule ? rule.container : Number(load.appContainer) || 0;
  if (!by || !container || container === (Number(load.from) || 0)) return null;
  // A chain of routes (sign-in bouncing between two ruled sites) stops here.
  const count = load.chain && now - (Number(load.chain.at) || 0) < ROUTE_WINDOW_MS ? Number(load.chain.count) || 0 : 0;
  if (count >= ROUTE_CHAIN_LIMIT) return null;
  let host = "";
  try { host = cleanHost(new URL(load.url).hostname); } catch {}
  return { container, by, ...rule ? { rule } : {}, host, chain: { count: count + 1, at: now } };
}

/** Source-app rules for containers: { bundleId: { name, container } }. */
export function normalizeAppRules(raw) {
  const out = {};
  for (const [bundleId, rule] of Object.entries(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {})) {
    const container = Number(rule?.container);
    if (!bundleId || bundleId.length > 200 || !Number.isInteger(container) || container <= 0) continue;
    out[bundleId] = { name: String(rule?.name ?? bundleId).slice(0, 80), container };
  }
  return out;
}

// MARK: Suggestions

/** Whether to offer "Open in Work?" for a page: a confident learned
 * placement in a container other than the tab's, with no rule already and
 * not dismissed for this site. Never applied without a click. */
export function suggestionFor({ url, from = 0, placement = null, rules = [], dismissed = [], minConfidence = 0.6 } = {}) {
  if (!placement || !/^https?:/i.test(String(url ?? ""))) return null;
  const container = Number(placement.container);
  if (!container || container === Number(from)) return null;
  if ((Number(placement.confidence) || 0) < minConfidence) return null;
  if (matchRule(rules, url)) return null;
  const page = parseRuleInput(url);
  if (!page || dismissed.includes(page.host)) return null;
  return { container, host: page.host };
}

// MARK: Per-container settings

/** nsIRequest's TRR modes for each choice (off: TRR_DISABLED_MODE). */
export const TRR_MODE = Object.freeze({ default: null, increased: 2, max: 3, off: 1 });
export const PROXY_TYPES = Object.freeze(["http", "https", "socks", "socks4"]);

export const DEFAULT_SETTINGS = Object.freeze({
  label: "", tint: false, throwaway: false, adblock: "standard", tracking: "standard", forget: false, dns: "default", proxy: null, key: "",
});

/** A proxy from "socks5://127.0.0.1:9050" or "http://proxy:8080", or null. */
export function parseProxy(text) {
  if (text && typeof text === "object") return normalizeProxy(text);
  const value = String(text ?? "").trim();
  if (!value) return null;
  const match = /^(https?|socks5h?|socks4?):\/\/\[?([a-z0-9.:-]+?)\]?:(\d{1,5})\/?$/i.exec(value);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  const type = scheme.startsWith("socks5") || scheme === "socks" ? "socks" : scheme;
  return normalizeProxy({ type, host: match[2], port: Number(match[3]), remoteDNS: type === "socks" });
}

function normalizeProxy(proxy) {
  const type = PROXY_TYPES.includes(proxy?.type) ? proxy.type : null;
  const host = String(proxy?.host ?? "").trim().toLowerCase();
  const port = Number(proxy?.port);
  if (!type || !/^[a-z0-9.:-]{1,253}$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { type, host, port, remoteDNS: type.startsWith("socks") ? proxy.remoteDNS !== false : false };
}

export function proxyLabel(proxy) {
  if (!proxy) return "";
  const scheme = proxy.type === "socks" ? "socks5" : proxy.type;
  return `${scheme}://${proxy.host.includes(":") ? `[${proxy.host}]` : proxy.host}:${proxy.port}`;
}

/** One container's settings, cleaned. */
export function normalizeSettings(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  return {
    label: String(value.label ?? "").replace(/\s+/g, " ").trim().slice(0, 40),
    tint: value.tint === true,
    throwaway: value.throwaway === true,
    adblock: value.adblock === "strict" ? "strict" : "standard",
    tracking: value.tracking === "strict" ? "strict" : "standard",
    forget: value.forget === true,
    dns: Object.hasOwn(TRR_MODE, value.dns) ? value.dns : "default",
    proxy: parseProxy(value.proxy),
    key: /^[a-z0-9-]{8,64}$/i.test(String(value.key ?? "")) ? String(value.key) : "",
  };
}

/** Every container's settings: { id: settings }, positive ids only. */
export function normalizeAllSettings(raw) {
  const out = {};
  for (const [id, value] of Object.entries(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {})) {
    const number = Number(id);
    if (Number.isInteger(number) && number > 0) out[number] = normalizeSettings(value);
  }
  return out;
}

/** The account chip: "Work", or "Work · alice@corp" with a label. */
export function chipText({ name, label = "" } = {}) {
  const clean = String(label ?? "").trim();
  return clean ? `${containerName(name)} · ${clean}` : containerName(name);
}

/** Whether a request from a page on `pageSite` to `requestSite` (both
 * registrable domains) is third-party. */
export function isThirdParty(pageSite, requestSite) {
  const a = cleanHost(pageSite), b = cleanHost(requestSite);
  return !!a && !!b && a !== b;
}

// MARK: Throwaway containers

export const THROWAWAY_NAME = "Fresh Container";

// MARK: Keyboard

/** ⌃1–⌃5 (no other modifier): the container's place in the sidebar, 1–5, or 0. */
export function ctrlDigit(event) {
  if (!event?.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return 0;
  const match = /^Digit([1-5])$/.exec(String(event.code ?? ""));
  return match ? Number(match[1]) : 0;
}

// MARK: Moving a tab in

/** What moving a tab with typed input into a container does: "ask" (stay,
 * or open a copy), "move" (nothing to lose). */
export const moveChoice = ({ unsavedInput = false } = {}) => unsavedInput ? "ask" : "move";

// MARK: Passwords

/** The container tags of saved logins, cleaned: { guid: [ids] }. */
export function normalizeLoginTags(raw) {
  const out = {};
  for (const [guid, ids] of Object.entries(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {})) {
    if (!/^\{?[0-9a-f-]{8,64}\}?$/i.test(guid)) continue;
    const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map(Number).filter(id => Number.isInteger(id) && id >= 0))].slice(0, 20);
    if (list.length) out[guid] = list;
  }
  return out;
}

export function tagLogin(tags, guid, container) {
  const next = normalizeLoginTags(tags);
  const id = Number(container) || 0;
  next[guid] = [...new Set([...(next[guid] ?? []), id])];
  return next;
}

/**
 * The saved logins for a sign-in form in container `container`, in the
 * order to suggest them: the ones used in this container first, then ones
 * never tagged, then those used only in other containers. `fill` is what
 * fills by itself: this container's, or the untagged ones when it has
 * none; never another container's account.
 */
export function loginsForContainer(logins, tags, container) {
  const id = Number(container) || 0;
  const mine = [], open = [], others = [];
  for (const login of logins ?? []) {
    const tagged = tags?.[login.guid];
    if (!tagged?.length) open.push(login);
    else if (tagged.includes(id)) mine.push(login);
    else others.push(login);
  }
  return { suggest: [...mine, ...open, ...others], fill: mine.length ? mine : open };
}

// MARK: Storage per container

/** Totals by container and site from QuotaManager's usage ({ origin,
 * usage }, the origin carrying "^userContextId=N") and cookies ({ host,
 * userContextId }): { [container]: [{ site, bytes, cookies }] }, largest
 * first. `siteOf(host)` gives a registrable domain. */
export function storageBySite(usage = [], cookies = [], siteOf = host => cleanHost(host)) {
  const by = new Map();
  const entry = (container, site) => {
    const key = `${container}|${site}`;
    if (!by.has(key)) by.set(key, { container, site, bytes: 0, cookies: 0 });
    return by.get(key);
  };
  for (const item of usage) {
    const [origin, suffix = ""] = String(item.origin ?? "").split("^");
    const container = Number(/(?:^|&)userContextId=(\d+)/.exec(suffix)?.[1] ?? 0);
    if (/(?:^|&)privateBrowsingId=[1-9]/.test(suffix)) continue;
    let host;
    try { host = new URL(origin).hostname; } catch { continue; }
    if (!host) continue;
    entry(container, siteOf(host)).bytes += Number(item.usage) || 0;
  }
  for (const cookie of cookies) {
    if (cookie.privateBrowsingId) continue;
    const host = cleanHost(String(cookie.host ?? "").replace(/^\./, ""));
    if (!host) continue;
    entry(Number(cookie.userContextId) || 0, siteOf(host)).cookies++;
  }
  const out = {};
  for (const item of by.values()) (out[item.container] ??= []).push({ site: item.site, bytes: item.bytes, cookies: item.cookies });
  for (const list of Object.values(out)) list.sort((a, b) => b.bytes - a.bytes || b.cookies - a.cookies || a.site.localeCompare(b.site));
  return out;
}

// MARK: The container setup, for sync

export const SETUP_FORMAT = "lima-container-setup";
export const SETUP_VERSION = 1;

/**
 * The container setup as plain data, for Sync (LimaSync carries it inside
 * its end-to-end encrypted payload) and for moving to another Mac:
 * containers (name, colour, label, settings, a stable key), site rules and
 * source-app rules by container key. Never cookies, site data, passwords or
 * which tabs are open. The vault is listed so rules for it travel, but a
 * vault is never made by an import (it needs this Mac's Touch ID).
 * `containers`: [{ id, name, color, settings, vault? }].
 */
export function exportSetup({ containers = [], rules = [], appRules = {} } = {}) {
  const keyOf = new Map(containers.map(item => [item.id, item.settings?.key || `c${item.id}`]));
  const list = containers.filter(item => !item.settings?.throwaway).map(item => {
    const settings = normalizeSettings(item.settings);
    const { key: _key, throwaway: _throwaway, ...rest } = settings;
    return { key: keyOf.get(item.id), name: containerName(item.name), color: containerColor(item.color), ...item.vault ? { vault: true } : {}, settings: rest };
  });
  const kept = new Set(list.map(item => item.key));
  return {
    format: SETUP_FORMAT, version: SETUP_VERSION,
    containers: list,
    rules: normalizeRules(rules).flatMap(rule => kept.has(keyOf.get(rule.container)) ? [{ host: rule.host, kind: rule.kind, path: rule.path, container: keyOf.get(rule.container) }] : []),
    apps: Object.entries(normalizeAppRules(appRules)).flatMap(([bundleId, rule]) => kept.has(keyOf.get(rule.container))
      ? [{ bundleId, name: rule.name, container: keyOf.get(rule.container) }] : []),
  };
}

/** A setup read back, cleaned, or null if it isn't one. */
export function parseSetup(raw) {
  let value = raw;
  if (typeof raw === "string") { try { value = JSON.parse(raw); } catch { return null; } }
  if (!value || value.format !== SETUP_FORMAT || !Number.isInteger(value.version) || value.version > SETUP_VERSION) return null;
  const containers = [];
  const keys = new Set();
  for (const item of Array.isArray(value.containers) ? value.containers.slice(0, 100) : []) {
    const key = String(item?.key ?? "");
    if (!/^[a-z0-9-]{1,64}$/i.test(key) || keys.has(key)) continue;
    keys.add(key);
    const { key: _k, throwaway: _t, ...settings } = normalizeSettings(item.settings);
    containers.push({ key, name: containerName(item.name), color: containerColor(item.color), vault: item.vault === true, settings });
  }
  const rules = (Array.isArray(value.rules) ? value.rules : []).flatMap(rule => {
    if (!keys.has(String(rule?.container))) return [];
    const place = parseRuleInput(rule.kind === "path" ? `${rule.host}${rule.path}` : rule.host, rule.kind);
    return place ? [{ ...place, container: String(rule.container) }] : [];
  }).slice(0, MAX_RULES);
  const apps = (Array.isArray(value.apps) ? value.apps : []).flatMap(app => keys.has(String(app?.container)) && app.bundleId
    ? [{ bundleId: String(app.bundleId).slice(0, 200), name: String(app.name ?? app.bundleId).slice(0, 80), container: String(app.container) }] : []);
  return { containers, rules, apps };
}

/**
 * How an imported setup applies to this Mac's containers (`existing`:
 * [{ id, name, color, settings, vault? }]): containers matched by key, then
 * by name (ignoring case), are updated; the rest are made, except a vault,
 * which only matches this Mac's own. Rules and app rules map to local ids
 * once made (`resolve(key) → id`). Merges: nothing local is removed.
 */
export function importPlan(setup, existing = []) {
  const parsed = parseSetup(setup);
  if (!parsed) return null;
  const byKey = new Map(existing.filter(item => item.settings?.key).map(item => [item.settings.key, item]));
  const byName = new Map(existing.map(item => [containerName(item.name).toLowerCase(), item]));
  const update = [], create = [], skipped = [];
  const taken = new Set();
  for (const item of parsed.containers) {
    const local = byKey.get(item.key) ?? (item.vault ? existing.find(other => other.vault) : byName.get(item.name.toLowerCase()));
    if (local && !taken.has(local.id) && !!local.vault === item.vault) {
      taken.add(local.id);
      update.push({ id: local.id, key: item.key, name: item.name, color: item.color, settings: item.settings });
    } else if (item.vault) skipped.push(item.key);
    else create.push(item);
  }
  return { update, create, skipped, rules: parsed.rules, apps: parsed.apps };
}

export { CONTAINER_COLORS };
