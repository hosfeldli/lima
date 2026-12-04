/* Speculative loading: Lima opens the connection to a site you're about to
 * visit, so its page starts sooner. Two moments:
 *   - the highlighted result in Lima Search (before you press Return);
 *   - a link the pointer rests on for 120 ms (Firefox reports it through
 *     XULBrowserWindow.setOverLink, the address it shows at the bottom).
 *
 * Only the connection is made (DNS, TCP and TLS, through Necko's
 * speculativeConnect): nothing is requested, no cookie is sent and no page
 * runs. Each site is connected to at most once in 10 seconds, at most eight
 * in that time, and never while Firefox's own pre-connecting is off
 * (`network.http.speculative-parallel-limit` 0). Private windows connect
 * with their private origin attributes. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

export const PRECONNECT_EVERY_MS = 10_000;
export const PRECONNECT_LIMIT = 8;
export const HOVER_DWELL_MS = 120;
const recent = new Map();
const log = message => Services.console.logStringMessage(`[lima] speculative: ${message}`);

/** The origin to connect to for `url`, or null when Lima shouldn't (not
 * http(s), connected to lately, or too many lately). Updates `seen`. */
export function preconnectOrigin(url, { now = Date.now(), seen = recent, enabled = true } = {}) {
  if (!enabled || typeof url !== "string" || !/^https?:\/\//i.test(url)) return null;
  let origin;
  try { origin = new URL(url).origin; } catch { return null; }
  if (!origin || origin === "null") return null;
  for (const [key, at] of seen) if (now - at >= PRECONNECT_EVERY_MS) seen.delete(key);
  if (seen.has(origin) || seen.size >= PRECONNECT_LIMIT) return null;
  seen.set(origin, now);
  return origin;
}

const enabled = () => Services.prefs.getIntPref("network.http.speculative-parallel-limit", 6) > 0;

/** Opens a connection to `url`'s site, ahead of a click or Return. */
export function preconnect(win, url) {
  const origin = preconnectOrigin(url, { enabled: enabled() });
  if (!origin) return false;
  try {
    const uri = Services.io.newURI(origin);
    const privateBrowsingId = win && lazy.PrivateBrowsingUtils.isWindowPrivate(win) ? 1 : 0;
    const principal = Services.scriptSecurityManager.createContentPrincipal(uri, { privateBrowsingId });
    // Necko wants the window's docShell as callbacks (as the address bar passes); without it, it refuses.
    const callbacks = win?.docShell?.QueryInterface(Ci.nsIInterfaceRequestor) ?? null;
    Services.io.speculativeConnect(uri, principal, callbacks, false);
    win?.limaPreconnected?.push(origin);
    return true;
  } catch (error) {
    log(error);
    return false;
  }
}

export const LimaSpeculative = {
  /** The link under the pointer: connect once it has rested there a moment. */
  install(win) {
    const status = win.XULBrowserWindow;
    if (!status?.setOverLink || win.limaSpeculative) return;
    win.limaSpeculative = true;
    const original = status.setOverLink;
    let timer = null;
    // Override: Firefox shows the address of the link under the pointer;
    // Lima also connects to its site after 120 ms there. The status text is
    // Firefox's, unchanged.
    let pending = "";
    status.setOverLink = function (url, ...rest) {
      // The same link reported again (the pointer moved within it) keeps its timer.
      if (url !== pending) {
        win.clearTimeout(timer);
        timer = null;
        pending = url && /^https?:/i.test(url) ? url : "";
        if (pending) timer = win.setTimeout(() => { timer = null; pending = ""; preconnect(win, url); }, HOVER_DWELL_MS);
      }
      return original.call(this, url, ...rest);
    };
    win.addEventListener("unload", () => win.clearTimeout(timer), { once: true });
  },
};
