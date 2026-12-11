#!/usr/bin/env python3
"""Round 6 features in a packaged Lima.

- Scan Text's card appears near where you let go of the drag with Copy,
  Search, Save to Notebook and Translate; a lime time line runs along its
  foot and stops while the pointer is on it; an action closes it at once,
  and otherwise it closes after 10 seconds. Toasts follow the same rule.
  Lima Search shows ⇧⌘2 beside Scan Text on Screen.
- A recipe page shows a card at the bottom of the sidebar (Save to Notebook,
  Print); when it goes, a "Recipe" button in the address field that pulses once
  in lime and offers Save to Notebook and Print; a second
  recipe on the same site the same day doesn't announce itself again.
- Today's "What Lima learned" card: off, it says so with one switch; on, it
  shows what the real snapshot says was learned since yesterday, with
  Forget and Undo, beside the living network (new habits marked).
- Share… opens the share sheet: a link with a live preview that carries a
  small image, plain words about what's left out, every way to share, and a
  locked note that can't be shared until its lock is removed.
- The Notebook graph is one map: links, backlinks and the accent only on the
  note you're on.
- Rewind's "Coming back" shelf lists snoozed tabs with when each wakes, and
  saved sessions.

Screenshots (light and dark) go to build/round6/ or the folder given.

  python3 browser/tests/round6_features.py build/Lima.app [screenshot-dir]
"""
import base64
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima
from notes_editor import Session, check

ROOT = Path(__file__).resolve().parents[2]
RECIPES = Path(__file__).resolve().parent / "fixtures" / "recipes"


def shoot(session, shots, name):
    if not shots:
        return
    for theme in ("light", "dark"):
        session.chrome('Services.prefs.setStringPref("lima.theme", args.theme); await new Promise(r => setTimeout(r, 500)); return true;', theme=theme)
        session.send("Marionette:SetContext", {"value": "content"})
        shot = session.send("WebDriver:TakeScreenshot", {"full": False})["value"]
        (Path(shots) / f"{name}-{theme}.png").write_bytes(base64.b64decode(shot))
    session.chrome('Services.prefs.clearUserPref("lima.theme"); return true;')


def chrome_shot(session, shots, name):
    if not shots:
        return
    session.send("Marionette:SetContext", {"value": "chrome"})
    shot = session.send("WebDriver:TakeScreenshot", {"full": False})["value"]
    (Path(shots) / f"{name}.png").write_bytes(base64.b64decode(shot))


def scan_card(session, failures, results, shots):
    print("Scan Text card")
    state = session.chrome("""
      const { showScan } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
      const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
      const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = 900; canvas.height = 200;
      const context = canvas.getContext("2d");
      context.fillStyle = "#fff"; context.fillRect(0, 0, 900, 200);
      context.fillStyle = "#000"; context.font = "bold 64px Helvetica"; context.fillText("Lima scans 2026", 40, 120);
      const png = canvas.toDataURL("image/png").split(",")[1];
      const record = await LimaBridge.request("capture.put", { png });
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const pointer = { x: window.mozInnerScreenX + 300, y: window.mozInnerScreenY + 200 };
      showScan(window, record.id, { pointer });
      let card = null;
      for (let i = 0; i < 100; i++) { card = document.getElementById("lima-scan-card"); if (card?.querySelector(".lima-scan-text")) break; await wait(100); }
      const area = card?.querySelector(".lima-scan-text");
      const box = card?.getBoundingClientRect();
      const clock = card?.limaClock;
      card?.dispatchEvent(new MouseEvent("mouseenter"));
      const held = clock?.playState;
      card?.dispatchEvent(new MouseEvent("mouseleave"));
      await wait(50);
      const resumed = clock?.playState;
      const line = card?.querySelector(".lima-time-line");
      const out = { text: area?.value ?? null, left: Math.round(box?.left ?? -1), top: Math.round(box?.top ?? -1),
        actions: [...(card?.querySelectorAll(".lima-scan-actions button") ?? [])].map(node => node.textContent),
        line: !!line, lineColor: line ? getComputedStyle(line).backgroundColor : null, duration: clock?.effect?.getTiming().duration ?? null,
        held, resumed, shortcut: LimaCommands.get("scan-text")?.shortcut ?? null };
      // An action closes the card at once.
      const copy = [...(card?.querySelectorAll(".lima-scan-actions button") ?? [])].find(node => node.textContent === "Copy");
      if (!copy) return { ...out, cardText: card?.innerText ?? null };
      copy.click();
      await wait(400);
      out.closedOnAction = !document.getElementById("lima-scan-card");
      out.clipboard = await navigator.clipboard?.readText?.().catch(() => null) ?? null;
      // Left alone, the next one closes after 10 seconds.
      showScan(window, record.id, { pointer });
      for (let i = 0; i < 100 && !document.getElementById("lima-scan-card")?.querySelector(".lima-scan-text"); i++) await wait(100);
      const started = Date.now();
      for (let i = 0; i < 200 && document.getElementById("lima-scan-card"); i++) await wait(100);
      out.closedAfterMs = document.getElementById("lima-scan-card") ? null : Date.now() - started;
      // Toasts: the same rule and the same line.
      const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
      const toast = showToast(window, { title: "Test toast", actions: [["Open", () => {}]] });
      out.toastLine = !!toast?.querySelector(".lima-time-line");
      out.toastDuration = toast?.limaClock?.effect?.getTiming().duration ?? null;
      toast?.querySelector(".lima-toast-actions button")?.click();
      await wait(600);
      out.toastClosedOnAction = !toast?.isConnected || toast.hidden;
      return out;
    """)
    results["scan"] = state
    check(state["text"] and "Lima scans 2026" in state["text"], f"Scan Text read the text: {state['text']}", failures)
    check(abs(state["left"] - 312) <= 4 and abs(state["top"] - 212) <= 4, f"the card appears near where you let go: {state['left']},{state['top']}", failures)
    check(state["actions"][:4] == ["Copy", "Search", "Save to Notebook", "Translate"], f"the card offers its four actions: {state['actions']}", failures)
    check(state["line"] and state["duration"] == 10000, f"a 10-second time line runs along its foot: {state}", failures)
    check(state["held"] == "paused" and state["resumed"] == "running", f"the line stops while the pointer is on the card: {state}", failures)
    check(state["closedOnAction"], "choosing an action closes the card", failures)
    closed = state["closedAfterMs"]
    check(closed is not None and 9000 <= closed <= 16000, f"left alone, the card closes after about 10 s: {closed} ms", failures)
    check(state["toastLine"] and state["toastDuration"] == 10000 and state["toastClosedOnAction"], f"toasts: a 10 s line, and close on action: {state}", failures)
    check(state["shortcut"] == "⇧⌘2", f"Lima Search shows ⇧⌘2 beside Scan Text: {state['shortcut']}", failures)


class Pages(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(RECIPES), **kwargs)

    def log_message(self, *_):
        pass


def recipe_chip(session, failures, results, shots):
    print("Recipe chip")
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        root = f"http://127.0.0.1:{server.server_address[1]}"
        session.chrome('Services.prefs.clearUserPref("lima.recipes.announced"); return true;')
        state = session.chrome("""
          const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
          const principal = Services.scriptSecurityManager.getSystemPrincipal();
          const visit = async url => {
            const tab = gBrowser.addTab(url, { triggeringPrincipal: principal });
            gBrowser.selectedTab = tab;
            for (let i = 0; i < 100 && (tab.linkedBrowser.currentURI.spec !== url || tab.linkedBrowser.webProgress?.isLoadingDocument); i++) await wait(100);
            const chip = document.getElementById("lima-recipe-chip");
            // The sidebar card comes first, with the button hidden.
            let card = null;
            for (let i = 0; i < 30 && !card; i++) { card = document.querySelector(".lima-toast.lima-recipe-notice"); if (!card) await wait(100); }
            const notice = card ? { text: card.querySelector(".lima-toast-copy")?.textContent ?? "", buttons: [...card.querySelectorAll(".lima-toast-actions button")].map(b => b.textContent),
              inSidebar: !!card.closest("#lima-toasts"), chipDuring: !!chip && !chip.hidden } : null;
            // When it goes, the address field's button takes over.
            card?.querySelector(".lima-toast-close")?.click();
            let announced = false;
            for (let i = 0; i < 30; i++) { if (chip && !chip.hidden) { announced ||= chip.hasAttribute("lima-announce"); break; } await wait(100); }
            await wait(300);
            return { notice, shown: !!chip && !chip.hidden, announced, label: chip?.querySelector("label")?.getAttribute("value") ?? null };
          };
          const first = await visit(`${args.root}/microdata-classic.html`);
          const chip = document.getElementById("lima-recipe-chip");
          const pulse = chip ? getComputedStyle(chip).animationName : null;
          chip?.click();
          await wait(300);
          const menu = document.getElementById("lima-recipe-menu");
          const items = [...(menu?.children ?? [])].map(item => item.getAttribute("label"));
          menu?.hidePopup?.();
          const again = await visit(`${args.root}/rdfa-lite.html`);
          const article = await visit(`${args.root}/not-a-recipe-article.html`);
          return { first, pulse, items, again, article, record: Services.prefs.getStringPref("lima.recipes.announced", "") };
        """, root=root)
        results["recipe"] = state
        check(state["first"]["shown"] and state["first"]["label"] == "Recipe", f"a recipe page shows the Recipe chip: {state['first']}", failures)
        check(state["first"]["announced"], f"the chip pulses once in lime when it appears: {state}", failures)
        notice = state["first"].get("notice") or {}
        check(notice.get("inSidebar") and "This page is a recipe" in notice.get("text", "") and notice.get("buttons") == ["Save to Notebook", "Print…"] and not notice.get("chipDuring"),
              f"a recipe page first shows a card at the bottom of the sidebar, without the button: {notice}", failures)
        check(state["items"] == ["Save to Notebook", "Print…"], f"the button offers Save and Print: {state['items']}", failures)
        check(not state["again"]["shown"] and not state["again"].get("notice"), f"a second recipe on the same site the same day doesn't announce itself: {state['again']}", failures)
        check(not state["article"]["shown"], "a page that isn't a recipe shows no chip", failures)
        session.chrome('gBrowser.selectedTab = gBrowser.tabs.find(tab => tab.linkedBrowser.currentURI.spec.endsWith("microdata-classic.html")); await new Promise(r => setTimeout(r, 400)); return true;')
        chrome_shot(session, shots, "recipe-chip")
    finally:
        server.shutdown()


def today_learned(session, failures, results, shots):
    print("Today: What Lima learned")
    session.chrome('Services.prefs.setBoolPref("lima.learning.enabled", false); return true;')
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": "about:lima?view=today"})
    off = session.content("""
      for (let i = 0; i < 80 && !document.querySelector(".today-learned .learned-off, .today-learned .learned-review"); i++) await wait(100);
      const card = document.querySelector(".today-learned");
      return { text: card?.innerText ?? "", switch: !!card?.querySelector("#today-learning-switch"),
        sections: [...document.querySelectorAll(".today-section > h2")].map(node => node.textContent) };
    """)
    results["today_off"] = off
    check("isn't learning" in off["text"] and off["switch"], f"off, the card says so with one switch: {off}", failures)
    check(off["sections"][-1] == "What Lima learned", f"Today has the card: {off['sections']}", failures)
    # Turn it on from the card, then teach it something real.
    session.content("document.querySelector('#today-learning-switch').click(); await wait(800); return true;")
    enabled = session.chrome('return Services.prefs.getBoolPref("lima.learning.enabled", false);')
    check(enabled is True, "the card's switch turns learning on", failures)
    session.chrome("""
      for (let i = 0; i < 20; i++) { const snap = await LimaBridge.request("learning.snapshot"); if (snap.enabled) break; await new Promise(r => setTimeout(r, 200)); }
      await LimaBridge.request("learning.record", { kind: "filed", tabs: [{ id: "t1", url: "https://github.com/lima/app/pull/12", title: "Fix the sidebar" }], folder: "dev-folder", folderName: "Development" });
      await LimaBridge.request("learning.record", { kind: "filed", tabs: [{ id: "t2", url: "https://www.allrecipes.com/recipe/1/pie", title: "Apple pie recipe" }], folder: "cook-folder", folderName: "Cooking" });
      return true;
    """)
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": "about:lima?view=today"})
    # The recipe checks leave a recipe page in front; the network only moves,
    # and rests, in the tab you're looking at.
    session.chrome("""const tab = gBrowser.tabs.find(item => item.linkedBrowser.currentURI.spec === "about:lima?view=today");
      if (tab) gBrowser.selectedTab = tab; await new Promise(r => setTimeout(r, 300)); return true;""")
    session.send("Marionette:SetContext", {"value": "content"})
    on = session.content("""
      for (let i = 0; i < 80 && !document.querySelector(".today-learned .learned-line"); i++) await wait(100);
      await wait(7000); // the network moves for a few seconds on open, then rests
      const lines = [...document.querySelectorAll(".today-learned .learned-line")].map(line => ({ text: line.querySelector(".learned-text").textContent,
        kind: line.dataset.kind, buttons: [...line.querySelectorAll("button")].map(button => button.textContent) }));
      const svg = document.querySelector(".today-learned .learned-network");
      const running = svg ? svg.getAnimations({ subtree: true }).filter(animation => animation.playState === "running").length : -1;
      return { lines, nodes: svg?.querySelectorAll(".learned-node").length ?? 0, fresh: svg?.querySelectorAll(".learned-node.is-new").length ?? 0,
        links: svg?.querySelectorAll(".learned-link").length ?? 0, running,
        samples: svg ? svg.getAnimations({ subtree: true }).filter(animation => animation.playState === "running").slice(0, 4)
          .map(animation => `${animation.animationName ?? animation.constructor.name} t=${Math.round(animation.currentTime)} on ${animation.effect?.target?.getAttribute?.("class")}`) : [],
        sameSvg: svg === document.querySelector(".today-learned .learned-network"), hidden: document.hidden,
        clock: await (async () => { const a = document.timeline.currentTime; await wait(300); return [Math.round(a), Math.round(document.timeline.currentTime)]; })() };
    """)
    results["today_on"] = on
    texts = [line["text"] for line in on["lines"]]
    check("New: github.com pages go to Development" in texts, f"the review says what was learned, from the snapshot: {texts}", failures)
    check(all(line["buttons"][:2] == ["Forget", "Undo"] for line in on["lines"]), f"each line has Forget and Undo: {on['lines']}", failures)
    check(on["nodes"] >= 5 and on["links"] >= 4 and on["fresh"] >= 2, f"the living network draws the habits, new ones marked: {on}", failures)
    if on["running"]:
        on["front"] = session.chrome("""return { selected: gBrowser.selectedBrowser.currentURI.spec, tabs: gBrowser.tabs.map(tab => tab.linkedBrowser.currentURI.spec),
          windows: [...Services.wm.getEnumerator(null)].map(win => [win.document.documentElement.getAttribute("windowtype"), win.windowState, win.document.hidden, win.location.href]) };""")
        session.send("Marionette:SetContext", {"value": "content"})
    check(on["running"] == 0, f"the network rests after a few seconds: {on}", failures)
    session.content("document.querySelector('.today-learned').scrollIntoView({ block: 'center' }); return true;")
    shoot(session, shots, "today")
    forgot = session.content("""
      const line = [...document.querySelectorAll(".today-learned .learned-line")].find(node => node.textContent.includes("github.com"));
      line.querySelector("button").click();
      for (let i = 0; i < 40 && [...document.querySelectorAll(".today-learned .learned-text")].some(node => node.textContent.includes("github.com")); i++) await wait(100);
      return { gone: ![...document.querySelectorAll(".today-learned .learned-text")].some(node => node.textContent.includes("github.com")),
        status: document.querySelector(".learned-status")?.textContent };
    """)
    results["today_forget"] = forgot
    snapshot = session.chrome('return await LimaBridge.request("learning.snapshot");')
    still = [item for model in snapshot["models"] for item in model["items"] if item["context"] == "site:github.com"]
    check(forgot["gone"] and not still, f"Forget forgets it for real: {forgot}, {still}", failures)
    session.chrome('Services.prefs.setBoolPref("lima.learning.enabled", false); return true;')


def share_sheet(session, failures, results, shots):
    print("Share sheet")
    session.editor("structured")
    image = session.chrome("""
      const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = 320; canvas.height = 200;
      const context = canvas.getContext("2d");
      context.fillStyle = "#7c9a2e"; context.fillRect(0, 0, 320, 200);
      return await LimaBridge.request("notes.attachment.put", { data: canvas.toDataURL("image/png").split(",")[1] });
    """)
    note = session.create("Trip plan", f"Pack light.\n\n![Map](lima-attachment:{image['id']})\n\n::embed https://example.com/route\n\nLeave at 9.")
    session.open(note["id"], structured=True)
    state = session.content("""
      const more = document.querySelector(".fmt-menu-button[aria-label='More']");
      more.click();
      await wait(200);
      [...document.querySelectorAll(".fmt-menu-item")].find(item => item.textContent.includes("Share…")).click();
      let sheet = null;
      for (let i = 0; i < 50 && !(sheet = document.querySelector(".share-sheet[open]")); i++) await wait(100);
      for (let i = 0; i < 100 && /Making the link/.test(sheet?.querySelector(".share-line")?.textContent ?? "Making the link"); i++) await wait(100);
      const out = { kinds: [...sheet.querySelectorAll(".share-kind strong")].map(node => node.textContent), line: sheet.querySelector(".share-line").textContent,
        previewImages: sheet.querySelectorAll(".share-preview-page img").length, leftOut: [...sheet.querySelectorAll(".share-preview-page .share-left-out")].map(node => node.textContent),
        button: sheet.querySelector(".share-go").textContent };
      sheet.querySelector(".share-kind[data-kind='pdf']").click();
      out.pdfLine = sheet.querySelector(".share-line").textContent;
      out.pdfButton = sheet.querySelector(".share-go").textContent;
      sheet.querySelector(".share-kind[data-kind='link']").click();
      sheet.querySelector(".share-go").click();
      await wait(600);
      out.closed = !document.querySelector(".share-sheet[open]");
      return out;
    """)
    state["link"] = session.chrome("return await navigator.clipboard.readText();")
    results["share"] = {key: value for key, value in state.items() if key != "link"}
    check(state["kinds"] == ["Link", "PDF", "Markdown", "HTML", "macOS Share", "Copy"], f"every way to share: {state['kinds']}", failures)
    check(state["previewImages"] == 1 and "Embedded page, shown as a link" in state["leftOut"], f"a live preview with the small image: {state}", failures)
    check("Anyone with the link can read it" in state["line"] and "embedded preview" in state["line"], f"it says plainly what's left out: {state['line']}", failures)
    check(state["pdfLine"].startswith("Left out: 1 embedded preview") and state["pdfButton"] == "Save PDF", f"files keep images: {state['pdfLine']}", failures)
    check(state["closed"] and state["link"].startswith("https://lima.liamhosfeld.com/n#") and len(state["link"]) <= 60000,
          f"Copy Link copies a link under the limit and closes: {len(state['link'])}", failures)
    session.send("Marionette:SetContext", {"value": "content"})
    decoded = session.content("""
      const fragment = args.link.split("#")[1].replace(/-/g, "+").replace(/_/g, "/");
      const bytes = Uint8Array.from(atob(fragment + "=".repeat((4 - fragment.length % 4) % 4)), c => c.charCodeAt(0));
      const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
      const note = JSON.parse(text);
      return { title: note.t, images: Object.keys(note.i ?? {}).length, shared: /lima-shared:/.test(note.m), embed: /Embedded page: https:\\/\\/example.com\\/route/.test(note.m) };
    """, link=state["link"])
    results["share_link"] = decoded
    check(decoded["images"] == 1 and decoded["shared"] and decoded["embed"], f"the link carries the image and the embed as a link: {decoded}", failures)
    # A locked note isn't shared until its lock is removed.
    blocked = session.chrome("""
      const { shareBlocked } = ChromeUtils.importESModule("resource://lima/ui/note-share.sys.mjs");
      return shareBlocked({ secured: true });
    """)
    check("Remove its lock" in blocked, f"locked notes ask for the lock to be removed first: {blocked}", failures)


def notebook_graph(session, failures, results, shots):
    print("Notebook graph")
    a = session.create("Graph hub", "See [[Graph spoke]] and [[Graph leaf]].")
    b = session.create("Graph spoke", "Back to [[Graph hub]].")
    session.create("Graph leaf", "Nothing yet.")
    session.create("Graph far", "Links to [[Graph leaf]].")
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": f"about:lima?view=graph&note={a['id']}"})
    state = session.content("""
      for (let i = 0; i < 60 && !document.querySelector(".note-graph-node.focus"); i++) await wait(100);
      await wait(400);
      const focus = document.querySelector(".note-graph-node.focus");
      const card = document.querySelector(".graph-focus-card");
      const groups = [...card.querySelectorAll(".graph-focus-group")].map(group => ({ kind: group.dataset.kind, names: [...group.querySelectorAll("li")].map(li => li.textContent) }));
      const accented = [...document.querySelectorAll(".note-graph-node")].filter(node => getComputedStyle(node).borderTopColor === getComputedStyle(focus).borderTopColor).length;
      const faded = [...document.querySelectorAll(".note-graph-node.faded")].map(node => node.textContent);
      // Choosing another note moves there, without leaving the map.
      [...document.querySelectorAll(".note-graph-node")].find(node => node.textContent === "Graph spoke").click();
      await wait(600);
      return { focus: focus?.textContent, groups, accented, faded, moved: document.querySelector(".note-graph-node.focus")?.textContent, url: location.href,
        legend: [...document.querySelectorAll(".graph-key")].map(node => node.textContent) };
    """)
    results["graph"] = state
    links = next((group["names"] for group in state["groups"] if group["kind"] == "link"), [])
    backlinks = next((group["names"] for group in state["groups"] if group["kind"] == "backlink"), [])
    check(state["focus"] == "Graph hub" and sorted(links) == ["Graph leaf", "Graph spoke"] and backlinks == ["Graph spoke"],
          f"links and backlinks of the note you're on: {state}", failures)
    check(state["accented"] == 1, f"the accent marks only the note you're on: {state['accented']}", failures)
    check("Graph far" in state["faded"], "notes not connected to it step back", failures)
    check(state["moved"] == "Graph spoke", f"choosing a note moves the map to it: {state}", failures)
    check(state["legend"] == ["Links", "Backlinks", "Related by meaning"], f"the legend names the three kinds: {state['legend']}", failures)
    shoot(session, shots, "notebook-graph")


def rewind_shelf(session, failures, results, shots):
    print("Rewind: Coming back")
    session.chrome("""
      const { LimaSnooze } = ChromeUtils.importESModule("resource://lima/LimaSnooze.sys.mjs");
      const principal = Services.scriptSecurityManager.getSystemPrincipal();
      const tab = gBrowser.addTab("https://example.com/lima-coming-back", { triggeringPrincipal: principal, inBackground: true });
      await new Promise(resolve => setTimeout(resolve, 800));
      await LimaSnooze.snooze(window, [tab], Date.now() + 3 * 3600_000);
      await LimaBridge.request("browsing.saveSession", { name: "Weekend reading", pages: [{ url: "https://example.com/a", title: "A" }, { url: "https://example.com/b", title: "B" }] }).catch(error => String(error));
      return true;
    """)
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": "about:lima?view=rewind"})
    state = session.content("""
      for (let i = 0; i < 80 && document.querySelector(".rw-coming")?.hidden !== false; i++) await wait(100);
      await wait(400);
      const shelf = document.querySelector(".rw-coming");
      return { hidden: shelf?.hidden, heads: [...shelf.querySelectorAll("h2")].map(node => node.textContent.replace(/\\d+$/, "").trim()),
        tabs: [...shelf.querySelectorAll(".rw-coming-tab")].map(row => ({ when: row.querySelector(".rw-coming-when").textContent, title: row.querySelector(".rw-coming-title").textContent })),
        sessions: [...shelf.querySelectorAll(".rw-coming-session strong")].map(node => node.textContent) };
    """)
    results["rewind"] = state
    check(not state["hidden"] and "Snoozed" in state["heads"], f"Rewind has a Coming back shelf: {state}", failures)
    check(any(tab["when"] for tab in state["tabs"]), f"each snoozed tab says when it comes back: {state['tabs']}", failures)
    check("Weekend reading" in state["sessions"], f"saved sessions sit beside them: {state['sessions']}", failures)
    shoot(session, shots, "rewind-coming-back")
    woke = session.content("""
      document.querySelector(".rw-coming-tab button").click();
      for (let i = 0; i < 30 && document.querySelector(".rw-coming-tab"); i++) await wait(100);
      return !document.querySelector(".rw-coming-tab");
    """)
    check(woke, "Open Now brings a snoozed tab back", failures)


def main(app, shots=None):
    shots = shots or str(ROOT / "build" / "round6")
    Path(shots).mkdir(parents=True, exist_ok=True)
    failures, results = [], {}
    with tempfile.TemporaryDirectory(prefix="lima-round6-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            session = Session(lima)
            for step in (scan_card, recipe_chip, today_learned, share_sheet, notebook_graph, rewind_shelf):
                try:
                    step(session, failures, results, shots)
                except Exception as error:
                    failures.append(f"{step.__name__}: {error}")
                    print(f"  FAIL {step.__name__}: {error}")
        except Exception:
            if (Path(folder) / "browser.log").exists():
                print((Path(folder) / "browser.log").read_text(errors="replace")[-6000:], file=sys.stderr)
            raise
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    print(json.dumps(results, indent=1, ensure_ascii=False)[:6000])
    if failures:
        for failure in failures:
            print("FAIL", failure)
        raise SystemExit(f"{len(failures)} check(s) failed")
    print("Round 6: Scan Text's card and toasts, the recipe chip, What Lima learned, the share sheet, the graph and Coming back passed.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
