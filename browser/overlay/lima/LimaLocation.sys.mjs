/* Location for sites you allow: asking macOS, and always answering the page.
 *
 * Asking: since macOS 15, Core Location shows its "Allow Lima to use your
 * location?" prompt only when an app calls
 * -[CLLocationManager requestWhenInUseAuthorization]. Gecko's provider
 * (CoreLocationLocationProvider) only calls startUpdatingLocation, and when
 * macOS hasn't decided yet (NotDetermined) Gecko's GeolocationSystemMac
 * deliberately does nothing ("SystemWillPromptUser overridden as NoPrompt").
 * Gecko tells observers when it starts its location device
 * ("geolocation-device-events", "starting"). Then, if macOS hasn't decided
 * yet, Lima asks once through its own CLLocationManager, in this same
 * process, so macOS names Lima (dev.lima.browser) and uses Info.plist's
 * NSLocationWhenInUseUsageDescription. While the prompt is up Lima checks the
 * answer twice a second (for at most two minutes, and only then); once you
 * allow it, Lima restarts Gecko's provider so the next request gets a
 * position.
 *
 * Answering (round 8, A2): pages still waited forever. Core Location never
 * calls Gecko back while macOS hasn't decided (and not at all when no prompt
 * shows), Gecko's request has no timeout unless the page sets one, and a
 * provider that never answers leaves getCurrentPosition pending for good. So
 * while Gecko's location device runs without a position, Lima answers every
 * waiting request with an error after ANSWER_MS (Gecko's own location
 * service, `notifyError`, which reaches every page waiting in any process),
 * and again every ANSWER_MS for requests that arrive later, until a position
 * comes ("geolocation-position-events") or the device stops. The error says
 * why: PERMISSION_DENIED when macOS denies Lima, POSITION_UNAVAILABLE
 * otherwise. The tab asking gets Lima's bar saying what happened, with Open
 * Location Settings (System Settings → Privacy & Security → Location
 * Services) and, where it can help, Try Again. When macOS denies Lima or has
 * Location Services off, the bar shows as the device starts.
 *
 * The network fallback (round 8 decision): when Gecko's device has run
 * FALLBACK_MS without a position and macOS hasn't refused Lima (still
 * undecided, Location Services off, or no fix), Lima asks Google's location
 * service once (Gecko's own geo.provider.network.url and Zen's key, or
 * lima.location.fallbackURL) with only `considerIp`, no cookies, and gives
 * the waiting pages that position through Gecko's location service. Only
 * pages you've let use location are waiting, and the switch
 * lima.location.networkFallback (Settings → Privacy) turns it off. When the
 * fallback has nothing within FALLBACK_LIMIT_MS, the watchdog answers as
 * above.
 *
 * Nothing asks macOS with Gecko's test provider (geo.provider.testing), with
 * Core Location off, or in headless runs, so tests never raise a real
 * prompt. Tests drive `deviceStarting` and the watchdog with a stand-in for
 * macOS. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  ctypes: "resource://gre/modules/ctypes.sys.mjs",
  openPrivacyPane: "resource://lima/LimaCallProtection.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  SitePermissions: "resource:///modules/SitePermissions.sys.mjs",
});

import { ANSWER_MS, FALLBACK_LIMIT_MS, FALLBACK_MS, fallbackAllowed, fallbackCoords, authorized, GEO_ERROR, locationDiagnosis, locationError, locationMessage, locationReason, STATUS } from "resource://lima/ui/location.sys.mjs";

export { ANSWER_MS, GEO_ERROR, STATUS };

export const LOCATION_BAR = "lima-location-unavailable";

/** Lima's own CLLocationManager, through js-ctypes (as LimaHandoff calls Foundation). */
class MacLocation {
  constructor() {
    const { ctypes } = lazy;
    // Gecko links Core Location already; opening it makes sure the class is there.
    try { this.framework = ctypes.open("/System/Library/Frameworks/CoreLocation.framework/CoreLocation"); } catch {}
    this.lib = ctypes.open("/usr/lib/libobjc.A.dylib");
    const id = ctypes.voidptr_t;
    const send = (returns, ...args) => this.lib.declare("objc_msgSend", ctypes.default_abi, returns, id, ctypes.voidptr_t, ...args);
    this.getClass = this.lib.declare("objc_getClass", ctypes.default_abi, id, ctypes.char.ptr);
    this.selector = this.lib.declare("sel_registerName", ctypes.default_abi, ctypes.voidptr_t, ctypes.char.ptr);
    this.sendObject = send(id);
    this.sendInt = send(ctypes.int32_t);
    this.sendBool = send(ctypes.bool);
    this.sendVoid = send(ctypes.void_t);
    this.manager = null;
  }

  ensureManager() {
    if (this.manager && !this.manager.isNull()) return this.manager;
    const cls = this.getClass("CLLocationManager");
    if (cls.isNull()) throw new Error("Core Location isn't available");
    // Kept for the life of the app (retained by +new), so macOS ties the
    // prompt to a manager that's still there when you answer it.
    this.manager = this.sendObject(cls, this.selector("new"));
    return this.manager;
  }

  status() {
    return this.sendInt(this.ensureManager(), this.selector("authorizationStatus"));
  }

  /** Whether Location Services is on for this Mac at all. Never asks. */
  servicesEnabled() {
    const cls = this.getClass("CLLocationManager");
    if (cls.isNull()) return false;
    return !!this.sendBool(cls, this.selector("locationServicesEnabled"));
  }

  request() {
    this.sendVoid(this.ensureManager(), this.selector("requestWhenInUseAuthorization"));
  }

  startUpdating() { this.sendVoid(this.ensureManager(), this.selector("startUpdatingLocation")); }
  stopUpdating() { this.sendVoid(this.ensureManager(), this.selector("stopUpdatingLocation")); }

  /** The last position macOS has for Lima, { latitude, longitude }, or null. */
  position() {
    const { ctypes } = lazy;
    const location = this.sendObject(this.ensureManager(), this.selector("location"));
    if (location.isNull()) return null;
    this.coordinate ??= ctypes.StructType("CLLocationCoordinate2D", [{ latitude: ctypes.double }, { longitude: ctypes.double }]);
    this.sendCoordinate ??= this.lib.declare("objc_msgSend", ctypes.default_abi, this.coordinate, ctypes.voidptr_t, ctypes.voidptr_t);
    const { latitude, longitude } = this.sendCoordinate(location, this.selector("coordinate"));
    return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : null;
  }
}

let started = false;
let asking = null;
/** The watchdog: whether Gecko's device runs, since when, and the last position. */
const device = { running: false, since: 0, lastFix: 0, timer: null, errors: 0, fallbackTimer: null, fallback: null, cached: null, ownUpdate: 0 };
/** A fallback position is reused this long, so later requests don't ask Google again. */
const FALLBACK_REUSE_MS = 5 * 60_000;

/** A position Gecko's location service accepts (as Gecko's network provider builds one). */
class FallbackCoords {
  constructor({ latitude, longitude, accuracy }) {
    Object.assign(this, { latitude, longitude, accuracy, altitude: NaN, altitudeAccuracy: NaN, heading: NaN, speed: NaN });
  }
}
FallbackCoords.prototype.QueryInterface = ChromeUtils.generateQI(["nsIDOMGeoPositionCoords"]);
class FallbackPosition {
  constructor(coords) { this.coords = new FallbackCoords(coords); this.timestamp = Date.now(); }
}
FallbackPosition.prototype.QueryInterface = ChromeUtils.generateQI(["nsIDOMGeoPosition"]);

function geolocationService() {
  return Cc["@mozilla.org/geolocation/service;1"].getService(Ci.nsIGeolocationUpdate);
}

export const LimaLocation = {
  /** macOS, through ctypes; tests replace it. */
  mac: null,
  /** What happened last, for tests and Diagnostics. */
  last: null,
  /** The last time Lima answered waiting pages with an error (for tests and Diagnostics). */
  lastAnswer: null,
  /** Opens System Settings → Location Services; tests replace it. */
  openSettings() { return lazy.openPrivacyPane("location"); },
  answerMs: ANSWER_MS,
  /** Whether Gecko's location device is running (for tests and Diagnostics). */
  get deviceRunning() { return device.running; },

  start() {
    if (started || Services.appinfo.OS !== "Darwin") return;
    started = true;
    Services.obs.addObserver((subject, topic, data) => {
      if (data === "starting") {
        this.watchStart();
        this.deviceStarting(subject).catch(error => Cu.reportError(error));
      } else if (data === "shutdown") {
        this.watchStop();
      }
    }, "geolocation-device-events");
    Services.obs.addObserver(subject => {
      // Only a position counts (never an error), and Lima's own fallback
      // position isn't one from macOS.
      if (!subject || Date.now() - device.ownUpdate <= 250) return;
      this.positionArrived();
    }, "geolocation-position-events");
  },

  /** Whether Lima should ask macOS here: Gecko is using Core Location for real. */
  applies() {
    return Services.appinfo.OS === "Darwin"
      && Services.prefs.getBoolPref("geo.provider.use_corelocation", true)
      && !Services.prefs.getBoolPref("geo.provider.testing", false)
      && !Services.prefs.getBoolPref("geo.provider.use_mls", false)
      && !Services.env.get("MOZ_HEADLESS");
  },

  /**
   * This Mac's position for Lima itself (Today's weather), straight from
   * macOS. Gecko's location service never starts for a request from Lima's
   * own window while macOS hasn't allowed Lima, so nothing would ever answer.
   * Always settles: { latitude, longitude }, or { reason } (locationReason's
   * words, with "asking" when you didn't answer macOS's prompt).
   */
  async position({ promptMs = 60_000, fixMs = 12_000, stepMs = 250 } = {}) {
    let mac;
    try { mac = this.mac ??= new MacLocation(); } catch { return { reason: "unavailable" }; }
    const state = () => ({ status: mac.status(), servicesEnabled: mac.servicesEnabled?.() ?? true });
    const wait = async (limit, done) => {
      for (let waited = 0; waited < limit; waited += stepMs) {
        if (done()) return true;
        await new Promise(resolve => lazy.setTimeout(resolve, stepMs));
      }
      return done();
    };
    let reason = locationReason(state());
    if (reason === "off" || reason === "denied") return { reason };
    if (reason === "asking") {
      mac.request();
      await wait(promptMs, () => mac.status() !== STATUS.notDetermined);
      reason = locationReason(state());
      if (reason !== "unavailable") return { reason };
    }
    mac.startUpdating();
    try {
      let found = null;
      await wait(fixMs, () => !!(found = mac.position()));
      return found ?? { reason: "unavailable" };
    } finally {
      mac.stopUpdating();
    }
  },

  /** What macOS says now (never asks), or nothing when it can't be read. */
  macState() {
    try {
      const mac = this.mac ??= new MacLocation();
      return { status: mac.status(), servicesEnabled: mac.servicesEnabled?.() ?? true };
    } catch {
      return null;
    }
  },

  /** Gecko just started its location device (`provider`). */
  async deviceStarting(provider, { force = false } = {}) {
    if (!force && !this.applies()) return (this.last = { asked: false, reason: "not core location" });
    if (asking) return asking;
    asking = (async () => {
      const mac = this.mac ??= new MacLocation();
      const before = mac.status();
      if (before !== STATUS.notDetermined) {
        // macOS says no (or Location Services is off): say so on the tab now.
        const state = { status: before, servicesEnabled: mac.servicesEnabled?.() ?? true };
        const reason = locationReason(state);
        if (reason === "denied" || reason === "off") this.showBar(null, reason).catch(error => Cu.reportError(error));
        return { asked: false, status: before };
      }
      mac.request();
      // Wait for your answer, then restart Gecko's provider so the next
      // request gets a position (Gecko's manager started before macOS
      // allowed it).
      for (let waited = 0; waited < 120_000; waited += 500) {
        await new Promise(resolve => lazy.setTimeout(resolve, 500));
        const now = mac.status();
        if (now === STATUS.notDetermined) continue;
        if (authorized(now)) {
          try { provider?.QueryInterface?.(Ci.nsIGeolocationProvider)?.startup(); } catch (error) { Cu.reportError(error); }
          this.closeBars();
        }
        return { asked: true, status: now, restarted: authorized(now) };
      }
      return { asked: true, status: STATUS.notDetermined, restarted: false };
    })();
    try {
      this.last = await asking;
      return this.last;
    } finally {
      asking = null;
    }
  },

  /* MARK: The watchdog. */

  watchStart() {
    device.running = true;
    device.since = Date.now();
    device.errors = 0;
    this.arm();
  },

  watchStop() {
    device.running = false;
    if (device.timer) lazy.clearTimeout(device.timer);
    if (device.fallbackTimer) lazy.clearTimeout(device.fallbackTimer);
    device.timer = device.fallbackTimer = null;
  },

  positionArrived() {
    device.lastFix = Date.now();
    if (device.timer) lazy.clearTimeout(device.timer);
    if (device.fallbackTimer) lazy.clearTimeout(device.fallbackTimer);
    device.timer = device.fallbackTimer = null;
    this.closeBars();
  },

  arm() {
    if (device.timer) lazy.clearTimeout(device.timer);
    if (device.fallbackTimer) lazy.clearTimeout(device.fallbackTimer);
    device.timer = lazy.setTimeout(() => this.noAnswer(), this.answerMs);
    device.fallbackTimer = lazy.setTimeout(() => { device.fallbackTimer = null; this.tryFallback(); }, Math.min(this.fallbackMs, this.answerMs - 500));
  },

  /* MARK: The network fallback. */

  fallbackMs: FALLBACK_MS,
  /** What the fallback did last (for tests and Diagnostics). */
  lastFallback: null,

  forgetFallback() { device.cached = null; },

  fallbackOn() {
    return Services.prefs.getBoolPref("lima.location.networkFallback", true);
  },

  fallbackURL() {
    const own = Services.prefs.getStringPref("lima.location.fallbackURL", "");
    try { return own || Services.urlFormatter.formatURLPref("geo.provider.network.url"); } catch { return ""; }
  },

  /** Whether `url` is a location service Lima may ask (HTTPS, or a local
   * test server; never one without its key). */
  fallbackReady(url = this.fallbackURL()) {
    return /^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url) && !/key=(&|$)|no-google|%[A-Z_]+%/.test(url);
  },

  /** Settings → About → Diagnostics (LimaDiagnostics): one line on what
   * stands between a site and a position. Never asks macOS. */
  diagnostics() {
    return locationDiagnosis({ mac: this.macState(), fallback: { on: this.fallbackOn(), ready: this.fallbackReady() },
      last: this.lastFallback, answer: this.lastAnswer });
  },

  /** Asks the network service once, while the device runs without a position. */
  async tryFallback() {
    if (!device.running || device.lastFix >= device.since || device.fallback || !this.fallbackOn()) return null;
    const reason = locationReason(this.macState() ?? {});
    if (!fallbackAllowed(reason)) return (this.lastFallback = { at: Date.now(), used: false, reason });
    const url = this.fallbackURL();
    if (!this.fallbackReady(url)) return (this.lastFallback = { at: Date.now(), used: false, reason: "no service" });
    const since = device.since;
    const answer = coords => {
      device.ownUpdate = Date.now();
      geolocationService().update(new FallbackPosition(coords));
      this.closeBars();
      // Requests that come later get the same answer (macOS may still send a real one).
      device.since = Date.now();
      this.arm();
    };
    if (device.cached && Date.now() - device.cached.at < FALLBACK_REUSE_MS) {
      answer(device.cached.coords);
      return (this.lastFallback = { at: Date.now(), used: true, reused: true, accuracy: device.cached.coords.accuracy });
    }
    device.fallback = (async () => {
      const controller = new AbortController();
      const timer = lazy.setTimeout(() => controller.abort(), FALLBACK_LIMIT_MS);
      try {
        const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ considerIp: true }),
          credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", signal: controller.signal });
        const coords = response.ok ? fallbackCoords(await response.json()) : null;
        if (!coords) return (this.lastFallback = { at: Date.now(), used: false, reason: `status ${response.status}` });
        // A real position may have come meanwhile, or the device stopped.
        if (!device.running || device.since !== since || device.lastFix >= since) return (this.lastFallback = { at: Date.now(), used: false, reason: "not needed" });
        device.cached = { coords, at: Date.now() };
        answer(coords);
        return (this.lastFallback = { at: Date.now(), used: true, accuracy: coords.accuracy });
      } catch (error) {
        return (this.lastFallback = { at: Date.now(), used: false, reason: error?.name === "AbortError" ? "timed out" : String(error?.message ?? error) });
      } finally {
        lazy.clearTimeout(timer);
        device.fallback = null;
      }
    })();
    return device.fallback;
  },

  /** The device has run ANSWER_MS without a position: answer the pages. */
  async noAnswer() {
    device.timer = null;
    if (device.fallback) await device.fallback;
    // The fallback answered (and re-armed the watchdog), or a position came.
    if (device.timer || !device.running || device.lastFix >= device.since) return;
    const state = this.macState() ?? {};
    const reason = locationReason(state);
    const code = locationError(reason);
    device.errors++;
    this.lastAnswer = { at: Date.now(), code, reason, status: state.status ?? null };
    try { geolocationService().notifyError(code); } catch (error) { Cu.reportError(error); }
    if (device.errors === 1 || reason === "denied" || reason === "off") this.showBar(null, reason).catch(error => Cu.reportError(error));
    // Requests that arrive later wait no longer than this either.
    if (device.running) this.arm();
  },

  /* MARK: The bar. */

  /** The tabs that asked: the front tab of each window whose site may use location. */
  askingBrowsers() {
    const found = [];
    const front = Services.wm.getMostRecentWindow("navigator:browser");
    const wins = [front, ...Services.wm.getEnumerator("navigator:browser")].filter((win, index, all) => win && all.indexOf(win) === index);
    for (const win of wins) {
      const browser = win.gBrowser?.selectedBrowser;
      const principal = browser?.contentPrincipal;
      if (!principal || !["http", "https"].includes(browser.currentURI?.scheme)) continue;
      let state = null;
      try { state = lazy.SitePermissions.getForPrincipal(principal, "geo", browser).state; } catch {}
      if (state === lazy.SitePermissions.ALLOW) found.push(browser);
    }
    return found;
  },

  /** Lima's bar on the tab that asked (`browser`, or the tabs that may have). */
  async showBar(browser, reason) {
    const browsers = browser ? [browser] : this.askingBrowsers();
    const label = locationMessage(reason);
    const shown = [];
    for (const target of browsers) {
      const win = target?.ownerDocument?.defaultView;
      if (!win?.gBrowser) continue;
      const box = win.gBrowser.getNotificationBox(target);
      const existing = box.getNotificationWithValue(LOCATION_BAR);
      if (existing?.limaReason === reason) { shown.push(existing); continue; }
      existing?.close();
      const buttons = [
        { label: "Open Location Settings", callback: () => { this.openSettings(); return true; } },
        { label: "Try Again", callback: () => { target.reload(); return false; } },
      ];
      const bar = await box.appendNotification(LOCATION_BAR, { label, priority: box.PRIORITY_WARNING_HIGH }, buttons);
      bar.limaReason = reason;
      shown.push(bar);
    }
    return shown;
  },

  /** A position came (or macOS allowed Lima): the bars go. */
  closeBars() {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      for (const browser of win.gBrowser?.browsers ?? []) {
        try {
          const box = win.gBrowser.readNotificationBox?.(browser) ?? win.gBrowser.getNotificationBox(browser);
          box?.getNotificationWithValue(LOCATION_BAR)?.close();
        } catch {}
      }
    }
  },
};
