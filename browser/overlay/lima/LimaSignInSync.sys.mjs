/* A linked container's sign-ins (its cookies) and saved passwords, shared
 * with your other Macs. Two switches in Settings → Sync, each off until you
 * turn it on, on each Mac, with Lima's unlock card. LimaSync runs it: what
 * another Mac changed is applied in its pull, and what changed here goes in
 * its publish. Who wins is in ui/sign-in-sync.sys.mjs; the runtime seals and
 * keeps the records (PrivateRecords.swift).
 *
 * Containers stay apart. Only one linked on the Sync Map takes part, and its
 * cookies and logins go only into the container it's linked with: never the
 * main Space, another container, an iPhone's container, the vault, a
 * throwaway container, one that forgets on close, a site you chose to
 * forget, or a private window.
 *
 * Cookies move as ordinary cookies and nothing pretends to be another
 * device: a site that ties a sign-in to one Mac asks you to sign in on this
 * one. Site data (localStorage, IndexedDB), passkeys, certificates and cards
 * stay on their Mac.
 *
 * Signing out is what a site or you do (a cookie deleted), never a cookie
 * that's only missing: one past its time, or a session that ended with Lima.
 *
 * Nothing here logs a name, an address or a value. */

import { CONTAINER_SYNC_PREF, normalizeContainerChoice, PRIVATE_KINDS } from "resource://lima/ui/sync-kinds.sys.mjs";
import { CHANNEL_END, channelOf, cookieFromRecord, cookieID, cookieRecord, cookieVerdict, loginFromRecord, loginRecord, mayBeSignIn, mayRefresh, planLogin,
  planTakeIn, sameCookie } from "resource://lima/ui/sign-in-sync.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaContainerPolicy: "resource://lima/LimaContainerPolicy.sys.mjs",
  LimaContainerRules: "resource://lima/LimaContainerRules.sys.mjs",
  LimaContainers: "resource://lima/LimaContainers.sys.mjs",
  LimaForgetOnClose: "resource://lima/LimaForgetOnClose.sys.mjs",
  LimaSync: "resource://lima/LimaSync.sys.mjs",
  LimaUnlockCard: "resource://lima/LimaUnlockCard.sys.mjs",
  LimaVault: "resource://lima/LimaVault.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  callProtection: "resource://lima/LimaCallProtection.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const log = message => Services.console.logStringMessage(`[lima] shared sign-ins: ${message}`);
const call = (method, params) => lazy.LimaBridge.request(method, params);
/** Pages set cookies in bursts: a change goes this long after the last one… */
const SEND_AFTER_MS = 500;
/** …and never later than this after the first. */
const SEND_WITHIN_MS = 3000;
/** Records per call to the runtime. */
const BATCH = 400;

const CARD_DETAIL = {
  signIns: "Any Mac with your sync code gets your linked containers' sign-ins.",
  passwords: "Any Mac with your sync code gets your linked containers' passwords.",
};

let started = false;
const on = { signIns: false, passwords: false };
/** Changes made here and not sent yet: record id → { container, t, gone }. */
const cookies = new Map();
/** Logins changed here and not sent yet: guid → when. */
const logins = new Map();
/** Each cookie as your other Macs have it (id → value), so a page that only
 * sets the same one again sends nothing. */
const known = new Map();
/** Every shared cookie's id, for when they're all cleared at once. */
const ids = new Set();
/** Each shared login's record ids as last read (guid → ids). */
let loginIDs = new Map();
/** Containers whose whole password list goes at the next publish. */
const wholeLogins = new Set();
const timers = { signIns: null, passwords: null };
const firsts = { signIns: 0, passwords: 0 };
/** While this module changes cookies itself (Gecko tells of each at once). */
let importing = false;
/** Pages you typed in since they loaded: browser → its document's id. */
const typedIn = new WeakMap();
const refreshed = new WeakMap();

function siteOf(host) {
  const bare = String(host).replace(/^\./, "");
  try { return Services.eTLD.getBaseDomainFromHost(bare); } catch { return bare; }
}

let sharingNow = { from: null, map: new Map() };

/** The containers that share, and their channels: Map(userContextId → channel).
 * Worked out again only when what it comes from changed: pages ask often. */
function sharing() {
  let vault = 0;
  try { vault = lazy.LimaVault.id || 0; } catch {}
  const from = [vault, Services.prefs.getStringPref(CONTAINER_SYNC_PREF, "{}"), Services.prefs.getStringPref("lima.containers.settings", "{}")].join("\n");
  if (sharingNow.from !== from) sharingNow = { from, map: findSharing(vault) };
  return sharingNow.map;
}

function findSharing(vault) {
  let choices = {};
  try { choices = JSON.parse(Services.prefs.getStringPref(CONTAINER_SYNC_PREF, "{}")); } catch {}
  const out = new Map(), used = new Set();
  for (const [key, value] of Object.entries(choices)) {
    const id = Number(key), { mode, channel } = normalizeContainerChoice(value);
    // "phone": an iPhone's container shares its pages, never sign-ins.
    if (mode !== "map" || !id || id === vault || used.has(channel) || lazy.LimaContainerPolicy.forgets(id)) continue;
    if (lazy.LimaContainerRules.settings(id)?.throwaway) continue;
    used.add(channel);
    out.set(id, channel);
  }
  return out;
}

const containerOn = channel => [...sharing()].find(([, value]) => value === channel)?.[0] ?? 0;

/** Sites you chose to forget when closed. */
const forgotten = () => new Set(lazy.LimaForgetOnClose.sites());

// MARK: Cookies

const plain = cookie => ({ host: cookie.host, path: cookie.path, name: cookie.name, value: cookie.value, secure: cookie.isSecure, httpOnly: cookie.isHttpOnly,
  session: cookie.isSession, expiry: cookie.expiry, sameSite: cookie.sameSite, schemeMap: cookie.schemeMap, partitioned: !!cookie.isPartitioned,
  originAttributes: cookie.originAttributes, changed: Math.floor(Math.max(cookie.updateTime, cookie.creationTime) / 1000) });

/** A container's cookies as records, by id. */
function cookieRecords(id, channel) {
  const skip = forgotten(), out = new Map();
  for (const cookie of Services.cookies.getCookiesWithOriginAttributes(JSON.stringify({ userContextId: id, privateBrowsingId: 0 }))) {
    if (skip.size && skip.has(siteOf(cookie.host))) continue;
    const record = cookieRecord(channel, plain(cookie));
    if (record) out.set(record.i, record);
  }
  return out;
}

function noteIDs() {
  ids.clear();
  if (on.signIns) for (const [id, channel] of sharing()) for (const key of cookieRecords(id, channel).keys()) ids.add(key);
}

function cookieChanged(subject) {
  if (!on.signIns || importing || Services.startup.shuttingDown) return;
  let note;
  try { note = subject.QueryInterface(Ci.nsICookieNotification); } catch { return; }
  const now = Date.now();
  if (note.action === Ci.nsICookieNotification.ALL_COOKIES_CLEARED) {
    const containers = new Map([...sharing()].map(([id, channel]) => [channel, id]));
    for (const id of ids) {
      const container = containers.get(channelOf(id));
      if (container) cookies.set(id, { container, t: now, gone: true });
    }
    ids.clear();
    return sendSoon("signIns");
  }
  // A batch is Gecko's own tidying (past their time, too many): no sign-out.
  const cookie = note.cookie;
  if (!cookie || note.action === Ci.nsICookieNotification.COOKIES_BATCH_DELETED) return;
  const attributes = cookie.originAttributes;
  if (!attributes.userContextId || attributes.privateBrowsingId) return;
  const channel = sharing().get(attributes.userContextId);
  if (!channel || forgotten().has(siteOf(cookie.host))) return;
  const gone = note.action === Ci.nsICookieNotification.COOKIE_DELETED;
  if (gone && !cookie.isSession && cookie.expiry <= now) return;
  const id = cookieID(channel, cookie);
  if (gone) ids.delete(id);
  else {
    ids.add(id);
    if (!cookies.has(id) && sameCookie(known.get(id), cookieRecord(channel, plain(cookie))?.v)) return;
  }
  cookies.set(id, { container: attributes.userContextId, t: now, gone });
  sendSoon("signIns");
}

function setCookie(container, cookie) {
  importing = true;
  try {
    const answer = Services.cookies.add(cookie.host, cookie.path, cookie.name, cookie.value, cookie.secure, cookie.httpOnly, cookie.session,
      cookie.session ? Date.now() + 86_400_000 : cookie.expiry, { ...cookie.originAttributes, userContextId: container }, cookie.sameSite, cookie.schemeMap, cookie.partitioned);
    return answer?.result === Ci.nsICookieValidation.eOK;
  } catch {
    return false;
  } finally {
    importing = false;
  }
}

function dropCookie(container, id) {
  const [host, path, name, partitionKey, firstPartyDomain] = id.split(CHANNEL_END).slice(1).join(CHANNEL_END).split("\u0001");
  importing = true;
  try {
    Services.cookies.remove(host, name, path, { userContextId: container, ...(partitionKey ? { partitionKey } : {}), ...(firstPartyDomain ? { firstPartyDomain } : {}) });
  } catch {} finally {
    importing = false;
  }
}

/** Takes in cookies other Macs changed. Returns the sites that may be
 * signed in here now, as [container, site]. */
function takeCookies(changes, fresh, had) {
  const skip = forgotten(), signedIn = new Map();
  let failed = 0;
  const put = (container, record) => {
    const cookie = cookieFromRecord(record);
    if (!cookie) return;
    const site = siteOf(cookie.host);
    if (skip.has(site)) return;
    const hadOne = ids.has(record.i);
    if (!setCookie(container, cookie)) { failed++; return; }
    ids.add(record.i);
    known.set(record.i, record.v);
    cookies.delete(record.i);
    if (mayBeSignIn(cookie, hadOne)) signedIn.set(`${container}|${site}`, [container, site]);
  };
  for (const [container, channel] of sharing()) {
    const mine = changes.filter(change => channelOf(change.i) === channel);
    if (fresh.has(channel)) {
      // First meeting: site by site, the later sign-in wins whole.
      const local = [...cookieRecords(container, channel).values()];
      for (const record of local) ids.add(record.i);
      const plan = planTakeIn(local, mine.filter(change => cookieFromRecord(change)), siteOf);
      for (const record of plan.apply) put(container, record);
      for (const record of plan.send) cookies.set(record.i, { container, t: record.t, gone: false });
      continue;
    }
    for (const change of mine) {
      const verdict = cookieVerdict(change, { mine: cookies.get(change.i)?.t ?? 0, had: had.has(change.i) });
      if (verdict === "apply") put(container, change);
      else if (verdict === "remove") {
        dropCookie(container, change.i);
        for (const map of [ids, known, cookies]) map.delete(change.i);
      }
    }
  }
  if (failed) log(`${failed} ${failed === 1 ? "cookie wasn't" : "cookies weren't"} accepted by Gecko`);
  return [...signedIn.values()];
}

async function sendCookies() {
  const now = Date.now(), waiting = new Map(cookies), channels = sharing(), here = new Map();
  const items = [], gone = [];
  for (const [id, entry] of waiting) {
    const channel = channels.get(entry.container);
    // Unlinked, or its site forgotten, since: it stays here.
    if (!channel || channelOf(id) !== channel) continue;
    if (!here.has(entry.container)) here.set(entry.container, cookieRecords(entry.container, channel));
    const record = here.get(entry.container).get(id);
    if (record) { if (!sameCookie(known.get(id), record.v, now)) items.push({ i: id, v: record.v, t: entry.t }); }
    else if (entry.gone) gone.push({ i: id, t: entry.t });
  }
  const sent = await sendAll("signIns", items, gone);
  for (const item of items) known.set(item.i, item.v);
  for (const item of gone) known.delete(item.i);
  for (const [id, entry] of waiting) if (cookies.get(id) === entry) cookies.delete(id);
  return sent;
}

async function sendAll(kind, items, gone) {
  let sent = 0;
  for (let at = 0; at < Math.max(items.length, gone.length); at += BATCH) {
    sent += (await call("sync.publish", { kind, items: items.slice(at, at + BATCH), gone: gone.slice(at, at + BATCH) })).sent ?? 0;
  }
  return sent;
}

// MARK: Saved passwords

/** Whether logins can be read without asking you anything: no Primary
 * Password, or it's already unlocked. Lima waits rather than ask. */
const unlocked = () => { try { return Services.logins.isLoggedIn; } catch { return false; } };

async function readLogins() {
  const tags = await lazy.LimaContainerPolicy.loginTags();
  return (await Services.logins.getAllLogins()).map(login => {
    const meta = login.QueryInterface(Ci.nsILoginMetaInfo);
    return { login, guid: meta.guid, tags: tags[meta.guid] ?? [], origin: login.origin, formActionOrigin: login.formActionOrigin ?? null, httpRealm: login.httpRealm ?? null,
      username: login.username, password: login.password, usernameField: login.usernameField, passwordField: login.passwordField, changed: meta.timePasswordChanged };
  });
}

function loginChanged(subject, _topic, data) {
  if (!on.passwords) return;
  const guids = [];
  const add = login => { try { guids.push(login.QueryInterface(Ci.nsILoginMetaInfo).guid); } catch {} };
  try {
    if (data === "addLogin" || data === "removeLogin") add(subject);
    else if (data === "modifyLogin") add(subject.QueryInterface(Ci.nsIArray).queryElementAt(1, Ci.nsILoginInfo));
    else if (data === "removeAllLogins") for (const guid of loginIDs.keys()) guids.push(guid);
    else return;
  } catch { return; }
  for (const guid of guids) logins.set(guid, Date.now());
  if (guids.length) sendSoon("passwords");
}

async function sendLogins() {
  if (!unlocked()) return 0;
  const waiting = new Map(logins), whole = new Set(wholeLogins), channels = sharing();
  const all = await readLogins();
  const next = new Map(), items = new Map(), present = new Set();
  // The newest last, so it stands for a site and user name saved twice.
  for (const login of all.sort((a, b) => a.changed - b.changed)) {
    for (const container of login.tags) {
      const channel = channels.get(container), record = channel && loginRecord(channel, login);
      if (!record) continue;
      next.set(login.guid, [...next.get(login.guid) ?? [], record.i]);
      present.add(record.i);
      if (waiting.has(login.guid)) items.set(record.i, { ...record, t: waiting.get(login.guid) });
      else if (whole.has(container)) items.set(record.i, record);
    }
  }
  // Removed, or renamed: what a changed login was before.
  const gone = [];
  for (const [guid, t] of waiting) for (const id of loginIDs.get(guid) ?? []) if (!present.has(id) && [...channels.values()].includes(channelOf(id))) gone.push({ i: id, t });
  const sent = await sendAll("passwords", [...items.values()], gone);
  loginIDs = next;
  for (const [guid, t] of waiting) if (logins.get(guid) === t) logins.delete(guid);
  for (const container of whole) wholeLogins.delete(container);
  return sent;
}

async function takeLogins(changes, fresh, had) {
  if (!unlocked()) return;
  let all = await readLogins(), failed = 0;
  for (const [container, channel] of sharing()) {
    if (fresh.has(channel)) wholeLogins.add(container);
    for (const change of changes.filter(item => channelOf(item.i) === channel)) {
      const plan = planLogin(change, all, container, { had: had.has(change.i) });
      try {
        if (plan.action === "add") await addLogin(loginFromRecord(change), container);
        else if (plan.action === "update") await updateLogin(plan.login.login, loginFromRecord(change));
        else if (plan.action === "remove") await Services.logins.removeLoginAsync(plan.login.login);
        else if (plan.action === "send") logins.set(plan.login.guid, Date.now());
        if (plan.action === "remove" || plan.action === "untag") await lazy.LimaContainerPolicy.untagLogin(plan.login.guid, container);
      } catch { failed++; }
    }
    all = await readLogins();
  }
  if (failed) log(`${failed} ${failed === 1 ? "login" : "logins"} couldn't be changed`);
}

async function addLogin(theirs, container) {
  const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
  login.init(theirs.origin, theirs.formActionOrigin, theirs.httpRealm, theirs.username, theirs.password, theirs.usernameField, theirs.passwordField);
  const meta = login.QueryInterface(Ci.nsILoginMetaInfo), now = Date.now();
  meta.guid = Services.uuid.generateUUID().toString();
  meta.timeCreated = now;
  meta.timeLastUsed = now;
  meta.timePasswordChanged = theirs.changed || now;
  meta.timesUsed = 1;
  // This container's only, tagged before it's there: never the tab's in front.
  await lazy.LimaContainerPolicy.tagLogin(meta.guid, container, { only: true });
  try {
    await Services.logins.addLoginAsync(login);
  } catch (error) {
    await lazy.LimaContainerPolicy.untagLogin(meta.guid, container);
    throw error;
  }
}

async function updateLogin(login, theirs) {
  const bag = Cc["@mozilla.org/hash-property-bag;1"].createInstance(Ci.nsIWritablePropertyBag);
  for (const key of ["formActionOrigin", "password", "usernameField", "passwordField"]) bag.setProperty(key, theirs[key]);
  bag.setProperty("timePasswordChanged", theirs.changed);
  lazy.LimaContainerPolicy.leaveTag(login.QueryInterface(Ci.nsILoginMetaInfo).guid);
  await Services.logins.modifyLoginAsync(login, bag);
}

// MARK: A page that was signed out

function keyIn(event) {
  if (!on.signIns || ["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key)) return;
  const browser = event.target?.localName === "browser" ? event.target : null;
  if (browser) typedIn.set(browser, browser.browsingContext?.currentWindowGlobal?.innerWindowId ?? 0);
}

/** Loads pages of `sites` again where nobody would lose or miss anything:
 * behind other tabs, untouched, silent (ui/sign-in-sync.sys.mjs mayRefresh). */
async function refreshPages(sites) {
  let count = 0;
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (win.closed || !win.gBrowser || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) continue;
    for (const tab of [...win.gBrowser.tabs]) {
      const url = String(lazy.tabURL(tab) ?? "");
      if (!/^https?:/.test(url) || !tab.linkedPanel || tab.closing) continue;
      if (!sites.some(([container, site]) => tab.userContextId === container && siteOf(Services.io.newURI(url).host) === site)) continue;
      const state = () => {
        const browser = tab.linkedBrowser, context = browser?.browsingContext;
        return { visible: tab.selected || !!browser?.docShellIsActive, loaded: !!context && !tab.hasAttribute("pending") && !tab.hasAttribute("busy"),
          call: !!lazy.callProtection(tab), media: tab.soundPlaying || tab.hasAttribute("pictureinpicture") || !!context?.mediaController?.isActive,
          touched: typedIn.get(browser) === context?.currentWindowGlobal?.innerWindowId, asks: !!browser?.hasBeforeUnload,
          posted: !!context?.activeSessionHistoryEntry?.postData, last: refreshed.get(tab) ?? 0 };
      };
      if (!mayRefresh({ ...state(), typed: false })) continue;
      const typed = (await lazy.LimaContainers.withInput([tab])).length > 0;
      // Again, since looking for typed text takes a moment.
      if (!tab.isConnected || !mayRefresh({ ...state(), typed })) continue;
      refreshed.set(tab, Date.now());
      tab.linkedBrowser.reload();
      count++;
    }
  }
  return count;
}

// MARK: When

function sendSoon(kind) {
  const now = Date.now();
  firsts[kind] ||= now;
  lazy.clearTimeout(timers[kind]);
  timers[kind] = lazy.setTimeout(() => {
    firsts[kind] = 0;
    lazy.LimaSync.publish(undefined, [kind]).catch(() => log(`${kind} wait for the next sync`));
  }, Math.max(0, Math.min(SEND_AFTER_MS, firsts[kind] + SEND_WITHIN_MS - now)));
}

let restored = null;

export const LimaSignInSync = {
  start() {
    if (started) return;
    started = true;
    // Firefox puts a last session's cookies back as it restores windows:
    // those aren't changes, so nothing listens until it's done.
    this.ready().then(async () => {
      Services.obs.addObserver(cookieChanged, "cookie-changed");
      Services.obs.addObserver(loginChanged, "passwordmgr-storage-changed");
      // The Primary Password was entered: passwords that waited come in.
      Services.obs.addObserver(() => { if (on.passwords) lazy.LimaSync.syncNow().catch(() => {}); }, "passwordmgr-crypto-login");
      this.adopt(await call("sync.status", { quick: true }));
    }).catch(() => {});
  },

  watch(win) { win.addEventListener("keydown", keyIn, true); },

  ready() {
    return restored ??= Promise.all([lazy.SessionStore.promiseAllWindowsRestored, Services.logins.initializationPromise]);
  },

  /** The switches as the runtime has them. */
  adopt(status) {
    const was = { ...on };
    for (const kind of PRIVATE_KINDS) on[kind] = !!status?.paired && !!status.kinds?.[kind];
    if (on.signIns && !was.signIns) noteIDs();
    if (!on.signIns && was.signIns) for (const map of [cookies, known, ids]) map.clear();
    if (!on.passwords && was.passwords) { logins.clear(); loginIDs.clear(); wholeLogins.clear(); }
    for (const kind of PRIVATE_KINDS) if (!on[kind]) { lazy.clearTimeout(timers[kind]); firsts[kind] = 0; }
    return on.signIns || on.passwords;
  },

  /** What a pull takes in: the channels that share, and nothing of
   * passwords while they're locked. */
  async ask(status) {
    if (!this.adopt(status)) return { linked: [] };
    await this.ready();
    const linked = [...sharing().values()];
    if (on.passwords && unlocked() && !loginIDs.size) await this.noteLogins().catch(() => {});
    return { linked, hold: on.passwords && !unlocked() ? ["passwords"] : [] };
  },

  async noteLogins() {
    const channels = sharing();
    for (const login of await readLogins()) {
      const found = login.tags.map(id => channels.get(id)).filter(Boolean).map(channel => loginRecord(channel, login)?.i).filter(Boolean);
      if (found.length) loginIDs.set(login.guid, found);
    }
  },

  /** Applies what `sync.pull` returned ({ changes, fresh, had }). */
  async apply({ changes = [], fresh = [], had = [] }) {
    const of = (list, kind) => new Set(list.filter(item => item.startsWith(`${kind}\u001f`)).map(item => item.slice(kind.length + 1)));
    let applied = 0;
    for (const [kind, take] of [["signIns", takeCookies], ["passwords", takeLogins]]) {
      const mine = changes.filter(change => change.k === kind), channels = of(fresh, kind);
      if (!on[kind] || (!mine.length && !channels.size)) continue;
      const signedIn = await take(mine, channels, of(had, kind));
      applied += mine.length;
      if (signedIn?.length) refreshPages(signedIn).catch(() => log("a page wasn't refreshed"));
    }
    return applied;
  },

  /** Sends what changed here. */
  async publish(kind) {
    if (!on[kind]) return 0;
    if (kind === "signIns") return cookies.size ? sendCookies() : 0;
    return logins.size || wholeLogins.size ? sendLogins() : 0;
  },

  /** A switch in Settings → Sync or the Sync window. On takes you: Lima's
   * unlock card, whose answer the runtime checks. */
  async setShared(win, kind, wanted) {
    if (!PRIVATE_KINDS.includes(kind)) throw new Error("Lima doesn't share that.");
    let proof = {};
    if (wanted) {
      if (!(await call("sync.status", { quick: true })).paired) throw new Error("Turn on sync first.");
      const answer = await lazy.LimaUnlockCard.confirm(win, { purpose: "sharing", detail: CARD_DETAIL[kind] });
      if (answer.result !== "authenticated") return { shared: false, cancelled: true };
      proof = lazy.LimaUnlockCard.ownerProof(answer);
    }
    this.adopt(await call("sync.setKind", { kind, on: !!wanted, ...proof }));
    // Either way, so your other Macs' lists show what this Mac shares now.
    await lazy.LimaSync.syncNow();
    return { shared: on[kind] };
  },

  /** Whether a container's sign-ins reach your other Macs (what its Clear Data says). */
  shares(id) { return on.signIns && sharing().has(id); },

  /** For the tests: counts only, never what's in them. */
  debug() { return { on: { ...on }, waiting: cookies.size + logins.size, containers: [...sharing().keys()] }; },
};
