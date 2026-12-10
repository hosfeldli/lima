/* Inspect Page (⌘I): Lima's panel over the page, in place of Firefox's
 * Page Info window. It opens from ⌘I, the site panel's Inspect Page…, the
 * page and Tools menus' Inspect Page and ⌘K, and answers plainly first:
 *
 * - Overview: security in one line (with certificate memory), who the page
 *   talks to (other sites, blocked trackers, uBlock Origin's count), weight
 *   (load time, size, requests, energy), storage and health;
 * - Network: requests by site with size, status and protocol; failures,
 *   slow requests and repeated 503s marked. The page's own resource
 *   timings, site health's failures and, while the inspector is open on a
 *   tab, a live capture of that tab's requests (status, protocol, headers),
 *   in memory only and dropped when the inspector closes;
 * - Console: errors and warnings for this page, grouped, with plain words
 *   for the common ones and Copy for Developer;
 * - Page: title, description, canonical, language, feeds, outline, Open
 *   Graph, what the page is (article, product, recipe, event), links,
 *   pictures and tables;
 * - Technology: server, CDN, HTTP version and frameworks;
 * - Storage: permissions, cookies, local storage, IndexedDB, offline caches,
 *   service workers and the HTTP cache, each removable;
 * - Media: pictures and video with size and type, each savable;
 * - More: exports (HAR, console, page data, tables, lists, the page as one
 *   HTML file, PDF, full-page screenshot, accessibility summary), the
 *   diagnostics bundle (a zip, previewed part by part, saved or attached to
 *   Report Issue) and Firefox's Page Info.
 *
 * Exports leave out cookies, sign-in headers, tokens in addresses and what
 * was typed in forms unless you tick the boxes that include them
 * (ui/page-inspector.sys.mjs). Nothing is sent anywhere: files go to your
 * Downloads folder, and the bundle reaches Lima only through Report
 * Issue's preview and Send. */

import {
  ATTACH_LIMIT, accessibilityReport, accessibilityText, addressList, buildHAR, bundleReadme, bytesText, consoleJSON, consoleText,
  detectTechnology, developerText, exportName, groupBySite, groupConsole, healthLine, httpVersion, mergeRequests, msText, otherSites,
  outlineText, pageDataJSON, plural, redactURL, securityLine, siteName, storageLine, structuredKinds, tableFileName, talksToLine, toBytes,
  toCSV, weightLine, zipStore,
} from "resource://lima/ui/page-inspector.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  LimaAdBlock: "resource://lima/LimaAdBlock.sys.mjs",
  LimaCertMemory: "resource://lima/LimaCertMemory.sys.mjs",
  LimaEnergy: "resource://lima/LimaEnergy.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
  LimaSiteHealth: "resource://lima/LimaSiteHealth.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SitePermissions: "resource:///modules/SitePermissions.sys.mjs",
  certificateOf: "resource://lima/LimaCertMemory.sys.mjs",
  describe: "resource://lima/ui/cert-memory.sys.mjs",
  energyLabel: "resource://lima/LimaEnergy.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const ACTOR = "LimaInspect";
const SHEET = "resource://lima/inspector.css";
const PANEL_CLASS = "lima-inspector";
const SITE_PANEL = "zen-unified-site-data-panel";
const ICON = name => `resource://lima-ui/icons/${name}.svg`;
const OPEN_MS = 140;
const reduced = win => win.matchMedia("(prefers-reduced-motion: reduce)").matches;
const log = message => Services.console.logStringMessage(`[lima] inspector: ${message}`);

export const SECTIONS = [
  ["overview", "Overview"], ["network", "Network"], ["console", "Console"], ["page", "Page"],
  ["technology", "Technology"], ["storage", "Storage"], ["media", "Media"], ["more", "More"],
];

// MARK: The live capture

const TYPES = {
  [Ci.nsIContentPolicy.TYPE_DOCUMENT]: "document", [Ci.nsIContentPolicy.TYPE_SUBDOCUMENT]: "iframe",
  [Ci.nsIContentPolicy.TYPE_SCRIPT]: "script", [Ci.nsIContentPolicy.TYPE_STYLESHEET]: "css",
  [Ci.nsIContentPolicy.TYPE_XMLHTTPREQUEST]: "xmlhttprequest", [Ci.nsIContentPolicy.TYPE_FETCH]: "fetch",
  [Ci.nsIContentPolicy.TYPE_WEBSOCKET]: "websocket", [Ci.nsIContentPolicy.TYPE_IMAGE]: "img",
  [Ci.nsIContentPolicy.TYPE_IMAGESET]: "img", [Ci.nsIContentPolicy.TYPE_MEDIA]: "media",
  [Ci.nsIContentPolicy.TYPE_FONT]: "font", [Ci.nsIContentPolicy.TYPE_BEACON]: "beacon",
};
const CAPTURE_LIMIT = 3000;
// browser → Map(channelId → request). Only for tabs the inspector is open on.
const captures = new WeakMap();
let capturing = 0;

function tabBrowser(channel) {
  try {
    const context = channel.loadInfo?.browsingContext ?? BrowsingContext.get(channel.loadInfo?.browsingContextID);
    const element = context?.top?.embedderElement;
    return element?.localName === "browser" ? element : null;
  } catch { return null; }
}

function headerList(channel, response) {
  const list = [];
  const visitor = { visitHeader: (name, value) => { if (list.length < 80) list.push({ name, value: String(value).slice(0, 2000) }); } };
  try { if (response) channel.visitResponseHeaders(visitor); else channel.visitRequestHeaders(visitor); } catch {}
  return list;
}

function micros(value) { return value > 0 ? value / 1000 : 0; }

function timingsOf(channel) {
  try {
    const timed = channel.QueryInterface(Ci.nsITimedChannel);
    const open = micros(timed.asyncOpenTime);
    const gap = (a, b) => { const from = micros(a), to = micros(b); return from && to && to >= from ? to - from : -1; };
    return {
      start: open,
      timings: {
        blocked: gap(timed.asyncOpenTime, timed.domainLookupStartTime), dns: gap(timed.domainLookupStartTime, timed.domainLookupEndTime),
        connect: gap(timed.connectStartTime, timed.connectEndTime), ssl: gap(timed.secureConnectionStartTime, timed.connectEndTime),
        send: 0, wait: gap(timed.requestStartTime, timed.responseStartTime), receive: gap(timed.responseStartTime, timed.responseEndTime),
      },
      duration: gap(timed.asyncOpenTime, timed.responseEndTime),
    };
  } catch { return { start: 0, timings: null, duration: 0 }; }
}

function captureFor(channel) {
  if (!capturing) return null;
  const browser = tabBrowser(channel);
  const map = browser && captures.get(browser);
  if (!map) return null;
  // A new page in the tab starts a new log.
  if (channel.loadInfo?.externalContentPolicyType === Ci.nsIContentPolicy.TYPE_DOCUMENT && !map.has(channel.channelId)) map.clear();
  return map;
}

const ERROR_NAMES = new Map(Object.entries(Cr).map(([name, code]) => [code, name.replace(/^NS_ERROR_/, "").toLowerCase()]));
const QUIET = new Set([Cr.NS_BINDING_ABORTED, Cr.NS_BINDING_REDIRECTED, Cr.NS_BINDING_RETARGETED].filter(code => code != null));

const captureObserver = {
  observe(subject, topic) {
    let channel;
    try { channel = subject.QueryInterface(Ci.nsIHttpChannel); } catch { return; }
    const map = captureFor(channel);
    if (!map) return;
    // The tab's icon is the browser's request, not the page's.
    if (channel.loadInfo?.internalContentPolicyType === Ci.nsIContentPolicy.TYPE_INTERNAL_IMAGE_FAVICON) return;
    let entry = map.get(channel.channelId);
    if (!entry) {
      if (map.size >= CAPTURE_LIMIT) return;
      entry = { url: channel.URI.spec, method: channel.requestMethod, type: TYPES[channel.loadInfo?.externalContentPolicyType] ?? "other" };
      map.set(channel.channelId, entry);
    }
    if (topic !== "http-on-stop-request") {
      try { entry.status = channel.responseStatus; entry.statusText = channel.responseStatusText; } catch {}
      try { entry.protocol = channel.QueryInterface(Ci.nsIHttpChannelInternal).protocolVersion || ""; } catch {}
      try { entry.mime = channel.contentType || ""; } catch {}
      entry.requestHeaders = headerList(channel, false);
      entry.responseHeaders = headerList(channel, true);
      entry.fromCache = topic === "http-on-examine-cached-response";
      return;
    }
    const time = timingsOf(channel);
    entry.time = time.start;
    entry.timings = time.timings;
    entry.duration = time.duration;
    try { entry.transfer = Number(channel.transferSize) || 0; } catch {}
    try { entry.size = Number(channel.decodedBodySize) || 0; } catch {}
    const code = channel.status;
    if (!Components.isSuccessCode(code) && !QUIET.has(code) && !entry.status) entry.error = ERROR_NAMES.get(code) ?? `0x${(code >>> 0).toString(16)}`;
  },
};
const CAPTURE_TOPICS = ["http-on-examine-response", "http-on-examine-cached-response", "http-on-examine-merged-response", "http-on-stop-request"];

function startCapture(browser) {
  if (captures.has(browser)) return;
  captures.set(browser, new Map());
  if (capturing++ === 0) for (const topic of CAPTURE_TOPICS) Services.obs.addObserver(captureObserver, topic);
}

function stopCapture(browser) {
  if (!captures.has(browser)) return;
  captures.delete(browser);
  if (--capturing === 0) for (const topic of CAPTURE_TOPICS) Services.obs.removeObserver(captureObserver, topic);
}

// MARK: Gathering

function actorFor(browser) {
  try { return browser.browsingContext?.currentWindowGlobal?.getActor(ACTOR) ?? null; } catch { return null; }
}

const inspectable = browser => /^(https?|file)$/.test(browser?.currentURI?.scheme ?? "") && !!browser?.browsingContext?.currentWindowGlobal;

function baseDomain(host) {
  try { return Services.eTLD.getBaseDomainFromHost(host); } catch { return host; }
}

function withTimeout(promise, ms, fallback) {
  return Promise.race([promise, new Promise(resolve => lazy.setTimeout(() => resolve(fallback), ms))]);
}

async function securityFacts(browser, win, host) {
  const scheme = browser.currentURI.scheme;
  const facts = { scheme, private: lazy.PrivateBrowsingUtils.isWindowPrivate(win) };
  if (scheme !== "https") return { facts, line: securityLine(facts), cert: null };
  const ui = browser.securityUI;
  const state = ui?.state ?? 0;
  const flags = Ci.nsIWebProgressListener;
  facts.broken = !!(state & flags.STATE_IS_BROKEN) && !(state & flags.STATE_LOADED_MIXED_ACTIVE_CONTENT) && !(state & flags.STATE_LOADED_MIXED_DISPLAY_CONTENT);
  facts.mixedActive = !!(state & flags.STATE_LOADED_MIXED_ACTIVE_CONTENT);
  facts.mixedPassive = !!(state & flags.STATE_LOADED_MIXED_DISPLAY_CONTENT);
  const cert = lazy.certificateOf(ui?.secInfo);
  if (cert) { facts.issuer = cert.issuer; facts.notAfter = cert.notAfter; }
  const pending = lazy.LimaCertMemory.pendingFor(host);
  if (pending) facts.change = lazy.describe(pending.change, pending.current, host);
  if (!Services.prefs.getBoolPref("lima.certMemory.enabled", true)) facts.remembered = "off";
  else if (!facts.private && cert) {
    const record = await lazy.LimaCertMemory.recordFor(host).catch(() => null);
    facts.remembered = !record?.seen?.length ? "new" : record.seen[0].spki === cert.spki ? "same" : "renewed";
  }
  return { facts, line: securityLine(facts), cert };
}

const TRACKER_STATES = (() => {
  const flags = Ci.nsIWebProgressListener;
  return ["STATE_BLOCKED_TRACKING_CONTENT", "STATE_BLOCKED_FINGERPRINTING_CONTENT", "STATE_BLOCKED_CRYPTOMINING_CONTENT",
    "STATE_BLOCKED_SOCIALTRACKING_CONTENT", "STATE_BLOCKED_EMAILTRACKING_CONTENT", "STATE_COOKIES_BLOCKED_TRACKER",
    "STATE_COOKIES_BLOCKED_SOCIALTRACKER"].map(name => flags[name]).filter(Boolean).reduce((all, flag) => all | flag, 0);
})();

/** Trackers Firefox's tracking protection blocked on the page (not cookie or other states). */
async function blockedTrackers(browser) {
  try {
    const log = JSON.parse(await browser.getContentBlockingLog());
    const sites = new Map();
    let count = 0;
    for (const [origin, entries] of Object.entries(log)) {
      for (const [flag, blocked, repeat] of entries) {
        if (!blocked || !(flag & TRACKER_STATES)) continue;
        count += 1 + (repeat || 0);
        const site = siteName(origin) || origin;
        sites.set(site, (sites.get(site) ?? 0) + 1 + (repeat || 0));
      }
    }
    return { count, sites: [...sites].map(([site, times]) => ({ site, count: times })).sort((a, b) => b.count - a.count) };
  } catch { return { count: 0, sites: [] }; }
}

function cookiesFor(browser, host) {
  const attributes = browser.contentPrincipal?.originAttributes ?? {};
  try {
    return Services.cookies.getCookiesFromHost(baseDomain(host), attributes).map(cookie => ({
      name: cookie.name, value: cookie.value, host: cookie.host, path: cookie.path, size: cookie.name.length + cookie.value.length,
      session: cookie.isSession, expires: cookie.isSession ? 0 : cookie.expiry * 1000, httpOnly: cookie.isHttpOnly, secure: cookie.isSecure,
      originAttributes: cookie.originAttributes,
    })).sort((a, b) => b.size - a.size);
  } catch { return []; }
}

function serviceWorkersFor(host) {
  const out = [];
  try {
    const manager = Cc["@mozilla.org/serviceworkers/manager;1"].getService(Ci.nsIServiceWorkerManager);
    const all = manager.getAllRegistrations();
    const site = baseDomain(host);
    for (let i = 0; i < all.length; i++) {
      const info = all.queryElementAt(i, Ci.nsIServiceWorkerRegistrationInfo);
      let workerHost = "";
      try { workerHost = info.principal.host; } catch {}
      if (workerHost && baseDomain(workerHost) === site) out.push({ scope: info.scope, script: info.scriptSpec, principal: info.principal });
    }
  } catch {}
  return out;
}

function usageFor(principal) {
  return withTimeout(new Promise(resolve => {
    try {
      Services.qms.getUsageForPrincipal(principal, { onUsageResult: request => resolve(request.resultCode === Cr.NS_OK ? Number(request.result?.usage ?? 0) : 0) });
    } catch { resolve(0); }
  }), 3000, 0);
}

/** The HTTP cache's entries for the site (and partitioned under it): { bytes, count }. */
function httpCacheFor(host) {
  const site = baseDomain(host);
  return withTimeout(new Promise(resolve => {
    const total = { bytes: 0, count: 0 };
    try {
      Services.cache2.asyncVisitAllStorages({
        QueryInterface: ChromeUtils.generateQI(["nsICacheStorageVisitor"]),
        onCacheStorageInfo() {},
        onCacheEntryInfo(uri, idEnhance, dataSize, altDataSize, fetchCount, lastModified, expiration, pinned, info) {
          let mine = false;
          try { mine = baseDomain(uri.host) === site || String(info?.originAttributes?.partitionKey ?? "").includes(site); } catch {}
          if (mine) { total.bytes += dataSize + (altDataSize || 0); total.count++; }
        },
        onCacheEntryVisitCompleted() { resolve(total); },
      }, true);
    } catch { resolve(total); }
  }), 3000, null);
}

function permissionsFor(browser) {
  try {
    return lazy.SitePermissions.getAllForBrowser(browser).map(permission => ({
      id: permission.id, state: permission.state, scope: permission.scope,
      label: lazy.SitePermissions.getPermissionLabel(permission.id) || permission.id,
      stateLabel: lazy.SitePermissions.getCurrentStateLabel?.(permission.state, permission.id, permission.scope) ?? "",
    }));
  } catch { return []; }
}

async function energyOf(win, browser) {
  try {
    const tab = win.gBrowser.getTabForBrowser(browser);
    const energy = tab ? await lazy.LimaEnergy.of(win, tab) : null;
    if (!energy) return "";
    return `${lazy.energyLabel(energy.level)}${energy.cpu >= 0.01 ? ` (${Math.round(energy.cpu * 100)}% CPU)` : ""}`;
  } catch { return ""; }
}

/** Everything the inspector shows for the page in `browser`. */
export async function gather(browser) {
  const win = browser.ownerDocument.defaultView;
  const url = browser.currentURI.spec;
  const host = (() => { try { return browser.currentURI.host; } catch { return ""; } })();
  const site = siteName(url) || host;
  const actor = actorFor(browser);
  const [child, security, trackers, energy, usage, httpCache] = await Promise.all([
    actor ? actor.sendQuery("inspect:gather") : Promise.resolve(null),
    securityFacts(browser, win, host),
    blockedTrackers(browser),
    energyOf(win, browser),
    browser.contentPrincipal && host ? usageFor(browser.contentPrincipal) : Promise.resolve(0),
    host ? httpCacheFor(host) : Promise.resolve(null),
  ]);
  if (!child) throw new Error("This page can't be inspected.");
  const origin = child.network.timeOrigin;
  const nav = child.network.navigation;
  const document = lazy.LimaSiteHealth.documentFor(browser);
  const navigation = nav ? { ...nav, url: nav.url || url, status: nav.status || document?.status || 0, protocol: nav.protocol || document?.protocol || "",
    statusText: document?.statusText ?? "", responseHeaders: Object.entries(document?.headers ?? {}).map(([name, value]) => ({ name, value })) } : null;
  const captured = [...(captures.get(browser)?.values() ?? [])].map(entry => ({ ...entry, start: entry.time ? entry.time - origin : 0 }));
  const requests = mergeRequests({
    timings: [...(navigation ? [navigation] : []), ...child.network.resources],
    captured,
    failures: lazy.LimaSiteHealth.failuresFor(browser),
  });
  const groups = groupBySite(requests, site);
  const others = otherSites(requests, site);
  const bytes = requests.reduce((sum, entry) => sum + (entry.transfer || 0), 0) || requests.reduce((sum, entry) => sum + (entry.size || 0), 0);
  const consoleGroups = groupConsole(child.console);
  const scriptErrors = consoleGroups.filter(group => group.level === "error").reduce((sum, group) => sum + group.count, 0);
  const warnings = consoleGroups.filter(group => group.level === "warn").reduce((sum, group) => sum + group.count, 0);
  const failedCount = requests.filter(entry => entry.status >= 400 || entry.error).length;
  const ads = lazy.LimaAdBlock.siteState(win, browser);
  const cookies = host ? cookiesFor(browser, host) : [];
  const storage = {
    cookies, local: child.storage.local, session: child.storage.session, indexedDB: child.storage.indexedDB, caches: child.storage.caches,
    serviceWorkers: host ? serviceWorkersFor(host) : [], httpCache, usage, permissions: permissionsFor(browser),
  };
  const sizeOf = new Map(requests.map(entry => [entry.url, entry]));
  const page = child.page;
  const media = {
    images: page.images.map(image => ({ ...image, bytes: sizeOf.get(image.src)?.size || sizeOf.get(image.src)?.transfer || 0, mime: sizeOf.get(image.src)?.mime || "" })),
    videos: page.media.map(item => ({ ...item, bytes: sizeOf.get(item.src)?.size || 0 })),
  };
  const technology = detectTechnology({ ...child.technology, headers: document?.headers ?? {}, protocol: navigation?.protocol || "" });
  const accessibility = accessibilityReport({ images: page.images, samples: child.accessibility.samples, headings: page.headings, fields: child.accessibility.fields, lang: page.lang });
  const loadMs = nav ? (nav.load || nav.domContentLoaded || nav.duration) : 0;
  return {
    at: Date.now(), url, site, host, title: child.title || page.title, private: lazy.PrivateBrowsingUtils.isWindowPrivate(win),
    origin, navigation: nav, requests, groups, captured: captures.has(browser), capturedCount: captured.length,
    security, trackers, adsCount: ads?.applies ? (ads.countText ?? ads.count) : null,
    talksTo: others,
    weight: { loadMs, bytes, requests: requests.filter(entry => entry.url).length, energy },
    storage, console: consoleGroups, technology, accessibility, page, media, size: child.size,
    health: { failed: failedCount, scriptErrors, warnings },
    lines: {
      security: security.line,
      talks: talksToLine({ sites: others, trackers: trackers.count, ads: ads?.applies && !ads.off ? (ads.countText ?? ads.count) : null }),
      weight: weightLine({ loadMs, bytes, requests: requests.filter(entry => entry.url).length, energy }),
      storage: storageLine(storage),
      health: healthLine({ failed: failedCount, scriptErrors, warnings }),
    },
  };
}

// MARK: Exports

const version = () => { try { return Services.appinfo.version; } catch { return ""; } };

function base64(bytes) {
  return ChromeUtils.base64URLEncode(bytes, { pad: true }).replace(/-/g, "+").replace(/_/g, "/");
}

async function fetchAsData(url, budget) {
  if (!/^https?:/.test(url) || budget.count >= budget.maxCount || budget.bytes >= budget.max) return null;
  budget.count++;
  try {
    const controller = new AbortController();
    const timer = lazy.setTimeout(() => controller.abort(), 10000);
    const response = await fetch(url, { cache: "force-cache", credentials: "omit", signal: controller.signal });
    lazy.clearTimeout(timer);
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > 5_000_000 || budget.bytes + bytes.length > budget.max) return null;
    budget.bytes += bytes.length;
    const type = (response.headers.get("content-type") || "application/octet-stream").split(";")[0].trim();
    return { type, bytes };
  } catch { return null; }
}

async function inlineCss(text, base, budget) {
  const found = [...new Set([...text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)].map(match => match[2]).filter(value => !value.startsWith("data:") && !value.startsWith("#")))];
  const replacements = new Map();
  await Promise.all(found.map(async raw => {
    let absolute;
    try { absolute = new URL(raw, base).href; } catch { return; }
    const data = await fetchAsData(absolute, budget);
    replacements.set(raw, data ? `data:${data.type};base64,${base64(data.bytes)}` : absolute);
  }));
  return text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, quote, raw) => (replacements.has(raw) ? `url("${replacements.get(raw)}")` : whole));
}

/** The page as one HTML file: style sheets and pictures inside it, no scripts. */
export async function offlineHTML(browser, { includeForms = false } = {}) {
  const snap = await actorFor(browser).sendQuery("inspect:snapshot", { includeForms });
  const budget = { bytes: 0, max: 40_000_000, count: 0, maxCount: 400 };
  const sheets = await Promise.all(snap.sheets.map(async sheet => {
    let text = sheet.text;
    if (text == null && sheet.href) {
      const data = await fetchAsData(sheet.href, budget);
      text = data ? new TextDecoder().decode(data.bytes) : `@import url("${sheet.href}");`;
    }
    return text ? inlineCss(text, sheet.base, budget) : "";
  }));
  const resources = await Promise.all(snap.resources.map(async url => {
    const data = await fetchAsData(url, budget);
    return data ? `data:${data.type};base64,${base64(data.bytes)}` : url.replace(/"/g, "%22");
  }));
  return snap.html
    .replace(/\/\*lima-sheet:(\d+)\*\//g, (_, index) => (sheets[Number(index)] ?? "").replace(/<\/style/gi, "<\\/style"))
    .replace(/lima-resource:(\d+)/g, (_, index) => resources[Number(index)] ?? "");
}

/** The page as a PDF, printed silently. */
export async function pagePDF(browser, { includeSensitive = false } = {}) {
  const path = await IOUtils.createUniqueFile(PathUtils.tempDir, "lima-inspector.pdf", 0o600);
  try {
    const service = Cc["@mozilla.org/gfx/printsettings-service;1"].getService(Ci.nsIPrintSettingsService);
    const settings = service.createNewPrintSettings();
    settings.printerName = "";
    settings.isInitializedFromPrinter = true;
    settings.isInitializedFromPrefs = true;
    settings.outputDestination = Ci.nsIPrintSettings.kOutputDestinationFile;
    settings.outputFormat = Ci.nsIPrintSettings.kOutputFormatPDF;
    settings.toFileName = path;
    settings.printSilent = true;
    settings.printBGColors = true;
    settings.printBGImages = true;
    settings.headerStrLeft = "&T";
    settings.headerStrCenter = "";
    // The address can carry tokens: only with "include".
    settings.headerStrRight = includeSensitive ? "&U" : "";
    settings.footerStrLeft = "&PT";
    settings.footerStrCenter = "";
    settings.footerStrRight = "&D";
    await browser.browsingContext.print(settings);
    return await IOUtils.read(path);
  } finally {
    await IOUtils.remove(path, { ignoreAbsent: true }).catch(() => {});
  }
}

/** The whole page drawn as one PNG (scaled down to stay within limits). */
export async function fullScreenshot(browser) {
  const win = browser.ownerDocument.defaultView;
  const size = await actorFor(browser).sendQuery("inspect:size");
  const width = Math.max(1, Math.min(size.width, 8000));
  const height = Math.max(1, Math.min(size.height, 30000));
  const ratio = win.devicePixelRatio || 1;
  const scale = Math.max(0.1, Math.min(ratio, Math.sqrt(60_000_000 / (width * height)), 30000 / height, 30000 / width));
  const bitmap = await browser.browsingContext.currentWindowGlobal.drawSnapshot(new win.DOMRect(0, 0, width, height), scale, "white");
  const canvas = win.document.createElementNS(HTML, "canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
}

function storageJSON(storage, { includeSensitive = false } = {}) {
  return {
    usage: storage.usage, httpCache: storage.httpCache,
    cookies: storage.cookies.map(cookie => ({ name: cookie.name, host: cookie.host, path: cookie.path, size: cookie.size, session: cookie.session,
      expires: cookie.expires ? new Date(cookie.expires).toISOString() : null, httpOnly: cookie.httpOnly, secure: cookie.secure,
      ...(includeSensitive ? { value: cookie.value } : {}) })),
    localStorage: storage.local, sessionStorage: storage.session, indexedDB: storage.indexedDB, offlineCaches: storage.caches,
    serviceWorkers: storage.serviceWorkers.map(worker => ({ scope: includeSensitive ? worker.scope : redactURL(worker.scope) })),
    permissions: storage.permissions.map(({ id, label, state, stateLabel }) => ({ id, label, state, stateLabel })),
  };
}

function summaryText(facts) {
  const scrub = url => (facts.options?.includeSensitive ? url : redactURL(url));
  return [
    `${facts.title || facts.site}`,
    scrub(facts.url),
    "",
    `Security: ${facts.lines.security.text}${facts.lines.security.memory ? ` (${facts.lines.security.memory})` : ""}`,
    `Talks to: ${facts.lines.talks}${facts.talksTo.length ? ` (${facts.talksTo.slice(0, 12).map(item => item.site).join(", ")})` : ""}`,
    `Weight: ${facts.lines.weight}`,
    `Storage: ${facts.lines.storage}`,
    `Health: ${facts.lines.health.text}`,
    `Technology: ${[facts.technology.server, ...facts.technology.cdn, facts.technology.http, ...facts.technology.frameworks.map(item => item.name)].filter(Boolean).join(", ") || "unknown"}`,
    "",
  ].join("\n");
}

/** The exports: [{ id, label, ext, kind ("text" | "async"), make(options) → bytes }]. */
export function exportsFor(browser, facts) {
  const list = [
    { id: "summary", label: "Summary", name: "summary.txt", make: () => summaryText(facts), bundleOnly: true },
    { id: "har", label: "Network Log (HAR)", name: "network.har", make: options => JSON.stringify(buildHAR({ page: { url: facts.url, title: facts.title,
      startedDateTime: facts.origin, onContentLoad: facts.navigation?.domContentLoaded, onLoad: facts.navigation?.load }, entries: facts.requests,
      version: version(), includeSensitive: options.includeSensitive }), null, 2) },
    { id: "console-text", label: "Console (Text)", name: "console.txt", make: options => consoleText(facts.console, { url: facts.url, includeSensitive: options.includeSensitive }) },
    { id: "console-json", label: "Console (JSON)", name: "console.json", make: options => JSON.stringify(consoleJSON(facts.console, { url: facts.url, includeSensitive: options.includeSensitive }), null, 2) },
    { id: "page-data", label: "Page Data (JSON)", name: "page-data.json", make: options => JSON.stringify(pageDataJSON(facts.page, options), null, 2) },
    ...facts.page.tables.map((table, index) => ({ id: `table-${index}`, label: `Table ${index + 1}${table.caption ? `: ${table.caption}` : ""} (CSV)`, name: `tables/${tableFileName(table, index)}`,
      make: () => toCSV(table.rows), table: true })),
    { id: "links", label: "Links (List)", name: "links.txt", make: options => addressList(facts.page.links, "href", options), empty: !facts.page.links.length },
    { id: "images", label: "Images (List)", name: "images.txt", make: options => addressList(facts.page.images, "src", options), empty: !facts.page.images.length },
    { id: "technology", label: "Technology", name: "technology.json", make: () => JSON.stringify(facts.technology, null, 2), bundleOnly: true },
    { id: "storage", label: "Storage", name: "storage.json", make: options => JSON.stringify(storageJSON(facts.storage, options), null, 2), bundleOnly: true },
    { id: "accessibility", label: "Accessibility Summary", name: "accessibility.txt", make: options => accessibilityText(facts.accessibility, { url: facts.url, includeSensitive: options.includeSensitive }) },
    { id: "offline", label: "Page as One File (HTML)", name: "page.html", slow: true, make: options => offlineHTML(browser, { includeForms: options.includeForms }) },
    { id: "pdf", label: "PDF", name: "page.pdf", slow: true, make: options => pagePDF(browser, options) },
    { id: "screenshot", label: "Full-Page Screenshot", name: "screenshot.png", slow: true, make: async () => (await fullScreenshot(browser)).bytes },
  ];
  return list.filter(item => !item.empty);
}

async function downloadsFolder() {
  return lazy.Downloads.getPreferredDownloadsDirectory();
}

/** Writes `bytes` into Downloads under a name not yet taken; returns the path. */
export async function saveToDownloads(name, bytes) {
  const folder = await downloadsFolder();
  await IOUtils.makeDirectory(folder, { ignoreExisting: true });
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  let path = PathUtils.join(folder, name);
  for (let i = 2; await IOUtils.exists(path); i++) path = PathUtils.join(folder, `${stem} ${i}${extension}`);
  await IOUtils.write(path, toBytes(bytes));
  return path;
}

function reveal(path) {
  try { const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile); file.initWithPath(path); file.reveal(); } catch {}
}

function savedToast(win, path, what) {
  lazy.showToast(win, { title: `Saved ${what}`, detail: `${PathUtils.filename(path)} is in your Downloads folder.`, actions: [["Show in Finder", () => reveal(path)]] });
}

// MARK: The panel

function el(doc, tag, props = {}, ...children) {
  const node = doc.createElementNS(HTML, tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child != null && child !== false) node.append(child);
  return node;
}

function glyph(doc, name) {
  const node = el(doc, "span", { class: "lima-inspector-glyph", "aria-hidden": "true" });
  node.style.maskImage = `url("${ICON(name)}")`;
  return node;
}

function shortPath(url) {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "/" : parsed.pathname.split("/").filter(Boolean).pop() || "/";
    return `${decodeURIComponent(path).slice(0, 80)}${parsed.search ? "?…" : ""}`;
  } catch { return url.slice(0, 80); }
}

const SENSITIVE = /^(authorization|proxy-authorization|cookie|set-cookie)$/i;

function copyText(win, text, what = "Copied") {
  try {
    Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
    lazy.showToast(win, { title: what, duration: 2500 });
  } catch (error) { log(`copy: ${error}`); }
}

class InspectorPanel {
  constructor(win, browser) {
    this.win = win;
    this.doc = win.document;
    this.browser = browser;
    this.section = "overview";
    this.facts = null;
    this.options = { includeSensitive: false, includeForms: false };
    this.bundle = null;
    this.generation = 0;
    const doc = this.doc;
    this.status = el(doc, "span", { class: "lima-inspector-site", role: "status" });
    this.tabs = el(doc, "div", { class: "lima-inspector-tabs", role: "tablist", "aria-label": "Sections" },
      SECTIONS.map(([id, label]) => el(doc, "button", { type: "button", role: "tab", "data-section": id, "aria-selected": "false", tabindex: "-1",
        onclick: () => this.show(id) }, label)));
    this.tabs.addEventListener("keydown", event => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      const ids = SECTIONS.map(([id]) => id);
      const next = ids[(ids.indexOf(this.section) + (event.key === "ArrowRight" ? 1 : ids.length - 1)) % ids.length];
      this.show(next);
      this.tabs.querySelector(`[data-section="${next}"]`)?.focus();
      event.preventDefault();
    });
    this.body = el(doc, "div", { class: "lima-inspector-body", role: "tabpanel", tabindex: "-1" });
    this.node = el(doc, "div", { class: PANEL_CLASS, role: "dialog", "aria-label": "Inspect Page", tabindex: "-1" },
      el(doc, "header", { class: "lima-inspector-head" }, glyph(doc, "search"),
        el(doc, "div", { class: "lima-inspector-heading" }, el(doc, "strong", { text: "Inspect Page" }), this.status),
        el(doc, "button", { type: "button", class: "lima-inspector-icon", title: "Look Again", "aria-label": "Look again", onclick: () => this.refresh() }, glyph(doc, "redo")),
        el(doc, "button", { type: "button", class: "lima-inspector-icon lima-inspector-close", title: "Close (Esc)", "aria-label": "Close", onclick: () => this.close() }, glyph(doc, "close"))),
      this.tabs, this.body);
    this.node.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); this.close(); }
    });
    this.onTabSelect = () => { if (this.win.gBrowser.selectedBrowser !== this.browser) this.close({ focus: false }); };
    this.onLocation = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onLocationChange: (progress, request, location, flags) => {
        if (progress.isTopLevel && !(flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)) this.pageChanged();
      },
      onStateChange: (progress, request, flags) => {
        const { STATE_STOP, STATE_IS_NETWORK } = Ci.nsIWebProgressListener;
        if (progress.isTopLevel && flags & STATE_STOP && flags & STATE_IS_NETWORK && this.waitingForLoad) {
          this.waitingForLoad = false;
          lazy.setTimeout(() => this.refresh(), 300);
        }
      },
    };
  }

  get isOpen() { return !!this.opened; }

  open(section = null, focusItem = null) {
    const stack = this.browser.parentNode;
    if (this.node.parentNode !== stack) stack.append(this.node);
    this.node.hidden = false;
    if (!this.opened) {
      this.opened = true;
      this.node.getAnimations().forEach(animation => animation.cancel());
      if (!reduced(this.win)) {
        this.node.animate([{ opacity: 0, transform: "translateX(12px)" }, { opacity: 1, transform: "none" }], { duration: OPEN_MS, easing: "cubic-bezier(.2, .8, .25, 1)" });
      }
      startCapture(this.browser);
      this.win.gBrowser.tabContainer.addEventListener("TabSelect", this.onTabSelect);
      try { this.browser.addProgressListener(this.onLocation, Ci.nsIWebProgress.NOTIFY_LOCATION | Ci.nsIWebProgress.NOTIFY_STATE_NETWORK); } catch {}
    }
    this.focusItem = focusItem;
    if (section) this.section = section;
    this.paintTabs();
    this.node.focus();
    return this.refresh();
  }

  close({ focus = true } = {}) {
    if (!this.opened) return;
    this.opened = false;
    this.generation++;
    stopCapture(this.browser);
    this.win.gBrowser.tabContainer.removeEventListener("TabSelect", this.onTabSelect);
    try { this.browser.removeProgressListener(this.onLocation); } catch {}
    const hadFocus = this.node.contains(this.doc.activeElement);
    const done = () => {
      if (this.opened) return; // opened again while it faded
      this.node.remove();
      if (panels.get(this.win) === this) panels.delete(this.win);
    };
    if (reduced(this.win)) done();
    else this.node.animate([{ opacity: 1 }, { opacity: 0, transform: "translateX(8px)" }], { duration: 120, easing: "cubic-bezier(.5, 0, .75, .2)" }).finished.then(done, done);
    this.facts = null;
    this.bundle = null;
    if (focus && hadFocus) this.browser.focus();
  }

  pageChanged() {
    this.facts = null;
    this.bundle = null;
    this.body.replaceChildren(el(this.doc, "p", { class: "lima-inspector-muted", text: "Loading the new page…" }));
    this.waitingForLoad = true;
  }

  async refresh() {
    const generation = ++this.generation;
    this.node.setAttribute("aria-busy", "true");
    if (!this.facts) this.body.replaceChildren(el(this.doc, "p", { class: "lima-inspector-muted", text: "Looking at the page…" }));
    try {
      if (!inspectable(this.browser)) {
        this.facts = null;
        this.status.textContent = "";
        this.body.replaceChildren(el(this.doc, "p", { class: "lima-inspector-muted", text: "Lima can inspect websites and files. This is one of Lima's own pages." }),
          this.firefoxLink());
        return null;
      }
      const facts = await gather(this.browser);
      if (generation !== this.generation) return null;
      this.facts = facts;
      this.bundle = null;
      this.status.textContent = facts.site || facts.title || "";
      this.paint();
      return facts;
    } catch (error) {
      if (generation === this.generation) {
        this.body.replaceChildren(el(this.doc, "p", { class: "lima-inspector-muted", text: `Lima couldn't read this page. ${error?.message ?? error}` }), this.firefoxLink());
      }
      log(`gather: ${error}`);
      return null;
    } finally {
      if (generation === this.generation) this.node.removeAttribute("aria-busy");
    }
  }

  show(section) {
    this.section = section;
    this.paintTabs();
    this.paint();
  }

  paintTabs() {
    for (const button of this.tabs.children) {
      const on = button.dataset.section === this.section;
      button.setAttribute("aria-selected", String(on));
      button.tabIndex = on ? 0 : -1;
      const count = this.badgeFor(button.dataset.section);
      button.dataset.badge = count ? String(count) : "";
    }
  }

  badgeFor(section) {
    if (!this.facts) return 0;
    if (section === "network") return this.facts.health.failed;
    if (section === "console") return this.facts.health.scriptErrors;
    return 0;
  }

  paint() {
    if (!this.facts) return;
    this.paintTabs();
    const render = { overview: this.overview, network: this.network, console: this.console, page: this.pageSection, technology: this.technology,
      storage: this.storage, media: this.media, more: this.more, bundle: this.bundleView }[this.section] ?? this.overview;
    const top = this.body.scrollTop;
    this.body.replaceChildren(...[render.call(this)].flat().filter(Boolean));
    this.body.dataset.section = this.section;
    this.body.scrollTop = this.keepScroll ? top : 0;
    this.keepScroll = false;
    if (this.focusItem) {
      const item = [...this.body.querySelectorAll("[data-src]")].find(node => node.dataset.src === this.focusItem);
      this.focusItem = null;
      item?.scrollIntoView({ block: "center" });
      item?.classList.add("lima-inspector-focus");
    }
  }

  // MARK: Sections

  row(icon, title, text, { tone = "", detail = null, go = null } = {}) {
    const doc = this.doc;
    return el(doc, "section", { class: "lima-inspector-card", "data-tone": tone || null, "data-row": title.toLowerCase().replace(/\W+/g, "-") },
      glyph(doc, icon),
      el(doc, "div", { class: "lima-inspector-card-text" },
        el(doc, "div", { class: "lima-inspector-card-title" }, el(doc, "span", { text: title }),
          go ? el(doc, "button", { type: "button", class: "lima-inspector-link", onclick: () => this.show(go) }, "Details") : null),
        el(doc, "p", { class: "lima-inspector-line", text }), detail));
  }

  overview() {
    const doc = this.doc;
    const facts = this.facts;
    const { security, talks, weight, storage, health } = facts.lines;
    const trackers = facts.trackers.sites.slice(0, 6).map(item => item.site);
    const talksDetail = facts.talksTo.length || trackers.length ? el(doc, "ul", { class: "lima-inspector-chips" },
      facts.talksTo.slice(0, 10).map(item => el(doc, "li", { text: `${item.site} · ${item.count}` })),
      trackers.map(site => el(doc, "li", { class: "lima-inspector-blocked", text: `${site} · blocked` }))) : null;
    return [
      this.row("lock", "Security", security.text, { tone: security.tone, detail: security.memory ? el(doc, "p", { class: "lima-inspector-sub", text: security.memory }) : null }),
      this.row("globe", "Who this page talks to", talks, { detail: talksDetail, go: "network" }),
      this.row("bolt", "Weight", weight, { go: "network" }),
      this.row("box", "Storage", storage, { go: "storage" }),
      this.row(health.tone === "ok" ? "check" : "warning", "Health", health.text, { tone: health.tone === "ok" ? "" : "caution", go: facts.health.failed ? "network" : facts.health.scriptErrors ? "console" : null }),
    ];
  }

  network() {
    const doc = this.doc;
    const facts = this.facts;
    const head = el(doc, "div", { class: "lima-inspector-toolbar" },
      el(doc, "p", { class: "lima-inspector-sub", text: `${plural(facts.weight.requests, "request")} · ${bytesText(facts.weight.bytes)}${facts.health.failed ? ` · ${plural(facts.health.failed, "failure")}` : ""}` }),
      el(doc, "button", { type: "button", class: "lima-inspector-button", onclick: () => this.reloadAndCapture() }, "Reload and Capture"));
    const note = el(doc, "p", { class: "lima-inspector-muted lima-inspector-note",
      text: facts.capturedCount ? "Statuses and headers come from Lima watching this tab while the inspector is open."
        : "From the page's own timings. Reload and Capture records every request's status, protocol and headers, in memory, until you close the inspector." });
    const groups = facts.groups.map(group => {
      const badges = [group.failed ? el(doc, "span", { class: "lima-inspector-badge", "data-tone": "bad", text: `${group.failed} failed` }) : null,
        group.repeated503 ? el(doc, "span", { class: "lima-inspector-badge", "data-tone": "bad", text: "503 again" }) : null,
        group.slow ? el(doc, "span", { class: "lima-inspector-badge", "data-tone": "caution", text: `${group.slow} slow` }) : null];
      const details = el(doc, "details", { class: "lima-inspector-group", "data-site": group.site, open: group.own || group.failed > 0 || facts.groups.length <= 3 },
        el(doc, "summary", {}, el(doc, "span", { class: "lima-inspector-group-site", text: group.site }),
          el(doc, "span", { class: "lima-inspector-muted", text: `${group.entries.length} · ${bytesText(group.transfer)}` }), badges),
        el(doc, "ol", { class: "lima-inspector-requests" }, group.entries.slice(0, 400).map(entry => this.requestRow(entry))));
      return details;
    });
    return [head, note, ...groups];
  }

  requestRow(entry) {
    const doc = this.doc;
    const flags = [entry.failed && "failed", entry.slow && "slow", entry.repeated503 && "repeated"].filter(Boolean).join(" ");
    const status = entry.error ? entry.error.replace(/_/g, " ") : entry.status ? String(entry.status) : "—";
    const item = el(doc, "li", { class: "lima-inspector-request", "data-flags": flags || null, "data-status": String(entry.status || ""), tabindex: "0" },
      el(doc, "span", { class: "lima-inspector-request-name", text: entry.url ? shortPath(entry.url) : `(${entry.type})`, title: entry.url || null }),
      el(doc, "span", { class: "lima-inspector-request-status", text: status }),
      el(doc, "span", { class: "lima-inspector-muted", text: httpVersion(entry.protocol).replace("HTTP/", "") || "", title: httpVersion(entry.protocol) || null }),
      el(doc, "span", { class: "lima-inspector-muted", text: entry.type }),
      el(doc, "span", { class: "lima-inspector-num", text: entry.transfer || entry.size ? bytesText(entry.transfer || entry.size) : "" }),
      el(doc, "span", { class: "lima-inspector-num", text: entry.duration ? msText(entry.duration) : "" }));
    const toggle = () => {
      const open = item.nextElementSibling?.classList.contains("lima-inspector-request-detail");
      if (open) { item.nextElementSibling.remove(); return; }
      const headers = (entry.responseHeaders ?? []).map(({ name, value }) => `${name}: ${SENSITIVE.test(name) ? "(hidden)" : value}`);
      item.after(el(doc, "li", { class: "lima-inspector-request-detail" },
        el(doc, "code", { text: [`${entry.method} ${entry.url || "(address not kept)"}`, `${status} ${entry.statusText} ${httpVersion(entry.protocol)}`.trim(),
          entry.fromCache ? "From the cache" : "", ...headers].filter(Boolean).join("\n") }),
        entry.url ? el(doc, "button", { type: "button", class: "lima-inspector-link", onclick: () => copyText(this.win, entry.url, "Copied the address") }, "Copy Address") : null));
    };
    item.addEventListener("click", toggle);
    item.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); } });
    return item;
  }

  async reloadAndCapture() {
    startCapture(this.browser);
    captures.get(this.browser)?.clear();
    this.waitingForLoad = true;
    this.keepScroll = false;
    this.body.replaceChildren(el(this.doc, "p", { class: "lima-inspector-muted", text: "Reloading and capturing…" }));
    this.browser.reloadWithFlags(Ci.nsIWebNavigation.LOAD_FLAGS_NONE);
  }

  console() {
    const doc = this.doc;
    const groups = this.facts.console;
    if (!groups.length) return el(doc, "p", { class: "lima-inspector-muted", text: "No errors or warnings on this page." });
    const all = el(doc, "div", { class: "lima-inspector-toolbar" },
      el(doc, "p", { class: "lima-inspector-sub", text: `${plural(this.facts.health.scriptErrors, "error")} · ${plural(this.facts.health.warnings, "warning")}` }),
      el(doc, "button", { type: "button", class: "lima-inspector-button", onclick: () => copyText(this.win, consoleText(groups, { url: this.facts.url }), "Copied the console for a developer") }, "Copy All"));
    return [all, el(doc, "ol", { class: "lima-inspector-console" }, groups.map(group => el(doc, "li", { class: "lima-inspector-message", "data-level": group.level },
      el(doc, "div", { class: "lima-inspector-message-head" },
        el(doc, "span", { class: "lima-inspector-badge", "data-tone": group.level === "error" ? "bad" : "caution", text: group.level === "error" ? "Error" : "Warning" }),
        group.count > 1 ? el(doc, "span", { class: "lima-inspector-muted", text: `×${group.count}` }) : null,
        el(doc, "span", { class: "lima-inspector-spacer" }),
        el(doc, "button", { type: "button", class: "lima-inspector-link", onclick: () => copyText(this.win, developerText(group, { url: this.facts.url }), "Copied for a developer") }, "Copy for Developer")),
      group.explanation ? el(doc, "div", { class: "lima-inspector-explain", "data-explain": group.explanation.id },
        el(doc, "strong", { text: group.explanation.title }), el(doc, "p", { text: `${group.explanation.plain} ${group.explanation.fix}` })) : null,
      el(doc, "code", { class: "lima-inspector-message-text", text: group.text }),
      group.source ? el(doc, "p", { class: "lima-inspector-muted", text: `${shortPath(group.source)}${group.line ? `:${group.line}` : ""}` }) : null)))];
  }

  pageSection() {
    const doc = this.doc;
    const page = this.facts.page;
    const kinds = structuredKinds({ jsonld: page.jsonld, og: page.og, recipe: page.recipe });
    const field = (label, value) => (value ? el(doc, "div", { class: "lima-inspector-field" }, el(doc, "dt", { text: label }), el(doc, "dd", { text: value })) : null);
    const ogRows = Object.entries({ ...page.og, ...page.twitter }).slice(0, 40);
    return [
      el(doc, "dl", { class: "lima-inspector-fields" }, field("Title", page.title), field("Description", page.description), field("Canonical", page.canonical),
        field("Language", page.lang || "Not given"), field("Feeds", page.feeds.map(feed => feed.title || feed.href).join(", "))),
      kinds.length ? el(doc, "div", { class: "lima-inspector-kinds" }, kinds.map(kind => el(doc, "section", { class: "lima-inspector-card", "data-kind": kind.kind },
        glyph(doc, { article: "reader", product: "box", recipe: "recipe", event: "calendar" }[kind.kind] ?? "file"),
        el(doc, "div", { class: "lima-inspector-card-text" }, el(doc, "div", { class: "lima-inspector-card-title" }, el(doc, "span", { text: `${kind.kind[0].toUpperCase()}${kind.kind.slice(1)}` })),
          el(doc, "p", { class: "lima-inspector-line", text: kind.title }),
          el(doc, "p", { class: "lima-inspector-sub", text: kind.details.map(([label, value]) => `${label}: ${value}`).join(" · ") }))))) : null,
      el(doc, "h3", { text: "Outline" }),
      page.headings.length ? el(doc, "pre", { class: "lima-inspector-outline", text: outlineText(page.headings) }) : el(doc, "p", { class: "lima-inspector-muted", text: "No headings." }),
      ogRows.length ? el(doc, "h3", { text: "Open Graph" }) : null,
      ogRows.length ? el(doc, "dl", { class: "lima-inspector-fields" }, ogRows.map(([key, value]) => field(key, value))) : null,
      el(doc, "h3", { text: "Contents" }),
      el(doc, "ul", { class: "lima-inspector-list" },
        this.exportItem(`${plural(page.links.length, "link")} (${page.links.filter(link => link.external).length} to other sites)`, "links", !page.links.length),
        this.exportItem(plural(page.images.length, "image"), "images", !page.images.length),
        page.tables.map((table, index) => this.exportItem(`Table ${index + 1}${table.caption ? `: ${table.caption}` : ""} · ${table.total} rows × ${table.width}`, `table-${index}`))),
    ];
  }

  exportItem(label, id, disabled = false) {
    const doc = this.doc;
    return el(doc, "li", { class: "lima-inspector-list-row" }, el(doc, "span", { text: label }),
      disabled ? null : el(doc, "button", { type: "button", class: "lima-inspector-link", "data-export": id, onclick: () => this.export(id) }, "Save"));
  }

  technology() {
    const doc = this.doc;
    const tech = this.facts.technology;
    const field = (label, value) => el(doc, "div", { class: "lima-inspector-field" }, el(doc, "dt", { text: label }), el(doc, "dd", { text: value || "Not said" }));
    return [
      el(doc, "dl", { class: "lima-inspector-fields" }, field("Server", tech.server), field("CDN", tech.cdn.join(", ") || "None seen"),
        field("HTTP", [tech.http, tech.altSvc].filter(Boolean).join(" · ")), tech.poweredBy ? field("Powered by", tech.poweredBy) : null),
      el(doc, "h3", { text: "Built with" }),
      tech.frameworks.length ? el(doc, "ul", { class: "lima-inspector-list" }, tech.frameworks.map(item => el(doc, "li", { class: "lima-inspector-list-row", "data-framework": item.name },
        el(doc, "span", {}, el(doc, "strong", { text: `${item.name}${item.version ? ` ${item.version}` : ""}` }), el(doc, "span", { class: "lima-inspector-muted", text: ` · ${item.kind}` })),
        el(doc, "span", { class: "lima-inspector-muted", text: item.evidence }))))
        : el(doc, "p", { class: "lima-inspector-muted", text: "Nothing Lima recognises." }),
    ];
  }

  storage() {
    const doc = this.doc;
    const storage = this.facts.storage;
    const list = (title, items, render, empty) => [el(doc, "h3", { text: title }),
      items.length ? el(doc, "ul", { class: "lima-inspector-list" }, items.map(render)) : el(doc, "p", { class: "lima-inspector-muted", text: empty })];
    const remove = (kind, item, label) => el(doc, "button", { type: "button", class: "lima-inspector-link", "data-remove": kind, "aria-label": `Remove ${label}`,
      onclick: () => this.removeItem(kind, item, label) }, "Remove");
    const rowOf = (kind, item, label, detail) => el(doc, "li", { class: "lima-inspector-list-row", "data-kind": kind, "data-name": label },
      el(doc, "span", { class: "lima-inspector-cell" }, el(doc, "span", { text: label }), detail ? el(doc, "span", { class: "lima-inspector-muted", text: ` · ${detail}` }) : null),
      remove(kind, item, label));
    const expires = cookie => (cookie.session ? "until you quit" : `until ${new Date(cookie.expires).toLocaleDateString()}`);
    return [
      el(doc, "p", { class: "lima-inspector-sub", text: `${this.facts.lines.storage}${storage.usage ? ` · ${bytesText(storage.usage)} stored by the site` : ""}` }),
      ...list("Permissions", storage.permissions, permission => rowOf("permission", permission, permission.label, permission.stateLabel), "No permissions changed for this site."),
      ...list("Cookies", storage.cookies, cookie => rowOf("cookie", cookie, cookie.name, `${cookie.host} · ${bytesText(cookie.size)} · ${expires(cookie)}`), "No cookies."),
      ...list("Local storage", storage.local, item => rowOf("local", item, item.name, bytesText(item.size)), "Nothing in local storage."),
      ...(storage.session.length ? list("Session storage", storage.session, item => rowOf("session", item, item.name, bytesText(item.size)), "") : []),
      ...list("IndexedDB", storage.indexedDB, item => rowOf("indexedDB", item, item.name, item.version ? `version ${item.version}` : ""), "No databases."),
      ...(storage.caches.length ? list("Offline caches", storage.caches, item => rowOf("caches", item, item.name, plural(item.count, "entry", "entries")), "") : []),
      ...list("Service workers", storage.serviceWorkers, worker => rowOf("serviceWorker", worker, worker.scope, ""), "No service workers."),
      el(doc, "h3", { text: "Cache" }),
      el(doc, "ul", { class: "lima-inspector-list" }, rowOf("httpCache", null, storage.httpCache ? `${bytesText(storage.httpCache.bytes)} in ${plural(storage.httpCache.count, "file")}` : "Couldn't measure", "")),
    ];
  }

  async removeItem(kind, item, label) {
    const browser = this.browser;
    try {
      if (kind === "cookie") Services.cookies.remove(item.host, item.name, item.path, item.originAttributes);
      else if (kind === "permission") lazy.SitePermissions.removeFromPrincipal(browser.contentPrincipal, item.id, browser);
      else if (kind === "serviceWorker") {
        const manager = Cc["@mozilla.org/serviceworkers/manager;1"].getService(Ci.nsIServiceWorkerManager);
        await new Promise(resolve => manager.unregister(item.principal, {
          QueryInterface: ChromeUtils.generateQI(["nsIServiceWorkerUnregisterCallback"]), unregisterSucceeded: resolve, unregisterFailed: resolve }, item.scope));
      } else if (kind === "httpCache") {
        await new Promise(resolve => Services.clearData.deleteDataFromSite(baseDomain(this.facts.host), {}, true,
          Ci.nsIClearDataService.CLEAR_NETWORK_CACHE | Ci.nsIClearDataService.CLEAR_IMAGE_CACHE, resolve));
      } else {
        const answer = await actorFor(browser).sendQuery("inspect:remove", { kind, name: item.name });
        if (answer === "blocked") throw new Error("The page still has it open. Close other tabs of this site and try again.");
        if (!answer) throw new Error("It couldn't be removed.");
      }
      lazy.showToast(this.win, { title: `Removed ${label}`, detail: "Reload the page if it misbehaves.", duration: 4000 });
    } catch (error) {
      lazy.showToast(this.win, { title: `Couldn't remove ${label}`, detail: String(error?.message ?? error), tone: "bad" });
    }
    this.keepScroll = true;
    await this.refresh();
  }

  media() {
    const doc = this.doc;
    const { images, videos } = this.facts.media;
    const save = (src, label) => el(doc, "button", { type: "button", class: "lima-inspector-link", "data-save": src, onclick: () => this.saveMedia(src, label) }, "Save");
    const imageRows = images.map(image => el(doc, "li", { class: "lima-inspector-list-row", "data-src": image.src },
      el(doc, "span", { class: "lima-inspector-cell" }, el(doc, "span", { text: shortPath(image.src) }),
        el(doc, "span", { class: "lima-inspector-muted", text: ` · ${[image.mime.replace(/^image\//, "") || image.type, image.width ? `${image.width}×${image.height}` : "",
          image.bytes ? bytesText(image.bytes) : "", image.alt == null && !image.decorative ? "no alt text" : ""].filter(Boolean).join(" · ")}` })),
      image.src.startsWith("data:") ? null : save(image.src, "image")));
    const videoRows = videos.map(video => el(doc, "li", { class: "lima-inspector-list-row", "data-src": video.src },
      el(doc, "span", { class: "lima-inspector-cell" }, el(doc, "span", { text: video.src ? shortPath(video.src) : `(${video.kind})` }),
        el(doc, "span", { class: "lima-inspector-muted", text: ` · ${[video.kind, video.type, video.width ? `${video.width}×${video.height}` : "", video.duration ? msText(video.duration * 1000) : "",
          video.streamed ? "streamed, can't be saved" : ""].filter(Boolean).join(" · ")}` })),
      video.src && !video.streamed ? save(video.src, video.kind) : null));
    return [
      el(doc, "h3", { text: `Images (${images.length})` }),
      images.length ? el(doc, "ul", { class: "lima-inspector-list" }, imageRows) : el(doc, "p", { class: "lima-inspector-muted", text: "No images." }),
      el(doc, "h3", { text: `Video and audio (${videos.length})` }),
      videos.length ? el(doc, "ul", { class: "lima-inspector-list" }, videoRows) : el(doc, "p", { class: "lima-inspector-muted", text: "No video or audio." }),
    ];
  }

  async saveMedia(src, what) {
    try {
      const path = await LimaPageInspector.saveMedia(this.browser, src);
      savedToast(this.win, path, `the ${what}`);
    } catch (error) {
      lazy.showToast(this.win, { title: `Couldn't save the ${what}`, detail: String(error?.message ?? error), tone: "bad" });
    }
  }

  more() {
    const doc = this.doc;
    const facts = this.facts;
    const box = (key, label, note) => {
      const input = el(doc, "input", { type: "checkbox", "data-option": key, onchange: event => { this.options[key] = event.target.checked; this.bundle = null; } });
      input.checked = this.options[key];
      return el(doc, "label", { class: "lima-inspector-check" }, input, el(doc, "span", {}, el(doc, "span", { text: label }), el(doc, "small", { class: "lima-inspector-muted", text: note })));
    };
    const exports = exportsFor(this.browser, facts).filter(item => !item.bundleOnly && !item.table);
    const isPrivate = facts.private;
    return [
      el(doc, "h3", { text: "Accessibility" }),
      el(doc, "ul", { class: "lima-inspector-list lima-inspector-a11y" }, facts.accessibility.lines.map(line => el(doc, "li", { class: "lima-inspector-list-row", text: line }))),
      el(doc, "h3", { text: "Export" }),
      el(doc, "div", { class: "lima-inspector-options" },
        box("includeSensitive", "Include cookies and sign-in headers", "Off: cookies, Authorization and Cookie headers and tokens in addresses are taken out."),
        box("includeForms", "Include what's typed in forms", "Off: the page's form fields are saved empty.")),
      el(doc, "ul", { class: "lima-inspector-list" }, exports.map(item => this.exportItem(item.label, item.id))),
      el(doc, "h3", { text: "Diagnostics bundle" }),
      el(doc, "p", { class: "lima-inspector-sub", text: "Everything above in one zip. You see each part and its size first, and choose what goes in." }),
      el(doc, "div", { class: "lima-inspector-actions" },
        el(doc, "button", { type: "button", class: "lima-inspector-button", "data-action": "bundle", onclick: () => this.show("bundle") }, "Diagnostics Bundle…")),
      isPrivate ? el(doc, "p", { class: "lima-inspector-muted", text: "Send to Lima isn't available in private windows." }) : null,
      el(doc, "h3", { text: "Firefox" }),
      this.firefoxLink(),
    ];
  }

  firefoxLink() {
    return el(this.doc, "button", { type: "button", class: "lima-inspector-link lima-inspector-firefox", onclick: () => {
      const browser = this.browser;
      this.close({ focus: false });
      this.win.limaFirefoxPageInfo?.(null, null, null, null, browser);
    } }, "Firefox Page Info");
  }

  async export(id) {
    const facts = this.facts;
    const item = exportsFor(this.browser, facts).find(entry => entry.id === id);
    if (!item) return null;
    const button = this.body.querySelector(`[data-export="${id}"]`);
    if (button) { button.disabled = true; button.textContent = "Saving…"; }
    try {
      const data = await item.make(this.options);
      const extension = item.name.split(".").pop();
      const stem = item.name.replace(/^tables\//, "").replace(/\.[^.]+$/, "");
      const path = await saveToDownloads(exportName(facts.site, stem, extension), data);
      savedToast(this.win, path, item.label.replace(/ \(.*\)$/, "").toLowerCase().replace(/^pdf$/, "the PDF"));
      LimaPageInspector.lastSaved = path;
      return path;
    } catch (error) {
      lazy.showToast(this.win, { title: `Couldn't save ${item.label}`, detail: String(error?.message ?? error), tone: "bad" });
      log(`export ${id}: ${error}`);
      return null;
    } finally {
      if (button?.isConnected) { button.disabled = false; button.textContent = "Save"; }
    }
  }

  // MARK: The bundle

  bundleView() {
    const doc = this.doc;
    if (!this.bundle) {
      this.prepareBundle().catch(error => log(`bundle: ${error}`));
      return el(doc, "p", { class: "lima-inspector-muted", text: "Preparing the bundle…" });
    }
    const bundle = this.bundle;
    const total = el(doc, "p", { class: "lima-inspector-sub lima-inspector-bundle-total", role: "status" });
    const send = el(doc, "button", { type: "button", class: "lima-inspector-button", "data-action": "send", hidden: this.facts.private, onclick: () => this.sendBundle() }, "Send to Lima…");
    const save = el(doc, "button", { type: "button", class: "lima-inspector-button lima-inspector-primary", "data-action": "save", onclick: () => this.saveBundle() }, "Save Zip");
    const tally = () => {
      const size = bundle.size();
      total.textContent = `${plural(bundle.chosen().length, "part")} · about ${bytesText(size)}${size > ATTACH_LIMIT ? " · too large to send: untick the PDF, screenshot or page file" : ""}`;
      send.disabled = size > ATTACH_LIMIT || !bundle.chosen().length;
      save.disabled = !bundle.chosen().length;
    };
    const rows = bundle.parts.map(part => {
      const input = el(doc, "input", { type: "checkbox", "data-part": part.name, onchange: event => { part.chosen = event.target.checked; tally(); } });
      input.checked = part.chosen;
      input.disabled = !!part.error;
      return el(doc, "li", { class: "lima-inspector-list-row" },
        el(doc, "label", { class: "lima-inspector-check" }, input, el(doc, "span", {}, el(doc, "span", { text: part.name }),
          el(doc, "small", { class: "lima-inspector-muted", text: part.error ? `Couldn't make it: ${part.error}` : part.label }))),
        el(doc, "span", { class: "lima-inspector-num", text: part.error ? "" : bytesText(part.size) }));
    });
    tally();
    return [
      el(doc, "button", { type: "button", class: "lima-inspector-link", onclick: () => this.show("more") }, "‹ More"),
      el(doc, "h3", { text: "Diagnostics bundle" }),
      el(doc, "p", { class: "lima-inspector-sub", text: this.options.includeSensitive ? "Includes cookies and sign-in headers." : "Cookies, sign-in headers and tokens in addresses are taken out." }),
      el(doc, "p", { class: "lima-inspector-sub", text: this.options.includeForms ? "Includes what's typed in forms." : "Form fields are saved empty." }),
      el(doc, "ul", { class: "lima-inspector-list lima-inspector-bundle" }, rows),
      total,
      el(doc, "div", { class: "lima-inspector-actions" }, send, save),
    ];
  }

  async prepareBundle() {
    const generation = this.generation;
    const bundle = await LimaPageInspector.prepareBundle(this.browser, this.facts, this.options);
    if (generation !== this.generation || this.section !== "bundle") return;
    this.bundle = bundle;
    this.paint();
  }

  async saveBundle() {
    try {
      const zip = this.bundle.zip();
      const path = await saveToDownloads(exportName(this.facts.site, "diagnostics", "zip"), zip);
      LimaPageInspector.lastSaved = path;
      savedToast(this.win, path, "the diagnostics bundle");
    } catch (error) {
      lazy.showToast(this.win, { title: "Couldn't save the bundle", detail: String(error?.message ?? error), tone: "bad" });
    }
  }

  sendBundle() {
    const zip = this.bundle.zip();
    LimaPageInspector.attach(this.browser, this.facts.site, zip, this.bundle.chosen());
    const win = this.win;
    this.close({ focus: false });
    lazy.LimaOps.openReportIssue(win);
  }
}

const panels = new WeakMap();
let pending = null; // the bundle waiting for Report Issue

function relabel(doc) {
  for (const id of ["menu_pageInfo", "context-viewinfo"]) {
    const item = doc.getElementById(id);
    if (!item) continue;
    item.removeAttribute("data-l10n-id");
    item.setAttribute("label", "Inspect Page");
  }
}

/** The site panel's Inspect Page… beside Check Connection. */
function sitePanelLink(win) {
  const doc = win.document;
  const links = doc.querySelector(`#${SITE_PANEL} .lima-site-security-links`) ?? doc.getElementById("lima-site-overview");
  if (!links || links.querySelector("#lima-site-inspect")) return;
  const button = doc.createXULElement("toolbarbutton");
  button.id = "lima-site-inspect";
  button.className = "lima-site-overview-link";
  button.setAttribute("label", "Inspect Page…");
  button.addEventListener("command", () => {
    doc.getElementById(SITE_PANEL)?.hidePopup?.();
    LimaPageInspector.open(win).catch(error => log(`open: ${error}`));
  });
  links.append(button);
}

export const LimaPageInspector = {
  SECTIONS,
  lastSaved: null,

  register() {
    if (this.registered) return;
    this.registered = true;
    ChromeUtils.registerWindowActor(ACTOR, {
      parent: { esModuleURI: "resource://lima/actors/LimaInspectParent.sys.mjs" },
      child: { esModuleURI: "resource://lima/actors/LimaInspectChild.sys.mjs" },
      matches: ["http://*/*", "https://*/*", "file:///*"],
      messageManagerGroups: ["browsers"],
      safeForUntrustedWebProcess: true,
    });
  },

  /** A main window: ⌘I, the menus' Page Info and the site panel open the inspector. */
  install(win) {
    if (win.limaPageInspector || !win.BrowserCommands?.pageInfo) return;
    win.limaPageInspector = true;
    this.register();
    try { win.windowUtils.loadSheetUsingURIString(SHEET, win.windowUtils.AUTHOR_SHEET); } catch {}
    const original = win.BrowserCommands.pageInfo;
    // Firefox's window stays reachable from the inspector's More.
    win.limaFirefoxPageInfo = (...args) => original.apply(win.BrowserCommands, args);
    win.BrowserCommands.pageInfo = (documentURL, initialTab, imageElement, browsingContext, browser) => {
      const target = browser ?? win.gBrowser.selectedBrowser;
      const section = initialTab === "mediaTab" || imageElement ? "media" : null;
      this.toggle(win, { browser: target, section, focus: imageElement?.currentSrc ?? null, toggle: !section && !browser })
        .catch(error => log(`open: ${error}`));
    };
    relabel(win.document);
    // A closing window drops its tab's capture with the panel.
    win.addEventListener("unload", () => panels.get(win)?.close({ focus: false }), { once: true });
    win.document.l10n?.ready?.then(() => { if (!win.closed) relabel(win.document); }).catch(() => {});
    win.addEventListener("popupshowing", event => {
      if (event.target.id === SITE_PANEL) { try { sitePanelLink(win); } catch (error) { log(`site panel: ${error}`); } }
      if (event.target.id === "contentAreaContextMenu" || event.target.id === "menu_ToolsPopup") relabel(win.document);
    });
  },

  panelFor(win) { return panels.get(win) ?? null; },

  /** Opens the inspector over `browser`'s page (the selected tab by default). */
  async open(win, { browser = win.gBrowser.selectedBrowser, section = null, focus = null } = {}) {
    let panel = panels.get(win);
    if (panel && panel.browser !== browser) { panel.close({ focus: false }); panel = null; }
    if (!panel) { panel = new InspectorPanel(win, browser); panels.set(win, panel); }
    await panel.open(section, focus);
    return panel;
  },

  /** ⌘I: opens it, or closes it when it's already open on this tab. */
  async toggle(win, { browser = win.gBrowser.selectedBrowser, section = null, focus = null, toggle = true } = {}) {
    const panel = panels.get(win);
    if (toggle && panel?.isOpen && panel.browser === browser) { panel.close(); return null; }
    return this.open(win, { browser, section, focus });
  },

  close(win) { panels.get(win)?.close(); },

  gather,
  exportsFor,

  /** Every part of the bundle, made now, with its size: { parts, chosen(), size(), zip() }. */
  async prepareBundle(browser, facts, options = {}) {
    const parts = [];
    for (const item of exportsFor(browser, facts)) {
      const part = { id: item.id, name: item.name, label: item.label, chosen: true, data: null, size: 0, error: null };
      try {
        part.data = toBytes(await item.make(options));
        part.size = part.data.length;
      } catch (error) { part.error = String(error?.message ?? error); part.chosen = false; }
      parts.push(part);
    }
    const chosen = () => parts.filter(part => part.chosen && part.data);
    const readme = () => bundleReadme({ site: facts.site, parts: chosen(), includeSensitive: !!options.includeSensitive, includeForms: !!options.includeForms, version: version() });
    return {
      parts, chosen,
      size: () => zipStore([{ name: "README.txt", data: readme() }, ...chosen().map(part => ({ name: part.name, data: part.data }))]).length,
      zip: () => zipStore([{ name: "README.txt", data: readme() }, ...chosen().map(part => ({ name: part.name, data: part.data }))]),
    };
  },

  /** Saves a picture or video from the page into Downloads, as the page loads it. */
  async saveMedia(browser, src) {
    if (!/^(https?|blob):/.test(src) && !/^file:/.test(src)) throw new Error("That can't be saved.");
    let name = "download";
    try { name = decodeURIComponent(new URL(src).pathname.split("/").filter(Boolean).pop() || "download"); } catch {}
    name = name.replace(/[\\/:*?"<>|]+/g, "-").slice(0, 120) || "download";
    const folder = await downloadsFolder();
    let path = PathUtils.join(folder, name);
    const dot = name.lastIndexOf(".");
    for (let i = 2; await IOUtils.exists(path); i++) path = PathUtils.join(folder, dot > 0 ? `${name.slice(0, dot)} ${i}${name.slice(dot)}` : `${name} ${i}`);
    const win = browser.ownerDocument.defaultView;
    const download = await lazy.Downloads.createDownload({
      source: { url: src, isPrivate: lazy.PrivateBrowsingUtils.isWindowPrivate(win), userContextId: browser.getAttribute("usercontextid") | 0,
        loadingPrincipal: browser.contentPrincipal, referrerInfo: null },
      target: path,
    });
    const list = await lazy.Downloads.getList(lazy.Downloads.ALL);
    await list.add(download);
    await download.start();
    return path;
  },

  /** Send to Lima: the bundle waits for Report Issue (ten minutes, memory only). */
  attach(browser, site, zip, parts) {
    pending = { site, name: exportName(site, "diagnostics", "zip"), data: zip, at: Date.now(), parts: parts.map(part => ({ name: part.name, size: part.size })) };
  },

  /** Report Issue's attachment: { name, type, data (base64), size, site, parts } or null. */
  attachment() {
    if (!pending || Date.now() - pending.at > 10 * 60 * 1000) { pending = null; return null; }
    return { name: pending.name, type: "application/zip", data: base64(pending.data), size: pending.data.length, site: pending.site, parts: pending.parts };
  },

  dropAttachment() { pending = null; },

  /** ⌘K. */
  commands() {
    return [
      { id: "inspect-page", title: "Inspect Page", icon: "search", group: "Window", order: 8.4, contexts: ["page"], shortcut: "⌘I",
        description: "Security, who the page talks to, weight, storage, network, console, technology and exports for this page",
        aliases: ["page info", "view page info", "page inspector", "inspector", "network log", "har", "console errors", "cookies", "what is this site built with",
          "accessibility check", "diagnostics bundle", "save page as pdf", "full page screenshot"],
        available: ctx => inspectable(ctx?.win?.gBrowser?.selectedBrowser),
        run: async ctx => { await this.open(ctx.win); return undefined; } },
    ];
  },
};

