/* Lima Search, direction B: the list with a preview (LimaSearchPanel).
 * The pure parts: where the panel sits and how wide it is, what kind of
 * preview a result gets and which buttons it offers, the short meta line on
 * the right of each row, a note's first lines, a recipe's summary, the
 * "Try instead" rows when nothing matches, and the key list. No Gecko APIs,
 * so `browser/tests/search-preview.test.mjs` runs it in Node. */

/** Below this window width the preview hides and the panel is a 560 px list. */
export const WIDE_MIN_WINDOW = 900;
export const PANEL = Object.freeze({ wide: 780, narrow: 560, list: 400, top: 72, minBody: 340, margin: 8 });

/** Where the panel sits: centred over the page area, 72 px below its top.
 * `area` is the page area's box in the window ({ left, top, width }). */
export function panelPlacement({ windowWidth, windowHeight, area = null }) {
  const width = Math.max(0, Number(windowWidth) || 0);
  const height = Math.max(0, Number(windowHeight) || 0);
  const wide = width >= WIDE_MIN_WINDOW;
  const panel = Math.max(0, Math.min(wide ? PANEL.wide : PANEL.narrow, width - 2 * PANEL.margin));
  const box = area && area.width > 0 ? area : { left: 0, top: 0, width };
  const centred = box.left + (box.width - panel) / 2;
  const left = Math.round(Math.max(PANEL.margin, Math.min(width - panel - PANEL.margin, centred)));
  const top = Math.round(Math.max(0, box.top ?? 0) + PANEL.top);
  return { wide, width: panel, left, top, maxHeight: Math.max(220, Math.round(height - top - 24)) };
}

/** What kind of preview a result gets. */
export function previewKind(item) {
  if (!item) return "none";
  if (item.info) return "info";
  if (item.recipe) return "recipe";
  if (item.clip) return "clip";
  const kind = item.kind ?? String(item.key ?? "").split(":")[0];
  if (kind === "tab" || item.switchTo) return "tab";
  if (kind === "note") return "note";
  if (kind === "file") return "file";
  if (kind === "setting") return "setting";
  if (kind === "command" || item.cmd) return "command";
  if (kind === "tool" || kind === "calculation") return "answer";
  if (kind === "suggestion" || item.key === "web" || item.key === "try:web") return "search";
  if (kind === "history" || kind === "bookmark" || (item.browser && item.url)) return "page";
  return "other";
}

/** The preview's buttons: [{ id, label }], the first always the ↩ action. */
export function previewButtons(item, { isPrivate = false } = {}) {
  const kind = previewKind(item);
  switch (kind) {
    case "tab": return [{ id: "switch", label: "Switch to tab" }, { id: "duplicate", label: "Duplicate" },
      ...(isPrivate ? [] : [{ id: "move", label: "Move to folder…" }])];
    case "note": return [{ id: "open", label: "Open note" }, { id: "beside", label: "Open beside this tab" }, { id: "copy-link", label: "Copy link" }];
    case "recipe": return [{ id: "open", label: "Open in Cookbook" }, { id: "cook", label: "Start Cook along" }, { id: "shopping", label: "Add to shopping list" }];
    case "file": return item.directory
      ? [{ id: "finder", label: "Show in Finder" }]
      : [{ id: "open", label: "Open in Lima" }, { id: "app", label: "Open in its own app" }, { id: "finder", label: "Show in Finder" }];
    case "page": return [{ id: "open", label: "Open" }, { id: "new-tab", label: "Open in new tab" }];
    case "search": return [{ id: "open", label: item.action ?? "Search" }, { id: "new-tab", label: "Search in new tab" }];
    case "command": return [{ id: "run", label: "Run" }];
    case "setting": return [{ id: "run", label: item.action ?? "Change" }];
    case "answer": return [{ id: "run", label: item.action ?? "Copy" }];
    case "info": return [];
    default: return [{ id: "run", label: item.action ?? "Open" }];
  }
}

const KIND_META = { tab: "Tab", history: "History", bookmark: "Bookmark", note: "Note", file: "File", app: "App", recipe: "Recipe",
  clip: "Clipboard", undo: "Undo", suggestion: "", calculation: "", tool: "", setting: "Setting", command: "" };

/** The short label at the right of a row in the wide panel: the folder or
 * kind, or the engine for a web search. Commands show their keycaps and
 * settings their switch instead, so they get none. */
export function rowMeta(item, { engine = "" } = {}) {
  if (!item || item.shortcut || item.toggle !== undefined || item.valueLabel) return "";
  if (item.meta) return item.meta;
  if (item.key === "web" || item.key === "try:web") return engine || "";
  if (item.switchTo) return "Tab";
  if (item.recipe) return item.recipe.chapter || "Recipe";
  if (String(item.key ?? "").startsWith("recall:")) return "Remembered";
  const kind = item.kind ?? String(item.key ?? "").split(":")[0];
  if (kind === "tab") return item.group || "Tab";
  if (kind === "note") return item.folder || "Note";
  return KIND_META[kind] ?? "";
}

/** "Notes · 3": the list's title while one scope is chosen. */
export function listTitle(label, count) {
  return `${label} · ${Math.max(0, Number(count) || 0)}`;
}

/** A note's first lines as plain text, for its preview: no front matter,
 * code or recipe blocks, Markdown marks, pictures or link addresses. */
export function firstLines(markdown, { lines = 6, chars = 420 } = {}) {
  const out = [];
  let fenced = false;
  let used = 0;
  const text = String(markdown ?? "").replace(/^---\n[\s\S]*?\n---\n/, "");
  for (const raw of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const line = raw
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, label) => label ?? target)
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\{\{([^}]*)\}\}/g, "$1")
      .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/, "")
      .replace(/(\*\*|__|~~|`)/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!line || /^\|?[\s:-]+\|[\s|:-]*$/.test(line)) continue;
    const room = chars - used;
    if (room <= 0) break;
    out.push(line.length > room ? `${line.slice(0, Math.max(0, room - 1)).trimEnd()}…` : line);
    used += line.length;
    if (out.length >= lines) break;
  }
  return out;
}

/** "1 h 20 min" from minutes. */
export function minutesText(value) {
  const minutes = Math.round(Number(value));
  if (!Number.isFinite(minutes) || minutes <= 0) return "";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/** An ingredient's name, from a parsed ingredient or a plain line. */
function ingredientName(entry) {
  if (!entry) return "";
  if (typeof entry === "string") {
    return entry.replace(/\([^)]*\)/g, "")
      .replace(/^[\s\d¼½¾⅓⅔⅛.,/-]+/, "")
      .replace(/^(cups?|tbsp|tsp|tablespoons?|teaspoons?|g|kg|grams?|ml|l|oz|ounces?|lbs?|pounds?|pinch|cloves?|cans?|large|medium|small)\b\.?\s*/i, "")
      .replace(/^of\s+/i, "").split(",")[0].trim();
  }
  if (entry.kind === "group") return "";
  return String(entry.name ?? entry.text ?? "").split(",")[0].trim();
}

/** A recipe's preview: time, servings and a one-line ingredient summary.
 * Takes the Cookbook's list entry or a recipe block ({ totalMinutes,
 * servings, ingredients }). */
export function recipeSummary(recipe, { names = 4 } = {}) {
  if (!recipe) return { time: "", servings: "", ingredients: "" };
  const minutes = recipe.minutes ?? recipe.totalMinutes
    ?? (((recipe.prepMinutes ?? 0) + (recipe.cookMinutes ?? 0)) || null);
  const serves = Number(recipe.servings);
  const servings = Number.isFinite(serves) && serves > 0 ? `Serves ${serves}` : String(recipe.yieldText ?? "").trim();
  const list = [...new Set([].concat(recipe.ingredients ?? []).map(ingredientName).filter(Boolean).map(name => name.toLowerCase()))];
  const shown = list.slice(0, names);
  const more = list.length - shown.length;
  const ingredients = !shown.length ? "" : more > 0 ? `${shown.join(", ")} and ${more} more`
    : shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown[0];
  return { time: minutesText(minutes), servings, ingredients: ingredients ? ingredients[0].toUpperCase() + ingredients.slice(1) : "" };
}

/** A recipe note's block (```recipe … ```), parsed, or null. */
export function recipeBlockOf(markdown) {
  const match = String(markdown ?? "").match(/```recipe\s*\n([\s\S]*?)\n```/);
  if (!match) return null;
  try {
    const block = JSON.parse(match[1]);
    return block && typeof block === "object" ? block : null;
  } catch { return null; }
}

/** When nothing matches: what to try instead, the web search first. */
export function tryInstead(text, { isPrivate = false, recall = false } = {}) {
  const query = String(text ?? "").trim();
  if (!query) return [];
  return [
    { id: "web", title: `Search the web for “${query}”` },
    { id: "tabs", title: "Search inside open tabs", shortcut: "⌥⌘F" },
    isPrivate ? null : { id: "history", title: "Search older history" },
    recall && !isPrivate ? { id: "recall", title: "Remembered pages by meaning" } : null,
  ].filter(Boolean);
}

/** The line under the "l." mark when nothing matched. */
export function noResultsLine(text, { scope = "" } = {}) {
  const query = String(text ?? "").trim();
  const where = scope ? scope.toLowerCase() : "tabs, notes, history or commands";
  return `Nothing in ${where} matches “${query.length > 60 ? `${query.slice(0, 59)}…` : query}”.`;
}

/** The keys, as the @ preview lists them (and the footer, shorter). */
export const KEYS = Object.freeze([
  ["↑ ↓", "Move through results"],
  ["↩", "Open the result"],
  ["⌘↩", "Open in a new tab"],
  ["⌘L", "Open in this tab"],
  ["→", "Show the result’s actions"],
  ["⇥  ⇧⇥", "Next or previous scope"],
  ["esc", "Clear, then close"],
]);
export const FOOT_KEYS = Object.freeze([["↑↓", "move"], ["↩", "open"], ["⌘↩", "new tab"], ["⌘L", "this tab"], ["⇥", "scope"], ["→", "actions"]]);

/** The scopes the @ preview offers as chips, in order (no "All"). */
export const CHIP_SCOPES = Object.freeze(["tabs", "notes", "cookbook", "history", "files", "bookmarks", "commands"]);
