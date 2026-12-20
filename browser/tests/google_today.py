#!/usr/bin/env python3
"""The Google connection, Today and the new automation triggers in a
packaged Lima.

- The Gmail and Calendar readers on saved pages (fixtures/google): unread
  count, unread previews with sender and thread link, meetings with times,
  join links and event links, past events left out.
- The connection is off until you turn it on, and forgets its readings when
  you turn it off.
- Today opens once a day in a tab, without taking focus, and draws its
  sections (with an empty state for each) in light and dark. On the day's
  first open its greeting covers the window, then settles into the tab;
  Esc or a click skips it, and it waits while you're in another app.
- A site automation shows a bolt in the address field on its site; clicking
  it runs the automation. One set to run by itself runs once per tab.
- "When you come back to your Mac" runs when you come back; a schedule
  lists its next run.
- Settings → Integrations shows the Google and Today cards and the
  automations' "Coming up" list.

Screenshots go to build/google-today/.

  python3 browser/tests/google_today.py build/Lima.app
"""
import base64
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima
from source_smoke import run_script

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "build" / "google-today"
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "google"

SETUP = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 120 && !window.limaAttached; i++) await new Promise(resolve => setTimeout(resolve, 250));
  await gZenStartup.promiseInitialized;
  done(true);
})().catch(error => done(String(error)));
"""

HELPERS = r"""
const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
const p = {
  wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
  async until(check, tries = 60, ms = 150) {
    for (let i = 0; i < tries; i++) { const value = await check(); if (value) return value; await this.wait(ms); }
    return null;
  },
  toasts: () => [...document.querySelectorAll("#lima-toasts > *")].map(node => node.textContent.replace(/\s+/g, " ").trim()),
  // Marionette's handle for a tab, to read its page in the content context.
  handle(tab) {
    const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs");
    return NavigableManager.getIdForBrowser(tab.linkedBrowser);
  },
};
"""

READERS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const [gmail, calendar] = arguments;
  const { readMail, readCalendar } = ChromeUtils.importESModule("resource://lima/ui/google-readers.sys.mjs");
  const parse = html => new DOMParser().parseFromString(html, "text/html");
  const mail = readMail(parse(gmail), { location: new URL("https://mail.google.com/mail/u/1/#inbox") });
  const now = new Date(2026, 11, 3, 9, 0).getTime();
  const cal = readCalendar(parse(calendar), { now, location: new URL("https://calendar.google.com/calendar/u/0/r/day/2026/12/3") });
  const notInbox = readMail(parse(gmail), { location: new URL("https://mail.google.com/mail/u/1/#sent") });
  const elsewhere = readMail(parse(gmail), { location: new URL("https://evil.example/mail/u/1/#inbox") });
  done({ mail, cal, notInboxPreviews: notInbox?.previews?.length ?? null, elsewhere });
})().catch(error => done(String(error)));
"""

GATING = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const google = ChromeUtils.importESModule("resource://lima/LimaGoogleEssentials.sys.mjs");
  const out = {};
  Services.prefs.clearUserPref(google.GOOGLE_PREF);
  out.offByDefault = !google.googleEnabled();
  const kept = new Set();
  out.offReads = JSON.stringify(await google.refreshGoogleEssentials(window, kept));
  Services.prefs.setBoolPref(google.GOOGLE_PREF, true);
  out.onWithoutTabs = JSON.stringify(await google.refreshGoogleEssentials(window, kept));
  out.latest = JSON.stringify(google.googleLatest());
  Services.prefs.setBoolPref(google.GOOGLE_PREF, false);
  done(out);
})().catch(error => done(String(error)));
"""

TODAY = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaToday, TODAY_PREFS, isTodayTab } = ChromeUtils.importESModule("resource://lima/LimaToday.sys.mjs");
  const out = {};
  for (const tab of gBrowser.tabs.filter(isTodayTab)) gBrowser.removeTab(tab, { animate: false });
  Services.prefs.setBoolPref(TODAY_PREFS.enabled, false);
  Services.prefs.clearUserPref(TODAY_PREFS.lastShown);
  out.offShows = LimaToday.maybeShow(window);
  Services.prefs.setBoolPref(TODAY_PREFS.enabled, true);
  const selectedBefore = gBrowser.selectedTab;
  out.firstShows = !!LimaToday.maybeShow(window);
  out.secondShows = LimaToday.maybeShow(window);
  const tabs = gBrowser.tabs.filter(isTodayTab);
  out.tabs = tabs.length;
  // Marionette's window counts as active: Today waits behind a notice.
  out.active = Services.focus.activeWindow === window;
  out.keptSelection = gBrowser.selectedTab === selectedBefore;
  // The day's first open: the greeting covers the window, then settles into the tab.
  const wait = async (test, ms = 4000) => { const start = Date.now(); while (Date.now() - start < ms) { if (test()) return true; await new Promise(r => setTimeout(r, 50)); } return false; };
  const greeting = () => document.getElementById("lima-today-greeting");
  out.greeted = await wait(() => greeting());
  out.greetingText = greeting()?.querySelector("h1")?.textContent ?? null;
  out.greetingCovers = (() => { const box = greeting()?.getBoundingClientRect(); return !!box && box.width >= window.innerWidth - 1 && box.height >= window.innerHeight - 1; })();
  out.greetingEsc = false;
  if (greeting()) {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    out.greetingEsc = await wait(() => !greeting(), 2000);
  }
  out.toast = p.toasts().some(text => text.includes("Your day is ready"));
  // A new day while you're in another app: nothing covers Lima until you come back.
  const { LimaFocusGuard } = ChromeUtils.importESModule("resource://lima/LimaFocusGuard.sys.mjs");
  for (const tab of gBrowser.tabs.filter(isTodayTab)) gBrowser.removeTab(tab, { animate: false });
  Services.prefs.clearUserPref(TODAY_PREFS.lastShown);
  Services.prefs.clearUserPref(TODAY_PREFS.greetedWindow);
  LimaFocusGuard.testActive = false;
  try {
    out.backgroundShows = !!LimaToday.maybeShow(window);
    await new Promise(r => setTimeout(r, 600));
    out.backgroundGreeting = !!greeting();
    LimaFocusGuard.testActive = true;
    Services.obs.notifyObservers(null, "lima-focus-guard-active");
    out.comeBackGreeting = await wait(() => greeting());
    if (greeting()) { greeting().click(); out.clickSkips = await wait(() => !greeting(), 2000); }
  } finally { LimaFocusGuard.testActive = null; }
  out.onceADay = Services.prefs.getStringPref(TODAY_PREFS.greetedWindow, "") !== "";
  const left = gBrowser.tabs.filter(isTodayTab);
  out.tabs = left.length;
  out.handle = p.handle(left[0]);
  done(out);
})().catch(error => done(String(error)));
"""

TODAY_PAGE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 80 && !document.querySelector(".today .today-section"); i++) await new Promise(resolve => setTimeout(resolve, 150));
  await new Promise(resolve => setTimeout(resolve, 400));
  done({
    sections: [...document.querySelectorAll(".today-section > h2")].map(node => node.textContent),
    greeting: document.querySelector(".today h1")?.textContent ?? null,
    mailEmpty: document.querySelector('[aria-label="Mail"]')?.textContent ?? "",
    weatherEmpty: document.querySelector(".today-weather-empty")?.textContent ?? "",
    tabsListed: document.querySelectorAll('[aria-label="Pick up where you left off"] .today-row').length,
  });
})().catch(error => done(String(error)));
"""

OPEN = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (const tab of gBrowser.tabs.filter(tab => tab.linkedBrowser.currentURI.spec.startsWith("about:lima?view=integrations"))) gBrowser.removeTab(tab, { animate: false });
  const tab = gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  await p.until(() => tab.linkedBrowser.currentURI.spec === arguments[0]);
  done(p.handle(tab));
})().catch(error => done(String(error)));
"""

FILLED = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const [mail] = arguments;
  const google = ChromeUtils.importESModule("resource://lima/LimaGoogleEssentials.sys.mjs");
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  Services.prefs.setBoolPref(google.GOOGLE_PREF, true);
  // Today is "today" from 4 AM to midnight: pin its clock to 10 AM so the
  // meetings below are today whatever time the test runs.
  const morning = new Date(); morning.setHours(10, 0, 0, 0);
  const now = morning.getTime();
  Services.prefs.setStringPref("lima.today.clockForTests", String(now));
  google.rememberForTests("mail", mail);
  google.rememberForTests("calendar", { account: 0, meetings: [
    { id: "a", title: "Standup", startsAt: now + 20 * 60000, endsAt: now + 50 * 60000, allDay: false,
      joinURL: "https://meet.google.com/abc-defg-hij", link: "https://calendar.google.com/calendar/u/0/r/event?eid=c3RhbmR1cA" },
    { id: "b", title: "Q4 planning", startsAt: now + 3 * 3600000, endsAt: now + 4 * 3600000, allDay: false, joinURL: null, link: null },
  ] });
  await LimaBridge.request("notes.create", { title: "Trip ideas", kind: "classic", markdown: "Lisbon in March, maybe Porto too." });
  const fixture = gBrowser.addTab(arguments[1], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });
  await p.until(() => fixture.linkedBrowser.currentURI.spec === arguments[1]);
  const { LimaToday, isTodayTab } = ChromeUtils.importESModule("resource://lima/LimaToday.sys.mjs");
  const tab = LimaToday.show(window, { select: true });
  await p.wait(300);
  await p.until(() => !tab.hasAttribute("busy"));
  await p.wait(300);
  done(p.handle(tab));
})().catch(error => done(String(error)));
"""

FILLED_PAGE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 80 && !document.querySelector(".today .today-join"); i++) await new Promise(resolve => setTimeout(resolve, 150));
  await new Promise(resolve => setTimeout(resolve, 400));
  const text = selector => document.querySelector(selector)?.textContent ?? "";
  done({
    meetings: [...document.querySelectorAll('[aria-label="Today\'s calendar"] .today-row strong')].map(node => node.textContent),
    join: document.querySelectorAll(".today-join").length,
    mail: text('[aria-label="Mail"] .today-count'),
    previews: [...document.querySelectorAll('[aria-label="Mail"] .today-row strong')].map(node => node.textContent),
    notes: [...document.querySelectorAll('[aria-label="Notes you\'ve been working on"] .today-row strong')].map(node => node.textContent),
    tabs: [...document.querySelectorAll('[aria-label="Pick up where you left off"] .today-row strong')].map(node => node.textContent),
  });
})().catch(error => done(String(error)));
"""

THEME = r"""
const done = arguments[arguments.length - 1];
(async () => {
  Services.prefs.setStringPref("lima.theme", arguments[0]);
  await p.wait(600);
  done(true);
})().catch(error => done(String(error)));
"""

SITE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const [page, other] = arguments;
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const { LimaAutomations } = ChromeUtils.importESModule("resource://lima/LimaAutomations.sys.mjs");
  const out = {};
  const now = Date.now();
  const base = { enabled: true, createdAt: now, updatedAt: now };
  await LimaBridge.request("automation.save", { automation: { ...base, id: "site-bolt", title: "Note the Fixture",
    trigger: { kind: "site", sites: ["127.0.0.1/site"] }, steps: [{ id: "n1", type: "notify", title: "Bolt ran" }] } });
  await LimaBridge.request("automation.save", { automation: { ...base, id: "site-auto", title: "Greet the Fixture",
    trigger: { kind: "site", sites: ["127.0.0.1/auto"], auto: true }, steps: [{ id: "n2", type: "notify", title: "Auto ran" }] } });
  await LimaBridge.request("automation.save", { automation: { ...base, id: "come-back", title: "Welcome Back",
    trigger: { kind: "wake" }, steps: [{ id: "n3", type: "notify", title: "Welcome back ran" }] } });
  await LimaBridge.request("automation.save", { automation: { ...base, id: "every-30", title: "Stretch",
    trigger: { kind: "interval", every: 30 }, steps: [{ id: "w1", type: "wait", seconds: 1 }] } });
  await LimaAutomations.sync();
  const button = document.getElementById("lima-automation-button");
  out.button = !!button;

  const load = async url => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    gBrowser.selectedTab = tab;
    await p.until(() => tab.linkedBrowser.currentURI.spec === url && !tab.hasAttribute("busy"));
    await p.wait(300);
    return tab;
  };
  await load(other);
  out.hiddenElsewhere = button?.hidden;
  await load(page);
  out.shownOnSite = button ? !button.hidden : false;
  out.tooltip = button?.getAttribute("tooltiptext");
  button?.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
  out.boltRan = !!(await p.until(() => p.toasts().some(text => text.includes("Bolt ran"))));
  const autoTab = await load(page.replace("/site", "/auto"));
  out.autoRan = !!(await p.until(() => p.toasts().some(text => text.includes("Auto ran"))));
  // Once per tab: reloading doesn't run it again.
  const runs = async id => (await LimaBridge.request("automation.get", { id })).runs?.length ?? 0;
  const before = await runs("site-auto");
  autoTab.linkedBrowser.reload();
  await p.wait(1500);
  out.oncePerTab = (await runs("site-auto")) === before;
  out.quietSuccess = !p.toasts().some(text => text.includes("Greet the Fixture"));

  const { LimaComeBack } = ChromeUtils.importESModule("resource://lima/LimaComeBack.sys.mjs");
  LimaComeBack.simulate("idle");
  out.wakeRan = !!(await p.until(() => p.toasts().some(text => text.includes("Welcome back ran"))));
  out.schedule = LimaAutomations.schedule().map(item => `${item.title}: ${item.when}`);
  out.lastRun = (await LimaBridge.request("automation.get", { id: "come-back" })).runs?.at(-1)?.trigger ?? null;
  done(out);
})().catch(error => done(String(error)));
"""

SETTINGS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 80 && !document.querySelector(".google-settings .setting-check"); i++) {
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  await new Promise(resolve => setTimeout(resolve, 500));
  const cards = [...document.querySelectorAll(".settings-pane:not([hidden]) .card > h2")].map(node => node.textContent);
  done({ cards });
})().catch(error => done(String(error)));
"""

# Automations, a tool of their own (round 7): what's coming up.
COMING = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 80 && !document.querySelector(".automation-list li[data-automation]"); i++) await new Promise(resolve => setTimeout(resolve, 150));
  await new Promise(resolve => setTimeout(resolve, 400));
  done({ coming: document.querySelector(".automation-coming:not([hidden])")?.textContent ?? "" });
})().catch(error => done(String(error)));
"""

EDITOR = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 80 && !document.querySelector("dialog.automation-sheet[open]"); i++) await new Promise(resolve => setTimeout(resolve, 150));
  await new Promise(resolve => setTimeout(resolve, 400));
  // A saved automation opens at the walkthrough's review, which links back to When.
  const page = document.querySelector(".automation-page:not([hidden])")?.dataset.page ?? null;
  done({ page, when: document.querySelector(".automation-choice[aria-checked=true]")?.dataset.kind ?? null,
    history: document.querySelector(".automation-history summary")?.textContent ?? null,
    buttons: [...document.querySelectorAll(".automation-sheet-foot button")].filter(node => !node.hidden).map(node => node.textContent) });
})().catch(error => done(String(error)));
"""


class Page(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        title = f"Fixture {self.path.strip('/') or 'home'}"
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(f"<!doctype html><meta charset=utf-8><title>{title}</title><p>{title}</p>".encode())


def main(app):
    failures = []

    def expect(name, ok, detail):
        print(f"{'ok  ' if ok else 'FAIL'} {name}: {detail}")
        if not ok:
            failures.append(name)

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}"
        with tempfile.TemporaryDirectory(prefix="lima-google-today-", dir="/tmp") as directory:
            lima = Lima(app, Path(directory))

            def chrome(script, args=()):
                out = run_script(lima.send, "chrome", HELPERS + script, list(args))
                if isinstance(out, str) and ("Error" in out or "error" in out):
                    raise RuntimeError(out)
                return out

            def content(handle, script, args=()):
                lima.send("Marionette:SetContext", {"value": "content"})
                lima.send("WebDriver:SwitchToWindow", {"handle": handle})
                out = run_script(lima.send, "content", script, list(args))
                lima.send("Marionette:SetContext", {"value": "chrome"})
                if isinstance(out, str):
                    raise RuntimeError(out)
                return out

            def shoot(name):
                lima.send("Marionette:SetContext", {"value": "chrome"})
                shot = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
                SHOTS.mkdir(parents=True, exist_ok=True)
                (SHOTS / f"{name}.png").write_bytes(base64.b64decode(shot))
            try:
                lima.start()
                lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 860})
                assert lima.run(SETUP) is True

                readers = chrome(READERS, [(FIXTURES / "gmail-inbox.html").read_text(), (FIXTURES / "calendar-day.html").read_text()])
                mail, cal = readers["mail"] or {}, readers["cal"] or {}
                expect("Gmail: the unread count", mail.get("unread") == 2, mail.get("unread"))
                expect("Gmail: the account from the address", mail.get("account") == 1, mail.get("account"))
                previews = mail.get("previews") or []
                expect("Gmail: unread rows only, newest first", [m["subject"] for m in previews] == ["Draft for Thursday", "Your December statement is ready"],
                       [m["subject"] for m in previews])
                first = previews[0] if previews else {}
                expect("Gmail: sender, preview and a link to the thread",
                       first.get("sender") == "Maya Chen" and first.get("snippet", "").startswith("Here's the latest")
                       and first.get("link") == "https://mail.google.com/mail/u/1/#inbox/18c2f5a1b2c3d4e5", first)
                expect("Gmail: when it arrived", isinstance(first.get("receivedAt"), (int, float)), first.get("receivedAt"))
                expect("Gmail: no previews outside the inbox", readers["notInboxPreviews"] == 0, readers["notInboxPreviews"])
                expect("Gmail: nothing from another site", readers["elsewhere"] is None, readers["elsewhere"])
                meetings = cal.get("meetings") or []
                titles = [m["title"] for m in meetings]
                expect("Calendar: what's left today and tomorrow, in order", titles == ["Standup", "Q4 planning", "Design review", "Company holiday"], titles)
                by = {m["title"]: m for m in meetings}
                expect("Calendar: Meet join link", by.get("Standup", {}).get("joinURL") == "https://meet.google.com/abc-defg-hij", by.get("Standup"))
                expect("Calendar: Zoom join link", by.get("Design review", {}).get("joinURL") == "https://acme.zoom.us/j/123456789?pwd=abc", by.get("Design review"))
                expect("Calendar: no join link without one", by.get("Q4 planning", {}).get("joinURL") is None, by.get("Q4 planning"))
                expect("Calendar: event link", (by.get("Standup", {}).get("link") or "").startswith("https://calendar.google.com/calendar/u/0/r/event?eid="), by.get("Standup"))
                q4 = by.get("Q4 planning", {})
                expect("Calendar: 11:30 to 1pm lasts 90 minutes", q4.get("endsAt") and q4["endsAt"] - q4["startsAt"] == 90 * 60000, q4)
                expect("Calendar: all-day events marked", by.get("Company holiday", {}).get("allDay") is True, by.get("Company holiday"))

                gating = chrome(GATING)
                expect("Google is off until you turn it on", gating["offByDefault"] and gating["offReads"] == "{}", gating)
                expect("on with no Gmail or Calendar tab reads nothing", gating["onWithoutTabs"] == "{}" and gating["latest"] == "{}", gating)

                today = chrome(TODAY)
                today.update(content(today["handle"], TODAY_PAGE))
                expect("Today stays closed when it's off", today["offShows"] is False, today["offShows"])
                expect("Today opens once a day", today["firstShows"] is True and today["secondShows"] is False and today["tabs"] == 1, today)
                expect("Today never takes your tab while you're using Lima",
                       not today["active"] or (today["keptSelection"] and not today["toast"]), today)
                expect("the day's first open covers the window with the greeting", today["greeted"] and today["greetingCovers"]
                       and (today["greetingText"] or "").startswith("Good "), today)
                expect("Esc skips the greeting", today["greetingEsc"], today)
                expect("the greeting waits while you're in another app", today["backgroundShows"] and not today["backgroundGreeting"], today)
                expect("…and plays when you come back; a click skips it", today["comeBackGreeting"] and today.get("clickSkips"), today)
                expect("Today draws its sections", today["sections"] == ["Today's calendar", "Mail", "Due", "Notes you've been working on", "Pick up where you left off", "What Lima learned"], today["sections"])
                expect("Today greets you", (today["greeting"] or "").startswith("Good "), today["greeting"])
                expect("Each empty part says how to fill it", "Settings" in today["mailEmpty"] and "weather" in today["weatherEmpty"].lower(), today)
                for theme in ("light", "dark"):
                    chrome(THEME, [theme])
                    content(today["handle"], "arguments[arguments.length - 1](true);")
                    shoot(f"today-{theme}")

                handle = chrome(FILLED, [mail, f"{base}/reading"])
                filled = content(handle, FILLED_PAGE)
                expect("Today lists meetings with Join", filled["meetings"][:2] == ["Standup", "Q4 planning"] and filled["join"] == 1, filled)
                expect("Today counts unread mail with previews", filled["mail"].startswith("2 unread") and "Draft for Thursday" in filled["previews"], filled)
                expect("Today lists recent notes", "Trip ideas" in filled["notes"], filled)
                expect("Today lists the tabs you left open", "Fixture reading" in filled["tabs"], filled)
                for theme in ("light", "dark"):
                    chrome(THEME, [theme])
                    content(handle, "arguments[arguments.length - 1](true);")
                    shoot(f"today-filled-{theme}")

                site = chrome(SITE, [f"{base}/site", f"{base}/other"])
                expect("the address field has the automation bolt", site["button"], site)
                expect("the bolt hides on other sites", site["hiddenElsewhere"] is True, site)
                expect("the bolt shows on the automation's site", site["shownOnSite"] and "Note the Fixture" in (site["tooltip"] or ""), site)
                expect("clicking the bolt runs it", site["boltRan"], site)
                expect("a site automation can run by itself", site["autoRan"], site)
                expect("…once per tab", site["oncePerTab"], site)
                expect("…and quietly when it works", site["quietSuccess"], site)
                expect("coming back to the Mac runs its automations", site["wakeRan"] and site["lastRun"] == "wake", site)
                expect("schedules list their next run", any(item.startswith("Stretch: Every 30 minutes") for item in site["schedule"]), site["schedule"])
                for theme in ("light", "dark"):
                    chrome(THEME, [theme])
                    shoot(f"site-bolt-{theme}")

                for theme in ("light", "dark"):
                    chrome(THEME, [theme])
                    settings = content(chrome(OPEN, ["about:lima?view=integrations&section=google"]), SETTINGS)
                    shoot(f"settings-integrations-{theme}")
                expect("Settings has the Google and Today cards", "Google Mail & Calendar" in settings["cards"] and "Today" in settings["cards"], settings["cards"])
                expect("Settings links to Automations", "Automations" in settings["cards"], settings["cards"])
                coming = content(chrome(OPEN, ["about:lima?view=automations"]), COMING)
                expect("Automations show what's coming up", "Stretch" in coming["coming"], coming)
                for theme in ("light", "dark"):
                    chrome(THEME, [theme])
                    editor = content(chrome(OPEN, ["about:lima?view=automations&automation=site-bolt"]), EDITOR)
                    shoot(f"automation-editor-{theme}")
                expect("the editor opens at the review with the site trigger, history and Try", editor["page"] == "review" and editor["when"] == "site"
                       and (editor["history"] or "").startswith("History") and "Try" in editor["buttons"], editor)
            finally:
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()
        server.shutdown()
    if failures:
        print(f"\n{len(failures)} check(s) failed: {', '.join(failures)}")
        sys.exit(1)
    print("\nall checks passed")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "build" / "Lima.app"))
