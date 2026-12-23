/* Firefox's own pages, dressed as Lima's (LimaFirefoxPages).
 *
 * Error pages (about:neterror, about:certerror, about:blocked,
 * about:httpsonlyerror) get Lima's "can't load this page": what went wrong
 * in plain words, what to try, Firefox's own buttons, Details, Console
 * insights from what LimaSiteHealth kept for the tab, Check Connection, a
 * saved copy when there is one, and Orbit while you wait. Firefox's
 * buttons are moved, never copied, so their behaviour is Firefox's: a
 * certificate or Safe Browsing page gains no way past it.
 *
 * The other pages (tab crashed, session restore, restart required, new tab,
 * private window) get Lima's look and a plain heading over Firefox's own
 * content. Everything here is drawn by this privileged actor, so the pages'
 * own content security policy is unchanged. */

import { describeError, errorPageOf, errorTabTitle, flip, insightLines, newGame, step, TAU } from "resource://lima-ui/error-page.sys.mjs";
import { PAGES, firefoxPageOf } from "resource://lima-ui/firefox-pages.sys.mjs";

const SHEETS = ["resource://lima-ui/theme.css", "resource://lima-ui/firefox-pages.css"];
const HTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";

export class LimaFirefoxPageChild extends JSWindowActorChild {
  handleEvent(event) {
    if (event.type === "pagehide") { this.stopGame?.(); return; }
    if (this.dressed) return;
    // Firefox's error script fills the page after DOMContentLoaded (it waits
    // for the certificate's details), so wait for its own "loaded" event,
    // with DOMContentLoaded as a fallback.
    if (event.type === "DOMContentLoaded") {
      this.contentWindow?.setTimeout(() => this.dress(), errorPageOf(this.document?.documentURI) ? 400 : 0);
      return;
    }
    this.dress();
  }

  receiveMessage(message) {
    if (message.name === "theme") this.applyTheme(message.data?.theme);
    // What the page shows, for lima_pages.py.
    if (message.name === "describe") {
      const doc = this.document;
      const text = selector => doc.querySelector(selector)?.textContent ?? null;
      if (message.data?.click) doc.getElementById(String(message.data.click))?.click();
      if (message.data?.orbit === "start") this.orbit?.start();
      if (message.data?.orbit === "press") this.orbit?.press();
      if (message.data?.orbit === "step") this.orbit?.step(message.data.seconds ?? 1);
      return {
        dressed: !!doc.getElementById("lima-firefox-page"), page: doc.documentElement.getAttribute("lima-firefox-page"),
        kind: doc.documentElement.getAttribute("lima-error-kind"), theme: doc.documentElement.getAttribute("lima-theme"),
        title: text("#lima-firefox-page h1"), label: text(".lima-page-label"), hint: text("#lima-page-search kbd"),
        buttons: [...doc.querySelectorAll("button")].filter(button => !button.hidden && button.getClientRects().length).map(button => button.id || button.textContent.trim()),
        actions: [...doc.querySelectorAll("#lima-error-actions button")].filter(button => button.getClientRects().length).map(button => button.id),
        insights: [...doc.querySelectorAll("#lima-error-insights li")].map(item => item.textContent),
        status: text(".lima-error-status"), details: text("#lima-error-details"), game: !!doc.getElementById("lima-orbit-box"), orbit: this.orbit?.state() ?? null,
        firefoxTitleVisible: [...doc.querySelectorAll(".title, #errorTitle, #crashed-title")].some(node => node.getClientRects().length > 0),
        advanced: !!doc.getElementById("advancedButton")?.getClientRects().length,
        exception: !!doc.getElementById("exceptionDialogButton")?.getClientRects().length,
        start: !!doc.querySelector(".lima-start"),
      };
    }
    return null;
  }

  el(tag, props = {}, ...children) {
    const node = this.document.createElementNS(HTML, tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === "text") node.textContent = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat()) if (child) node.append(child);
    return node;
  }

  mark() {
    const svg = this.document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "lima-page-mark");
    svg.setAttribute("aria-hidden", "true");
    const bar = this.document.createElementNS(SVG, "rect");
    for (const [key, value] of Object.entries({ x: 6, y: 3, width: 5, height: 18, rx: 2.5, class: "bar" })) bar.setAttribute(key, value);
    const dot = this.document.createElementNS(SVG, "circle");
    for (const [key, value] of Object.entries({ cx: 17, cy: 18, r: 3, class: "dot" })) dot.setAttribute(key, value);
    svg.append(bar, dot);
    return svg;
  }

  applyTheme(theme) {
    const root = this.document?.documentElement;
    if (!root) return;
    const dark = theme ? theme === "dark" : this.contentWindow.matchMedia("(prefers-color-scheme: dark)").matches;
    if (dark) root.setAttribute("lima-theme", "dark"); else root.removeAttribute("lima-theme");
  }

  async dress() {
    const doc = this.document;
    if (this.dressed || !doc?.body || doc.getElementById("lima-firefox-page")) return;
    this.dressed = true;
    const error = errorPageOf(doc.documentURI);
    const page = error ? null : firefoxPageOf(doc.documentURI);
    if (!error && !page) return;
    const utils = this.contentWindow.windowUtils;
    for (const sheet of SHEETS) {
      try { utils.loadSheetUsingURIString(sheet, utils.AUTHOR_SHEET); } catch (reason) { Cu.reportError(reason); }
    }
    const root = doc.documentElement;
    root.setAttribute("data-lima-page", "firefox");
    root.setAttribute("lima-firefox-page", error ? error.page : page);
    this.applyTheme(null);
    let facts = {};
    try { facts = await this.sendQuery("facts", { page: error ? error.page : page }) ?? {}; } catch {}
    this.applyTheme(facts.theme);
    if (error) this.dressError(error, facts);
    else this.dressPage(page, facts);
  }

  dressPage(name, facts = {}) {
    const doc = this.document;
    let info = PAGES[name];
    // about:privatebrowsing typed in an ordinary window.
    if (name === "privatebrowsing" && facts.private === false) {
      info = { ...info, title: "This window isn't private", body: "Open a private window with ⇧⌘P. Lima forgets everything from it when you close it." };
    }
    doc.documentElement.toggleAttribute("lima-start", !!info.start);
    for (const selector of info.hide ?? []) for (const node of doc.querySelectorAll(selector)) node.setAttribute("lima-hidden", "");
    const header = this.el("header", { id: "lima-firefox-page", class: "lima-page-head" },
      this.el("div", { class: "lima-page-label" }, this.mark(), this.el("span", { text: info.label })),
      info.title ? this.el("h1", { text: info.title }) : null,
      info.body ? this.el("p", { class: "lima-page-body", text: info.body }) : null,
      info.start ? this.el("button", { type: "button", class: "lima-page-search", id: "lima-page-search",
        onclick: () => this.sendAsyncMessage("search") }, this.el("span", { text: "Search or enter an address" }), this.el("kbd", { text: "⌘L", title: "Lima Search, opening what you choose in this tab" })) : null);
    const body = doc.body;
    if (info.start) {
      // The new-tab and private pages: Lima's start, over Firefox's own (kept, hidden).
      body.append(this.el("main", { class: "lima-start" }, header));
    } else {
      body.prepend(header);
    }
  }

  dressError(error, facts) {
    const doc = this.document;
    let certCode = "";
    try { certCode = error.page === "certerror" ? doc.getFailedCertSecurityInfo()?.errorCodeString ?? "" : ""; } catch {}
    const info = describeError({ ...error, url: error.url || facts.url || "", certCode, online: facts.online !== false });
    doc.documentElement.setAttribute("lima-error-kind", info.kind);
    // The tab says which site failed and how, not "Problem loading page".
    // Firefox's own title is translated (Fluent), so it lets go of it first.
    const tabTitle = errorTabTitle({ ...error, url: error.url || facts.url || "", certCode, online: facts.online !== false });
    const titleNode = doc.querySelector("head > title");
    titleNode?.removeAttribute("data-l10n-id");
    doc.title = tabTitle;
    doc.l10n?.translateRoots?.().then(() => { if (doc.title !== tabTitle) doc.title = tabTitle; }).catch(() => {});
    const id = selector => doc.querySelector(selector);
    // Firefox's headings yield to Lima's; its explanation moves into Details.
    for (const selector of [".title", "#errorTitle", "#about-httpsonly-title-alert", "#about-httpsonly-title-site-not-available"]) id(selector)?.setAttribute("lima-hidden", "");
    const actions = this.el("div", { class: "lima-error-actions", id: "lima-error-actions" });
    const status = this.el("p", { class: "lima-error-status", role: "status" });
    if (info.kind === "network" || info.kind === "page" || error.code === "nssFailure2") {
      const buttons = id("#netErrorButtonContainer");
      if (buttons && !buttons.hidden) actions.append(buttons);
      if (facts.saved) {
        actions.append(this.el("button", { type: "button", id: "lima-error-saved", onclick: () => this.sendAsyncMessage("saved") }, "Open Saved Copy"));
      }
    }
    const insights = this.el("ul", { class: "lima-error-insights", id: "lima-error-insights" });
    const paintInsights = (lines, extra = []) => {
      insights.replaceChildren(...[...lines, ...extra].map(line => this.el("li", { "data-tone": line.tone, text: line.text })));
    };
    paintInsights(insightLines({ failures: facts.failures ?? [], settings: facts.settings ?? {} }));
    if (info.insights && facts.web) {
      const check = this.el("button", { type: "button", id: "lima-error-check", onclick: async () => {
        check.disabled = true;
        status.textContent = "Checking the connection…";
        try {
          const result = await this.sendQuery("check");
          paintInsights(insightLines({ failures: facts.failures ?? [], settings: facts.settings ?? {} }),
            (result?.lines ?? []).map(line => ({ tone: line.tone, text: line.text })));
          details.open = true;
          consoleBox.open = true;
          status.textContent = result?.summary ?? "Checked.";
        } catch { status.textContent = "Lima couldn't check the connection."; }
        check.disabled = false;
      } }, "Check Connection");
      actions.append(check);
    }
    const details = this.el("details", { class: "lima-error-more", id: "lima-error-details" },
      this.el("summary", { text: "Details" }),
      this.el("dl", {},
        this.el("dt", { text: "Address" }), this.el("dd", { text: facts.url || error.url || "—" }),
        this.el("dt", { text: "Firefox's error" }), this.el("dd", { text: [error.code, certCode].filter(Boolean).join(" · ") || "—" }),
        this.el("dt", { text: "When" }), this.el("dd", { text: new Date().toLocaleTimeString() })));
    // Firefox's own description: moved (with its live translation), not copied.
    for (const selector of ["#errorShortDesc", "#errorShortDesc2", "#errorLongDesc", "#errorShortDescText", "#insecure-explanation-unavailable"]) {
      const node = id(selector);
      if (node && info.kind !== "cert" && info.kind !== "blocked") details.append(node);
    }
    const consoleBox = this.el("details", { class: "lima-error-more", id: "lima-error-console" },
      this.el("summary", { text: "Console insights" }), insights);
    const head = this.el("section", { id: "lima-firefox-page", class: "lima-page-head lima-error" },
      this.el("div", { class: "lima-page-label" }, this.mark(), this.el("span", { text: info.label })),
      this.el("h1", { id: "lima-error-title", text: info.title }),
      this.el("p", { class: "lima-page-body", text: info.body }),
      info.reason ? this.el("p", { class: "lima-page-body", id: "lima-error-reason", text: info.reason }) : null,
      this.el("ul", { class: "lima-error-steps" }, info.steps.map(text => this.el("li", { text }))),
      actions, status);
    doc.body.prepend(head);
    // One name for the state: the tab says what the label above the heading
    // says, not Firefox's own title ("Server Not Found").
    const title = doc.querySelector("title");
    title?.removeAttribute("data-l10n-id");
    if (info.label) doc.title = info.label;
    // Below Firefox's own content (the certificate's Advanced panel stays where Firefox puts it).
    // Console insights are for the curious, so they sit inside Details.
    if (info.insights) details.append(consoleBox);
    const tail = this.el("div", { class: "lima-error-tail" }, details, info.game ? this.gameBox(facts.best ?? 0) : null);
    doc.body.append(tail);
  }

  // MARK: Orbit

  gameBox(best) {
    const size = 280;
    const canvas = this.el("canvas", { width: size * 2, height: size * 2, class: "lima-orbit", id: "lima-orbit", tabindex: "0",
      "aria-label": "Orbit. Press Space or click to change track." });
    canvas.style.width = canvas.style.height = `${size}px`;
    const score = this.el("p", { class: "lima-orbit-score", role: "status", text: best ? `Best ${best}` : "" });
    const play = this.el("button", { type: "button", id: "lima-orbit-play" }, "Play Orbit");
    const box = this.el("section", { class: "lima-orbit-box", id: "lima-orbit-box" },
      this.el("p", { class: "lima-orbit-hint", text: "While you wait: keep the dot on the ring. Space, a click or a tap switches track; dodge the lost packets." }),
      play, canvas, score);
    canvas.hidden = true;
    let game = null;
    let frame = 0;
    let last = 0;
    const win = this.contentWindow;
    const tokens = () => {
      const style = win.getComputedStyle(this.document.documentElement);
      const read = name => style.getPropertyValue(name).trim();
      return { fg: read("--lima-fg") || "#222", muted: read("--lima-border") || "#ddd", dot: read("--lima-info") || "#6586a6", error: read("--lima-error") || "#c0504d" };
    };
    const draw = () => {
      const context = canvas.getContext("2d");
      const colors = tokens();
      const center = size;
      const radii = [size * 0.62, size * 0.82];
      context.clearRect(0, 0, size * 2, size * 2);
      context.lineWidth = 3;
      for (const radius of radii) {
        context.strokeStyle = colors.muted;
        context.beginPath(); context.arc(center, center, radius, 0, TAU); context.stroke();
      }
      for (const packet of game.packets) {
        if (packet.passed) continue;
        const radius = radii[packet.lane];
        const x = center + Math.cos(packet.angle - Math.PI / 2) * radius;
        const y = center + Math.sin(packet.angle - Math.PI / 2) * radius;
        context.fillStyle = colors.fg;
        context.beginPath(); context.roundRect(x - 11, y - 11, 22, 22, 5); context.fill();
      }
      const radius = radii[game.lane];
      const x = center + Math.cos(game.angle - Math.PI / 2) * radius;
      const y = center + Math.sin(game.angle - Math.PI / 2) * radius;
      context.fillStyle = game.over ? colors.error : colors.dot;
      context.beginPath(); context.arc(x, y, 15, 0, TAU); context.fill();
      context.fillStyle = colors.fg;
      context.font = "600 56px -apple-system, system-ui, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(String(game.score), center, center);
    };
    const tick = time => {
      if (!game) return;
      const seconds = last ? (time - last) / 1000 : 0;
      last = time;
      step(game, seconds);
      draw();
      if (game.over) {
        if (game.score > best) { best = game.score; this.sendAsyncMessage("best", { score: best }); }
        score.textContent = `${game.score} · Best ${best}. Space or click to play again.`;
        frame = 0;
        return;
      }
      frame = win.requestAnimationFrame(tick);
    };
    const start = () => {
      game = newGame(Date.now());
      last = 0;
      canvas.hidden = false;
      play.hidden = true;
      score.textContent = best ? `Best ${best}` : "";
      canvas.focus();
      win.cancelAnimationFrame(frame);
      frame = win.requestAnimationFrame(tick);
    };
    const press = () => { if (!game || game.over) start(); else flip(game); };
    play.addEventListener("click", start);
    canvas.addEventListener("pointerdown", event => { event.preventDefault(); press(); });
    canvas.addEventListener("keydown", event => {
      if (event.key === " " || event.key === "Enter" || event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); press(); }
      if (event.key === "Escape" && game) { game.over = true; }
    });
    this.stopGame = () => { win.cancelAnimationFrame(frame); game = null; };
    // For tests: the game's state, read through the actor.
    this.orbit = { start, press, step: seconds => { if (game) { for (let at = 0; at < seconds; at += 0.05) step(game, 0.05); draw(); } },
      state: () => game && { score: game.score, lane: game.lane, over: game.over, lap: game.lap } };
    return box;
  }
}
