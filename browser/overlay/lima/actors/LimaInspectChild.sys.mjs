/* The page inspector's page side (⌘I, LimaPageInspector). Made only when
 * the inspector asks; it reads the page and never changes it, except to
 * remove one storage item you chose. Everything it answers stays in the
 * browser until you export it. */

import { SIGNATURE_GLOBALS, SIGNATURE_MARKERS } from "resource://lima/ui/page-inspector.sys.mjs";

const recipes = () => ChromeUtils.importESModule("resource://lima/ui/recipe-detect.sys.mjs");

const LIMITS = { links: 3000, images: 600, media: 100, tables: 30, rows: 500, columns: 30, headings: 500, samples: 400, fields: 300, scripts: 300, jsonld: 30, console: 500 };
const clip = (text, length = 200) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, length);

function timingsOf(entry) {
  if (!entry || !(entry.requestStart > 0)) return null;
  const gap = (a, b) => (a > 0 && b > 0 && b >= a ? b - a : -1);
  return {
    blocked: gap(entry.fetchStart, entry.domainLookupStart),
    dns: gap(entry.domainLookupStart, entry.domainLookupEnd),
    connect: gap(entry.connectStart, entry.connectEnd),
    ssl: entry.secureConnectionStart > 0 ? gap(entry.secureConnectionStart, entry.connectEnd) : -1,
    send: 0,
    wait: gap(entry.requestStart, entry.responseStart),
    receive: gap(entry.responseStart, entry.responseEnd),
  };
}

function requestOf(entry, type) {
  return {
    url: entry.name, type: type ?? entry.initiatorType ?? "other", start: entry.startTime, duration: entry.duration,
    transfer: entry.transferSize ?? 0, size: entry.decodedBodySize ?? 0, encoded: entry.encodedBodySize ?? 0,
    protocol: entry.nextHopProtocol ?? "", status: entry.responseStatus ?? 0, mime: entry.contentType ?? "",
    fromCache: !entry.transferSize && entry.decodedBodySize > 0, timings: timingsOf(entry),
  };
}

function network(win) {
  const performance = win.performance;
  const navigation = performance.getEntriesByType("navigation")[0] ?? null;
  // The tab's icon is the browser's request, though Gecko times it for the page.
  const icons = new Set([...win.document.querySelectorAll("link[rel~='icon' i]")].map(link => link.href));
  const resources = performance.getEntriesByType("resource")
    .filter(entry => !(entry.initiatorType === "other" && (icons.has(entry.name) || /\/favicon\.ico(?:[?#]|$)/.test(entry.name))))
    .map(entry => requestOf(entry));
  return {
    timeOrigin: performance.timeOrigin,
    navigation: navigation ? {
      ...requestOf(navigation, "document"),
      domContentLoaded: navigation.domContentLoadedEventEnd || 0,
      load: navigation.loadEventEnd || 0,
    } : null,
    resources,
  };
}

function stringify(value) {
  try {
    if (value == null) return String(value);
    if (typeof value === "string") return value;
    if (typeof value !== "object") return String(value);
    if ("message" in value && "name" in value) return `${value.name}: ${value.message}`;
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    try { return String(value); } catch { return "[object]"; }
  }
}

/** Script errors and console calls for this page only (its inner window). */
function consoleMessages(innerWindowId) {
  const out = [];
  try {
    const { errorFlag, warningFlag, infoFlag } = Ci.nsIScriptError;
    for (const message of Services.console.getMessageArray() ?? []) {
      if (!(message instanceof Ci.nsIScriptError) || message.innerWindowID !== innerWindowId) continue;
      const level = (message.flags & warningFlag) ? "warn" : (message.flags & infoFlag) ? "info" : (message.flags & errorFlag) === errorFlag ? "error" : "error";
      out.push({ kind: "script", level, text: message.errorMessage, source: message.sourceName, line: message.lineNumber, column: message.columnNumber,
        category: message.category, time: message.microSecondTimeStamp ? message.microSecondTimeStamp / 1000 : message.timeStamp });
    }
  } catch {}
  try {
    const storage = Cc["@mozilla.org/consoleAPI-storage;1"].getService(Ci.nsIConsoleAPIStorage);
    for (const event of storage.getEvents(String(innerWindowId)) ?? []) {
      const level = event.level === "warning" ? "warn" : event.level;
      if (level !== "error" && level !== "warn" && level !== "assert") continue;
      if (level === "assert" && !(event.arguments?.length)) continue;
      out.push({ kind: "console", level: level === "assert" ? "error" : level, text: [...(event.arguments ?? [])].map(stringify).join(" ").slice(0, 4000),
        source: event.filename ?? "", line: event.lineNumber ?? 0, column: event.columnNumber ?? 0, category: `console.${event.level}`, time: event.timeStamp ?? 0 });
    }
  } catch {}
  return out.slice(-LIMITS.console);
}

function headings(doc) {
  const list = [];
  for (const node of doc.querySelectorAll("h1, h2, h3, h4, h5, h6, [role='heading'][aria-level]")) {
    if (list.length >= LIMITS.headings) break;
    const level = /^H[1-6]$/.test(node.tagName) ? Number(node.tagName[1]) : Number(node.getAttribute("aria-level")) || 2;
    list.push({ level: Math.max(1, Math.min(6, level)), text: clip(node.textContent, 160) });
  }
  return list;
}

function metaMap(doc, selector, attribute) {
  const out = {};
  for (const node of doc.querySelectorAll(selector)) {
    const name = (node.getAttribute(attribute) ?? "").toLowerCase();
    if (name && !(name in out)) out[name] = clip(node.getAttribute("content"), 400);
  }
  return out;
}

const shown = (win, node) => {
  try {
    if (!node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  } catch { return false; }
};

const typeOf = url => {
  const match = String(url ?? "").split(/[?#]/)[0].match(/\.([a-z0-9]{2,5})$/i);
  if (String(url).startsWith("data:")) return String(url).slice(5, String(url).indexOf(";")) || "data";
  return match ? match[1].toLowerCase() : "";
};

function tablesOf(doc) {
  const out = [];
  for (const table of doc.querySelectorAll("table")) {
    if (out.length >= LIMITS.tables) break;
    if (table.closest("table") !== table || table.querySelector("table")) continue;
    if (table.getAttribute("role") === "presentation") continue;
    const rows = [];
    for (const row of table.rows) {
      if (rows.length >= LIMITS.rows) break;
      rows.push([...row.cells].slice(0, LIMITS.columns).map(cell => clip(cell.textContent, 400)));
    }
    const width = Math.max(0, ...rows.map(row => row.length));
    // A layout table (one column, or a single row) isn't data.
    if (rows.length < 2 || width < 2) continue;
    let caption = clip(table.caption?.textContent ?? table.getAttribute("aria-label") ?? "", 80);
    if (!caption) {
      let previous = table.previousElementSibling;
      for (let i = 0; previous && i < 3 && !caption; i++, previous = previous.previousElementSibling) {
        if (/^H[1-6]$/.test(previous.tagName)) caption = clip(previous.textContent, 80);
      }
    }
    out.push({ caption, rows, width, total: table.rows.length });
  }
  return out;
}

/** Text samples for contrast: their colour and the backgrounds behind them. */
function contrastSamples(win, doc) {
  const samples = [];
  const seen = new Set();
  if (!doc.body) return samples;
  const walker = doc.createTreeWalker(doc.body, 4 /* SHOW_TEXT */);
  for (let node = walker.nextNode(); node && samples.length < LIMITS.samples; node = walker.nextNode()) {
    const element = node.parentElement;
    if (!element || seen.has(element) || !node.data.trim() || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION)$/.test(element.tagName)) continue;
    seen.add(element);
    if (!shown(win, element)) continue;
    const style = win.getComputedStyle(element);
    const backgrounds = [];
    let image = false;
    for (let at = element; at && at.nodeType === 1; at = at.parentElement) {
      const own = win.getComputedStyle(at);
      if (own.backgroundImage && own.backgroundImage !== "none") { image = true; break; }
      backgrounds.push(own.backgroundColor);
      if (/^rgb\(/.test(own.backgroundColor)) break; // opaque: nothing behind it shows
    }
    samples.push({ text: clip(node.data, 80), color: style.color, backgrounds, size: parseFloat(style.fontSize) || 16, weight: Number(style.fontWeight) || 400, image });
  }
  return samples;
}

function formFields(win, doc) {
  const out = [];
  for (const field of doc.querySelectorAll("input, select, textarea")) {
    if (out.length >= LIMITS.fields) break;
    const type = (field.getAttribute("type") ?? field.tagName).toLowerCase();
    if (["hidden", "submit", "button", "reset", "image"].includes(type) || !shown(win, field)) continue;
    const labelled = !!(field.labels?.length || field.getAttribute("aria-label")?.trim() || field.getAttribute("aria-labelledby") || field.getAttribute("title")?.trim());
    out.push({ type, name: clip(field.getAttribute("name") ?? field.id ?? "", 60), labelled, placeholder: clip(field.getAttribute("placeholder"), 60) });
  }
  return out;
}

function pageData(win, doc) {
  const url = doc.location.href;
  const pageHost = doc.location.hostname;
  const links = [];
  for (const anchor of doc.querySelectorAll("a[href], area[href]")) {
    if (links.length >= LIMITS.links) break;
    const href = anchor.href;
    if (!href || href.startsWith("javascript:")) continue;
    let external = false;
    try { external = new URL(href).hostname !== pageHost; } catch {}
    links.push({ href, text: clip(anchor.textContent || anchor.getAttribute("aria-label") || anchor.getAttribute("title"), 120), rel: anchor.getAttribute("rel") ?? "", external });
  }
  const images = [];
  for (const image of doc.querySelectorAll("img")) {
    if (images.length >= LIMITS.images) break;
    const src = image.currentSrc || image.src;
    if (!src) continue;
    const role = (image.getAttribute("role") ?? "").toLowerCase();
    images.push({ src, alt: image.hasAttribute("alt") ? clip(image.getAttribute("alt"), 200) : null,
      decorative: role === "presentation" || role === "none" || image.getAttribute("aria-hidden") === "true" || !shown(win, image) && image.width <= 1,
      width: image.naturalWidth || 0, height: image.naturalHeight || 0, shownWidth: image.width || 0, shownHeight: image.height || 0, type: typeOf(src) });
  }
  const media = [];
  for (const item of doc.querySelectorAll("video, audio")) {
    if (media.length >= LIMITS.media) break;
    const src = item.currentSrc || item.src || item.querySelector("source[src]")?.src || "";
    media.push({ kind: item.localName, src, streamed: src.startsWith("blob:") || src.startsWith("mediasource:"), poster: item.poster || "",
      width: item.videoWidth || 0, height: item.videoHeight || 0, duration: Number.isFinite(item.duration) ? item.duration : 0,
      type: item.querySelector("source[type]")?.getAttribute("type") || typeOf(src) });
  }
  const jsonld = [];
  for (const script of doc.querySelectorAll('script[type*="ld+json" i]')) {
    if (jsonld.length >= LIMITS.jsonld) break;
    const text = script.textContent ?? "";
    if (text.length > 400_000) continue;
    const parsed = recipes().parseJSONLD(text);
    if (parsed) jsonld.push(parsed);
  }
  let recipe = null;
  try {
    const found = recipes().detectRecipe(doc, { url });
    if (found) recipe = { title: found.title, servings: found.servings ?? found.yieldText ?? "", ingredients: found.ingredients.map(item => clip(item.name ?? item.text ?? "", 60)) };
  } catch {}
  return {
    url, title: clip(doc.title, 300), lang: doc.documentElement?.lang ?? "",
    description: clip(doc.querySelector('meta[name="description" i]')?.getAttribute("content"), 500),
    canonical: doc.querySelector('link[rel="canonical" i]')?.href ?? "",
    feeds: [...doc.querySelectorAll('link[rel~="alternate" i][type*="rss" i], link[rel~="alternate" i][type*="atom" i], link[rel~="alternate" i][type*="feed+json" i]')]
      .slice(0, 20).map(link => ({ title: clip(link.title, 120), href: link.href, type: link.type })),
    headings: headings(doc),
    og: { ...metaMap(doc, 'meta[property^="og:" i], meta[property^="article:" i], meta[property^="product:" i]', "property") },
    twitter: metaMap(doc, 'meta[name^="twitter:" i]', "name"),
    jsonld, recipe, links, images, media, tables: tablesOf(doc),
  };
}

function technology(win, doc) {
  const page = win.wrappedJSObject;
  const globals = [];
  for (const name of SIGNATURE_GLOBALS) {
    try { if (name in page && page[name] != null) globals.push(name); } catch {}
  }
  const versions = {};
  const read = (name, get) => { try { const value = get(); if (typeof value === "string" || typeof value === "number") versions[name] = String(value).slice(0, 24); } catch {} };
  read("React", () => page.React?.version);
  read("Vue", () => page.Vue?.version);
  read("jQuery", () => page.jQuery?.fn?.jquery);
  read("Next.js", () => page.next?.version);
  read("Angular", () => doc.querySelector("[ng-version]")?.getAttribute("ng-version"));
  const markers = SIGNATURE_MARKERS.filter(selector => { try { return !!doc.querySelector(selector); } catch { return false; } });
  return {
    globals, versions, markers,
    scripts: [...doc.querySelectorAll("script[src]")].slice(0, LIMITS.scripts).map(script => script.src),
    generator: clip(doc.querySelector('meta[name="generator" i]')?.getAttribute("content"), 120),
  };
}

function storageOf(win) {
  const read = area => {
    try {
      const store = win[area];
      const out = [];
      for (let i = 0; i < store.length && out.length < 500; i++) {
        const key = store.key(i);
        const value = store.getItem(key) ?? "";
        out.push({ name: key, size: (key.length + value.length) * 2 });
      }
      return out;
    } catch { return []; }
  };
  return { local: read("localStorage"), session: read("sessionStorage") };
}

async function asyncStorage(win) {
  let indexedDB = [];
  try { indexedDB = (await win.indexedDB.databases()).map(db => ({ name: db.name, version: db.version })); } catch {}
  const caches = [];
  try {
    if (win.isSecureContext && win.caches) {
      for (const name of (await win.caches.keys()).slice(0, 50)) {
        let count = 0;
        try { count = (await (await win.caches.open(name)).keys()).length; } catch {}
        caches.push({ name, count });
      }
    }
  } catch {}
  return { indexedDB, caches };
}

const PROTECTED_VALUE_TYPES = new Set(["submit", "button", "reset", "image"]);

/** The page as one file's parts: its HTML with scripts removed and every
 * address absolute, its style sheets (text, or an address to fetch) and the
 * pictures to embed. Form contents are left out unless `includeForms`. */
function snapshot(win, doc, { includeForms = false } = {}) {
  const clone = doc.documentElement.cloneNode(true);
  const resources = [];
  const resource = url => {
    if (!url || url.startsWith("data:")) return url;
    let index = resources.indexOf(url);
    if (index < 0) { index = resources.length; resources.push(url); }
    return `lima-resource:${index}`;
  };
  // Form contents: the live values (only when asked), or none at all.
  const liveFields = [...doc.querySelectorAll("input, textarea, select")];
  const clonedFields = [...clone.querySelectorAll("input, textarea, select")];
  clonedFields.forEach((field, index) => {
    const live = liveFields[index];
    const type = (field.getAttribute("type") ?? "").toLowerCase();
    if (field.localName === "input" && PROTECTED_VALUE_TYPES.has(type)) return;
    if (!includeForms) {
      field.removeAttribute("value");
      field.removeAttribute("checked");
      if (field.localName === "textarea") field.textContent = "";
      if (field.localName === "select") for (const option of field.querySelectorAll("option[selected]")) option.removeAttribute("selected");
      return;
    }
    if (!live) return;
    if (field.localName === "textarea") field.textContent = live.value;
    else if (field.localName === "select") [...field.options].forEach((option, i) => option.toggleAttribute("selected", !!live.options[i]?.selected));
    else if (type === "checkbox" || type === "radio") field.toggleAttribute("checked", live.checked);
    else if (type !== "password" && type !== "file") field.setAttribute("value", live.value);
  });
  // Scripts, inline handlers and frames don't belong in an offline copy.
  for (const node of clone.querySelectorAll("script, noscript, iframe, frame, object, embed, base, link[rel~='preload' i], link[rel~='modulepreload' i], link[rel~='prefetch' i]")) node.remove();
  for (const node of clone.querySelectorAll("*")) {
    for (const attribute of [...node.attributes]) {
      if (/^on/i.test(attribute.name) || (/^(href|src|action|formaction)$/i.test(attribute.name) && /^\s*javascript:/i.test(attribute.value))) node.removeAttribute(attribute.name);
    }
  }
  // Addresses: absolute, and pictures embedded.
  const liveImages = [...doc.querySelectorAll("img")];
  [...clone.querySelectorAll("img")].forEach((image, index) => {
    const live = liveImages[index];
    const src = live?.currentSrc || live?.src || image.getAttribute("src");
    image.removeAttribute("srcset");
    image.removeAttribute("sizes");
    image.removeAttribute("loading");
    if (src) image.setAttribute("src", resource(new URL(src, doc.baseURI).href));
  });
  for (const source of clone.querySelectorAll("picture > source")) source.remove();
  for (const node of clone.querySelectorAll("[href]")) {
    if (node.localName === "link" && /stylesheet/i.test(node.getAttribute("rel") ?? "")) continue;
    try { node.setAttribute("href", new URL(node.getAttribute("href"), doc.baseURI).href); } catch {}
  }
  for (const node of clone.querySelectorAll("video[src], audio[src], source[src], track[src]")) {
    try { node.setAttribute("src", new URL(node.getAttribute("src"), doc.baseURI).href); } catch {}
  }
  for (const node of clone.querySelectorAll("video[poster]")) {
    try { node.setAttribute("poster", resource(new URL(node.getAttribute("poster"), doc.baseURI).href)); } catch {}
  }
  for (const node of clone.querySelectorAll("link[rel~='icon' i]")) {
    try { node.setAttribute("href", resource(new URL(node.getAttribute("href"), doc.baseURI).href)); } catch {}
  }
  // Style sheets: every sheet's rules in place of its <link> or <style>.
  const sheets = [];
  for (const sheet of doc.styleSheets) {
    let text = null;
    try { text = [...sheet.cssRules].map(rule => rule.cssText).join("\n"); } catch {}
    sheets.push({ href: sheet.href ?? "", base: sheet.href || doc.baseURI, text, media: sheet.media?.mediaText ?? "" });
  }
  for (const node of clone.querySelectorAll("style, link[rel~='stylesheet' i]")) node.remove();
  const head = clone.querySelector("head") ?? clone.insertBefore(doc.createElement("head"), clone.firstChild);
  sheets.forEach((sheet, index) => {
    const style = doc.createElement("style");
    if (sheet.media) style.setAttribute("media", sheet.media);
    style.textContent = `/*lima-sheet:${index}*/`;
    head.append(style);
  });
  for (const meta of clone.querySelectorAll("meta[charset], meta[http-equiv]")) meta.remove();
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  head.prepend(charset);
  const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : "<!DOCTYPE html>";
  return { html: `${doctype}\n<!-- Saved by Lima from ${doc.location.href.replace(/--/g, "%2D%2D")} on ${new Date().toISOString()} -->\n${clone.outerHTML}`, sheets, resources };
}

export class LimaInspectChild extends JSWindowActorChild {
  async receiveMessage({ name, data }) {
    const win = this.contentWindow;
    const doc = this.document;
    if (!win || !doc) return null;
    switch (name) {
      case "inspect:gather": {
        const innerWindowId = this.manager.innerWindowId;
        const sync = storageOf(win);
        const later = await asyncStorage(win);
        return {
          url: doc.location.href, title: doc.title, contentType: doc.contentType, characterSet: doc.characterSet,
          network: network(win), console: consoleMessages(innerWindowId), page: pageData(win, doc), technology: technology(win, doc),
          accessibility: { samples: contrastSamples(win, doc), fields: formFields(win, doc) },
          storage: { ...sync, ...later },
          size: { width: Math.max(doc.documentElement.scrollWidth, win.innerWidth), height: Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight ?? 0, win.innerHeight) },
        };
      }
      case "inspect:console":
        return consoleMessages(this.manager.innerWindowId);
      case "inspect:network":
        return network(win);
      case "inspect:size":
        return { width: Math.max(doc.documentElement.scrollWidth, win.innerWidth), height: Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight ?? 0, win.innerHeight) };
      case "inspect:snapshot":
        return snapshot(win, doc, { includeForms: !!data?.includeForms });
      case "inspect:remove": {
        const { kind, name: item } = data ?? {};
        if (kind === "local" || kind === "session") { win[kind === "local" ? "localStorage" : "sessionStorage"].removeItem(String(item)); return true; }
        if (kind === "indexedDB") {
          return new Promise(resolve => {
            const request = win.indexedDB.deleteDatabase(String(item));
            request.onsuccess = () => resolve(true);
            request.onerror = () => resolve(false);
            request.onblocked = () => resolve("blocked");
          });
        }
        if (kind === "caches") return win.caches.delete(String(item));
        return false;
      }
    }
    return null;
  }
}
