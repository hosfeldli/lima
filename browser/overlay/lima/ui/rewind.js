/* Browsing Rewind: one timeline of History, Recently Closed, Recently
 * Cleared and Archived tabs, grouped by session, with a picture of each
 * page. A session opens into cards; a card or a whole session comes back
 * into the sidebar. The list is virtual: only the rows on screen exist, so
 * 10,000 entries scroll as smoothly as ten. */
import { bridge, el, errorText, icon, onEvent, setPage } from "./lib.js";
import { toast } from "./components.js";
import { FILTERS, SIZES, buildSessions, countsLabel, dayLabel, focusOrder, hostOf, layout, moveFocus, planSize, rangeLabel, restorePlan, sessionMarkdown, summary, timeOf, visibleRows } from "./rewind-timeline.sys.mjs";

const KIND_LABEL = { closed: "Closed", cleared: "Cleared", archived: "Archived" };
const STRIP = 5, STACK = 6;
const MEDIA_LIMIT = 900;

export async function renderBrowsingRewind(app) {
  setPage("Browsing Rewind", "history");
  const opened = performance.now();
  let entries = [], complete = false, filter = "all", query = "";
  let sessions = [], view = { rows: [], height: 0, columns: 1, card: 0 }, order = [];
  const expanded = new Set();
  let focusKey = null;
  const media = new Map();
  const wanted = new Map();
  const rendered = new Map();
  const returned = new Set();

  const search = el("input", { type: "search", class: "rw-search", placeholder: "Search titles, sites and pages", "aria-label": "Search your timeline",
    autocomplete: "off", spellcheck: "false" });
  const chips = el("div", { class: "rw-filters", role: "group", "aria-label": "Show" },
    FILTERS.map(([id, label]) => el("button", { type: "button", "data-filter": id, "aria-pressed": String(id === filter), onclick: () => setFilter(id) }, label)));
  const status = el("p", { class: "rw-status", role: "status" });
  const canvas = el("div", { class: "rw-canvas", role: "list", "aria-label": "Sessions" });
  const scroller = el("div", { class: "rw-scroller", tabindex: "-1" }, canvas);
  const emptyNote = el("div", { class: "rw-empty", hidden: true });
  app.replaceChildren(
    el("header", { class: "bar rw-bar" }, el("h1", {}, el("span", { class: "title-icon" }, icon("history")), el("span", { text: "Browsing Rewind" })),
      el("div", { class: "spacer" }), el("label", { class: "rw-search-field" }, icon("search"), search)),
    el("div", { class: "rw-toolbar" }, chips, status),
    scroller, emptyNote);
  document.documentElement.dataset.rewind = "loading";

  // MARK: Data

  /** Laid out and ready to paint: the time the benchmark reports. */
  function mark(name) {
    void canvas.getBoundingClientRect().height;
    document.documentElement.dataset[name] = String(Math.round(performance.now() - opened));
    document.documentElement.dataset[`${name}FromLoad`] = String(Math.round(performance.now()));
  }

  async function load({ keepScroll = false } = {}) {
    const top = scroller.scrollTop;
    // The newest few hundred first, so the page is there at once, while
    // the rest (up to 10,000) loads alongside.
    const firstRequest = bridge.browser("rewindTimeline", { limit: 400 }).catch(error => ({ error }));
    const allRequest = bridge.browser("rewindTimeline", { limit: 10_000 }).catch(() => null);
    const first = await firstRequest;
    if (first.error) { showError(first.error); return; }
    entries = first.entries;
    complete = first.complete;
    rebuild();
    if (keepScroll) scroller.scrollTop = top;
    mark("rewindFirstPaint");
    if (document.documentElement.dataset.rewind === "loading") document.documentElement.dataset.rewind = "ready";
    const all = complete ? null : await allRequest;
    if (all) {
      const keep = scroller.scrollTop;
      entries = all.entries;
      complete = all.complete;
      rebuild();
      scroller.scrollTop = keep;
    }
    mark("rewindLoaded");
    document.documentElement.dataset.rewindEntries = String(entries.length);
    document.documentElement.dataset.rewind = "complete";
    if (query) searchOlder();
  }

  function showError(error) {
    document.documentElement.dataset.rewind = "error";
    canvas.replaceChildren();
    emptyNote.hidden = false;
    emptyNote.replaceChildren(icon("warning"), el("p", { text: errorText(error) }),
      el("button", { class: "ghost", onclick: () => load() }, "Try Again"));
  }

  /** History older than what's loaded, when a search asks for it. */
  let searchTicket = 0;
  async function searchOlder() {
    if (complete) return;
    const ticket = ++searchTicket;
    const asked = query;
    const found = await bridge.browser("rewindTimeline", { query: asked, limit: 2000 }).catch(() => null);
    if (!found || ticket !== searchTicket || asked !== query) return;
    const known = new Set(entries.map(entry => entry.k));
    const older = found.entries.filter(entry => !known.has(entry.k));
    if (older.length) { entries = entries.concat(older); rebuild(); }
  }

  function rebuild() {
    sessions = buildSessions(entries, { filter, query });
    for (const key of expanded) if (!sessions.some(session => session.key === key)) expanded.delete(key);
    relayout();
    const pages = sessions.reduce((sum, session) => sum + session.items.length, 0);
    status.textContent = !sessions.length ? "" : `${pages.toLocaleString()} ${pages === 1 ? "page" : "pages"} in ${sessions.length.toLocaleString()} ${sessions.length === 1 ? "session" : "sessions"}`;
    emptyNote.hidden = sessions.length > 0;
    if (!sessions.length) {
      const words = { all: "Pages you visit, close or clear show up here.", closed: "Tabs you close show up here.",
        cleared: "Tabs you clear with Clear All show up here.", archived: "Tabs Cleanup archives show up here." };
      emptyNote.replaceChildren(icon(query ? "search" : "history"),
        el("p", { text: query ? `Nothing matches “${query}”.` : words[filter] }),
        el("p", { class: "muted", text: "Private windows are never recorded." }));
    }
  }

  // MARK: Layout and drawing

  const contentWidth = () => {
    const style = getComputedStyle(scroller);
    const inner = scroller.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return Math.min(1040, Math.max(200, Math.floor(inner - 36)));
  };

  function relayout() {
    const width = contentWidth();
    // The rail takes 36 px; cards sit 8 px in from the session text.
    view = layout(sessions, { expanded, width: width - 8 });
    canvas.style.width = `${width + 36}px`;
    order = focusOrder(sessions, expanded);
    if (!order.some(item => item.key === focusKey)) focusKey = order[0]?.key ?? null;
    canvas.style.height = `${view.height}px`;
    canvas.style.setProperty("--rw-columns", view.columns);
    canvas.style.setProperty("--rw-card", `${view.card}px`);
    // Keyboard focus stays where it was as the rows are drawn again.
    const focused = canvas.contains(document.activeElement) ? document.activeElement.dataset.focus ?? focusKey : null;
    for (const node of rendered.values()) node.remove();
    rendered.clear();
    draw(focused);
  }

  function draw(focused = canvas.contains(document.activeElement) ? document.activeElement.dataset.focus : null) {
    const shown = visibleRows(view.rows, scroller.scrollTop, scroller.clientHeight || 900);
    const keys = new Set(shown.map(row => row.key));
    for (const [key, node] of rendered) if (!keys.has(key)) { node.remove(); rendered.delete(key); }
    for (const row of shown) {
      if (rendered.has(row.key)) continue;
      const node = drawRow(row);
      node.style.transform = `translateY(${row.top}px)`;
      node.style.height = `${row.height}px`;
      rendered.set(row.key, node);
      canvas.append(node);
    }
    if (focused) canvas.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    requestMedia();
  }

  function drawRow(row) {
    if (row.type === "day") return el("div", { class: "rw-row rw-day", role: "presentation" }, el("h2", { text: dayLabel(row.at) }));
    if (row.type === "session") return drawSession(row);
    return el("div", { class: "rw-row rw-cards", role: "presentation" },
      row.session.items.slice(row.start, row.end).map((item, offset) => drawCard(row.session, item, row.start + offset)));
  }

  const focusable = key => ({ "data-focus": key, tabindex: key === focusKey ? "0" : "-1" });

  function drawSession({ session, open }) {
    const strip = open ? null : el("div", { class: "rw-strip", "aria-hidden": "true", onclick: () => toggle(session) },
      session.items.slice(0, STRIP).map(item => thumb(item, "rw-strip-thumb")),
      session.items.length > STRIP ? el("span", { class: "rw-more", text: `+${session.items.length - STRIP}` }) : null);
    const stack = el("span", { class: "rw-stack", "aria-hidden": "true" },
      distinctHosts(session).slice(0, STACK).map(item => favicon(item)));
    return el("section", { class: `rw-row rw-session${open ? " open" : ""}`, role: "listitem", "aria-label": `${rangeLabel(session)}, ${countsLabel(session)}` },
      el("span", { class: "rw-node", "aria-hidden": "true" }),
      el("div", { class: "rw-head" },
        el("button", { type: "button", class: "rw-toggle", "aria-expanded": String(open), ...focusable(session.key),
          onclick: () => toggle(session), onfocus: () => { focusKey = session.key; } },
          stack,
          el("span", { class: "rw-head-text" },
            el("strong", { class: "rw-what", text: summary(session) }),
            el("span", { class: "rw-meta" }, el("time", { text: rangeLabel(session) }), " · ", countsLabel(session))),
          icon("chevron", "icon rw-chevron")),
        el("button", { type: "button", class: "rw-restore rw-save", tabindex: "-1", title: "A research note listing this session's pages, by site",
          onclick: () => saveSession(session) }, icon("note"), "Save as Note"),
        el("button", { type: "button", class: "rw-restore", tabindex: session.key === focusKey ? "0" : "-1",
          onclick: () => restoreSession(session) }, icon("undo"), "Restore Session")),
      strip);
  }

  function drawCard(session, item, index) {
    const key = `${session.key}#${item.k}`;
    const host = hostOf(item.url);
    const label = `${item.title}, ${host}, ${timeOf(item.at)}${KIND_LABEL[item.kind] ? `, ${KIND_LABEL[item.kind]}` : ""}`;
    return el("button", { type: "button", class: `rw-card${returned.has(item.k) ? " returned" : ""}`, role: "listitem", ...focusable(key),
      "data-kind": item.kind, "data-restored": item.restored ? "" : null, title: `${item.title}\n${item.url}`, "aria-label": `Restore ${label}`,
      onclick: () => restoreItems([item], session), onfocus: () => { focusKey = key; } },
      thumb(item, "rw-card-thumb"),
      el("span", { class: "rw-card-text" },
        el("span", { class: "rw-card-title" }, favicon(item), el("span", { text: item.title })),
        el("span", { class: "rw-card-meta" },
          el("span", { class: "rw-site", text: host }), el("time", { text: timeOf(item.at) }),
          KIND_LABEL[item.kind] ? el("span", { class: "rw-kind", text: item.restored ? "Restored" : KIND_LABEL[item.kind] }) : null)));
  }

  function distinctHosts(session) {
    const seen = new Set(), list = [];
    for (const item of session.items) {
      const host = hostOf(item.url);
      if (seen.has(host)) continue;
      seen.add(host);
      list.push(item);
      if (list.length >= STACK) break;
    }
    return list;
  }

  // MARK: Pictures and icons, loaded for what's on screen

  function thumb(item, className) {
    const frame = el("span", { class: `rw-thumb ${className}`, "data-media": item.k, "data-part": "thumbnail" },
      el("span", { class: "rw-thumb-letter", text: hostOf(item.url).slice(0, 1).toUpperCase() }));
    paint(frame, item);
    return frame;
  }

  function favicon(item) {
    const node = el("span", { class: "rw-favicon", "data-media": item.k, "data-part": "icon" },
      el("span", { class: "rw-favicon-letter", text: hostOf(item.url).slice(0, 1).toUpperCase() }));
    paint(node, item);
    return node;
  }

  function paint(node, item) {
    const found = media.get(item.k);
    if (!found) { wanted.set(item.k, item); return; }
    const source = found[node.dataset.part];
    if (!source || node.querySelector("img")) return;
    const image = el("img", { src: source, alt: "", decoding: "async", draggable: "false" });
    node.append(image);
    // Fades in once decoded; a picture seen before is ready at once.
    if (node.dataset.part === "thumbnail") {
      if (image.complete && image.naturalWidth) node.classList.add("loaded");
      else image.decode().then(() => node.classList.add("loaded"), () => node.classList.add("loaded"));
    }
  }

  let mediaTimer = 0;
  function requestMedia() {
    if (mediaTimer || !wanted.size) return;
    mediaTimer = setTimeout(async () => {
      mediaTimer = 0;
      const batch = [...wanted.values()].slice(0, 60);
      for (const item of batch) wanted.delete(item.k);
      const found = await bridge.browser("rewindMedia", { items: batch.map(item => ({ key: item.k, url: item.url, ...item.id ? { id: item.id } : {} })) })
        .catch(() => ({}));
      for (const item of batch) {
        media.set(item.k, found?.[item.k] ?? {});
        for (const node of canvas.querySelectorAll(`[data-media="${CSS.escape(item.k)}"]`)) paint(node, item);
      }
      while (media.size > MEDIA_LIMIT) media.delete(media.keys().next().value);
      // Only what's still on screen.
      const onScreen = new Set([...canvas.querySelectorAll("[data-media]")].map(node => node.dataset.media));
      for (const key of wanted.keys()) if (!onScreen.has(key)) wanted.delete(key);
      requestMedia();
    }, 16);
  }

  // MARK: Actions

  function setFilter(id) {
    filter = id;
    for (const button of chips.children) button.setAttribute("aria-pressed", String(button.dataset.filter === id));
    scroller.scrollTop = 0;
    rebuild();
  }

  function toggle(session) {
    if (expanded.has(session.key)) expanded.delete(session.key); else expanded.add(session.key);
    focusKey = session.key;
    relayout();
    reveal(session.key, true);
  }

  async function restoreSession(session) {
    const plan = restorePlan(session.items);
    const count = planSize(plan);
    if (!count) { toast("Everything in this session is already open."); return; }
    if (plan.urls.length > 20 && !confirm(`Open ${plan.urls.length} pages from History?`)) return;
    await restore(plan, session.items);
  }

  /** A research note from a session: its pages under each site, with when it was. */
  async function saveSession(session) {
    try {
      const note = await bridge.browser("createNote", { title: `Research: ${summary(session)}`.slice(0, 120), markdown: sessionMarkdown(session, rangeLabel(session)) });
      toast("Saved as a note", "ok", "note");
      bridge.openTab(`about:lima?note=${encodeURIComponent(note.id)}`);
    } catch (error) { toast(errorText(error), "bad"); }
  }

  async function restoreItems(items) {
    const plan = restorePlan(items.map(item => item.kind === "cleared" ? { ...item, group: null } : item));
    // A single page from History opens again, as a link would.
    if (!plan.ids.length && !plan.urls.length && items[0]) plan.urls.push(items[0].url);
    await restore(plan, items);
  }

  async function restore(plan, items) {
    try {
      const result = await bridge.browser("rewindRestore", plan);
      const now = Date.now();
      for (const item of items) {
        if (item.kind !== "history") item.restored ??= now;
        returned.add(item.k);
      }
      toast(`Restored ${result.restored} ${result.restored === 1 ? "page" : "pages"}`, "ok", "undo");
      for (const [key, node] of rendered) if (node.classList.contains("rw-cards")) { node.remove(); rendered.delete(key); }
      draw();
      setTimeout(() => { for (const item of items) returned.delete(item.k); }, 1200);
    } catch (error) {
      toast(errorText(error), "bad");
    }
  }

  // MARK: Keyboard

  /** Scrolls a focus target into view, draws it and focuses it. */
  function reveal(key, focus = false) {
    const at = order.find(item => item.key === key);
    if (!at) return;
    const row = at.item
      ? view.rows.find(candidate => candidate.type === "cards" && candidate.session === at.session && at.index >= candidate.start && at.index < candidate.end)
      : view.rows.find(candidate => candidate.type === "session" && candidate.key === key);
    if (!row) return;
    const top = scroller.scrollTop, height = scroller.clientHeight;
    if (row.top < top + 8) scroller.scrollTop = Math.max(0, row.top - (at.item ? 8 : SIZES.day));
    else if (row.top + row.height > top + height - 8) scroller.scrollTop = row.top + row.height - height + 8;
    draw();
    for (const node of canvas.querySelectorAll("[data-focus]")) node.tabIndex = node.dataset.focus === key ? 0 : -1;
    for (const node of canvas.querySelectorAll(".rw-restore")) node.tabIndex = -1;
    if (!at.item) {
      const restoreButton = canvas.querySelector(`[data-focus="${CSS.escape(key)}"]`)?.closest(".rw-head")?.querySelector(".rw-restore");
      if (restoreButton) restoreButton.tabIndex = 0;
    }
    if (focus) canvas.querySelector(`[data-focus="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  }

  scroller.addEventListener("keydown", event => {
    if (event.target === search || event.metaKey || event.ctrlKey || event.altKey) return;
    const at = Math.max(0, order.findIndex(item => item.key === focusKey));
    const here = order[at];
    if (event.key === "Escape" && here?.session && expanded.has(here.session.key)) {
      expanded.delete(here.session.key);
      focusKey = here.session.key;
      relayout();
      reveal(focusKey, true);
      event.preventDefault();
      return;
    }
    if (event.key === "ArrowRight" && here && !here.item && !expanded.has(here.session.key)) { toggle(here.session); reveal(focusKey, true); event.preventDefault(); return; }
    if (event.key === "ArrowLeft" && here && !here.item && expanded.has(here.session.key)) { toggle(here.session); reveal(focusKey, true); event.preventDefault(); return; }
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const next = moveFocus(order, at, event.key, view.columns);
    focusKey = order[next]?.key ?? focusKey;
    reveal(focusKey, true);
    event.preventDefault();
  });

  // "/" finds; ↓ from the search goes to the timeline.
  document.addEventListener("keydown", event => {
    if (event.key === "/" && document.activeElement !== search && !event.metaKey && !event.ctrlKey) { search.focus(); search.select(); event.preventDefault(); }
  });
  search.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" && focusKey) { reveal(focusKey, true); event.preventDefault(); }
    if (event.key === "Escape" && search.value) { search.value = ""; onQuery(); event.preventDefault(); }
  });

  // MARK: Scrolling, resizing, searching and changes

  let frame = 0;
  scroller.addEventListener("scroll", () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; draw(); });
  }, { passive: true });
  let width = 0;
  new ResizeObserver(() => {
    const next = contentWidth();
    if (next === width) { draw(); return; }
    width = next;
    relayout();
  }).observe(scroller);

  let queryTimer = 0;
  function onQuery() {
    clearTimeout(queryTimer);
    queryTimer = setTimeout(() => {
      query = search.value.trim();
      scroller.scrollTop = 0;
      rebuild();
      if (query.length >= 2) searchOlder();
    }, 90);
  }
  search.addEventListener("input", onQuery);

  let changeTimer = 0;
  const off = onEvent(message => {
    if (message.event !== "browsing.changed") return;
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => load({ keepScroll: true }), 600);
  });
  window.addEventListener("unload", off, { once: true });

  await load();
}
