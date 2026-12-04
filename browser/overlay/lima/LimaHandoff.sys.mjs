/* Handoff: your iPhone and iPad can pick up the page you're on in Lima.
 *
 * Off until you turn it on (Settings → Browsing → Advanced). While it's on,
 * Lima tells macOS which web page the front regular window shows, as a
 * standard web-browsing NSUserActivity with its address; macOS offers it to
 * your other devices while Lima is the app you're using, and they open it
 * in Safari. Never for private windows, Lima's own pages or anything that
 * isn't http(s).
 *
 * Gecko has no Handoff API, so this calls Foundation through js-ctypes and
 * the Objective-C runtime, in the browser process (whose app identity and
 * signature Handoff needs). No timer and nothing in the background: it
 * changes only when you switch tabs, windows or pages, and when Lima quits
 * the activity goes with it. Receiving Handoff is Gecko's own
 * (MacApplicationDelegate continueUserActivity). */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  ctypes: "resource://gre/modules/ctypes.sys.mjs",
});

export const HANDOFF_PREF = "lima.handoff.enabled";
const BROWSING_WEB = "NSUserActivityTypeBrowsingWeb";

function log(message) {
  dump(`[lima] handoff: ${message}\n`);
}

/** The address Handoff may offer for a page, or null. */
export function handoffAddress(spec) {
  try {
    const url = new URL(String(spec ?? ""));
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.href.length <= 4000 ? url.href : null;
  } catch {
    return null;
  }
}

/** A few Foundation calls through objc_msgSend, each with its exact type. */
class Foundation {
  constructor() {
    const { ctypes } = lazy;
    this.lib = ctypes.open("/usr/lib/libobjc.A.dylib");
    const id = ctypes.voidptr_t;
    const declare = (returns, ...args) => this.lib.declare("objc_msgSend", ctypes.default_abi, returns, id, ctypes.voidptr_t, ...args);
    this.getClass = this.lib.declare("objc_getClass", ctypes.default_abi, id, ctypes.char.ptr);
    this.selector = this.lib.declare("sel_registerName", ctypes.default_abi, ctypes.voidptr_t, ctypes.char.ptr);
    this.send = declare(id);
    this.sendObject = declare(id, id);
    this.sendVoid = declare(ctypes.void_t);
    this.sendVoidObject = declare(ctypes.void_t, id);
    this.sendCString = declare(id, ctypes.char.ptr);
    this.sendUTF8 = declare(ctypes.char.ptr);
    this.selectors = new Map();
  }

  sel(name) {
    if (!this.selectors.has(name)) this.selectors.set(name, this.selector(name));
    return this.selectors.get(name);
  }

  /** An autoreleased NSString of `text` (ctypes writes a char array as UTF-8). */
  string(text) {
    const bytes = lazy.ctypes.char.array()(String(text).replace(/\0/g, ""));
    return this.sendCString(this.getClass("NSString"), this.sel("stringWithUTF8String:"), bytes);
  }

  text(object) {
    if (object.isNull()) return null;
    const pointer = this.sendUTF8(object, this.sel("UTF8String"));
    return pointer.isNull() ? null : pointer.readStringReplaceMalformed();
  }
}

export const LimaHandoff = {
  /** The NSUserActivity Lima holds (retained), or null. */
  activity: null,
  current: null,
  foundation: null,
  started: false,

  start() {
    if (this.started || Services.appinfo.OS !== "Darwin") return;
    this.started = true;
    Services.prefs.addObserver(HANDOFF_PREF, () => this.refresh());
    const attach = win => this.attach(win);
    for (const win of Services.wm.getEnumerator("navigator:browser")) if (win.gBrowser) attach(win);
    Services.obs.addObserver(subject => attach(subject), "browser-delayed-startup-finished");
    Services.obs.addObserver(() => this.clear(), "quit-application-granted");
  },

  get enabled() {
    return Services.prefs.getBoolPref(HANDOFF_PREF, false);
  },

  attach(win) {
    if (win.limaHandoffAttached || !win.gBrowser) return;
    win.limaHandoffAttached = true;
    const update = () => this.refresh(win);
    win.addEventListener("activate", update);
    win.gBrowser.tabContainer.addEventListener("TabSelect", update);
    // The title arrives after the address.
    win.gBrowser.tabContainer.addEventListener("TabAttrModified", event => {
      if (event.target === win.gBrowser.selectedTab && event.detail?.changed?.includes("label")) update();
    });
    win.gBrowser.addProgressListener({
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onLocationChange(progress) { if (progress.isTopLevel) update(); },
    });
    win.addEventListener("unload", () => { if (this.window === win) this.clear(); }, { once: true });
    update();
  },

  /** Offers the page `win` (or the front window) shows, or nothing. */
  refresh(win = Services.focus.activeWindow ?? Services.wm.getMostRecentWindow("navigator:browser")) {
    try {
      if (!this.enabled || !win?.gBrowser) return this.clear();
      // Only the window you're in speaks for Lima.
      const active = Services.focus.activeWindow;
      if (active && active !== win) return;
      if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.limaMini) return this.clear();
      const address = handoffAddress(win.gBrowser.currentURI?.spec);
      if (!address) return this.clear();
      this.window = win;
      this.advertise(address, win.gBrowser.selectedTab?.label ?? "");
    } catch (error) {
      log(`couldn't update: ${error}`);
    }
  },

  advertise(address, title) {
    const key = `${address}\n${title}`;
    if (this.current === key && this.activity) return;
    this.foundation ??= new Foundation();
    const f = this.foundation;
    const url = f.sendObject(f.getClass("NSURL"), f.sel("URLWithString:"), f.string(address));
    if (url.isNull()) return this.clear();
    if (!this.activity) {
      const made = f.send(f.getClass("NSUserActivity"), f.sel("alloc"));
      this.activity = f.sendObject(made, f.sel("initWithActivityType:"), f.string(BROWSING_WEB));
      if (this.activity.isNull()) { this.activity = null; return; }
    }
    f.sendVoidObject(this.activity, f.sel("setWebpageURL:"), url);
    f.sendVoidObject(this.activity, f.sel("setTitle:"), f.string(String(title).slice(0, 200)));
    f.sendVoid(this.activity, f.sel("becomeCurrent"));
    this.current = key;
  },

  /** What macOS holds now: { type, url } (for tests). */
  describe() {
    if (!this.activity) return null;
    const f = this.foundation;
    const url = f.send(this.activity, f.sel("webpageURL"));
    return {
      type: f.text(f.send(this.activity, f.sel("activityType"))),
      url: url.isNull() ? null : f.text(f.send(url, f.sel("absoluteString"))),
      title: f.text(f.send(this.activity, f.sel("title"))),
    };
  },

  clear() {
    this.current = null;
    this.window = null;
    if (!this.activity) return;
    try {
      const f = this.foundation;
      f.sendVoid(this.activity, f.sel("invalidate"));
      f.sendVoid(this.activity, f.sel("release"));
    } catch (error) {
      log(`couldn't clear: ${error}`);
    }
    this.activity = null;
  },
};
