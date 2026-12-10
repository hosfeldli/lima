/* Pop Out This Part: any part of a page, live, in a small always-on-top
 * window (LimaPageParts picks it).
 *
 * The window (chrome://lima/content/popout.xhtml) holds a second view of
 * the same page: the same address loaded again in a new browser, in the same
 * container (so you're signed in there too) and, where the site allows, the
 * same process. That browser keeps the size of the tab's page, so the page
 * lays out exactly as it did, and is moved and scaled with a CSS transform
 * so only the part shows. The page's actor (LimaPagePartChild part:track)
 * keeps the part in view and reports its rectangle whenever the page lays
 * out again; the transform follows. The window resizes freely and zooms
 * the part to fit (or shows it at actual size).
 *
 * A page that can't load twice (the part isn't there the second time, as
 * after a form was sent) falls back to pictures of the tab itself
 * (drawSnapshot), redrawn every second while the tab is open.
 *
 * It floats like Picture-in-Picture (the window's "alwaysontop" feature),
 * and joins the Space you're on like Mini Lima (LimaMiniPanel). */

import { clipTransform, fitZoom, popoutSize, rectMoved } from "resource://lima/ui/page-parts.sys.mjs";
import { LimaMiniPanel } from "resource://lima/LimaMiniPanel.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  actorOf: "resource://lima/LimaPageParts.sys.mjs",
});

const URL_ = "chrome://lima/content/popout.xhtml";
const SNAPSHOT_MS = 1000;
const FIND_MS = 10_000;
const popouts = new Set();
const byBrowser = new WeakMap();

function log(message) {
  Services.console.logStringMessage(`[lima] popout: ${message}`);
}

const hostOf = url => { try { return new URL(url).host; } catch { return ""; } };

class Popout {
  constructor(opener, source, part, { url, userContextId }) {
    this.opener = opener;
    this.source = source;
    this.sourceTab = opener?.gBrowser?.getTabForBrowser(source) ?? null;
    this.part = part;
    this.url = url;
    this.userContextId = userContextId;
    this.rect = { ...part.rect };
    this.viewport = { ...part.viewport };
    this.fit = true;
    this.mode = "loading";
    this.updates = 0;
  }

  async open() {
    const size = popoutSize(this.rect);
    const opener = this.opener;
    const left = Math.round(opener.screenX + opener.outerWidth - size.width - 40);
    const top = Math.round(opener.screenY + 80);
    const features = `chrome,dialog=no,titlebar,close,resizable,minimizable,alwaysontop,width=${size.width},height=${size.height},left=${left},top=${top}`;
    const win = Services.ww.openWindow(null, URL_, "_blank", features, null);
    this.win = win;
    win.limaPopout = this;
    LimaPagePopout.lastOpening = this;
    if (win.document.readyState !== "complete" || win.document.documentURI !== URL_) {
      await new Promise(resolve => win.addEventListener("load", resolve, { once: true }));
    }
    // On the Space you're looking at, over a full-screen app, floating.
    try { win.limaPopoutPanel = LimaMiniPanel.prepare(win, { floating: true }); } catch (error) { log(`panel: ${error}`); }
    const doc = win.document;
    const root = doc.documentElement;
    root.setAttribute("lima-theme", lazy.LimaAppearance.theme());
    const unwatch = lazy.LimaAppearance.subscribe(theme => root.setAttribute("lima-theme", theme));
    doc.title = `${this.part.label || this.part.tag} · ${hostOf(this.url)}`;
    this.stage = doc.getElementById("lima-popout-stage");
    this.buildBar(doc);
    this.note = doc.createElement("div");
    this.note.className = "lima-popout-note";
    this.note.hidden = true;
    root.append(this.note);
    win.addEventListener("resize", () => this.layout());
    win.addEventListener("keydown", event => {
      if (event.key === "Escape" || (event.metaKey && event.key === "w")) { event.preventDefault(); win.close(); }
      else if (event.metaKey && event.key === "0") { event.preventDefault(); this.setFit(!this.fit); }
    });
    win.addEventListener("unload", () => { unwatch(); this.closed(); }, { once: true });
    popouts.add(this);
    this.startLive();
    return this;
  }

  buildBar(doc) {
    const button = (label, title, run) => {
      const node = doc.createElement("button");
      node.textContent = label;
      node.title = title;
      node.addEventListener("click", run);
      return node;
    };
    this.fitButton = button("Fit", "Zoom to fit the window (⌘0)", () => this.setFit(!this.fit));
    this.fitButton.setAttribute("aria-pressed", "true");
    const bar = doc.createElement("div");
    bar.className = "lima-popout-bar";
    bar.append(this.fitButton, button("Open Page", "Show the page this came from", () => this.showPage()),
      button("Close", "Close (Esc)", () => this.win.close()));
    doc.documentElement.append(bar);
  }

  /** The page again, in a browser the size of the tab's page. */
  startLive() {
    const doc = this.win.document;
    const browser = doc.createXULElement("browser");
    for (const [name, value] of Object.entries({
      type: "content", remote: "true", maychangeremoteness: "true", messagemanagergroup: "browsers",
      nodefaultsrc: "true", disableglobalhistory: "true", usercontextid: String(this.userContextId),
      remoteType: this.source.remoteType || "web",
    })) browser.setAttribute(name, value);
    // The same browsing context group as the tab: the same process where
    // the site allows.
    const group = this.source.browsingContext?.group?.id;
    if (group) browser.setAttribute("initialBrowsingContextGroupId", String(group));
    Object.assign(browser.style, { width: `${this.viewport.width}px`, height: `${this.viewport.height}px` });
    this.stage.append(browser);
    this.browser = browser;
    byBrowser.set(browser, this);
    this.layout();
    const uri = Services.io.newURI(this.url);
    const principal = Services.scriptSecurityManager.createContentPrincipal(uri, { userContextId: this.userContextId });
    browser.loadURI(uri, { triggeringPrincipal: principal });
    this.trackWhenLoaded();
  }

  async trackWhenLoaded() {
    const deadline = Date.now() + FIND_MS + 15_000;
    // Until the page's document (and its actor) is there.
    while (!this.done && Date.now() < deadline) {
      const global = this.browser?.browsingContext?.currentWindowGlobal;
      if (global && !global.isInitialDocument && /^https?:/.test(global.documentURI?.spec ?? "")) break;
      await new Promise(resolve => this.win.setTimeout(resolve, 150));
    }
    if (this.done) return;
    let answer = null;
    try { answer = await lazy.actorOf(this.browser)?.sendQuery("part:track", { part: this.part, wait: FIND_MS }); } catch (error) { log(`track: ${error}`); }
    if (this.done) return;
    if (answer?.found) {
      this.mode = "live";
      if (answer.rect) this.moved({ rect: answer.rect });
      return;
    }
    this.startSnapshots();
  }

  /** The part's rectangle from the page (part:rect). */
  moved({ rect, viewport }) {
    if (!rect) return;
    if (viewport && (viewport.width !== this.viewport.width || viewport.height !== this.viewport.height)) this.viewport = { ...viewport };
    if (rectMoved(this.rect, rect) || this.updates === 0) this.updates++;
    this.rect = { ...rect };
    this.layout();
  }

  box() {
    return { width: this.win.innerWidth, height: this.win.innerHeight };
  }

  layout() {
    if (!this.win || this.win.closed) return;
    const box = this.box();
    this.zoom = this.fit ? fitZoom(this.rect, box) : 1;
    if (this.browser && this.mode !== "snapshot") {
      this.browser.style.transform = clipTransform(this.rect, this.zoom, this.fit ? box : null);
    }
  }

  setFit(fit) {
    this.fit = fit;
    this.fitButton?.setAttribute("aria-pressed", String(fit));
    this.layout();
  }

  /** Pictures of the tab itself, for a page that can't load twice. */
  startSnapshots() {
    this.mode = "snapshot";
    try { lazy.actorOf(this.browser)?.sendAsyncMessage("part:untrack"); } catch {}
    this.browser?.remove();
    this.browser = null;
    const canvas = this.win.document.createElement("canvas");
    this.stage.append(canvas);
    this.canvas = canvas;
    this.say("A picture of the page, updated every second");
    const draw = async () => {
      if (this.done) return;
      const global = this.source?.browsingContext?.currentWindowGlobal;
      if (!this.source?.isConnected || !global) { this.say("The page this came from was closed"); return; }
      try {
        const where = await lazy.actorOf(this.source)?.sendQuery("part:locate", { part: this.part });
        if (where?.found) this.rect = where.rect;
        const scroll = where?.scroll ?? this.part.scroll;
        const scale = (this.win.devicePixelRatio || 1) * Math.max(1, fitZoom(this.rect, this.box()));
        const bitmap = await global.drawSnapshot(new this.win.DOMRect(scroll.x + this.rect.x, scroll.y + this.rect.y, this.rect.width, this.rect.height), scale, "white");
        if (this.done) return;
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext("2d").drawImage(bitmap, 0, 0);
        bitmap.close?.();
        this.updates++;
      } catch (error) { log(`snapshot: ${error}`); }
      this.timer = this.win.setTimeout(draw, SNAPSHOT_MS);
    };
    draw();
  }

  say(text) {
    if (!this.note) return;
    this.note.textContent = text;
    this.note.hidden = !text;
  }

  showPage() {
    const tab = this.sourceTab;
    if (tab?.isConnected && !tab.closing) {
      const win = tab.ownerDocument.defaultView;
      win.gBrowser.selectedTab = tab;
      win.focus();
      return;
    }
    const main = Services.wm.getMostRecentWindow("navigator:browser");
    if (main) lazy.LimaTabs.openOrFocus(main, this.url);
  }

  closed() {
    this.done = true;
    this.win?.clearTimeout(this.timer);
    try { lazy.actorOf(this.browser)?.sendAsyncMessage("part:untrack"); } catch {}
    popouts.delete(this);
  }

  /** For tests and diagnostics. */
  describe() {
    return {
      mode: this.mode, url: this.url, userContextId: this.userContextId, fit: this.fit, zoom: this.zoom, rect: this.rect,
      viewport: this.viewport, updates: this.updates, transform: this.browser?.style.transform ?? "",
      size: this.win && !this.win.closed ? this.box() : null, floating: this.win?.limaPopoutPanel ?? null,
      sameProcess: !!this.browser && this.browser.browsingContext?.currentWindowGlobal?.osPid === this.source?.browsingContext?.currentWindowGlobal?.osPid,
      remoteType: this.browser?.remoteType ?? null,
    };
  }
}

export const LimaPagePopout = {
  /** Opens `part` of `source`'s page in a popout window. */
  async open(win, source, part) {
    const url = source.currentURI?.spec ?? "";
    if (!/^https?:/.test(url)) throw new Error("Pop out works on web pages.");
    const userContextId = source.browsingContext?.originAttributes?.userContextId ?? Number(source.getAttribute("usercontextid") || 0);
    const popout = new Popout(win, source, part, { url: part.url && /^https?:/.test(part.url) ? part.url : url, userContextId });
    return popout.open();
  },

  /** A popout page's actor: its part moved. */
  moved(browser, data) {
    byBrowser.get(browser)?.moved(data ?? {});
  },

  /** Open popouts, newest last. */
  list() {
    return [...popouts];
  },

  closeAll() {
    for (const popout of popouts) popout.win?.close();
  },
};
