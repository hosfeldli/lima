/* Clean Up This Folder… and Review Cleanup…: Cleanup's suggestions for one
 * folder, or for the whole window, in a small panel that slides out beside
 * the sidebar, next to the folder (or the Tabs heading), instead of a page in
 * a new tab.
 *
 * The first suggestions show at once (Cleanup's review is a quick look at
 * titles, addresses and folders; budget 300 ms from the click, checked in
 * cleanup_panel.py). More fill in afterwards, once Lima has read the loaded
 * pages' own addresses for copies of one article. Each row can be approved
 * (✓) or dismissed (✕), and Approve All applies the rest. Pointing at a row
 * (or moving to it with the keyboard) outlines the tabs it would change in
 * the sidebar, so you can see what you're approving. Each approval is
 * one Cleanup run with its toast and Undo, so ⌘Z undoes it too; Review…
 * opens the full Review Cleanup page with Before and After.
 *
 * The panel is temporary and sits beside the sidebar, never at the window's
 * right edge or over the page's layout. Escape, a click elsewhere or the
 * folder going away closes it, and so does switching space. Every way it
 * closes clears the outlines, and a closing panel outlines nothing more.
 * Under Reduce Motion it fades instead of
 * sliding. */
import { MOTION } from "resource://lima/LimaSidebarMotion.sys.mjs";
import { cleanupSummary, panelItems } from "resource://lima/ui/tab-cleanup.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaTabCleanup: "resource://lima/LimaBrowsingRewind.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  tabTitle: "resource://lima/LimaTabs.sys.mjs",
  readIdentities: "resource://lima/LimaBrowsingRewind.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
  undoCleanup: "resource://lima/LimaSidebar.sys.mjs",
  failed: "resource://lima/LimaSidebar.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
export const PANEL_ID = "lima-cleanup-panel";
/** First suggestions within this long of the click (reference Mac). */
export const FIRST_PAINT_BUDGET_MS = 300;
const ICON = name => `resource://lima-ui/icons/${name}.svg`;
/** Rows you dismissed, per folder, for this session. */
const dismissed = new Map();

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

function glyph(doc, name) {
  const node = el(doc, "span", { class: "lima-glyph", "aria-hidden": "true" });
  node.style.maskImage = `url("${ICON(name)}")`;
  return node;
}

const reduced = win => win.matchMedia("(prefers-reduced-motion: reduce)").matches;
const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const rightSide = () => Services.prefs.getBoolPref("zen.tabs.vertical.right-side", false);

/** Where the panel goes: beside the sidebar, level with the folder's row,
 * kept inside the window. Pure, for the tests. */
export function panelPlace({ sidebar, row, size, view, right = false, gap = 8 }) {
  const left = right ? sidebar.left - gap - size.width : (sidebar.width > 0 ? sidebar.right : 0) + gap;
  const top = Math.max(gap, Math.min((row?.top ?? gap) - 6, view.height - size.height - gap));
  return { left: Math.max(gap, Math.min(left, view.width - size.width - gap)), top };
}

export const LimaCleanupPanel = {
  /** Shows the panel for `folder`, or for the whole window when `folder` is
   * null. Returns the panel element. */
  open(win, folder = null) {
    const started = win.performance.now();
    const doc = win.document;
    if (folder && (!folder.isZenFolder || !folder.isConnected)) throw new Error("That folder is gone.");
    this.close(win, { instant: true });
    const scope = folder?.id ?? null;
    const label = folder ? folder.label : "This Window";
    const key = scope ?? `window:${lazy.LimaZen.activeSpaceId(win) ?? ""}`;
    const hidden = dismissed.get(key) ?? new Set();
    dismissed.set(key, hidden);
    const shown = new Map();
    let review = null;
    let closed = false;
    let busy = false;

    const tabFor = id => win.gBrowser.tabs.find(tab => tab.limaId === id && tab.isConnected && !tab.closing) ?? null;
    // The tabs the row under the pointer or keyboard would change. Once the
    // panel is closing nothing is outlined, even if the pointer crosses a row
    // as it fades, and closing clears every outline in the window, not only
    // the ones this panel remembers.
    let previewed = [];
    const preview = item => {
      for (const tab of previewed) tab.removeAttribute("lima-cleanup-preview");
      previewed = item && !closed ? item.tabIds.map(tabFor).filter(Boolean) : [];
      for (const tab of previewed) tab.setAttribute("lima-cleanup-preview", "");
    };
    const unoutline = () => {
      preview(null);
      for (const tab of doc.querySelectorAll("[lima-cleanup-preview]")) tab.removeAttribute("lima-cleanup-preview");
    };
    const status = el(doc, "span", { class: "lima-cleanup-panel-count", role: "status" });
    const list = el(doc, "ul", { class: "lima-cleanup-panel-list", "aria-label": `Suggestions for ${label}`,
      onmouseleave: () => preview(null) });
    const more = el(doc, "p", { class: "lima-cleanup-panel-more", text: "Looking for more…" });
    const approveAll = el(doc, "button", { type: "button", class: "lima-cleanup-panel-all", onclick: () => approve([...shown.values()].map(entry => entry.item), { all: true }) },
      "Approve All");
    const reviewButton = el(doc, "button", { type: "button", class: "lima-cleanup-panel-review", onclick: () => {
      close();
      lazy.LimaTabs.openOrFocus(win, scope ? `about:lima?view=cleanup&scope=${encodeURIComponent(scope)}` : "about:lima?view=cleanup");
    } }, "Review…");
    const panel = el(doc, "div", { id: PANEL_ID, class: "lima-cleanup-panel", role: "dialog", tabindex: "-1", "aria-label": `Clean up ${label}`,
      "data-side": rightSide() ? "right" : "left" },
      el(doc, "header", { class: "lima-cleanup-panel-head" }, glyph(doc, "broom"),
        el(doc, "div", { class: "lima-cleanup-panel-heading" }, el(doc, "strong", { text: `Clean Up ${label}` }), status),
        el(doc, "button", { type: "button", class: "lima-cleanup-panel-close", title: "Close", "aria-label": "Close", onclick: () => close() }, glyph(doc, "close"))),
      list, more,
      el(doc, "footer", { class: "lima-cleanup-panel-foot" }, reviewButton, approveAll));

    const place = () => {
      const box = doc.getElementById("navigator-toolbox")?.getBoundingClientRect();
      // Level with the folder's row, or with the Tabs heading for the window.
      const anchor = folder ? folder.querySelector(":scope > .tab-group-label-container")
        : [...doc.querySelectorAll("#navigator-toolbox [lima-tabs-bar]")].find(node => node.checkVisibility?.());
      const row = anchor?.getBoundingClientRect();
      const where = panelPlace({ sidebar: box ?? { left: 0, right: 0, width: 0 }, row, right: rightSide(),
        size: { width: panel.offsetWidth || 320, height: panel.offsetHeight || 200 }, view: { width: win.innerWidth, height: win.innerHeight } });
      panel.style.left = `${where.left}px`;
      panel.style.top = `${where.top}px`;
    };
    const tally = () => {
      const count = shown.size;
      status.textContent = count ? plural(count, "suggestion") : "";
      approveAll.disabled = busy || !count;
      approveAll.textContent = count > 1 ? `Approve All (${count})` : "Approve All";
      if (!count && more.hidden) {
        list.replaceChildren(el(doc, "li", { class: "lima-cleanup-panel-tidy" }, glyph(doc, "check"),
          el(doc, "span", { text: folder ? `${label} is tidy` : "Already tidy" })));
      }
    };
    const favicon = item => {
      const tab = item.tabIds.length === 1 ? tabFor(item.tabIds[0]) : null;
      const src = tab?.getAttribute("image");
      return src && /^(data:image\/|https?:|chrome:|resource:|moz-remote-image:|page-icon:|cached-favicon:)/.test(src)
        ? el(doc, "img", { class: "lima-cleanup-panel-icon", src, alt: "" })
        : glyph(doc, item.id.startsWith("group:") ? "folder" : "tab");
    };
    /** A row leaves: it folds away (or fades, under Reduce Motion). */
    const leave = entry => {
      shown.delete(entry.item.id);
      if (previewed.length && entry.row.matches(":hover, :focus-within")) preview(null);
      const row = entry.row;
      const height = row.getBoundingClientRect().height;
      const motion = reduced(win)
        ? row.animate([{ opacity: 1 }, { opacity: 0 }], { duration: MOTION.open, easing: "ease-out" })
        : row.animate([{ opacity: 1, blockSize: `${height}px` }, { opacity: 0, blockSize: "0px", paddingBlock: "0px" }],
          { duration: MOTION.move, easing: "cubic-bezier(.2, .8, .25, 1)" });
      motion.finished.catch(() => {}).finally(() => { row.remove(); tally(); });
    };
    const row = (item, { fresh = false } = {}) => {
      // A tab that hasn't loaded can be called New Tab; its saved title is better.
      const tab = item.tabIds.length === 1 && !item.id.startsWith("group:") ? tabFor(item.tabIds[0]) : null;
      if (tab) item = { ...item, title: lazy.tabTitle(tab) || item.title };
      const approveButton = el(doc, "button", { type: "button", class: "lima-cleanup-panel-approve", title: `${item.action}`, "aria-label": `Approve: ${item.action}, ${item.title}`,
        onclick: () => approve([item]) }, glyph(doc, "check"));
      const dismissButton = el(doc, "button", { type: "button", class: "lima-cleanup-panel-dismiss", title: "Dismiss", "aria-label": `Dismiss: ${item.title}`,
        onclick: () => dismiss(item) }, glyph(doc, "close"));
      const node = el(doc, "li", { class: "lima-cleanup-panel-row", "data-group": item.group, "data-id": item.id, "data-fresh": fresh || null,
        onmouseenter: () => preview(item), onmouseleave: () => preview(null), onfocusin: () => preview(item) },
        favicon(item),
        el(doc, "span", { class: "lima-cleanup-panel-copy" }, el(doc, "span", { class: "lima-cleanup-panel-title", title: item.title, text: item.title }),
          el(doc, "span", { class: "lima-cleanup-panel-detail", text: [item.action, item.detail].filter(Boolean).join(" · ") })),
        approveButton, dismissButton);
      shown.set(item.id, { item, row: node });
      if (fresh && !reduced(win)) node.animate([{ opacity: 0, translate: "0 -4px" }, { opacity: 1, translate: "0 0" }], { duration: MOTION.open, easing: "cubic-bezier(.2, .8, .25, 1)" });
      return node;
    };
    const fill = (items, { fresh = false } = {}) => {
      const rows = items.filter(item => !hidden.has(item.id) && !shown.has(item.id)).map(item => row(item, { fresh }));
      if (rows.length) {
        list.querySelector(".lima-cleanup-panel-tidy")?.remove();
        list.append(...rows);
      }
      tally();
      return rows.length;
    };
    const dismiss = item => {
      hidden.add(item.id);
      const entry = shown.get(item.id);
      if (!entry) return;
      const next = entry.row.nextElementSibling ?? entry.row.previousElementSibling;
      leave(entry);
      (next?.querySelector(".lima-cleanup-panel-approve") ?? panel).focus({ preventScroll: true });
    };
    const approve = async (items, { all = false } = {}) => {
      if (busy || !items.length) return;
      busy = true;
      tally();
      const keys = items.flatMap(item => item.keys);
      for (const item of items) shown.get(item.id)?.row.setAttribute("data-working", "");
      try {
        const done = await lazy.LimaTabCleanup.applySuggestions(win, scope, keys, { reviewedAt: review?.reviewedAt ?? 0 });
        const words = cleanupSummary(done);
        if (words) {
          lazy.showSidebarNotice(win, { title: words, detail: all && folder ? `in ${label}` : "",
            actions: [["Undo", () => lazy.undoCleanup(win, done.id)]] });
        } else lazy.showSidebarNotice(win, { title: "Nothing changed", detail: "Those tabs are in use now, or changed since" });
        // The rows' tabs have changed: nothing stays outlined from before.
        preview(null);
        for (const item of items) { const entry = shown.get(item.id); if (entry) leave(entry); }
        // What's left may not apply any more (a tab that closed with a copy).
        for (const entry of [...shown.values()]) {
          if (entry.item.tabIds.some(id => !tabFor(id))) leave(entry);
        }
        if (all) close();
      } catch (error) {
        for (const item of items) shown.get(item.id)?.row.removeAttribute("data-working");
        lazy.failed(win, all ? "Approve All" : "Approve", error);
      } finally {
        busy = false;
        if (!closed) tally();
      }
    };

    const onKey = event => {
      if (closed) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (!panel.contains(doc.activeElement) || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
      const buttons = [...list.querySelectorAll(".lima-cleanup-panel-approve")];
      const at = buttons.findIndex(button => button.closest("li").contains(doc.activeElement));
      const next = buttons[Math.max(0, Math.min(buttons.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))];
      if (next) { event.preventDefault(); next.focus(); }
    };
    const onPointer = event => {
      if (closed || panel.contains(event.target)) return;
      // Toasts (Undo) and the folder's own menu don't close it.
      if (event.target.closest?.("#lima-toasts, menupopup")) return;
      close();
    };
    const gone = new win.MutationObserver(() => { if (folder && !folder.isConnected) close(); });
    // Keyboard focus leaving the panel takes its outline with it.
    const onFocusOut = event => { if (!panel.contains(event.relatedTarget)) preview(null); };
    // A tab closing mid-review drops out of the outline.
    const onTabClose = event => { previewed = previewed.filter(tab => tab !== event.target); };
    // Suggestions are for the space you opened them in: switching away closes them.
    const space = lazy.LimaZen.activeSpaceId(win);
    // (Zen selects a tab in the new space; it fires no event of its own.)
    const onSpace = () => win.setTimeout(() => { if (!closed && lazy.LimaZen.activeSpaceId(win) !== space) close(); }, 0);
    function close({ instant = false } = {}) {
      if (closed) return;
      closed = true;
      unoutline();
      // It fades out where it is: the pointer passing over it does nothing.
      panel.inert = true;
      panel.style.pointerEvents = "none";
      doc.removeEventListener("keydown", onKey, true);
      doc.removeEventListener("mousedown", onPointer, true);
      panel.removeEventListener("focusout", onFocusOut);
      win.gBrowser.tabContainer.removeEventListener("TabClose", onTabClose);
      win.gBrowser.tabContainer.removeEventListener("TabSelect", onSpace);
      win.removeEventListener("ZenWorkspacesUIUpdate", onSpace);
      win.removeEventListener("resize", place);
      gone.disconnect();
      if (panel.limaClose === close) delete panel.limaClose;
      if (instant || reduced(win)) {
        const away = reduced(win) && !instant ? panel.animate([{ opacity: 1 }, { opacity: 0 }], { duration: MOTION.open }) : null;
        if (!away) { panel.remove(); return; }
        away.finished.catch(() => {}).finally(() => panel.remove());
        return;
      }
      const shift = panel.dataset.side === "right" ? "8px" : "-8px";
      panel.animate([{ opacity: 1, translate: "0 0" }, { opacity: 0, translate: `${shift} 0` }], { duration: MOTION.open, easing: "cubic-bezier(.5, 0, .75, .2)" })
        .finished.catch(() => {}).finally(() => panel.remove());
    }
    panel.limaClose = close;

    // The first look: Cleanup's quick review of this folder, at once.
    try {
      review = lazy.LimaTabCleanup.analyze(win, scope);
      // Only a folder in the space you're looking at.
      if (review.scope !== scope) throw new Error("Open the folder's space first.");
    } catch (error) {
      lazy.failed(win, "Clean Up This Folder", error);
      return null;
    }
    fill(panelItems(review.suggestions));
    (doc.getElementById("browser") ?? doc.documentElement).append(panel);
    place();
    doc.addEventListener("keydown", onKey, true);
    doc.addEventListener("mousedown", onPointer, true);
    panel.addEventListener("focusout", onFocusOut);
    win.gBrowser.tabContainer.addEventListener("TabClose", onTabClose);
    win.gBrowser.tabContainer.addEventListener("TabSelect", onSpace);
    win.addEventListener("ZenWorkspacesUIUpdate", onSpace);
    win.addEventListener("resize", place);
    if (folder) gone.observe(folder.parentNode ?? folder, { childList: true });
    const shift = panel.dataset.side === "right" ? "12px" : "-12px";
    panel.animate(reduced(win) ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, translate: `${shift} 0` }, { opacity: 1, translate: "0 0" }],
      { duration: reduced(win) ? MOTION.open : MOTION.gather, easing: "cubic-bezier(.2, .8, .25, 1)" });
    panel.focus({ preventScroll: true });
    win.requestAnimationFrame(() => {
      panel.dataset.firstPaintMs = String(Math.round(win.performance.now() - started));
    });

    // Then more: copies of one article at two addresses need the loaded
    // pages' own addresses, read in the background.
    lazy.readIdentities(win).catch(() => 0).then(() => {
      if (closed || (folder && !folder.isConnected)) return;
      let again = null;
      try { again = lazy.LimaTabCleanup.analyze(win, scope); } catch {}
      if (again?.scope !== scope) again = null;
      more.hidden = true;
      if (again) {
        review = again;
        fill(panelItems(again.suggestions), { fresh: true });
      } else tally();
      panel.dataset.filled = "";
      place();
    });
    return panel;
  },

  /** Closes the panel in `win`, if it's open. */
  close(win, options) {
    win.document.getElementById(PANEL_ID)?.limaClose?.(options);
  },
};
