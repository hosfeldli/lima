/* Mini Lima as a panel that's never lost behind a full-screen app.
 *
 * A link you click in an app that's in full screen (or on another Space)
 * used to open Mini Lima on the desktop Space where Lima's windows live, so
 * it seemed to vanish. macOS lets another app's window into a full-screen
 * Space only when it's a non-activating panel (an NSPanel) that can join
 * every Space as a full-screen auxiliary, and only when it's first ordered
 * in there. Gecko's windows are ToolbarWindows (NSWindow), and Lima can't
 * change Gecko's binary, so as Mini Lima's window is made (before Gecko
 * first shows it) this:
 *
 *   1. makes the NSWindow an NSPanel for a moment (object_setClass; the two
 *      have the same layout), non-activating, on every Space, a full-screen
 *      auxiliary, at the floating level;
 *   2. orders it in on the Space you're looking at;
 *   3. gives it back its own class and drops the non-activating flags, so
 *      it's an ordinary Gecko window again that takes the keyboard when
 *      Lima is active, and stays on that Space.
 *
 * Measured with a real full-screen window (browser/tests/mini_fullscreen.py):
 * without step 1 the window never reached the full-screen Space and
 * activating Lima switched Spaces away from the app you were in; with it,
 * Mini Lima shows over the app and Lima can activate without leaving it.
 *
 * Everything goes through js-ctypes and the Objective-C runtime (as
 * LimaHandoff calls Foundation), on the window's own NSWindow
 * (nsIBaseWindow.nativeHandle). Nothing here takes focus by itself: LimaMini
 * calls `show` only for a link you just clicked or Mini Lima's shortcut, and
 * LimaFocusGuard holds every other raise back. When AppKit can't be reached
 * or refuses, LimaMini falls back to a Dock bounce and a notification
 * ("Opened in Mini Lima"). */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ctypes: "resource://gre/modules/ctypes.sys.mjs",
});

import { LEVEL, panelBehavior, parseHandle } from "resource://lima/ui/mini-panel.sys.mjs";

export { BEHAVIOR, LEVEL, panelBehavior, parseHandle } from "resource://lima/ui/mini-panel.sys.mjs";

/** A few AppKit and runtime calls through objc_msgSend, each with its exact type. */
class AppKit {
  constructor() {
    const { ctypes } = lazy;
    this.ctypes = ctypes;
    this.lib = ctypes.open("/usr/lib/libobjc.A.dylib");
    const id = ctypes.voidptr_t;
    const declare = (returns, ...args) => this.lib.declare("objc_msgSend", ctypes.default_abi, returns, id, ctypes.voidptr_t, ...args);
    this.getClass = this.lib.declare("objc_getClass", ctypes.default_abi, id, ctypes.char.ptr);
    this.selector = this.lib.declare("sel_registerName", ctypes.default_abi, ctypes.voidptr_t, ctypes.char.ptr);
    this.objectGetClass = this.lib.declare("object_getClass", ctypes.default_abi, id, id);
    this.objectSetClass = this.lib.declare("object_setClass", ctypes.default_abi, id, id, id);
    this.instanceSize = this.lib.declare("class_getInstanceSize", ctypes.default_abi, ctypes.size_t, id);
    this.send = declare(id);
    this.sendVoid = declare(ctypes.void_t);
    this.sendVoidObject = declare(ctypes.void_t, id);
    this.sendVoidBool = declare(ctypes.void_t, ctypes.bool);
    this.sendVoidUInt = declare(ctypes.void_t, ctypes.uint64_t);
    this.sendVoidInt = declare(ctypes.void_t, ctypes.int64_t);
    this.sendBool = declare(ctypes.bool);
    this.sendBoolObject = declare(ctypes.bool, id);
    this.sendBoolSelector = declare(ctypes.bool, ctypes.voidptr_t);
    this.sendUInt = declare(ctypes.uint64_t);
    this.sendInt = declare(ctypes.int64_t);
    this.selectors = new Map();
  }

  sel(name) {
    if (!this.selectors.has(name)) this.selectors.set(name, this.selector(name));
    return this.selectors.get(name);
  }

  responds(object, name) {
    return this.sendBoolSelector(object, this.sel("respondsToSelector:"), this.sel(name));
  }

  isKind(object, className) {
    const cls = this.getClass(className);
    return !cls.isNull() && this.sendBoolObject(object, this.sel("isKindOfClass:"), cls);
  }

  /** The NSWindow behind a chrome window, or null. */
  nsWindow(win) {
    let handle = "";
    try { handle = win.docShell.treeOwner.QueryInterface(Ci.nsIBaseWindow).nativeHandle; } catch {}
    const address = parseHandle(handle);
    if (!address) return null;
    let object = this.ctypes.voidptr_t(this.ctypes.UInt64(`0x${address.toString(16)}`));
    if (this.isKind(object, "NSWindow")) return object;
    // Some Gecko versions hand out the content NSView instead.
    if (this.isKind(object, "NSView")) {
      object = this.send(object, this.sel("window"));
      if (!object.isNull() && this.isKind(object, "NSWindow")) return object;
    }
    return null;
  }

  app() {
    return this.send(this.getClass("NSApplication"), this.sel("sharedApplication"));
  }
}

let appKit = null;
function kit() {
  // A headless Lima (the tests) has no AppKit windows.
  if (Services.appinfo.OS !== "Darwin" || Services.env.exists("MOZ_HEADLESS")) return null;
  try { return (appKit ??= new AppKit()); } catch (error) { log(`AppKit unavailable: ${error}`); return null; }
}

function log(message) {
  Services.console.logStringMessage(`[lima] mini panel: ${message}`);
}

const NONACTIVATING = ["_setNonactivatingPanel:", "_setPreventsActivation:"];

export const LimaMiniPanel = {
  /** What the last `prepare` did, for tests and diagnostics. */
  last: null,

  /** Whether AppKit can be reached from here. */
  get available() { return !!kit(); },

  /** As Mini Lima's window (or one it opens) is made, before Gecko shows
   * it: in on the Space you're looking at, over a full-screen app, at the
   * floating level. Returns what it did. */
  prepare(win, { floating = true } = {}) {
    const k = kit();
    const window = k?.nsWindow(win);
    if (!window) return (this.last = { prepared: false, reason: k ? "no window" : "no AppKit" });
    const own = k.objectGetClass(window);
    const panel = k.getClass("NSPanel");
    // Only when the swap is safe: NSPanel adds nothing to NSWindow's layout
    // and AppKit has the private switches this needs.
    const safe = !panel.isNull() && Number(k.instanceSize(panel)) === Number(k.instanceSize(k.getClass("NSWindow")))
      && NONACTIVATING.every(name => k.responds(window, name));
    let swapped = false;
    try {
      if (safe) {
        k.objectSetClass(window, panel);
        swapped = true;
        for (const name of NONACTIVATING) k.sendVoidBool(window, k.sel(name), true);
      }
      // Applied afresh, so AppKit works out the panel's Spaces again.
      const before = Number(k.sendUInt(window, k.sel("collectionBehavior")));
      k.sendVoidUInt(window, k.sel("setCollectionBehavior:"), k.ctypes.uint64_t(0));
      k.sendVoidUInt(window, k.sel("setCollectionBehavior:"), k.ctypes.uint64_t(panelBehavior(before)));
      k.sendVoidInt(window, k.sel("setLevel:"), k.ctypes.int64_t(floating ? LEVEL.floating : LEVEL.normal));
      k.sendVoidBool(window, k.sel("setHidesOnDeactivate:"), false);
      k.sendVoid(window, k.sel("orderFrontRegardless"));
    } catch (error) {
      log(`prepare: ${error}`);
    } finally {
      if (swapped) {
        k.objectSetClass(window, own);
        // An ordinary window again: it takes the keyboard when Lima is active.
        try { for (const name of NONACTIVATING) k.sendVoidBool(window, k.sel(name), false); } catch {}
      }
    }
    return (this.last = { prepared: true, panel: swapped, ...this.state(win) });
  },

  /** Floating (Quick and Kept) or the normal level. */
  setFloating(win, floating) {
    const k = kit();
    const window = k?.nsWindow(win);
    if (!window) return false;
    try { k.sendVoidInt(window, k.sel("setLevel:"), k.ctypes.int64_t(floating ? LEVEL.floating : LEVEL.normal)); return true; } catch { return false; }
  },

  /** Brings `win` up on the Space you're looking at and, with `activate`,
   * makes Lima the active app with it as the key window. Only for a link
   * you just clicked or Mini Lima's shortcut. */
  show(win, { activate = true } = {}) {
    const k = kit();
    const window = k?.nsWindow(win);
    if (!window) return false;
    try {
      // Ordered in first, so activating Lima has a window on this Space and
      // macOS doesn't switch to the desktop where Lima's other windows are.
      k.sendVoid(window, k.sel("orderFrontRegardless"));
      if (activate) {
        const app = k.app();
        if (k.responds(app, "activateIgnoringOtherApps:")) k.sendVoidBool(app, k.sel("activateIgnoringOtherApps:"), true);
        else k.sendVoid(app, k.sel("activate"));
        k.sendVoidObject(window, k.sel("makeKeyAndOrderFront:"), k.ctypes.voidptr_t(0));
      }
      return true;
    } catch (error) {
      log(`show: ${error}`);
      return false;
    }
  },

  /** Whether `win` is on the Space you're looking at (true off macOS). */
  onActiveSpace(win) {
    const state = this.state(win);
    return state ? state.onActiveSpace : true;
  },

  /** { behavior, level, visible, onActiveSpace, key, appActive } as AppKit has them. */
  state(win) {
    const k = kit();
    const window = k?.nsWindow(win);
    if (!window) return null;
    try {
      return {
        behavior: Number(k.sendUInt(window, k.sel("collectionBehavior"))),
        level: Number(k.sendInt(window, k.sel("level"))),
        visible: k.sendBool(window, k.sel("isVisible")),
        onActiveSpace: k.sendBool(window, k.sel("isOnActiveSpace")),
        key: k.sendBool(window, k.sel("isKeyWindow")),
        appActive: k.sendBool(k.app(), k.sel("isActive")),
      };
    } catch (error) {
      log(`state: ${error}`);
      return null;
    }
  },
};
