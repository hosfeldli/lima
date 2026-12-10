#!/usr/bin/env python3
"""Find (⌘F): Lima's find pill in a packaged Lima (round 8, K1–K8).

Against local pages, a generated PDF, a Markdown file in Lima's document
viewer, a note, Glance and Mini Lima:

  K1  ⌘F opens the pill (never Firefox's find bar) with a live "3 of 41";
      typing refines; Return / ⇧Return / ⌘G / ⇧⌘G step; Esc closes and
      leaves the match selected without scrolling; "/" opens it too.
  K2  soft highlights for every match, a strong one for the current, marks
      beside the scrollbar with the current one in lime, and the page
      scrolled to each match.
  K3  ⌥⌘F finds in every open tab, says how many unloaded tabs it skipped,
      and a result switches tab and goes to that match.
  K4  case, whole word, regex and accents, remembered per site (and
      forgotten with history).
  K5  the list of matches with snippets; a row goes to its match.
  K6  the same pill in a PDF, the document viewer, a note, Glance and Mini Lima.
  K7  replace in a note, Replace All as one undo.
  K8  Save Matches to Notebook: the sentences, each with a source link.

  python3 browser/tests/find_pill.py build/Lima.app [screenshot-folder]
"""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima

FILLER = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore."


def long_page():
    """300 paragraphs; the counts below are what each search must find."""
    paragraphs = []
    for i in range(300):
        words = [FILLER]
        if i % 7 == 3:
            words.append(f"Here is a needle in paragraph {i}.")
        if i % 50 == 25:
            words.append("The Needle Index is here.")
        if i % 60 == 11:
            words.append("Some needles too.")
        if i % 40 == 5:
            words.append("Send your résumé today.")
        if i == 150:
            words.append("Please resume reading.")
        if i % 25 == 0:
            words.append(f"Ticket order-{i:03d} shipped.")
        if i == 120:
            words.append("A cat sat by the concatenate sign; cats nap.")
        paragraphs.append(f"<p id=p{i}>{' '.join(words)}</p>")
    hidden = ('<div hidden>needle hidden</div><span style="display:none">needle none</span>'
              '<span style="visibility:hidden">needle invisible</span><script>var needle = 1;</script>')
    frame = '<iframe src="/frame" style="width:100%;height:120px;border:0"></iframe>'
    return f"<!doctype html><title>Long page</title><body>{hidden}{''.join(paragraphs[:200])}{frame}{''.join(paragraphs[200:])}</body>"


EXPECT = {
    "needle": 43 + 6 + 5 + 2,       # paragraphs, "Needle Index", "needles", the frame's two
    "needleWord": 43 + 6 + 2,       # whole word: not "needles"
    "NeedleCase": 6,                # match case
    "resume": 8 + 1,                # accents ignored: résumé and resume
    "resumeAccents": 1,             # match accents: only "resume"
    "order": 12,                    # regex order-\d{3}
}

PAGES = {
    "/long": long_page(),
    "/frame": "<!doctype html><title>Frame</title><p>A needle in a frame, and another needle.</p>",
    "/other": "<!doctype html><title>Other page</title><p>The other needle.</p><p>One more needle here.</p>",
    "/third": "<!doctype html><title>Third page</title><p>A needle in the third tab.</p>",
    "/plain": "<!doctype html><title>Plain</title><p>Find nothing special here.</p>",
}


def make_pdf(pages):
    """A small text PDF: each page a list of lines in Helvetica."""
    objects = ["<< /Type /Catalog /Pages 2 0 R >>", None, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    kids = []
    for lines in pages:
        stream = "BT /F1 14 Tf 72 720 Td 18 TL " + " ".join(f"({line}) Tj T*" for line in lines) + " ET"
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream")
        content = len(objects)
        objects.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents {content} 0 R >>")
        kids.append(f"{len(objects)} 0 R")
    objects[1] = f"<< /Type /Pages /Kids [{' '.join(kids)}] /Count {len(kids)} >>"
    out = b"%PDF-1.4\n"
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{offset:010d} 00000 n \n" for offset in offsets).encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


PDF = make_pdf([["Intro text with pdfword one.", "Another pdfword line.", "Last pdfword on page one."] + ["filler line"] * 30,
                ["Second page pdfword.", "And the final pdfword."]])


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/doc.pdf":
            body, kind = PDF, "application/pdf"
        elif path in PAGES:
            body, kind = PAGES[path].encode(), "text/html; charset=utf-8"
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


PRELUDE = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0] || {};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (test, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) { try { const value = await test(); if (value) return value; } catch {} }
  try { return await test(); } catch { return false; }
};
const { LimaFind } = ChromeUtils.importESModule("resource://lima/LimaFind.sys.mjs");
const system = Services.scriptSecurityManager.getSystemPrincipal();
const settled = browser => !browser.webProgress?.isLoadingDocument;
const openTab = async (url, w = window) => {
  const tab = w.gBrowser.addTab(url, { triggeringPrincipal: system });
  w.gBrowser.selectedTab = tab;
  await until(() => tab.linkedBrowser.currentURI.spec !== "about:blank" && settled(tab.linkedBrowser), 20000);
  await wait(400);
  return tab;
};
const cmd = (id, w = window) => w.document.getElementById(id).doCommand();
const type = (session, text) => {
  session.input.focus();
  session.input.value = text;
  session.input.dispatchEvent(new w_InputEvent("input", { bubbles: true }));
};
const w_InputEvent = window.InputEvent;
const key = (target, name, extra = {}) => target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...extra }));
const count = session => session.count.textContent;
const probe = (browser, frame = 0) => {
  const context = browser.browsingContext.getAllBrowsingContextsInSubtree()[frame];
  return context.currentWindowGlobal.getActor("LimaFind").sendQuery("Find:Probe", {});
};
const handleOf = browser => ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs").NavigableManager.getIdForBrowser(browser);
const findbar = (w = window) => w.gBrowser.getCachedFindBar?.(w.gBrowser.selectedTab);
// pdf.js reports its state to a (hidden) find bar of its own; it must never show.
const findbarShown = (w = window) => !!findbar(w) && !findbar(w).hidden;
const result = {};
(async () => {
BODY
})().then(() => done(result), error => { result.error = `${error}\n${error.stack}`; done(result); });
"""


def script(body):
    return PRELUDE.replace("BODY", body)


PAGE = script(r"""
  await gZenWorkspaces.promiseInitialized;
  const E = args.expect;
  const tab = await openTab(`${args.base}/long`);
  const browser = tab.linkedBrowser;
  // K1: ⌘F (the key's command) opens the pill, not Firefox's find bar.
  cmd("cmd_find");
  const session = await until(() => LimaFind.session(browser)?.isOpen && LimaFind.session(browser));
  result.opens = (!!session && !session.pill.hidden && document.activeElement === session.input && !findbar() &&
    session.pill.parentNode === browser.parentNode) || { session: !!session, focus: document.activeElement?.className, findbar: !!findbar() };
  // Typing refines: "n" then "needle".
  type(session, "n");
  await until(() => /of/.test(count(session)) && !count(session).endsWith(`of ${E.needle}`));
  const partial = count(session);
  type(session, "needle");
  const full = await until(() => count(session).endsWith(`of ${E.needle}`) && count(session));
  result.liveCount = (!!full && partial !== full) || { partial, full: count(session), want: E.needle };
  // K2: soft highlights for all (the frame's too), a strong one for the current.
  const top = await probe(browser);
  const frame = await probe(browser, 1);
  result.highlights = (top.all + frame.all === E.needle && top.current + frame.current === 1) || { top, frame };
  // Return, ⇧Return, ⌘G, ⇧⌘G.
  const at = () => session.index;
  const start = at();
  key(session.input, "Enter");
  await until(() => at() === start + 1);
  const afterEnter = at();
  key(session.input, "Enter", { shiftKey: true });
  await until(() => at() === start);
  const afterShift = at();
  cmd("cmd_findAgain");
  await until(() => at() === start + 1);
  const afterG = at();
  cmd("cmd_findPrevious");
  await until(() => at() === start);
  result.stepping = (afterEnter === start + 1 && afterShift === start && afterG === start + 1 && at() === start &&
    count(session) === `${start + 1} of ${E.needle}`) || { start, afterEnter, afterShift, afterG, now: at(), count: count(session) };
  // Going round: from the first, ⇧⌘G goes to the last.
  await session.select(0);
  cmd("cmd_findPrevious");
  await until(() => at() === E.needle - 1);
  result.wraps = at() === E.needle - 1 || at();
  // A match far down the page is scrolled into view.
  await session.select(40);
  await wait(900);
  const far = await probe(browser);
  result.scrolls = (far.scrollY > 1000 && far.currentTop >= 0 && far.currentBottom <= far.innerHeight) || far;
  // Marks beside the scrollbar, the current one in lime.
  const ticks = session.ticks;
  const current = ticks.querySelector("i.current");
  const lime = current && getComputedStyle(current).backgroundColor;
  result.ticks = (!ticks.hidden && ticks.children.length > 20 && !!current && /rgb\((124, 154, 46|178, 203, 103)\)/.test(lime)) ||
    { hidden: ticks.hidden, n: ticks.children.length, lime };
  // K5: the list, with snippets; a row goes to its match.
  session.listButton.click();
  await until(() => session.list.children.length === E.needle);
  const rows = session.list.children.length;
  const snippetOK = [...session.list.querySelectorAll("mark")].every(mark => /^needle$/i.test(mark.textContent));
  session.list.children[12].click();
  await until(() => at() === 12 && session.list.children[12].getAttribute("aria-selected") === "true");
  result.list = (rows === E.needle && snippetOK && at() === 12 && session.list.children[12].getAttribute("aria-selected") === "true") ||
    { rows, snippetOK, at: at() };
  // K8: Save Matches to Notebook: the sentences, linking back.
  LimaFind.lastSaved = null;
  session.saveButton.click();
  const saved = await until(() => LimaFind.lastSaved, 10000);
  if (saved) {
    const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
    const note = await LimaBridge.request("notes.get", { id: saved.id });
    const items = note.markdown.split("\n").filter(line => line.startsWith("- "));
    result.save = (items.length >= 40 && items.every(line => /needle/i.test(line) && line.includes("#:~:text=")) &&
      note.markdown.includes(`${args.base}/long`) && /“needle”/.test(note.title)) || { title: note.title, items: items.length, sample: items.slice(0, 2) };
  } else result.save = "nothing saved";
  session.showList(false);
  // K1: Esc closes, keeps the match selected and doesn't scroll.
  await session.select(30);
  await wait(900);
  const before = await probe(browser);
  key(session.input, "Escape");
  await until(() => session.pill.hidden, 3000);
  await wait(300);
  const after = await probe(browser);
  result.escape = (session.pill.hidden && !session.isOpen && /^needle$/i.test(after.selection) && Math.abs(after.scrollY - before.scrollY) < 2 &&
    after.all === 0 && after.current === 0 && session.ticks.hidden) || { hidden: session.pill.hidden, before, after };
  // ⌘G with the pill closed opens it again on the last search.
  cmd("cmd_findAgain");
  await until(() => session.isOpen && count(session).includes(`of ${E.needle}`));
  result.findAgainOpens = (session.isOpen && session.input.value === "needle") || count(session);
  // K4: whole word, case, regex and accents.
  const toggle = name => session.toggles.find(button => button.dataset.option === name);
  toggle("wholeWord").click();
  await until(() => count(session).endsWith(`of ${E.needleWord}`));
  const word = count(session);
  toggle("wholeWord").click();
  toggle("caseSensitive").click();
  type(session, "Needle");
  await until(() => count(session).endsWith(`of ${E.NeedleCase}`));
  const caseCount = count(session);
  toggle("caseSensitive").click();
  type(session, "resume");
  await until(() => count(session).endsWith(`of ${E.resume}`));
  const accentsIgnored = count(session);
  toggle("ignoreAccents").click();
  await until(() => count(session).endsWith(`of ${E.resumeAccents}`));
  const accentsMatched = count(session);
  toggle("ignoreAccents").click();
  toggle("regex").click();
  type(session, "order-\\d{3}");
  await until(() => count(session).endsWith(`of ${E.order}`));
  const regex = count(session);
  type(session, "order-(");
  await until(() => count(session) === "Invalid");
  const invalid = count(session);
  toggle("regex").click();
  result.toggles = (word.endsWith(`of ${E.needleWord}`) && caseCount.endsWith(`of ${E.NeedleCase}`) && accentsIgnored.endsWith(`of ${E.resume}`) &&
    accentsMatched.endsWith(`of ${E.resumeAccents}`) && regex.endsWith(`of ${E.order}`) && invalid === "Invalid") ||
    { word, caseCount, accentsIgnored, accentsMatched, regex, invalid };
  // Remembered per site: whole words on here, defaults on another site.
  toggle("wholeWord").click();
  type(session, "needle");
  await until(() => count(session).endsWith(`of ${E.needleWord}`));
  session.close();
  const sites = JSON.parse(Services.prefs.getStringPref("lima.find.sites", "{}"));
  cmd("cmd_find");
  await until(() => session.isOpen);
  await until(() => count(session).endsWith(`of ${E.needleWord}`));
  const kept = toggle("wholeWord").getAttribute("aria-pressed");
  session.close();
  const other = await openTab(`${args.otherBase}/other`);
  cmd("cmd_find");
  const otherSession = await until(() => LimaFind.session(other.linkedBrowser)?.isOpen && LimaFind.session(other.linkedBrowser));
  const otherWord = otherSession?.toggles.find(button => button.dataset.option === "wholeWord").getAttribute("aria-pressed");
  otherSession?.close();
  Services.obs.notifyObservers(null, "browser:purge-session-history");
  const forgotten = !Services.prefs.prefHasUserValue("lima.find.sites");
  result.perSite = (!!sites["127.0.0.1"] && kept === "true" && otherWord === "false" && forgotten) || { sites, kept, otherWord, forgotten };
  gBrowser.removeTab(other);
  // "/" (Firefox's quick find key) opens the pill as well.
  gBrowser.selectedTab = tab;
  result.browserId = handleOf(browser);
  result.noFindbar = !findbar() && LimaFind.fallbacks === 0;
""")

SLASH = script(r"""
  const browser = gBrowser.selectedBrowser;
  const session = LimaFind.session(browser);
  const opened = await until(() => session.isOpen, 4000);
  result.slash = (opened && !findbar()) || { open: session.isOpen, findbar: !!findbar() };
  session.close();
""")

PDF_CHECK = script(r"""
  const tab = await openTab(`${args.base}/doc.pdf`);
  const browser = tab.linkedBrowser;
  // pdf.js has read the document once its pages are in.
  await until(async () => (await probe(browser)).kind === "pdf", 15000);
  await wait(1500);
  cmd("cmd_find");
  const session = await until(() => LimaFind.session(browser)?.isOpen && LimaFind.session(browser));
  type(session, "pdfword");
  const found = await until(() => count(session).endsWith("of 5") && count(session), 15000);
  const first = session.index;
  key(session.input, "Enter");
  await until(() => session.index === first + 1, 5000);
  const stepped = session.index;
  const regexOff = session.toggles.find(button => button.dataset.option === "regex").disabled;
  session.listButton.click();
  await until(() => session.list.children.length === 5, 5000);
  const pages = [...session.list.querySelectorAll(".lima-find-where")].map(node => node.textContent);
  result.pdf = (!!found && stepped === first + 1 && regexOff && pages.join() === "p. 1,p. 1,p. 1,p. 2,p. 2" && !findbarShown()) ||
    { count: count(session), first, stepped, regexOff, pages, kind: (await probe(browser)).kind, findbar: findbarShown() };
  session.close();
  gBrowser.removeTab(tab);
""")

DOC_CHECK = script(r"""
  const tab = await openTab(args.markdown);
  const browser = tab.linkedBrowser;
  await until(() => browser.currentURI.spec.startsWith("about:lima?view=document") && settled(browser), 15000);
  await wait(1500);
  cmd("cmd_find");
  const session = await until(() => LimaFind.session(browser)?.isOpen && LimaFind.session(browser));
  type(session, "viewerword");
  const found = await until(() => count(session).endsWith("of 3") && count(session), 8000);
  result.viewer = (!!found && session.pill.parentNode === browser.parentNode) || { count: count(session), url: browser.currentURI.spec };
  session.close();
  gBrowser.removeTab(tab);
""")

NOTE_OPEN = script(r"""
  const { LimaNotesBookmarks } = ChromeUtils.importESModule("resource://lima/LimaNotesBookmarks.sys.mjs");
  const note = await LimaNotesBookmarks.createNote({ title: "Fruit", kind: "classic",
    markdown: "An apple pie.\n\nAnother apple here.\n\nThird apple, and 2026-12-09 too." });
  const tab = await openTab(`about:lima?note=${encodeURIComponent(note.id)}`);
  await wait(2500);
  result.browserId = handleOf(tab.linkedBrowser);
  result.noteId = note.id;
""")

# In the note itself: ⌘F reaches the pill through the note's own key handling.
NOTE_KEY = """
const done = arguments[arguments.length - 1];
const page = window.wrappedJSObject ?? window;
(async () => {
  for (let i = 0; i < 150 && !(document.querySelector(".ProseMirror") && page.limaNoteEditor); i++) await new Promise(r => setTimeout(r, 100));
  const editor = page.limaNoteEditor;
  if (!editor) return `no editor: ${document.body?.innerText?.slice(0, 200)}`;
  editor.focus();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", code: "KeyF", metaKey: true, bubbles: true, cancelable: true }));
  return !!editor.findProvider;
})().then(done, error => done(String(error)));
"""

NOTE_FIND = script(r"""
  const browser = gBrowser.selectedBrowser;
  const session = await until(() => LimaFind.session(browser)?.isOpen && LimaFind.session(browser));
  if (!session) { result.note = "⌘F in the note didn't open the pill"; return; }
  type(session, "apple");
  const found = await until(() => count(session) === "1 of 3" || count(session).endsWith("of 3"));
  const top = await probe(browser);
  result.noteFind = (!!found && top.kind === "note" && !session.replaceButton.hidden) || { count: count(session), kind: top.kind };
  session.showReplace(true);
  session.replaceInput.value = "pear";
  await session.replace(false);
  const afterOne = count(session);
  const replaced = await session.replace(true);
  result.replace = (afterOne.endsWith("of 2") && replaced === 2 && session.total === 0) || { afterOne, replaced, total: session.total };
  // Regex replace with groups.
  session.toggles.find(button => button.dataset.option === "regex").click();
  type(session, "(\\d{4})-(\\d{2})-(\\d{2})");
  await until(() => count(session).endsWith("of 1"));
  session.replaceInput.value = "$3/$2/$1";
  const regexReplaced = await session.replace(true);
  session.toggles.find(button => button.dataset.option === "regex").click();
  result.regexReplace = regexReplaced === 1 || regexReplaced;
  session.close();
""")

NOTE_UNDO = """
const done = arguments[arguments.length - 1];
const page = window.wrappedJSObject ?? window;
const view = page.limaNoteEditor.view;
const before = view.state.doc.textContent;
page.LimaProseMirror.undo(view.state, view.dispatch);
const once = view.state.doc.textContent;
page.LimaProseMirror.undo(view.state, view.dispatch);
const twice = view.state.doc.textContent;
done({ before, once, twice });
"""

TABS = script(r"""
  const long = gBrowser.tabs.find(tab => tab.linkedBrowser.currentURI.spec === `${args.base}/long`);
  const other = await openTab(`${args.otherBase}/other`);
  const third = await openTab(`${args.base}/third`);
  // An unloaded tab: not searched, and the list says so.
  gBrowser.selectedTab = long;
  await wait(300);
  gBrowser.discardBrowser(third);
  await until(() => third.hasAttribute("pending"), 5000);
  cmd("cmd_limaFindTabs");
  const browser = long.linkedBrowser;
  const session = await until(() => LimaFind.session(browser)?.isOpen && LimaFind.session(browser)?.mode === "tabs" && LimaFind.session(browser));
  if (!session) { result.tabs = "⌥⌘F didn't open Find in All Tabs"; return; }
  type(session, "needle");
  await until(() => session.tabGroups.length >= 2, 10000);
  const groups = session.tabGroups.map(group => ({ title: group.tab.label, count: group.count, snippets: group.snippets.length }));
  const skippedNote = session.note.textContent;
  result.tabs = (groups.some(group => group.title === "Long page" && group.count === args.expect.needle) &&
    groups.some(group => group.title === "Other page" && group.count === 2) && !groups.some(group => group.title === "Third page") &&
    /1 not loaded/.test(skippedNote) && /in 2 tabs/.test(count(session))) || { groups, skippedNote, count: count(session) };
  // With reading memory's text, unloaded tabs are searched too.
  LimaFind.setUnloadedSource(async tab => tab === third ? { count: 1, snippets: [{ index: 0, before: "A ", match: "needle", after: " in the third tab." }] } : null);
  type(session, "needle ");
  type(session, "needle");
  await until(() => session.tabGroups.some(group => group.unloaded), 10000);
  result.unloadedSource = session.tabGroups.some(group => group.unloaded && group.tab === third) || session.tabGroups.map(group => group.tab.label);
  LimaFind.setUnloadedSource(null);
  type(session, "needle ");
  type(session, "needle");
  await until(() => session.tabGroups.length === 2 && session.tabResults?.length, 10000);
  // A result switches tab and goes to that match.
  const at = session.tabResults.findIndex(entry => entry.group.tab === other && entry.item.index === 1);
  const row = session.list.querySelector(`[data-cursor="${at}"]`);
  row?.click();
  await until(() => gBrowser.selectedTab === other && LimaFind.session(other.linkedBrowser)?.index === 1, 8000);
  const target = LimaFind.session(other.linkedBrowser);
  const shown = await probe(other.linkedBrowser);
  result.tabJump = (at >= 0 && gBrowser.selectedTab === other && target?.isOpen && target.index === 1 && count(target) === "2 of 2" &&
    shown.current === 1 && !session.isOpen) || { at, row: !!row, selected: gBrowser.selectedTab.label, index: target?.index, count: target && count(target), shown };
  // Save Matches to Notebook from every tab.
  target?.close();
  gBrowser.selectedTab = long;
  cmd("cmd_limaFindTabs");
  await until(() => session.isOpen && session.mode === "tabs");
  type(session, "needle");
  await until(() => session.tabGroups.length === 2, 10000);
  LimaFind.lastSaved = null;
  session.saveButton.click();
  const saved = await until(() => LimaFind.lastSaved, 10000);
  if (saved) {
    const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
    const note = await LimaBridge.request("notes.get", { id: saved.id });
    result.tabsSave = (/## \[Long page\]/.test(note.markdown) && /## \[Other page\]/.test(note.markdown) && /in 2 tabs/.test(note.title)) ||
      note.markdown.slice(0, 400);
  } else result.tabsSave = "nothing saved";
  session.close();
  gBrowser.removeTab(other);
  gBrowser.removeTab(third);
""")

GLANCE_MINI = script(r"""
  // Glance: the pill sits on the Glance's own browser.
  gZenGlanceManager.openGlance({ url: `${args.base}/other`, triggeringPrincipal: system });
  const glance = await until(() => gBrowser.selectedTab.hasAttribute("zen-glance-tab") && settled(gBrowser.selectedBrowser) &&
    gBrowser.selectedBrowser.currentURI.spec.endsWith("/other") && gBrowser.selectedTab, 15000);
  if (glance) {
    await wait(1200);
    cmd("cmd_find");
    const session = await until(() => LimaFind.session(glance.linkedBrowser)?.isOpen && LimaFind.session(glance.linkedBrowser));
    if (session) type(session, "needle");
    const found = session && await until(() => count(session) === "1 of 2");
    const rect = session?.pill.getBoundingClientRect();
    const frame = glance.linkedBrowser.getBoundingClientRect();
    result.glance = (!!found && session.pill.parentNode === glance.linkedBrowser.parentNode && rect.right <= frame.right + 1 && rect.top >= frame.top - 1) ||
      { count: session && count(session), rect: rect && [rect.left, rect.top, rect.right], frame: [frame.left, frame.top, frame.right] };
    session?.close();
    gZenGlanceManager.closeGlance?.({ noAnimation: true });
    await wait(800);
  } else result.glance = "Glance didn't open";
  // Mini Lima: the same pill, its bar untouched.
  const { LimaMini } = ChromeUtils.importESModule("resource://lima/LimaMini.sys.mjs");
  const mini = await LimaMini.open(`${args.base}/other`);
  await until(() => mini.gBrowserInit?.delayedStartupFinished, 10000);
  await until(() => mini.gBrowser.selectedBrowser.currentURI.spec.endsWith("/other") && settled(mini.gBrowser.selectedBrowser), 15000);
  await wait(1200);
  const bar = mini.document.getElementById("lima-mini-bar");
  const barBefore = bar?.getBoundingClientRect();
  const browserBefore = mini.gBrowser.selectedBrowser.getBoundingClientRect();
  cmd("cmd_find", mini);
  const session = await until(() => LimaFind.session(mini.gBrowser.selectedBrowser)?.isOpen && LimaFind.session(mini.gBrowser.selectedBrowser));
  if (session) type(session, "needle");
  const found = session && await until(() => count(session) === "1 of 2");
  const barAfter = bar?.getBoundingClientRect();
  const browserAfter = mini.gBrowser.selectedBrowser.getBoundingClientRect();
  const same = (a, b) => !a || !b || (a.top === b.top && a.height === b.height && a.width === b.width);
  result.mini = (!!found && same(barBefore, barAfter) && same(browserBefore, browserAfter) && !mini.gBrowser.getCachedFindBar?.(mini.gBrowser.selectedTab)) ||
    { count: session && count(session), bar: !!bar };
  session?.close();
  mini.close();
  await wait(500);
""")

# Screenshots for review (light and dark): the pill with its marks, the list,
# and Find in All Tabs.
SHOT = script(r"""
  Services.prefs.setStringPref("lima.theme", args.theme);
  const tab = gBrowser.tabs.find(entry => entry.linkedBrowser.currentURI.spec === `${args.base}/long`) ?? await openTab(`${args.base}/long`);
  gBrowser.selectedTab = tab;
  const browser = tab.linkedBrowser;
  await LimaFind.open(window, { browser, query: "needle" });
  const session = LimaFind.session(browser);
  if (session.mode === "tabs") session.setMode("page");
  await until(() => count(session).includes("of"));
  await session.select(20);
  session.showList(args.view === "list");
  if (args.view === "list") await session.fillList();
  if (args.view === "tabs") {
    session.setMode("tabs");
    await until(() => session.tabGroups.length, 8000);
  }
  await wait(900);
  result.ok = true;
""")

FALLBACK = script(r"""
  // Lima's pages in the parent process get the pill too.
  const tab = await openTab("about:preferences");
  cmd("cmd_find");
  const prefs = await until(() => LimaFind.session(tab.linkedBrowser)?.isOpen && LimaFind.session(tab.linkedBrowser));
  if (prefs) type(prefs, "the");
  const parentProcess = prefs && await until(() => / of /.test(count(prefs)) && !findbar());
  prefs?.close();
  // A page the pill can't reach: Firefox's find bar, as a fallback.
  const canAttach = LimaFind.canAttach;
  LimaFind.canAttach = () => false;
  const before = LimaFind.fallbacks;
  cmd("cmd_find");
  const bar = await until(() => findbar(), 5000);
  LimaFind.canAttach = canAttach;
  result.fallback = (!!parentProcess && !!bar && LimaFind.fallbacks === before + 1) ||
    { remote: tab.linkedBrowser.getAttribute("remote"), parentProcess: prefs && count(prefs), bar: !!bar, fallbacks: LimaFind.fallbacks };
  bar?.close?.(true);
  gBrowser.removeTab(tab);
""")


def main(app, shots=None):
    failures = []

    def check(ok, label, detail=None):
        print(("ok   " if ok else "FAIL ") + label + ("" if ok else f": {json.dumps(detail, ensure_ascii=False)[:1500]}"), flush=True)
        if not ok:
            failures.append(label)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    base, other_base = f"http://127.0.0.1:{port}", f"http://localhost:{port}"
    with tempfile.TemporaryDirectory(prefix="lima-find-pill-", dir="/tmp") as folder:
        markdown = Path(folder) / "viewer.md"
        markdown.write_text("# Viewer\n\nA viewerword here.\n\nAnother viewerword, and a last viewerword.\n")
        lima = Lima(app, Path(folder))
        args = {"base": base, "otherBase": other_base, "expect": EXPECT, "markdown": markdown.as_uri()}
        try:
            lima.start()
            page = lima.run_args(PAGE, args)
            if page.get("error"):
                check(False, "the page checks ran", page["error"])
            for name, label in [("opens", "K1 ⌘F opens the pill, not Firefox's find bar"), ("liveCount", "K1 a live count that typing refines"),
                                ("highlights", "K2 soft highlights for every match (frames too), one strong"),
                                ("stepping", "K1 Return, ⇧Return, ⌘G and ⇧⌘G step through matches"), ("wraps", "K1 stepping goes round"),
                                ("scrolls", "K2 the page scrolls to a far match"), ("ticks", "K2 scrollbar marks, the current one in lime"),
                                ("list", "K5 the list of matches with snippets goes to a match"),
                                ("save", "K8 Save Matches to Notebook keeps the sentences with source links"),
                                ("escape", "K1 Esc closes, keeps the match selected and doesn't scroll"),
                                ("findAgainOpens", "K1 ⌘G with the pill closed finds the last search again"),
                                ("toggles", "K4 case, whole word, regex (and a broken one) and accents"),
                                ("perSite", "K4 switches remembered per site and forgotten with history"),
                                ("noFindbar", "Firefox's find bar never opened on a web page")]:
                check(page.get(name) is True, label, page.get(name))

            # "/" is pressed in the page (a real key event through WebDriver).
            if page.get("browserId"):
                lima.send("Marionette:SetContext", {"value": "content"})
                lima.send("WebDriver:SwitchToWindow", {"handle": page["browserId"]})
                lima.send("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "keyboard", "actions": [
                    {"type": "keyDown", "value": "/"}, {"type": "keyUp", "value": "/"}]}]})
                lima.send("WebDriver:ReleaseActions", {})
                slash = lima.run_args(SLASH, args)
                check(slash.get("slash") is True, "K1 \"/\" opens the pill", slash)

            if shots:
                lima.send("WebDriver:SetWindowRect", {"width": 1200, "height": 800})
                for theme in ("light", "dark"):
                    for view in ("page", "list", "tabs"):
                        lima.run_args(SHOT, {**args, "theme": theme, "view": view})
                        lima.send("Marionette:SetContext", {"value": "chrome"})
                        shot = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
                        (Path(shots) / f"find-{view}-{theme}.png").write_bytes(base64.b64decode(shot))
                lima.run_args(script('Services.prefs.clearUserPref("lima.theme"); LimaFind.session(gBrowser.selectedBrowser)?.close();'), args)

            pdf = lima.run_args(PDF_CHECK, args)
            check(pdf.get("pdf") is True, "K6 the pill in a PDF (pdf.js): count, stepping, pages in the list", pdf.get("pdf") or pdf)
            viewer = lima.run_args(DOC_CHECK, args)
            check(viewer.get("viewer") is True, "K6 the pill in Lima's document viewer", viewer.get("viewer") or viewer)

            note = lima.run_args(NOTE_OPEN, args)
            if note.get("browserId"):
                lima.send("Marionette:SetContext", {"value": "content"})
                lima.send("WebDriver:SwitchToWindow", {"handle": note["browserId"]})
                has_provider = lima.send("WebDriver:ExecuteAsyncScript", {"script": NOTE_KEY, "args": [], "newSandbox": True})["value"]
                found = lima.run_args(NOTE_FIND, args)
                check(has_provider is True and found.get("noteFind") is True, "K6 ⌘F in a note opens the pill on the note", found.get("noteFind") or found)
                check(found.get("replace") is True, "K7 Replace and Replace All in a note", found.get("replace"))
                check(found.get("regexReplace") is True, "K7 regex replace with groups", found.get("regexReplace"))
                lima.send("Marionette:SetContext", {"value": "content"})
                lima.send("WebDriver:SwitchToWindow", {"handle": note["browserId"]})
                undo = lima.send("WebDriver:ExecuteAsyncScript", {"script": NOTE_UNDO, "args": [], "newSandbox": True})["value"]
                # Newest first: the regex replace, then Replace All's two pears at once.
                ok = ("09/12/2026" in undo["before"] and undo["before"].count("pear") == 3 and "2026-12-09" in undo["once"]
                      and undo["once"].count("pear") == 3 and undo["twice"].count("pear") == 1 and undo["twice"].count("apple") == 2)
                check(ok, "K7 Replace All is one undo", undo)
            else:
                check(False, "a note opened", note)

            tabs = lima.run_args(TABS, args)
            for name, label in [("tabs", "K3 ⌥⌘F finds in every tab and skips unloaded ones, saying so"),
                                ("unloadedSource", "K3 unloaded tabs are searched when reading memory gives their text"),
                                ("tabJump", "K3 a result switches tab and goes to that match"),
                                ("tabsSave", "K8 Save Matches from all tabs, one heading per tab")]:
                check(tabs.get(name) is True, label, tabs.get(name) if name in tabs else tabs)
            views = lima.run_args(GLANCE_MINI, args)
            check(views.get("glance") is True, "K6 the pill in Glance", views.get("glance") or views)
            check(views.get("mini") is True, "K6 the pill in Mini Lima, its layout untouched", views.get("mini") or views)
            fallback = lima.run_args(FALLBACK, args)
            check(fallback.get("fallback") is True, "the pill in a parent-process page; Firefox's find bar only where it can't reach", fallback.get("fallback") or fallback)
        finally:
            lima.send("Marionette:SetContext", {"value": "chrome"})
            lima.shut_down()
            server.shutdown()
    if failures:
        raise SystemExit(f"{len(failures)} check(s) failed: " + ", ".join(failures))
    print("Find pill passed.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
