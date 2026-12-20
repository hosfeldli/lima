/* Lima's grammar checker in the browser (docs/architecture/grammar.md).
 *
 * - As you type: the LimaGrammar actor underlines issues in text fields and
 *   offers fixes (actors/LimaGrammarChild.sys.mjs). On while the engine is in
 *   this build and Settings → Writing → "Check grammar as I type" is on.
 * - From any app: the grammar shortcut (⌃⌘G unless you change it) reads the
 *   selection or the field you're in (the runtime, with Accessibility),
 *   checks it, and Lima comes forward with this card: each issue with its
 *   fixes, and Apply, which writes the corrected text back into that app.
 *   Pressed in Lima, it checks the field you're in.
 *
 * Checking runs Harper in Lima's helper, on this Mac. Text never leaves it. */

import { applyChosen, kindLabel } from "resource://lima/ui/grammar.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  openSheet: "resource://lima/LimaToast.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const SHARED = "lima.grammar.on";
let started = false;

function frontWindow() {
  return lazy.BrowserWindowTracker.getOrderedWindows({ private: false })
    .find(win => !win.limaMini && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) ?? null;
}

function publish(on) {
  Services.ppmm.sharedData.set(SHARED, !!on);
  Services.ppmm.sharedData.flush();
}

function el(doc, tag, props = {}, ...children) {
  const node = doc.createElementNS(HTML, tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child) node.append(child);
  return node;
}

/** The card for text from another app: issues, a fix chosen for each
 * (the first, unless you choose another or Keep), and Apply. */
export function showCard(win, data) {
  const sheet = lazy.openSheet(win, { label: "Grammar" });
  if (!sheet) return null;
  const doc = win.document;
  if (data?.error) {
    sheet.paint(el(doc, "strong", { text: "Check grammar" }), el(doc, "span", { text: data.error }));
    sheet.popIn();
    return sheet;
  }
  const text = String(data?.text ?? "");
  const issues = (data?.issues ?? []).filter(issue => issue.replacements?.length || issue.message);
  const where = data?.app ? ` in ${data.app}` : "";
  if (!issues.length) {
    sheet.close();
    return lazy.showToast(win, { title: "No grammar issues", detail: `${data?.selection ? "The selection" : "The text"}${where} reads well.` });
  }
  const chosen = Object.fromEntries(issues.map((issue, index) => [index, issue.replacements?.[0]]).filter(([, value]) => typeof value === "string"));
  const rows = issues.slice(0, 30).map((issue, index) => {
    const original = text.slice(issue.start, issue.start + issue.length);
    const options = el(doc, "select", { "aria-label": `Fix for ${original}`, class: "lima-grammar-choice" },
      (issue.replacements ?? []).map(value => el(doc, "option", { value, text: value || "(remove)" })),
      el(doc, "option", { value: "\u0000keep", text: "Keep as is" }));
    if (!issue.replacements?.length) options.value = "\u0000keep";
    options.addEventListener("change", () => {
      if (options.value === "\u0000keep") delete chosen[index]; else chosen[index] = options.value;
    });
    return el(doc, "li", { class: "lima-grammar-issue" },
      el(doc, "span", { class: "lima-grammar-kind", text: kindLabel(issue) }),
      el(doc, "span", {}, el(doc, "s", { text: original }), " → ", options),
      el(doc, "small", { text: issue.message }));
  });
  const apply = el(doc, "button", { type: "button", class: "lima-toast-undo", onclick: async () => {
    apply.disabled = true;
    const fixed = applyChosen(text, issues, chosen);
    try {
      const done = await lazy.LimaBridge.request("grammar.apply", { text: fixed });
      sheet.close();
      lazy.showToast(win, { title: done.written ? "Fixed" : "Copied the corrected text",
        detail: done.written ? `in ${done.app}` : `Paste it into ${done.app || "the app"} with ⌘V.` });
    } catch (error) {
      apply.disabled = false;
      lazy.showToast(win, { title: "Couldn't apply the fixes", detail: error.message, tone: "bad" });
    }
  } }, "Apply Fixes");
  sheet.paint(el(doc, "strong", { text: `${issues.length} ${issues.length === 1 ? "issue" : "issues"}${where}` }),
    el(doc, "ul", { class: "lima-grammar-issues" }, rows),
    el(doc, "div", { class: "lima-toast-actions" }, apply));
  sheet.popIn();
  apply.focus();
  return sheet;
}

export const LimaGrammar = {
  async start() {
    if (started) return;
    started = true;
    ChromeUtils.registerWindowActor("LimaGrammar", {
      parent: { esModuleURI: "resource://lima/actors/LimaGrammarParent.sys.mjs" },
      child: { esModuleURI: "resource://lima/actors/LimaGrammarChild.sys.mjs",
        events: { focusin: { capture: true }, input: { capture: true }, mouseup: { capture: true }, keyup: { capture: true } } },
      matches: ["http://*/*", "https://*/*"],
      allFrames: true,
      messageManagerGroups: ["browsers"],
      safeForUntrustedWebProcess: true,
    });
    lazy.LimaBridge.onEvent(({ event, data }) => {
      if (event === "grammar.changed") this.refresh().catch(() => {});
      if (event === "ui.grammarOpen") { const win = frontWindow(); if (win) showCard(win, data); }
      if (event === "ui.grammarHere") this.checkHere();
    });
    await this.refresh();
  },

  async refresh() {
    const status = await lazy.LimaBridge.request("grammar.status", {}).catch(() => ({ available: false }));
    publish(status.available && status.asYouType !== false);
    return status;
  },

  /** The shortcut pressed in Lima: check the field you're in now. */
  checkHere() {
    const context = Services.focus.focusedContentBrowsingContext;
    try { context?.currentWindowGlobal?.getActor("LimaGrammar").sendAsyncMessage("grammar:now"); } catch {}
  },
};
