// Search on the phone: your notes, recipes and the pages open on your Macs,
// ranked by Lima's search-ranking (each group as ⌘K ranks it on the Mac), with
// Teach Search (search-teach) learned on this phone only.
import { searchRecipes } from "./shared/cookbook.sys.mjs";
import { rankLocal } from "./shared/search-ranking.sys.mjs";
import { lessonFor, offerTeach, pinFor, sinkRows, sunkFor, targetKey, targetOf, taughtText, teachable } from "./shared/search-teach.sys.mjs";

const words = text => String(text ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** A note as Search sees it: the row the Mac's search panel makes. */
const noteItem = note => ({ key: `note:${note.id}`, kind: "note", title: note.title || "Untitled", url: `about:lima?note=${encodeURIComponent(note.id)}`,
  noteId: note.id, lastUsed: note.modifiedAt || undefined });
/** A recipe as Search sees it. Its address is the page it came from, as on the Mac. */
const recipeItem = record => ({ key: `recipe:${record.id}`, kind: "recipe", title: record.title || "Recipe",
  url: record.recipe?.source?.url || `about:lima?view=cookbook&recipe=${encodeURIComponent(record.id)}`, recipeId: record.id,
  lastUsed: record.cookedAt || record.updatedAt || record.savedAt || undefined });

/** A page open on one of your Macs, from its tabs state, as the Mac's ⌘K sees an open tab. */
const tabItem = tab => ({ key: `tab:${tab.device}:${tab.key || tab.url}`, kind: "tab", title: tab.title || tab.url, url: tab.url,
  lastUsed: tab.used || undefined, mac: tab.mac, device: tab.device });

const row = item => ({ key: item.key, kind: item.kind, title: item.title, id: item.noteId ?? item.recipeId ?? item.url, rank: item.rank ?? 0,
  sunk: !!item.sunk, teachable: item.kind !== "tab" && teachable(item), target: item.kind === "tab" ? null : targetOf(item),
  ...(item.kind === "tab" ? { url: item.url, mac: item.mac ?? "" } : {}) });

/** A note ready to rank: its row, and its text as words, worked out once. */
const prepareNote = note => ({ item: noteItem(note), body: words(note.text).join(" ") });

/** Notes ({ id, title, text, modifiedAt }; a locked note has no text), Cookbook
 * records and your Macs' open pages ({ device, mac, key, url, title, used })
 * matching `query`, best first in each group, with what you taught. The same
 * page open on two Macs is one row (search-ranking `dedupe`). */
export function rank({ query, notes = [], recipes = [], tabs = [], lessons = [], now = Date.now(), limit = 8 }) {
  return ranked({ query, notes: notes.map(prepareNote), recipes, tabs, lessons, now, limit });
}

function ranked({ query, notes, recipes, tabs, lessons, now, limit }) {
  const terms = words(query);
  // Text inside a note counts like the Mac's index does (its score), below a title match.
  const noteItems = notes.map(({ item, body }) => {
    const inBody = terms.length && terms.every(term => body.includes(term));
    return inBody ? { ...item, score: 450 } : item;
  });
  const hits = new Map(searchRecipes(recipes, query, { limit: 500 }).map(hit => [hit.record.id, hit]));
  const recipeItems = recipes.map(record => {
    const hit = hits.get(record.id);
    return { ...recipeItem(record), ...(hit ? { score: Math.min(900, hit.score * 40) } : {}) };
  });
  const pin = pinFor(query, lessons, { exists: lesson => [...noteItems, ...recipeItems].some(item => targetOf(item) && targetKey(targetOf(item)) === targetKey(lesson.target)) });
  const sunk = sunkFor(query, lessons);
  const group = items => {
    let out = rankLocal(query, items, now, Infinity);
    if (pin) {
      const at = out.findIndex(item => targetKey(targetOf(item)) === targetKey(pin.lesson.target));
      const taught = at >= 0 ? out[at] : items.find(item => targetKey(targetOf(item) ?? "") === targetKey(pin.lesson.target));
      if (taught) out = [{ ...taught, taught: true }, ...out.filter((_, index) => index !== at)];
    }
    return sinkRows(out, sunk).slice(0, limit).map(item => ({ ...row(item), taught: !!item.taught }));
  };
  const notesOut = group(noteItems), recipesOut = group(recipeItems);
  const pagesOut = rankLocal(query, tabs.map(tabItem), now, limit).slice(0, limit).map(row);
  return {
    notes: notesOut, recipes: recipesOut, pages: pagesOut,
    offerTeach: offerTeach({ text: query, settled: true, hidden: 0, target: pin?.lesson.target ?? null }),
  };
}

// The phone's index: notes (prepared) and recipes kept here between searches,
// so a keystroke sends only the words typed and the Macs' pages. Swift sends
// what changed (`update`); `rank` above stays for one-off calls.
const index = { generation: null, notes: new Map(), noteOrder: [], recipes: new Map(), recipeOrder: [], lessons: [],
  noteList: null, recipeList: null };

/** Brings the index up to the phone's: `generation` names a whole index (a new
 * one starts empty), `notes` and `recipes` are the ones changed, `removedNotes`
 * and `removedRecipes` those gone, the orders (ids) are sent when they change,
 * and `lessons` when they do. */
export function update({ generation, notes = [], removedNotes = [], noteOrder = null, recipes = [], removedRecipes = [], recipeOrder = null, lessons = null }) {
  if (generation !== index.generation) {
    Object.assign(index, { generation, notes: new Map(), noteOrder: [], recipes: new Map(), recipeOrder: [], lessons: [] });
  }
  for (const id of removedNotes) index.notes.delete(id);
  for (const note of notes) index.notes.set(note.id, prepareNote(note));
  for (const id of removedRecipes) index.recipes.delete(id);
  for (const record of recipes) index.recipes.set(record.id, record);
  if (noteOrder) index.noteOrder = noteOrder;
  if (recipeOrder) index.recipeOrder = recipeOrder;
  if (lessons) index.lessons = lessons;
  index.noteList = index.recipeList = null;
  return { generation: index.generation, notes: index.notes.size, recipes: index.recipes.size };
}

const noteList = () => index.noteList ??= index.noteOrder.map(id => index.notes.get(id)).filter(Boolean);
const recipeList = () => index.recipeList ??= index.recipeOrder.map(id => index.recipes.get(id)).filter(Boolean);

/** `rank` over the index: the same answer `rank` gives for the same notes,
 * recipes and lessons. `update` first, when anything changed. `stale`: the
 * index isn't `generation` (the page started again), so Swift sends it all. */
export function search({ generation, query, tabs = [], now = Date.now(), limit = 8, update: changes = null }) {
  if (changes) update(changes);
  if (generation !== index.generation) return { stale: true };
  return ranked({ query, notes: noteList(), recipes: recipeList(), tabs, lessons: index.lessons, now, limit });
}

/** The Cookbook's own search (phone-cookbook.js `search`) over the index's recipes. */
export function cookbook({ generation, query, limit = 40, update: changes = null }) {
  if (changes) update(changes);
  if (generation !== index.generation) return { stale: true };
  return searchRecipes(recipeList(), query, { limit }).map(({ record, matched, score }) => ({ id: record.id, matched, score }));
}

/** The lesson for teaching `query` to find a note or a recipe first ("first"), or never ("not"). */
export function teach({ query, note = null, recipe = null, kind = "first", now = Date.now() }) {
  const item = note ? noteItem(note) : recipe ? recipeItem(recipe) : null;
  if (!item || !teachable(item)) return null;
  const lesson = lessonFor(item, query, { kind });
  return lesson && { ...lesson, id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`, at: now, said: taughtText(lesson) };
}
