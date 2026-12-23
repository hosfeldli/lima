/* Feature flags: LimaFlags.enabled("name") for every round 8 feature and
 * anything newer. The rules are in ui/flags.sys.mjs: the signed remote
 * switch (verified by the runtime against the update key pinned in
 * Lima.app, fetched only with update checks), features an error boundary
 * switched off, this Mac's overrides, the beta channel and defaults.
 *
 * Settings → About Lima → Diagnostics and support lists every flag, where its
 * state comes from, this Mac's code (for turning a feature on for one Mac
 * from the switch; it's never sent anywhere) and the channel. */

import { FLAGS, enabledSelectors, isMacCode, listFlags, newMacCode, parseSwitches, readOverrides, resolveFlag } from "resource://lima/ui/flags.sys.mjs";
import { readTripped } from "resource://lima/ui/boundary.sys.mjs";

export const OVERRIDES_PREF = "lima.flags.overrides";
export const CHANNEL_PREF = "lima.flags.channel";
export const MAC_PREF = "lima.flags.macCode";
export const TRIPPED_PREF = "lima.boundary.off";
/** The last verified switches, so they hold from the first moment of the next launch. */
export const SWITCHES_PREF = "lima.flags.switches";
/** Shared with content processes: cleanup rules the switch turned off. */
export const RULES_KEY = "lima:disabledRules";

let remote = null;
let build = null;
const listeners = new Set();

/** Lima's build number (CFBundleVersion), read once from Lima.app. */
export function limaBuild() {
  if (build != null) return build;
  build = 0;
  try {
    const plist = Services.dirsvc.get("GreD", Ci.nsIFile).parent;
    plist.append("Info.plist");
    const stream = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(Ci.nsIFileInputStream);
    stream.init(plist, 0x01, 0, 0);
    const scriptable = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(Ci.nsIScriptableInputStream);
    scriptable.init(stream);
    const data = scriptable.read(Math.min(stream.available(), 512 * 1024));
    scriptable.close();
    const match = /<key>CFBundleVersion<\/key>\s*<string>(\d+)<\/string>/.exec(data);
    if (match) build = Number(match[1]);
  } catch {}
  return build;
}

function readRemote() {
  if (remote) return remote;
  try { remote = parseSwitches(JSON.parse(Services.prefs.getStringPref(SWITCHES_PREF, ""))); } catch { remote = null; }
  return remote;
}

function context() {
  return {
    remote: readRemote(),
    overrides: readOverrides(Services.prefs.getStringPref(OVERRIDES_PREF, "")),
    tripped: readTripped(Services.prefs.getStringPref(TRIPPED_PREF, ""), limaBuild()),
    channel: Services.prefs.getStringPref(CHANNEL_PREF, "stable") === "beta" ? "beta" : "stable",
    macCode: LimaFlags.macCode(),
    build: limaBuild(),
  };
}

function shareRules() {
  try {
    const rules = LimaFlags.enabled("filter-switches") ? readRemote()?.rules ?? [] : [];
    Services.ppmm.sharedData.set(RULES_KEY, rules);
    Services.ppmm.sharedData.flush();
  } catch {}
}

function changed() {
  shareRules();
  for (const listener of listeners) { try { listener(); } catch (error) { Cu.reportError(error); } }
  Services.obs.notifyObservers(null, "lima-flags-changed");
}

export const LimaFlags = {
  FLAGS,

  start() {
    shareRules();
    for (const pref of [OVERRIDES_PREF, CHANNEL_PREF, TRIPPED_PREF]) Services.prefs.addObserver(pref, changed);
  },

  /** Whether `name` is on here and now. Never throws. */
  enabled(name) {
    try { return resolveFlag(name, context()).enabled; } catch { return true; }
  },

  /** { enabled, source }. */
  state(name) { return resolveFlag(name, context()); },

  /** Every flag, for Diagnostics. */
  list() {
    const ctx = context();
    return { flags: listFlags(ctx), channel: ctx.channel, macCode: ctx.macCode, build: ctx.build,
      switchSerial: ctx.remote?.serial ?? null, disabledRules: ctx.remote?.rules ?? [] };
  },

  /** This Mac's random code; made the first time it's asked for. */
  macCode() {
    let code = Services.prefs.getStringPref(MAC_PREF, "");
    if (!isMacCode(code)) {
      code = newMacCode(() => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32);
      Services.prefs.setStringPref(MAC_PREF, code);
    }
    return code;
  },

  /** This Mac's override: true, false, or null to follow the default. */
  setOverride(name, value) {
    const overrides = readOverrides(Services.prefs.getStringPref(OVERRIDES_PREF, ""));
    if (value === null || value === undefined) delete overrides[name];
    else overrides[name] = !!value;
    if (Object.keys(overrides).length) Services.prefs.setStringPref(OVERRIDES_PREF, JSON.stringify(overrides));
    else Services.prefs.clearUserPref(OVERRIDES_PREF);
  },

  setChannel(channel) {
    if (channel === "beta") Services.prefs.setStringPref(CHANNEL_PREF, "beta");
    else Services.prefs.clearUserPref(CHANNEL_PREF);
  },

  /** The runtime's verified switches.json (or null). An older serial than
   * the one kept is ignored, so a replayed file can't undo a newer switch. */
  setRemote(value) {
    const parsed = parseSwitches(value);
    if (!parsed) return false;
    const current = readRemote();
    if (current && parsed.serial < current.serial) return false;
    if (current && parsed.serial === current.serial && JSON.stringify(current) === JSON.stringify(parsed)) return false;
    remote = parsed;
    Services.prefs.setStringPref(SWITCHES_PREF, JSON.stringify(value));
    changed();
    return true;
  },

  /** Cleanup selectors in `group` that the switch hasn't turned off. */
  selectors(group, selectors) {
    return enabledSelectors(group, selectors, this.enabled("filter-switches") ? readRemote()?.rules : []);
  },

  onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },

  /** Lima's own tests. */
  resetForTests() { remote = null; Services.prefs.clearUserPref(SWITCHES_PREF); changed(); },
};
