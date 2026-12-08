/* Location for sites you allow: asking macOS.
 *
 * Why this exists: since macOS 15, Core Location shows its "Allow Lima to
 * use your location?" prompt only when an app calls
 * -[CLLocationManager requestWhenInUseAuthorization]. Gecko's provider
 * (CoreLocationLocationProvider) only calls startUpdatingLocation, and when
 * macOS hasn't decided yet (NotDetermined) Gecko's GeolocationSystemMac
 * deliberately does nothing ("SystemWillPromptUser overridden as NoPrompt").
 * So macOS never asked, Core Location failed with "denied", Gecko sent the
 * page no error, and getCurrentPosition waited forever. Lima never appeared
 * in System Settings → Location Services either.
 *
 * Gecko tells observers when it starts its location device
 * ("geolocation-device-events", "starting"). Then, if macOS hasn't decided
 * yet, Lima asks once through its own CLLocationManager, in this same
 * process, so macOS names Lima (dev.lima.browser) and uses Info.plist's
 * NSLocationWhenInUseUsageDescription. While the prompt is up Lima checks the
 * answer twice a second (for at most two minutes, and only then); once you
 * allow it, Lima restarts Gecko's provider so the waiting page gets its
 * position. Denied stays Gecko's: its dialog and Lima's "macOS is blocking
 * Lima's location" bar (LimaCallProtection).
 *
 * Nothing happens with Gecko's test provider (geo.provider.testing), with
 * Core Location off, or in headless runs, so tests never raise a real
 * prompt. Tests drive `deviceStarting` with a stand-in for macOS. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ctypes: "resource://gre/modules/ctypes.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** CLAuthorizationStatus. */
export const STATUS = Object.freeze({ notDetermined: 0, restricted: 1, denied: 2, authorizedAlways: 3, authorizedWhenInUse: 4 });
const authorized = status => status === STATUS.authorizedAlways || status === STATUS.authorizedWhenInUse;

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

  request() {
    this.sendVoid(this.ensureManager(), this.selector("requestWhenInUseAuthorization"));
  }
}

let started = false;
let asking = null;

export const LimaLocation = {
  /** macOS, through ctypes; tests replace it. */
  mac: null,
  /** What happened last, for tests and Diagnostics. */
  last: null,

  start() {
    if (started || Services.appinfo.OS !== "Darwin") return;
    started = true;
    Services.obs.addObserver((subject, topic, data) => {
      if (data !== "starting") return;
      this.deviceStarting(subject).catch(error => Cu.reportError(error));
    }, "geolocation-device-events");
  },

  /** Whether Lima should ask macOS here: Gecko is using Core Location for real. */
  applies() {
    return Services.appinfo.OS === "Darwin"
      && Services.prefs.getBoolPref("geo.provider.use_corelocation", true)
      && !Services.prefs.getBoolPref("geo.provider.testing", false)
      && !Services.prefs.getBoolPref("geo.provider.use_mls", false)
      && !Services.env.get("MOZ_HEADLESS");
  },

  /** Gecko just started its location device (`provider`). */
  async deviceStarting(provider, { force = false } = {}) {
    if (!force && !this.applies()) return (this.last = { asked: false, reason: "not core location" });
    if (asking) return asking;
    asking = (async () => {
      const mac = this.mac ??= new MacLocation();
      const before = mac.status();
      if (before !== STATUS.notDetermined) return { asked: false, status: before };
      mac.request();
      // Wait for your answer, then restart Gecko's provider so the page
      // that asked gets a position (Gecko's manager started before macOS
      // allowed it).
      for (let waited = 0; waited < 120_000; waited += 500) {
        await new Promise(resolve => lazy.setTimeout(resolve, 500));
        const now = mac.status();
        if (now === STATUS.notDetermined) continue;
        if (authorized(now)) {
          try { provider?.QueryInterface?.(Ci.nsIGeolocationProvider)?.startup(); } catch (error) { Cu.reportError(error); }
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
};
