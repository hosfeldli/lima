#!/usr/bin/env python3
"""Lima data blocks in notes and presets for connected apps, against the
packaged browser.

A note's Lima data block (open tabs, history for a site…) shows nothing new
until you press Refresh: opening the note fetches nothing and nothing polls.
Refresh runs one read capability from Lima's typed registry. Settings →
Integrations → What it may do applies a preset (Read only) to an app, and the
activity filters narrow the log. With LIMA_SCREENSHOTS=<folder> it saves the
block and the panel in light and dark."""
import base64
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script
from mcp_access import Pages, Socket, bridge, open_pages

APP = "Preset App"

BLOCK = r"""
const done = arguments[arguments.length - 1];
const [step] = arguments;
(async () => {
  const until = async query => {
    for (let i = 0; i < 100; i++) { const value = query(); if (value) return value; await new Promise(r => setTimeout(r, 100)); }
    return null;
  };
  const block = await until(() => document.querySelector("figure[data-artifact='lima']"));
  if (!block) return "no Lima data block";
  const stamp = () => block.querySelector(".live-data-when")?.textContent ?? "";
  if (step === "opened") return { stamp: stamp(), rows: block.querySelectorAll(".live-data-rows a").length, title: block.querySelector("figcaption")?.textContent };
  if (step === "refresh") {
    block.querySelector(".live-data-refresh").click();
    const rows = await until(() => block.querySelectorAll(".live-data-rows a").length ? [...block.querySelectorAll(".live-data-rows a")] : null);
    if (!rows) return "no rows after Refresh: " + stamp();
    block.scrollIntoView({ block: "center" });
    return { stamp: stamp(), rows: rows.map(row => row.textContent) };
  }
  return { stamp: stamp() };
})().then(done, error => done(String(error)));
"""

PANEL = r"""
const done = arguments[arguments.length - 1];
const [name, choose] = arguments;
(async () => {
  const until = async query => {
    for (let i = 0; i < 100; i++) { const value = query(); if (value) return value; await new Promise(r => setTimeout(r, 100)); }
    return null;
  };
  // Limits live under Advanced, one panel per connected app.
  const advanced = await until(() => document.querySelector("details.mcp-advanced"));
  if (!advanced) return "no Advanced";
  advanced.open = true;
  const row = () => [...document.querySelectorAll(".mcp-advanced .mcp-kinds-panel")].find(item => item.querySelector("summary")?.textContent === name);
  const panel = await until(row);
  if (!panel) return "no limits panel";
  panel.open = true;
  const select = panel.querySelector("select");
  if (choose) {
    select.value = choose;
    select.dispatchEvent(new Event("change"));
    // Settings redraws the row once the preset is saved.
    const applied = await until(() => {
      const now = row();
      return now && now !== panel && now.querySelector("select").value === choose && now;
    });
    if (!applied) return "preset didn't apply";
    const fresh = row();
    fresh.open = true;
    fresh.scrollIntoView({ block: "center" });
    const boxes = [...fresh.querySelectorAll("input[type=checkbox]")];
    return { preset: fresh.querySelector("select").value, checked: boxes.filter(box => box.checked).map(box => box.value),
      legends: [...fresh.querySelectorAll("legend")].map(item => item.textContent) };
  }
  return { preset: select.value };
})().then(done, error => done(String(error)));
"""


def shoot(lima, folder, name):
    shot = lima.send("WebDriver:TakeScreenshot", {"full": False})
    shot = shot.get("value", shot) if isinstance(shot, dict) else shot
    (folder / f"{name}.png").write_bytes(base64.b64decode(shot))


def theme(lima, value):
    lima.send("Marionette:SetContext", {"value": "chrome"})
    run_script(lima.send, "chrome", """
      const done = arguments[arguments.length - 1];
      Services.prefs.setStringPref("lima.theme", arguments[0]);
      done(true);
    """, [value])
    lima.send("Marionette:SetContext", {"value": "content"})


def main(app):
    with ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server, \
            tempfile.TemporaryDirectory(prefix="lima-live-", dir="/tmp") as folder:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}/"
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            open_pages(lima, base)
            # The registry lists read and create capabilities; only reads run here.
            registry = bridge(lima, "capabilities.typed")
            kinds = {entry["name"]: entry["kind"] for entry in registry}
            assert kinds["tabs_list"] == "read" and kinds["notes_create"] == "create" and "tabs_open" not in kinds, kinds
            try:
                bridge(lima, "capabilities.read", {"name": "notes_create", "arguments": {"title": "x"}})
                raise AssertionError("a create capability ran from capabilities.read")
            except RuntimeError as error:
                assert "isn't something Lima can show" in str(error), error

            note = bridge(lima, "notes.create", {"title": "Today's tabs",
                                                 "markdown": "Tabs I have open:\n\n```lima\n" + json.dumps({"source": "tabs"}) + "\n```\n"})
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": f"about:lima?note={note['id']}"})
            # Opening the note fetches nothing.
            opened = run_script(lima.send, "content", BLOCK, ["opened"])
            assert isinstance(opened, dict) and opened["stamp"] == "Not loaded yet" and opened["rows"] == 0, opened
            assert opened["title"] == "Open tabs", opened
            refreshed = run_script(lima.send, "content", BLOCK, ["refresh"])
            assert isinstance(refreshed, dict), refreshed
            assert "Page page0" in refreshed["rows"] and not any("secret" in row for row in refreshed["rows"]), refreshed
            assert refreshed["stamp"].startswith("Updated"), refreshed
            # Nothing polls: the stamp stays put, and it's still there after reopening.
            time.sleep(3)
            assert run_script(lima.send, "content", BLOCK, ["stamp"])["stamp"] == refreshed["stamp"]
            lima.send("WebDriver:Navigate", {"url": f"about:lima?note={note['id']}"})
            again = run_script(lima.send, "content", BLOCK, ["opened"])
            assert again["stamp"] == refreshed["stamp"] and again["rows"] == len(refreshed["rows"]), again

            shots = Path(os.environ["LIMA_SCREENSHOTS"]) if os.environ.get("LIMA_SCREENSHOTS") else None
            if shots:
                shots.mkdir(parents=True, exist_ok=True)
                lima.send("Marionette:SetContext", {"value": "chrome"})
                lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 900})
                for value in ("light", "dark"):
                    theme(lima, value)
                    lima.send("WebDriver:Navigate", {"url": f"about:lima?note={note['id']}"})
                    run_script(lima.send, "content", BLOCK, ["opened"])
                    shoot(lima, shots, f"mcp-live-block-{value}")
                theme(lima, "light")

            # Presets: an app connects, then is limited to read-only under Advanced.
            lima.send("Marionette:SetContext", {"value": "chrome"})
            assert bridge(lima, "mcp.external", {"enabled": True}) is True
            sock = Socket(str(Path(folder) / "runtime/run/runtime.sock"))
            assert sock.send("host.identify", origin="mcp", client=APP)["ok"]
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=integrations"})
            shown = run_script(lima.send, "content", PANEL, [APP, None])
            assert shown == {"preset": "everything"}, shown
            applied = run_script(lima.send, "content", PANEL, [APP, "read-only"])
            assert isinstance(applied, dict) and applied["preset"] == "read-only", applied
            assert "notes.write" not in applied["checked"] and "tabs.read" in applied["checked"], applied
            assert applied["legends"] == ["Read", "Create and edit"], applied
            lima.send("Marionette:SetContext", {"value": "chrome"})
            connection = next(item for item in bridge(lima, "mcp.access.connections") if item["id"] == "preset-app")
            assert connection["preset"] == "read-only" and "notes.write" not in connection["kinds"], connection
            if shots:
                for value in ("light", "dark"):
                    theme(lima, value)
                    lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=integrations"})
                    run_script(lima.send, "content", PANEL, [APP, "read-only"])
                    shoot(lima, shots, f"mcp-presets-{value}")
                theme(lima, "light")
            sock.close()
            print("Lima data blocks refresh only on Refresh, read-only capabilities, and app presets in Settings passed.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
            server.shutdown()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
