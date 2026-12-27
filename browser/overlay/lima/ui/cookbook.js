/* The Cookbook: about:lima?view=cookbook. An illustrated sketchbook on a
 * desk: the contents spread, chapter pages two recipes to a page, and a
 * recipe with Cook along on the facing page. Recipes live in the runtime's
 * encrypted store (cookbook.* calls); the model is cookbook.sys.mjs, the
 * drawings cookbook-drawings.sys.mjs (dishes) and cookbook-pantry.sys.mjs
 * (ingredients and tools), tips recipe-tips.sys.mjs, and timers
 * the same LimaRecipeTimers every recipe uses (recipe-view.js).
 *
 * URL: &recipe=<id> opens a recipe, &cook=1 in Cook along, &chapter=<name>
 * a chapter's pages, &q=<words> the contents searched.
 *
 * Keys: ← → turn the page (or go to the recipe before or after), Space or
 * ↩ next step, ⌫ the step before, ⌘F search, esc leaves Cook along, then
 * the recipe. */
import { bridge, call, debounce, el, onEvent, setPage } from "./lib.js";
import { convertIngredient, formatQuantity, partLabel, recipeParts, scaleIngredient, stepSize, stepTimers, typicalTimer } from "./recipe.sys.mjs";
import { renderers } from "./rich-content.js";
import { signal } from "./signal.sys.mjs";
import { timerClock, timerLeft, timerRequest, timerSnapshot, watchTimers } from "./recipe-view.js";
import { DRAWINGS, drawing } from "./cookbook-drawings.sys.mjs";
import { pantryFor, toolsFor } from "./cookbook-pantry.sys.mjs";
import { EXTRA_INDEX, timerSyncId } from "./timer-sync.sys.mjs";
import { CHAPTERS, chapterOf, contents, cookSequence, cookingNow, drawingOf, factsLine, partsLine, runKey, searchRecipes, spreadOf, spreads } from "./cookbook.sys.mjs";
import { bakingTips, stepHints, weighIngredient } from "./recipe-tips.sys.mjs";

const SVG = "http://www.w3.org/2000/svg";
// The page beside Lima's sidebar: about 760 px is a window of about 1,000.
const NARROW = "(max-width: 759px)";
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const PHOTO_EDGE = 900;

function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) if (value != null) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

/** A recipe's drawing: the wash under the ink lines. */
export function drawingNode(id, width, height, className = "cookbook-drawing") {
  const entry = drawing(id);
  const node = svg("svg", { viewBox: "0 0 180 120", width, height, class: className, "aria-hidden": "true", "data-drawing": entry.id },
    svg("path", { d: entry.blob, class: "cookbook-wash", style: `--wash-light:${entry.wash.light};--wash-dark:${entry.wash.dark}` }),
    ...entry.lines.map(d => svg("path", { d, class: "cookbook-ink" })));
  return node;
}

/** Small drawings in a row (ingredients, tools), only to look at. */
function smallDrawings(entries, size, className) {
  if (!entries.length) return null;
  return el("div", { class: `cookbook-small ${className}`, "aria-hidden": "true" }, entries.map(entry =>
    svg("svg", { viewBox: "0 0 64 64", width: size, height: size, class: "cookbook-drawing", "data-small": entry.id },
      svg("path", { d: entry.blob, class: "cookbook-wash", style: `--wash-light:${entry.wash.light};--wash-dark:${entry.wash.dark}` }),
      ...entry.lines.map(d => svg("path", { d, class: "cookbook-ink" })))));
}

/** The lime swash under the book's title. */
const swash = () => svg("svg", { viewBox: "0 0 220 18", class: "cookbook-swash", "aria-hidden": "true" },
  svg("path", { d: "M4 12c40-8 92-10 140-6 24 2 48 4 72 1" }), svg("path", { d: "M30 15c50-5 110-6 160-2", class: "thin" }));

/** A drawn clock for the cooking-now note. */
const drawnClock = () => svg("svg", { viewBox: "0 0 40 40", class: "cookbook-clock", "aria-hidden": "true" },
  svg("path", { d: "M20 5.5c8.3-.3 14.6 6.4 14.4 14.6-.2 8-6.6 14.3-14.6 14.4-8.1.1-14.6-6.7-14.3-14.8.3-7.7 6.7-13.9 14.5-14.2z", class: "cookbook-ink" }),
  svg("path", { d: "M20 11v9.5l6 3.5M16 3h8M20 3v2.5", class: "cookbook-ink" }));

/** A hand-drawn circle around a step number or an ingredient's tick. */
const drawnCircle = (text, className = "") => el("span", { class: `cookbook-circle ${className}`.trim(), "aria-hidden": "true" },
  svg("svg", { viewBox: "0 0 28 28" }, svg("path", { d: "M14 2.5c6.6-.2 11.6 5 11.4 11.5-.2 6.3-5.3 11.4-11.6 11.5C7.4 25.6 2.3 20.3 2.6 13.9 2.9 7.8 7.9 2.8 14 2.5z" }),
    svg("path", { d: "M13.2 4.2c5.6.4 9.9 4.6 9.6 10.3", class: "thin" })),
  text != null ? el("span", { text: String(text) }) : null);

/** The 96 px kitchen timer: a drawn dial, a lime arc for the time left. */
function timerDial() {
  const arc = svg("circle", { cx: 48, cy: 48, r: 38, class: "cookbook-dial-arc", pathLength: 100 });
  const face = svg("text", { x: 48, y: 54, "text-anchor": "middle", class: "cookbook-dial-text" });
  const node = svg("svg", { viewBox: "0 0 96 96", width: 96, height: 96, class: "cookbook-dial", role: "img" },
    svg("path", { d: "M48 6c23.5-.4 42.3 18.6 42 42-.3 23-19.2 41.6-42.2 41.6C24.6 89.7 5.7 70.6 6 47.3 6.3 24.8 25.4 6.4 48 6z", class: "cookbook-ink" }),
    svg("path", { d: "M40 3.5h16M48 3.5V7M84 14l-5 5", class: "cookbook-ink" }), arc, face);
  return {
    node,
    paint(ms, total, label) {
      const fraction = total > 0 ? Math.max(0, Math.min(1, ms / total)) : 0;
      arc.setAttribute("stroke-dasharray", `${fraction * 100} 100`);
      face.textContent = label;
      // "1:00:00" is wider than "12:00": a smaller face keeps it inside the dial.
      face.toggleAttribute("data-long", label.length > 5);
      node.setAttribute("aria-label", `Timer, ${label}`);
    },
  };
}

/** A photo he added, downscaled on this Mac to a JPEG data URL. */
async function photoFrom(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, PHOTO_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  for (const quality of [0.82, 0.7, 0.55]) {
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.length < 420_000) return url;
  }
  throw new Error("That photo is too large for the Cookbook.");
}

/** The photo as a small taped print. */
function taped(photo, className = "") {
  const img = el("img", { alt: "Your photo", decoding: "async" });
  if (String(photo).startsWith("lima-attachment:")) renderers.attachment?.(photo.slice(16)).then(url => { img.src = url; }).catch(() => {});
  else if (/^data:image\/(jpeg|png|webp);base64,/.test(photo)) img.src = photo;
  return el("figure", { class: `cookbook-print ${className}`.trim() }, img);
}

/** Keeps the address on what's open, so a reload comes back to it. An
 * about: page may not be allowed to; then a reload opens what was opened. */
function address(query) {
  try { history.replaceState(null, "", `about:lima${query}`); } catch {}
}

export async function renderCookbook(app) {
  setPage("Cookbook", "cookbook");
  const params = new URLSearchParams(location.search);
  const narrowQuery = matchMedia(NARROW);
  let records = [];
  let view = { kind: "contents", spread: 0, side: 0 };
  let recipe = null; // the open record, whole
  let cooking = false;
  let savedAt = 0;
  let stopTimers = null;
  let paintLive = () => {};

  const search = el("input", { type: "search", class: "cookbook-search", placeholder: "Search recipes", "aria-label": "Search recipes", spellcheck: "false",
    oninput: () => { view = search.value.trim() ? { kind: "search", query: search.value, side: 0 } : { kind: "contents", spread: 0, side: 0 }; draw(); },
    onkeydown: event => { if (event.key === "Escape") { event.preventDefault(); search.value = ""; search.blur(); view = { kind: "contents", spread: 0, side: 0 }; draw(); } } });
  const back = el("button", { type: "button", class: "cookbook-back", onclick: () => leave() }, "‹ Contents");
  const brand = el("span", { class: "cookbook-brand" }, "Lima", el("span", { "aria-hidden": "true", text: " · " }), "Cookbook");
  const bar = el("header", { class: "cookbook-bar" }, brand, back, el("span", { class: "cookbook-bar-gap" }), search);
  const left = el("section", { class: "cookbook-page cookbook-left" });
  const right = el("section", { class: "cookbook-page cookbook-right" });
  const fold = el("div", { class: "cookbook-fold", "aria-hidden": "true" });
  const book = el("div", { class: "cookbook-book" }, left, fold, right);
  const turnLeft = el("button", { type: "button", class: "cookbook-turn prev", "aria-label": "Previous page", onclick: () => turn(-1) }, "←");
  const turnRight = el("button", { type: "button", class: "cookbook-turn next", "aria-label": "Next page", onclick: () => turn(1) }, "→");
  const status = el("p", { class: "cookbook-status", role: "status" });
  const desk = el("div", { class: "cookbook-desk" }, turnLeft, book, turnRight);
  app.replaceChildren(el("main", { class: "cookbook", "data-cookbook": "" }, bar, desk, status));

  const pageNumber = number => el("p", { class: "cookbook-page-number", text: String(number) });
  const label = text => el("p", { class: "cookbook-label", text });
  const fail = error => { status.textContent = error?.message ?? String(error); };

  async function load() {
    try { records = await call("cookbook.list") ?? []; } catch (error) { records = []; fail(error); }
  }

  /* ---------- Saving ---------- */

  let dirty = false;
  const persist = debounce(async () => {
    if (!recipe || !dirty) return;
    dirty = false;
    try {
      const saved = await call("cookbook.put", { recipe });
      savedAt = Date.now();
      recipe.updatedAt = saved?.updatedAt ?? recipe.updatedAt;
      const at = records.findIndex(entry => entry.id === recipe.id);
      if (at >= 0) records[at] = { ...records[at], title: recipe.title, chapter: recipe.chapter, drawing: recipe.drawing, note: recipe.note, state: recipe.state, cookedAt: recipe.cookedAt, photo: !!recipe.photo };
      bridge.browser("cookbook", { op: "changed" }).catch(() => {});
    } catch (error) { fail(error); }
  }, 600);
  const change = (mutate, { redraw = true } = {}) => { mutate(recipe); dirty = true; persist(); if (redraw) draw({ keepScroll: true }); };

  /* ---------- Turning pages ---------- */

  const narrow = () => narrowQuery.matches;
  const pages = () => contents(records).pages;
  function turnable() {
    if (view.kind === "recipe") {
      const order = contents(records).chapters.flatMap(chapter => chapter.ids);
      const at = order.indexOf(recipe?.id);
      return { prev: narrow() && view.side === 1 ? true : at > 0, next: narrow() && view.side === 0 ? true : at >= 0 && at < order.length - 1, order, at };
    }
    // A narrow window shows one page of the results at a time; the second has the rest.
    if (view.kind === "search") return { prev: narrow() && view.side === 1, next: narrow() && view.side === 0 && searchRecipes(records, view.query, { limit: 40 }).length > 8 };
    if (view.kind !== "contents" && view.kind !== "pages") return { prev: false, next: false };
    const count = 1 + spreads(pages()).length;
    const spread = view.kind === "contents" ? 0 : view.spread;
    const lastSide = view.kind === "pages" && !spreads(pages())[spread - 1]?.[1] ? 0 : 1;
    return { prev: spread > 0 || (narrow() && view.side === 1), next: spread < count - 1 || (narrow() && view.side < lastSide && records.length > 0) };
  }
  function turn(delta) {
    const can = turnable();
    if (delta > 0 ? !can.next : !can.prev) return;
    if (view.kind === "recipe") {
      if (narrow() && (delta > 0 ? view.side === 0 : view.side === 1)) { view.side += delta; animate(delta); draw(); return; }
      if (cooking) return;
      const id = can.order[can.at + delta];
      // Back from a recipe's first page is the last page of the one before, as in a book.
      if (id) openRecipe(id, { delta, side: narrow() && delta < 0 ? 1 : 0 });
      return;
    }
    if (view.kind === "search") { view.side += delta; animate(delta); draw(); return; }
    if (narrow() && (delta > 0 ? view.side === 0 : view.side === 1)) view.side += delta;
    else {
      const spread = (view.kind === "contents" ? 0 : view.spread) + delta;
      view = spread === 0 ? { kind: "contents", spread: 0, side: delta > 0 ? 0 : 1 } : { kind: "pages", spread, side: delta > 0 ? 0 : 1 };
      if (!narrow()) view.side = 0;
    }
    animate(delta);
    draw();
  }
  /** The 240 ms turn: the turning page sweeps over with the fold's shadow
   * moving across it; under Reduce Motion the spreads cross-fade. A narrow
   * window turns the one page it shows. */
  function animate(delta) {
    if (still()) { book.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 240, easing: "ease-out" }); return; }
    const page = narrow() ? (view.side === 1 ? right : left) : delta > 0 ? right : left;
    const origin = delta > 0 ? "left center" : "right center";
    page.animate([{ transform: `perspective(1800px) rotateY(${delta > 0 ? 28 : -28}deg)`, transformOrigin: origin },
      { transform: "perspective(1800px) rotateY(0deg)", transformOrigin: origin }], { duration: 240, easing: "cubic-bezier(.2,.8,.25,1)" });
    book.style.setProperty("--turn-from", delta > 0 ? "100%" : "0%");
    book.classList.remove("cookbook-turning");
    void book.offsetWidth;
    book.classList.add("cookbook-turning");
    setTimeout(() => book.classList.remove("cookbook-turning"), 260);
  }

  /* ---------- Contents ---------- */

  function chapterRow(chapter) {
    return el("button", { type: "button", class: "cookbook-chapter", onclick: () => { view = { kind: "pages", spread: spreadOf(chapter.page), side: (chapter.page - 3) % 2 }; animate(1); draw(); } },
      drawingNode(chapter.drawing, 54, 36), el("span", { class: "cookbook-chapter-name", text: chapter.name }),
      el("span", { class: "cookbook-leader", "aria-hidden": "true" }), el("span", { class: "cookbook-chapter-page", text: String(chapter.page) }));
  }
  function cookingNote() {
    const now = cookingNow(timerSnapshot(), records);
    if (!now) return null;
    const record = records.find(entry => entry.id === now.id);
    return el("button", { type: "button", class: "cookbook-now", onclick: () => openRecipe(now.id, { cook: true }) },
      drawnClock(),
      el("span", { class: "cookbook-now-text" },
        el("span", { class: "cookbook-label", text: "Cooking now" }),
        el("span", { class: "cookbook-now-title", text: record?.title ?? now.title }),
        el("span", { class: "cookbook-now-step", text: `Step ${now.step + 1} of ${now.steps}${now.left != null ? ` · ${timerClock(now.left)} left` : ""}` })));
  }
  function since() {
    const first = Math.min(...records.map(entry => entry.savedAt ?? entry.updatedAt ?? Date.now()));
    return new Date(Number.isFinite(first) ? first : Date.now()).toLocaleDateString([], { month: "long" });
  }
  // Whether this Cookbook syncs with your other Macs (only once Sync is on;
  // the same switch as Settings → Sync → Cookbook).
  const syncSlot = el("div", { class: "cookbook-sync", hidden: true });
  async function paintSync(on = null) {
    try {
      const sync = await bridge.browser("cookbook", { op: "sync", ...(on === null ? {} : { on }) });
      syncSlot.hidden = !sync?.paired || !sync.coverage;
      if (syncSlot.hidden) return;
      syncSlot.replaceChildren(
        el("p", { class: "cookbook-note", text: sync.coverage }),
        el("button", { type: "button", class: "cookbook-pill cookbook-sync-toggle", "aria-pressed": sync.on ? "true" : "false",
          onclick: () => paintSync(!sync.on) }, sync.on ? "Keep on This Mac Only" : "Sync with My Other Macs"));
    } catch (error) {
      if (on !== null) fail(error);
      syncSlot.hidden = true;
    }
  }
  /** The foot of the contents: dishes from the book, each drawing once, newest first. */
  function table() {
    const shown = [...new Set([...records].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).map(drawingOf))].slice(0, 6);
    return shown.length < 2 ? null : el("div", { class: "cookbook-table", "aria-hidden": "true" }, shown.map(id => drawingNode(id, 90, 60)));
  }
  /** The foot of the facing page: what the book's recipes are made of, each once. */
  function shelf(recent) {
    const shown = [...new Set(recent.slice(0, 12).flatMap(record => pantryFor(record.recipe, 6)))].slice(0, 10);
    return smallDrawings(shown, 48, "cookbook-shelf");
  }
  function drawContents() {
    const { chapters } = contents(records);
    left.replaceChildren(
      label(`Volume one · since ${since()}`),
      el("h1", { class: "cookbook-title" }, el("span", { text: "Cookbook" }), swash()),
      chapters.length ? el("nav", { class: "cookbook-chapters", "aria-label": "Chapters" }, chapters.map(chapterRow)) : null,
      el("div", { class: "cookbook-now-slot" }, cookingNote()),
      syncSlot,
      table(),
      pageNumber(1));
    paintSync();
    if (!records.length) {
      left.replaceChildren(label("Volume one"), el("h1", { class: "cookbook-title" }, el("span", { text: "Cookbook" }), swash()),
        el("p", { class: "cookbook-note", text: "Nothing on these pages yet. On any recipe page, choose Save to Cookbook from the Recipe button in the address field, or from ⌘K." }),
        el("div", { class: "cookbook-actions" },
          el("button", { type: "button", class: "cookbook-pill", onclick: () => bridge.browser("cookbook", { op: "migrate", force: true }).then(async result => {
            status.textContent = result?.moved ? "" : "No recipe notes to move.";
            await load(); draw();
          }).catch(fail) }, "Move recipes from the Notebook")),
        syncSlot,
        pageNumber(1));
      paintSync();
      right.replaceChildren(el("div", { class: "cookbook-empty" }, drawingNode("pie", 300, 200), el("p", { class: "cookbook-note", text: "Each recipe gets a drawing of its own." })), pageNumber(2));
      return;
    }
    const recent = [...records].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const [first, ...rest] = recent;
    right.replaceChildren(label("On the stove this week"),
      card(first, "large"),
      el("div", { class: "cookbook-recent" }, rest.slice(0, 3).map(record => card(record, "small"))),
      shelf(recent),
      pageNumber(2));
  }
  function card(record, size) {
    const big = size === "large";
    return el("button", { type: "button", class: `cookbook-card cookbook-card-${size}`, "data-recipe": record.id, onclick: () => openRecipe(record.id) },
      drawingNode(drawingOf(record), big ? 110 : 54, big ? 72 : 36),
      el("span", { class: "cookbook-card-text" },
        el("span", { class: "cookbook-card-title", text: record.title }),
        el("span", { class: "cookbook-card-facts", text: factsLine(record) }),
        big ? smallDrawings(pantryFor(record.recipe, 5), 34, "cookbook-card-pantry") : null,
        big && record.note ? el("span", { class: "cookbook-card-note", text: String(record.note).split("\n")[0].slice(0, 140) }) : null));
  }

  /* ---------- Chapter pages ---------- */

  /** A chapter opens with drawings of its dishes. */
  function chapterArt(name) {
    const shown = [...new Set(records.filter(record => chapterOf(record) === name).map(drawingOf))].slice(0, 4);
    return el("div", { class: "cookbook-chapter-art", "aria-hidden": "true" }, shown.map(id => drawingNode(id, 78, 52)));
  }
  function chapterPage(page) {
    if (!page) return [el("div", { class: "cookbook-blank" })];
    return [
      page.first ? el("header", { class: "cookbook-chapter-head" }, label("Chapter"), el("h2", { class: "cookbook-chapter-title", text: page.chapter }), chapterArt(page.chapter)) : label(page.chapter),
      ...page.records.map(record => card(record, "large")),
      pageNumber(page.number)];
  }
  function drawPages() {
    const all = spreads(pages());
    const pair = all[view.spread - 1];
    if (!pair) { view = { kind: "contents", spread: 0, side: 0 }; drawContents(); return; }
    left.replaceChildren(...chapterPage(pair[0]));
    right.replaceChildren(...chapterPage(pair[1]));
  }

  /* ---------- Search ---------- */

  function drawSearch() {
    const hits = searchRecipes(records, view.query, { limit: 40 });
    const { chapters, pages: all } = contents(records);
    const pageOf = id => all.find(page => page.records.some(record => record.id === id))?.number;
    const row = ({ record, matched }) => el("button", { type: "button", class: "cookbook-hit", "data-recipe": record.id, onclick: () => openRecipe(record.id) },
      drawingNode(drawingOf(record), 54, 36), el("span", { class: "cookbook-chapter-name" }, record.title,
        el("span", { class: "cookbook-hit-why", text: matched === "ingredient" ? " · in the ingredients" : matched === "note" ? " · in your notes" : matched === "chapter" ? ` · ${chapterOf(record)}` : "" })),
      el("span", { class: "cookbook-leader", "aria-hidden": "true" }), el("span", { class: "cookbook-chapter-page", text: String(pageOf(record.id) ?? "") }));
    const half = Math.ceil(hits.length / 2);
    left.replaceChildren(label(`Looking for “${view.query.trim()}”`),
      hits.length ? el("nav", { class: "cookbook-chapters" }, hits.slice(0, Math.max(half, 8)).map(row)) : el("p", { class: "cookbook-note", text: "Nothing in the Cookbook matches." }), pageNumber(1));
    right.replaceChildren(hits.length > 8 ? el("nav", { class: "cookbook-chapters" }, hits.slice(Math.max(half, 8)).map(row)) : el("div", { class: "cookbook-blank" }),
      el("p", { class: "cookbook-note", text: `${hits.length} of ${records.length} recipe${records.length === 1 ? "" : "s"} · ${chapters.length} chapter${chapters.length === 1 ? "" : "s"}` }), pageNumber(2));
  }

  /* ---------- A recipe ---------- */

  async function openRecipe(id, { cook = false, delta = 1, side = 0 } = {}) {
    await persist.flush();
    try {
      const record = await call("cookbook.get", { id });
      if (!record) { status.textContent = "That recipe isn't in the Cookbook any more."; view = { kind: "contents", spread: 0, side: 0 }; draw(); return; }
      recipe = record;
      recipe.state ??= {};
      cooking = false;
      view = { kind: "recipe", side };
      address(`?view=cookbook&recipe=${encodeURIComponent(id)}${cook ? "&cook=1" : ""}`);
      setPage(recipe.title || "Cookbook", "cookbook");
      animate(delta);
      // Opened to cook: a run already going (Siri started it) is found before asking which part first.
      if (cook) await timerRequest({ op: "list" }).catch(() => {});
      if (cook || timerSnapshot().runs.some(run => run.recipe === runKey(id))) startCooking({ ask: cook });
      else draw();
    } catch (error) { fail(error); }
  }
  function leave() {
    if (cooking) { stopCooking(); return; }
    persist.flush();
    recipe = null;
    view = { kind: "contents", spread: 0, side: 0 };
    address("?view=cookbook");
    setPage("Cookbook", "cookbook");
    animate(-1);
    draw();
  }

  const written = () => Math.max(1, Number(recipe.recipe?.servings) || 4);
  const servings = () => Math.max(1, Number(recipe.state.servings) || written());
  const steps = () => (recipe.recipe?.steps ?? []).map(step => typeof step === "string" ? { text: step } : step).filter(step => typeof step?.text === "string")
    .map(step => ({ ...step, timers: Array.isArray(step.timers) ? step.timers : stepTimers(step.text) }));
  const ingredients = () => (recipe.recipe?.ingredients ?? []).filter(item => item && typeof item === "object");
  const recipeData = () => ({ ...recipe.recipe, steps: steps(), ingredients: ingredients() });

  function amountOf(item) {
    if (item.quantity == null) return null;
    const scaled = scaleIngredient(item, servings() / written());
    const shown = recipe.state.system === "cups" ? convertIngredient(scaled, "us") : weighIngredient(scaled);
    const amount = formatQuantity(shown.quantity, shown.unit) + (shown.max != null ? `–${formatQuantity(shown.max, shown.unit)}` : "");
    return { amount: [amount, shown.unit].filter(Boolean).join(" "), item: shown };
  }
  function ingredientList() {
    const list = el("ul", { class: "cookbook-ingredients" });
    let group = null;
    ingredients().forEach((item, index) => {
      if (item.kind === "group") { list.append(el("li", { class: "cookbook-group", text: item.name })); return; }
      if (item.group && item.group !== group) list.append(el("li", { class: "cookbook-group", text: item.group }));
      group = item.group ?? group;
      const checked = (recipe.state.checked ?? []).includes(index);
      const shown = amountOf(item);
      const box = el("input", { type: "checkbox", class: "cookbook-check", checked, "aria-label": item.text ?? item.name,
        onchange: () => change(record => { record.state.checked = box.checked ? [...new Set([...(record.state.checked ?? []), index])] : (record.state.checked ?? []).filter(at => at !== index); }) });
      list.append(el("li", { class: "cookbook-ingredient", "data-checked": checked ? "" : null },
        el("label", {}, box, drawnCircle(null, "cookbook-tick"),
          el("span", {}, shown ? el("span", { class: "cookbook-amount", text: shown.amount }) : null, shown ? ` ${item.name}${item.note ? `, ${item.note}` : ""}` : item.text ?? item.name))));
    });
    return list;
  }
  function measures() {
    const system = recipe.state.system === "cups" ? "cups" : "grams";
    const pick = id => el("button", { type: "button", class: "cookbook-measure", "aria-pressed": String(system === id), onclick: () => change(record => { record.state.system = id; }) }, id);
    return el("div", { class: "cookbook-measures" },
      pick("grams"), el("span", { "aria-hidden": "true", text: "·" }), pick("cups"), el("span", { "aria-hidden": "true", text: "·" }),
      el("button", { type: "button", class: "cookbook-measure", "aria-label": "Fewer servings", onclick: () => change(record => { record.state.servings = Math.max(1, servings() - 1); }) }, "−"),
      el("span", { class: "cookbook-servings", text: `×${servings()}` }),
      el("button", { type: "button", class: "cookbook-measure", "aria-label": "More servings", onclick: () => change(record => { record.state.servings = Math.min(99, servings() + 1); }) }, "+"));
  }
  function picker() {
    const box = el("div", { class: "cookbook-picker", role: "listbox", "aria-label": "Drawing" },
      el("button", { type: "button", class: "cookbook-pill", onclick: () => change(record => { record.drawing = ""; }) }, "Picked for you"),
      DRAWINGS.map(entry => el("button", { type: "button", role: "option", title: entry.label, "aria-label": entry.label, "aria-selected": String(drawingOf(recipe) === entry.id),
        onclick: () => change(record => { record.drawing = entry.id; }) }, drawingNode(entry.id, 54, 36))));
    return el("details", { class: "cookbook-more" }, el("summary", {}, "Change drawing"), box);
  }
  function chapterChoice() {
    const names = [...new Set([...CHAPTERS, ...records.map(chapterOf)])];
    const select = el("select", { class: "cookbook-select", "aria-label": "Chapter", onchange: () => {
      if (select.value === "\u0000new") { custom.hidden = false; custom.focus(); return; }
      change(record => { record.chapter = select.value; });
    } }, el("option", { value: "", text: `Picked for you (${chapterOf({ ...recipe, chapter: "" })})` }),
    names.map(name => el("option", { value: name, text: name, selected: recipe.chapter === name })), el("option", { value: "\u0000new", text: "New chapter…" }));
    const custom = el("input", { type: "text", class: "cookbook-select", hidden: true, placeholder: "Chapter name", maxlength: "60",
      onkeydown: event => { if (event.key === "Enter" && custom.value.trim()) change(record => { record.chapter = custom.value.trim(); }); } });
    return el("span", { class: "cookbook-chapter-choice" }, select, custom);
  }
  function photoButton() {
    const input = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp", hidden: true, onchange: async () => {
      const file = input.files?.[0];
      if (!file) return;
      try { const photo = await photoFrom(file); change(record => { record.photo = photo; }); } catch (error) { fail(error); }
    } });
    return el("span", {}, input, el("button", { type: "button", class: "cookbook-link", onclick: () => input.click() }, recipe.photo ? "Change photo" : "Add photo"),
      recipe.photo ? el("button", { type: "button", class: "cookbook-link", onclick: () => change(record => { record.photo = ""; }) }, "Remove photo") : null);
  }
  function drawRecipeLeft() {
    const data = recipe.recipe ?? {};
    const notes = el("textarea", { class: "cookbook-notes", rows: "3", placeholder: "Your notes on it", "aria-label": "Your notes", maxlength: "4000",
      oninput: () => change(record => { record.note = notes.value; }, { redraw: false }) });
    notes.value = recipe.note ?? "";
    left.replaceChildren(
      el("div", { class: "cookbook-art" }, drawingNode(drawingOf(recipe), 300, 200, "cookbook-drawing cookbook-drawing-large"), recipe.photo ? taped(recipe.photo) : null),
      el("h1", { class: "cookbook-recipe-title", text: recipe.title }),
      el("p", { class: "cookbook-facts", text: factsLine(recipe) }),
      data.description ? el("p", { class: "cookbook-note", text: data.description }) : null,
      smallDrawings(pantryFor(data, 6), 52, "cookbook-pantry"),
      el("div", { class: "cookbook-need-head" }, label("You'll need"), measures()),
      servings() !== written() ? el("p", { class: "cookbook-note small", text: `Scaled from ${written()}. Times and temperatures stay the same.` }) : null,
      ingredientList(),
      notes,
      el("div", { class: "cookbook-tools" }, picker(), chapterChoice(), photoButton(),
        data.source?.url ? el("a", { class: "cookbook-link", href: data.source.url, target: "_blank", rel: "noreferrer" }, `Original on ${data.source.site || "the web"}`) : null,
        el("button", { type: "button", class: "cookbook-link danger", onclick: () => remove() }, "Delete")),
      pageNumber(pageOfRecipe()));
  }
  const pageOfRecipe = () => contents(records).pages.find(page => page.records.some(record => record.id === recipe?.id))?.number ?? "";

  function method() {
    const list = el("ol", { class: "cookbook-steps" });
    let section = null;
    steps().forEach((step, index) => {
      if (step.section && step.section !== section) list.append(el("li", { class: "cookbook-group", role: "presentation", text: step.section }));
      section = step.section ?? section;
      const done = (recipe.state.done ?? []).includes(index);
      list.append(el("li", { class: "cookbook-step", "data-step": String(index), "data-done": done ? "" : null, "data-size": stepSize(step.text) },
        el("button", { type: "button", class: "cookbook-step-mark", "aria-pressed": String(done), "aria-label": `Step ${index + 1} done`,
          onclick: () => change(record => { const set = new Set(record.state.done ?? []); set.has(index) ? set.delete(index) : set.add(index); record.state.done = [...set]; }) },
        drawnCircle(index + 1)), el("p", { class: "cookbook-step-text", text: step.text })));
    });
    return list;
  }
  function drawRecipeRight() {
    right.replaceChildren(
      el("div", { class: "cookbook-right-head" }, label("Method"),
        el("button", { type: "button", class: "cookbook-pill primary", onclick: () => startCooking({ ask: true }) }, timerSnapshot().runs.some(run => run.recipe === runKey(recipe.id)) ? "Back to cooking" : "Cook along")),
      el("div", { class: "cookbook-scroll" }, method(), smallDrawings(toolsFor(recipe.recipe, 4), 60, "cookbook-tools-drawn")),
      pageNumber(pageOfRecipe() ? pageOfRecipe() + 1 : ""));
  }

  async function remove() {
    const id = recipe.id;
    try {
      await bridge.browser("cookbook", { op: "remove", id });
      records = records.filter(entry => entry.id !== id);
      recipe = null;
      view = { kind: "contents", spread: 0, side: 0 };
      address("?view=cookbook");
      draw();
    } catch (error) { fail(error); }
  }

  /* ---------- Cook along ---------- */

  const run = () => recipe ? timerSnapshot().runs.find(entry => entry.recipe === runKey(recipe.id)) : null;
  const sequence = () => cookSequence(recipeData(), recipe.state.order ?? []);
  let asking = false;
  let starting = false;
  let shownStep = -1;
  let shownTimer = "";
  let dial = null;

  function startCooking({ ask = false } = {}) {
    cooking = true;
    view.side = narrow() ? 1 : 0;
    const parts = recipeParts(recipeData()).filter(part => part.name);
    asking = ask && parts.length > 1 && !recipe.state.order && !run();
    if (!asking) begin();
    address(`?view=cookbook&recipe=${encodeURIComponent(recipe.id)}&cook=1`);
    draw();
  }
  async function begin(order) {
    if (order) change(record => { record.state.order = order; }, { redraw: false });
    asking = false;
    starting = true;
    try {
      // A run that's already going (after a reload) keeps its step.
      await timerRequest({ op: "list" });
      const current = run();
      const first = current?.step ?? sequence().find(index => !(recipe.state.done ?? []).includes(index)) ?? sequence()[0] ?? 0;
      await timerRequest({ op: "run", recipe: runKey(recipe.id), steps: steps().length, step: first, title: recipe.title, cookbook: recipe.id });
    } catch (error) { fail(error); }
    starting = false;
    if (cooking && run()) drawCooking();
  }
  function stopCooking({ finished = false } = {}) {
    if (recipe) {
      timerRequest({ op: "run", recipe: runKey(recipe.id), stop: true }).catch(() => {});
      if (finished) change(record => { record.cookedAt = Date.now(); record.state.done = []; }, { redraw: false });
    }
    cooking = false;
    asking = false;
    shownStep = -1;
    view.side = 0;
    address(`?view=cookbook&recipe=${encodeURIComponent(recipe?.id ?? "")}`);
    draw();
  }
  function go(delta) {
    const current = run();
    if (!current) return;
    const order = sequence();
    const at = order.indexOf(current.step);
    if (delta > 0) change(record => { record.state.done = [...new Set([...(record.state.done ?? []), current.step])]; }, { redraw: false });
    else change(record => { record.state.done = (record.state.done ?? []).filter(index => index !== order[at - 1]); }, { redraw: false });
    const target = at + delta;
    if (target >= order.length) { stopCooking({ finished: true }); return; }
    if (target < 0) return;
    timerRequest({ op: "run", recipe: runKey(recipe.id), steps: steps().length, step: order[target], title: recipe.title, cookbook: recipe.id }).catch(fail);
  }
  /** A step's timer number `at`, as every device names it (timer-sync.sys.mjs):
   * its place in the step's own times, 0 for a typical time, EXTRA_INDEX for
   * one Add 5 min made. */
  const timerAt = (index, at) => ({ id: `${runKey(recipe.id)}:${index}:${at}`, sid: timerSyncId(recipe.id, index, at) });
  /** The current step's timer: one going for it (started here or on another
   * device), else its own first time, else a typical one. */
  function stepTimer(index) {
    const step = steps()[index];
    if (!step) return null;
    const going = timerSnapshot().timers.find(entry => entry.cookbook === recipe.id && entry.step === index && entry.state !== "done" && /:\d+$/.test(entry.id));
    const own = step.timers?.[0];
    if (going && going.id !== timerAt(index, 0).id) {
      const at = Number(going.id.split(":").at(-1));
      const theirs = step.timers?.[at];
      return { ...timerAt(index, at), minutes: theirs?.minutes ?? going.durationMs / 60000, label: theirs?.label ?? going.label.replace(/^Step \d+, /, ""), typical: false };
    }
    if (own) return { ...timerAt(index, 0), minutes: own.minutes, label: own.label, typical: false };
    const typical = typicalTimer(step.text);
    return typical ? { ...timerAt(index, 0), minutes: typical.minutes, label: typical.label, typical: true } : null;
  }
  function drawAsk() {
    const parts = recipeParts(recipeData()).filter(part => part.name);
    right.replaceChildren(label("Cook along"),
      el("h2", { class: "cookbook-ask", text: "Which part first?" }),
      el("p", { class: "cookbook-note", text: "This recipe comes in parts. Start with the one that waits longest (a dough that rests, a filling that cools) and the rest fits around it." }),
      el("div", { class: "cookbook-actions column" },
        parts.map(part => el("button", { type: "button", class: "cookbook-pill", onclick: () => begin([part.name, ...parts.filter(other => other !== part).map(other => other.name)]) },
          `${partLabel(part.name)} first`, el("span", { class: "cookbook-pill-meta", text: ` · ${part.steps.length} step${part.steps.length === 1 ? "" : "s"}` }))),
        el("button", { type: "button", class: "cookbook-link", onclick: () => begin(parts.map(part => part.name)) }, "In the recipe's order")),
      pageNumber(pageOfRecipe() ? pageOfRecipe() + 1 : ""));
  }
  function drawCooking() {
    if (asking) { drawAsk(); return; }
    const current = run();
    const order = sequence();
    const index = current?.step ?? order[0] ?? 0;
    const position = Math.max(0, order.indexOf(index));
    const all = steps();
    const data = recipeData();
    const done = recipe.state.done ?? [];
    const top = el("div", { class: "cookbook-right-head" },
      el("p", { class: "cookbook-label", text: `Cook along · step ${position + 1} of ${order.length}` }),
      el("button", { type: "button", class: "cookbook-link", onclick: () => stopCooking() }, "Leave Cook along"));
    const line = partsLine(data, recipe.state.order ?? []);
    const list = el("ol", { class: "cookbook-steps cooking" });
    let section = null;
    for (const at of order) {
      const step = all[at];
      if (step.section && step.section !== section) list.append(el("li", { class: "cookbook-group", role: "presentation", text: step.section }));
      section = step.section ?? section;
      const isCurrent = at === index;
      const item = el("li", { class: "cookbook-step", "data-step": String(at), "data-done": done.includes(at) && !isCurrent ? "" : null, "data-current": isCurrent ? "" : null, "data-size": stepSize(step.text) },
        drawnCircle(order.indexOf(at) + 1, isCurrent ? "current" : ""),
        el("div", { class: "cookbook-step-body" }, el("p", { class: "cookbook-step-text" }, isCurrent ? el("mark", { class: "cookbook-highlight", text: step.text }) : step.text)));
      if (isCurrent) {
        const notes = [...stepHints(data, at, { sequence: order, done }), ...bakingTips(data, at).map(tip => ({ kind: tip.kind, text: `${tip.title}: ${tip.text}` }))];
        if (notes.length) item.lastChild.append(el("ul", { class: "cookbook-hints" }, notes.slice(0, 5).map(note => el("li", { class: "cookbook-hint", "data-kind": note.kind, text: note.text }))));
      }
      list.append(item);
    }
    const timer = stepTimer(index);
    shownTimer = timer?.id ?? "";
    dial = timer ? timerDial() : null;
    // Found by sync id too: a timer another device started is the same one.
    const timerState = () => timer ? timerSnapshot().timers.find(entry => entry.id === timer.id || (timer.sid && entry.sid === timer.sid)) : null;
    const startPause = el("button", { type: "button", class: "cookbook-pill", onclick: () => {
      const state = timerState();
      if (state?.state === "running") timerRequest({ op: "pause", id: timer.id }).catch(fail);
      else timerRequest({ op: "start", id: timer.id, recipe: runKey(recipe.id), title: recipe.title, label: `Step ${position + 1}, ${timer.label}`, step: index, minutes: timer.minutes, cookbook: recipe.id }).catch(fail);
    } });
    const add = el("button", { type: "button", class: "cookbook-pill", onclick: () => {
      const state = timerState();
      if (state) timerRequest({ op: "add", id: timer.id, minutes: 5 }).catch(fail);
      else timerRequest({ op: "start", id: timer?.id ?? timerAt(index, EXTRA_INDEX).id, recipe: runKey(recipe.id), title: recipe.title, label: `Step ${position + 1}, 5 min`, step: index, minutes: 5, cookbook: recipe.id }).catch(fail);
    } }, "Add 5 min");
    const next = el("button", { type: "button", class: "cookbook-pill primary", onclick: () => go(1) }, position === order.length - 1 ? "Finished" : "Next step");
    const timerBox = el("div", { class: "cookbook-timer", "data-state": "idle" },
      dial ? dial.node : null,
      el("div", { class: "cookbook-timer-side" },
        timer ? el("p", { class: "cookbook-note small", text: timer.typical ? `No time given: recipes usually take ${timer.label.replace(/^about /, "")}.` : timer.label }) : null,
        el("div", { class: "cookbook-actions" }, timer ? startPause : null, add, next)));
    paintLive = () => {
      if (!dial || !timer) return;
      const state = timerState();
      const ms = state ? timerLeft(state) : timer.minutes * 60000;
      dial.paint(ms, state?.durationMs ?? timer.minutes * 60000, state?.state === "done" ? "Done" : timerClock(ms));
      timerBox.dataset.state = state?.state ?? "idle";
      startPause.textContent = state?.state === "running" ? "Pause" : state?.state === "paused" ? "Resume" : state?.state === "done" ? "Again" : `Start ${timer.label.replace(/^about /, "")}`;
    };
    paintLive();
    const scroll = el("div", { class: "cookbook-scroll", tabindex: "0", role: "region", "aria-label": "Steps" }, list);
    right.replaceChildren(top, line ? el("p", { class: "cookbook-parts", text: line }) : null, scroll, timerBox, pageNumber(pageOfRecipe() ? pageOfRecipe() + 1 : ""));
    // The step you're on stays in view, however long the recipe.
    const currentNode = list.querySelector("[data-current]");
    const moved = shownStep !== -1 && shownStep !== index;
    shownStep = index;
    if (currentNode) requestAnimationFrame(() => {
      const top = scroll.scrollTop + currentNode.getBoundingClientRect().top - scroll.getBoundingClientRect().top - scroll.clientHeight / 3;
      scroll.scrollTo({ top: Math.max(0, top), behavior: moved && !still() ? "smooth" : "instant" });
      if (moved) signal(currentNode, "check");
    });
  }

  /* ---------- Drawing ---------- */

  function draw({ keepScroll = false } = {}) {
    const scroll = keepScroll ? [...document.querySelectorAll(".cookbook-scroll, .cookbook-page")].map(node => node.scrollTop) : null;
    paintLive = () => {};
    document.documentElement.toggleAttribute("data-cookbook-cooking", cooking);
    bar.toggleAttribute("data-inside", view.kind !== "contents");
    back.hidden = view.kind === "contents";
    brand.hidden = view.kind !== "contents";
    back.textContent = cooking ? "‹ Recipe" : "‹ Contents";
    book.dataset.side = String(view.side ?? 0);
    book.dataset.view = view.kind;
    if (view.kind === "contents") drawContents();
    else if (view.kind === "pages") drawPages();
    else if (view.kind === "search") drawSearch();
    else if (view.kind === "recipe" && recipe) { drawRecipeLeft(); cooking ? drawCooking() : drawRecipeRight(); }
    const can = turnable();
    turnLeft.disabled = !can.prev;
    turnRight.disabled = !can.next;
    if (scroll) [...document.querySelectorAll(".cookbook-scroll, .cookbook-page")].forEach((node, index) => { if (scroll[index] != null && !node.querySelector("[data-current]")) node.scrollTop = scroll[index]; });
  }

  /* ---------- Keys ---------- */

  document.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") { event.preventDefault(); search.focus(); search.select(); return; }
    const typing = event.target.closest?.("input, textarea, select, [contenteditable]");
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowLeft") { event.preventDefault(); turn(-1); }
    else if (event.key === "ArrowRight") { event.preventDefault(); turn(1); }
    else if (cooking && !asking && (event.key === " " || event.key === "Enter") && !event.target.closest?.("button, a, summary")) { event.preventDefault(); go(1); }
    else if (cooking && !asking && event.key === "Backspace") { event.preventDefault(); go(-1); }
    else if (event.key === "Escape") {
      if (cooking) { event.preventDefault(); stopCooking(); } else if (view.kind === "recipe") { event.preventDefault(); leave(); }
    }
  });

  /* ---------- Live ---------- */

  stopTimers = watchTimers({
    isConnected: () => app.isConnected,
    paint: () => {
      if (cooking && recipe) {
        const current = run();
        if (!current) { if (!asking && !starting) { cooking = false; draw(); } return; }
        // Another step, or a timer for this one started on another device.
        if (current.step !== shownStep || (stepTimer(current.step)?.id ?? "") !== shownTimer) drawCooking(); else paintLive();
      } else if (view.kind === "contents") {
        const slot = left.querySelector(".cookbook-now-slot");
        slot?.replaceChildren(cookingNote());
      }
    },
    paintTimers: () => {
      paintLive();
      const slot = view.kind === "contents" ? left.querySelector(".cookbook-now-slot") : null;
      if (slot) slot.replaceChildren(cookingNote());
    },
  });
  onEvent(async message => {
    if (message?.event !== "cookbook.changed") return;
    // Cooking, a step done elsewhere (Siri on the iPhone, another device) is
    // done here too; an edit of ours still to be saved goes first.
    if (cooking && recipe && message.data?.id === recipe.id && !message.data?.deleted && !dirty) {
      const fresh = await call("cookbook.get", { id: recipe.id }).catch(() => null);
      if (fresh && recipe?.id === fresh.id && !dirty && JSON.stringify(fresh.state ?? {}) !== JSON.stringify(recipe.state)) {
        recipe.state = fresh.state ?? {};
        recipe.cookedAt = fresh.cookedAt;
        if (run()) drawCooking();
      }
    }
    // Our own save comes back as this too.
    if (recipe && message.data?.id === recipe.id && Date.now() - savedAt < 3000) return;
    await load();
    if (recipe && message.data?.id === recipe.id && !cooking) {
      const fresh = await call("cookbook.get", { id: recipe.id }).catch(() => null);
      if (!fresh) { recipe = null; view = { kind: "contents", spread: 0, side: 0 }; } else { recipe = fresh; recipe.state ??= {}; }
    }
    draw({ keepScroll: true });
  });
  // A reload or a closed tab doesn't lose the last tick or note.
  addEventListener("pagehide", () => persist.flush());
  narrowQuery.addEventListener("change", () => { view.side = cooking && narrow() ? 1 : 0; draw(); });

  /* ---------- Start ---------- */

  await load();
  // The first visit moves recipe notes in (once; it says so, with Undo).
  if (!records.length || !params.has("recipe")) {
    bridge.browser("cookbook", { op: "migrate" }).then(async result => { if (result?.moved) { await load(); if (!recipe) draw(); } }).catch(() => {});
  }
  const chapter = params.get("chapter");
  const query = params.get("q");
  if (params.get("recipe")) await openRecipe(params.get("recipe"), { cook: params.get("cook") === "1" });
  else if (chapter) {
    const found = contents(records).chapters.find(entry => entry.name === chapter);
    view = found ? { kind: "pages", spread: spreadOf(found.page), side: 0 } : view;
    draw();
  } else if (query) { search.value = query; view = { kind: "search", query }; draw(); }
  else draw();
  return () => stopTimers?.();
}
