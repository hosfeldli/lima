/* Remember what you read, the page's side (LimaRecall.sys.mjs). Registered
 * only while one of its parts is on (Settings → Privacy → Remember what you
 * read). Each page first asks the browser what it may have; a private
 * window, the vault, an excluded container or site, or a sign-in, banking
 * or health page gets nothing, and the page does nothing more.
 *
 *  - Read (J1, J5): once the page has been on screen for 20 seconds (or 10
 *    with a scroll), its readable text (Reader mode's) goes to the browser,
 *    and with Text in pictures, its larger pictures, scaled down. Never from
 *    a page with a password field.
 *  - Changes (J3): the page's paragraphs are compared with your last visit;
 *    changed ones get a soft lime underline and a small bar to dismiss them.
 *  - Open tabs' text (J4): the page's visible text, again at most every five
 *    seconds after it changes a lot.
 *  - The tab's past (J2): scroll position and form contents (Firefox's own
 *    session store collectors) when the page settles, after a long scroll
 *    and as you leave.
 *
 * Everything heavy waits for an idle moment, so scrolling and typing never
 * wait for it. */

import { MIN_PARAGRAPH, actuallyRead, changedParagraphs, changesSummary, fingerprint, hash, locate, normalizeParagraph, scrollWorthSnapshot, tidyText }
  from "resource://lima-ui/recall.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, figcaption, pre, td, th";
const LIVE_EVERY_MS = 5000;
const SCROLL_SETTLE_MS = 900;
const IMAGE_SIDE = 1600;
const MAX_IMAGES = 6;

export class LimaRecallChild extends JSWindowActorChild {
  generation = 0;
  features = null;

  handleEvent(event) {
    switch (event.type) {
      case "pageshow": if (event.target === this.document) this.begin(); break;
      case "pagehide": if (event.target === this.document) this.end(); break;
      case "scroll": this.scrolled(); break;
      case "visibilitychange": this.visibility(); break;
    }
  }

  receiveMessage({ name, data }) {
    if (name === "begin") { if (!this.features) this.begin(); return null; }
    if (name === "restore") return this.restore(data);
    if (name === "highlight") return this.highlight(data?.text);
    if (name === "snapshot") return this.stopData();
    if (name === "text") return this.liveText();
    return null;
  }

  didDestroy() { this.reset(); }

  reset() {
    this.generation++;
    this.features = null;
    const win = this.contentWindow;
    if (win) {
      win.clearTimeout(this.readTimer);
      win.clearTimeout(this.liveTimer);
      win.clearTimeout(this.scrollTimer);
    }
    this.observer?.disconnect();
    this.observer = null;
    this.readTimer = this.liveTimer = this.scrollTimer = 0;
    this.visibleMs = 0;
    this.visibleSince = 0;
    this.startY = 0;
    this.maxScrolled = 0;
    this.readDone = false;
    this.liveHash = "";
    this.lastStopY = 0;
  }

  async begin() {
    this.reset();
    const generation = this.generation;
    const doc = this.document;
    let features;
    try { features = await this.sendQuery("hello", { url: doc.location.href }); } catch { return; }
    if (generation !== this.generation || !features || doc !== this.document) return;
    this.features = features;
    this.seconds = features.readSeconds;
    this.startY = this.contentWindow.scrollY;
    if (features.read || features.images) {
      if (!doc.hidden) this.visibleSince = Date.now();
      this.scheduleRead();
    }
    if (features.changes || features.tabsText || features.tabPast || features.restore || features.highlight) {
      await this.settled(generation);
      if (generation !== this.generation) return;
      if (features.restore) this.restore(features.restore);
      if (features.highlight) this.highlight(features.highlight);
      if (features.tabsText) { this.sendLive(); this.watchChanges(); }
      if (features.tabPast) { this.lastStopY = this.contentWindow.scrollY; this.sendStop("load"); }
      if (features.changes) this.compareParagraphs(generation).catch(() => {});
    }
  }

  end() {
    if (this.features?.tabPast) {
      try { this.sendAsyncMessage("leave", this.stopData()); } catch {}
    }
    this.reset();
  }

  /** Once the page has loaded and the content process has a quiet moment. */
  settled(generation) {
    const win = this.contentWindow;
    return new Promise(resolve => {
      const idle = () => win.requestIdleCallback(() => resolve(), { timeout: 2000 });
      const wait = () => win.setTimeout(idle, 800);
      if (this.document.readyState === "complete") wait();
      else win.addEventListener("load", () => { if (generation === this.generation) wait(); else resolve(); }, { once: true });
    });
  }

  idle() {
    const win = this.contentWindow;
    return new Promise(resolve => win.requestIdleCallback(() => resolve(), { timeout: 1500 }));
  }

  // MARK: Reading

  visibility() {
    if (!this.features) return;
    if (this.document.hidden) {
      if (this.visibleSince) this.visibleMs += Date.now() - this.visibleSince;
      this.visibleSince = 0;
      this.contentWindow.clearTimeout(this.readTimer);
    } else if (!this.visibleSince) {
      this.visibleSince = Date.now();
      this.scheduleRead();
    }
  }

  scrolled() {
    if (!this.features) return;
    const win = this.contentWindow;
    if (this.features.read || this.features.images) {
      const height = win.innerHeight || 800;
      this.maxScrolled = Math.max(this.maxScrolled, Math.abs(win.scrollY - this.startY) / height);
    }
    if (this.features.tabPast) {
      win.clearTimeout(this.scrollTimer);
      this.scrollTimer = win.setTimeout(() => {
        if (!this.features || !scrollWorthSnapshot(this.lastStopY, win.scrollY, win.innerHeight)) return;
        this.lastStopY = win.scrollY;
        this.sendStop("scroll");
      }, SCROLL_SETTLE_MS);
    }
  }

  scheduleRead() {
    if (this.readDone || !this.features || !(this.features.read || this.features.images)) return;
    const win = this.contentWindow;
    win.clearTimeout(this.readTimer);
    const visible = this.visibleMs + (this.visibleSince ? Date.now() - this.visibleSince : 0);
    if (actuallyRead({ visibleMs: visible, scrolledViewports: this.maxScrolled, seconds: this.seconds })) { this.captureRead(); return; }
    if (!this.visibleSince) return;
    // Check again at the halfway mark (a scroll may count) and at the full time.
    const need = Math.max(1, this.seconds) * 1000;
    const next = visible < need / 2 ? need / 2 - visible : need - visible;
    this.readTimer = win.setTimeout(() => this.scheduleRead(), Math.max(250, next + 50));
  }

  async captureRead() {
    if (this.readDone) return;
    this.readDone = true;
    const generation = this.generation;
    const doc = this.document;
    // Never a page that asks for a password.
    if (doc.querySelector("input[type=password]")) return;
    await this.idle();
    if (generation !== this.generation) return;
    if (this.features.read) {
      const { title, text } = await this.readable();
      if (generation !== this.generation) return;
      if (text.length >= 40) this.sendAsyncMessage("read", { url: doc.location.href, title, text });
    }
    if (this.features.images) {
      const images = await this.pictures(generation);
      if (generation === this.generation && images.length) this.sendAsyncMessage("images", { url: doc.location.href, title: doc.title, images });
    }
  }

  /** Reader mode's article (its paragraphs on their own lines), or the
   * page's visible text when there isn't one. */
  async readable() {
    const doc = this.document;
    let title = doc.title;
    let text = "";
    try {
      const { ReaderMode } = ChromeUtils.importESModule("moz-src:///toolkit/components/reader/ReaderMode.sys.mjs");
      const article = await ReaderMode.parseDocument(doc);
      if (article?.content) {
        const html = String(article.content).replace(/<\/(p|li|h[1-6]|blockquote|pre|tr|div|dd|dt|figcaption|section|article)>/gi, "$&\n").replace(/<br\s*\/?>/gi, "\n");
        const parsed = new this.contentWindow.DOMParser().parseFromString(html, "text/html");
        text = parsed.body?.textContent ?? "";
        title = article.title || title;
      }
    } catch {}
    if (tidyText(text).length < 200) text = doc.body?.innerText ?? "";
    return { title, text: tidyText(text) };
  }

  /** The page's larger pictures, as JPEG data scaled to 1600 px at most. */
  async pictures(generation) {
    const doc = this.document;
    const chosen = [...doc.images]
      .filter(img => img.complete && img.naturalWidth >= 300 && img.naturalHeight >= 120 && img.width >= 160 && img.height >= 80 && /^(https?|data|blob):/.test(img.currentSrc || img.src))
      .sort((a, b) => b.width * b.height - a.width * a.height).slice(0, MAX_IMAGES);
    const out = [];
    for (const img of chosen) {
      await this.idle();
      if (generation !== this.generation) return [];
      try {
        const scale = Math.min(1, IMAGE_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = doc.createElementNS(HTML, "canvas");
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        const context = canvas.getContext("2d");
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL("image/jpeg", 0.85);
        if (data.length > 64 && data.length < 4_000_000) out.push({ src: String(img.currentSrc || img.src).slice(0, 2048), data });
      } catch {}
    }
    return out;
  }

  // MARK: What changed since your last visit

  paragraphNodes() {
    const body = this.document.body;
    if (!body) return [];
    // The innermost blocks only, so a list inside a cell isn't counted twice.
    return [...body.querySelectorAll(BLOCKS)].filter(node => !node.querySelector(BLOCKS) && !node.closest("nav, header, footer, aside, [aria-hidden=true]"))
      .slice(0, 1500);
  }

  async compareParagraphs(generation) {
    const nodes = this.paragraphNodes();
    const texts = nodes.map(node => normalizeParagraph(node.textContent));
    const print = fingerprint(texts);
    if (!print.length) return;
    const previous = await this.sendQuery("changes", { url: this.document.location.href, print });
    if (generation !== this.generation) return;
    const changed = changedParagraphs(previous, texts);
    if (changed?.length) this.markChanged(changed.map(index => nodes[index]));
  }

  markChanged(nodes) {
    const doc = this.document;
    const win = this.contentWindow;
    const style = doc.createElementNS(HTML, "style");
    style.id = "lima-changed-style";
    style.textContent = `[data-lima-changed] { text-decoration-line: underline !important; text-decoration-color: rgb(166 200 74 / .8) !important;
      text-decoration-thickness: 2px !important; text-underline-offset: 3px !important; text-decoration-skip-ink: auto; }`;
    (doc.head ?? doc.documentElement).append(style);
    for (const node of nodes) node.setAttribute("data-lima-changed", "");
    // The bar: bottom left, so the right of the page stays clear.
    const host = doc.createElementNS(HTML, "div");
    host.id = "lima-changed-bar";
    const root = host.attachShadow({ mode: "closed" });
    const reduce = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dark = win.matchMedia("(prefers-color-scheme: dark)").matches;
    root.innerHTML = `<style>
      :host { all: initial; position: fixed; left: 16px; bottom: 16px; z-index: 2147483646; }
      .bar { display: flex; align-items: center; gap: 6px; padding: 6px 6px 6px 12px; border-radius: 999px; font: 12.5px/1.2 -apple-system, system-ui, sans-serif;
        background: ${dark ? "rgb(38 38 40 / .94)" : "rgb(255 255 255 / .96)"}; color: ${dark ? "#f2f2f2" : "#1d1d1f"};
        box-shadow: 0 0 0 1px rgb(0 0 0 / .1), 0 8px 24px -10px rgb(0 0 0 / .35); ${reduce ? "" : "animation: in .18s cubic-bezier(.2,.8,.2,1);"} }
      .dot { width: 8px; height: 8px; border-radius: 50%; background: rgb(166 200 74); }
      button { all: unset; cursor: pointer; padding: 4px 9px; border-radius: 999px; font-weight: 600; }
      button:hover, button:focus-visible { background: rgb(127 127 127 / .16); }
      button:focus-visible { outline: 2px solid rgb(166 200 74); outline-offset: 1px; }
      @keyframes in { from { opacity: 0; transform: translateY(6px); } }
    </style><div class="bar" role="status" aria-label="Lima: what changed"><span class="dot" aria-hidden="true"></span><span class="text"></span>
      <button class="next" type="button">Show</button><button class="dismiss" type="button" aria-label="Dismiss the changes">Dismiss</button></div>`;
    root.querySelector(".text").textContent = changesSummary(nodes.length);
    let at = 0;
    root.querySelector(".next").addEventListener("click", () => {
      const node = nodes[at++ % nodes.length];
      node?.scrollIntoView({ block: "center", behavior: reduce ? "instant" : "smooth" });
    });
    root.querySelector(".dismiss").addEventListener("click", () => this.dismissChanges());
    doc.documentElement.append(host);
    this.sendAsyncMessage("changed", { count: nodes.length });
  }

  dismissChanges() {
    const doc = this.document;
    for (const node of doc.querySelectorAll("[data-lima-changed]")) node.removeAttribute("data-lima-changed");
    doc.getElementById("lima-changed-style")?.remove();
    doc.getElementById("lima-changed-bar")?.remove();
  }

  // MARK: Open tabs' text

  liveText() {
    return { url: this.document.location.href, title: this.document.title, text: tidyText(this.document.body?.innerText ?? "", 200_000) };
  }

  sendLive() {
    if (!this.features?.tabsText) return;
    const live = this.liveText();
    const digest = `${live.text.length}:${hash(live.text)}`;
    if (digest === this.liveHash) return;
    this.liveHash = digest;
    this.sendAsyncMessage("live", live);
  }

  /** Big changes to the page send its text again, at most every 5 seconds. */
  watchChanges() {
    const body = this.document.body;
    if (!body || this.observer) return;
    const win = this.contentWindow;
    this.observer = new win.MutationObserver(() => {
      if (this.liveTimer) return;
      this.liveTimer = win.setTimeout(() => {
        this.liveTimer = 0;
        win.requestIdleCallback(() => this.sendLive(), { timeout: 2000 });
      }, LIVE_EVERY_MS);
    });
    this.observer.observe(body, { childList: true, subtree: true, characterData: true });
  }

  // MARK: The tab's past

  stopData() {
    const win = this.contentWindow;
    const doc = this.document;
    let scroll = null, formdata = null;
    try { scroll = SessionStoreUtils.collectScrollPosition(win); } catch {}
    try { formdata = doc.querySelector("input[type=password]") ? null : SessionStoreUtils.collectFormData(win); } catch {}
    const height = Math.max(1, (doc.documentElement?.scrollHeight ?? 1) - win.innerHeight);
    return { url: doc.location.href, title: doc.title, y: win.scrollY, depth: Math.min(1, Math.max(0, win.scrollY / height)), scroll, formdata,
      text: (doc.body?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 2000) };
  }

  sendStop(kind) {
    if (!this.features?.tabPast) return;
    this.sendAsyncMessage("stop", { kind, ...this.stopData() });
  }

  restore({ scroll = null, formdata = null } = {}) {
    const win = this.contentWindow;
    try { if (formdata) SessionStoreUtils.restoreFormData(this.document, formdata); } catch (error) { console.error("[lima] recall form", error); }
    try { if (scroll) SessionStoreUtils.restoreScrollPosition(win, scroll); } catch (error) { console.error("[lima] recall scroll", error); }
    if (this.features?.tabPast) this.lastStopY = win.scrollY;
    return { y: win.scrollY };
  }

  // MARK: Showing a passage

  /** Scrolls to `passage`, selects it and washes it in lime for a moment. */
  highlight(passage) {
    const doc = this.document;
    const win = this.contentWindow;
    const body = doc.body;
    if (!body || !passage) return false;
    const walker = doc.createTreeWalker(body, win.NodeFilter.SHOW_TEXT, {
      acceptNode: node => node.parentElement?.closest("script, style, noscript, template") ? win.NodeFilter.FILTER_REJECT : win.NodeFilter.FILTER_ACCEPT,
    });
    const nodes = [];
    let text = "";
    for (let node = walker.nextNode(); node && text.length < 600_000; node = walker.nextNode()) {
      nodes.push([node, text.length]);
      text += node.data;
    }
    const found = locate(text, passage);
    if (!found) return false;
    const point = offset => {
      let low = 0, high = nodes.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (nodes[mid][1] <= offset) low = mid; else high = mid - 1;
      }
      const [node, start] = nodes[low];
      return [node, Math.min(node.data.length, offset - start)];
    };
    const range = doc.createRange();
    range.setStart(...point(found[0]));
    range.setEnd(...point(found[1]));
    const selection = win.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const reduce = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    (range.startContainer.parentElement ?? body).scrollIntoView({ block: "center", behavior: reduce ? "instant" : "smooth" });
    // A lime wash over the passage that fades.
    win.setTimeout(() => {
      const layer = doc.createElementNS(HTML, "div");
      layer.setAttribute("aria-hidden", "true");
      layer.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;z-index:2147483646;";
      for (const rect of range.getClientRects()) {
        const mark = doc.createElementNS(HTML, "div");
        mark.style.cssText = `position:absolute;left:${rect.left + win.scrollX - 2}px;top:${rect.top + win.scrollY - 1}px;width:${rect.width + 4}px;height:${rect.height + 2}px;`
          + `border-radius:3px;background:rgb(190 222 92 / .45);${reduce ? "" : "transition:opacity .6s ease .9s;"}`;
        layer.append(mark);
      }
      doc.documentElement.append(layer);
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => { for (const mark of layer.children) mark.style.opacity = "0"; }));
      win.setTimeout(() => layer.remove(), 2000);
    }, reduce ? 0 : 350);
    return true;
  }
}

export { MIN_PARAGRAPH };
