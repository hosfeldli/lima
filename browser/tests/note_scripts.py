#!/usr/bin/env python3
"""Note scripts in packaged Lima (docs/architecture/note-scripts.md).

A note whose script arrived from elsewhere (here: written by the runtime,
as sharing, sync, an app over MCP or an import would) opens with its scripts
paused behind a review card listing the code and what it asks for; nothing in
it runs, its formula doesn't compute and nothing reaches the network. After
Run Scripts: its controls draw and a button works, =vat(B2) computes in the
table, console output shows, autocomplete offers the lima API. Then the
sandbox's limits: no network without a grant (not from the script, and not
from the worker itself under the page's CSP), a fetch with the grant that
carries no cookies, a script stopped at 2 seconds and one stopped at the
memory cap (each worker thrown away, the next run fine). Then a schedule:
Automations' "Run a note script" step changes the note's table, and refuses
a note whose scripts weren't reviewed. Last, the app changes the approved
script and it's paused again.

  python3 browser/tests/note_scripts.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima
from notes_editor import ENTER, Session, check, wait_for

REQUESTS = []


class Server(BaseHTTPRequestHandler):
    def do_GET(self):
        REQUESTS.append({"path": self.path, "cookie": self.headers.get("Cookie"), "origin": self.headers.get("Origin")})
        if self.path.startswith("/set-cookie"):
            body = b"<!doctype html><title>Cookie</title>cookie set"
            self.send_response(200)
            self.send_header("Set-Cookie", "session=secret; Path=/")
            self.send_header("Content-Type", "text/html")
        else:
            body = b'{"answer": 42}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


SCRIPT = """function vat(x) { return x * 0.21 }

function render(state) {
  return [
    { type: "text", text: "Count: " + (state.count ?? 0) },
    { type: "button", label: "Add one", run: "add" },
    { type: "slider", id: "amount", label: "Amount", min: 0, max: 10, value: state.amount ?? 5 },
  ];
}
function add() { lima.state.count = (lima.state.count ?? 0) + 1; console.log("added", lima.state.count); }
function spin() { for (;;) {} }
function hog() { const big = new Uint8Array(64 * 1024 * 1024); return big.length; }
async function fetchIt() { const data = await lima.fetchJSON("http://127.0.0.1:PORT/data.json"); return data.answer; }
function onSchedule() { lima.tables.setCell(0, 0, "Net", 250); return "updated"; }"""


def note_markdown(port):
    return ("# Prices\n\n| Item | Net | VAT |\n| --- | --- | --- |\n| Tea | 100 | =vat(B2) |\n\n```lima-script\n"
            + SCRIPT.replace("PORT", str(port)) + "\n```\n")


def requests_for(path):
    return [request for request in REQUESTS if request["path"].startswith(path)]


def paused_on_arrival(session, note, port, failures):
    print("A script that arrived from elsewhere waits behind a review card")
    session.open(note["id"], structured=True)
    card = session.content("""
      for (let i = 0; i < 80 && document.querySelector(".script-review")?.hidden !== false; i++) await wait(100);
      const card = document.querySelector(".script-review");
      await wait(600);
      return { shown: card && !card.hidden, text: card?.textContent ?? "", code: card?.querySelector(".script-review-source")?.textContent ?? "",
        asks: [...(card?.querySelectorAll(".script-review-asks label") ?? [])].map(label => label.textContent),
        controls: document.querySelector(".script-output")?.childElementCount ?? 0, chip: document.querySelector(".script-chip")?.textContent ?? "",
        cell: document.querySelector(".cell-formula-value")?.textContent ?? "" };""")
    check(card["shown"] and "hasn't run on this Mac" in card["text"], f"the review card: {card}", failures)
    check("function vat(x)" in card["code"] and "lima.fetchJSON" in card["code"], "the card lists the code", failures)
    check(f"Fetch from 127.0.0.1:{port}" in card["asks"] and "Change this note's tables" in card["asks"], f"the card lists what it asks for: {card['asks']}", failures)
    check(card["controls"] == 0 and card["cell"] != "21", f"nothing ran while paused: {card}", failures)
    check(card["chip"].startswith("Not run yet"), f"the block says it's paused: {card['chip']!r}", failures)
    check(not requests_for("/data.json"), "a paused script reached the network", failures)


def review_and_run(session, port, failures):
    print("Run Scripts: controls, a button, a formula, the console and autocomplete")
    # Allow it to run, but without the fetch: that permission is asked for later.
    session.content("""
      const card = document.querySelector(".script-review");
      for (const label of card.querySelectorAll(".script-review-asks label")) {
        const box = label.querySelector("input");
        box.checked = !label.textContent.startsWith("Fetch");
      }
      card.querySelector("[data-run-scripts]").click();
      return true;""")
    shown = session.content("""
      for (let i = 0; i < 100 && !/Count: 0/.test(document.querySelector(".script-output")?.textContent ?? ""); i++) await wait(100);
      return { output: document.querySelector(".script-output")?.textContent ?? "", card: document.querySelector(".script-review")?.hidden,
        slider: !!document.querySelector(".script-output input[type=range]"), status: page.limaNoteEditor.scripts.status() };""")
    check("Count: 0" in shown["output"] and shown["slider"], f"the controls render() describes: {shown}", failures)
    check(shown["card"] is True and shown["status"]["run"] is True, f"approved: {shown['status']}", failures)
    check("fetch:127.0.0.1:%d" % port not in shown["status"]["state"]["grants"], f"the unchecked fetch wasn't granted: {shown['status']}", failures)
    clicked = session.content("""
      [...document.querySelectorAll(".script-output button")].find(button => button.textContent === "Add one").click();
      for (let i = 0; i < 60 && !/Count: 1/.test(document.querySelector(".script-output").textContent); i++) await wait(100);
      document.querySelector(".script-tools button[aria-expanded]").click();
      return { output: document.querySelector(".script-output").textContent, log: document.querySelector(".script-console-lines")?.textContent ?? "" };""")
    check("Count: 1" in clicked["output"], f"the button ran its function: {clicked}", failures)
    check("added 1" in clicked["log"], f"the console: {clicked['log']!r}", failures)
    cell = session.content("""
      for (let i = 0; i < 80 && document.querySelector(".cell-formula-value")?.textContent !== "21"; i++) await wait(100);
      return document.querySelector(".cell-formula-value")?.textContent ?? "";""")
    check(cell == "21", f"=vat(B2) shows {cell!r}", failures)
    # Autocomplete for the lima API, typed in the script.
    completion = session.content("""
      const view = page.limaNoteEditor.view;
      const PM = page.LimaProseMirror;
      let end = null;
      view.state.doc.descendants((node, pos) => { if (node.type.name === "code_block" && node.attrs.language === "lima-script") end = pos + node.nodeSize - 1; });
      view.dispatch(view.state.tr.setSelection(PM.TextSelection.create(view.state.doc, end)));
      view.focus();
      return true;""")
    session.keys(ENTER, "lima.ta")
    offered = session.content("""
      await wait(150);
      const list = document.querySelector(".script-complete");
      return { shown: list && !list.hidden, items: [...(list?.querySelectorAll("code") ?? [])].map(code => code.textContent) };""")
    check(completion and offered["shown"] and "lima.tables" in offered["items"], f"autocomplete: {offered}", failures)
    session.keys("\ue004")
    accepted = session.content("""await wait(100); const md = page.limaNoteEditor.markdown(); return md.slice(md.lastIndexOf("}"));""")
    check(accepted.startswith("}\nlima.tables\n"), f"Tab took the completion: {accepted!r}", failures)
    # Typing in your own approved script keeps it running.
    still = session.content("await wait(300); return page.limaNoteEditor.scripts.status().run;")
    check(still is True, "your own edit paused the script", failures)
    # Put the script back as it was (the typed line out).
    session.content("""
      const view = page.limaNoteEditor.view;
      let range = null;
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === "code_block" && node.attrs.language === "lima-script") {
          const at = node.textContent.indexOf("\\nlima.tables");
          if (at >= 0) range = [pos + 1 + at, pos + 1 + at + "\\nlima.tables".length];
        }
      });
      if (range) view.dispatch(view.state.tr.delete(range[0], range[1]));
      await wait(300);
      return true;""")


def limits(session, port, failures):
    print("Limits: no network without a grant, the 2-second stop, the memory cap")
    before = session.content("return page.limaNoteEditor.scripts.host.restarts;")
    spun = session.content("""
      const result = await page.limaNoteEditor.scripts.run(0, ["spin"]);
      await wait(100);
      return { violation: result.violation, message: result.error?.message, shown: document.querySelector(".script-error:not([hidden])")?.textContent ?? "",
        restarts: page.limaNoteEditor.scripts.host.restarts };""")
    check(spun["violation"] == "time" and "longer than 2 seconds" in (spun["message"] or ""), f"the time limit: {spun}", failures)
    check("longer than 2 seconds" in spun["shown"], f"the error shows in the block: {spun['shown']!r}", failures)
    check(spun["restarts"] == before + 1, f"the worker was replaced after the timeout: {spun}", failures)
    hogged = session.content("""
      const result = await page.limaNoteEditor.scripts.run(0, ["hog"]);
      return { violation: result.violation, message: result.error?.message, restarts: page.limaNoteEditor.scripts.host.restarts };""")
    check(hogged["violation"] == "memory" and "more than 16 MB" in (hogged["message"] or ""), f"the memory cap: {hogged}", failures)
    check(hogged["restarts"] == before + 2, f"the worker was replaced after the memory cap: {hogged}", failures)
    again = session.content("""
      const result = await page.limaNoteEditor.scripts.run(0, ["add"]);
      return { ok: result.ok, state: result.state };""")
    check(again["ok"] and again["state"].get("count") == 2, f"a fresh worker runs the next script: {again}", failures)

    # No network: the script is refused before anything leaves, and the
    # worker itself can't fetch (the page's CSP, connect-src 'none').
    denied = session.content("""
      const result = await page.limaNoteEditor.scripts.run(0, ["fetchIt"]);
      return { needs: result.needs, message: result.error?.message, allow: !document.querySelector(".script-allow").hidden };""")
    check(f"fetch:127.0.0.1:{port}" in denied["needs"] and "needs permission to fetch" in (denied["message"] or ""), f"fetch without a grant: {denied}", failures)
    check(denied["allow"], "the block offers Allow… for what the script asked", failures)
    probe = session.content("""return await page.limaNoteEditor.scripts.probeNetwork(`http://127.0.0.1:${args.port}/data.json?from=worker`);""", port=port)
    check(not any(answer == "fetched" or answer.startswith("xhr 200") for answer in probe), f"a page worker reached the network: {probe}", failures)
    check(not requests_for("/data.json"), f"something reached the server without a grant: {REQUESTS}", failures)

    # A cookie for the server, then the grant: the fetch carries no cookie.
    session.chrome("""
      const tab = gBrowser.addTab(`http://127.0.0.1:${args.port}/set-cookie`, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      for (let i = 0; i < 60 && tab.linkedBrowser.currentURI.spec.indexOf("set-cookie") < 0; i++) await new Promise(r => setTimeout(r, 100));
      await new Promise(r => setTimeout(r, 500));
      gBrowser.removeTab(tab);
      return true;""", port=port)
    granted = session.content("""
      await page.limaNoteEditor.scripts.grant([`fetch:127.0.0.1:${args.port}`]);
      const result = await page.limaNoteEditor.scripts.run(0, ["fetchIt"]);
      return { ok: result.ok, value: result.results?.[0]?.value, error: result.error?.message };""", port=port)
    fetched = requests_for("/data.json")
    check(granted["value"] == 42, f"fetch with the grant: {granted}", failures)
    check(len(fetched) == 1 and not fetched[0]["cookie"], f"the browser's fetch (no cookies): {fetched}", failures)
    check(any(request["path"].startswith("/set-cookie") for request in REQUESTS), "the cookie page loaded", failures)


def schedule(session, note, failures):
    print("A schedule runs the note's script through Automations")
    session.content("await page.limaNoteEditor.flush(); await page.limaNoteEditor.scripts.grant(['tables.write']); return true;")
    other = session.create("Unreviewed", "```lima-script\nfunction onSchedule() { return 1 }\n```\n")
    ran = session.chrome("""
      const { LimaAutomations } = ChromeUtils.importESModule("resource://lima/LimaAutomations.sys.mjs");
      const now = Date.now();
      const base = { enabled: true, createdAt: now, updatedAt: now, trigger: { kind: "interval", every: 60 } };
      await LimaBridge.request("automation.save", { automation: { ...base, id: "prices-hourly", title: "Prices hourly",
        steps: [{ id: "s1", type: "noteScript", note: args.id, title: "Prices" }] } });
      await LimaBridge.request("automation.save", { automation: { ...base, id: "unreviewed", title: "Unreviewed hourly",
        steps: [{ id: "s1", type: "noteScript", note: args.other, title: "Unreviewed" }] } });
      await LimaAutomations.sync?.();
      const ok = await LimaAutomations.run(window, "prices-hourly", { trigger: "interval" });
      const refused = await LimaAutomations.run(window, "unreviewed", { trigger: "interval" });
      const note = await LimaBridge.request("notes.get", { id: args.id });
      return { ok: ok.ok, detail: ok.steps?.[0]?.detail, result: ok.result, refused: refused.ok, why: refused.error ?? refused.steps?.[0]?.detail, markdown: note.markdown };""",
                         id=note["id"], other=other["id"])
    check(ran["ok"] and "| Tea | 250 |" in ran["markdown"], f"the scheduled run changed the table: {ran}", failures)
    check(ran["refused"] is False and "review" in (ran["why"] or ""), f"an unreviewed note's script didn't run on a schedule: {ran}", failures)


def changed_elsewhere(session, note, failures):
    print("An app changes the approved script: it's paused again")
    session.chrome("""const note = await LimaBridge.request("notes.get", { id: args.id });
      await LimaBridge.request("notes.apply", { id: args.id, edits: [{ setMarkdown: { _0: note.markdown.replace("x * 0.21", "x * 0.5") } }],
        baseRevision: note.revision, author: "agent:test" });
      return true;""", id=note["id"])
    session.open(note["id"], structured=True)
    paused = session.content("""
      for (let i = 0; i < 80 && document.querySelector(".script-review")?.hidden !== false; i++) await wait(100);
      return { card: document.querySelector(".script-review")?.hidden === false, status: page.limaNoteEditor.scripts.status() };""")
    check(paused["card"] and paused["status"]["reason"] == "review", f"changed elsewhere, paused again: {paused}", failures)


def main(app):
    failures = []
    server = ThreadingHTTPServer(("127.0.0.1", 0), Server)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    with tempfile.TemporaryDirectory(prefix="lima-scripts-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            session = Session(lima)
            session.editor("structured")
            note = session.create("Prices", note_markdown(port))
            paused_on_arrival(session, note, port, failures)
            review_and_run(session, port, failures)
            limits(session, port, failures)
            schedule(session, note, failures)
            changed_elsewhere(session, note, failures)
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
            server.shutdown()
    if failures:
        raise SystemExit(f"{len(failures)} check(s) failed")
    print("Note scripts: paused on arrival, controls, a formula, console, autocomplete, no network without a grant, the time and memory limits, a schedule and re-pausing passed.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
