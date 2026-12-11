/* The tab in front goes first on the network (roadmap G7).
 *
 * Every request a page makes passes through the parent process
 * (`http-on-opening-request`). Lima looks at which tab it's for:
 *   - the tab in front of a window (and the other panes of its split view):
 *     its priority goes up (nsISupportsPriority -10), so when a site's
 *     connections are all busy, its requests are sent before other tabs';
 *   - any other tab: its priority goes down (+10) and it's marked
 *     throttleable for Gecko's own throttling (on in lima.cfg). And while
 *     the tab in front is loading, Lima pauses the other tabs' requests
 *     (nsIRequest.suspend) so they stop taking bandwidth, and resumes them
 *     the moment it has loaded, or after 3 seconds at most.
 * Never paused: downloads, requests with no tab (Lima's own, add-ons), and
 * tabs playing sound or in a call, so music and calls never stutter.
 * Gecko is told which tab is in front (`net:current-browser-id`).
 * `lima.network.foregroundFirst` false turns it off. */

export const FOREGROUND_PREF = "lima.network.foregroundFirst";
export const RAISE = -10; // nsISupportsPriority.PRIORITY_HIGH
export const LOWER = 10; // nsISupportsPriority.PRIORITY_LOW
/** Background requests are never held longer than this. */
export const MAX_PAUSE_MS = 3000;

/** What to do with a request: "raise" (a tab in front), "lower" (another
 * tab), "pause" (another tab while one in front loads), or "" (no tab, a
 * download, or a tab playing sound or in a call). */
export function priorityFor({ browserId, front, frontLoading, download = false, kept = new Set() }) {
  if (!browserId || download) return "";
  if (front.has(browserId)) return "raise";
  if (kept.has(browserId)) return "";
  return frontLoading ? "pause" : "lower";
}

/** Browser ids of the tab in front of each window (each pane of a split view). */
const front = new Set();
/** Tabs in front still loading. */
const loading = new Set();
/** Tabs whose requests are never paused: sound playing, or a call. */
const kept = new Set();
/** Background requests paused now, with their tab. */
const paused = new Map();
/** Background requests in flight, with their tab, to pause when a tab in front starts loading. */
let inFlight = new Map();
let resumeTimer = null;
const counts = { raised: 0, lowered: 0, paused: 0 };

function pause(channel, browserId) {
  // A tab that came to the front meanwhile is never held back.
  if (paused.has(channel) || front.has(browserId) || kept.has(browserId)) return;
  try {
    if (!channel.isPending()) return;
    channel.suspend();
    paused.set(channel, browserId);
    counts.paused++;
  } catch {}
}

function resumeAll() {
  for (const channel of paused.keys()) { try { channel.resume(); } catch {} }
  paused.clear();
  if (resumeTimer) { resumeTimer.cancel(); resumeTimer = null; }
}

function refresh() {
  const wasLoading = loading.size > 0;
  front.clear();
  loading.clear();
  kept.clear();
  let current = 0;
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (win.closed || !win.gBrowser) continue;
    const selected = win.gBrowser.selectedTab;
    const group = selected?.group;
    const panes = group?.hasAttribute?.("split-view-group") ? [...(group.tabs ?? [])] : [];
    for (const tab of new Set([selected, ...panes])) {
      const id = tab?.linkedBrowser?.browserId;
      if (!id) continue;
      front.add(id);
      if (tab.hasAttribute("busy")) loading.add(id);
    }
    for (const tab of win.gBrowser.tabs) {
      if (tab.hasAttribute("soundplaying") || tab.hasAttribute("sharing")) { // sound, or a camera, microphone or screen in use
        const id = tab.linkedBrowser?.browserId;
        if (id) kept.add(id);
      }
    }
    if (Services.focus.activeWindow === win || !current) current = win.gBrowser.selectedBrowser?.browserId ?? current;
  }
  if (current) {
    const wrapper = Cc["@mozilla.org/supports-PRUint64;1"].createInstance(Ci.nsISupportsPRUint64);
    wrapper.data = current;
    Services.obs.notifyObservers(wrapper, "net:current-browser-id");
  }
  if (loading.size && !wasLoading) {
    // The tab in front started loading: hold the others back.
    for (const [channel, id] of inFlight) pause(channel, id);
    resumeTimer ??= Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    resumeTimer.initWithCallback(resumeAll, MAX_PAUSE_MS, Ci.nsITimer.TYPE_ONE_SHOT);
  } else if (!loading.size) {
    resumeAll();
  } else {
    // Still loading: a tab now in front (or playing sound) gets its requests back.
    for (const [channel, id] of paused) {
      if (front.has(id) || kept.has(id)) { try { channel.resume(); } catch {} paused.delete(channel); }
    }
  }
}

const observer = {
  observe(subject, topic) {
    let channel;
    try { channel = subject.QueryInterface(Ci.nsIHttpChannel); } catch { return; }
    if (topic === "http-on-stop-request") {
      inFlight.delete(channel);
      paused.delete(channel);
      return;
    }
    if (!front.size) return;
    let browserId = 0;
    try { browserId = channel.browserId; } catch {}
    const internal = channel instanceof Ci.nsIHttpChannelInternal ? channel : null;
    const action = priorityFor({ browserId, front, frontLoading: loading.size > 0, download: !!internal?.channelIsForDownload, kept });
    if (!action) return;
    try {
      channel.QueryInterface(Ci.nsISupportsPriority).adjustPriority(action === "raise" ? RAISE : LOWER);
      counts[action === "raise" ? "raised" : "lowered"]++;
    } catch {}
    if (action === "raise") return;
    try { channel.QueryInterface(Ci.nsIClassOfService).addClass(Ci.nsIClassOfService.Throttleable); } catch {}
    if (inFlight.size > 2000) inFlight = new Map([...inFlight].filter(([entry]) => { try { return entry.isPending(); } catch { return false; } }));
    inFlight.set(channel, browserId);
    // Opened while the tab in front loads: it waits its turn (resumed at the latest by the timer).
    if (action === "pause") Services.tm.dispatchToMainThread(() => { if (loading.size) pause(channel, browserId); });
  },
};

let installed = false;
export const LimaForegroundFirst = {
  start() {
    if (installed) return;
    installed = true;
    Services.obs.addObserver(observer, "http-on-opening-request");
    Services.obs.addObserver(observer, "http-on-stop-request");
    Services.prefs.addObserver(FOREGROUND_PREF, () => {
      if (!Services.prefs.getBoolPref(FOREGROUND_PREF, true)) { front.clear(); loading.clear(); resumeAll(); }
      else refresh();
    });
  },

  /** Follows the window's selected tab and its loading state. */
  install(win) {
    if (win.limaForegroundFirst) return;
    win.limaForegroundFirst = true;
    // Once per turn of the event loop: closing 500 tabs at once (Clear All)
    // rescans once, not 500 times.
    let queued = false;
    const update = () => {
      if (queued) return;
      queued = true;
      Services.tm.dispatchToMainThread(() => {
        queued = false;
        if (Services.prefs.getBoolPref(FOREGROUND_PREF, true)) refresh();
        else { front.clear(); loading.clear(); resumeAll(); }
      });
    };
    const container = win.gBrowser.tabContainer;
    for (const type of ["TabSelect", "TabClose"]) container.addEventListener(type, update);
    // Loading starts or stops in a tab in front; a tab starts playing sound.
    container.addEventListener("TabAttrModified", event => {
      const changed = event.detail?.changed ?? [];
      if ((changed.includes("busy") && front.has(event.target.linkedBrowser?.browserId)) || changed.includes("soundplaying")) update();
    });
    win.addEventListener("activate", update);
    win.addEventListener("unload", () => win.setTimeout?.(refresh, 0), { once: true });
    update();
  },

  status() { return { front: [...front], loading: [...loading], pausedNow: paused.size, ...counts }; },
};
