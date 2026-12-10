/* Scrub through a tab's past (Remember what you read → J2; off until you turn
 * it on). Each tab keeps up to 24 snapshots of itself: a small picture, the
 * start of its text, where you'd scrolled and what you'd typed into its
 * forms (Firefox's own session store collectors), taken when a page settles,
 * after a long scroll and as you leave it. The tab's context menu, a
 * long-press on Back and ⌘K open the scrubber; choosing a snapshot goes back
 * to it in the tab's history and puts the scroll and the form back.
 *
 * Snapshots live in this process's memory, compressed, and go with the tab.
 * When you close a tab, Browsing Rewind keeps its page, and its last eight
 * snapshots are kept with it, sealed in the runtime, for as long as Rewind
 * keeps closed pages; the scrubber offers them for that address. Never for
 * private windows, the vault, excluded containers or sites, or sign-in,
 * banking and health pages; never a password field. */

import { KEPT_PAST_LIMIT, PAST_LIMIT, addStop, agoText } from "resource://lima/ui/recall.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaPower: "resource://lima/LimaPower.sys.mjs",
  LimaRecall: "resource://lima/LimaRecall.sys.mjs",
  featuresFor: "resource://lima/LimaRecall.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const THUMB_W = 240, THUMB_H = 150;
const LONG_PRESS_MS = 420;
const PENDING_MS = 20_000;
/** tab → snapshots, oldest first. */
const pasts = new WeakMap();
/** Every tab with snapshots, so Clear History can reach them. */
const known = new Set();
/** browser → { url, scroll, formdata, until } to put back once it loads. */
const pending = new WeakMap();
let nextId = 1;

const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };
const withoutHash = url => String(url ?? "").replace(/#.*$/, "");

// MARK: Packing

async function gzip(win, text) {
  const stream = new win.Blob([text]).stream().pipeThrough(new win.CompressionStream("gzip"));
  return new Uint8Array(await new win.Response(stream).arrayBuffer());
}

async function gunzip(win, bytes) {
  const stream = new win.Blob([bytes]).stream().pipeThrough(new win.DecompressionStream("gzip"));
  return new win.Response(stream).text();
}

function base64(win, bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return win.btoa(binary);
}

const unbase64 = (win, text) => Uint8Array.from(win.atob(text), c => c.charCodeAt(0));

/** A small picture of the tab as it is on screen, or null. */
async function picture(win, tab) {
  try {
    if (!tab.selected || win.document.hidden || lazy.LimaPower.saving()) return null;
    const browser = tab.linkedBrowser;
    const global = browser?.browsingContext?.currentWindowGlobal;
    const width = browser?.clientWidth || 1200, height = browser?.clientHeight || 800;
    if (!global || width < 50 || height < 50) return null;
    const source = Math.min(height, width * THUMB_H / THUMB_W);
    const bitmap = await global.drawSnapshot(new win.DOMRect(0, 0, width, source), THUMB_W / width, "white");
    const canvas = win.document.createElementNS(HTML, "canvas");
    canvas.width = THUMB_W;
    canvas.height = THUMB_H;
    const context = canvas.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, THUMB_W, THUMB_H);
    context.drawImage(bitmap, 0, 0, THUMB_W, bitmap.height * THUMB_W / bitmap.width);
    bitmap.close?.();
    return canvas.toDataURL("image/webp", 0.6);
  } catch {
    return null;
  }
}

function history(browser) {
  const sh = browser?.browsingContext?.sessionHistory;
  if (!sh) return { sh: null, index: -1, entry: null };
  const index = sh.index;
  let entry = null;
  try { entry = sh.getEntryAtIndex(index)?.ID ?? null; } catch {}
  return { sh, index, entry };
}

const actorOf = browser => {
  try { return browser?.browsingContext?.currentWindowGlobal?.getActor(lazy.LimaRecall.ACTOR) ?? null; } catch { return null; }
};

export const LimaTabPast = {
  install(win) {
    if (win.limaTabPast) return;
    win.limaTabPast = true;
    try { win.windowUtils.loadSheetUsingURIString("resource://lima/recall.css", win.windowUtils.AUTHOR_SHEET); } catch {}
    win.gBrowser.tabContainer.addEventListener("TabClose", event => this.closed(win, event.target));
    this.addMenuItem(win);
    this.watchBackButton(win);
  },

  /** Every tab's snapshots go (Clear History, or the switch); with `matches`,
   * only those of matching addresses. */
  clear(matches = null) {
    for (const tab of [...known]) {
      if (!tab.isConnected) { known.delete(tab); continue; }
      if (!matches) { pasts.delete(tab); known.delete(tab); continue; }
      pasts.set(tab, (pasts.get(tab) ?? []).filter(stop => !matches(stop.url)));
    }
  },

  stops(tab) { return pasts.get(tab) ?? []; },

  /** A snapshot from the page (`stop`), or its last scroll and form as you
   * leave it (`leave`). */
  async stop(browser, kind, data) {
    const win = browser.ownerDocument?.defaultView;
    const tab = win?.gBrowser?.getTabForBrowser(browser);
    if (!tab || lazy.PrivateBrowsingUtils.isBrowserPrivate(browser)) return;
    const url = String(data.url ?? "");
    const packed = await gzip(win, JSON.stringify({ text: String(data.text ?? "").slice(0, 2000), scroll: data.scroll ?? null, formdata: data.formdata ?? null }));
    const hasForm = !!data.formdata && Object.keys(data.formdata).some(key => ["id", "xpath"].includes(key) && Object.keys(data.formdata[key] ?? {}).length);
    let stops = pasts.get(tab) ?? [];
    if (kind === "leave") {
      // As you leave: the newest snapshot of that page takes where you were.
      const at = stops.findLastIndex(stop => withoutHash(stop.url) === withoutHash(url));
      if (at < 0) return;
      stops = [...stops];
      stops[at] = { ...stops[at], packed, y: Number(data.y) || 0, depth: Number(data.depth) || 0, form: hasForm || stops[at].form };
      pasts.set(tab, stops);
      return;
    }
    const { index, entry } = history(browser);
    const thumb = await picture(win, tab);
    stops = addStop(pasts.get(tab) ?? [], { id: nextId++, at: Date.now(), kind, entry, index, url, title: String(data.title ?? "").slice(0, 200) || hostOf(url),
      y: Number(data.y) || 0, depth: Number(data.depth) || 0, form: hasForm, thumb, packed }, PAST_LIMIT);
    pasts.set(tab, stops);
    known.add(tab);
  },

  /** As a tab closes: its last snapshots stay with Browsing Rewind's page. */
  async closed(win, tab) {
    const stops = pasts.get(tab);
    pasts.delete(tab);
    known.delete(tab);
    if (!stops?.length || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    const url = lazy.tabURL(tab);
    if (!/^https?:/.test(url) || !lazy.featuresFor(tab.linkedBrowser, url).tabPast) return;
    try {
      const kept = stops.slice(-KEPT_PAST_LIMIT).map(stop => ({ ...stop, packed: base64(win, stop.packed) }));
      const packed = base64(win, await gzip(win, JSON.stringify(kept)));
      await lazy.LimaBridge.request("recall.past.keep", { url, title: tab.label, packed });
    } catch (error) {
      Services.console.logStringMessage(`[lima] tab past: ${error}`);
    }
  },

  /** Snapshots kept for `url` from a tab you closed. */
  async kept(win, url) {
    const past = await lazy.LimaBridge.request("recall.past.get", { url }).catch(() => null);
    if (!past?.packed) return [];
    try {
      const stops = JSON.parse(await gunzip(win, unbase64(win, past.packed)));
      return stops.map(stop => ({ ...stop, kept: true, entry: null, packed: unbase64(win, stop.packed) }));
    } catch { return []; }
  },

  takePending(browser, url) {
    const item = pending.get(browser);
    if (!item || withoutHash(item.url) !== withoutHash(url)) return null;
    pending.delete(browser);
    return item.until > Date.now() ? { scroll: item.scroll, formdata: item.formdata } : null;
  },

  /** Goes back to `stop` in `tab`: its place in the tab's history, then its
   * scroll and form contents. */
  async restore(win, tab, stop) {
    const browser = tab.linkedBrowser;
    let state = {};
    try { state = JSON.parse(await gunzip(win, stop.packed)); } catch {}
    const data = { scroll: state.scroll ?? null, formdata: state.formdata ?? null };
    const { sh, index } = history(browser);
    let target = -1;
    if (sh && stop.entry != null) {
      for (let i = 0; i < sh.count; i++) if (sh.getEntryAtIndex(i)?.ID === stop.entry) target = i;
    }
    if (sh && target < 0) {
      // The entry was replaced: the nearest entry with the same address.
      let best = Infinity;
      for (let i = 0; i < sh.count; i++) {
        if (withoutHash(sh.getEntryAtIndex(i)?.URI?.spec) === withoutHash(stop.url) && Math.abs(i - (stop.index ?? i)) < best) { best = Math.abs(i - (stop.index ?? i)); target = i; }
      }
    }
    if (target >= 0 && target === index) {
      await actorOf(browser)?.sendQuery("restore", data).catch(() => null);
      return "here";
    }
    pending.set(browser, { url: stop.url, ...data, until: Date.now() + PENDING_MS });
    if (target >= 0) { browser.gotoIndex(target); return "history"; }
    const userContextId = Number(tab.getAttribute("usercontextid")) || 0;
    browser.loadURI(Services.io.newURI(stop.url), { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({ userContextId }) });
    return "load";
  },

  // MARK: The scrubber

  async open(win, tab, anchor = null) {
    if (!tab || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
    const doc = win.document;
    const url = lazy.tabURL(tab);
    // A fresh snapshot of where you are now, when the page allows one.
    if (tab.selected && lazy.featuresFor(tab.linkedBrowser, url).tabPast) {
      const data = await actorOf(tab.linkedBrowser)?.sendQuery("snapshot", {}).catch(() => null);
      if (data) await this.stop(tab.linkedBrowser, "now", data);
    }
    // Snapshots kept from a tab you closed at this tab's first address come first.
    let stops = this.stops(tab);
    const first = stops[0]?.url ?? url;
    const before = /^https?:/.test(first) ? (await this.kept(win, first)).filter(stop => !stops.length || stop.at < stops[0].at) : [];
    stops = [...before, ...stops];
    const earlier = before.length;
    let panel = doc.getElementById("lima-tabpast-panel");
    if (!panel) {
      panel = doc.createXULElement("panel");
      panel.id = "lima-tabpast-panel";
      panel.setAttribute("type", "arrow");
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", "This tab's past");
      (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(panel);
    }
    const h = (tag, attrs = {}, ...children) => {
      const node = doc.createElementNS(HTML, tag);
      for (const [key, value] of Object.entries(attrs)) {
        if (value == null || value === false) continue;
        if (key === "text") node.textContent = value;
        else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value === true ? "" : value);
      }
      node.append(...children.flat().filter(Boolean));
      return node;
    };
    let chosen = stops.length - 1;
    const preview = h("div", { class: "tp-preview" });
    const caption = h("div", { class: "tp-caption", "aria-live": "polite" });
    const slider = h("input", { type: "range", class: "tp-slider", min: "0", max: String(Math.max(0, stops.length - 1)), value: String(chosen), step: "1",
      "aria-label": "Snapshot", disabled: stops.length < 2 });
    const go = h("button", { class: "tp-go", type: "button", disabled: !stops.length }, "Go Back to This");
    const strip = h("div", { class: "tp-strip", role: "listbox", "aria-label": "Snapshots" });
    const describe = stop => [stop.kept ? "before you closed it" : null, hostOf(stop.url), agoText(stop.at), stop.depth > 0.02 ? `${Math.round(stop.depth * 100)}% down` : "top of the page",
      stop.form ? "with what you typed" : null].filter(Boolean).join(" · ");
    const show = index => {
      chosen = Math.max(0, Math.min(stops.length - 1, index));
      const stop = stops[chosen];
      if (!stop) return;
      slider.value = String(chosen);
      preview.replaceChildren(stop.thumb ? h("img", { src: stop.thumb, alt: "" })
        : h("div", { class: "tp-blank" }, h("span", { text: hostOf(stop.url).slice(0, 1).toUpperCase() })));
      caption.replaceChildren(h("strong", { text: stop.title }), h("span", { text: describe(stop) }));
      for (const [i, button] of [...strip.children].entries()) button.setAttribute("aria-selected", String(i === chosen));
      strip.children[chosen]?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      go.textContent = chosen === stops.length - 1 && !stops[chosen].kept ? "Back to Here" : "Go Back to This";
    };
    strip.append(...stops.map((stop, i) => h("button", { type: "button", role: "option", class: "tp-stop", "aria-label": `${stop.title}, ${describe(stop)}`,
      "data-kept": stop.kept || null, onclick: () => show(i) }, stop.thumb ? h("img", { src: stop.thumb, alt: "" }) : h("span", { text: hostOf(stop.url).slice(0, 1).toUpperCase() }))));
    slider.addEventListener("input", () => show(Number(slider.value)));
    const choose = async () => {
      const stop = stops[chosen];
      if (!stop) return;
      panel.hidePopup();
      await this.restore(win, tab, stop);
    };
    go.addEventListener("click", choose);
    panel.onkeydown = event => {
      if (event.key === "Enter" && event.target.localName !== "button") { event.preventDefault(); choose(); }
      else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && event.target !== slider) {
        event.preventDefault();
        show(chosen + (event.key === "ArrowLeft" ? -1 : 1));
      }
    };
    const body = h("div", { class: "tp-panel" },
      h("div", { class: "tp-head" }, h("strong", { text: "This tab's past" }),
        h("span", { class: "tp-sub", text: stops.length ? `${stops.length} snapshot${stops.length === 1 ? "" : "s"}${earlier ? `, ${earlier} from before you closed it` : ""}, newest on the right`
          : "No snapshots yet. They're taken as pages load and as you scroll." })),
      stops.length ? [preview, caption, slider, strip] : null,
      h("div", { class: "tp-actions" }, h("button", { type: "button", class: "tp-cancel", onclick: () => panel.hidePopup() }, "Close"), stops.length ? go : null));
    panel.replaceChildren(body);
    show(chosen);
    panel.addEventListener("popupshown", () => (stops.length > 1 ? slider : go).focus?.(), { once: true });
    const target = anchor ?? doc.getElementById("back-button") ?? tab;
    panel.openPopup(target, "bottomleft topleft", 0, 0, false);
    return panel;
  },

  addMenuItem(win) {
    const doc = win.document;
    const menu = doc.getElementById("tabContextMenu");
    if (!menu || doc.getElementById("lima-tabctx-past")) return;
    const item = doc.createXULElement("menuitem");
    item.id = "lima-tabctx-past";
    item.setAttribute("label", "Scrub Through This Tab's Past…");
    item.classList.add("menuitem-iconic", "lima-menuitem");
    item.setAttribute("image", "resource://lima-ui/icons/menu/history.svg");
    item.addEventListener("command", () => {
      const tab = win.TabContextMenu?.contextTab;
      if (!tab) return;
      win.gBrowser.selectedTab = tab;
      this.open(win, tab);
    });
    menu.append(item);
    menu.addEventListener("popupshowing", event => {
      if (event.target !== menu) return;
      const tab = win.TabContextMenu?.contextTab;
      const url = tab ? lazy.tabURL(tab) : "";
      item.hidden = !tab || tab.multiselected || !/^https?:/.test(url) || !lazy.featuresFor(tab.linkedBrowser, url).tabPast;
    });
  },

  /** A long-press on Back opens the scrubber while the switch is on; a
   * right-click still shows Firefox's list of pages. */
  watchBackButton(win) {
    const doc = win.document;
    const button = doc.getElementById("back-button");
    if (!button) return;
    let timer = 0;
    let opened = 0;
    const cancel = () => { win.clearTimeout(timer); timer = 0; };
    button.addEventListener("mousedown", event => {
      if (event.button !== 0 || event.ctrlKey || !Services.prefs.getBoolPref("lima.recall.tabPast", false)) return;
      cancel();
      timer = win.setTimeout(() => {
        timer = 0;
        opened = Date.now();
        // Firefox's own hold menu, if it opened, gives way.
        doc.getElementById("backForwardMenu")?.hidePopup?.();
        this.open(win, win.gBrowser.selectedTab, button);
      }, LONG_PRESS_MS);
    }, true);
    for (const type of ["mouseup", "mouseleave", "dragstart"]) button.addEventListener(type, cancel, true);
    // The click that ends a long-press doesn't also go Back.
    button.addEventListener("click", event => {
      if (Date.now() - opened < 1500) { event.stopPropagation(); event.preventDefault(); opened = 0; }
    }, true);
    button.addEventListener("command", event => {
      if (Date.now() - opened < 1500) { event.stopPropagation(); event.preventDefault(); }
    }, true);
    doc.getElementById("backForwardMenu")?.addEventListener("popupshowing", event => {
      if (Date.now() - opened < 1500 && event.target.id === "backForwardMenu") event.preventDefault();
    });
  },
};
