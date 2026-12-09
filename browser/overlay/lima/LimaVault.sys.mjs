/* The vault: a container (LimaContainers: a Zen folder paired with a
 * contextual identity) whose sign-ins are sealed while it's locked, and
 * which opens only with Touch ID in Lima's unlock card.
 *
 *  - ⌘K "New Vault" makes it (one per profile). It starts unlocked.
 *  - It locks after some minutes away from the Mac (lima.vault.lockMinutes,
 *    15 by default), when the Mac sleeps, when Lima quits, and from ⌘K
 *    "Lock Vault" or the folder's menu. A tab in a call keeps it unlocked
 *    until the call ends (except at quit).
 *  - Locking: the container's cookies are read from Gecko, sealed by the
 *    runtime with the vault key (AES-GCM; the key is sealed by the Secure
 *    Enclave, Touch ID only), and then every cookie, localStorage, IndexedDB,
 *    cache and service worker of the container is wiped from the profile.
 *    Its tabs are unloaded, their titles blur in the sidebar, and selecting
 *    one shows a lock card. While locked no request from the container
 *    leaves Lima (an http-on-modify-request guard cancels them).
 *  - Unlocking: Touch ID in the unlock card; the runtime returns the sealed
 *    cookies and they go back into Gecko, and the vault's open tabs reload.
 *  - While unlocked, cookie changes are sealed again within seconds, so a
 *    crash loses little; Lima starts with the vault locked and wipes any of
 *    its data a crash left in the profile.
 *
 * What it doesn't keep: only cookies survive a lock. Site storage
 * (localStorage, IndexedDB, caches) is wiped, not kept, because Gecko can't
 * export it safely while running; sites that keep a sign-in only there ask
 * again. Tab addresses and titles stay in the session file, as for any tab.
 * Full account: docs/architecture/secrets.md, "The vault". */
import { windowFrame } from "resource://lima/LimaUnlockCard.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AsyncShutdown: "resource://gre/modules/AsyncShutdown.sys.mjs",
  ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaContainers: "resource://lima/LimaContainers.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  menuFolder: "resource://lima/LimaFolderMenu.sys.mjs",
  callProtection: "resource://lima/LimaCallProtection.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

export const VAULT_PREFS = {
  /** The vault's userContextId (0: no vault). */
  container: "lima.vault.container",
  /** Minutes away from the Mac before it locks (0: only on sleep, quit or command). */
  lockMinutes: "lima.vault.lockMinutes",
};
const LOCK_CHOICES = [0, 1, 5, 15, 60];
const SAVE_DELAY_MS = 2000;
const HTML = "http://www.w3.org/1999/xhtml";
const log = message => Services.console.logStringMessage(`[lima] vault: ${message}`);

let started = false;
let locked = true;
let unlocking = null;
let locking = null;
let saveTimer = null;
let idleObserver = null;
let retryTimer = null;

const contextOf = tab => Number(tab?.getAttribute?.("usercontextid")) || 0;
const windows = () => [...Services.wm.getEnumerator("navigator:browser")]
  .filter(win => !win.closed && win.gBrowser && !lazy.PrivateBrowsingUtils.isWindowPrivate(win));

/** The vault's container id, or 0 (also once its container was deleted). */
function vaultId() {
  const id = Services.prefs.getIntPref(VAULT_PREFS.container, 0);
  if (!id) return 0;
  try { return lazy.ContextualIdentityService.getPublicIdentityFromId(id) ? id : 0; } catch { return 0; }
}
const vaultName = () => {
  try { return lazy.ContextualIdentityService.getPublicIdentityFromId(vaultId())?.name ?? "Vault"; } catch { return "Vault"; }
};
const vaultTabs = id => windows().flatMap(win => [...win.gBrowser.tabs].filter(tab => contextOf(tab) === id && !tab.closing));

/** The container's cookies, as the runtime keeps them (it never reads them). */
export function exportCookies(id, { dropSession = false } = {}) {
  const found = Services.cookies.getCookiesWithOriginAttributes(JSON.stringify({ userContextId: id }));
  return found.filter(cookie => !(dropSession && cookie.isSession)).map(cookie => ({
    host: cookie.host, path: cookie.path, name: cookie.name, value: cookie.value,
    secure: cookie.isSecure, httpOnly: cookie.isHttpOnly, session: cookie.isSession, expiry: cookie.expiry,
    sameSite: cookie.sameSite, schemeMap: cookie.schemeMap, partitioned: !!cookie.isPartitioned,
    originAttributes: cookie.originAttributes,
  }));
}

/** Puts sealed cookies back, always into container `id`. Returns how many. */
export function importCookies(id, cookies = []) {
  let added = 0;
  for (const cookie of Array.isArray(cookies) ? cookies : []) {
    if (!cookie?.host || typeof cookie.name !== "string") continue;
    // Gecko's expiry is in milliseconds; a value in seconds is scaled.
    const raw = Number(cookie.expiry) || 0;
    const expiry = raw && raw < 1e11 ? raw * 1000 : raw;
    if (!cookie.session && expiry && expiry <= Date.now()) continue;
    try {
      Services.cookies.add(cookie.host, cookie.path || "/", cookie.name, String(cookie.value ?? ""), !!cookie.secure, !!cookie.httpOnly,
        !!cookie.session, expiry || Date.now() + 86400000, { ...(cookie.originAttributes ?? {}), userContextId: id },
        Number.isInteger(cookie.sameSite) ? cookie.sameSite : Ci.nsICookie.SAMESITE_LAX,
        Number.isInteger(cookie.schemeMap) ? cookie.schemeMap : Ci.nsICookie.SCHEME_HTTPS, !!cookie.partitioned);
      added++;
    } catch (error) {
      log(`cookie for ${cookie.host}: ${error}`);
    }
  }
  return added;
}

/** No request from a locked vault's tabs leaves Lima. */
const guard = {
  observe(subject) {
    if (!locked) return;
    const id = vaultId();
    if (!id) return;
    try {
      const channel = subject.QueryInterface(Ci.nsIHttpChannel);
      if (channel.loadInfo?.originAttributes?.userContextId === id) channel.cancel(Cr.NS_BINDING_ABORTED);
    } catch {}
  },
};

const cookieWatcher = {
  observe(subject) {
    if (locked || !vaultId()) return;
    try {
      const change = subject.QueryInterface(Ci.nsICookieNotification);
      const attrs = change.cookie?.originAttributes ?? change.batchDeletedCookies?.queryElementAt?.(0, Ci.nsICookie)?.originAttributes;
      if (attrs && attrs.userContextId !== vaultId()) return;
    } catch {}
    LimaVault.saveSoon();
  },
};

function paintTab(tab, id) {
  const sealed = !!id && locked && contextOf(tab) === id;
  tab.toggleAttribute("lima-vault-locked", sealed);
}

/** The lock card over a locked vault tab's page. */
function lockCard(win) {
  const doc = win.document;
  const make = (tag, props = {}, ...children) => {
    const node = doc.createElementNS(HTML, tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "text") node.textContent = value;
      else if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  };
  const message = make("p", { class: "lima-vault-message", role: "status", "aria-live": "polite" });
  const button = make("button", { type: "button", class: "lima-vault-unlock", onclick: async () => {
    button.disabled = true;
    message.textContent = "";
    const opened = await LimaVault.unlock(win).catch(error => { message.textContent = error?.message ?? "Lima couldn't open the vault."; return false; });
    if (!opened && !message.textContent) message.textContent = "The vault stayed locked.";
    button.disabled = false;
  } }, "Unlock with Touch ID");
  return make("div", { class: "lima-vault-lock", role: "dialog", "aria-labelledby": "lima-vault-lock-title" },
    make("div", { class: "lima-vault-card" },
      make("img", { class: "lima-vault-mark", src: "resource://lima-ui/marks/lima-mark.svg", alt: "" }),
      make("h2", { id: "lima-vault-lock-title", text: `${vaultName()} is locked` }),
      make("p", { class: "lima-vault-detail", text: "Its sign-ins are sealed until you unlock it." }),
      button, message));
}

function paintWindow(win) {
  const id = vaultId();
  for (const tab of win.gBrowser.tabs) paintTab(tab, id);
  for (const folder of win.document.querySelectorAll("zen-folder[lima-vault]")) folder.removeAttribute("lima-vault");
  if (id) {
    const folder = lazy.LimaContainers.folderFor(win, id);
    folder?.setAttribute("lima-vault", "true");
    folder?.toggleAttribute("lima-vault-locked", locked);
  }
  const selected = win.gBrowser.selectedTab;
  const wanted = id && locked && contextOf(selected) === id;
  const container = wanted && selected.linkedBrowser
    ? win.gBrowser.getBrowserContainer?.(selected.linkedBrowser) ?? selected.linkedBrowser.parentElement : null;
  // A card already in place keeps what it's saying.
  for (const card of win.document.querySelectorAll(".lima-vault-lock")) if (card.parentElement !== container) card.remove();
  if (container && !container.querySelector(":scope > .lima-vault-lock")) container.append(lockCard(win));
}

const paintAll = () => { for (const win of windows()) paintWindow(win); };

function watchIdle() {
  const service = Cc["@mozilla.org/widget/useridleservice;1"]?.getService(Ci.nsIUserIdleService);
  if (!service) return;
  if (idleObserver) {
    try { service.removeIdleObserver(idleObserver, idleObserver.seconds); } catch {}
    idleObserver = null;
  }
  const minutes = Services.prefs.getIntPref(VAULT_PREFS.lockMinutes, 15);
  if (!vaultId() || locked || !LOCK_CHOICES.includes(minutes) || minutes <= 0) return;
  idleObserver = { seconds: minutes * 60, observe(_subject, topic) { if (topic === "idle") LimaVault.lock({ reason: "away" }); } };
  service.addIdleObserver(idleObserver, idleObserver.seconds);
}

function commands() {
  const has = () => !!vaultId();
  return [
    { id: "vault-new", title: "New Vault", description: "A container whose sign-ins are sealed with Touch ID when it locks",
      icon: "lock", group: "Tabs", order: 6.3, aliases: ["vault", "touch id container", "locked container", "private sign ins"],
      available: ctx => !!ctx?.win?.gZenFolders && !ctx.isPrivate && !has(),
      run: ctx => LimaVault.create(ctx.win) },
    { id: "vault-lock", title: "Lock Vault", description: "Seal the vault's sign-ins and unload its tabs",
      icon: "lock", group: "Tabs", order: 6.4, aliases: ["lock vault", "seal vault"],
      available: () => has() && !locked, run: () => LimaVault.lock({ reason: "command" }) },
    { id: "vault-unlock", title: "Unlock Vault", description: "Touch ID to open the vault's tabs and sign-ins",
      icon: "lock", group: "Tabs", order: 6.5, aliases: ["open vault"],
      available: () => has() && locked, run: ctx => LimaVault.unlock(ctx.win) },
  ];
}

export const LimaVault = {
  get locked() { return locked; },
  get id() { return vaultId(); },

  /** At startup, before the session restores: locked, guarded, and any
   * data a crash left behind wiped. */
  start() {
    if (started) return;
    started = true;
    locked = true;
    Services.obs.addObserver(guard, "http-on-modify-request");
    Services.obs.addObserver(cookieWatcher, "cookie-changed");
    Services.obs.addObserver(() => { this.lock({ reason: "sleep" }); }, "sleep_notification");
    Services.prefs.addObserver(VAULT_PREFS.lockMinutes, watchIdle);
    const sss = Cc["@mozilla.org/content/style-sheet-service;1"].getService(Ci.nsIStyleSheetService);
    const sheet = Services.io.newURI("resource://lima/vault.css");
    if (!sss.sheetRegistered(sheet, sss.AUTHOR_SHEET)) sss.loadAndRegisterSheet(sheet, sss.AUTHOR_SHEET);
    const id = vaultId();
    if (id) lazy.LimaContainers.clearData(id).catch?.(error => log(`startup wipe: ${error}`));
    else if (Services.prefs.getIntPref(VAULT_PREFS.container, 0)) this.forget().catch(error => log(`forget: ${error}`));
    Services.obs.addObserver(win => this.install(win), "browser-delayed-startup-finished");
    // Quitting seals it (session cookies stay behind, as on any quit).
    const phase = lazy.AsyncShutdown.appShutdownConfirmed ?? lazy.AsyncShutdown.quitApplicationGranted;
    phase.addBlocker("Lima: seal the vault",
      () => Promise.race([this.lock({ reason: "quit", quitting: true }), new Promise(resolve => lazy.setTimeout(resolve, 8000))]));
  },

  install(win) {
    if (win.limaVault || !win.gBrowser || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    win.limaVault = true;
    const tabs = win.gBrowser.tabContainer;
    // An unloaded tab gets a new browser (and container) as it's selected,
    // so the card is placed again once that's in.
    const repaint = () => { paintWindow(win); lazy.setTimeout(() => paintWindow(win), 50); };
    tabs.addEventListener("TabSelect", repaint);
    tabs.addEventListener("TabBrowserInserted", event => { if (event.target === win.gBrowser.selectedTab) repaint(); });
    tabs.addEventListener("TabOpen", event => paintTab(event.target, vaultId()));
    tabs.addEventListener("TabAttrModified", event => {
      if (event.detail?.changed?.includes?.("usercontextid")) paintTab(event.target, vaultId());
    });
    try { lazy.LimaCommands.registerAll(commands()); } catch (error) { log(`commands: ${error}`); }
    this.installMenu(win);
    lazy.setTimeout(() => paintWindow(win), 0);
  },

  /** Lock Vault / Unlock Vault in the vault folder's menu. */
  installMenu(win) {
    const doc = win.document;
    const popup = doc.getElementById("zenFolderActions");
    if (!popup || doc.getElementById("lima-folder-vault")) return;
    const item = doc.createXULElement("menuitem");
    item.id = "lima-folder-vault";
    item.classList.add("menuitem-iconic", "lima-menuitem");
    item.setAttribute("image", "resource://lima-ui/icons/menu/lock.svg");
    item.hidden = true;
    item.addEventListener("command", () => (locked ? this.unlock(win) : this.lock({ reason: "command" })));
    popup.prepend(item);
    popup.addEventListener("popupshowing", event => {
      if (event.target !== popup) return;
      const folder = lazy.menuFolder(win, popup);
      const id = vaultId();
      item.hidden = !id || !folder || lazy.LimaContainers.containerOfFolder(folder) !== id;
      item.setAttribute("label", locked ? "Unlock Vault" : "Lock Vault");
    });
  },

  /** New Vault: a container, and a key sealed for Touch ID. */
  async create(win) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Private windows don't have a vault.");
    const existing = vaultId();
    if (existing) {
      const folder = lazy.LimaContainers.folderFor(win, existing);
      if (folder) folder.collapsed = false;
      lazy.showToast(win, { title: "You already have a vault", detail: locked ? "Unlock it with Touch ID" : vaultName() });
      return folder;
    }
    const status = await lazy.LimaBridge.request("vault.create");
    const folder = lazy.LimaContainers.create(win, { label: "Vault", rename: false });
    Services.prefs.setIntPref(VAULT_PREFS.container, lazy.LimaContainers.containerOfFolder(folder));
    locked = false;
    watchIdle();
    paintAll();
    const minutes = Services.prefs.getIntPref(VAULT_PREFS.lockMinutes, 15);
    lazy.showToast(win, { title: "Vault made", detail: status?.gate === "biometry"
      ? `Sign in to sites in it. It locks with Touch ID${minutes ? ` after ${minutes} minutes away,` : ""} on sleep and when Lima quits`
      : "Sign in to sites in it. It locks on sleep and when Lima quits, and opens with your Mac's password" });
    return folder;
  },

  /** Seals the vault's cookies soon (while it's unlocked). */
  saveSoon() {
    if (saveTimer) lazy.clearTimeout(saveTimer);
    saveTimer = lazy.setTimeout(() => {
      saveTimer = null;
      this.save().catch(error => log(`save: ${error}`));
    }, SAVE_DELAY_MS);
  },

  async save({ lock = false, dropSession = false } = {}) {
    const id = vaultId();
    if (!id || locked) return null;
    return lazy.LimaBridge.request("vault.save", { payload: { cookies: exportCookies(id, { dropSession }), savedAt: Date.now() }, lock });
  },

  /** Seals and wipes. Resolves true once locked. */
  async lock({ reason = "command", quitting = false } = {}) {
    const id = vaultId();
    if (!id || locked) return locked;
    if (locking) return locking;
    locking = (async () => {
      // A call in the vault stays connected; it locks when the call ends.
      const calls = vaultTabs(id).filter(tab => lazy.callProtection(tab));
      if (!quitting && calls.length) {
        if (reason === "command") {
          const win = calls[0].ownerGlobal;
          lazy.showToast(win, { title: "The vault stays open during your call", detail: "It locks when the call ends" });
        }
        if (retryTimer) lazy.clearTimeout(retryTimer);
        retryTimer = lazy.setTimeout(() => { retryTimer = null; this.lock({ reason }); }, 60000);
        return false;
      }
      if (saveTimer) { lazy.clearTimeout(saveTimer); saveTimer = null; }
      try {
        await this.save({ lock: true, dropSession: quitting });
      } catch (error) {
        log(`seal failed: ${error}`);
        // Never wipe what couldn't be sealed: you'd lose the sign-ins.
        if (!quitting) {
          const win = windows()[0];
          if (win) lazy.showToast(win, { title: "Couldn't lock the vault", detail: "Lima couldn't seal its sign-ins. Try again in a moment", tone: "bad" });
        }
        return false;
      }
      locked = true;
      watchIdle();
      if (!quitting) {
        for (const win of windows()) {
          const gBrowser = win.gBrowser;
          // Off a vault tab first, so its page can be unloaded.
          if (contextOf(gBrowser.selectedTab) === id) {
            const outside = gBrowser.visibleTabs.find(tab => contextOf(tab) !== id && !tab.closing && !tab.hasAttribute("zen-empty-tab"));
            gBrowser.selectedTab = outside ?? gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
          }
          for (const tab of [...gBrowser.tabs].filter(tab => contextOf(tab) === id && !tab.hasAttribute("pending"))) {
            try { gBrowser.discardBrowser(tab, true); } catch (error) { log(`unload: ${error}`); }
          }
        }
      }
      await lazy.LimaContainers.clearData(id);
      paintAll();
      return true;
    })().finally(() => { locking = null; });
    return locking;
  },

  /** Touch ID in Lima's unlock card, then the sealed cookies go back. */
  async unlock(win) {
    const id = vaultId();
    if (!id) return false;
    if (!locked) return true;
    if (unlocking) return unlocking;
    unlocking = (async () => {
      const answer = await lazy.LimaBridge.request("vault.unlock", {
        frame: windowFrame(win), pid: Services.appinfo.processID, detail: `Touch ID to open ${vaultName()}.`,
      });
      if (!answer?.ok) {
        if (answer?.result === "failed") {
          lazy.showToast(win, { title: "The vault can't be opened", detail: answer.message ?? "", tone: "bad",
            actions: [["Reset Vault", () => this.reset(win)], ["Not Now", () => {}]] });
        }
        return false;
      }
      importCookies(id, answer.payload?.cookies);
      locked = false;
      watchIdle();
      paintAll();
      // Open vault tabs load again; unloaded ones load when you pick them.
      for (const tab of vaultTabs(id).filter(tab => !tab.hasAttribute("pending") && tab.linkedPanel)) {
        const url = lazy.tabURL(tab);
        const browser = tab.linkedBrowser;
        if (/^https?:/.test(url) && browser.currentURI?.spec !== url) {
          browser.fixupAndLoadURIString(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
        } else {
          browser.reload();
        }
      }
      return true;
    })().finally(() => { unlocking = null; });
    return unlocking;
  },

  /** Reset Vault: a new key; what the old one sealed is gone. */
  async reset(win) {
    await lazy.LimaBridge.request("vault.reset");
    await lazy.LimaBridge.request("vault.create");
    locked = false;
    watchIdle();
    paintAll();
    if (win) lazy.showToast(win, { title: "Vault reset", detail: "Sign in to its sites again" });
  },

  /** The vault's container was deleted: its key and bundle go too. */
  async forget() {
    Services.prefs.clearUserPref(VAULT_PREFS.container);
    await lazy.LimaBridge.request("vault.reset");
  },
};
