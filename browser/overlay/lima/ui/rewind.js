/* Browsing Rewind: one timeline of History, Recently Closed, Recently
 * Cleared and Archived tabs, grouped by session, with a picture of each
 * page. A session opens into cards; a card or a whole session comes back
 * into the sidebar. The list is virtual: only the rows on screen exist, so
 * 10,000 entries scroll as smoothly as ten.
 *
 * ⌘-click cards to choose pages, then restore just those, into a folder
 * you name, or save them as a session that stays until you forget it. A
 * session of more than 12 pages shows what will come back first.
 *
 * Above the timeline, "Coming back" keeps what's waiting for you in one
 * place: snoozed tabs with when each wakes (Open Now brings one back), and
 * your saved sessions, which stay until you forget them. */
import { bridge, call, el, errorText, icon, onEvent, setPage, viewTransition } from "./lib.js";
import { relevantSessions, sessionHosts } from "./learning.sys.mjs";
import { toast } from "./components.js";
import { FILTERS, SIZES, buildSessions, comingBack, countsLabel, fromOtherApps, dayLabel, focusOrder, hostOf, layout, moveFocus, planSize, rangeLabel, restorePlan, sessionMarkdown, summary, timeOf, visibleRows } from "./rewind-timeline.sys.mjs";

const KIND_LABEL = { closed: "Closed", cleared: "Cleared", archived: "Archived", saved: "Saved" };
const STRIP = 5, STACK = 6;
/** A session larger than this shows what will come back before it does. */
const PREVIEW_OVER = 12;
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
  /** Pages you chose with ⌘-click, by key. */
  const selected = new Map();

  const search = el("input", { type: "search", class: "rw-search", placeholder: "Search titles, sites and pages", "aria-label": "Search your timeline",
    autocomplete: "off", spellcheck: "false" });
  const chips = el("div", { class: "rw-filters", role: "group", "aria-label": "Show" },
    FILTERS.map(([id, label]) => el("button", { type: "button", "data-filter": id, "aria-pressed": String(id === filter), onclick: () => viewTransition(() => setFilter(id)) }, label)));
  const status = el("p", { class: "rw-status", role: "status" });
  const jump = el("select", { class: "rw-jump", "aria-label": "Go to a day", onchange: () => { const day = jump.value; viewTransition(() => goToDay(day)); } });
  const selectionCount = el("strong", { class: "rw-selection-count" });
  const selectionBar = el("div", { class: "rw-selection", role: "toolbar", "aria-label": "Chosen pages", hidden: true },
    selectionCount,
    el("button", { type: "button", class: "rw-restore", onclick: () => restoreItems([...selected.values()]).then(clearSelection) }, icon("undo"), "Restore"),
    el("button", { type: "button", class: "ghost", onclick: () => openSheet("folder", [...selected.values()], { title: "Chosen pages" }) }, "Restore Into Folder…"),
    el("button", { type: "button", class: "ghost", onclick: () => openSheet("save", [...selected.values()], { title: "Chosen pages" }) }, "Save as Session…"),
    el("button", { type: "button", class: "ghost", onclick: () => clearSelection() }, "Clear"));
  const coming = el("section", { class: "rw-coming", "aria-label": "Coming back", hidden: true });
  let snoozed = [];
  const canvas = el("div", { class: "rw-canvas", role: "list", "aria-label": "Sessions" });
  const scroller = el("div", { class: "rw-scroller", tabindex: "-1" }, canvas);
  const emptyNote = el("div", { class: "rw-empty", hidden: true });
  app.replaceChildren(
    el("header", { class: "bar rw-bar" }, el("h1", {}, el("span", { class: "title-icon" }, icon("history")), el("span", { text: "Browsing Rewind" })),
      el("div", { class: "spacer" }), el("label", { class: "rw-search-field" }, icon("search"), search)),
    el("div", { class: "rw-toolbar" }, chips, jump, status),
    coming, scroller, emptyNote, selectionBar);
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

  // Sessions with sites you often bring back (on-device learning, when on).
  let often = new Set();
  let relevanceTicket = 0;
  function markRelevant() {
    const ticket = ++relevanceTicket;
    const asked = sessions.slice(0, 400).map(session => ({ key: session.key, hosts: sessionHosts(session) }));
    if (!asked.length) return;
    call("learning.sessionRelevance", { sessions: asked }).then(relevance => {
      if (ticket !== relevanceTicket) return;
      const next = relevantSessions(relevance ?? {});
      if ([...next].join() === [...often].join()) return;
      often = next;
      for (const [key, node] of rendered) if (node.classList.contains("rw-session")) { node.remove(); rendered.delete(key); }
      draw();
    }).catch(() => {});
  }

  /** The "Coming back" shelf: snoozed tabs by when they wake, saved
   * sessions, and From other apps (pages Mini Lima put away in the last 7
   * days, by the app they came from). Hidden while searching, and when
   * there's nothing waiting. */
  function paintComing() {
    const shelf = comingBack({ snoozed, entries });
    const fromApps = fromOtherApps(entries);
    coming.hidden = !!query || (!shelf.snoozed.length && !shelf.saved.length && !fromApps.length);
    if (coming.hidden) { coming.replaceChildren(); return; }
    const wake = async item => {
      try {
        const { woke } = await bridge.browser("rewindWake", { ids: [item.id] });
        snoozed = snoozed.filter(entry => entry.id !== item.id);
        paintComing();
        if (woke) toast(`“${item.title}” is back in your tabs`, "ok", "undo");
      } catch (error) { toast(errorText(error), "bad"); }
    };
    const shown = shelf.snoozed.slice(0, 6);
    coming.replaceChildren(
      shelf.snoozed.length ? el("div", { class: "rw-coming-group" },
        el("h2", {}, icon("clock"), el("span", { text: "Snoozed" }), el("span", { class: "rw-coming-count", text: String(shelf.snoozed.length) })),
        el("ul", { class: "rw-coming-list" }, shown.map(item => el("li", { class: "rw-coming-tab", "data-soon": item.soon ? "" : null, "data-id": item.id },
          el("span", { class: "rw-coming-when" }, item.soon ? el("span", { class: "rw-coming-dot", "aria-hidden": "true" }) : null, item.label),
          el("span", { class: "rw-coming-title", title: item.url, text: item.title }),
          el("span", { class: "rw-coming-host", text: item.host }),
          el("button", { type: "button", class: "ghost", "aria-label": `Open ${item.title} now`, onclick: () => wake(item) }, "Open Now")))),
        shelf.snoozed.length > shown.length ? el("p", { class: "muted rw-coming-more", text: `and ${shelf.snoozed.length - shown.length} more, the last ${shelf.snoozed.at(-1).label}` }) : null) : null,
      shelf.saved.length ? el("div", { class: "rw-coming-group" },
        el("h2", {}, icon("bookmark"), el("span", { text: "Saved sessions" }), el("span", { class: "rw-coming-count", text: String(shelf.saved.length) })),
        el("div", { class: "rw-coming-saved" }, shelf.saved.slice(0, 8).map(group => el("button", { type: "button", class: "rw-coming-session",
          onclick: () => viewTransition(() => { setFilter("saved"); focusKey = group.key; reveal(group.key, true); }) },
          el("strong", { text: group.name }), el("span", { class: "muted", text: `${group.count} ${group.count === 1 ? "page" : "pages"} · kept until you forget it` }))))) : null,
      fromApps.length ? el("div", { class: "rw-coming-group rw-from-apps" },
        el("h2", {}, icon("app"), el("span", { text: "From other apps" }), el("span", { class: "rw-coming-count", text: String(fromApps.length) })),
        el("ul", { class: "rw-coming-list" }, fromApps.slice(0, 6).map(item => el("li", { class: "rw-coming-tab", "data-k": item.k },
          el("span", { class: "rw-coming-when", text: `${item.app} · ${timeOf(item.at)}` }),
          el("span", { class: "rw-coming-title", title: item.url, text: item.title }),
          el("span", { class: "rw-coming-host", text: item.host }),
          el("button", { type: "button", class: "ghost", "aria-label": `Open ${item.title}`, onclick: () => {
            const entry = entries.find(candidate => candidate.k === item.k);
            if (entry) restoreItems([entry]).then(() => paintComing());
          } }, "Open")))),
        fromApps.length > 6 ? el("p", { class: "muted rw-coming-more", text: `and ${fromApps.length - 6} more this week` }) : null,
        el("p", { class: "muted rw-coming-more", text: "Pages you put away in Mini Lima wait here for 7 days." })) : null);
  }
  async function loadComing() {
    snoozed = await bridge.browser("rewindSnoozed", {}).catch(() => []);
    paintComing();
  }

  function rebuild() {
    paintComing();
    sessions = buildSessions(entries, { filter, query });
    markRelevant();
    for (const key of expanded) if (!sessions.some(session => session.key === key)) expanded.delete(key);
    relayout();
    const pages = sessions.reduce((sum, session) => sum + session.items.length, 0);
    fillDays();
    status.textContent = !sessions.length ? "" : `${pages.toLocaleString()} ${pages === 1 ? "page" : "pages"} in ${sessions.length.toLocaleString()} ${sessions.length === 1 ? "session" : "sessions"}`;
    emptyNote.hidden = sessions.length > 0;
    if (!sessions.length) {
      const words = { all: "Pages you visit, close or clear show up here.", closed: "Tabs you close show up here.",
        cleared: "Tabs you clear with Clear All show up here.", archived: "Tabs Cleanup archives show up here.",
        saved: "Sessions you save stay here until you forget them. Choose pages with ⌘-click, or use a session's ⋯ menu." };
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
            el("span", { class: "rw-meta" }, el("time", { text: rangeLabel(session) }), " · ", countsLabel(session),
              often.has(session.key) ? el("span", { class: "rw-often", title: "From what Lima learned on this Mac" }, " · Sites you often bring back") : null)),
          icon("chevron", "icon rw-chevron")),
        el("button", { type: "button", class: "rw-restore rw-save", tabindex: "-1", title: "A research note listing this session's pages, by site",
          onclick: () => saveSessionAsNote(session) }, icon("note"), "Save as Note"),
        el("button", { type: "button", class: "rw-restore", tabindex: session.key === focusKey ? "0" : "-1",
          onclick: () => restoreSession(session) }, icon("undo"), "Restore Session"),
        el("button", { type: "button", class: "rw-more-button", tabindex: "-1", "aria-label": "More for this session", "aria-haspopup": "menu",
          onclick: event => sessionMenu(session, event.currentTarget) }, icon("more"))),
      strip);
  }

  function drawCard(session, item, index) {
    const key = `${session.key}#${item.k}`;
    const host = hostOf(item.url);
    const label = `${item.title}, ${host}, ${timeOf(item.at)}${KIND_LABEL[item.kind] ? `, ${KIND_LABEL[item.kind]}` : ""}`;
    return el("button", { type: "button", class: `rw-card${returned.has(item.k) ? " returned" : ""}`, role: "listitem", ...focusable(key),
      "data-kind": item.kind, "data-restored": item.restored ? "" : null, "data-selected": selected.has(item.k) ? "" : null,
      "aria-pressed": selected.size ? String(selected.has(item.k)) : null,
      title: `${item.title}\n${item.url}\n⌘-click to choose`, "aria-label": `${selected.size ? "Choose" : "Restore"} ${label}`,
      onclick: event => (event.metaKey || event.shiftKey || selected.size) ? toggleSelected(item) : restoreItems([item], session),
      onfocus: () => { focusKey = key; } },
      el("span", { class: "rw-check", "aria-hidden": "true" }, icon("check")),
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
    if (id === filter) return;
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
    // A large session shows what will come back, to choose from, first.
    if (session.items.length > PREVIEW_OVER) { openSheet("restore", session.items, { title: summary(session), session }); return; }
    await restore(plan, session.items);
  }

  /** A research note from a session: its pages under each site, with when it was. */
  async function saveSessionAsNote(session) {
    try {
      const note = await bridge.browser("createNote", { title: `Research: ${summary(session)}`.slice(0, 120), markdown: sessionMarkdown(session, rangeLabel(session)) });
      toast("Saved as a note", "ok", "note");
      bridge.openTab(`about:lima?note=${encodeURIComponent(note.id)}`);
    } catch (error) { toast(errorText(error), "bad"); }
  }

  /** Just these pages: a cleared page comes back by itself, not its whole batch. */
  const pagesPlan = items => {
    const plan = restorePlan(items.map(item => item.kind === "cleared" ? { ...item, group: null } : item));
    // A single page from History opens again, as a link would.
    if (!plan.ids.length && !plan.urls.length && items[0]) plan.urls.push(items[0].url);
    return plan;
  };

  async function restoreItems(items, _session, folder = "") {
    if (!items.length) return;
    await restore({ ...pagesPlan(items), ...folder ? { folder } : {} }, items);
  }

  // MARK: Choosing pages

  function toggleSelected(item) {
    if (selected.has(item.k)) selected.delete(item.k); else selected.set(item.k, item);
    showSelection();
  }

  function clearSelection() {
    selected.clear();
    showSelection();
  }

  function showSelection() {
    selectionBar.hidden = !selected.size;
    selectionCount.textContent = `${selected.size} ${selected.size === 1 ? "page" : "pages"} chosen`;
    document.documentElement.dataset.rewindSelected = String(selected.size);
    for (const [key, node] of rendered) if (node.classList.contains("rw-cards")) { node.remove(); rendered.delete(key); }
    draw();
  }

  /** A session's ⋯ menu: choose pages, restore into a folder, save or forget it. */
  function sessionMenu(session, anchor) {
    document.querySelector(".rw-menu")?.remove();
    const close = () => { menu.remove(); document.removeEventListener("pointerdown", outside, true); };
    const outside = event => { if (!menu.contains(event.target) && event.target !== anchor) close(); };
    const entry = (label, run) => el("button", { type: "button", role: "menuitem", onclick: () => { close(); run(); } }, label);
    const menu = el("div", { class: "rw-menu", role: "menu", "aria-label": "Session" },
      entry("Choose Pages…", () => openSheet("restore", session.items, { title: summary(session), session })),
      entry("Restore Into Folder…", () => openSheet("folder", session.items, { title: summary(session), session })),
      session.name ? entry("Forget Saved Session", () => forgetSession(session)) : entry("Save Session…", () => openSheet("save", session.items, { title: summary(session), session })));
    menu.addEventListener("keydown", event => {
      const items = [...menu.querySelectorAll("button")];
      const at = items.indexOf(document.activeElement);
      if (event.key === "Escape") { close(); anchor.focus(); event.preventDefault(); }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus(); event.preventDefault(); }
    });
    const box = anchor.getBoundingClientRect();
    menu.style.insetBlockStart = `${box.bottom + 4}px`;
    menu.style.insetInlineEnd = `${Math.max(8, innerWidth - box.right)}px`;
    document.body.append(menu);
    document.addEventListener("pointerdown", outside, true);
    menu.querySelector("button").focus();
  }

  /** The sheet that shows the pages first: restore them (`restore`), into a
   * named folder (`folder`), or save them as a session (`save`). Every page
   * starts chosen; untick any you don't want. */
  function openSheet(mode, items, { title = "", session = null } = {}) {
    if (!items.length) return;
    const pages = [...new Map(items.map(item => [item.url, item])).values()];
    const boxes = pages.map(item => el("input", { type: "checkbox", checked: true, "aria-label": item.title }));
    const name = el("input", { type: "text", class: "rw-sheet-name", value: session?.name ?? title, maxlength: "120", "aria-label": mode === "save" ? "Session name" : "Folder name" });
    const intoFolder = el("input", { type: "checkbox", checked: mode === "folder" });
    const action = el("button", { type: "submit", class: "primary" });
    const all = el("input", { type: "checkbox", checked: true, "aria-label": "Choose every page" });
    const chosen = () => pages.filter((_, index) => boxes[index].checked);
    const update = () => {
      const count = chosen().length;
      const nouns = `${count} ${count === 1 ? "Page" : "Pages"}`;
      action.textContent = mode === "save" ? `Save ${nouns}` : `Restore ${nouns}`;
      action.disabled = !count || ((mode === "save" || intoFolder.checked) && !name.value.trim());
      all.checked = count === pages.length;
      all.indeterminate = count > 0 && count < pages.length;
      name.disabled = mode !== "save" && !intoFolder.checked;
    };
    all.addEventListener("change", () => { for (const box of boxes) box.checked = all.checked; update(); });
    const dialog = el("dialog", { class: "rw-sheet", "aria-label": mode === "save" ? "Save session" : "Restore pages" });
    const form = el("form", { method: "dialog" },
      el("h2", { text: mode === "save" ? "Save as a session" : `Restore from ${title}` }),
      el("p", { class: "muted", text: mode === "save" ? "Saved sessions stay in Browsing Rewind until you forget them, however long you keep the timeline."
        : "These pages come back into the sidebar. Untick any you don't want." }),
      mode === "save" ? el("label", { class: "rw-sheet-row" }, "Name", name)
        : el("label", { class: "rw-sheet-row" }, intoFolder, "Into a new folder named", name),
      el("label", { class: "rw-sheet-all" }, all, `All ${pages.length} pages`),
      el("ul", { class: "rw-sheet-list" }, pages.map((item, index) => el("li", {},
        el("label", {}, boxes[index], favicon(item), el("span", { class: "rw-sheet-title", text: item.title }), el("span", { class: "rw-site", text: hostOf(item.url) }))))),
      el("div", { class: "rw-sheet-foot" }, el("button", { type: "button", class: "ghost", onclick: () => dialog.close() }, "Cancel"), action));
    form.addEventListener("change", update);
    form.addEventListener("input", update);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const picked = chosen();
      action.disabled = true;
      dialog.close();
      if (mode === "save") await saveSession(name.value.trim(), picked);
      // Every page of a session, as it was: cleared batches come back whole, in their groups.
      else if (session && picked.length === pages.length && !intoFolder.checked) await restore(restorePlan(session.items), session.items);
      else await restoreItems(picked, session, intoFolder.checked ? name.value.trim() : "");
      clearSelection();
    });
    dialog.append(form);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    update();
    dialog.showModal();
    document.documentElement.dataset.rewindSheet = mode;
    dialog.addEventListener("close", () => { delete document.documentElement.dataset.rewindSheet; }, { once: true });
    action.focus();
  }

  async function saveSession(name, items) {
    try {
      await bridge.browser("rewindSave", { name, pages: items.map(item => ({ url: item.url, title: item.title, at: item.at,
        ...item.folder ? { folder: item.folder } : {}, ...item.id && item.kind !== "saved" ? { id: item.id } : {} })) });
      toast(`Saved “${name}”, ${items.length} ${items.length === 1 ? "page" : "pages"}`, "ok", "check");
    } catch (error) { toast(errorText(error), "bad"); }
  }

  async function forgetSession(session) {
    if (!confirm(`Forget “${session.name}”? Its ${session.items.length} ${session.items.length === 1 ? "page goes" : "pages go"} from Browsing Rewind.`)) return;
    try {
      await bridge.browser("rewindForget", { group: session.group });
      entries = entries.filter(entry => !(entry.kind === "saved" && entry.group === session.group));
      rebuild();
      toast(`Forgot “${session.name}”`);
    } catch (error) { toast(errorText(error), "bad"); }
  }

  // MARK: Days

  /** The day menu: every day in the timeline, newest first. */
  function fillDays() {
    const days = view.rows.filter(row => row.type === "day");
    jump.hidden = days.length < 2;
    jump.replaceChildren(el("option", { value: "", text: "Go to day", disabled: true, selected: true }),
      ...days.map(row => el("option", { value: row.key, text: dayLabel(row.at) })));
  }

  function goToDay(key) {
    const row = view.rows.find(item => item.key === key);
    if (!row) return;
    scroller.scrollTop = row.top;
    const session = view.rows[view.rows.indexOf(row) + 1];
    if (session?.type === "session") { focusKey = session.key; reveal(session.key, true); }
    jump.value = "";
  }

  async function restore(plan, items) {
    try {
      const result = await bridge.browser("rewindRestore", plan);
      // What you bring back teaches on-device learning, when it's on.
      call("learning.record", { kind: "restored", urls: items.map(item => item.url).filter(Boolean).slice(0, 500) }).catch(() => {});
      const now = Date.now();
      for (const item of items) {
        if (item.kind !== "history") item.restored ??= now;
        returned.add(item.k);
      }
      toast(`Restored ${result.restored} ${result.restored === 1 ? "page" : "pages"}${result.folder ? ` into ${result.folder}` : ""}`, "ok", "undo");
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

  // "/" finds; ↓ from the search goes to the timeline; Esc lets go of chosen pages.
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && selected.size && !document.querySelector("dialog[open]")) { clearSelection(); event.preventDefault(); return; }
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
    changeTimer = setTimeout(() => { load({ keepScroll: true }); loadComing(); }, 600);
  });
  window.addEventListener("unload", off, { once: true });

  loadComing();
  await load();
}
