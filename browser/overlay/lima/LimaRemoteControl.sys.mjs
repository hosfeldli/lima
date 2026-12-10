/* Marionette or the Remote Agent can run chrome-privileged script for
 * whoever started the browser with --marionette / --remote-debugging-port.
 * Release builds (lima.release.hardened) never hand such a session your
 * runtime: the bridge then runs only an isolated runtime, one with its own
 * data folder and key file (how Lima's packaged tests run), never yours.
 *
 * `enabled` is read, not just `running`: command-line handling sets it before
 * any window opens, while the server only starts listening late in startup,
 * after the app lock and the hang watch have already started the bridge.
 * lima-host checks the engine's launch arguments too (RemoteControlGuard.swift).
 * Neither is a hard boundary against code that can already launch Lima. */

const YOUR_DATA = "Library/Application Support/Lima Browser";

function lexical(path) {
  const parts = [];
  for (const part of String(path).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return "/" + parts.join("/");
}

const within = (path, folder) => path === folder || path.startsWith(folder + "/");

/** Pure: whether LIMA_DATA_DIR and LIMA_KEY_FILE name a runtime that holds
 * nothing of yours. `canonical` resolves symlinks (identity in tests). */
export function isolatedRuntime({ dataDir, keyFile, home, canonical = lexical }) {
  if (!keyFile || !dataDir || !String(dataDir).startsWith("/")) return false;
  const yours = canonical(lexical(`${home}/${YOUR_DATA}`));
  const data = canonical(lexical(dataDir));
  const key = canonical(lexical(keyFile));
  return !within(data, yours) && !within(yours, data) && !within(key, yours);
}

/** Pure: whether any of these signals means remote control is on. */
export function remoteControlOn({ marionette = {}, agent = {}, automation = false, env = {} } = {}) {
  return !!(marionette.enabled || marionette.running || agent.enabled || agent.running || automation || env.MOZ_MARIONETTE);
}

function component(url, name, contract, iface) {
  try { return ChromeUtils.importESModule(url)[name]; } catch {}
  try { return Cc[contract].getService(Ci[iface]); } catch {}
  return {};
}

function read(object, key) {
  try { return !!object?.[key]; } catch { return false; }
}

function environment(name) {
  try { return Services.env.exists(name) ? Services.env.get(name) : ""; } catch { return ""; }
}

/** Gecko: the path with symlinks resolved (its longest existing ancestor). */
function canonical(path) {
  try {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(path);
    const rest = [];
    let existing = file;
    while (existing && !existing.exists()) { rest.unshift(existing.leafName); existing = existing.parent; }
    if (!existing) return path;
    const resolved = existing.clone();
    resolved.normalize();
    for (const part of rest) resolved.append(part);
    return resolved.path;
  } catch { return path; }
}

export const LimaRemoteControl = {
  hardened() {
    return Services.prefs.getBoolPref("lima.release.hardened", false);
  },

  active() {
    const marionette = component("chrome://remote/content/components/Marionette.sys.mjs", "Marionette", "@mozilla.org/remote/marionette;1", "nsIMarionette");
    const agent = component("chrome://remote/content/components/RemoteAgent.sys.mjs", "RemoteAgent", "@mozilla.org/remote/agent;1", "nsIRemoteAgent");
    return remoteControlOn({
      marionette: { enabled: read(marionette, "enabled"), running: read(marionette, "running") },
      agent: { enabled: read(agent, "enabled"), running: read(agent, "running") },
      automation: (() => { try { return Cu.isInAutomation; } catch { return false; } })(),
      env: { MOZ_MARIONETTE: environment("MOZ_MARIONETTE") },
    });
  },

  isolated() {
    let home = "";
    try { home = Services.dirsvc.get("Home", Ci.nsIFile).path; } catch {}
    return isolatedRuntime({ dataDir: environment("LIMA_DATA_DIR"), keyFile: environment("LIMA_KEY_FILE"), home, canonical });
  },

  /** Why the bridge must not run now, or null. Checked on every request. */
  refusal() {
    if (!this.hardened() || !this.active() || this.isolated()) return null;
    return "Lima’s runtime is unavailable while the browser is under remote control.";
  },
};
