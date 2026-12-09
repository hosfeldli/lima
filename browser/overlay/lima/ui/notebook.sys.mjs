/* What each Notebook view shows. Pure (no Gecko APIs), so `browser/tests`
 * runs it in Node. `summary` is a row of notes.list. */
export const COLLECTIONS = [
  ["all", "All Notes"], ["inbox", "Inbox"], ["favorites", "Favorites"], ["recent", "Recent"], ["folders", "Folders"], ["trash", "Trash"],
];
const RECENT_MS = 14 * 86_400_000;

export function showsNote({ collection = "all", summary, folder, now = Date.now() }) {
  if (!summary || summary.trashed || collection === "trash") return false;
  // Archived notes show only in Archive.
  const archived = !!folder?.archived || !!summary.archived;
  if (collection === "archive") return archived;
  if (archived) return false;
  switch (collection) {
    case "recent": return now - (summary.modifiedAt || 0) <= RECENT_MS;
    case "favorites": return !!summary.favorite;
    // Notes not filed in a folder yet (they sit at the top of Notes).
    case "inbox": return !!folder?.isDefault;
    case "folders": return !folder?.isDefault;
    default: return true;
  }
}

/** Pinned notes first, followed by the most recent edits in Recent. */
export function sortNotes(rows, { collection = "all" } = {}) {
  return [...rows].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) ||
    (collection === "recent" ? (b.modifiedAt || 0) - (a.modifiedAt || 0) : 0));
}

// MARK: Smart collections

/** A saved filter: words, a tag, a folder, edited within some days,
 * pinned or favourite. Every part given must hold. */
export function matchesSmart(rule, { summary, folderPath = "", tags = [], now = Date.now() }) {
  if (!summary || summary.trashed || summary.archived) return false;
  const words = String(rule.query ?? "").trim().toLowerCase();
  if (words && !`${summary.title ?? ""} ${summary.excerpt ?? ""}`.toLowerCase().includes(words)) return false;
  if (rule.tag && !tags.map(tag => tag.toLowerCase()).includes(String(rule.tag).toLowerCase().replace(/^#/, ""))) return false;
  if (rule.folder && !(folderPath === rule.folder || folderPath.startsWith(`${rule.folder}/`))) return false;
  if (rule.days && now - (summary.modifiedAt || 0) > rule.days * 86_400_000) return false;
  if (rule.pinned && !summary.pinned) return false;
  if (rule.favorite && !summary.favorite) return false;
  return true;
}

/** A filter typed in the Notebook's search field, read as a smart
 * collection: `#tag`, `in:Folder`, `edited:7d`, `is:pinned`, `is:favorite`,
 * and words. */
export function parseFilter(text) {
  const rule = {};
  const words = [];
  for (const part of String(text ?? "").trim().split(/\s+/).filter(Boolean)) {
    let match;
    if ((match = /^#([\p{L}\p{N}_-]{1,40})$/u.exec(part))) rule.tag = match[1];
    else if ((match = /^in:(.{1,80})$/.exec(part))) rule.folder = match[1].replace(/_/g, " ");
    else if ((match = /^edited:(\d{1,3})d$/.exec(part))) rule.days = Number(match[1]);
    else if (part === "is:pinned") rule.pinned = true;
    else if (part === "is:favorite" || part === "is:favourite") rule.favorite = true;
    else words.push(part);
  }
  if (words.length) rule.query = words.join(" ");
  return rule;
}

// MARK: Templates

/* Built-in templates. The last three are interactive: their values and
 * results recompute as you change them. */
export const TEMPLATES = [
  { id: "meeting", name: "Meeting", markdown: "## Attendees\n\n- \n\n## Agenda\n\n1. \n\n## Notes\n\n\n## Actions\n\n- [ ] " },
  { id: "project", name: "Project plan", markdown: "## Goal\n\n\n## Milestones\n\n- [ ] \n- [ ] \n\n## Risks\n\n- \n\n## Progress\n\n{{done / tasks as progress}}" },
  { id: "reading", name: "Reading notes", markdown: "## Source\n\n\n## Key ideas\n\n- \n\n## Quotes\n\n> \n\n## What I think\n" },
  { id: "budget", name: "Budget", interactive: true, markdown: "Income {{income := 4200 as $}} · Savings goal {{goal := 15 in 0..50 as %}}\n\n| Item | Amount |\n| --- | ---: |\n| Rent | 1500 |\n| Food | 600 |\n| Transport | 180 |\n| Fun | 250 |\n\nSpent {{spent = amount_sum as $}} · Saved {{saved = income - spent as $ | red < 0 | green >= income * goal / 100}}\n\nSaved {{saved / income as progress}} of what you earn.\n\n```chart\n{\"title\": \"Where it goes\", \"type\": \"pie\", \"values\": [{\"label\": \"Spent\", \"formula\": \"spent\"}, {\"label\": \"Saved\", \"formula\": \"max(saved, 0)\"}]}\n```" },
  { id: "comparison", name: "Comparison", interactive: true, markdown: "Weights: price {{w_price := 3 in 0..5}} · quality {{w_quality := 4 in 0..5}} · support {{w_support := 2 in 0..5}}\n\n| Option | Price | Quality | Support |\n| --- | ---: | ---: | ---: |\n| A | 4 | 3 | 5 |\n| B | 3 | 5 | 2 |\n\nScore A {{a = (4 * w_price + 3 * w_quality + 5 * w_support) / (w_price + w_quality + w_support) as 0.0}} · Score B {{b = (3 * w_price + 5 * w_quality + 2 * w_support) / (w_price + w_quality + w_support) as 0.0}}\n\nBest: {{if(a >= b, 1, 2) as int | green >= 1}} (1 is A, 2 is B)" },
  // Asks for the client and owner when you use it (note-templates.sys.mjs).
  { id: "kickoff", name: "Client kickoff", markdown: "# {ask:Client} kickoff\n\nDate: {date} · Owner: {ask:Owner=Me}\n\n## Goals\n\n- \n\n## Next steps\n\n- [ ] Send the summary to {ask:Client} 📅 {date+2}" },
  { id: "planning", name: "Planning", interactive: true, markdown: "Starts {{start := 2026-12-07}} · Deadline {{deadline := 2027-01-29}}\n\nDays left {{deadline - today as int | red < 7 | amber < 21}} · Weeks of work {{(deadline - start) / 7 as 0.0}}\n\n## Steps\n\n- [ ] Plan\n- [ ] Build\n- [ ] Review\n- [ ] Ship\n\n{{done / tasks as progress}} done" },
];

/** A template's text with {date}, {weekday}, {time} and {title} filled in. */
export function fillTemplate(markdown, { now = new Date(), title = "", locale = undefined } = {}) {
  const fill = {
    date: now.toLocaleDateString(locale, { month: "long", day: "numeric", year: "numeric" }),
    weekday: now.toLocaleDateString(locale, { weekday: "long" }),
    time: now.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" }),
    title,
  };
  return String(markdown ?? "").replace(/\{(date|weekday|time|title)\}/g, (_, key) => fill[key]);
}

// MARK: Daily notes

/** The day `offset` days from `date`, at noon (clear of DST edges). */
export function shiftDay(date, offset) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, 12);
  return next;
}

/** The date a daily note's title names, or null. */
export function dailyDate(title, locale = undefined, around = new Date()) {
  for (let offset = -400; offset <= 400; offset++) {
    const day = shiftDay(around, offset);
    if (dailyNote("", day, locale).title === title) return day;
  }
  return null;
}

// MARK: Writing tools

/** Slash-menu items for `query`: names that start with it, then a word or
 * alias, then anywhere; the items you used lately lead within each tier. */
export function rankItems(items, query, { aliases = {}, recent = [] } = {}) {
  const q = String(query ?? "").trim().toLowerCase();
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const recency = label => { const at = recent.indexOf(label); return at === -1 ? recent.length : at; };
  const scored = [];
  items.forEach((item, order) => {
    const label = item.label.toLowerCase();
    const words = `${label} ${aliases[item.label] ?? ""}`;
    const tier = !q ? 0 : label.startsWith(q) ? 0 : new RegExp(`(?:^|\\s)${escaped}`).test(words) ? 1
      : label.includes(q) || (item.detail ?? "").toLowerCase().includes(q) ? 2 : -1;
    if (tier >= 0) scored.push({ item, tier, recency: recency(item.label), order });
  });
  return scored.sort((a, b) => a.tier - b.tier || a.recency - b.recency || a.order - b.order).map(entry => entry.item);
}

/** Remembers an item as just used: most recent first, at most 6. */
export const rememberItem = (recent, label) => [label, ...recent.filter(entry => entry !== label)].slice(0, 6);

/** CSV or tab-separated text as a Markdown table, or null when it doesn't
 * read as a table (fewer than 2 rows, or rows of different lengths). */
export function csvToTable(text) {
  const source = String(text ?? "").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!source || source.length > 500_000) return null;
  const firstLine = source.split("\n", 1)[0];
  const delimiter = firstLine.includes("\t") ? "\t" : (firstLine.match(/;/g) ?? []).length > (firstLine.match(/,/g) ?? []).length ? ";" : ",";
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && !cell) quoted = true;
    else if (char === delimiter) { row.push(cell); cell = ""; }
    else if (char === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += char;
  }
  row.push(cell);
  rows.push(row);
  if (rows.length < 2 || rows[0].length < 2 || rows.length > 2000 || rows.some(entry => entry.length !== rows[0].length)) return null;
  const tidy = value => value.trim().replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|");
  const numeric = column => rows.slice(1).every(entry => /^\s*[-+$€£]?[\d,]*\.?\d+%?\s*$/.test(entry[column]) || !entry[column].trim());
  const rules = rows[0].map((_, column) => numeric(column) ? "---:" : "---");
  return [`| ${rows[0].map(tidy).join(" | ")} |`, `| ${rules.join(" | ")} |`, ...rows.slice(1).map(entry => `| ${entry.map(tidy).join(" | ")} |`)].join("\n");
}

/** Line by line, what changed from `before` to `after`:
 * [{ kind: "same" | "added" | "removed", text }]. */
export function lineDiff(before, after) {
  const a = String(before ?? "").split("\n"), b = String(after ?? "").split("\n");
  // Common start and end first, so long notes with a small change are quick.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const midA = a.slice(start, endA), midB = b.slice(start, endB);
  const out = a.slice(0, start).map(text => ({ kind: "same", text }));
  if (midA.length * midB.length > 4_000_000) {
    out.push(...midA.map(text => ({ kind: "removed", text })), ...midB.map(text => ({ kind: "added", text })));
  } else {
    // Longest common subsequence over the middle.
    const table = Array.from({ length: midA.length + 1 }, () => new Uint32Array(midB.length + 1));
    for (let i = midA.length - 1; i >= 0; i--) {
      for (let j = midB.length - 1; j >= 0; j--) {
        table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < midA.length || j < midB.length) {
      if (i < midA.length && j < midB.length && midA[i] === midB[j]) { out.push({ kind: "same", text: midA[i] }); i++; j++; }
      else if (j < midB.length && (i >= midA.length || table[i][j + 1] >= table[i + 1][j])) out.push({ kind: "added", text: midB[j++] });
      else out.push({ kind: "removed", text: midA[i++] });
    }
  }
  out.push(...a.slice(endA).map(text => ({ kind: "same", text })));
  return out;
}

/** The web links in a note, in order and without repeats (for "Open Links
 * as a Group"). */
export function noteLinks(markdown, limit = 40) {
  const out = [];
  let fence = false;
  for (const line of String(markdown ?? "").split("\n")) {
    if (/^\s*```/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    for (const match of line.matchAll(/<?(https?:\/\/[^\s<>)\]"'|]+)>?/g)) {
      const url = match[1].replace(/[.,;:!?]+$/, "");
      if (!out.includes(url)) out.push(url);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** Today's note. The template fills in {date}, {weekday} and {time}; the
 * title is the date written out ("Wednesday, December 2, 2026"). */
export const DAILY_TEMPLATE = "## Plan\n\n- [ ] \n\n## Notes\n";
export function dailyNote(template, now = new Date(), locale = undefined) {
  const title = now.toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const fill = {
    date: now.toLocaleDateString(locale, { month: "long", day: "numeric", year: "numeric" }),
    weekday: now.toLocaleDateString(locale, { weekday: "long" }),
    time: now.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" }),
  };
  const text = typeof template === "string" && template.trim() ? template : DAILY_TEMPLATE;
  return { title, markdown: text.replace(/\{(date|weekday|time)\}/g, (_, key) => fill[key]) };
}

/** "Notes / Work / Clients" → "Work/Clients"; the Inbox (the Notes folder itself) is "". */
export const notePath = path => String(path ?? "").replace(/^Notes(?: \/ ?|$)/, "").replace(/ \/ /g, "/").trim();

/** Every note a [[link]] can point at, with its folder. A title that more
 * than one note has links as "Folder/Title" so it opens the one you chose.
 * `folders` is the Notebook's folder tree ({ path, notes: [{ id }] }). */
export function noteLinkTargets(notes, folders = []) {
  const folderOf = new Map();
  for (const folder of folders ?? []) for (const entry of folder.notes ?? []) folderOf.set(entry.id, notePath(folder.path ?? folder.title));
  const live = (notes ?? []).filter(entry => !entry.trashed);
  const counts = new Map();
  for (const entry of live) { const key = (entry.title || "Untitled").trim().toLowerCase(); counts.set(key, (counts.get(key) ?? 0) + 1); }
  return live.map(entry => {
    const title = (entry.title || "Untitled").trim();
    const folder = folderOf.get(entry.id) ?? "";
    const duplicate = counts.get(title.toLowerCase()) > 1;
    return { id: entry.id, title, folder, duplicate, kind: entry.kind, modifiedAt: entry.modifiedAt ?? 0,
      link: duplicate ? `${folder || "Inbox"}/${title}` : title };
  });
}

/** The note a [[link]] opens: its exact title, or "Folder/Title" for one of
 * several notes with that title (the folder matched from its end, so
 * "Clients/Plan" finds "Work/Clients/Plan"). Null when nothing matches. */
export function resolveNoteLink(target, targets) {
  const wanted = String(target ?? "").trim().toLowerCase();
  if (!wanted) return null;
  const exact = targets.filter(entry => entry.title.toLowerCase() === wanted);
  if (exact.length) return exact.sort((a, b) => b.modifiedAt - a.modifiedAt)[0];
  const slash = wanted.lastIndexOf("/");
  if (slash < 0) return null;
  const folder = wanted.slice(0, slash).trim(), title = wanted.slice(slash + 1).trim();
  const named = targets.filter(entry => entry.title.toLowerCase() === title);
  const inFolder = named.filter(entry => {
    const path = entry.folder.toLowerCase();
    return folder === "inbox" ? !path : path === folder || path.endsWith(`/${folder}`);
  });
  return (inFolder[0] ?? null);
}

/** What the [[ menu offers for `query`: titles that start with it first,
 * and the folder beside any title more than one note has. */
export function noteLinkChoices(targets, query, { exclude = null, limit = 8 } = {}) {
  const q = String(query ?? "").trim().toLowerCase();
  return targets.filter(entry => entry.id !== exclude && entry.kind !== "canvas")
    .filter(entry => !q || entry.title.toLowerCase().includes(q) || (entry.duplicate && entry.link.toLowerCase().includes(q)))
    .sort((a, b) => Number(!a.title.toLowerCase().startsWith(q)) - Number(!b.title.toLowerCase().startsWith(q)) || b.modifiedAt - a.modifiedAt)
    .slice(0, limit)
    .map(entry => ({ label: entry.title, detail: entry.duplicate ? (entry.folder ? entry.folder.replace(/\//g, " › ") : "Inbox") : "", link: entry.link, id: entry.id }));
}

/** How each note relates to `focus` in the Notebook graph: `links` (the
 * focus links to them), `backlinks` (they link to it) and `meaning` (alike
 * in meaning, from `meaning` edges). A note linked both ways is in both;
 * one already linked isn't also listed by meaning. */
export function graphNeighbors(edges, focus) {
  const links = new Set(), backlinks = new Set(), meaning = new Set();
  for (const edge of edges ?? []) {
    if (edge.meaning) {
      if (edge.from === focus) meaning.add(edge.to);
      else if (edge.to === focus) meaning.add(edge.from);
      continue;
    }
    if (edge.from === focus) links.add(edge.to);
    if (edge.to === focus) backlinks.add(edge.from);
  }
  for (const id of [...links, ...backlinks]) meaning.delete(id);
  return { links: [...links], backlinks: [...backlinks], meaning: [...meaning] };
}

/** Notes alike in meaning to `focus`, from its related list (the language
 * models' suggestions), as graph edges. */
export function meaningEdges(related, focus) {
  return (related ?? []).filter(item => item?.suggested && /meaning/i.test(item.reason ?? "") && item.noteId && item.noteId !== focus)
    .map(item => ({ from: focus, to: item.noteId, title: item.title ?? "", meaning: true }));
}

/** Research board templates (LimaNotes ResearchBoard.Template): the names
 * of a board's four columns, left to right, so a board reads the same
 * whichever app built it. Kept as a `board:<id>` tag; Explore by default. */
export const BOARD_TEMPLATES = {
  explore: ["Question", "Sources", "Evidence", "Answer"],
  compare: ["Brief", "Sources", "Options", "Verdict"],
  decide: ["Decision", "Inputs", "Options", "Recommendation"],
  review: ["Question", "Papers", "Findings", "Synthesis"],
  plan: ["Goal", "References", "Plan", "Next steps"],
};
export const BOARD_COLUMN = { left: 48, top: 48, width: 300, gap: 32 };

/** A board's template and its columns: [{ name, x, y, width }]. */
export function boardLanes(tags = []) {
  const id = (tags ?? []).map(tag => /^board:(\w+)$/.exec(tag)?.[1]).find(name => name && BOARD_TEMPLATES[name]) ?? "explore";
  return { template: id, lanes: BOARD_TEMPLATES[id].map((name, index) => ({ name, x: BOARD_COLUMN.left + index * (BOARD_COLUMN.width + BOARD_COLUMN.gap), y: BOARD_COLUMN.top - 32, width: BOARD_COLUMN.width })) };
}
