#!/usr/bin/env python3
"""The Welcome Tour and Translate This Page in a packaged Lima.

The tour runs as coach marks on the real window: "tutorial" in Lima Search
offers it first and starts it on Lima Search's own field; Try It opens Lima
Search to type one thing and the tour carries on when it closes; Next, Back
and Skip work; each callout points at its control, dims the rest slightly
and glides to the next one (and doesn't move under Reduce Motion); steps for
controls that aren't on screen are skipped; five essential cards come
before More to try, whose items open Lima Search; Settings → About Lima →
Help starts it too; and it changes no setting. A new profile opens on
Welcome (not Lima Search), with Today off and offered there, unticked. Translate This Page reads a French
page as French, offers itself first for "translate" and in the site panel.
(Translating itself downloads a language model from Mozilla, so it needs a
person with a network.) Screenshots go to build/tour/.

    python3 browser/tests/welcome_tour.py build/Lima.app
"""
import base64
import http.server
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "build" / "tour"

FRENCH = ("<!doctype html><html lang=fr><head><meta charset=utf-8><title>Une page en français</title></head><body><article>"
          + "<p>Le navigateur garde vos onglets en ordre et votre carnet à portée de main. " * 30 + "</p></article></body></html>").encode()


class Pages(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(FRENCH)))
        self.end_headers()
        self.wfile.write(FRENCH)

    def log_message(self, *args):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) { const value = await test(); if (value) return value; }
  return test();
}
const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
const { LimaTour } = ChromeUtils.importESModule("resource://lima/LimaTour.sys.mjs");
const panel = () => LimaSearchPanel.panelFor(window);
const searchOpen = () => document.getElementById("lima-search-scrim")?.hidden === false;
const input = () => document.getElementById("lima-search-input");
const press = (key, target = input()) => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
async function type(text) { input().value = text; input().dispatchEvent(new Event("input", { bubbles: true })); await wait(200); }
const card = () => document.querySelector("#lima-tour .lima-tour-card");
const rect = node => { const box = node?.getBoundingClientRect(); return box ? { left: Math.round(box.left), top: Math.round(box.top), right: Math.round(box.right), bottom: Math.round(box.bottom) } : null; };
function snapshot() {
  const out = {};
  for (const name of Services.prefs.getChildList("")) {
    // Settings, not state: what you ran recently and tips shown are records, not choices.
    if (!Services.prefs.prefHasUserValue(name) || !name.startsWith("lima.") || /^lima\.(commands\.recent|tips\.|today\.lastShown)/.test(name)) continue;
    const type = Services.prefs.getPrefType(name);
    out[name] = type === Services.prefs.PREF_BOOL ? Services.prefs.getBoolPref(name) : type === Services.prefs.PREF_INT ? Services.prefs.getIntPref(name) : Services.prefs.getStringPref(name);
  }
  return out;
}
const run = task => task().then(value => done(value ?? true), error => done({ error: String(error), stack: error.stack }));
"""

SETUP = COMMON + r"""
run(async () => {
  await until(() => window.limaAttached, 30000);
  await gZenStartup.promiseInitialized;
  await wait(1500);
  // First launch: Welcome is the tab in front, not Lima Search over a blank page.
  const first = { selected: gBrowser.selectedBrowser.currentURI.spec, searchOpen: searchOpen(),
    today: Services.prefs.prefHasUserValue("lima.today.enabled") };
  // Lima Search can still open on its own on an empty startup tab later on.
  if (searchOpen()) panel().close({ restoreFocus: false });
  // A temporary tab, so the Tabs header (the broom and Clear All) shows.
  gBrowser.selectedTab = gBrowser.addTrustedTab("about:blank");
  await wait(500);
  return first;
});
"""

TOUR = COMMON + r"""
run(async () => {
  const out = {};
  const before = snapshot();
  // "tutorial" in Lima Search: Show the Welcome Tour is row one; Return starts it.
  LimaSearchPanel.open(window, "");
  await wait(200);
  await type("tutorial");
  out.first = document.querySelector("#lima-search-results [role=option]")?.dataset.key;
  press("Enter");
  const started = await until(() => LimaTour.current(window));
  out.started = started;
  out.searchClosed = !searchOpen();
  out.steps = started?.steps;
  // Step 1 points at the search field: the spotlight surrounds it and the callout sits beside it.
  const field = document.getElementById("urlbar");
  out.spot = rect(document.querySelector("#lima-tour .lima-tour-spot"));
  out.field = rect(field);
  out.card = rect(card());
  out.title = document.querySelector("#lima-tour .lima-tour-title")?.textContent;
  out.lines = [...document.querySelectorAll("#lima-tour .lima-tour-lines li")].map(node => node.textContent);
  out.next = document.querySelector("#lima-tour .lima-tour-next")?.textContent;
  out.tryIt = document.querySelector("#lima-tour .lima-tour-try:not([hidden])")?.textContent ?? null;
  out.count = document.querySelector("#lima-tour .lima-tour-count")?.textContent;
  out.backHidden = document.querySelector("#lima-tour .lima-tour-back")?.hidden;
  out.focus = document.activeElement?.className;
  out.dim = getComputedStyle(document.querySelector("#lima-tour .lima-tour-spot")).boxShadow.includes("rgba");
  return out;
});
"""

TRY_IT = COMMON + r"""
run(async () => {
  const out = {};
  // Try It: Lima Search opens over the tour so you can type one thing.
  document.querySelector("#lima-tour .lima-tour-try").click();
  out.searchOpen = await until(() => searchOpen());
  out.tourHidden = document.getElementById("lima-tour")?.hidden === true;
  await type("github");
  out.rows = document.querySelectorAll("#lima-search-results [role=option]").length;
  // Escape closes Lima Search.
  press("Escape");
  // The tour carries on at the sidebar.
  out.resumed = await until(() => LimaTour.current(window)?.step === "sidebar" && document.getElementById("lima-tour")?.hidden === false);
  out.state = LimaTour.current(window);
  out.lines = [...document.querySelectorAll("#lima-tour .lima-tour-lines li")].map(node => node.textContent);
  out.glide = document.getElementById("lima-tour")?.hasAttribute("data-glide");
  out.transition = getComputedStyle(card()).transitionDuration;
  out.anchor = LimaTour.current(window)?.anchor;
  await wait(400); // let the glide finish before the screenshot
  return out;
});
"""

WALK = COMMON + r"""
run(async () => {
  const out = { seen: [LimaTour.current(window)?.step] };
  // Back, then Next again.
  document.querySelector("#lima-tour .lima-tour-back").click();
  await wait(300);
  out.back = LimaTour.current(window)?.step;
  document.querySelector("#lima-tour .lima-tour-next").click();
  await wait(300);
  out.forward = LimaTour.current(window)?.step;
  const anchors = {};
  for (let i = 0; i < 16 && LimaTour.current(window); i++) {
    const state = LimaTour.current(window);
    // Where the glide lands (headless windows can hold CSS transitions back).
    anchors[state.step] = { anchor: state.anchor, card: state.landing?.card, spot: state.landing?.spot };
    if (state.step === "cleanup") anchors.cleanup.header = [...document.querySelectorAll("[lima-tabs-bar]")].map(rect).find(box => box.bottom - box.top >= 8 && box.right - box.left >= 8);
    if (state.step === "notebook") anchors.notebook.button = rect(document.getElementById("lima-notes-shortcut"));
    if (state.step === "more") anchors.more.items = [...document.querySelectorAll("#lima-tour .lima-tour-more-item")].map(node => node.dataset.query);
    if (state.step === "done") { anchors.done.text = [...document.querySelectorAll("#lima-tour .lima-tour-lines li")].map(node => node.textContent); anchors.done.next = document.querySelector("#lima-tour .lima-tour-next")?.textContent; break; }
    anchors[state.step].tryIt = document.querySelector("#lima-tour .lima-tour-try:not([hidden])")?.textContent ?? null;
    anchors[state.step].dots = document.querySelectorAll("#lima-tour .lima-tour-dots li[data-done]").length;
    document.querySelector("#lima-tour .lima-tour-next").click();
    await wait(700); // the glide is 220 ms; under load, give it time to land
    out.seen.push(LimaTour.current(window)?.step);
  }
  out.anchors = anchors;
  document.querySelector("#lima-tour .lima-tour-next").click();
  await wait(400);
  out.ended = !LimaTour.current(window) && !document.getElementById("lima-tour");
  return out;
});
"""

# More to try: an item opens Lima Search with its name typed, and the tour
# comes back to the same card when it closes.
MORE = COMMON + r"""
run(async () => {
  const out = {};
  LimaTour.start(window);
  await wait(200);
  for (let i = 0; i < 10 && LimaTour.current(window)?.step !== "more"; i++) { LimaTour.next(window); await wait(300); }
  out.step = LimaTour.current(window)?.step;
  document.querySelector("#lima-tour .lima-tour-more-item[data-query='new container']")?.click();
  out.searchOpen = await until(() => searchOpen());
  out.query = input().value;
  out.tourHidden = document.getElementById("lima-tour")?.hidden === true;
  panel().close({ restoreFocus: false });
  out.back = await until(() => LimaTour.current(window)?.step === "more" && document.getElementById("lima-tour")?.hidden === false);
  LimaTour.end(window);
  await wait(300);
  return out;
});
"""

REDUCED = COMMON + r"""
run(async () => {
  const out = {};
  // Under Reduce Motion nothing travels: the callout crossfades in place.
  Services.prefs.setIntPref("ui.prefersReducedMotion", 1);
  await wait(200);
  LimaTour.start(window);
  await wait(200);
  LimaTour.tryIt(window);
  await until(() => searchOpen());
  panel().close({ restoreFocus: false });
  await until(() => LimaTour.current(window)?.step === "sidebar");
  out.reduce = document.getElementById("lima-tour")?.hasAttribute("data-reduce");
  out.glide = document.getElementById("lima-tour")?.hasAttribute("data-glide");
  out.transition = getComputedStyle(card()).transitionDuration;
  // Skip ends it, and Escape too.
  document.querySelector("#lima-tour .lima-tour-skip").click();
  await wait(300);
  out.skipped = !LimaTour.current(window);
  LimaTour.start(window);
  await wait(200);
  press("Escape", card());
  await wait(300);
  out.escaped = !LimaTour.current(window);
  Services.prefs.clearUserPref("ui.prefersReducedMotion");
  return out;
});
"""

HIDDEN = COMMON + r"""
run(async () => {
  // No temporary tabs: no Tabs header, so the broom's step is skipped.
  const header = document.querySelector("[lima-tabs-bar]");
  header?.style.setProperty("display", "none");
  LimaTour.start(window);
  await wait(200);
  const steps = LimaTour.current(window)?.steps;
  LimaTour.end(window);
  header?.style.removeProperty("display");
  await wait(300);
  return { steps };
});
"""

UNCHANGED = COMMON + r"""
const [before] = arguments;
run(async () => {
  const after = snapshot();
  const changed = Object.keys({ ...before, ...after }).filter(name => JSON.stringify(before[name]) !== JSON.stringify(after[name]));
  return { changed };
});
"""

SNAPSHOT = COMMON + r"""
run(async () => snapshot());
"""

SETTINGS_TOUR = COMMON + r"""
run(async () => {
  const state = await until(() => LimaTour.current(window), 5000);
  LimaTour.end(window);
  return state ?? { none: true };
});
"""

TRANSLATE = COMMON + r"""
const [url] = arguments;
run(async () => {
  const out = {};
  // Marionette turns Firefox's translation off for automation (RecommendedPreferences); Lima ships it on.
  Services.prefs.setBoolPref("browser.translations.enable", true);
  const tab = gBrowser.addTrustedTab(url);
  gBrowser.selectedTab = tab;
  await until(() => !tab.hasAttribute("busy") && tab.linkedBrowser.contentTitle === "Une page en français", 15000);
  await wait(800);
  const { LimaTranslate } = ChromeUtils.importESModule("resource://lima/LimaTranslate.sys.mjs");
  out.state = await LimaTranslate.state(tab.linkedBrowser);
  LimaSearchPanel.open(window, "");
  await wait(200);
  await type("translate");
  out.first = document.querySelector("#lima-search-results [role=option]")?.dataset.key;
  panel().close({ restoreFocus: false });
  // The site panel offers it as "Translate from French".
  const button = document.getElementById("zen-site-data-icon-button");
  button?.click();
  out.link = await until(() => { const link = document.getElementById("lima-site-translate"); return link && !link.hidden && link.textContent; }, 4000);
  document.getElementById("lima-site-panel")?.hidePopup?.();
  gBrowser.removeTab(tab);
  return out;
});
"""


def main():
    app = Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app").resolve()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    failures = []

    def expect(name, ok, detail):
        print(f"{'ok  ' if ok else 'FAIL'} {name}: {detail}", flush=True)
        if not ok:
            failures.append(name)

    def shoot(lima, name):
        lima.send("Marionette:SetContext", {"value": "chrome"})
        SHOTS.mkdir(parents=True, exist_ok=True)
        (SHOTS / f"{name}.png").write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]))

    with tempfile.TemporaryDirectory(prefix="lima-tour-", dir="/tmp") as temp:
        lima = Lima(app, Path(temp))
        lima.start()
        try:
            lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 820})
            chrome = lambda script, *args: run_script(lima.send, "chrome", script, list(args))
            first = chrome(SETUP)
            if not isinstance(first, dict) or "error" in first:
                raise RuntimeError(first)
            expect("first launch selects Welcome, with Lima Search closed", first["selected"] == "about:lima?view=welcome" and not first["searchOpen"], first)
            expect("Today is off on a new install", not first["today"], first)
            before = chrome(SNAPSHOT)
            tour = chrome(TOUR)
            if "error" in tour:
                raise RuntimeError(tour)
            expect("tutorial offers the Welcome Tour first", tour["first"] == "cmd:welcome-tour", tour["first"])
            expect("Return starts it on Lima Search", (tour["started"] or {}).get("step") == "search" and tour["searchClosed"], tour["started"])
            expect("five essential cards, More to try, then done", tour["steps"] == ["search", "sidebar", "cleanup", "notebook", "rewind", "more", "done"]
                   and (tour.get("count") or "").startswith("Getting around · 1 of 7"), (tour["steps"], tour.get("count")))
            field, spot, card = tour["field"], tour["spot"], tour["card"]
            expect("the spotlight surrounds the search field", spot and field and spot["left"] <= field["left"] and spot["right"] >= field["right"]
                   and spot["top"] <= field["top"] and spot["bottom"] >= field["bottom"], (spot, field))
            expect("the callout sits beside it, not over it", card and field and (card["top"] >= field["bottom"] or card["left"] >= field["right"]), (card, field))
            expect("its words", tour["title"] == "Lima Search" and tour["lines"][0].startswith("Go anywhere, find any tab"), (tour["title"], tour["lines"]))
            expect("Try It beside Next, no Back on the first step", tour["tryIt"] == "Try It" and tour["next"] == "Next" and tour["backHidden"], (tour["tryIt"], tour["next"], tour["backHidden"]))
            expect("Try It has focus", "lima-tour-try" in (tour["focus"] or ""), tour["focus"])
            expect("the rest of the window is dimmed", tour["dim"], tour["dim"])
            shoot(lima, "tour-search-light")

            tried = chrome(TRY_IT)
            expect("Try It opens Lima Search over the tour", tried["searchOpen"] and tried["tourHidden"] and tried["rows"] > 0, tried)
            expect("closing it carries the tour on to the sidebar", tried["resumed"], tried["state"])
            expect("Essentials, pinned tabs and folders, in two lines", len(tried["lines"]) == 2 and "Shelf" in tried["lines"][0], tried["lines"])
            expect("trying Lima Search ticked it off", "search" in (tried["state"] or {}).get("done", []), tried["state"])
            expect("no Essentials or pinned tabs yet: it points at the tab list", tried["anchor"] == "tabs", tried["anchor"])
            expect("the callout glides to the next control", tried["glide"] and tried["transition"] not in ("0s", ""), (tried["glide"], tried["transition"]))
            shoot(lima, "tour-sidebar-light")

            walk = chrome(WALK)
            expect("Back and Next", walk["back"] == "search" and walk["forward"] in ("sidebar", "search"), (walk["back"], walk["forward"]))
            anchors = walk["anchors"]
            cleanup = anchors.get("cleanup", {})
            expect("the broom step points at the Tabs header", cleanup.get("anchor") == "tabs-header" and cleanup.get("spot") and cleanup.get("header")
                   and cleanup["spot"]["top"] <= cleanup["header"]["top"] and cleanup["spot"]["bottom"] >= cleanup["header"]["bottom"], cleanup)
            notebook = anchors.get("notebook", {})
            expect("Save to Notebook points at the Notes button", notebook.get("anchor") == "notes" and notebook.get("spot") and notebook.get("button")
                   and notebook["spot"]["left"] <= notebook["button"]["left"] and notebook["spot"]["right"] >= notebook["button"]["right"], notebook)
            done = anchors.get("done", {})
            expect("the last step says how much you tried and where to find it again", (done.get("text") or [])[-1:] == ["Find this tour again by searching tutorial."]
                   and "You tried 1 of" in (done.get("text") or [""])[0] and done.get("next") == "Done", done)
            expect("cards you can try have Try It", anchors.get("notebook", {}).get("tryIt") == "Write a Note" and anchors.get("rewind", {}).get("tryIt") == "Open Rewind"
                   and anchors.get("more", {}).get("tryIt") is None, {key: value.get("tryIt") for key, value in anchors.items()})
            expect("More to try lists the rest, containers and Sync among them", anchors.get("more", {}).get("items") == ["split view", "mini lima", "new container", "sync", "lock lima", "automations"],
                   anchors.get("more"))
            expect("the dots fill in as you go", anchors.get("more", {}).get("dots") == 1, anchors.get("more"))
            expect("Done ends it", walk["ended"], walk["ended"])

            more = chrome(MORE)
            expect("a More to try item opens Lima Search with its name, then the tour comes back", more.get("step") == "more" and more.get("searchOpen")
                   and more.get("query") == "new container" and more.get("tourHidden") and more.get("back"), more)

            reduced = chrome(REDUCED)
            expect("under Reduce Motion nothing travels", reduced["reduce"] and not reduced["glide"] and reduced["transition"] in ("0s", ""), reduced)
            expect("Skip and Esc end it", reduced["skipped"] and reduced["escaped"], reduced)
            hidden = chrome(HIDDEN)
            expect("a hidden control's card sits in the middle instead", hidden["steps"] and "cleanup" in hidden["steps"] and hidden["steps"][-1] == "done", hidden)

            unchanged = chrome(UNCHANGED, before)
            expect("the tour changed no setting", unchanged["changed"] == [], unchanged["changed"])

            for theme in ("light", "dark"):
                chrome(COMMON + f'run(async () => {{ Services.prefs.setStringPref("lima.theme", "{theme}"); await wait(300); '
                       'LimaTour.start(window); LimaTour.tryIt(window); await until(() => searchOpen()); panel().close({ restoreFocus: false }); '
                       'await until(() => LimaTour.current(window)?.step === "sidebar"); LimaTour.next(window); await wait(500); return true; });')
                shoot(lima, f"tour-cleanup-{theme}")
                chrome(COMMON + 'run(async () => { for (let i = 0; i < 10 && LimaTour.current(window)?.step !== "more"; i++) { LimaTour.next(window); await wait(400); } await wait(300); return true; });')
                shoot(lima, f"tour-more-{theme}")
                chrome(COMMON + "run(async () => { LimaTour.end(window); await wait(300); return true; });")
            chrome(COMMON + 'run(async () => { Services.prefs.clearUserPref("lima.theme"); return true; });')

            # Settings → About Lima → Help → Show the Welcome Tour.
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=help"})
            clicked = False
            for _ in range(40):
                clicked = lima.send("WebDriver:ExecuteScript", {"script": "const b = [...document.querySelectorAll('button')].find(n => n.textContent === 'Show the Welcome Tour'); if (b) b.click(); return !!b;", "args": []})["value"]
                if clicked:
                    break

                time.sleep(0.25)
            lima.send("Marionette:SetContext", {"value": "chrome"})
            settings = chrome(SETTINGS_TOUR)
            expect("Settings → About Lima → Help starts it", clicked and settings.get("step") == "search", (clicked, settings))

            # Welcome's last screen offers Today, unticked, beside the default-browser box.
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=welcome"})
            offer = None
            for _ in range(40):
                offer = lima.send("WebDriver:ExecuteScript", {"script": "const next = document.querySelector('.welcome-next'); if (next && !document.getElementById('welcome-today')) next.click();"
                                  " const box = document.getElementById('welcome-today'); return box ? { checked: box.checked, label: box.closest('label').textContent } : null;", "args": []})["value"]
                if offer:
                    break
                time.sleep(0.25)
            expect("Welcome offers Show Today each morning, unticked", offer and not offer["checked"] and offer["label"] == "Show Today each morning", offer)
            lima.send("Marionette:SetContext", {"value": "chrome"})
            for theme in ("light", "dark"):
                chrome(COMMON + f'run(async () => {{ Services.prefs.setStringPref("lima.theme", "{theme}"); await wait(400); return true; }});')
                shoot(lima, f"welcome-choices-{theme}")
            chrome(COMMON + 'run(async () => { Services.prefs.clearUserPref("lima.theme"); return true; });')

            translate = chrome(TRANSLATE, f"http://127.0.0.1:{server.server_address[1]}/fr")
            state = translate.get("state") or {}
            expect("a French page reads as French, in your language next", state.get("from", "").startswith("fr") and state.get("foreign") is True and state.get("translated") is False, state)
            expect("translate offers Translate This Page first", translate.get("first") == "cmd:translate-page", translate.get("first"))
            expect("the site panel offers Translate from French", translate.get("link") == "Translate from French", translate.get("link"))
        finally:
            lima.shut_down()
            server.shutdown()
    if failures:
        print(f"\n{len(failures)} check(s) failed: {', '.join(failures)}")
        sys.exit(1)
    print(f"\nWelcome Tour and Translate passed. Screenshots in {SHOTS}")


if __name__ == "__main__":
    main()
