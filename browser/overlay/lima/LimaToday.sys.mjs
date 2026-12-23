/* Today (about:lima?view=today): the first Lima window of each day gets a
 * calm page with the date, the weather where you are, today's meetings,
 * your unread mail, the notes you've been working on and the tabs you
 * left open. Opt-in; new installs start with it on.
 *
 * It never brings Lima forward. When the day's first window opens, or you
 * come back to your Mac on a new day (LimaComeBack), Today waits in a tab:
 * selected if Lima is in the background, so it's there when you switch to
 * Lima, and left behind a sidebar notice if you're already using Lima.
 *
 * What it reads stays on this Mac: the Google connection's latest reading
 * (LimaGoogleEssentials: Google's read-only APIs when you signed in, else your tabs), the Calendar app through the runtime (only after
 * you allow it), notes and open tabs. The one network request is the
 * forecast (and, when you search for a city, its name) to Open-Meteo,
 * with your place rounded to about a kilometre. */
import { GOOGLE_PREF, googleEnabled, googleEssentialTabs, googleLatest } from "resource://lima/LimaGoogleEssentials.sys.mjs";
import { mergeMeetings } from "resource://lima/ui/google-readers.sys.mjs";
import { LEARNING_PREF } from "resource://lima/ui/learning.sys.mjs";
import { dayKey, dueToday, forecastURL, glanceLine, greeting, geocodeURL, readForecast, readPlaces, temperatureUnit } from "resource://lima/ui/today.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaComeBack: "resource://lima/LimaComeBack.sys.mjs",
  LimaFocusGuard: "resource://lima/LimaFocusGuard.sys.mjs",
  LimaGoogleAccount: "resource://lima/LimaGoogleAccount.sys.mjs",
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

export const TODAY_URL = "about:lima?view=today";
export const TODAY_PREFS = {
  enabled: "lima.today.enabled",
  lastShown: "lima.today.lastShown",
  place: "lima.today.place",
  calendarApp: "lima.today.calendarApp",
  // The day the full-window greeting last played ("2026-12-20").
  greetedWindow: "lima.today.greetedWindow",
};
const WEATHER_FRESH_MS = 30 * 60_000;
const NETWORK_TIMEOUT_MS = 8000;

let installed = false;
let weather = null; // { key, at, forecast }
const tabIds = new Map(); // id → WeakRef(tab), for "pick up where you left off"

const isRegular = win => !!win && !win.closed && !!win.gBrowser && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)
  && !win.document.documentElement.hasAttribute("lima-mini");
const frontWindow = () => {
  const front = Services.wm.getMostRecentWindow("navigator:browser");
  return isRegular(front) ? front : [...Services.wm.getEnumerator("navigator:browser")].find(isRegular) ?? null;
};

function readPlace() {
  try {
    const place = JSON.parse(Services.prefs.getStringPref(TODAY_PREFS.place, ""));
    return Number.isFinite(place?.latitude) && Number.isFinite(place?.longitude) ? place : null;
  } catch { return null; }
}

function unit() {
  return temperatureUnit(Services.locale.regionalPrefsLocales?.[0] ?? Services.locale.appLocaleAsBCP47);
}

/** A GET to Open-Meteo with no cookies, no referrer and a short timeout. */
async function getJSON(url) {
  const controller = new AbortController();
  const timer = lazy.setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
  try {
    const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: controller.signal });
    if (!response.ok) throw new Error(`The weather service answered ${response.status}.`);
    return await response.json();
  } finally { lazy.clearTimeout(timer); }
}

async function forecast(refresh = false) {
  const place = readPlace();
  if (!place) return { place: null };
  const key = `${place.latitude},${place.longitude},${unit()}`;
  const fresh = weather?.key === key && Date.now() - weather.at < WEATHER_FRESH_MS;
  if (!fresh || refresh) {
    try {
      const reading = readForecast(await getJSON(forecastURL(place, unit())), unit());
      if (reading) weather = { key, at: Date.now(), forecast: reading };
    } catch (error) {
      // Offline: the last reading, marked as such, or nothing.
      return { place, forecast: weather?.key === key ? weather.forecast : null, at: weather?.key === key ? weather.at : null,
        stale: true, error: Services.io.offline ? "You're offline." : "The weather isn't available right now." };
    }
  }
  return { place, forecast: weather?.key === key ? weather.forecast : null, at: weather?.key === key ? weather.at : null };
}

/** The Mac's location, once, through the browser's location service
 * (macOS asks first). Rounded to about a kilometre before it's kept. */
function currentPosition(win) {
  return new Promise((resolve, reject) => {
    const geolocation = win?.navigator?.geolocation;
    if (!geolocation) { reject(new Error("Location isn't available.")); return; }
    geolocation.getCurrentPosition(
      position => resolve({ latitude: Math.round(position.coords.latitude * 100) / 100, longitude: Math.round(position.coords.longitude * 100) / 100 }),
      () => reject(new Error("Lima can't see your location. Allow it in System Settings → Privacy & Security → Location Services, or choose a city.")),
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 30 * 60_000 });
  });
}

async function calendarApp() {
  if (!Services.prefs.getBoolPref(TODAY_PREFS.calendarApp, false)) return { on: false, events: [] };
  try {
    const events = await lazy.LimaBridge.request("calendar.events");
    return { on: true, events: (events ?? []).map(event => ({ ...event, source: "calendar" })) };
  } catch (error) { return { on: true, events: [], error: String(error?.message ?? error) }; }
}

async function recentNotes() {
  const notes = await lazy.LimaBridge.request("notes.list").catch(() => []);
  return (notes ?? []).filter(note => !note.trashed && !note.archived && note.kind !== "board")
    .sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, 5)
    .map(note => ({ id: note.id, title: note.title || "Untitled", modifiedAt: note.modifiedAt, excerpt: String(note.excerpt ?? "").slice(0, 140) }));
}

/** The pages you were last on in this window, newest first, Today and Essentials aside. */
function leftOpen(win) {
  tabIds.clear();
  return [...lazy.LimaZen.allTabs(win)].filter(tab => !tab.closing && !tab.hasAttribute("zen-essential") && !tab.hasAttribute("zen-empty-tab"))
    .map(tab => ({ tab, url: lazy.tabURL(tab) }))
    .filter(({ url }) => /^https?:\/\//.test(url))
    .sort((a, b) => (b.tab.lastAccessed || 0) - (a.tab.lastAccessed || 0)).slice(0, 6)
    .map(({ tab, url }, index) => {
      const id = `t${index}-${Math.random().toString(36).slice(2, 8)}`;
      tabIds.set(id, new WeakRef(tab));
      let host = "";
      try { host = new URL(url).host.replace(/^www\./, ""); } catch {}
      return { id, title: String(tab.label ?? "").slice(0, 160) || host, host, lastAccessed: tab.lastAccessed || null };
    });
}

function googleState(win) {
  const latest = googleLatest();
  const tabs = googleEnabled() ? googleEssentialTabs(win) : {};
  return {
    enabled: googleEnabled(),
    mail: latest.mail ? { ...latest.mail.value, at: latest.mail.at, essential: latest.mail.essential } : null,
    calendar: latest.calendar ? { ...latest.calendar.value, at: latest.calendar.at, essential: latest.calendar.essential } : null,
    mailTab: !!tabs.mail, calendarTab: !!tabs.calendar,
  };
}

/** Now, or the time a test sets (`lima.today.clockForTests`, milliseconds). */
function clock() {
  const fixed = Number(Services.prefs.getStringPref("lima.today.clockForTests", ""));
  return Number.isFinite(fixed) && fixed > 0 ? fixed : Date.now();
}

async function data(win, { refresh = false } = {}) {
  const [weatherState, mac, notes] = await Promise.all([forecast(refresh), calendarApp(), recentNotes()]);
  const google = googleState(win);
  return {
    weather: weatherState,
    google,
    calendarApp: { on: mac.on, error: mac.error ?? null },
    meetings: mergeMeetings((google.calendar?.meetings ?? []).map(meeting => ({ ...meeting, source: "google" })), mac.events),
    notes,
    tabs: leftOpen(win),
    enabled: Services.prefs.getBoolPref(TODAY_PREFS.enabled, false),
    now: clock(),
    // The first look of the day gets the sunrise; later redraws don't.
    firstLook: firstLookToday(),
  };
}

/** True the first time Today draws on a new day (pref `lima.today.greeted`). */
function firstLookToday() {
  const key = dayKey(new Date(clock()));
  if (Services.prefs.getStringPref("lima.today.greeted", "") === key) return false;
  Services.prefs.setStringPref("lima.today.greeted", key);
  return true;
}

/** Whether `tab` shows Today (or is about to). */
export function isTodayTab(tab) {
  return !tab.closing && (tab.hasAttribute("lima-today") || lazy.tabURL(tab) === TODAY_URL || tab.linkedBrowser?.currentURI?.spec === TODAY_URL);
}

/** Opens Today without taking focus; see the top of this file. */
function show(win, { select = null, notice = true } = {}) {
  if (!isRegular(win)) return null;
  const gBrowser = win.gBrowser;
  let tab = [...gBrowser.tabs].find(isTodayTab);
  if (tab) tab.linkedBrowser?.reload?.();
  else {
    tab = gBrowser.addTab(TODAY_URL, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });
    tab.setAttribute("lima-today", "true");
  }
  const active = Services.focus.activeWindow === win;
  if (select ?? !active) gBrowser.selectedTab = tab;
  else if (!tab.selected && notice) {
    lazy.showSidebarNotice(win, { title: "Your day is ready", detail: "Weather, meetings, mail and notes",
      actions: [["Open", () => { if (!tab.closing) gBrowser.selectedTab = tab; }]] });
  }
  return tab;
}

function maybeShow(win) {
  const enabled = Services.prefs.getBoolPref(TODAY_PREFS.enabled, false);
  if (!dueToday({ enabled, lastShown: Services.prefs.getStringPref(TODAY_PREFS.lastShown, "") }) || !isRegular(win)) return false;
  Services.prefs.setStringPref(TODAY_PREFS.lastShown, dayKey());
  // The greeting covers the window, then settles into Today's tab, in place of the notice.
  const tab = show(win, { notice: false });
  if (tab) greetWhenActive(win, tab);
  return tab ?? false;
}

// MARK: The day's greeting (item 30)
//
// On the day's first open Today covers the whole window: the date, "Good
// morning" rising in, and the day at a glance (weather, meetings, mail),
// then it shrinks into Today's tab in the sidebar. It plays only while Lima
// is the app in front (LimaFocusGuard.whenActive: it never brings Lima
// forward; it waits for you), once a day, and a click or Esc skips it.
// Under Reduce Motion it fades in and out without moving.

const GREETING = "lima-today-greeting";
const HOLD_MS = 2600;
const reduceMotion = win => win.matchMedia("(prefers-reduced-motion: reduce)").matches;

async function glance(win) {
  const quick = (promise, fallback) => Promise.race([promise.catch(() => fallback), new Promise(done => lazy.setTimeout(() => done(fallback), 900))]);
  const [weatherState, mac] = await Promise.all([quick(forecast(), { forecast: null }), quick(calendarApp(), { on: false, events: [] })]);
  const google = googleState(win);
  const line = glanceLine({ google, calendarApp: { on: mac.on },
    meetings: mergeMeetings((google.calendar?.meetings ?? []).map(meeting => ({ ...meeting, source: "google" })), mac.events) }, clock());
  const sky = weatherState?.forecast ? `${weatherState.forecast.label}, ${weatherState.forecast.temperature}°` : "";
  return [sky, line].filter(Boolean).join(" · ");
}

function greetWhenActive(win, tab) {
  const key = dayKey(new Date(clock()));
  if (Services.prefs.getStringPref(TODAY_PREFS.greetedWindow, "") === key) return;
  lazy.LimaFocusGuard.whenActive().then(() => {
    if (win.closed || tab.closing || Services.prefs.getStringPref(TODAY_PREFS.greetedWindow, "") === key) return;
    // Back on a later day: that day's first open greets instead.
    if (dayKey(new Date(clock())) !== key) return;
    Services.prefs.setStringPref(TODAY_PREFS.greetedWindow, key);
    greet(win, tab).catch(error => Services.console.logStringMessage(`[lima] today greeting: ${error}`));
  });
}

/** Plays the greeting over `win` and settles it into `tab`. Resolves when it's gone. */
async function greet(win, tab) {
  const doc = win.document;
  if (doc.getElementById(GREETING) || doc.documentElement.hasAttribute("lima-censor")) return false;
  const HTML = "http://www.w3.org/1999/xhtml";
  const el = (tag, props = {}, ...children) => {
    const node = doc.createElementNS(HTML, tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "text") node.textContent = value;
      else node.setAttribute(key, value);
    }
    node.append(...children.filter(Boolean));
    return node;
  };
  const now = new Date(clock());
  const line = el("p", { class: "lima-today-glance", text: "" });
  const open = el("button", { type: "button", class: "lima-today-open", text: "Open Today" });
  const card = el("div", { class: "lima-today-card" },
    el("p", { class: "lima-today-date", text: now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }) }),
    el("h1", { text: greeting(now) }), line, open,
    el("p", { class: "lima-today-skip", text: "Click anywhere or press Esc to continue" }));
  const overlay = el("div", { id: GREETING, role: "dialog", "aria-label": "Today", "aria-live": "polite" }, card);
  const still = reduceMotion(win);
  if (still) overlay.setAttribute("still", "true");
  doc.body.append(overlay);
  glance(win).then(text => { if (text && overlay.isConnected) { line.textContent = text; line.setAttribute("shown", "true"); } }).catch(() => {});

  return new Promise(resolve => {
    let timer = null;
    let leaving = false;
    const leave = (fast = false) => {
      if (leaving) return;
      leaving = true;
      lazy.clearTimeout(timer);
      win.removeEventListener("keydown", onKey, true);
      // Shrink toward Today's row in the sidebar (or just fade where it can't be seen).
      const row = tab.isConnected && !tab.closing ? tab.getBoundingClientRect() : null;
      const box = overlay.getBoundingClientRect();
      let frames;
      if (still || !row || !row.width) {
        frames = [{ opacity: 1 }, { opacity: 0 }];
      } else {
        const x = row.left + row.width / 2 - (box.left + box.width / 2);
        const y = row.top + row.height / 2 - (box.top + box.height / 2);
        const scale = Math.max(row.width / box.width, 0.05);
        frames = [{ transform: "none", opacity: 1, borderRadius: "0px" },
          { transform: `translate(${x}px, ${y}px) scale(${scale}, ${Math.max(row.height / box.height, 0.02)})`, opacity: 0.15, borderRadius: "40px" }];
        overlay.setAttribute("leaving", "true");
      }
      const animation = overlay.animate(frames, { duration: still ? 200 : fast ? 320 : 560, easing: "cubic-bezier(.2, .8, .25, 1)", fill: "forwards" });
      const finish = () => {
        overlay.remove();
        if (!tab.closing && tab.isConnected) {
          try { ChromeUtils.importESModule("resource://lima/LimaSignal.sys.mjs").LimaSignal.check(tab); } catch {}
        }
        resolve(true);
      };
      animation.finished.then(finish, finish);
    };
    const onKey = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      leave(true);
    };
    overlay.addEventListener("click", event => {
      if (event.target === open && !tab.closing) win.gBrowser.selectedTab = tab;
      leave(true);
    });
    win.addEventListener("keydown", onKey, true);
    timer = lazy.setTimeout(() => leave(false), HOLD_MS + (still ? 0 : 500));
    win.limaTodayGreeting = { leave, overlay };
  });
}

export const LimaToday = {
  maybeShow,
  show,
  greet,

  /** A regular window: the first one of the day gets Today. */
  install(win) {
    if (!isRegular(win)) return;
    if (!installed) {
      installed = true;
      lazy.LimaComeBack.listen(() => { const front = frontWindow(); if (front) maybeShow(front); });
      Services.prefs.addObserver(GOOGLE_PREF, () => broadcast());
    }
    // After the session is back, so Today lands among restored tabs.
    const ready = win.gZenStartup?.promiseInitialized ?? Promise.resolve();
    ready.then(() => lazy.setTimeout(() => maybeShow(win), 2500), () => {});
  },

  /** Requests from about:lima (Today and Settings → Integrations). */
  async handle(kind, payload, { win }) {
    switch (kind) {
      case "todayData": return data(win, { refresh: payload?.refresh === true });
      case "todayOpenTab": {
        const tab = tabIds.get(String(payload?.id ?? ""))?.deref();
        if (!tab || tab.closing || !tab.isConnected) throw new Error("That tab is closed.");
        tab.ownerDocument.defaultView.gBrowser.selectedTab = tab;
        return null;
      }
      case "todayPrefs": {
        const { key, value } = payload ?? {};
        if (key === "enabled" && typeof value === "boolean") {
          Services.prefs.setBoolPref(TODAY_PREFS.enabled, value);
          // Turned on today: start tomorrow, unless you open it now.
          if (value) Services.prefs.setStringPref(TODAY_PREFS.lastShown, dayKey());
        }
        if (key === "google" && typeof value === "boolean") Services.prefs.setBoolPref(GOOGLE_PREF, value);
        if (key === "place" && value === null) { Services.prefs.clearUserPref(TODAY_PREFS.place); weather = null; }
        if (key === "place" && value && Number.isFinite(value.latitude) && Number.isFinite(value.longitude)) {
          const place = { name: String(value.name ?? "").slice(0, 80), detail: String(value.detail ?? "").slice(0, 120),
            latitude: Math.round(Math.max(-90, Math.min(90, value.latitude)) * 100) / 100,
            longitude: Math.round(Math.max(-180, Math.min(180, value.longitude)) * 100) / 100, source: "city" };
          Services.prefs.setStringPref(TODAY_PREFS.place, JSON.stringify(place));
        }
        if (key === "calendarApp" && typeof value === "boolean") {
          if (value) {
            const { access } = await lazy.LimaBridge.request("calendar.requestAccess");
            if (access !== "fullAccess") {
              Services.prefs.setBoolPref(TODAY_PREFS.calendarApp, false);
              throw new Error(access === "denied" || access === "restricted"
                ? "Lima can't read your calendars. Allow it in System Settings → Privacy & Security → Calendars."
                : "Lima didn't get access to your calendars.");
            }
          }
          Services.prefs.setBoolPref(TODAY_PREFS.calendarApp, value);
        }
        broadcast();
        return this.prefs();
      }
      case "todayPlaces": {
        const query = String(payload?.query ?? "").trim();
        if (query.length < 2) return [];
        try { return readPlaces(await getJSON(geocodeURL(query))); } catch { throw new Error("Lima couldn't search for places. Check your connection."); }
      }
      case "todayLocate": {
        const position = await currentPosition(win);
        Services.prefs.setStringPref(TODAY_PREFS.place, JSON.stringify({ name: "Your location", detail: "", ...position, source: "location" }));
        broadcast();
        return this.prefs();
      }
      case "todayShow": show(win, { select: true }); return null;
      // What Lima learned: LimaLearning's real snapshot, with Forget and
      // Undo for each line and the switch when learning is off.
      case "todayLearning": {
        const enabled = Services.prefs.getBoolPref(LEARNING_PREF, false);
        const op = payload?.op ?? "read";
        if (op === "enable") {
          Services.prefs.setBoolPref(LEARNING_PREF, true);
          return { enabled: true, snapshot: null, filed: 0 };
        }
        // What you taught Lima Search works with learning off, so Today
        // lists (and forgets) those lessons either way.
        if (op === "forgetLesson" && !Number.isInteger(payload?.id)) throw new Error("Lima couldn't tell what to forget.");
        if (!enabled) {
          const taught = await lazy.LimaBridge.request(op === "forgetLesson" ? "learning.forget" : "learning.snapshot",
            op === "forgetLesson" ? { lesson: payload.id } : undefined).catch(() => null);
          return { enabled: false, snapshot: null, lessons: taught?.lessons ?? [], filed: 0 };
        }
        let snapshot;
        if (op === "forgetLesson") snapshot = await lazy.LimaBridge.request("learning.forget", { lesson: payload.id });
        else if (op === "forget") {
          const { model, context, label } = payload ?? {};
          if (![model, context, label].every(value => typeof value === "string" && value)) throw new Error("Lima couldn't tell what to forget.");
          snapshot = await lazy.LimaBridge.request("learning.forget", { model, context, label });
        } else if (op === "undo") {
          if (!Number.isInteger(payload?.id)) throw new Error("Lima couldn't tell what to undo.");
          snapshot = await lazy.LimaBridge.request("learning.rollback", { id: payload.id });
        } else snapshot = await lazy.LimaBridge.request("learning.snapshot");
        return { enabled, snapshot, filed: lazy.LimaLearning.filedSinceYesterday() };
      }
      case "todayStatus": return this.prefs(win);
      // Google sign-in (Settings → Integrations → Google).
      case "googleAccount": return lazy.LimaGoogleAccount.status();
      case "googleClient": { const state = await lazy.LimaGoogleAccount.setClient(payload ?? {}); broadcast(); return state; }
      case "googleSignIn": { const state = await lazy.LimaGoogleAccount.signIn(win); broadcast(); return state; }
      case "googleSignOut": { const state = await lazy.LimaGoogleAccount.signOut(); broadcast(); return state; }
      // Sign in with Google through gws (Lima installs and runs it).
      case "googleCLI": { const state = await lazy.LimaGoogleAccount.cli(win, String(payload?.action ?? "status")); broadcast(); return state; }
    }
    throw new Error("Unknown Today request.");
  },

  prefs(win = frontWindow()) {
    return {
      enabled: Services.prefs.getBoolPref(TODAY_PREFS.enabled, false),
      google: googleEnabled(),
      googleTabs: win && googleEnabled() ? Object.fromEntries(Object.entries(googleEssentialTabs(win)).map(([service, entry]) => [service, { essential: entry.essential }])) : {},
      googleLatest: Object.fromEntries(Object.entries(googleLatest()).map(([service, entry]) => [service, {
        at: entry.at, unread: entry.value?.unread ?? null, meetings: entry.value?.meetings?.length ?? null }])),
      calendarApp: Services.prefs.getBoolPref(TODAY_PREFS.calendarApp, false),
      place: readPlace(),
    };
  },
};

/** Open Today and Settings pages redraw when a setting changes. */
function broadcast() {
  try {
    const { broadcastToLimaPages } = ChromeUtils.importESModule("resource://lima/actors/LimaParent.sys.mjs");
    broadcastToLimaPages("today.changed", null);
  } catch {}
}
