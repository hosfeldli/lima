/* The Google connection: Gmail and Google Calendar. Off until you turn it
 * on in Settings → Integrations. Signed in to Google (LimaGoogleAccount),
 * readings come from Google's read-only APIs and no tab needs to be open or
 * kept loaded. Otherwise, and whenever the API can't answer, Lima reads
 * the tabs you already have open; nothing leaves the Mac: it reads the inbox count,
 * the newest unread messages and the next meetings from the page itself
 * (ui/google-readers.sys.mjs, in the page's own process), keeps the latest
 * reading in memory for the sidebar, the Essentials and the Today page, and
 * forgets it when you turn the connection off or quit.
 *
 * An Essential is preferred and kept loaded (one per service) so its count
 * stays current; any other open Gmail or Calendar tab is read as it is and
 * never woken up.
 *
 * A Gmail or Calendar tab you aren't on stays quiet (`lima-quiet-tab`): it
 * may show its count as a small neutral badge, but its title changing
 * doesn't mark it (Firefox's titlechanged and attention dots), it never
 * loads with a spinner, and a dialog it opens in the background waits for
 * you to come to it instead of selecting it (quietGoogleTabs). Signing in
 * (LimaGoogleAccount) puts you back on the tab you were on. */
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { tabURL } from "resource://lima/LimaTabs.sys.mjs";
import { GOOGLE_ORIGINS } from "resource://lima/ui/google-readers.sys.mjs";
import { LimaGoogleAccount } from "resource://lima/LimaGoogleAccount.sys.mjs";

export const GOOGLE_PREF = "lima.google.enabled";
const origins = GOOGLE_ORIGINS;

/** The latest reading per service: { value, at, essential }. */
const latest = new Map();

export function googleEnabled() {
  return Services.prefs.getBoolPref(GOOGLE_PREF, false);
}

function tabAddress(tab) {
  if (tab.hasAttribute("pending")) return tabURL(tab);
  return tab.linkedBrowser?.currentURI?.spec || tabURL(tab);
}

function serviceFor(url) {
  try {
    const parsed = new URL(url);
    return Object.keys(origins).find(key => origins[key] === parsed.origin);
  } catch { return undefined; }
}

function matchingTabs(win) {
  const tabs = [...LimaZen.allTabs(win)].filter(tab => tab.isConnected && !tab.closing);
  // Essentials first (the selected one before others), then pinned tabs,
  // then any loaded tab.
  const rank = tab => (tab.hasAttribute("zen-essential") ? 0 : tab.pinned ? 1 : 2) - (tab.selected ? 0.5 : 0);
  tabs.sort((a, b) => rank(a) - rank(b));
  return tabs.flatMap(tab => {
    const essential = tab.hasAttribute("zen-essential");
    if (!essential && tab.hasAttribute("pending")) return [];
    const url = tabAddress(tab);
    const service = serviceFor(url);
    return service ? [{ service, tab, url, essential }] : [];
  });
}

/** One tab per service: { mail: { tab, url, essential }, calendar: … }. */
export function googleEssentialTabs(win) {
  const preferred = {};
  for (const entry of matchingTabs(win)) preferred[entry.service] ??= entry;
  return preferred;
}

/** The last reading of each service, if any: { mail: { value, at }, calendar: … }. */
export function googleLatest() {
  return Object.fromEntries([...latest].map(([service, entry]) => [service, { ...entry }]));
}

function release(retained) {
  for (const tab of retained) tab.removeAttribute("undiscardable");
  retained.clear();
}

/** The Mail Essential's unread count and the Calendar Essential's next
 * meeting, as small badges on their tiles. */
function paintEssentials(win, status, tabs) {
  const badges = new Map();
  const mail = tabs.mail?.essential ? tabs.mail.tab : null;
  const unread = status.mail?.unread;
  if (mail && Number.isInteger(unread) && unread > 0) badges.set(mail, ["mail", unread > 99 ? "99+" : String(unread), `${unread} unread`]);
  const calendar = tabs.calendar?.essential ? tabs.calendar.tab : null;
  const now = Date.now();
  const next = status.calendar?.meetings?.find(meeting => !meeting.allDay && (meeting.endsAt ?? meeting.startsAt + 1_800_000) > now);
  if (calendar && next && next.startsAt - now <= 60 * 60_000) {
    const minutes = Math.ceil((next.startsAt - now) / 60_000);
    badges.set(calendar, ["meeting", minutes <= 0 ? "Now" : `${minutes}m`, `${next.title} ${minutes <= 0 ? "now" : `in ${minutes} min`}`]);
  }
  for (const content of win.document.querySelectorAll(".tabbrowser-tab .tab-content[lima-badge]")) {
    if (badges.has(content.closest(".tabbrowser-tab"))) continue;
    content.removeAttribute("lima-badge");
    content.removeAttribute("lima-badge-kind");
    content.removeAttribute("tooltiptext");
  }
  for (const [tab, [kind, text, tip]] of badges) {
    const content = tab.querySelector(".tab-content");
    if (!content) continue;
    content.setAttribute("lima-badge", text);
    content.setAttribute("lima-badge-kind", kind);
    content.setAttribute("tooltiptext", tip);
  }
}

export const QUIET = "lima-quiet-tab";

/** Marks the Gmail and Calendar tabs quiet, and clears what Firefox set to
 * draw the eye to one you aren't on. With the connection off, none is. */
export function hushGoogleTabs(win) {
  const quiet = new Set(googleEnabled() ? matchingTabs(win).map(entry => entry.tab) : []);
  for (const tab of win.document.querySelectorAll(`.tabbrowser-tab[${QUIET}]`)) if (!quiet.has(tab)) tab.removeAttribute(QUIET);
  for (const tab of quiet) {
    tab.setAttribute(QUIET, "");
    if (tab.selected) continue;
    tab.removeAttribute("titlechanged");
    if (tab.hasAttribute("attention") && !tab.hasAttribute("lima-waiting-dialog")) tab.attention = false;
  }
}

/** Once per window: a quiet tab's title changes clear their own mark, and a
 * dialog it opens in the background (an alert, a confirm) doesn't select
 * it: Firefox marks the tab instead, and the dialog waits there. Closing
 * such a tab yourself still brings it forward for its "Leave page?". */
export function quietGoogleTabs(win) {
  if (win.limaQuietGoogle) return;
  win.limaQuietGoogle = true;
  const tabOf = event => win.gBrowser.getTabForBrowser(event.originalTarget) ??
    (Window.isInstance(event.target) ? win.gBrowser.getTabForBrowser(event.target.docShell?.chromeEventHandler) : null);
  win.addEventListener("DOMWillOpenModalDialog", event => {
    if (!event.isTrusted || event.detail?.inPermitUnload) return;
    const tab = tabOf(event);
    if (!tab?.hasAttribute(QUIET) || tab.selected) return;
    event.stopPropagation();
    // Its one mark: a dialog waits there.
    tab.setAttribute("lima-waiting-dialog", "");
    tab.attention = true;
  }, true);
  // Runs after tabbrowser's own listener has set the mark.
  win.gBrowser.addEventListener("pagetitlechanged", event => {
    const tab = win.gBrowser.getTabForBrowser(event.target);
    if (tab?.hasAttribute(QUIET) && !tab.selected) win.queueMicrotask(() => tab.removeAttribute("titlechanged"));
  });
  win.gBrowser.tabContainer.addEventListener("TabSelect", event => event.target.removeAttribute("lima-waiting-dialog"));
}

export async function refreshGoogleEssentials(win, retained) {
  hushGoogleTabs(win);
  if (!googleEnabled()) {
    release(retained);
    latest.clear();
    paintEssentials(win, {}, {});
    return {};
  }
  // Signed in: Google's API answers, and no Essential needs keeping loaded.
  const account = await LimaGoogleAccount.reading().catch(() => null);
  if (!googleEnabled()) return {};
  for (const [service, entry] of latest) if (entry.source === "account" && !account?.[service]) latest.delete(service);
  // One Essential per service stays loaded for its unread count, not every copy.
  const tabs = Object.fromEntries(Object.entries(googleEssentialTabs(win)).filter(([service]) => !account?.[service]));
  const owned = new Set(Object.values(tabs).filter(entry => entry.essential).map(({ tab }) => tab));
  for (const tab of retained) {
    if (owned.has(tab)) continue;
    retained.delete(tab);
    tab.removeAttribute("undiscardable");
  }
  for (const { tab, url, essential } of Object.values(tabs)) {
    if (!essential) continue;
    if (!tab.hasAttribute("undiscardable")) {
      tab.setAttribute("undiscardable", "true");
      retained.add(tab);
    }
    if (tab.hasAttribute("pending") && !tab.linkedPanel) {
      try {
        win.gBrowser.insertBrowser(tab);
        tab.linkedBrowser.loadURI(Services.io.newURI(url), {
          triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
          loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY,
        });
      } catch {}
    }
  }
  const entries = Object.entries(googleEssentialTabs(win)).filter(([service]) => !account?.[service]);
  const results = await Promise.all(entries.map(async ([service, { tab, essential }]) => {
    try {
      const global = tab.linkedBrowser.browsingContext?.currentWindowGlobal;
      if (!global || serviceFor(global.documentURI?.spec) !== service) return [service, null];
      const value = await global.getActor("LimaPage").sendQuery("essentialStatus", { origin: origins[service], service });
      if (tab.closing || !googleEnabled() || global !== tab.linkedBrowser.browsingContext?.currentWindowGlobal) return [service, null];
      if (value) latest.set(service, { value, at: Date.now(), essential });
      return [service, value];
    } catch { return [service, null]; }
  }));
  const status = Object.fromEntries(results);
  for (const service of ["mail", "calendar"]) {
    if (!account?.[service]) continue;
    status[service] = account[service];
    latest.set(service, { value: account[service], at: account.at, essential: true, source: "account" });
  }
  paintEssentials(win, status, googleEssentialTabs(win));
  return status;
}

/** For packaged tests only: a reading as if an open tab had shown it. */
export function rememberForTests(service, value) {
  let automated = Cu.isInAutomation;
  try { automated ||= Cc["@mozilla.org/remote/marionette;1"].getService(Ci.nsIMarionette).running; } catch {}
  if (!automated) throw new Error("Only for tests.");
  latest.set(service, { value, at: Date.now(), essential: true });
}

/** Turning the connection off forgets every reading at once. */
Services.prefs.addObserver(GOOGLE_PREF, () => { if (!googleEnabled()) latest.clear(); });
