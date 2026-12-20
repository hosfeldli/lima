#!/usr/bin/env python3
"""Signing in to Google, against a local fake Google, in a packaged Lima.

- With no client, Settings explains how to create one, and Lima keeps
  reading tabs.
- Sign In with Google opens the sign-in page in a Lima tab; the fake
  redirects to Lima's loopback listener, and Lima exchanges the code with
  its PKCE verifier (checked against the challenge), keeps the tokens
  (here in the encrypted store; the Keychain on a real profile) and closes
  the tab.
- Readings come from the Gmail and Calendar APIs (labelIds, never `q`;
  format=metadata) and reach the Mail and Calendar Essentials' badges,
  googleLatest() and Today, with no Gmail or Calendar tab open.
- An expiring access token is refreshed with the refresh token.
- Sign Out revokes the refresh token at Google and deletes the tokens; Lima
  falls back to tabs.

  python3 browser/tests/google_signin.py build/Lima.app
"""
import base64
import hashlib
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlparse, urlencode

from lima_fixture import Lima, run_script

ACCOUNT = "ada@example.com"
log = []


class FakeGoogle(http.server.BaseHTTPRequestHandler):
    challenge = None
    issued = 0

    def reply(self, status, body=None, headers=()):
        data = json.dumps(body).encode() if body is not None else b""
        self.send_response(status)
        for name, value in headers:
            self.send_header(name, value)
        if body is not None:
            self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def authorized(self):
        token = self.headers.get("Authorization", "")
        if token not in ("Bearer access-1", "Bearer access-2"):
            self.reply(401, {"error": {"code": 401}})
            return False
        log.append(("api", self.path, token))
        return True

    def do_GET(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        if url.path == "/auth":
            log.append(("auth", query))
            FakeGoogle.challenge = query["code_challenge"][0]
            target = query["redirect_uri"][0] + "?" + urlencode({"state": query["state"][0], "code": "4/code", "scope": query["scope"][0]})
            self.reply(302, headers=[("Location", target)])
        elif not self.authorized():
            return
        elif url.path == "/gmail/profile":
            self.reply(200, {"emailAddress": ACCOUNT, "messagesTotal": 10})
        elif url.path == "/gmail/labels/INBOX":
            self.reply(200, {"id": "INBOX", "messagesUnread": 7})
        elif url.path == "/gmail/messages":
            assert "q" not in query and query.get("labelIds") == ["INBOX", "UNREAD"], query
            self.reply(200, {"messages": [{"id": "m1", "threadId": "t1"}, {"id": "m2", "threadId": "t2"}], "resultSizeEstimate": 2})
        elif url.path.startswith("/gmail/messages/"):
            assert query.get("format") == ["metadata"], query
            number = url.path.rsplit("/", 1)[1]
            self.reply(200, {"id": number, "threadId": "t" + number[1:], "internalDate": str(int(time.time() * 1000)), "snippet": "Short note",
                             "payload": {"headers": [{"name": "From", "value": f"Grace {number} <grace@example.com>"}, {"name": "Subject", "value": f"Hello {number}"}]}})
        elif url.path == "/calendar/events":
            assert query.get("singleEvents") == ["true"] and query.get("orderBy") == ["startTime"], query
            start = time.time() + 20 * 60
            iso = lambda at: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at))
            self.reply(200, {"items": [{"id": "e1", "summary": "Design review", "start": {"dateTime": iso(start)}, "end": {"dateTime": iso(start + 1800)},
                                        "hangoutLink": "https://meet.google.com/abc-defg-hij", "htmlLink": "https://www.google.com/calendar/event?eid=e1"}]})
        else:
            self.reply(404, {})

    def do_POST(self):
        url = urlparse(self.path)
        length = int(self.headers.get("Content-Length") or 0)
        form = parse_qs(self.rfile.read(length).decode())
        if url.path == "/token":
            log.append(("token", form))
            grant = form["grant_type"][0]
            if grant == "authorization_code":
                verifier = form["code_verifier"][0]
                digest = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
                if digest != FakeGoogle.challenge or form["code"][0] != "4/code" or not form["redirect_uri"][0].startswith("http://127.0.0.1:"):
                    self.reply(400, {"error": "invalid_grant"})
                    return
                # Expires at once, so the next call refreshes.
                self.reply(200, {"access_token": "access-1", "expires_in": 1, "refresh_token": "refresh-1", "token_type": "Bearer",
                                 "scope": "https://www.googleapis.com/auth/gmail.metadata https://www.googleapis.com/auth/calendar.events.readonly"})
            elif grant == "refresh_token" and form["refresh_token"] == ["refresh-1"]:
                self.reply(200, {"access_token": "access-2", "expires_in": 3599, "token_type": "Bearer"})
            else:
                self.reply(400, {"error": "invalid_grant"})
        elif url.path == "/revoke":
            log.append(("revoke", parse_qs(url.query)))
            self.reply(200, {})
        else:
            self.reply(404, {})

    def log_message(self, *_):
        pass


FLOW = r"""
const [base, done] = arguments;
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const { LimaGoogleAccount } = ChromeUtils.importESModule("resource://lima/LimaGoogleAccount.sys.mjs");
  const google = ChromeUtils.importESModule("resource://lima/LimaGoogleEssentials.sys.mjs");
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const out = {};
  Services.prefs.setBoolPref("lima.google.enabled", true);
  Services.prefs.setStringPref("lima.google.test.endpoints", JSON.stringify({ auth: base + "/auth", token: base + "/token", revoke: base + "/revoke",
    gmail: base + "/gmail", calendar: base + "/calendar" }));
  out.before = await LimaGoogleAccount.status();
  out.readingSignedOut = await LimaGoogleAccount.reading();
  await LimaGoogleAccount.setClient({ id: "test-client.apps.googleusercontent.com", secret: "not-secret" });
  const tabsBefore = gBrowser.tabs.length;
  const startTab = gBrowser.selectedTab;
  const signing = LimaGoogleAccount.signIn(window);
  // The sign-in tab shows within a few seconds even on a busy Mac.
  const signInShown = () => { const spec = gBrowser.selectedTab.linkedBrowser.currentURI.spec; return spec.startsWith(base + "/auth") || spec.startsWith("http://127.0.0.1"); };
  out.signInTab = false;
  for (let i = 0; i < 100 && !out.signInTab; i++) { await wait(50); out.signInTab = signInShown(); }
  out.signedIn = await signing;
  out.stored = JSON.parse(await LimaBridge.request("google.tokens.get"));
  await wait(2000);
  out.tabClosed = gBrowser.tabs.length === tabsBefore;
  // Back on the tab you started from, not whichever Firefox picks next.
  out.backOnStart = gBrowser.selectedTab === startTab;
  out.tabsDetail = { before: tabsBefore, after: gBrowser.tabs.length, urls: gBrowser.tabs.map(tab => `${tab.linkedBrowser?.currentURI?.spec ?? "lazy"}${tab.selected ? " *" : ""}${tab === startTab ? " start" : ""}${tab.hasAttribute("zen-empty-tab") ? " empty" : ""}`),
    startConnected: startTab.isConnected };
  out.reading = await LimaGoogleAccount.reading({ force: true });
  // Essentials for Gmail and Calendar that were never loaded, added once signed in, they get badges without loading.
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const essential = url => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, createLazyBrowser: true, inBackground: true });
    gZenPinnedTabManager.addToEssentials(tab);
    return tab;
  };
  const mailTab = essential("https://mail.google.com/mail/u/0/#inbox");
  const calendarTab = essential("https://calendar.google.com/calendar/u/0/r");
  await wait(500);
  out.status = await google.refreshGoogleEssentials(window, new Set());
  out.latest = google.googleLatest();
  out.mailBadge = mailTab.querySelector(".tab-content")?.getAttribute("lima-badge") ?? null;
  out.calendarBadge = calendarTab.querySelector(".tab-content")?.getAttribute("lima-badge") ?? null;
  out.mailLoaded = !mailTab.hasAttribute("pending");
  const { LimaToday } = ChromeUtils.importESModule("resource://lima/LimaToday.sys.mjs");
  const today = await LimaToday.handle("todayData", {}, { win: window });
  out.todayMail = today.google.mail?.unread ?? null;
  out.todayMeetings = today.meetings.map(meeting => meeting.title);
  out.settings = LimaToday.prefs(window).googleLatest;
  out.signedOut = await LimaGoogleAccount.signOut();
  out.storedAfter = await LimaBridge.request("google.tokens.get");
  out.readingAfter = await LimaGoogleAccount.reading();
  out.statusAfter = await google.refreshGoogleEssentials(window, new Set());
  out.latestAfter = Object.values(google.googleLatest()).map(entry => entry.source ?? "tab");
  out.mailLoadingAfter = !mailTab.hasAttribute("pending") || !!mailTab.linkedPanel;
  // The Gmail tab you aren't on stays quiet: its title changing leaves no
  // mark, and a dialog it opens waits there instead of selecting it.
  const here = gBrowser.selectedTab;
  google.hushGoogleTabs(window);
  out.quiet = mailTab.hasAttribute("lima-quiet-tab") && calendarTab.hasAttribute("lima-quiet-tab") && !here.hasAttribute("lima-quiet-tab");
  mailTab.setAttribute("titlechanged", "true");
  google.hushGoogleTabs(window);
  out.noTitleMark = !mailTab.hasAttribute("titlechanged");
  for (let i = 0; i < 60 && !mailTab.linkedBrowser?.browsingContext; i++) await wait(50);
  const alerting = Services.prompt.asyncAlert(mailTab.linkedBrowser.browsingContext, Ci.nsIPrompt.MODAL_TYPE_CONTENT, "Gmail", "Still there?").catch(() => {});
  await wait(600);
  out.dialogWaits = gBrowser.selectedTab === here && mailTab.hasAttribute("lima-waiting-dialog");
  out.dialogDetail = { selected: gBrowser.selectedTab === mailTab, waiting: mailTab.hasAttribute("lima-waiting-dialog"), attention: mailTab.hasAttribute("attention") };
  gBrowser.getTabDialogBox(mailTab.linkedBrowser).abortAllDialogs();
  await Promise.race([alerting, wait(2000)]);
  gBrowser.removeTabs([mailTab, calendarTab], { animate: false });
  return out;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

SETTINGS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 80; i++) {
    const card = document.querySelector(".google-account");
    if (card) return { text: card.textContent, buttons: [...card.querySelectorAll("button")].map(button => button.textContent) };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return { error: "no Google account row" };
})().then(done);
"""


def settings(lima):
    lima.send("Marionette:SetContext", {"value": "content"})
    lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=integrations"})
    shown = run_script(lima.send, "content", SETTINGS)
    lima.send("Marionette:SetContext", {"value": "chrome"})
    return shown


def check(failures, ok, label):
    print(("ok   " if ok else "FAIL ") + label, flush=True)
    if not ok:
        failures.append(label)


def main(app):
    failures = []
    with tempfile.TemporaryDirectory(prefix="lima-google-signin-", dir="/tmp") as folder, \
            http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeGoogle) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_address[1]}"
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            run_script(lima.send, "chrome", 'Services.prefs.setBoolPref("lima.google.enabled", true); arguments[0](true);')
            empty = settings(lima)
            check(failures, "Sign in with your own Google client" in empty.get("text", "") and "How to create one" in empty.get("buttons", [])
                  and "Sign in with Google" in empty.get("buttons", []),
                  f"no client: Sign in with Google, and how to create your own client under Advanced ({empty})")
            out = run_script(lima.send, "chrome", FLOW, [base])
            if "error" in out:
                raise RuntimeError(out)
            auth = next(entry[1] for entry in log if entry[0] == "auth")
            check(failures, not out["before"]["configured"] and out["readingSignedOut"] is None, "no client, not signed in: no reading")
            check(failures, auth["code_challenge_method"] == ["S256"] and auth["response_type"] == ["code"] and auth["client_id"] == ["test-client.apps.googleusercontent.com"]
                  and auth["redirect_uri"][0].startswith("http://127.0.0.1:") and "gmail.metadata" in auth["scope"][0], f"sign-in request ({auth})")
            check(failures, out["signInTab"], "sign-in opens in a Lima tab")
            check(failures, out["signedIn"]["signedIn"] and out["signedIn"]["account"] == ACCOUNT, f"signed in as {ACCOUNT} ({out['signedIn']})")
            exchange = next(entry[1] for entry in log if entry[0] == "token" and entry[1]["grant_type"] == ["authorization_code"])
            check(failures, exchange.get("client_secret") == ["not-secret"] and "code_verifier" in exchange, "code exchanged with the PKCE verifier")
            check(failures, out["stored"]["refreshToken"] == "refresh-1", "tokens kept by the runtime")
            if not out["tabClosed"] or not out["backOnStart"]:
                print("tabs:", out.get("tabsDetail"))
            check(failures, out["tabClosed"], "the sign-in tab closes")
            check(failures, out["backOnStart"], "you're back on the tab you started from")
            check(failures, any(entry[0] == "token" and entry[1]["grant_type"] == ["refresh_token"] for entry in log)
                  and any(entry[0] == "api" and entry[2] == "Bearer access-2" for entry in log), "the expiring token was refreshed")
            reading = out["reading"]
            check(failures, reading["mail"]["unread"] == 7 and [p["sender"] for p in reading["mail"]["previews"]] == ["Grace m1", "Grace m2"]
                  and reading["mail"]["previews"][0]["link"].endswith("#inbox/t1"), f"Gmail reading ({reading['mail']})")
            check(failures, reading["calendar"]["meetings"][0]["joinURL"] == "https://meet.google.com/abc-defg-hij", "Calendar reading with Join")
            check(failures, out["latest"]["mail"]["source"] == "account" and out["status"]["mail"]["unread"] == 7, "the connection uses the account's reading")
            check(failures, out["mailBadge"] == "7" and (out["calendarBadge"] or "").endswith("m"), f"Essential badges ({out['mailBadge']}, {out['calendarBadge']})")
            check(failures, not out["mailLoaded"], "the Gmail Essential isn't loaded to read it")
            check(failures, out["todayMail"] == 7 and "Design review" in out["todayMeetings"], "Today shows the signed-in reading")
            check(failures, out["settings"]["mail"]["unread"] == 7, "Settings shows the reading")
            revoked = [entry[1] for entry in log if entry[0] == "revoke"]
            check(failures, revoked == [{"token": ["refresh-1"]}], f"Sign Out revokes the refresh token ({revoked})")
            check(failures, not out["signedOut"]["signedIn"] and out["storedAfter"] is None and out["readingAfter"] is None, "Sign Out forgets the tokens")
            check(failures, "account" not in out["latestAfter"] and out["mailLoadingAfter"], f"after Sign Out, back to reading the Essential tabs ({out['latestAfter']})")
            check(failures, out["quiet"] and out["noTitleMark"], "the Gmail and Calendar tabs are quiet: no title-changed mark")
            check(failures, out["dialogWaits"], f"a dialog in the background Gmail tab waits there instead of selecting it ({out['dialogDetail']})")
            configured = settings(lima)
            check(failures, "Sign in with Google" in configured.get("buttons", []) and "Sign In with This Client…" in configured.get("buttons", []),
                  f"Settings offers Sign in with Google, and your own client under Advanced ({configured})")
        except Exception:
            if (Path(folder) / "browser.log").exists():
                print((Path(folder) / "browser.log").read_text(errors="replace")[-4000:], file=sys.stderr)
            raise
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    if failures:
        raise SystemExit("Failed: " + "; ".join(failures))
    print("Google sign-in: PKCE and loopback, tokens, refresh, readings in badges and Today, and Sign Out passed.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
