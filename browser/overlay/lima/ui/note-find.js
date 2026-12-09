/* Find and replace in a note: a ProseMirror plugin, and the provider Lima's
 * find pill drives through LimaFindChild (⌘F, ⌘G, ⌥⌘F in a note).
 *
 * Matches are decorations (`note-find-match`, `current`), so finding never
 * changes the note. Replace keeps the formatting of the text it replaces;
 * Replace All is one transaction, so one ⌘Z brings every match back.
 * Matching (case, whole word, regex, accents) is ui/find-match.sys.mjs. */
import { compileQuery, findMatches, MATCH_LIMIT, normalizeOptions, replacementFor, sentenceAround, snippet } from "./find-match.sys.mjs";

const LEAF = "￼";

/** Every match in `doc` as { from, to, block, start, end }: document
 * positions, plus the textblock's text and where in it (for snippets). */
export function searchDocument(doc, query, options, { limit = MATCH_LIMIT } = {}) {
  const compiled = compileQuery(query, options);
  if (!compiled.regexp) return { matches: [], error: compiled.error ?? null };
  const matches = [];
  doc.descendants((node, pos) => {
    if (matches.length >= limit) return false;
    if (!node.isTextblock) return true;
    // One character per position: leaves (values, images) are one character.
    const text = node.textBetween(0, node.content.size, undefined, LEAF);
    for (const { start, end } of findMatches(text, compiled, null, { limit: limit - matches.length })) {
      matches.push({ from: pos + 1 + start, to: pos + 1 + end, block: text, start, end });
    }
    return false;
  });
  return { matches, error: null };
}

export function noteFindPlugin(PM) {
  const key = new PM.PluginKey("lima-find");
  const empty = { query: "", options: normalizeOptions(), matches: [], index: -1, deco: PM.DecorationSet.empty, stale: false, error: null };
  const search = (doc, query, options, index) => {
    if (!query) return { ...empty, options };
    const { matches, error } = searchDocument(doc, query, options);
    const current = matches.length ? Math.max(0, Math.min(index, matches.length - 1)) : -1;
    const deco = PM.DecorationSet.create(doc, matches.map((match, i) =>
      PM.Decoration.inline(match.from, match.to, { class: i === current ? "note-find-match current" : "note-find-match" })));
    return { query, options, matches, index: current, deco, stale: false, error };
  };
  const plugin = new PM.Plugin({
    key,
    state: {
      init: () => empty,
      apply(tr, value, _old, state) {
        const meta = tr.getMeta(key);
        if (meta) return search(state.doc, meta.query ?? value.query, normalizeOptions(meta.options ?? value.options), meta.index ?? value.index);
        if (!tr.docChanged || !value.query) return value;
        return { ...value, deco: value.deco.map(tr.mapping, tr.doc), stale: true };
      },
    },
    props: { decorations: state => key.getState(state).deco },
    // The pill keeps its count live while you type in the note.
    view: () => ({
      update(view, previous) {
        const found = key.getState(view.state);
        if (found.query && view.state.doc !== previous.doc) view.dom.ownerDocument.defaultView?.dispatchEvent(new Event("lima-find-changed"));
      },
    }),
  });
  return { plugin, key, provider: view => findProvider(PM, view, key) };
}

/** What LimaFindChild calls: each method takes and returns JSON text. */
function findProvider(PM, view, key) {
  const win = view.dom.ownerDocument.defaultView;
  const state = () => key.getState(view.state);
  const set = meta => view.dispatch(view.state.tr.setMeta(key, meta).setMeta("addToHistory", false));
  const top = pos => {
    try { return view.coordsAtPos(pos).top; } catch { return 0; }
  };
  const ticks = () => {
    const scroller = view.dom.ownerDocument.scrollingElement;
    const height = Math.max(1, scroller?.scrollHeight ?? 1);
    return { scrollable: height > win.innerHeight + 8,
      fractions: state().matches.map(match => Math.round(Math.min(1, Math.max(0, (top(match.from) + win.scrollY) / height)) * 1000) / 1000) };
  };
  const summary = () => {
    const found = state();
    return { count: found.matches.length, index: found.index, error: found.error, ticks: ticks() };
  };
  const reveal = match => {
    const rect = top(match.from);
    const margin = Math.min(80, win.innerHeight / 5);
    if (rect < margin || rect > win.innerHeight - margin) {
      const still = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
      win.scrollBy({ top: rect - win.innerHeight / 2, behavior: still ? "instant" : "smooth" });
    }
  };
  const fresh = () => {
    const found = state();
    if (found.stale) set({ query: found.query, options: found.options, index: found.index });
    return state();
  };
  const apply = (replacement, matches) => {
    const found = state();
    const tr = view.state.tr;
    for (const match of [...matches].sort((a, b) => b.from - a.from)) {
      const text = replacementFor(view.state.doc.textBetween(match.from, match.to, undefined, LEAF), found.query, found.options, replacement);
      if (text) tr.insertText(text, match.from, match.to); else tr.delete(match.from, match.to);
    }
    view.dispatch(tr);
  };
  const methods = {
    search({ query, options }) {
      const matches = searchDocument(view.state.doc, query, options).matches;
      const first = matches.findIndex(match => top(match.from) >= 0);
      set({ query, options, index: first === -1 ? 0 : first });
      return { ...summary(), firstVisible: Math.max(0, state().index) };
    },
    select({ index, reveal: show = true }) {
      const found = fresh();
      set({ query: found.query, options: found.options, index });
      const match = state().matches[state().index];
      if (match && show && index >= 0) reveal(match);
      return { ok: true, fraction: match ? ticks().fractions[state().index] : 0 };
    },
    clear({ keep }) {
      const found = state();
      const match = found.matches[found.index];
      set({ query: "", index: -1 });
      // You stay where the match was: it's selected, ready for ⌘G or typing.
      if (keep && match && match.to <= view.state.doc.content.size) {
        try { view.dispatch(view.state.tr.setSelection(PM.TextSelection.create(view.state.doc, match.from, match.to))); } catch {}
      }
      return {};
    },
    state: () => (fresh(), summary()),
    snippets: ({ limit = 400 }) => fresh().matches.slice(0, limit).map((match, index) => ({ index, ...snippet(match.block, match.start, match.end) })),
    sentences: () => ({ sentences: fresh().matches.map(match => sentenceAround(match.block, match.start, match.end)) }),
    text({ query, options, limit = 6, sentences = false }) {
      const { matches } = searchDocument(view.state.doc, query, options);
      return { count: matches.length, snippets: matches.slice(0, limit).map((match, index) => ({ index, ...snippet(match.block, match.start, match.end) })),
        ...(sentences ? { sentences: matches.slice(0, 200).map(match => sentenceAround(match.block, match.start, match.end)) } : {}) };
    },
    replace({ index, replacement }) {
      const found = fresh();
      const at = index ?? found.index;
      const match = found.matches[at];
      if (!match) return { ...summary(), replaced: 0 };
      apply(replacement, [match]);
      set({ query: found.query, options: found.options, index: at });
      const next = state().matches[state().index];
      if (next) reveal(next);
      return { ...summary(), replaced: 1 };
    },
    replaceAll({ replacement }) {
      const found = fresh();
      const count = found.matches.length;
      if (count) apply(replacement, found.matches);
      set({ query: found.query, options: found.options, index: 0 });
      return { ...summary(), replaced: count };
    },
  };
  const provider = {};
  for (const [name, method] of Object.entries(methods)) {
    provider[name] = json => JSON.stringify(method(JSON.parse(json || "{}")) ?? null);
  }
  return provider;
}
