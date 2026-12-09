#!/usr/bin/env python3
"""The vault: a container whose sign-ins are sealed while it's locked.

A loopback site signs you in with a cookie and keeps local storage. ⌘K's New
Vault makes the vault (a container), a tab in it signs in, and the check
proves:

- locking (by command) seals the container's cookies with the runtime (the
  bundle on disk never holds the cookie), wipes its cookies and site data
  from the profile, unloads its tabs, leaves other containers alone and moves
  you off the vault's tab;
- while locked, no request from the vault leaves Lima, its tabs' titles are
  hidden in the sidebar, and selecting one shows the lock card;
- Lima's unlock card (stood in for by the test runtime; real Touch ID needs
  a person) is asked for the vault: cancelled keeps it locked; Touch ID puts
  the cookies back, so the site sees the same sign-in again;
- sleep locks it; quitting seals it, and the profile on disk (cookies.sqlite
  and storage/default) holds nothing of the vault's afterwards; Lima opens
  with the vault locked and Touch ID opens it again;
- no Keychain: Firefox's encrypted storage (card numbers, backups) seals a
  card number with a secret kept in Lima's secrets store by Lima's own
  OSKeyStore service, and the Keychain client-certificates module is off.

    python3 browser/tests/vault_container.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading

from lima_fixture import Lima

SESSION = "alice-session-4821"
REQUESTS = []


class Site(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        REQUESTS.append({"path": self.path, "cookie": self.headers.get("Cookie", "")})
        if self.path.startswith("/login"):
            body = ('<!doctype html><meta charset="utf-8"><title>signing in</title>'
                    '<script>localStorage.setItem("account", "alice"); document.title = "signed-in";</script>')
            self.send_response(200)
            self.send_header("Set-Cookie", f"sid={SESSION}; Max-Age=86400; Path=/; HttpOnly")
        else:
            cookie = self.headers.get("Cookie", "")
            body = f'<!doctype html><meta charset="utf-8"><title>seen:{cookie}</title>'
            self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body.encode())


COMMON = r"""
const done = arguments[arguments.length - 1];
const base = arguments[0];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if (await test()) return true;
  return !!(await test());
}
const { LimaVault } = ChromeUtils.importESModule("resource://lima/LimaVault.sys.mjs");
const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const host = "127.0.0.1";
const contextOf = tab => Number(tab?.getAttribute("usercontextid")) || 0;
const cookies = id => Services.cookies.getCookiesFromHost(host, { userContextId: id }).map(cookie => `${cookie.name}=${cookie.value}`);
const vaultTab = () => [...gBrowser.tabs].find(tab => contextOf(tab) === LimaVault.id);
const dataDir = Services.env.get("LIMA_DATA_DIR");
const standIn = answer => IOUtils.writeUTF8(PathUtils.join(dataDir, "unlock-card-standin"), answer);
const asked = async () => JSON.parse(await IOUtils.readUTF8(PathUtils.join(dataDir, "unlock-card-standin.request.json")));
const title = tab => tab.linkedBrowser.contentTitle;
"""

MAKE = COMMON + r"""
(async () => {
  await until(() => window.limaAttached, 30000);
  const out = {};
  const folder = await LimaVault.create(window);
  out.id = LimaVault.id;
  out.folderIsContainer = LimaContainers.containerOfFolder(folder) === out.id && out.id > 0;
  out.unlocked = !LimaVault.locked;
  out.command = !!ChromeUtils.importESModule("resource://lima/ui/commands.sys.mjs").getCommand?.("vault-lock");
  const tab = LimaContainers.openURL(window, `${base}/login`, out.id);
  out.signedIn = await until(() => title(tab) === "signed-in", 15000);
  // Another container's cookie (the ordinary one) stays put.
  Services.cookies.add(host, "/", "plain", "keep", false, false, false, Date.now() + 86400000, {},
    Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTP);
  out.before = { vault: cookies(out.id), plain: cookies(0) };
  out.locked = await LimaVault.lock({ reason: "command" });
  await wait(500);
  out.after = {
    vault: cookies(out.id), plain: cookies(0), selectedInVault: contextOf(gBrowser.selectedTab) === out.id,
    unloaded: tab.hasAttribute("pending") || !tab.linkedPanel, rowHidden: tab.hasAttribute("lima-vault-locked"),
    status: await LimaBridge.request("vault.status"),
  };
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

LOCKED = COMMON + r"""
(async () => {
  const out = {};
  const tab = vaultTab();
  gBrowser.selectedTab = tab;
  out.card = await until(() => document.querySelector(".lima-vault-lock"), 5000);
  out.cardText = document.querySelector(".lima-vault-lock")?.textContent ?? "";
  // A new page in the vault while locked: nothing goes out.
  LimaContainers.openURL(window, `${base}/page?while-locked`, LimaVault.id, { background: true });
  await wait(2500);
  // Cancelled in the card: still locked.
  await standIn("cancelled");
  document.querySelector(".lima-vault-unlock").click();
  await until(() => document.querySelector(".lima-vault-message")?.textContent, 8000);
  out.cancelled = { locked: LimaVault.locked, message: document.querySelector(".lima-vault-message")?.textContent, request: await asked() };
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

UNLOCK = COMMON + r"""
(async () => {
  const out = {};
  await standIn("authenticated");
  document.querySelector(".lima-vault-unlock").click();
  out.unlocked = await until(() => !LimaVault.locked, 10000);
  out.card = !!document.querySelector(".lima-vault-lock");
  out.cookies = cookies(LimaVault.id);
  const tab = vaultTab();
  out.rowHidden = tab.hasAttribute("lima-vault-locked");
  tab.linkedBrowser.fixupAndLoadURIString(`${base}/page?after-unlock`, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  await until(() => title(tab)?.startsWith("seen:"), 15000);
  out.seen = title(tab);
  // Sleep locks it.
  Services.obs.notifyObservers(null, "sleep_notification");
  out.sleepLocked = await until(() => LimaVault.locked && !cookies(LimaVault.id).length, 10000);
  // Unlocked again, for the quit.
  out.again = await LimaVault.unlock(window);
  out.againCookies = cookies(LimaVault.id);
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

RESTARTED = COMMON + r"""
(async () => {
  await until(() => window.limaAttached, 30000);
  const out = { locked: LimaVault.locked, id: LimaVault.id, cookies: cookies(LimaVault.id), plain: cookies(0) };
  out.opened = await LimaVault.unlock(window);
  out.after = cookies(LimaVault.id);
  out.status = await LimaBridge.request("vault.status");
  await IOUtils.remove(PathUtils.join(dataDir, "unlock-card-standin"));
  // No Keychain: Firefox's encrypted storage (card numbers, backups) seals
  // with a secret in Lima's secrets store, and client certificates are off.
  const { OSKeyStore } = ChromeUtils.importESModule("resource://gre/modules/OSKeyStore.sys.mjs");
  const sealed = await OSKeyStore.encrypt("4111 1111 1111 1111");
  out.keyStore = {
    lima: Cc["@mozilla.org/security/oskeystore;1"].getService(Ci.nsIOSKeyStore).wrappedJSObject ===
      ChromeUtils.importESModule("resource://lima/LimaKeyStore.sys.mjs").registerKeyStore(),
    roundTrip: await OSKeyStore.decrypt(sealed, "test"),
    sealedHidesNumber: !sealed.includes("4111"),
    secretInLima: !!(await LimaBridge.request("keystore.get", { label: OSKeyStore.STORE_LABEL })).secret,
    clientCerts: Services.prefs.getBoolPref("security.osclientcerts.autoload", true),
    clientCertsLocked: Services.prefs.prefIsLocked("security.osclientcerts.autoload"),
  };
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def profile_holds_vault(profile, vault_id):
    """Whether the profile on disk still holds anything of the vault's."""
    found = []
    database = profile / "cookies.sqlite"
    if database.exists():
        with sqlite3.connect(f"file:{database}?mode=ro", uri=True) as connection:
            rows = connection.execute("SELECT name FROM moz_cookies WHERE originAttributes LIKE ?", (f"%userContextId={vault_id}%",)).fetchall()
            found += [f"cookie {row[0]}" for row in rows]
    storage = profile / "storage" / "default"
    if storage.exists():
        found += [f"storage {entry.name}" for entry in storage.iterdir() if f"^userContextId={vault_id}" in entry.name and "127.0.0.1" in entry.name]
    return found


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-vault-", dir="/tmp") as folder, ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_address[1]}"
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            made = lima.run_args(MAKE, base)
            count_at_lock = len(REQUESTS)
            locked = lima.run_args(LOCKED, base) if "error" not in made else {"error": "skipped"}
            sent_while_locked = REQUESTS[count_at_lock:]
            unlock = lima.run_args(UNLOCK, base) if "error" not in locked else {"error": "skipped"}
            bundle = Path(folder) / "runtime" / "vault" / "bundle.sealed"
            bundle_bytes = bundle.read_bytes() if bundle.exists() else b""
            lima.quit()
            on_disk = profile_holds_vault(lima.profile, made.get("id"))
            lima.start()
            restarted = lima.run_args(RESTARTED, base)
            result = {"made": made, "locked": locked, "sentWhileLocked": sent_while_locked, "unlock": unlock,
                      "bundleBytes": len(bundle_bytes), "onDiskAfterQuit": on_disk, "restarted": restarted}
            print(json.dumps(result, indent=1))
            problems = []
            if any("error" in part for part in (made, locked, unlock, restarted)):
                problems.append("a step failed")
            else:
                session = f"sid={SESSION}"
                if not (made["folderIsContainer"] and made["unlocked"] and made["command"] and made["signedIn"]
                        and session in made["before"]["vault"] and "plain=keep" in made["before"]["plain"]):
                    problems.append(f"making the vault and signing in: {made}")
                after = made["after"]
                if not (made["locked"] is True and after["vault"] == [] and "plain=keep" in after["plain"] and not after["selectedInVault"]
                        and after["unloaded"] and after["rowHidden"] and after["status"].get("unlocked") is False):
                    problems.append(f"locking should seal, wipe and unload only the vault: {after}")
                if not bundle_bytes or SESSION.encode() in bundle_bytes:
                    problems.append("the sealed bundle should exist and never hold the cookie")
                if sent_while_locked:
                    problems.append(f"requests left the locked vault: {sent_while_locked}")
                if not (locked["card"] and "locked" in locked["cardText"]):
                    problems.append(f"a locked vault tab should show the lock card: {locked}")
                cancelled = locked["cancelled"]
                if not (cancelled["locked"] and cancelled["request"].get("purpose") == "vault" and not cancelled["request"].get("allowPIN")):
                    problems.append(f"cancelling the unlock card keeps it locked: {cancelled}")
                if not (unlock["unlocked"] and not unlock["card"] and session in unlock["cookies"] and not unlock["rowHidden"]
                        and session in (unlock["seen"] or "")):
                    problems.append(f"Touch ID should put the sign-in back: {unlock}")
                if not (unlock["sleepLocked"] and unlock["again"] and session in unlock["againCookies"]):
                    problems.append(f"sleep should lock it: {unlock}")
                if on_disk:
                    problems.append(f"after quitting, the profile still holds the vault's data: {on_disk}")
                if not (restarted["locked"] and restarted["cookies"] == [] and restarted["opened"] and session in restarted["after"]
                        and "plain=keep" in restarted["plain"]):
                    problems.append(f"Lima should open with the vault locked and Touch ID open it: {restarted}")
                store = restarted.get("keyStore") or {}
                if store != {"lima": True, "roundTrip": "4111 1111 1111 1111", "sealedHidesNumber": True, "secretInLima": True,
                             "clientCerts": False, "clientCertsLocked": True}:
                    problems.append(f"Firefox's encrypted storage should use Lima's secrets store, never the Keychain: {store}")
            if problems:
                raise RuntimeError("\n".join(problems))
            print("The vault sealed its sign-in on lock, sleep and quit, wiped it from the profile, sent nothing while locked, "
                  "showed the lock card, stayed locked when the card was cancelled and came back signed in with Touch ID.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
            server.shutdown()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
