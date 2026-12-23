/* Lima's feature flags (LimaFlags), pure so they're tested in Node.
 *
 * Each flag has a default. Whether it's on, strongest first:
 *   1. the signed remote switch (stable/switches.json in the update feed)
 *      turning it off: a kill switch for a feature that misbehaves;
 *   2. a feature switched off by its error boundary (LimaBoundary);
 *   3. this Mac's own override (Settings → About → Diagnostics);
 *   4. the remote switch turning it on, for the beta channel or for
 *      particular Macs (by the random code this Mac shows in Diagnostics;
 *      nothing is ever sent to learn it);
 *   5. the beta channel, for flags marked `beta`;
 *   6. the default.
 *
 * The remote switch can also turn off a named filter rule: a group of
 * search-page cleanup rules ("search-clean/google/ads") or one selector in
 * it ("search-clean/google/ads/#tads"). */

/** Round 8 features and anything newer: name → definition. */
export const FLAGS = [
  { name: "safe-start", title: "Safe start after two failed launches", default: true },
  { name: "auto-rollback", title: "Put the previous version back when an update won't start", default: true },
  { name: "update-snapshots", title: "Snapshots of your data before updates and migrations", default: true },
  { name: "known-site-fixes", title: "Known fixes for sites that won't load", default: true },
  { name: "site-fix-sharing", title: "Offer to share which site fix worked", default: true },
  { name: "slow-traces", title: "Record a short trace when Lima starts or switches tabs slowly", default: true },
  { name: "error-boundaries", title: "Switch off a feature that keeps failing", default: true },
  { name: "filter-switches", title: "Remote switch for Hide on Pages rules", default: true },
  { name: "beta-preview", title: "Beta: features still being tried", default: false, beta: true },
];

export const CHANNELS = ["stable", "beta"];
const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAC_CODE = /^[0-9a-f]{8}$/;
const RULE = /^[a-z0-9-]+(?:\/[a-z0-9-]+){1,2}(?:\/[^\n\r]{1,200})?$/;

export function definition(name, flags = FLAGS) {
  return flags.find(flag => flag.name === name) ?? null;
}

/** A random code for this Mac ("3fa1c02b"), kept locally. */
export function newMacCode(random = Math.random) {
  return Array.from({ length: 8 }, () => Math.floor(random() * 16).toString(16)).join("");
}

export function isMacCode(code) { return MAC_CODE.test(String(code ?? "")); }

/** The verified switches.json (already checked against the pinned key by the
 * runtime) → { serial, features: { name: { state, macs, channels, builds } },
 * rules: [name] }, or null when it isn't one. Unknown parts are dropped. */
export function parseSwitches(value) {
  if (!value || typeof value !== "object" || value.schemaVersion !== 1 || !Number.isInteger(value.serial)) return null;
  const features = {};
  for (const [name, raw] of Object.entries(value.features ?? {})) {
    if (!NAME.test(name)) continue;
    const entry = typeof raw === "string" ? { state: raw } : raw;
    if (!entry || !["on", "off"].includes(entry.state)) continue;
    const macs = Array.isArray(entry.macs) ? entry.macs.filter(isMacCode) : null;
    const channels = Array.isArray(entry.channels) ? entry.channels.filter(channel => CHANNELS.includes(channel)) : null;
    const builds = Array.isArray(entry.builds) && entry.builds.length === 2 && entry.builds.every(Number.isInteger) ? entry.builds : null;
    features[name] = { state: entry.state, ...(macs ? { macs } : {}), ...(channels ? { channels } : {}), ...(builds ? { builds } : {}) };
  }
  const rules = (Array.isArray(value.rules) ? value.rules : []).filter(rule => typeof rule === "string" && RULE.test(rule)).slice(0, 500);
  return { serial: value.serial, features, rules };
}

/** Whether a remote entry applies to this Mac, channel and build. */
export function applies(entry, { macCode = "", channel = "stable", build = 0 } = {}) {
  if (!entry) return false;
  if (entry.macs && !entry.macs.includes(macCode)) return false;
  if (entry.channels && !entry.channels.includes(channel)) return false;
  if (entry.builds && (build < entry.builds[0] || build > entry.builds[1])) return false;
  return true;
}

/** { enabled, source } for `name`. `overrides`: { name: true|false } set on
 * this Mac; `tripped`: { name: … } switched off by a boundary. */
export function resolveFlag(name, { flags = FLAGS, overrides = {}, tripped = {}, remote = null, channel = "stable", macCode = "", build = 0 } = {}) {
  const flag = definition(name, flags);
  const entry = remote?.features?.[name];
  const context = { macCode, channel, build };
  if (entry?.state === "off" && applies(entry, context)) return { enabled: false, source: "remote" };
  if (tripped && Object.hasOwn(tripped, name)) return { enabled: false, source: "boundary" };
  if (overrides && typeof overrides[name] === "boolean") return { enabled: overrides[name], source: "override" };
  if (entry?.state === "on" && applies(entry, context)) return { enabled: true, source: "remote" };
  if (flag?.beta && channel === "beta") return { enabled: true, source: "beta" };
  // A name nobody defined (an older Lima reading a newer feature's flag) is on,
  // so a feature only ever goes off because something said so.
  return { enabled: flag ? !!flag.default : true, source: "default" };
}

/** Every defined flag with its state, for Diagnostics. Remote entries for
 * flags this version doesn't know are listed too. */
export function listFlags(context = {}) {
  const flags = context.flags ?? FLAGS;
  const names = [...flags.map(flag => flag.name), ...Object.keys(context.remote?.features ?? {}).filter(name => !definition(name, flags))];
  return names.map(name => {
    const flag = definition(name, flags);
    return { name, title: flag?.title ?? name, default: flag ? !!flag.default : true, beta: !!flag?.beta, ...resolveFlag(name, context) };
  });
}

/** Reads the overrides pref: { name: bool }. */
export function readOverrides(text) {
  try {
    const value = JSON.parse(text || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([name, on]) => NAME.test(name) && typeof on === "boolean"));
  } catch { return {}; }
}

/** Whether a cleanup rule is switched off: the name itself, or a group it's in.
 * `rule` is "search-clean/google/ads/#tads"; "search-clean/google/ads" or
 * "search-clean/google" in `disabled` covers it. */
export function ruleDisabled(rule, disabled) {
  if (!disabled?.length) return false;
  const name = String(rule ?? "");
  return disabled.some(item => name === item || name.startsWith(item + "/"));
}

/** `selectors` for one rule group without the ones switched off. */
export function enabledSelectors(group, selectors, disabled) {
  if (!disabled?.length) return selectors;
  if (ruleDisabled(group, disabled)) return [];
  return selectors.filter(selector => !ruleDisabled(`${group}/${selector}`, disabled));
}
