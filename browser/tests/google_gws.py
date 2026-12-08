#!/usr/bin/env python3
"""Sign in with Google through gws, run entirely by Lima, in packaged Lima.

A stand-in gws answers like the real one and logs every command;
accounts.google.com resolves to this Mac, so nothing reaches Google and no
account is used. Release builds run only the gws inside Lima.app, signed like
Lima (LIMA_GWS_PATH works only in debug builds), so the test clones the app
and signs the stand-in into its place. It needs an ad-hoc (development) build.
Checks:

- Settings → Integrations → Google shows one Sign in with Google button,
  with your own client (OAuth) under Advanced.
- Signing in opens Google's address in a Lima tab and a small sheet that
  says "Waiting for Google…", then a check mark and the account; the tab
  closes.
- Readings come from gws's fixed, read-only Gmail and Calendar commands.
- Sign Out runs `gws auth logout`, and Lima reads tabs again.
- gws was only ever asked for those commands, always with the file
  keyring backend and a private config folder inside Lima's data (never the
  Keychain or ~/.config/gws), and no such folder is left afterwards.

    python3 browser/tests/google_gws.py build/Lima.app [screenshot-folder]
"""
import base64
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from lima_fixture import Lima, run_script

FAKE = r'''#!/bin/sh
echo "$*" >> "__DIR__/calls.log"
echo "$GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND $GOOGLE_WORKSPACE_CLI_CONFIG_DIR" >> "__DIR__/env.log"
case "$1 $2" in
  "auth status")
    if [ -f "__DIR__/signed-in" ]; then echo '{"token_valid": true, "user": "ana@example.com", "client_config_exists": true}';
    else echo '{"token_valid": false, "client_config_exists": true}'; fi ;;
  "auth login")
    echo "Open this URL in your browser to authenticate:"
    echo "  https://accounts.google.com/o/oauth2/auth?client_id=lima-test&redirect_uri=http%3A%2F%2F127.0.0.1%3A9&scope=gmail.readonly"
    sleep 4; touch "__DIR__/signed-in" ;;
  "auth logout") rm -f "__DIR__/signed-in"; echo '{"status": "success"}' ;;
  "gmail users")
    [ -f "__DIR__/signed-in" ] || { echo '{"error": {"code": 401}}'; exit 2; }
    case "$3 $4" in
      "labels get") echo '{"id": "INBOX", "messagesUnread": 3}' ;;
      "messages list") echo '{"messages": [{"id": "m1"}]}' ;;
      "messages get") echo '{"id": "m1", "threadId": "t1", "internalDate": "1764800000000", "labelIds": ["UNREAD", "INBOX"], "payload": {"headers": [{"name": "From", "value": "Ben <ben@example.com>"}, {"name": "Subject", "value": "Lunch"}]}}' ;;
    esac ;;
  "calendar events")
    [ -f "__DIR__/signed-in" ] || { echo '{"error": {"code": 401}}'; exit 2; }
    echo '{"kind": "calendar#events", "items": []}' ;;
  *) echo "unexpected" >&2; exit 9 ;;
esac
'''

OPEN = r"""
const [theme, done] = [arguments[0], arguments[arguments.length - 1]];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  for (let i = 0; i < 300 && !window.limaAttached; i++) await wait(100);
  Services.prefs.setStringPref("network.dns.localDomains", "accounts.google.com");
  Services.prefs.setBoolPref("lima.google.enabled", true);
  Services.prefs.setStringPref("lima.theme", theme);
  const tab = gBrowser.addTab("about:lima?view=integrations&section=google", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  await wait(3000);
  return true;
})().then(done, error => done({ error: String(error) }));
"""

CONTENT = r"""
const [action, done] = [arguments[0], arguments[arguments.length - 1]];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  // Settings repaints the card, so look it up each time.
  let card, sheet;
  const look = () => { card = document.querySelector(".google-account"); sheet = document.querySelector(".google-sheet"); };
  look();
  const state = () => (look(), { buttons: [...(card?.querySelectorAll("button") ?? [])].map(button => button.textContent.trim()),
    text: card?.textContent ?? "", sheet: sheet && !sheet.hidden ? { state: sheet.dataset.state, text: sheet.textContent } : null,
    advanced: !!card?.querySelector("details.google-advanced") });
  if (action === "read") return state();
  if (action === "signIn") {
    card.querySelector(".google-sign-in").click();
    for (let i = 0; i < 100 && !(sheet && !sheet.hidden && sheet.dataset.state === "waiting"); i++) { await wait(100); look(); }
    return state();
  }
  if (action === "waitDone") {
    for (let i = 0; i < 150 && sheet?.dataset.state !== "done"; i++) { await wait(100); look(); }
    return state();
  }
  if (action === "signOut") {
    [...document.querySelectorAll(".google-account button")].find(button => button.textContent.trim() === "Sign Out").click();
    await wait(2500);
    return state();
  }
})().then(done, error => done({ error: String(error) }));
"""

CHROME = r"""
const [action, done] = [arguments[0], arguments[arguments.length - 1]];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  const { LimaGoogleAccount } = ChromeUtils.importESModule("resource://lima/LimaGoogleAccount.sys.mjs");
  if (action === "tabs") {
    // The page can't load (accounts.google.com points at this Mac), so read what the tab was asked to open.
    const urls = () => [...gBrowser.tabs].map(tab => [tab.linkedBrowser.currentURI.spec, tab.linkedBrowser.userTypedValue ?? "",
      tab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec ?? ""].find(url => url.includes("accounts.google.com")))
      .filter(Boolean).map(url => url.startsWith("about:neterror") ? decodeURIComponent(new URL(url).searchParams.get("u") ?? "") : url);
    for (let i = 0; i < 30 && !urls().length && arguments[1] !== "now"; i++) await wait(100);
    return urls();
  }
  if (action === "reading") {
    const reading = await LimaGoogleAccount.reading({ force: true });
    return { status: await LimaGoogleAccount.status(), reading };
  }
  if (action === "theme") { Services.prefs.setStringPref("lima.theme", arguments[1] ?? "light"); await wait(400); return true; }
})().then(done, error => done({ error: String(error) }));
"""


def switch_to_settings(lima):
    lima.send("Marionette:SetContext", {"value": "content"})
    handles = lima.send("WebDriver:GetWindowHandles", {})
    for handle in handles["value"] if isinstance(handles, dict) else handles:
        lima.send("WebDriver:SwitchToWindow", {"handle": handle})
        url = lima.send("WebDriver:GetCurrentURL", {})
        if (url["value"] if isinstance(url, dict) else url).startswith("about:lima?view=integrations"):
            return
    raise RuntimeError("Settings didn't open")


def shot(lima, shots, name):
    if not shots:
        return
    lima.send("Marionette:SetContext", {"value": "chrome"})
    (Path(shots) / f"{name}.png").write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]))
    lima.send("Marionette:SetContext", {"value": "content"})


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-gws-", dir="/tmp") as folder:
        fake_dir = Path(folder) / "fake"
        fake_dir.mkdir()
        # A clone of the app (instant on APFS) with the stand-in signed in
        # place of the bundled gws.
        clone = Path(folder) / "Lima.app"
        subprocess.run(["cp", "-cR", str(app), str(clone)], check=True)
        fake = clone / "Contents/Resources/gws/gws"
        fake.unlink()
        fake.write_text(FAKE.replace("__DIR__", str(fake_dir)))
        fake.chmod(0o755)
        subprocess.run(["codesign", "-f", "-s", "-", str(fake)], check=True, capture_output=True)
        root = Path(folder) / "root"
        root.mkdir()
        lima = Lima(clone, root)
        problems = []
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1200, "height": 860})
            run_script(lima.send, "chrome", OPEN, ["light"])
            switch_to_settings(lima)
            before = run_script(lima.send, "content", CONTENT, ["read"])
            waiting = run_script(lima.send, "content", CONTENT, ["signIn"])
            tabs = run_script(lima.send, "chrome", CHROME, ["tabs"])
            switch_to_settings(lima)
            if shots:
                for theme in ("light", "dark"):
                    run_script(lima.send, "chrome", CHROME, ["theme", theme])
                    switch_to_settings(lima)
                    shot(lima, shots, f"google-gws-waiting-{theme}")
            switch_to_settings(lima)
            done = run_script(lima.send, "content", CONTENT, ["waitDone"])
            if shots:
                shot(lima, shots, "google-gws-signed-in")
            time.sleep(2)
            tabs_after = run_script(lima.send, "chrome", CHROME, ["tabs", "now"])
            reading = run_script(lima.send, "chrome", CHROME, ["reading"])
            switch_to_settings(lima)
            signed_out = run_script(lima.send, "content", CONTENT, ["signOut"])
            calls = (fake_dir / "calls.log").read_text().splitlines()
            result = {"before": before, "waiting": waiting, "tabs": tabs, "done": done, "tabsAfter": tabs_after,
                      "reading": reading, "signedOut": signed_out, "calls": calls}
            print(json.dumps(result, indent=1)[:6000])
            if "Sign in with Google" not in before.get("buttons", []) or not before.get("advanced"):
                problems.append(f"Settings should offer one Sign in with Google, with OAuth under Advanced: {before}")
            if not (waiting.get("sheet") and "Waiting for Google" in waiting["sheet"]["text"]):
                problems.append(f"the sheet should say Waiting for Google…: {waiting}")
            if not tabs or not tabs[0].startswith("https://accounts.google.com/o/oauth2/auth?"):
                problems.append(f"Google's page should open in a Lima tab: {tabs}")
            if not (done.get("sheet") and done["sheet"]["state"] == "done" and "ana@example.com" in done["sheet"]["text"]):
                problems.append(f"the sheet should end with a check mark and the account: {done}")
            if tabs_after:
                problems.append(f"Google's tab should close after signing in: {tabs_after}")
            mail = ((reading.get("reading") or {}).get("mail") or {})
            if mail.get("unread") != 3 or reading.get("status", {}).get("via") != "gws":
                problems.append(f"readings should come from gws: {reading}")
            if "Sign in with Google" not in signed_out.get("buttons", []):
                problems.append(f"Sign Out should sign out: {signed_out}")
            allowed = ("auth status", "auth login --scopes https://www.googleapis.com/auth/gmail.readonly,https://www.googleapis.com/auth/calendar.readonly",
                       "auth logout", "gmail users labels get", "gmail users messages list", "gmail users messages get", "calendar events list")
            odd = [call for call in calls if not call.startswith(allowed)]
            if odd or "auth logout" not in calls:
                problems.append(f"gws was asked for something else, or never signed out: {odd}")
            runs = root / "runtime/gws/run"
            envs = (fake_dir / "env.log").read_text().splitlines()
            wrong = [line for line in envs if not line.startswith(f"file {runs}/")]
            if not envs or wrong:
                problems.append(f"gws must run with the file backend in a private folder in Lima's data: {wrong[:3]}")
            left = list(runs.iterdir()) if runs.exists() else []
            if left:
                problems.append(f"gws's private folders should be removed after each command: {left}")
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Sign in with Google ran gws in the background, tracked it in a sheet, read with fixed read-only commands, and signed out.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
