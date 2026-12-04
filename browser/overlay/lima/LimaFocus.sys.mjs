/* Focus sessions. "Focus for 45 Minutes" in Lima Search (⌘K) turns on Zen's
 * compact mode, blocks the distracting sites you chose (through Blocked
 * Sites, with their Blocked page saying when they open again), pauses web
 * notifications, and shows a quiet lime ring in the sidebar that counts
 * down; click it to add time or end early. When it ends everything goes
 * back as it was. A session survives a restart (lima.focus.*); nothing
 * runs while Lima is closed. */

import { focusDuration, focusRemaining, parseFocusSites, DEFAULT_FOCUS_SITES } from "resource://lima/ui/focus.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBlockedSites: "resource://lima/LimaBlockedSites.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
  clearInterval: "resource://gre/modules/Timer.sys.mjs",
});

const UNTIL = "lima.focus.until";
const STARTED = "lima.focus.started";
const SITES = "lima.focus.sites";
const WAS_COMPACT = "lima.focus.wasCompact";
const RING = "lima-focus-ring";

let endTimer = null;
let ticker = null;

const windows = () => [...Services.wm.getEnumerator("navigator:browser")].filter(win => !win.closed && win.gBrowser);
const now = () => Date.now();

function chosenSites() {
  return parseFocusSites(Services.prefs.getStringPref(SITES, DEFAULT_FOCUS_SITES.join("\n")));
}

function state() {
  const until = Number(Services.prefs.getStringPref(UNTIL, "0")) || 0;
  const started = Number(Services.prefs.getStringPref(STARTED, "0")) || 0;
  return { active: until > now(), until, started, sites: chosenSites() };
}

// MARK: Compact mode and notifications

function compactManager() {
  return windows()[0]?.gZenCompactModeManager ?? null;
}

/* Zen ignores a change while compact mode is still animating (so a
 * button can't be spammed). Ending a session right after starting it, as
 * the start toast's Undo does, or on a busy Mac, would then leave compact
 * mode on, so the change waits for the animation to finish. The last
 * request wins. */
let wantCompact = null;

function setCompact(on) {
  const win = windows()[0];
  const manager = win?.gZenCompactModeManager;
  if (!manager) return;
  const root = win.document.documentElement;
  const first = wantCompact === null;
  wantCompact = on;
  if (!first) return;
  let tries = 0;
  // Zen ignores a change while compact mode animates, and its animation can
  // start a moment after the setting changes. So keep at it (at most 5 s)
  // until Zen holds the last value asked for.
  const settle = () => {
    if (win.closed) { wantCompact = null; return; }
    const value = wantCompact;
    let held = false;
    try { held = manager.preference === value; } catch {}
    if (held && !root.hasAttribute("zen-compact-animating")) { wantCompact = null; return; }
    if (!root.hasAttribute("zen-compact-animating")) {
      try { manager.preference = value; } catch (error) { Cu.reportError(error); }
    }
    if (tries++ >= 100) { wantCompact = null; return; }
    win.setTimeout(settle, 50);
  };
  settle();
}

/* Web notifications pause the way Firefox's own "Pause notifications"
 * does. macOS's notification backend has no do-not-disturb of its own, so
 * for the session Gecko shows site notifications itself (alerts.
 * useSystemBackend off), where do-not-disturb skips them; the backend
 * comes back when the session ends. LAST_BACKEND remembers what to put
 * back, even across a restart. */
const BACKEND = "alerts.useSystemBackend";
const LAST_BACKEND = "lima.focus.alertsBackend";

function alertsDND() {
  try { return Cc["@mozilla.org/alerts-service;1"].getService(Ci.nsIAlertsDoNotDisturb); } catch { return null; }
}

function setNotificationsPaused(paused) {
  try {
    if (paused) {
      if (!Services.prefs.prefHasUserValue(LAST_BACKEND)) {
        Services.prefs.setStringPref(LAST_BACKEND, Services.prefs.prefHasUserValue(BACKEND) ? String(Services.prefs.getBoolPref(BACKEND)) : "default");
      }
      Services.prefs.setBoolPref(BACKEND, false);
      alertsDND().manualDoNotDisturb = true;
      return;
    }
    if (!Services.prefs.prefHasUserValue(LAST_BACKEND)) return;
    try { alertsDND().manualDoNotDisturb = false; } catch {}
    const last = Services.prefs.getStringPref(LAST_BACKEND, "default");
    if (last === "default") Services.prefs.clearUserPref(BACKEND);
    else Services.prefs.setBoolPref(BACKEND, last === "true");
    Services.prefs.clearUserPref(LAST_BACKEND);
  } catch (error) { Cu.reportError(error); }
}

/** Whether site notifications are paused right now (for tests and the ring). */
export function notificationsPaused() {
  try { return !Services.prefs.getBoolPref(BACKEND, true) && alertsDND().manualDoNotDisturb === true; } catch { return false; }
}

// MARK: The ring

function ringFor(win) {
  const doc = win.document;
  let ring = doc.getElementById(RING);
  if (ring) return ring;
  const svgNS = "http://www.w3.org/2000/svg";
  ring = doc.createElementNS("http://www.w3.org/1999/xhtml", "button");
  ring.id = RING;
  ring.type = "button";
  const svg = doc.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  for (const name of ["track", "arc"]) {
    const circle = doc.createElementNS(svgNS, "circle");
    circle.setAttribute("class", `lima-focus-${name}`);
    circle.setAttribute("cx", "10"); circle.setAttribute("cy", "10"); circle.setAttribute("r", "8");
    circle.setAttribute("pathLength", "100");
    svg.append(circle);
  }
  const label = doc.createElementNS("http://www.w3.org/1999/xhtml", "span");
  label.className = "lima-focus-minutes";
  ring.append(svg, label);
  ring.addEventListener("click", () => menuFor(win).openPopup(ring, "before_start", 0, -4, false, false));
  const foot = doc.getElementById("zen-sidebar-foot-buttons");
  if (foot) foot.prepend(ring);
  else (doc.getElementById("navigator-toolbox") ?? doc.documentElement).append(ring);
  return ring;
}

function menuFor(win) {
  const doc = win.document;
  let menu = doc.getElementById("lima-focus-menu");
  if (menu) return menu;
  menu = doc.createXULElement("menupopup");
  menu.id = "lima-focus-menu";
  const item = (label, run) => {
    const node = doc.createXULElement("menuitem");
    node.setAttribute("label", label);
    node.addEventListener("command", run);
    return node;
  };
  menu.append(item("Add 15 Minutes", () => LimaFocus.extend(15)), item("End Focus Session", () => LimaFocus.end(win)));
  doc.getElementById("mainPopupSet")?.append(menu);
  return menu;
}

function paintRings() {
  const current = state();
  for (const win of windows()) {
    if (!current.active) { win.document.getElementById(RING)?.remove(); continue; }
    const ring = ringFor(win);
    const left = focusRemaining(current, now());
    ring.style.setProperty("--lima-focus-left", String(left.fraction));
    ring.querySelector(".lima-focus-arc").style.strokeDasharray = `${Math.max(0, Math.min(100, left.fraction * 100)).toFixed(2)} 100`;
    ring.querySelector(".lima-focus-minutes").textContent = String(left.minutes);
    const label = `Focusing · ${left.minutes} min left. Click to add time or end it.`;
    ring.title = label;
    ring.setAttribute("aria-label", label);
  }
}

function schedule() {
  lazy.clearTimeout(endTimer);
  lazy.clearInterval(ticker);
  const current = state();
  if (!current.active) return;
  endTimer = lazy.setTimeout(() => LimaFocus.end(null, { finished: true }), current.until - now() + 50);
  // A ring that counts minutes needs no more than a tick every 15 seconds.
  ticker = lazy.setInterval(paintRings, 15_000);
}

function apply() {
  const current = state();
  lazy.LimaBlockedSites.setFocus(current.active ? current.sites : [], current.active ? current.until : 0);
  setNotificationsPaused(current.active);
  paintRings();
  schedule();
}

export const LimaFocus = {
  state,

  /** Starts a session of `minutes` (45 by default) with your chosen sites. */
  start(win, { minutes = 45, sites = null } = {}) {
    const length = focusDuration(minutes);
    if (sites !== null) Services.prefs.setStringPref(SITES, parseFocusSites(sites).join("\n"));
    const before = state();
    if (!before.active) Services.prefs.setBoolPref(WAS_COMPACT, !!compactManager()?.preference);
    const start = now();
    Services.prefs.setStringPref(STARTED, String(start));
    Services.prefs.setStringPref(UNTIL, String(start + length * 60_000));
    setCompact(true);
    apply();
    const blocked = chosenSites();
    if (win) {
      const at = new Date(start + length * 60_000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      lazy.showToast(win, { title: `Focusing for ${length} minutes`,
        detail: blocked.length ? `${blocked.slice(0, 2).join(blocked.length === 2 ? " and " : ", ")}${blocked.length > 2 ? ` and ${blocked.length - 2} more` : ""} ${blocked.length === 1 ? "waits" : "wait"} until ${at}` : `Until ${at}`,
        undo: () => LimaFocus.end(win, { quiet: true }) });
    }
    return state();
  },

  extend(minutes = 15) {
    const current = state();
    if (!current.active) return current;
    Services.prefs.setStringPref(UNTIL, String(current.until + focusDuration(minutes) * 60_000));
    apply();
    return state();
  },

  /** Ends the session and puts things back. */
  end(win = null, { finished = false, quiet = false } = {}) {
    const current = state();
    const minutes = current.started ? Math.max(1, Math.round((Math.min(now(), current.until || now()) - current.started) / 60_000)) : 0;
    Services.prefs.clearUserPref(UNTIL);
    Services.prefs.clearUserPref(STARTED);
    if (!Services.prefs.getBoolPref(WAS_COMPACT, false)) setCompact(false);
    Services.prefs.clearUserPref(WAS_COMPACT);
    apply();
    const target = win ?? windows()[0];
    if (target && !quiet && minutes) {
      lazy.showToast(target, { title: finished ? "Focus session done" : "Focus session ended", detail: `${minutes} minute${minutes === 1 ? "" : "s"}` });
    }
    return state();
  },

  /** At startup and for each new window: picks up a session still running. */
  resume() {
    const current = state();
    if (!current.active && current.until) this.end(null, { quiet: true });
    else apply();
  },

  commands() {
    const active = () => state().active;
    return [
      { id: "focus-45", title: "Focus for 45 Minutes", description: "Compact mode, your distracting sites blocked and notifications paused, with a countdown in the sidebar",
        icon: "clock", group: "Window", order: 7, aliases: ["focus", "focus session", "deep work", "pomodoro", "do not disturb", "block distractions"],
        available: ctx => !active() && !ctx?.isPrivate,
        run: ctx => { this.start(ctx.win, { minutes: 45 }); return undefined; } },
      { id: "focus-custom", title: "Focus…", description: "Choose how long, and which sites wait until you're done", icon: "clock", group: "Window", order: 7.1,
        aliases: ["focus for", "focus timer", "custom focus", "distracting sites"],
        available: ctx => !active() && !ctx?.isPrivate,
        form: () => ({ type: "object", required: ["minutes"], properties: {
          minutes: { type: "integer", title: "Minutes", default: 45, oneOf: [15, 25, 45, 60, 90, 120].map(value => ({ const: value, title: `${value} minutes` })) },
          sites: { type: "string", title: "Sites to block", format: "textarea", default: chosenSites().join("\n"),
            description: "One per line. They open again when the session ends." } } }),
        run: (ctx, values) => { this.start(ctx.win, { minutes: values.minutes, sites: values.sites ?? null }); return undefined; } },
      { id: "focus-more", title: "Add 15 Minutes to Focus", description: "Keep focusing a little longer", icon: "plus", group: "Window", order: 7.2,
        aliases: ["extend focus", "more focus time"], available: active,
        run: () => { this.extend(15); return { notice: `Focusing until ${new Date(state().until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` }; } },
      { id: "focus-end", title: "End Focus Session", description: "Unblock your sites, turn notifications back on and leave compact mode", icon: "close",
        group: "Window", order: 7.3, aliases: ["stop focus", "end focus", "unfocus"], available: active,
        run: ctx => { this.end(ctx.win); return undefined; } },
    ];
  },
};
