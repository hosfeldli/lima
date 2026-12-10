/* The shared site-fix list, pure so it's tested in Node.
 *
 * When "Try Again with Fewer Protections" makes a site load, Lima asks once
 * whether it may share that. If you say yes, it sends only the site's name
 * and which changes worked ({ site: "example.com", fix: "dns+tracking" }) to
 * Lima's report service: no address, no page, no install ID. Sites that
 * many people fixed the same way are published, signed with Lima's update
 * key, as stable/site-fixes.json beside the update feed, and fetched with
 * update checks. LimaSiteHealth then applies a known fix by itself when
 * that site fails to load, says so, and offers Undo. */

import { fixFor } from "./site-health.sys.mjs";

/** The changes a fix may name (relaxPlan's ids). */
export const FIX_IDS = ["adblock", "tracking", "dns", "connections"];
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function isSiteName(host) { return HOST.test(String(host ?? "")); }

/** "dns+tracking" ⇄ ["dns", "tracking"]: sorted, known ids only. */
export function fixName(changes) {
  return [...new Set((changes ?? []).filter(id => FIX_IDS.includes(id)))].sort().join("+");
}
export function fixChanges(name) {
  return String(name ?? "").split("+").filter(id => FIX_IDS.includes(id));
}

/** What sharing sends: the site and the fix, nothing else. Null when either
 * isn't something Lima would send (a local name, an IP address, no changes
 * beyond fresh connections). */
export function sharePayload(host, changes) {
  const site = String(host ?? "").toLowerCase().replace(/^www\./, "");
  const fix = fixName(changes);
  if (!isSiteName(site) || !fix || fix === "connections") return null;
  return { site, fix };
}

/** The verified site-fixes.json → { serial, sites: { host: { changes } } }, or null. */
export function parseSiteFixes(value) {
  if (!value || typeof value !== "object" || value.schemaVersion !== 1 || !Number.isInteger(value.serial)) return null;
  const sites = {};
  for (const [host, entry] of Object.entries(value.sites ?? {}).slice(0, 5000)) {
    const changes = fixChanges(typeof entry === "string" ? entry : entry?.fix);
    if (isSiteName(host) && changes.length) sites[host] = { changes };
  }
  return { serial: value.serial, sites };
}

/** The published fix for `host` (or a parent domain), or null. */
export function knownFixFor(list, host) {
  return list?.sites ? fixFor(list.sites, host) : null;
}

/** Builds site-fixes.json from the intake's counts ({ "site|fix": count }):
 * a site is listed with the fix most people shared, once at least
 * `minimum` did. Used by `release.sh site-fixes`. */
export function publishable(counts, { minimum = 3, serial = 1 } = {}) {
  const best = {};
  for (const [key, count] of Object.entries(counts ?? {})) {
    const [site, fix] = key.split("|");
    if (!isSiteName(site) || !fixChanges(fix).length || !Number.isFinite(count) || count < minimum) continue;
    if (!best[site] || count > best[site].count) best[site] = { fix: fixName(fixChanges(fix)), count };
  }
  return { schemaVersion: 1, serial, sites: Object.fromEntries(Object.entries(best).sort().map(([site, { fix }]) => [site, { fix }])) };
}
