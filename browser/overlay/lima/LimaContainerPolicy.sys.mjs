/* Per-container settings that act on the network, and passwords per
 * container (LimaContainerRules keeps the settings; this applies them).
 *
 *  - Proxy: a proxy filter (nsIProtocolProxyService) gives every request
 *    from the container its proxy, keyed on the request's userContextId.
 *    SOCKS proxies resolve names on the proxy.
 *  - Secure DNS: each request from the container gets the container's DNS
 *    mode (nsIRequest TRR mode) as it opens, before any lookup.
 *  - Tracking protection, Strict: requests to other sites carry no cookies
 *    and can't set any, and requests Gecko's tracker lists flag are
 *    cancelled. Standard leaves Lima's (Firefox's) protection as it is
 *    everywhere; Gecko's tracking protection itself is one setting for the
 *    whole browser, so it can't be turned off for one container.
 *  - Ad blocking, Strict: on top of uBlock Origin, nothing loads from other
 *    sites at all (first-party only). uBlock Origin's own switches work per
 *    site, not per container, and it can't tell containers apart, so Lima
 *    doesn't pretend to turn it off for one container.
 *  - Forget on Close for a whole container (LimaForgetOnClose asks
 *    `forgets`): closing a site's last tab there clears its data there.
 *  - Passwords: a login you save or use in a container is tagged with it
 *    (the tags live in Lima's encrypted store, never the Keychain). A
 *    sign-in form fills only that container's logins, or untagged ones,
 *    and suggests the others after them, so the wrong account never fills
 *    by itself.
 *
 * Settings are read once per change, not per request. */

import { TRR_MODE, isThirdParty, loginsForContainer, normalizeAllSettings, normalizeLoginTags, tagLogin } from "resource://lima-ui/container-rules.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
});

const SETTINGS_PREF = "lima.containers.settings";
const LOGIN_KEY = "containers.logins";
const log = message => Services.console.logStringMessage(`[lima] container policy: ${message}`);

let started = false;
let settings = {};
let anyNetwork = false;
let tags = null;
let saving = Promise.resolve();
/** Logins another Mac changed: the tab in front has nothing to do with them. */
const fromAnotherMac = new Set();
const proxyService = () => Cc["@mozilla.org/network/protocol-proxy-service;1"].getService(Ci.nsIProtocolProxyService);

function reload() {
  try { settings = normalizeAllSettings(JSON.parse(Services.prefs.getStringPref(SETTINGS_PREF, "{}"))); } catch { settings = {}; }
  anyNetwork = Object.values(settings).some(value => value.proxy || value.dns !== "default" || value.tracking === "strict" || value.adblock === "strict");
}

const contextOf = channel => { try { return channel.loadInfo?.originAttributes?.userContextId ?? 0; } catch { return 0; } };
const baseDomain = uri => { try { return Services.eTLD.getBaseDomain(uri); } catch { return uri?.host ?? ""; } };

/** The site of the page a subresource request belongs to. */
function topSite(info) {
  try {
    const top = BrowsingContext.get(info.browsingContextID)?.top?.currentWindowGlobal?.documentPrincipal;
    if (top?.baseDomain) return top.baseDomain;
  } catch {}
  try { return info.loadingPrincipal?.baseDomain ?? ""; } catch { return ""; }
}

const proxyFilter = {
  QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyChannelFilter"]),
  applyFilter(channel, proxy, callback) {
    const id = contextOf(channel);
    const chosen = id && settings[id]?.proxy;
    if (!chosen) { callback.onProxyFilterResult(proxy); return; }
    const flags = chosen.remoteDNS ? Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST : 0;
    try {
      callback.onProxyFilterResult(proxyService().newProxyInfo(chosen.type, chosen.host, chosen.port, "", "", flags, 30, null));
    } catch (error) {
      log(`proxy: ${error}`);
      callback.onProxyFilterResult(proxy);
    }
  },
};

const network = {
  observe(subject, topic) {
    if (!anyNetwork) return;
    let channel;
    try { channel = subject.QueryInterface(Ci.nsIHttpChannel); } catch { return; }
    const id = contextOf(channel);
    const chosen = id && settings[id];
    if (!chosen) return;
    if (topic === "http-on-opening-request") {
      const mode = TRR_MODE[chosen.dns];
      if (mode != null) { try { channel.setTRRMode(mode); } catch (error) { log(`dns: ${error}`); } }
      return;
    }
    const info = channel.loadInfo;
    const page = info?.externalContentPolicyType === Ci.nsIContentPolicy.TYPE_DOCUMENT;
    if (page || (chosen.tracking !== "strict" && chosen.adblock !== "strict")) return;
    const third = isThirdParty(topSite(info), baseDomain(channel.URI));
    if (!third) return;
    if (topic === "http-on-modify-request") {
      if (chosen.adblock === "strict") { channel.cancel(Cr.NS_ERROR_BLOCKED_BY_POLICY ?? Cr.NS_BINDING_ABORTED); return; }
      let tracker = false;
      try { tracker = channel.QueryInterface(Ci.nsIClassifiedChannel).isThirdPartyTrackingResource(); } catch {}
      if (tracker) { channel.cancel(Cr.NS_ERROR_TRACKING_URI ?? Cr.NS_BINDING_ABORTED); return; }
      try { channel.setRequestHeader("Cookie", "", false); } catch {}
    } else if (topic === "http-on-examine-response" || topic === "http-on-examine-cached-response") {
      try { channel.setResponseHeader("Set-Cookie", "", false); } catch {}
    }
  },
};

// MARK: Passwords

async function loadTags() {
  if (tags) return tags;
  try { tags = normalizeLoginTags(JSON.parse(await lazy.LimaBridge.request("pages.pref", { key: LOGIN_KEY }) || "{}")); } catch { tags = {}; }
  return tags;
}

function saveTags() {
  const value = JSON.stringify(tags ?? {});
  saving = saving.then(() => lazy.LimaBridge.request("pages.setPref", { key: LOGIN_KEY, value })).catch(error => log(`logins: ${error}`));
  return saving;
}

/** The container of the tab where a login for `origin` was just saved or used. */
function containerForOrigin(origin) {
  let host = "";
  try { host = Services.io.newURI(origin).hostPort; } catch { return null; }
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const tab = win?.gBrowser?.selectedTab;
  if (!tab || win.closed) return null;
  try { if (tab.linkedBrowser.currentURI.hostPort !== host) return null; } catch { return null; }
  if (win.document.documentElement.getAttribute("windowtype") !== "navigator:browser") return null;
  if (ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs").PrivateBrowsingUtils.isWindowPrivate(win)) return null;
  return Number(tab.getAttribute("usercontextid")) || 0;
}

const loginWatcher = {
  observe(subject, topic, data) {
    if (data !== "addLogin" && data !== "modifyLogin") return;
    let login = subject;
    if (data === "modifyLogin") {
      try { login = subject.QueryInterface(Ci.nsIArray).queryElementAt(1, Ci.nsILoginInfo); } catch { login = null; }
    }
    let guid = null, origin = null;
    try { guid = login.QueryInterface(Ci.nsILoginMetaInfo).guid; origin = login.QueryInterface(Ci.nsILoginInfo).origin; } catch { return; }
    if (fromAnotherMac.delete(guid)) return;
    const id = containerForOrigin(origin);
    if (guid == null || id == null) return;
    loadTags().then(() => {
      if (tags[guid]?.includes(id)) return null;
      tags = tagLogin(tags, guid, id);
      return saveTags();
    }).catch(error => log(`tag: ${error}`));
  },
};

function patchLogins() {
  let LoginManagerParent;
  try { ({ LoginManagerParent } = ChromeUtils.importESModule("resource://gre/modules/LoginManagerParent.sys.mjs")); } catch (error) { log(`logins: ${error}`); return; }
  const proto = LoginManagerParent?.prototype;
  if (!proto || proto.limaContainers) return;
  proto.limaContainers = true;
  const container = actor => { try { return actor.browsingContext?.originAttributes?.userContextId ?? 0; } catch { return 0; } };
  const send = proto.sendLoginDataToChild;
  proto.sendLoginDataToChild = async function (...args) {
    const result = await send.apply(this, args);
    if (!result?.logins?.length) return result;
    const known = await loadTags();
    if (!Object.keys(known).length) return result;
    return { ...result, logins: loginsForContainer(result.logins, known, container(this)).fill };
  };
  const search = proto.doAutocompleteSearch;
  proto.doAutocompleteSearch = async function (...args) {
    const result = await search.apply(this, args);
    if (!result?.logins?.length) return result;
    const known = await loadTags();
    if (!Object.keys(known).length) return result;
    return { ...result, logins: loginsForContainer(result.logins, known, container(this)).suggest };
  };
}

export const LimaContainerPolicy = {
  start() {
    if (started) return;
    started = true;
    reload();
    Services.prefs.addObserver(SETTINGS_PREF, reload);
    try { proxyService().registerChannelFilter(proxyFilter, 0); } catch (error) { log(`proxy filter: ${error}`); }
    for (const topic of ["http-on-opening-request", "http-on-modify-request", "http-on-examine-response", "http-on-examine-cached-response"]) {
      Services.obs.addObserver(network, topic);
    }
    Services.obs.addObserver(loginWatcher, "passwordmgr-storage-changed");
    patchLogins();
  },

  /** Whether closing a site's last tab in container `id` forgets it there. */
  forgets(id) {
    if (!id) return false;
    if (!started) reload();
    return !!settings[id]?.forget;
  },

  /** Login tags (tests and Settings): { guid: [container ids] }. */
  async loginTags() { return { ...await loadTags() }; },
  /** `only`: a login LimaSignInSync is about to add, for this container alone. */
  async tagLogin(guid, id, { only = false } = {}) {
    await loadTags();
    if (only) fromAnotherMac.add(guid);
    tags = tagLogin(tags, guid, id);
    await saveTags();
    return tags[guid];
  },
  /** The next change to this login is another Mac's (LimaSignInSync). */
  leaveTag(guid) { fromAnotherMac.add(guid); },
  async untagLogin(guid, id) {
    await loadTags();
    fromAnotherMac.delete(guid);
    const left = (tags[guid] ?? []).filter(item => item !== id);
    if (left.length) tags[guid] = left; else delete tags[guid];
    await saveTags();
  },
  /** How the logins for a form in container `id` are offered. */
  async loginsFor(logins, id) { return loginsForContainer(logins, await loadTags(), id); },
};
