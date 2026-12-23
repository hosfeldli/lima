/* The command registry behind Lima Search (⌘T, ⌘K, ⌘L, ⌘Space). Pure (no Gecko
 * APIs), so `browser/tests` runs it in Node. Chrome code registers through
 * resource://lima/LimaCommands.sys.mjs, which re-exports this module and
 * adds Lima's built-in commands; import this module only by that URL or
 * resource://lima/ui/commands.sys.mjs so every caller shares one registry.
 *
 * A command is a plain sentence the user can run:
 *
 *   registerCommand({
 *     id: "format-json",                // unique, stable (recents and pins use it)
 *     title: "Format JSON",             // Title Case sentence, what it does
 *     description: "Pretty-print JSON and sort its keys",  // one line
 *     icon: "braces",                   // name in ui/icons.json
 *     shortcut: "⌥⌘J",                  // optional, as macOS menus show it
 *     aliases: ["pretty print", "beautify"],
 *     group: "Tools",                   // for the empty palette
 *     private: false,                   // also offered in private windows
 *     contexts: ["text"],               // "text" | "image" | "group" | "tabs" | "page": ranks first then
 *     fits: context => 0,               // optional: higher puts it first among the context's commands
 *     form: { type: "object", properties: {...}, required: [...] },  // JSON Schema, or (ctx) => schema
 *     defaults: ctx => ({ text: ctx.context?.text }),               // optional prefilled values
 *     quick: false,                     // with a form: Return runs at once with the defaults
 *     confirm: ctx => "Close temporary tabs in all windows?",       // asks first when it returns text
 *     available: ctx => true,           // hide when it can't run here
 *     run: async (ctx, values) => result,
 *     openFull: (ctx, values) => {},    // ⌘Return: the full panel or tool
 *     suffix: "GitHub",                 // quiet suffix ("Create Issue · GitHub")
 *     leadsFor: ["tutorial"],           // words that put it in row one
 *   });
 *
 * `run` returns nothing (the palette closes), or one of
 *   { notice: "Done", undo? }               closes with a toast
 *   { text, title?, code? , undo? }         shown in the palette with Copy and Save to Notebook
 *   { table: { columns, rows }, undo? }     a small table, same actions
 *   { image: "data:…", title?, undo? }      an image, same actions
 * `undo` is an async function; the palette offers Undo while the result shows. */

import { matchScore } from "./search-ranking.sys.mjs";

const registry = new Map();
const listeners = new Set();

export const CONTEXT_KINDS = ["text", "image", "group", "tabs", "page"];
export const GROUP_ORDER = ["Tabs", "Notes", "Cookbook", "Window", "Settings", "Tools", "Text", "Automations", "Audio", "Appearance", "Connections"];

function check(spec) {
  if (!spec || typeof spec.id !== "string" || !spec.id) throw new Error("A command needs an id.");
  if (typeof spec.title !== "string" || !spec.title.trim()) throw new Error(`Command ${spec.id} needs a title.`);
  if (typeof spec.run !== "function") throw new Error(`Command ${spec.id} needs a run function.`);
  for (const kind of spec.contexts ?? []) if (!CONTEXT_KINDS.includes(kind)) throw new Error(`Command ${spec.id}: unknown context ${kind}.`);
}

/** Adds or replaces a command. Returns a function that removes it. */
export function registerCommand(spec) {
  check(spec);
  registry.set(spec.id, Object.freeze({ group: "Tools", aliases: [], contexts: [], ...spec }));
  changed();
  return () => unregisterCommand(spec.id);
}

/** A shortcut as the runtime stores it ("cmd+shift+2") as macOS menus show
 * it ("⇧⌘2"), modifiers in Apple's order; "" when it's off. */
export function shortcutLabel(spec) {
  const parts = String(spec ?? "").toLowerCase().split("+").map(part => part.trim()).filter(Boolean);
  if (!parts.length) return "";
  const symbols = { ctrl: "⌃", control: "⌃", alt: "⌥", option: "⌥", opt: "⌥", shift: "⇧", cmd: "⌘", command: "⌘" };
  const order = ["⌃", "⌥", "⇧", "⌘"];
  const mods = parts.filter(part => symbols[part]).map(part => symbols[part]).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const key = parts.find(part => !symbols[part]) ?? "";
  const names = { space: "Space", return: "↩", enter: "↩", escape: "⎋", tab: "⇥" };
  return `${[...new Set(mods)].join("")}${names[key] ?? key.toUpperCase()}`;
}

export function registerCommands(specs) {
  const removers = specs.map(registerCommand);
  return () => removers.forEach(remove => remove());
}

export function unregisterCommand(id) {
  if (registry.delete(id)) changed();
}

/** Removes every command whose id starts with `prefix` (an MCP connection's tools). */
export function unregisterPrefix(prefix) {
  let removed = false;
  for (const id of [...registry.keys()]) if (id.startsWith(prefix)) { registry.delete(id); removed = true; }
  if (removed) changed();
}

export function getCommand(id) { return registry.get(id) ?? null; }

/** Commands that can run here: private windows only see `private` ones. */
export function listCommands({ isPrivate = false, ctx = null } = {}) {
  const out = [];
  for (const command of registry.values()) {
    if (isPrivate && !command.private) continue;
    try { if (command.available && !command.available(ctx)) continue; } catch { continue; }
    out.push(command);
  }
  return out;
}

export function onCommandsChanged(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed() { for (const listener of listeners) try { listener(); } catch {} }

/** For tests. */
export function clearCommands() { registry.clear(); changed(); }

// MARK: Ranking

/** The kinds of context present: { text, image, group, tabs, url }. */
export function contextKinds(context) {
  const kinds = new Set();
  if (!context) return kinds;
  if (String(context.text ?? "").trim()) kinds.add("text");
  if (context.image) kinds.add("image");
  if (context.group) kinds.add("group");
  if ((context.tabs ?? 0) > 1) { kinds.add("tabs"); kinds.add("group"); }
  if (/^https?:/.test(context.url ?? "")) kinds.add("page");
  return kinds;
}

/** How well `query` names a command, 0–100, and the alias that matched. */
export function commandScore(query, command) {
  const text = String(query ?? "").trim();
  if (!text) return { score: 1, alias: null };
  let score = matchScore(text, command.title), alias = null;
  for (const name of command.aliases ?? []) {
    const value = matchScore(text, name);
    if (value > score) { score = value; alias = name; }
  }
  // The connection or source name: "github" finds "Create Issue · GitHub".
  if (command.suffix) {
    const value = Math.max(matchScore(text, `${command.title} ${command.suffix}`), matchScore(text, `${command.suffix} ${command.title}`));
    if (value > score) { score = Math.min(value, 79); alias = null; }
  }
  // A word of the description, weakly: never above a title match.
  if (score < 30 && command.description && text.length >= 3) {
    const value = matchScore(text, command.description);
    if (value >= 45) { score = 28; alias = null; }
  }
  return { score, alias };
}

const recency = (id, recent) => {
  const index = recent.indexOf(id);
  return index < 0 ? 0 : Math.max(1, 8 - index);
};

/** Commands for `query`, best first. Context, pins and recent use add
 * weight; ties keep title order, so the list is deterministic.
 * `threshold` drops weak matches (universal search shows only strong ones). */
export function rankCommands(query, { commands, context = null, recent = [], pinned = [], threshold = 1, learned = {} } = {}) {
  const kinds = contextKinds(context);
  const rows = [];
  let best = 0;
  for (const command of commands) {
    const { score, alias } = commandScore(query, command);
    if (score < threshold) continue;
    const contextual = command.contexts.some(kind => kinds.has(kind));
    // Browsing and organization lead; a command's own `weight` (settings
    // use a negative one) adjusts where it lands among equal matches.
    const weight = score + (contextual ? 24 : 0) + (pinned.includes(command.id) ? 6 : 0) + recency(command.id, recent) +
      (GROUP_BONUS[command.group] ?? 0) + (command.weight ?? 0) +
      // What you chose after typing this before (on-device learning, when on).
      Math.min(30, learned[command.id] ?? 0);
    best = Math.max(best, score);
    rows.push({ command, score, weight, alias, contextual });
  }
  // With a clear match, distant guesses (one-letter slips) only add noise.
  const floor = best >= 80 ? 34 : 0;
  return rows.filter(row => row.score >= floor || row.contextual || row.score === 28)
    .sort((a, b) => b.weight - a.weight || a.command.title.localeCompare(b.command.title));
}

const GROUP_BONUS = { Tabs: 4, Notes: 3, Window: 2 };

const CONTEXT_TITLES = { image: "For this image", text: "For the selection", group: "For the selected tabs", tabs: "For the selected tabs", page: "For this page" };

/** The command that takes row one in Lima Search, ahead of searching the web,
 * or null. Commands rank by how well their name matches, so "clear all" puts
 * Clear All Tabs first: the title is what you typed or starts with it, or a
 * phrase it's known by (an alias of two words or more) is exactly that. A
 * command's `leadsFor` words ("tutorial", "help") make it first for them
 * too, and their start from three letters. A setting leads only when its
 * name is exactly what you typed. `ranked` is rankCommands' output. */
export function leadingCommand(text, ranked) {
  const typed = String(text ?? "").trim().toLowerCase();
  if (typed.length < 3) return null;
  for (const row of ranked) {
    const words = row.command.leadsFor ?? [];
    if (words.some(word => word === typed || (typed.length >= 3 && word.startsWith(typed)))) return row;
  }
  let best = null;
  for (const row of ranked) {
    const { command, score, alias } = row;
    // The title itself, even when an alias matched better ("translate" is
    // also an alias of Translate This Page).
    const title = matchScore(typed, command.title);
    const strong = command.setting ? title === 100
      : title >= 80 || (score === 100 && !!alias && /\s/.test(alias));
    if (strong && (!best || row.weight > best.weight)) best = row;
  }
  return best;
}

/** Lima Search with nothing typed, at most `limit` rows: commands that fit
 * the selection (at most four, under their own heading), then pinned and
 * recent commands and recent destinations together. Destinations come
 * first, newest first, and leave room for at least two commands when there
 * are any. Each command appears once. Returns { suggested, recent }, where
 * `recent` holds { destination } or { command } entries. */
export function emptyRows({ commands = [], destinations = [], context = null, recent = [], pinned = [], limit = 8 } = {}) {
  const byId = new Map(commands.map(command => [command.id, command]));
  const used = new Set();
  const kinds = contextKinds(context);
  const strongest = ["image", "text", "tabs", "group"].find(kind => kinds.has(kind));
  const fit = command => { try { return Number(command.fits?.(context)) || 0; } catch { return 0; } };
  const suggested = strongest ? commands.filter(command => command.contexts.includes(strongest))
    .sort((a, b) => fit(b) - fit(a) || (a.order ?? 50) - (b.order ?? 50) || a.title.localeCompare(b.title)).slice(0, 4) : [];
  for (const command of suggested) used.add(command.id);
  const own = [...pinned, ...recent].map(id => byId.get(id)).filter(command => command && !used.has(command.id) && used.add(command.id));
  const room = Math.max(0, limit - suggested.length);
  const places = destinations.slice(0, Math.max(0, room - Math.min(2, own.length)));
  const rows = [...places.map(destination => ({ destination })), ...own.slice(0, room - places.length).map(command => ({ command }))];
  return { suggested, recent: rows };
}

/** What a new Lima Search offers before you've run anything: a few first
 * steps (import, the default browser, the tour, Settings), so the first
 * panel isn't empty. Only while no command is recent or pinned and nothing
 * fits a selection; at most `limit`, in the order of `ids`. */
export const STARTER_COMMANDS = Object.freeze(["import-bookmarks", "make-default", "welcome-tour", "settings"]);
export function starterRows({ commands = [], recent = [], pinned = [], suggested = [], ids = STARTER_COMMANDS, limit = 4 } = {}) {
  if (recent.length || pinned.length || suggested.length) return [];
  const byId = new Map(commands.map(command => [command.id, command]));
  return ids.map(id => byId.get(id)).filter(Boolean).slice(0, limit);
}

/** The palette with nothing typed: pinned, then recent, then what fits the
 * context, then everything else by group. Each command appears once. */
export function emptySections({ commands, context = null, recent = [], pinned = [], contextLimit = 4 } = {}) {
  const byId = new Map(commands.map(command => [command.id, command]));
  const used = new Set();
  const take = ids => ids.map(id => byId.get(id)).filter(command => command && !used.has(command.id) && used.add(command.id));
  const sections = [];
  const pins = take(pinned);
  if (pins.length) sections.push({ id: "pinned", title: "Pinned", items: pins });
  const recents = take(recent).slice(0, 5);
  if (recents.length) sections.push({ id: "recent", title: "Recent", items: recents });
  const kinds = contextKinds(context);
  const strongest = ["image", "text", "tabs", "group", "page"].find(kind => kinds.has(kind));
  if (strongest) {
    // Only what fits the strongest context, so the heading stays true.
    // A command's `fits(context)` (a number) puts what suits this text first,
    // such as Format JSON for selected JSON.
    const fit = command => { try { return Number(command.fits?.(context)) || 0; } catch { return 0; } };
    const fitting = commands.filter(command => !used.has(command.id) && command.contexts.includes(strongest))
      .sort((a, b) => fit(b) - fit(a) || (a.order ?? 50) - (b.order ?? 50) || a.title.localeCompare(b.title))
      .slice(0, contextLimit);
    for (const command of fitting) used.add(command.id);
    if (fitting.length) sections.push({ id: "context", title: CONTEXT_TITLES[strongest], items: fitting });
  }
  const rest = commands.filter(command => !used.has(command.id)).sort((a, b) => {
    const ga = GROUP_ORDER.indexOf(a.group), gb = GROUP_ORDER.indexOf(b.group);
    return (ga < 0 ? 99 : ga) - (gb < 0 ? 99 : gb) || (a.order ?? 50) - (b.order ?? 50) || a.title.localeCompare(b.title);
  });
  if (rest.length) sections.push({ id: "all", title: sections.length ? "All commands" : "Commands", items: rest });
  return sections;
}

/** The recent list after running `id`: newest first, at most `limit`. */
export function remember(recent, id, limit = 8) {
  return [id, ...(recent ?? []).filter(item => item !== id)].slice(0, limit);
}

/** "create_issue" → "Create Issue"; "listPullRequests" → "List Pull Requests". */
export function sentenceTitle(name) {
  const words = String(name ?? "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-.\/]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const small = new Set(["a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "or", "the", "to", "with"]);
  return words.map((word, index) => {
    if (/^[A-Z0-9]{2,}$/.test(word)) return word;
    const lower = word.toLowerCase();
    return index > 0 && small.has(lower) ? lower : lower[0].toUpperCase() + lower.slice(1);
  }).join(" ");
}

/** The first sentence of a description, for one line. */
export function oneLine(text, limit = 110) {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!value) return "";
  const sentence = value.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? value;
  const clean = sentence.replace(/\.$/, "");
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}
