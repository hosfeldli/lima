/* What containers do for you beyond keeping sign-ins apart (round 8):
 *
 *  - Site rules: "Always open github.com in Work" for a site, its
 *    subdomains or a path. Links, typed addresses, Lima Search and links
 *    from other apps that load a ruled page in another container are
 *    stopped before they reach the network and reopened in the rule's
 *    container (a fresh tab that only existed for the load closes). GET
 *    page loads only, never a tab in a call or Glance, and a chain of
 *    routes stops after three in ten seconds, so nothing loops.
 *  - Links from an app you chose (Mini Lima's per-app rules, the container
 *    half kept here) open in its container.
 *  - Learned suggestions: with on-device learning on, a page you usually
 *    file into a container shows a small "Work?" chip. The same chip asks
 *    "Glance?", "Mini Lima?" or "Cooking?" when you usually read a site
 *    there (LimaRouting). Nothing moves until you click it.
 *  - The account chip (name, colour, optional label) in Lima Search and the
 *    site panel, an optional toolbar tint, ⌃1–⌃5 and "New Tab in Work",
 *    throwaway containers, per-container settings, storage per container
 *    and the setup as a file for sync (exportSetup / importSetup; see
 *    docs/architecture/containers.md).
 *
 * Everything reacts to a load, a key or a menu; nothing runs in the
 * background. Private windows have no containers and are never routed. */

import {
  THROWAWAY_NAME, chipText, ctrlDigit, exportSetup, importPlan, matchRule, normalizeAllSettings, normalizeAppRules, normalizeRules,
  normalizeSettings, parseProxy, parseRuleInput, removeRule, routeFor, ruleLabel, rulePlacesFor, storageBySite, suggestionFor, upsertRule,
} from "resource://lima-ui/container-rules.sys.mjs";
import { containerColor } from "resource://lima-ui/containers.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaContainers: "resource://lima/LimaContainers.sys.mjs",
  LimaContainerPolicy: "resource://lima/LimaContainerPolicy.sys.mjs",
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  LimaRouting: "resource://lima/LimaRouting.sys.mjs",
  LimaSitePanel: "resource://lima/LimaSitePanel.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  callProtection: "resource://lima/LimaCallProtection.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

export const RULE_PREFS = {
  /** Site rules: [{ host, kind, path, container }]. */
  rules: "lima.containers.rules",
  /** Source apps whose links open in a container: { bundleId: { name, container } }. */
  apps: "lima.containers.appRules",
  /** Each container's settings: { id: { label, tint, throwaway, adblock, tracking, forget, dns, proxy, key } }. */
  settings: "lima.containers.settings",
  /** Sites you said "Not for this site" to, for the learned chip. */
  dismissed: "lima.containers.suggestDismissed",
};
const MAP_PREF = "lima.containers";
const VAULT_PREF = "lima.vault.container";
/** Encrypted (pages.setPref): Read Later pages' containers, { url: id }. */
const READ_LATER_KEY = "containers.readLater";
const CHIP = "lima-container-suggest";
const SECTION = "lima-site-container";
const HTML = "http://www.w3.org/1999/xhtml";
const system = () => Services.scriptSecurityManager.getSystemPrincipal();
const log = message => Services.console.logStringMessage(`[lima] container rules: ${message}`);
const json = (pref, fallback) => { try { return JSON.parse(Services.prefs.getStringPref(pref, "")) ?? fallback; } catch { return fallback; } };
const contextOf = tab => Number(tab?.getAttribute?.("usercontextid")) || 0;
const isPrivate = win => !win || lazy.PrivateBrowsingUtils.isWindowPrivate(win);
const windows = () => [...Services.wm.getEnumerator("navigator:browser")].filter(win => !win.closed && win.gBrowser && !isPrivate(win));
const identity = id => { try { return id ? lazy.ContextualIdentityService.getPublicIdentityFromId(id) ?? null : null; } catch { return null; } };
const vaultId = () => Services.prefs.getIntPref(VAULT_PREF, 0);
const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
const siteOf = host => { try { return Services.eTLD.getBaseDomainFromHost(host); } catch { return host; } };
const FRESH_PAGES = new Set(["about:blank", "about:newtab", "about:home", "about:lima?view=mini"]);

let started = false;
/** Links from other apps on their way in: [{ url, at }] (Firefox marks
 * most such loads itself; this covers the ones it doesn't). */
let arriving = [];
/** A browser whose next load of this address goes where it is (decided). */
const decided = new WeakMap();
/** Rule toasts said once per session. */
const announced = new Set();
let readLater = null;

export const LimaContainerRules = {
  // MARK: Saved rules and settings

  rules() { return normalizeRules(json(RULE_PREFS.rules, [])); },
  setRules(list) {
    Services.prefs.setStringPref(RULE_PREFS.rules, JSON.stringify(normalizeRules(list)));
  },
  /** "Always open <place> in <container>"; `place` is text or { host, kind, path }. */
  addRule(place, container, kind = null) {
    const parsed = typeof place === "string" ? parseRuleInput(place, kind) : parseRuleInput(place?.kind === "path" ? `${place.host}${place.path}` : place?.host, place?.kind ?? kind);
    if (!parsed) throw new Error("Type a site like github.com, *.github.com or github.com/team.");
    if (!identity(Number(container))) throw new Error("Choose a container.");
    const rule = { ...parsed, container: Number(container) };
    this.setRules(upsertRule(this.rules(), rule));
    return rule;
  },
  removeRule(rule) { this.setRules(removeRule(this.rules(), rule)); },
  ruleFor(url) { return matchRule(this.rules(), url); },

  appRules() { return normalizeAppRules(json(RULE_PREFS.apps, {})); },
  /** Links from `bundleId` open in `container` (0 or null: anywhere). */
  setAppRule(bundleId, name, container) {
    const rules = this.appRules();
    if (Number(container) > 0) rules[String(bundleId).slice(0, 200)] = { name: String(name ?? bundleId).slice(0, 80), container: Number(container) };
    else delete rules[bundleId];
    Services.prefs.setStringPref(RULE_PREFS.apps, JSON.stringify(rules));
    return rules;
  },
  /** The routing hook Mini Lima and external links use: the container for
   * links from this app, or 0. */
  containerForApp(bundleId) {
    const id = bundleId ? this.appRules()[bundleId]?.container ?? 0 : 0;
    return identity(id) ? id : 0;
  },

  allSettings() { return normalizeAllSettings(json(RULE_PREFS.settings, {})); },
  settings(id) { return normalizeSettings(this.allSettings()[id]); },
  updateSettings(id, patch) {
    if (!identity(Number(id))) throw new Error("That container is gone.");
    if (typeof patch?.proxy === "string" && patch.proxy.trim() && !parseProxy(patch.proxy)) {
      throw new Error("Type a proxy like socks5://127.0.0.1:9050 or http://proxy.example:8080.");
    }
    const all = this.allSettings();
    const next = normalizeSettings({ ...all[id], ...patch });
    if (!next.key) next.key = Services.uuid.generateUUID().toString().slice(1, 13);
    all[id] = next;
    Services.prefs.setStringPref(RULE_PREFS.settings, JSON.stringify(all));
    return next;
  },
  forgetSettings(id) {
    const all = this.allSettings();
    delete all[id];
    Services.prefs.setStringPref(RULE_PREFS.settings, JSON.stringify(all));
    this.setRules(this.rules().filter(rule => rule.container !== id));
    const apps = this.appRules();
    for (const [bundleId, rule] of Object.entries(apps)) if (rule.container === id) delete apps[bundleId];
    Services.prefs.setStringPref(RULE_PREFS.apps, JSON.stringify(apps));
  },

  /** Every container Lima made (any space): [{ id, name, color, vault, settings }]. */
  containers() {
    const ids = [...new Set(Object.values(json(MAP_PREF, {})).map(Number))].filter(id => Number.isInteger(id) && id > 0);
    return ids.flatMap(id => {
      const found = identity(id);
      return found ? [{ id, name: found.name, color: containerColor(found.color), vault: id === vaultId(), settings: this.settings(id) }] : [];
    });
  },

  /** What the account chip shows for a tab: { id, name, label, color, text } or null. */
  describeTab(tab) {
    const id = contextOf(tab);
    const found = identity(id);
    if (!found) return null;
    const { label } = this.settings(id);
    return { id, name: found.name, label, color: containerColor(found.color), text: chipText({ name: found.name, label }), vault: id === vaultId() };
  },

  // MARK: Routing

  start() {
    if (started) return;
    started = true;
    Services.obs.addObserver(this, "http-on-modify-request");
    try { lazy.LimaContainerPolicy.start(); } catch (error) { log(`policy: ${error}`); }
  },

  /** Asks the runtime which app a link came from; a test can stand in. */
  async sourceApp() {
    return lazy.LimaBridge.request("system.previousApp").catch(() => null);
  },

  observe(subject, topic) {
    if (topic !== "http-on-modify-request") return;
    let channel;
    try { channel = subject.QueryInterface(Ci.nsIHttpChannel); } catch { return; }
    const info = channel.loadInfo;
    if (!info || info.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT) return;
    const rules = this.rules();
    arriving = arriving.filter(item => Date.now() - item.at < 5000);
    const url = channel.URI?.spec ?? "";
    const pending = arriving.findIndex(item => item.url === url);
    if (pending >= 0) arriving.splice(pending, 1);
    const external = !!info.loadTriggeredFromExternal || pending >= 0;
    const apps = external ? this.appRules() : {};
    if (!rules.length && !Object.keys(apps).length) return;
    let browser = null, win = null;
    try {
      const top = (info.browsingContext ?? BrowsingContext.get(info.browsingContextID))?.top;
      browser = top?.embedderElement ?? null;
      win = top?.topChromeWindow ?? browser?.ownerDocument?.defaultView ?? null;
    } catch {}
    const tab = win?.gBrowser?.getTabForBrowser?.(browser);
    if (!tab || isPrivate(win) || info.originAttributes?.privateBrowsingId) return;
    if (decided.get(browser) === url) { decided.delete(browser); return; }
    const load = { url, method: channel.requestMethod, from: info.originAttributes?.userContextId ?? contextOf(tab),
      glance: tab.hasAttribute("zen-glance-tab"), inCall: !!lazy.callProtection(tab), privateWindow: false, chain: tab.limaRouteChain ?? null };
    const decision = routeFor(load, rules);
    if (decision) {
      channel.cancel(Cr.NS_BINDING_ABORTED);
      Services.tm.dispatchToMainThread(() => this.route(win, tab, url, decision));
      return;
    }
    // A link from another app with no site rule: the app's rule decides,
    // after a quick look at which app it was.
    if (external && Object.keys(apps).length && !matchRule(rules, url) && !load.glance && !load.inCall && String(load.method).toUpperCase() === "GET") {
      channel.cancel(Cr.NS_BINDING_ABORTED);
      this.sourceApp().then(app => {
        const container = this.containerForApp(app?.bundleId);
        const next = routeFor({ ...load, appContainer: container }, []);
        if (next) return this.route(win, tab, url, next);
        // Where it was going after all.
        if (!browser.isConnected) return null;
        decided.set(browser, url);
        browser.fixupAndLoadURIString(url, { triggeringPrincipal: system(), loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_FROM_EXTERNAL });
        return null;
      }).catch(error => log(`app route: ${error}`));
    }
  },

  /** Reopens `url` in the decision's container, beside the tab it was
   * loading in; a tab that existed only for this load closes. */
  route(win, tab, url, { container, by, rule = null, chain = null }) {
    if (win.closed || !identity(container)) return null;
    const browser = tab.linkedBrowser;
    const current = browser?.currentURI?.spec ?? "about:blank";
    const fresh = tab.isConnected && !tab.closing && !browser?.canGoBack && (FRESH_PAGES.has(current) || current === url);
    const selected = tab.selected;
    let opened;
    if (win.limaMini) {
      opened = win.gBrowser.addTab(url, { triggeringPrincipal: system(), userContextId: container, skipAnimation: true });
      try { win.gBrowser.moveTabAfter(opened, tab); } catch {}
      if (selected) win.gBrowser.selectedTab = opened;
    } else {
      opened = lazy.LimaContainers.openURL(win, url, container, { background: !selected });
    }
    if (opened) opened.limaRouteChain = chain;
    if (fresh && tab.isConnected && !tab.closing) win.gBrowser.removeTab(tab, { animate: false });
    const name = identity(container)?.name ?? "the container";
    const key = rule ? `${rule.kind}:${rule.host}${rule.path}` : `app:${container}`;
    if (!announced.has(key)) {
      announced.add(key);
      lazy.showToast(win, { title: `Opened in ${name}`, detail: by === "site" && rule ? `Your rule for ${ruleLabel(rule)}` : "Links from this app open there",
        actions: [["Edit Rules", () => this.openSettings(win)]] });
    }
    return opened;
  },

  /** Notes links from other apps as they arrive, outside Mini Lima's own
   * handler, so their loads count as external. */
  watchExternal(win) {
    const original = win.browserDOMWindow;
    if (!original || original.limaContainerWrapped) return;
    const wrapper = { limaContainerWrapped: true, QueryInterface: ChromeUtils.generateQI(["nsIBrowserDOMWindow"]) };
    const seen = new Set(["QueryInterface", "openURI", "constructor"]);
    for (let proto = original; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (seen.has(name) || name.startsWith("_")) continue;
        seen.add(name);
        const descriptor = Object.getOwnPropertyDescriptor(proto, name);
        if (typeof descriptor.value === "function") wrapper[name] = (...args) => original[name](...args);
        else Object.defineProperty(wrapper, name, { get: () => original[name], enumerable: true });
      }
    }
    wrapper.openURI = (uri, ...rest) => {
      const flags = rest[2];
      if (uri && flags & Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL) arriving.push({ url: uri.spec, at: Date.now() });
      return original.openURI(uri, ...rest);
    };
    win.browserDOMWindow = wrapper;
  },

  openSettings(win) {
    const url = "about:lima?view=integrations&section=browsing";
    win.openTrustedLinkIn(url, "tab");
  },

  // MARK: Teaching and the learned chip

  /** You opened a page in a container by hand: teaches the placement model
   * (only when on-device learning is on). */
  taught(win, tab, id) {
    try {
      const folder = lazy.LimaContainers.folderFor(win, id);
      if (folder && tab) lazy.LimaLearning.filed(win, [tab], folder);
    } catch (error) { log(`teach: ${error}`); }
  },

  /** The chip for the page in front, when Lima learned it belongs in a
   * container and no rule says so already; otherwise where you usually
   * read its site (Glance, Mini Lima or a folder, LimaRouting). */
  async suggest(win) {
    const chip = win.document.getElementById(CHIP);
    if (!chip) return null;
    const tab = win.gBrowser.selectedTab;
    const url = lazy.tabURL(tab) ?? "";
    chip.hidden = true;
    chip.limaSuggestion = null;
    chip.removeAttribute("lima-route");
    if (!/^https?:/.test(url) || !lazy.LimaLearning.enabled() || tab.hasAttribute("zen-glance-tab")) return null;
    const container = await this.containerOffer(win, chip, tab, url);
    if (container || win.gBrowser.selectedTab !== tab || (lazy.tabURL(tab) ?? "") !== url) return container;
    const route = await lazy.LimaRouting.offer(win, tab).catch(error => { log(`route: ${error}`); return null; });
    if (!route || win.gBrowser.selectedTab !== tab || (lazy.tabURL(tab) ?? "") !== url) return null;
    chip.limaSuggestion = { ...route, url, tab, route: true };
    chip.setAttribute("lima-route", route.kind);
    chip.removeAttribute("lima-container-color");
    chip.querySelector("label").setAttribute("value", route.text);
    chip.setAttribute("tooltiptext", route.why);
    chip.setAttribute("aria-label", `${route.text.replace(/\?$/, "")}? ${route.why}`);
    chip.hidden = false;
    return route;
  },

  async containerOffer(win, chip, tab, url) {
    const list = lazy.LimaContainers.list(win);
    if (!list.length) return null;
    const placements = await lazy.LimaLearning.placements(win, [{ id: "page", url, title: tab.label ?? "" }], list.map(item => ({ id: item.folder.id, label: item.name })));
    if (win.gBrowser.selectedTab !== tab || (lazy.tabURL(tab) ?? "") !== url) return null;
    const placed = placements?.page;
    const target = placed && list.find(item => item.folder.id === placed.folder);
    const offer = suggestionFor({ url, from: contextOf(tab), placement: target ? { container: target.id, confidence: placed.confidence } : null,
      rules: this.rules(), dismissed: json(RULE_PREFS.dismissed, []), minConfidence: 0 });
    if (!offer) return null;
    chip.limaSuggestion = { ...offer, url, tab };
    chip.setAttribute("lima-container-color", target.color);
    chip.querySelector("label").setAttribute("value", `${target.name}?`);
    chip.setAttribute("tooltiptext", `You usually open ${offer.host} in ${target.name}`);
    chip.setAttribute("aria-label", `Open in ${target.name}? You usually open ${offer.host} there`);
    chip.hidden = false;
    return offer;
  },

  installChip(win) {
    const doc = win.document;
    const host = doc.getElementById("page-action-buttons");
    if (!host || doc.getElementById(CHIP)) return;
    const chip = doc.createXULElement("hbox");
    chip.id = CHIP;
    chip.className = "urlbar-page-action";
    chip.setAttribute("role", "button");
    chip.setAttribute("tabindex", "0");
    chip.setAttribute("aria-haspopup", "menu");
    chip.hidden = true;
    const dot = doc.createXULElement("image");
    dot.className = "urlbar-icon lima-container-dot";
    const label = doc.createXULElement("label");
    label.className = "lima-container-chip-label";
    chip.append(dot, label);
    const menu = doc.createXULElement("menupopup");
    menu.id = `${CHIP}-menu`;
    (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(menu);
    const open = event => {
      event.preventDefault();
      event.stopPropagation();
      const offer = chip.limaSuggestion;
      if (!offer) return;
      const item = (text, run) => {
        const node = doc.createXULElement("menuitem");
        node.setAttribute("label", text);
        node.addEventListener("command", () => { try { Promise.resolve(run()).catch(error => log(error)); } catch (error) { log(error); } });
        return node;
      };
      if (offer.route) {
        // Where you usually read this site: a suggestion, nothing more.
        menu.replaceChildren(
          item(offer.kind === "folder" ? `Move to ${offer.name}` : `Open in ${offer.name}`, () => { chip.hidden = true; return lazy.LimaRouting.accept(win, offer, offer.tab); }),
          doc.createXULElement("menuseparator"),
          item("Not for This Site", () => { lazy.LimaRouting.dismiss(offer.host); chip.hidden = true; }));
        menu.openPopup(chip, "bottomright topright", 0, 4, false, false);
        return;
      }
      const name = identity(offer.container)?.name ?? "the container";
      menu.replaceChildren(
        item(`Open in ${name}`, () => this.acceptSuggestion(win, offer)),
        item(`Always Open ${offer.host} in ${name}`, () => { this.addRule(offer.host, offer.container, "site"); this.acceptSuggestion(win, offer); }),
        doc.createXULElement("menuseparator"),
        item("Not for This Site", () => {
          const list = new Set(json(RULE_PREFS.dismissed, []));
          list.add(offer.host);
          Services.prefs.setStringPref(RULE_PREFS.dismissed, JSON.stringify([...list].slice(-200)));
          chip.hidden = true;
        }));
      menu.openPopup(chip, "bottomright topright", 0, 4, false, false);
    };
    chip.addEventListener("click", event => { if (event.button === 0) open(event); });
    chip.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") open(event); });
    host.prepend(chip);
    let timer = null;
    const later = () => {
      win.clearTimeout(timer);
      chip.hidden = true;
      timer = win.setTimeout(() => this.suggest(win).catch(error => log(`suggest: ${error}`)), 400);
    };
    const listener = { onLocationChange(browser, progress) { if (progress?.isTopLevel && browser === win.gBrowser.selectedBrowser) later(); } };
    win.gBrowser.addTabsProgressListener(listener);
    win.gBrowser.tabContainer.addEventListener("TabSelect", later);
    win.addEventListener("unload", () => win.gBrowser.removeTabsProgressListener(listener), { once: true });
  },

  /** The chip's click: the page opens in the container, the original stays
   * where it was with its history, and Undo closes the copy. */
  acceptSuggestion(win, offer) {
    const chip = win.document.getElementById(CHIP);
    if (chip) chip.hidden = true;
    const tab = offer.tab?.isConnected ? offer.tab : null;
    const { opened, undo } = tab ? lazy.LimaContainers.reopen(win, [tab], offer.container,
      { copy: false, folder: lazy.LimaContainers.folderFor(win, offer.container) }) : { opened: 0, undo: null };
    if (!opened) lazy.LimaContainers.openURL(win, offer.url, offer.container);
    const name = identity(offer.container)?.name ?? "the container";
    lazy.showToast(win, { title: `Reopened in ${name}`, detail: `Same address, with ${name}'s sign-ins`, undo });
  },

  // MARK: The account chip in the site panel

  /** The container line in the site panel (LimaSitePanel paints it into `node`). */
  paintPanel(win, node = null) {
    const doc = win.document;
    node ??= doc.getElementById(SECTION) ?? lazy.LimaSitePanel.sectionFor(win, SECTION);
    if (!node) return;
    const panel = { hidePopup: () => lazy.LimaSitePanel.close(win) };
    const tab = win.gBrowser.selectedTab;
    const url = lazy.tabURL(tab) ?? "";
    const list = this.containers().filter(item => !item.settings.throwaway);
    node.hidden = !/^https?:/.test(url) || (!list.length && !contextOf(tab));
    if (node.hidden) return;
    const html = (tag, attrs = {}, ...children) => {
      const el = doc.createElementNS(HTML, tag);
      for (const [key, value] of Object.entries(attrs)) {
        if (key === "text") el.textContent = value;
        else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
        else if (value !== null && value !== false) el.setAttribute(key, value === true ? "" : value);
      }
      el.append(...children.filter(Boolean));
      return el;
    };
    const about = this.describeTab(tab);
    const host = hostOf(url);
    const rule = this.ruleFor(url);
    const places = rulePlacesFor(url, siteOf(host));
    const choice = html("select", { class: "lima-container-rule", "aria-label": `Always open ${host} in` },
      html("option", { value: "", text: "Wherever you open it" }),
      ...list.map(item => html("option", { value: String(item.id), text: item.name })));
    choice.value = rule && rule.kind !== "path" ? String(rule.container) : "";
    const scope = html("select", { class: "lima-container-rule-scope", "aria-label": "Which pages" },
      ...places.map((place, index) => html("option", { value: String(index), text: ruleLabel(place) })));
    if (rule?.kind === "subdomains") scope.value = String(Math.max(0, places.findIndex(place => place.kind === "subdomains" && place.host === rule.host)));
    const save = () => {
      const place = places[Number(scope.value) || 0];
      for (const old of places) this.removeRule({ ...old, container: 0 });
      if (choice.value) this.addRule(place, Number(choice.value));
    };
    choice.addEventListener("change", save);
    scope.addEventListener("change", () => { if (choice.value) save(); });
    // The panel's header carries the container's chip; this clears the
    // site in that container only, with Undo for its cookies.
    const clear = about ? html("button", { class: "lima-container-clear lima-sp-pill", type: "button", text: `Clear ${siteOf(host)} in ${about.name}`,
      title: `Signs you out of ${siteOf(host)} in ${about.name} only; Undo puts its cookies back`,
      onclick: () => {
        panel.hidePopup();
        lazy.LimaSitePanel.clearSiteData(win, tab).catch(error => lazy.showToast(win, { title: "Couldn't clear this site", detail: String(error?.message ?? error), tone: "bad" }));
      } }) : null;
    node.replaceChildren(html("h3", { class: "lima-sp-heading", id: `${SECTION}-title`, text: about ? `Container · ${about.name}` : "Container" }),
      html("div", { class: "lima-container-panel" },
        html("label", { class: "lima-container-panel-row" }, html("span", { text: "Always open" }), scope, html("span", { text: "in" }), choice),
        clear));
    node.setAttribute("aria-labelledby", `${SECTION}-title`);
  },

  // MARK: Storage per container

  /** What each container stores, by site: { containers: [{ id, name, color,
   * sites: [{ site, bytes, cookies }] }] }, the vault and No Container too. */
  async storage() {
    const usage = await new Promise(resolve => {
      try {
        Services.qms.getUsage(request => {
          try { resolve([...(request.result ?? [])].map(item => ({ origin: item.origin, usage: item.usage }))); } catch { resolve([]); }
        });
      } catch { resolve([]); }
    });
    const cookies = [];
    try {
      for (const cookie of Services.cookies.cookies) {
        cookies.push({ host: cookie.host, userContextId: cookie.originAttributes?.userContextId ?? 0, privateBrowsingId: cookie.originAttributes?.privateBrowsingId ?? 0 });
      }
    } catch {}
    const by = storageBySite(usage, cookies, siteOf);
    const containers = this.containers().map(({ id, name, color, vault }) => ({ id, name, color, vault, sites: by[id] ?? [] }));
    return { containers: [...containers, { id: 0, name: "No Container", color: null, sites: by[0] ?? [] }] };
  },

  /** Clears one site's cookies, storage and cache in one container. */
  clearSite(id, site) {
    if (!site || !/^[a-z0-9.-]+$/i.test(site)) throw new Error("That isn't a site.");
    const flags = Ci.nsIClearDataService.CLEAR_COOKIES_AND_SITE_DATA | Ci.nsIClearDataService.CLEAR_ALL_CACHES;
    return new Promise(resolve => {
      Services.clearData.deleteDataFromSite(site, { userContextId: Number(id) || 0 }, true, flags, { onDataDeleted: () => resolve({ site, id }) });
    });
  },

  confirmClearSite(win, id, site) {
    const name = id ? identity(id)?.name ?? "this container" : "No Container";
    const toast = lazy.showToast(win, { title: `Clear ${site} in ${name}?`, detail: `You're signed out of ${site} there; other containers keep theirs`, tone: "ask",
      actions: [["Clear", async () => {
        await this.clearSite(id, site);
        lazy.showToast(win, { title: `${site} cleared in ${name}`, detail: "Cookies, site data and cache" });
      }], ["Cancel", () => {}]] });
    toast?.querySelector(".lima-toast-actions button")?.classList.add("lima-toast-primary");
  },

  // MARK: Throwaway containers

  /** New Tab in Fresh Container: a container that goes, with its data,
   * when its last tab closes. */
  newThrowaway(win) {
    if (isPrivate(win)) throw new Error("Private windows don't have containers.");
    const folder = lazy.LimaContainers.create(win, { label: THROWAWAY_NAME, rename: false });
    const id = lazy.LimaContainers.containerOfFolder(folder);
    this.updateSettings(id, { throwaway: true });
    lazy.LimaContainers.paintAll(win);
    return lazy.LimaContainers.newTab(win, folder);
  },

  throwaways() { return Object.entries(this.allSettings()).filter(([, value]) => value.throwaway).map(([id]) => Number(id)); },

  /** A throwaway container's last tab closed: it goes, with its data. */
  async endThrowaway(id) {
    if (!this.settings(id).throwaway) return false;
    for (const win of windows()) {
      if (win.gBrowser.tabs.some(tab => contextOf(tab) === id && !tab.closing)) return false;
    }
    for (const win of windows()) {
      const folder = lazy.LimaContainers.folderFor(win, id);
      if (folder) { try { await folder.delete(); } catch (error) { log(`fresh folder: ${error}`); } }
    }
    lazy.LimaContainers.forget(id);
    this.forgetSettings(id);
    await lazy.LimaContainers.clearData(id);
    try { lazy.ContextualIdentityService.remove(id); } catch {}
    return true;
  },

  // MARK: ⌃1–⌃5 and New Tab in <container>

  newTabIn(win, id) {
    const folder = lazy.LimaContainers.folderFor(win, id);
    if (folder) return lazy.LimaContainers.newTab(win, folder);
    const tab = win.gBrowser.addTab("about:blank", { triggeringPrincipal: system(), userContextId: id, skipAnimation: true });
    win.gBrowser.selectedTab = tab;
    lazy.LimaContainers.paintTab(tab);
    ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs").LimaSearchPanel.open(win, "", { mode: "here" });
    return tab;
  },

  /** "New Tab in Work" (⌃1 for the first container in the sidebar) for
   * each container, and New Tab in Fresh Container. */
  registerCommands(win) {
    try {
      lazy.LimaCommands.unregisterPrefix("container-tab:");
      const order = win ? lazy.LimaContainers.list(win).map(item => item.id) : [];
      for (const item of this.containers().filter(entry => !entry.settings.throwaway)) {
        const place = order.indexOf(item.id);
        lazy.LimaCommands.register({ id: `container-tab:${item.id}`, title: `New Tab in ${item.name}`,
          description: item.vault ? "A tab in your vault" : `A tab with ${item.name}'s cookies and sign-ins`, icon: "container", group: "Tabs", order: 6.15,
          ...place >= 0 && place < 5 ? { shortcut: `⌃${place + 1}` } : {},
          aliases: ["new tab in container", `open in ${item.name}`, `${item.name} tab`], available: ctx => !ctx?.isPrivate,
          run: ctx => { this.newTabIn(ctx.win, item.id); } });
      }
      lazy.LimaCommands.register({ id: "container-tab:fresh", title: "New Tab in Fresh Container",
        description: "A throwaway container: signed out of everything, and cleared when its last tab closes", icon: "container", group: "Tabs", order: 6.16,
        aliases: ["throwaway container", "temporary container", "fresh container", "clean session"], available: ctx => !ctx?.isPrivate,
        run: ctx => { this.newThrowaway(ctx.win); } });
    } catch (error) { log(`commands: ${error}`); }
  },

  // MARK: Toolbar tint

  paintTint(win) {
    const about = this.describeTab(win.gBrowser.selectedTab);
    const on = about && this.settings(about.id).tint;
    if (on) win.document.documentElement.setAttribute("lima-container-tint", about.color);
    else win.document.documentElement.removeAttribute("lima-container-tint");
  },

  // MARK: Read Later

  async loadReadLater() {
    if (readLater) return readLater;
    try { readLater = JSON.parse(await lazy.LimaBridge.request("pages.pref", { key: READ_LATER_KEY }) || "{}") ?? {}; } catch { readLater = {}; }
    return readLater;
  },
  /** A page saved for later from a container comes back in it. */
  async rememberReadLater(url, id) {
    const map = await this.loadReadLater();
    if (id && identity(id)) map[url] = id; else delete map[url];
    const entries = Object.entries(map).slice(-500);
    readLater = Object.fromEntries(entries);
    await lazy.LimaBridge.request("pages.setPref", { key: READ_LATER_KEY, value: JSON.stringify(readLater) }).catch(error => log(`read later: ${error}`));
  },
  readLaterContainer(url) {
    const id = Number(readLater?.[url]) || 0;
    return identity(id) ? id : 0;
  },

  // MARK: The setup, for sync

  /** The container setup as plain data (container-rules.sys.mjs
   * exportSetup): names, colours, labels, settings and rules. Never
   * cookies, site data or passwords. */
  exportSetup() {
    for (const item of this.containers()) if (!item.settings.key) item.settings = this.updateSettings(item.id, {});
    return exportSetup({ containers: this.containers(), rules: this.rules(), appRules: this.appRules() });
  },

  /** Merges a setup from another Mac: containers matched by key or name are
   * renamed, recoloured and set up; the others are made (as folders in
   * `win`); rules and app rules are added. Nothing local is removed. */
  importSetup(win, setup) {
    if (isPrivate(win)) throw new Error("Private windows don't have containers.");
    const plan = importPlan(setup, this.containers());
    if (!plan) throw new Error("That isn't a Lima container setup.");
    const ids = new Map();
    for (const item of plan.update) {
      const found = identity(item.id);
      if (found && (found.name !== item.name || found.color !== item.color)) {
        lazy.ContextualIdentityService.update(item.id, item.name, found.icon || "fingerprint", item.color);
        for (const other of windows()) {
          const folder = lazy.LimaContainers.folderFor(other, item.id);
          if (folder && folder.label !== item.name) folder.label = item.name;
          lazy.LimaContainers.paintAll(other);
        }
      }
      this.updateSettings(item.id, { ...item.settings, key: item.key });
      ids.set(item.key, item.id);
    }
    for (const item of plan.create) {
      const folder = lazy.LimaContainers.create(win, { label: item.name, rename: false });
      const id = lazy.LimaContainers.containerOfFolder(folder);
      const found = identity(id);
      if (found && found.color !== item.color) lazy.LimaContainers.recolor(folder, item.color);
      this.updateSettings(id, { ...item.settings, key: item.key });
      ids.set(item.key, id);
    }
    let rules = this.rules();
    for (const rule of plan.rules) if (ids.has(rule.container)) rules = upsertRule(rules, { ...rule, container: ids.get(rule.container) });
    this.setRules(rules);
    for (const app of plan.apps) if (ids.has(app.container)) this.setAppRule(app.bundleId, app.name, ids.get(app.container));
    return { updated: plan.update.length, created: plan.create.length, skipped: plan.skipped.length, rules: plan.rules.length };
  },

  // MARK: Settings (about:lima → Settings → Browsing → Containers, and Data)

  async handle(win, payload = {}) {
    const action = payload?.action ?? "state";
    const id = Number(payload?.id) || 0;
    switch (action) {
      case "addRule": this.addRule(String(payload.place ?? ""), id, payload.kind ?? null); break;
      case "removeRule": this.removeRule({ host: payload.host, kind: payload.kind, path: payload.path ?? "" }); break;
      case "settings": this.updateSettings(id, payload.settings ?? {}); break;
      case "appRule": this.setAppRule(String(payload.bundleId ?? ""), payload.name, id); break;
      case "clearSite": await this.clearSite(id, String(payload.site ?? "")); return this.storage();
      case "storage": return this.storage();
      case "export": return this.exportSetup();
      case "import": return this.importSetup(win, payload.setup);
    }
    return { containers: this.containers().filter(item => !item.settings.throwaway).map(({ id: cid, name, color, vault, settings }) => ({ id: cid, name, color, vault, settings })),
      rules: this.rules().map(rule => ({ ...rule, label: ruleLabel(rule) })), apps: this.appRules(),
      previousApp: await this.sourceApp().then(app => app?.bundleId ? { bundleId: app.bundleId, name: app.name ?? app.bundleId } : null).catch(() => null) };
  },

  // MARK: Windows

  install(win) {
    if (win.limaContainerRules || isPrivate(win) || !win.gBrowser) return;
    win.limaContainerRules = true;
    this.start();
    try { win.windowUtils.loadSheetUsingURIString("resource://lima/containers.css", win.windowUtils.AUTHOR_SHEET); } catch (error) { log(`sheet: ${error}`); }
    if (win.limaMini) return;
    try { this.installChip(win); } catch (error) { log(`chip: ${error}`); }
    try { this.watchExternal(win); } catch (error) { log(`external: ${error}`); }
    this.loadReadLater().catch(() => {});
    const doc = win.document;
    const tabs = win.gBrowser.tabContainer;
    const tint = () => this.paintTint(win);
    tabs.addEventListener("TabSelect", tint);
    tabs.addEventListener("TabAttrModified", event => { if (event.target.selected) tint(); });
    // ⌃1–⌃5: a new tab in the sidebar's first five containers.
    win.addEventListener("keydown", event => {
      const place = ctrlDigit(event);
      if (!place) return;
      const item = lazy.LimaContainers.list(win)[place - 1];
      if (!item) return;
      event.preventDefault();
      event.stopPropagation();
      lazy.LimaContainers.newTab(win, item.folder);
    }, true);
    // A throwaway container goes with its last tab.
    tabs.addEventListener("TabClose", event => {
      const id = contextOf(event.target);
      if (!id || !this.settings(id).throwaway) return;
      lazy.setTimeout(() => this.endThrowaway(id).then(gone => {
        if (gone && !win.closed) lazy.showToast(win, { title: `${THROWAWAY_NAME} cleared`, detail: "Its cookies, site data and cache are gone" });
      }).catch(error => log(`fresh: ${error}`)), 600);
    });
    const refresh = () => { this.registerCommands(win); tint(); };
    refresh();
    const observer = () => refresh();
    Services.prefs.addObserver(MAP_PREF, observer);
    Services.prefs.addObserver(RULE_PREFS.settings, observer);
    for (const topic of ["contextual-identity-updated", "contextual-identity-deleted"]) Services.obs.addObserver(observer, topic);
    win.addEventListener("unload", () => {
      Services.prefs.removeObserver(MAP_PREF, observer);
      Services.prefs.removeObserver(RULE_PREFS.settings, observer);
      for (const topic of ["contextual-identity-updated", "contextual-identity-deleted"]) Services.obs.removeObserver(observer, topic);
    }, { once: true });
    // Throwaways left with no tabs (Lima quit or crashed) go at launch.
    lazy.SessionStore.promiseAllWindowsRestored.then(() => win.setTimeout(() => {
      for (const id of this.throwaways()) this.endThrowaway(id).catch(error => log(`fresh sweep: ${error}`));
    }, 2000)).catch(() => {});
    doc.documentElement.toggleAttribute("lima-containers-ready", true);
  },
};
