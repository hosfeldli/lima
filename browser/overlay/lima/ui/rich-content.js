import { pageStorage } from "./page-prefs.sys.mjs";
import { calculate, convertUnits, dateMath } from "./calculator.sys.mjs";
import { liveKey, liveRows, liveSpec, liveTitle } from "./live-data.sys.mjs";
import { CalcGraph } from "./calc-graph.sys.mjs";
export function markdownCells(line) {
  const row = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < row.length; i++) {
    const char = row[i];
    if (char === "\\" && row[i + 1] === "|") { cell += "|"; i++; continue; }
    if (char === "`") quoted = !quoted;
    if (char === "|" && !quoted) { cells.push(cell.trim()); cell = ""; }
    else cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

export function markdownTableAt(lines, index) {
  if (index + 1 >= lines.length || !lines[index].includes("|")) return null;
  const headers = markdownCells(lines[index]);
  const alignment = markdownCells(lines[index + 1]);
  if (headers.length !== alignment.length || !alignment.every(cell => /^:?-{2,}:?$/.test(cell))) return null;
  return { headers, alignment: alignment.map(cell => cell.endsWith(":") ? (cell.startsWith(":") ? "center" : "right") : "left"),
    widths: tableWidths(alignment) };
}

/* Column widths you set by dragging are kept in the rule row: each column's
 * dashes are its share of the table, and Lima writes them so they add up to
 * exactly 100. Any other rule row (what people type) leaves widths automatic. */
export const TABLE_WIDTH = 7;
export function tableWidths(rules) {
  const dashes = rules.map(cell => (cell.match(/-/g) ?? []).length);
  if (dashes.length < 2 || dashes.reduce((sum, count) => sum + count, 0) !== 100) return null;
  return dashes.map(count => count * TABLE_WIDTH);
}

/** The rule row's dash counts for these widths (null = automatic). */
export function widthDashes(widths) {
  if (!widths.some(Boolean)) return null;
  const known = widths.filter(Boolean);
  const fallback = known.reduce((sum, width) => sum + width, 0) / known.length;
  const filled = widths.map(width => width || fallback);
  const total = filled.reduce((sum, width) => sum + width, 0);
  const shares = filled.map(width => Math.max(3, Math.round(width / total * 100)));
  // Rounding: the widest column takes up the difference so the sum is 100.
  const widest = shares.indexOf(Math.max(...shares));
  shares[widest] += 100 - shares.reduce((sum, share) => sum + share, 0);
  return shares.every(share => share >= 3) ? shares : null;
}

export function artifactFromBlock(kind, source, el) {
  if (!["chart", "checklist", "quiz", "details", "map", "calculator", "when", "recipe", "form", "color", "timeline", "diagram", "document", "compare", "toc", "lima"].includes(kind) || source.length > 60000) return null;
  let spec;
  try { spec = JSON.parse(source); } catch { return null; }
  if (!spec || typeof spec !== "object") return null;
  const title = typeof spec.title === "string" ? spec.title.slice(0, 120) : "";
  const article = el("figure", { class: "rich-artifact", contenteditable: "false", "data-artifact": kind, "data-artifact-source": source });
  if (title) article.append(el("figcaption", { text: title }));
  if (kind === "lima") {
    // Lima data (open tabs, a search, history for a site): read-only, and
    // fetched only when you press Refresh.
    const parts = limaData(spec, el);
    if (!parts) return null;
    article.classList.add("has-actions", "live-data");
    if (!title) article.append(el("figcaption", { text: liveTitle(spec) }));
    article.append(...parts);
  } else if (kind === "toc") {
    // Table of contents: the note's headings, kept current as you write.
    const list = el("ol", { class: "note-toc" });
    article.classList.add("toc-block");
    if (!title) article.append(el("figcaption", { text: "Contents" }));
    article.append(list);
    const depth = Math.max(1, Math.min(6, Number.isInteger(spec.depth) ? spec.depth : 3));
    let painted = null;
    article.limaCompute = () => {
      const root = article.closest(".page-body, .notes-help-body") ?? article.parentElement;
      const headings = root ? [...root.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter(heading =>
        !heading.closest(".rich-artifact") && Number(heading.tagName[1]) <= depth && heading.textContent.trim()) : [];
      const key = headings.map(heading => heading.tagName + heading.textContent).join("\n");
      if (key === painted) return;
      painted = key;
      const top = Math.min(...headings.map(heading => Number(heading.tagName[1])));
      list.replaceChildren(...headings.map(heading => el("li", { style: { marginInlineStart: `${(Number(heading.tagName[1]) - top) * 16}px` } },
        el("a", { href: "#", text: heading.textContent.trim(), onclick: event => {
          event.preventDefault();
          heading.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        } }))));
      if (!headings.length) list.append(el("li", { class: "muted", text: "Headings you add appear here." }));
    };
    queueMicrotask(() => article.limaCompute());
  } else if (kind === "calculator") {
    const node = calculator(spec, el);
    if (!node) return null;
    article.classList.add("has-actions");
    article.append(el("div", { class: "artifact-actions", role: "toolbar", "aria-label": "Calculator" }, node.limaCopy,
      el("button", { type: "button", class: "ghost artifact-edit", onclick: () => editCalculator(article, spec, el) }, "Edit")), node);
  } else if (kind === "map") {
    const map = offlineMap(spec, title, el);
    if (!map) return null;
    article.append(map);
  } else if (["form", "color", "timeline", "diagram", "document", "compare"].includes(kind)) {
    const node = interactiveComponent(kind, spec, el, article);
    if (!node) return null;
    article.append(node);
  } else if (kind === "recipe") {
    const node = renderers.recipe?.(article, spec, el);
    if (!node) return null;
    article.classList.add("recipe-block");
    article.append(node);
  } else if (kind === "when") {
    // A section that shows only while its condition holds ({"when": "vegan"}).
    const condition = typeof spec.when === "string" ? spec.when.slice(0, 200) : "";
    const body = typeof spec.markdown === "string" ? spec.markdown.slice(0, 12000) : "";
    if (!condition) return null;
    article.classList.add("when-section", "has-actions");
    const content = el("div", { class: "when-content" });
    const label = el("span", { class: "when-label", text: `Shown when ${condition}` });
    content.append(renderers.markdown ? renderers.markdown(body) : el("p", { text: body }));
    article.append(el("div", { class: "artifact-actions", role: "toolbar", "aria-label": "Conditional section" }, label,
      el("button", { type: "button", class: "ghost artifact-edit", onclick: () => editWhen(article, spec, el) }, "Edit")), content);
    article.limaCompute = scope => {
      let shown = false, problem = "";
      try { shown = !!evaluateFormula(condition, scope); } catch (error) { problem = error.message; }
      content.hidden = !shown;
      article.toggleAttribute("data-hidden-section", !shown);
      label.textContent = problem ? `Can't check “${condition}”: ${problem}` : shown ? `Shown because ${condition}` : `Hidden until ${condition}`;
    };
  } else if (kind === "chart") {
    // Values can be numbers or formulas over the note ({"label": "Food", "formula": "guests * 12"}).
    const rows = Array.isArray(spec.values) ? spec.values.slice(0, 50).filter(row => typeof row?.label === "string" &&
      ((Number.isFinite(row.value) && Math.abs(row.value) < 1e100) || (typeof row.formula === "string" && row.formula.length <= 300))) : [];
    if (!rows.length) return null;
    const values = rows.map(row => ({ label: row.label, value: Number.isFinite(row.value) ? row.value : 0 }));
    const draw = rows => spec.type === "line" ? lineChart(rows, title) : spec.type === "pie" ? pieChart(rows, title, el) : barChart(rows, el);
    let chart = draw(values);
    article.append(chart);
    if (rows.some(row => typeof row.formula === "string")) {
      // A value that can't be computed says why, in words, under the chart.
      const problems = el("p", { class: "artifact-error chart-problems", role: "status", hidden: true });
      article.append(problems);
      article.limaCompute = scope => {
        const reasons = [];
        const next = rows.map(row => {
          if (typeof row.formula !== "string") return { label: row.label, value: row.value };
          try { return { label: row.label, value: evaluateFormula(row.formula, scope) }; }
          catch (error) { reasons.push(`${row.label}: ${error.message} in “${row.formula}”`); return { label: row.label, value: 0, error: error.message }; }
        });
        const fresh = draw(next);
        chart.replaceWith(fresh);
        chart = fresh;
        problems.textContent = reasons.join(". ");
        problems.hidden = !reasons.length;
      };
    }
    const entries = el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Label"), el("th", {}, "Value"))),
      el("tbody", {}, values.map(row => el("tr", {}, el("td", { text: row.label }), el("td", { text: String(row.value) })))));
    article.append(el("details", {}, el("summary", {}, "View chart data"), entries));
  } else if (kind === "checklist") {
    const items = stringItems(spec.items);
    if (!items.length) return null;
    article.append(el("ul", { class: "interactive-checklist" }, items.map(item =>
      el("li", {}, el("label", {}, el("input", { type: "checkbox" }), " ", item)))));
  } else if (kind === "quiz") {
    const options = stringItems(spec.options);
    if (!options.length || !Number.isInteger(spec.correct) || spec.correct < 0 || spec.correct >= options.length) return null;
    const result = el("p", { role: "status" });
    article.append(el("div", { class: "quiz-options" }, options.map((option, index) =>
      el("button", { class: "ghost", onclick: () => {
        result.textContent = index === spec.correct ? "Correct" : "Try again";
      } }, option))), result);
  } else {
    const detail = typeof spec.text === "string" ? spec.text.slice(0, 6000) : "";
    if (!detail) return null;
    article.append(el("details", {}, el("summary", {}, "Show details"), el("p", { text: detail })));
  }
  if (kind !== "quiz") addArtifactMenu(article, kind, el);
  return article;
}

export const ARTIFACT_ACTIONS = [["copy", "Copy"], ["save", "Save to note"], ["duplicate", "Duplicate"], ["export", "Export"]];

/** The block's current state as its JSON (a calculator keeps your inputs). */
export function artifactSnapshot(article) {
  const live = article.querySelector(".calculator")?.limaSnapshot?.();
  if (live) return live;
  try { return JSON.parse(article.dataset.artifactSource ?? "{}"); } catch { return {}; }
}

/* Copy, Save to note, Duplicate, Export, from a small
 * menu on the block or its context menu. The page (lib.js) carries them out
 * through a "lima-artifact" event, so this module needs no bridge. */
function addArtifactMenu(article, kind, el) {
  let bar = article.querySelector(":scope > .artifact-actions");
  if (!bar) {
    bar = el("div", { class: "artifact-actions", role: "toolbar", "aria-label": "Block actions" });
    article.classList.add("has-actions");
    const caption = article.querySelector(":scope > figcaption");
    if (caption) caption.after(bar); else article.prepend(bar);
  }
  const list = el("div", { class: "artifact-menu", role: "menu", hidden: true });
  const close = () => { list.hidden = true; toggle.setAttribute("aria-expanded", "false"); };
  const run = action => {
    close();
    article.dispatchEvent(new CustomEvent("lima-artifact", { bubbles: true, detail: { action, kind, spec: artifactSnapshot(article),
      text: article.querySelector(".result-copy") ? null : article.textContent.trim().slice(0, 4000) } }));
  };
  for (const [action, label] of ARTIFACT_ACTIONS) {
    list.append(el("button", { type: "button", role: "menuitem", class: "artifact-menu-item", onclick: () => run(action) }, label));
  }
  const toggle = el("button", { type: "button", class: "ghost artifact-more", "aria-label": "More actions", "aria-haspopup": "menu", "aria-expanded": "false", title: "More actions",
    onclick: () => { list.hidden = !list.hidden; toggle.setAttribute("aria-expanded", String(!list.hidden)); if (!list.hidden) list.firstChild?.focus(); } }, "⋯");
  list.addEventListener("keydown", event => {
    const items = [...list.children];
    const index = items.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); close(); toggle.focus(); }
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); items[(index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus(); }
    event.stopPropagation();
  });
  list.addEventListener("focusout", event => { if (!list.contains(event.relatedTarget) && event.relatedTarget !== toggle) close(); });
  article.addEventListener("contextmenu", event => {
    if (event.target.closest("input, textarea, select")) return;
    event.preventDefault();
    list.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    list.firstChild?.focus();
  });
  bar.append(toggle, list);
}

/* Interactive blocks for notes: a form that gathers
 * your choices, a color picker, a timeline, a diagram, a document preview
 * and an image comparison. Each is drawn by Lima from plain data; they use declarative data. */
function interactiveComponent(kind, spec, el, article) {
  const text = value => typeof value === "string" ? value.slice(0, 2000) : "";
  if (kind === "form") {
    const fields = (Array.isArray(spec.fields) ? spec.fields : []).slice(0, 20).filter(field => typeof field?.label === "string");
    if (!fields.length) return null;
    const inputs = fields.map(field => {
      const options = Array.isArray(field.options) ? field.options.slice(0, 20).map(String) : [];
      const input = field.type === "choice" && options.length ? el("select", {}, options.map(option => el("option", { value: option, text: option })))
        : field.type === "toggle" ? el("input", { type: "checkbox" })
        : el("input", { type: ["number", "date", "email"].includes(field.type) ? field.type : "text", placeholder: text(field.placeholder) });
      if (field.value !== undefined && input.type !== "checkbox") input.value = String(field.value);
      if (field.type === "toggle") input.checked = !!field.value;
      return { field, input };
    });
    const form = el("form", { class: "ai-form", onsubmit: event => {
      event.preventDefault();
      article.dataset.artifactSource = JSON.stringify({ ...spec, fields: inputs.map(({ field, input }) => ({ ...field, value: input.type === "checkbox" ? input.checked : input.value })) });
      article.dispatchEvent(new Event("input", { bubbles: true }));
    } }, inputs.map(({ field, input }) => el("label", { class: "calc-edit-field" }, field.label, input)),
      el("div", { class: "calc-edit-actions" }, el("button", { type: "submit", class: "primary" }, "Save answers")));
    return form;
  }
  if (kind === "color") {
    const valid = value => /^#[0-9a-f]{6}$/i.test(value ?? "") ? value : "#6586a6";
    const picker = el("input", { type: "color", value: valid(spec.value), "aria-label": text(spec.label) || "Color" });
    const values = el("div", { class: "ai-color-values" });
    const paint = () => {
      const hex = picker.value;
      const [r, g, b] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
      values.replaceChildren(...[["HEX", hex.toUpperCase()], ["RGB", `rgb(${r}, ${g}, ${b})`]].map(([label, value]) =>
        el("button", { type: "button", class: "ghost", title: `Copy ${value}`, onclick: () => navigator.clipboard?.writeText(value) }, `${label} ${value}`)));
      article.dataset.artifactSource = JSON.stringify({ ...spec, value: hex });
    };
    picker.addEventListener("input", paint);
    paint();
    const swatches = (Array.isArray(spec.palette) ? spec.palette : []).slice(0, 12).filter(value => /^#[0-9a-f]{6}$/i.test(value));
    return el("div", { class: "ai-color" }, picker, values,
      swatches.length ? el("div", { class: "ai-color-palette" }, swatches.map(value => el("button", { type: "button", class: "ai-swatch", title: value, style: { background: value },
        onclick: () => { picker.value = value; paint(); } }))) : null);
  }
  if (kind === "timeline") {
    const items = (Array.isArray(spec.items) ? spec.items : []).slice(0, 40).filter(item => typeof item?.title === "string");
    if (!items.length) return null;
    return el("ol", { class: "ai-timeline" }, items.map(item => el("li", { "data-done": item.done ? "" : null },
      el("span", { class: "ai-timeline-date", text: text(item.date) }), el("strong", { text: item.title.slice(0, 200) }), item.detail ? el("p", { text: text(item.detail) }) : null)));
  }
  if (kind === "diagram") {
    // "A -> B -> C" lines, laid out in columns by depth.
    const edges = [];
    const order = [];
    for (const line of text(spec.flow).split("\n")) {
      const nodes = line.split("->").map(part => part.trim()).filter(Boolean).slice(0, 8);
      for (const node of nodes) if (!order.includes(node) && order.length < 30) order.push(node);
      for (let i = 1; i < nodes.length; i++) edges.push([nodes[i - 1], nodes[i]]);
    }
    if (!order.length) return null;
    const depth = new Map(order.map(node => [node, 0]));
    for (let pass = 0; pass < order.length; pass++) for (const [a, b] of edges) if (depth.get(b) <= depth.get(a) && a !== b) depth.set(b, Math.min(order.length, depth.get(a) + 1));
    const rows = new Map();
    const place = new Map(order.map(node => { const column = depth.get(node); const row = rows.get(column) ?? 0; rows.set(column, row + 1); return [node, { x: column * 170, y: row * 64 }]; }));
    const width = Math.max(...[...place.values()].map(point => point.x)) + 150, height = Math.max(...[...place.values()].map(point => point.y)) + 44;
    const NS = "http://www.w3.org/2000/svg";
    const make = (name, attributes) => { const node = document.createElementNS(NS, name); for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value); return node; };
    const svgNode = make("svg", { viewBox: `0 0 ${width} ${height}`, class: "ai-diagram", role: "img", "aria-label": order.join(", ") });
    for (const [a, b] of edges) {
      const from = place.get(a), to = place.get(b);
      svgNode.append(make("path", { d: `M${from.x + 140},${from.y + 20} C${from.x + 155},${from.y + 20} ${to.x - 15},${to.y + 20} ${to.x},${to.y + 20}`, class: "ai-diagram-edge" }));
    }
    for (const node of order) {
      const at = place.get(node);
      const group = make("g", {});
      group.append(make("rect", { x: at.x, y: at.y, width: 140, height: 40, rx: 10, class: "ai-diagram-node" }));
      const label = make("text", { x: at.x + 70, y: at.y + 25, "text-anchor": "middle", class: "ai-diagram-label" });
      label.textContent = node.length > 20 ? `${node.slice(0, 19)}…` : node;
      group.append(label);
      svgNode.append(group);
    }
    return el("div", { class: "ai-diagram-wrap" }, svgNode);
  }
  if (kind === "document") {
    const body = text(spec.markdown || spec.text);
    if (!body) return null;
    return el("div", { class: "ai-document" }, renderers.markdown ? renderers.markdown(spec.markdown ? String(spec.markdown).slice(0, 40000) : body) : el("p", { text: body }));
  }
  if (kind === "compare") {
    // Two images (Lima attachments or data: images) with a slider between them.
    const source = value => typeof value === "string" && (/^data:image\/(png|jpeg|webp|gif);base64,/.test(value) || /^lima-attachment:[\w-]+$/.test(value)) ? value : null;
    const [left, right] = [source(spec.before), source(spec.after)];
    if (!left || !right) return null;
    const image = (src, alt) => {
      const img = el("img", { alt });
      if (src.startsWith("lima-attachment:")) renderers.attachment?.(src.slice(16)).then(url => { img.src = url; }).catch(() => {}); else img.src = src;
      return img;
    };
    const top = el("div", { class: "ai-compare-top" }, image(right, text(spec.afterLabel) || "After"));
    const slider = el("input", { type: "range", min: "0", max: "100", value: "50", "aria-label": "Compare", oninput: () => top.style.clipPath = `inset(0 0 0 ${slider.value}%)` });
    top.style.clipPath = "inset(0 0 0 50%)";
    return el("div", { class: "ai-compare" }, el("div", { class: "ai-compare-stage" }, image(left, text(spec.beforeLabel) || "Before"), top), slider,
      el("div", { class: "ai-compare-labels" }, el("span", { text: text(spec.beforeLabel) || "Before" }), el("span", { text: text(spec.afterLabel) || "After" })));
  }
  return null;
}

/** Renderers set by lib.js (which imports this module). */
export const renderers = { markdown: null, attachment: null, live: null, recipe: null, limaData: null };

/** A Lima data block's toolbar and rows. What it showed last is kept on this
 * Mac (never in the note), and nothing updates until you press Refresh. */
function limaData(spec, el) {
  const checked = liveSpec(spec);
  if (!checked) return null;
  const key = liveKey(checked);
  const list = el("ul", { class: "live-data-rows" });
  const stamp = el("span", { class: "muted live-data-when", role: "status" });
  const when = iso => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleString([], { dateStyle: "short", timeStyle: "short" });
  };
  const paint = saved => {
    if (!saved) {
      list.replaceChildren(el("li", { class: "muted", text: "Press Refresh to show this. It changes only when you do." }));
      stamp.textContent = "Not loaded yet";
      return;
    }
    const rows = liveRows(checked, saved.data);
    list.replaceChildren(...(rows.length ? rows.map(row => el("li", {},
      row.url ? el("a", { href: row.url, text: row.title, target: "_blank", rel: "noopener noreferrer" }) : el("span", { text: row.title }),
      row.detail ? el("span", { class: "muted", text: ` · ${row.detail}` }) : null,
      row.at ? el("span", { class: "muted", text: ` · ${when(row.at)}` }) : null))
      : [el("li", { class: "muted", text: saved.summary || "Nothing to show." })]));
    stamp.textContent = `Updated ${when(saved.at)}`;
  };
  let saved = null;
  try { saved = JSON.parse(pageStorage.getItem(key) ?? "null"); } catch {}
  paint(saved);
  const refresh = el("button", { type: "button", class: "ghost live-data-refresh", onclick: async event => {
    event.preventDefault();
    event.stopPropagation();
    refresh.disabled = true;
    stamp.textContent = "Refreshing…";
    try {
      if (!renderers.limaData) throw new Error("Lima data refreshes in Notes");
      const result = await renderers.limaData(checked);
      saved = { at: new Date().toISOString(), data: result?.data ?? null, summary: result?.summary ?? "" };
      try { pageStorage.setItem(key, JSON.stringify(saved)); } catch {}
      paint(saved);
    } catch (error) { stamp.textContent = `Couldn't refresh: ${error?.message ?? error}`; }
    refresh.disabled = false;
  } }, "Refresh");
  return [el("div", { class: "artifact-actions", role: "toolbar", "aria-label": "Lima data" }, stamp, refresh), list];
}

function editWhen(article, spec, el) {
  const original = [...article.childNodes];
  const condition = el("input", { type: "text", value: spec.when ?? "", placeholder: "vegan, guests > 6", autocomplete: "off", spellcheck: "false" });
  const body = el("textarea", { rows: "5", placeholder: "What to show (Markdown)" });
  body.value = spec.markdown ?? "";
  const error = el("p", { class: "artifact-error", role: "alert", hidden: true });
  const cancel = () => article.replaceChildren(...original);
  const save = () => {
    const when = condition.value.trim();
    if (!when) { error.textContent = "Write a condition, such as vegan or guests > 6."; error.hidden = false; return; }
    const fresh = artifactFromBlock("when", JSON.stringify({ ...spec, when, markdown: body.value }), el);
    if (!fresh) { error.textContent = "That condition can't be used."; error.hidden = false; return; }
    fresh.limaLive = true;
    article.replaceWith(fresh);
    fresh.dispatchEvent(new Event("input", { bubbles: true }));
    fresh.dispatchEvent(new CustomEvent("lima-recalc", { bubbles: true }));
  };
  const form = el("form", { class: "calc-edit", onsubmit: event => { event.preventDefault(); save(); } },
    el("label", { class: "calc-edit-field" }, "Show when", condition), el("label", { class: "calc-edit-field" }, "Content", body), error,
    el("div", { class: "calc-edit-actions" }, el("button", { type: "button", class: "ghost", onclick: cancel }, "Cancel"), el("button", { type: "submit", class: "primary" }, "Save")));
  form.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); cancel(); } event.stopPropagation(); });
  article.replaceChildren(form);
  condition.focus();
}

function editCalculator(article, spec, el) {
  const original = [...article.childNodes];
  const field = (label, value, type = "text") => {
    const input = Array.isArray(type)
      ? el("select", {}, type.map(option => el("option", { value: option, selected: option === (value || type[0]), text: option[0].toUpperCase() + option.slice(1) })))
      : el("input", { type, value: String(value ?? ""), ...(type === "number" ? { step: "any" } : {}) });
    return { input, label: el("label", { class: "calc-edit-field" }, label, input) };
  };
  const title = field("Title", spec.title), note = field("Note", spec.note);
  const inputs = [], rows = [];
  const fields = {
    input: [["Label", "label"], ["Variable", "id"], ["Kind", "type", ["number", "slider", "toggle"]], ["Starting value", "value", "number"], ["Unit", "unit"],
      ["Minimum", "min", "number"], ["Maximum", "max", "number"], ["Step", "step", "number"]],
    row: [["Label", "label"], ["Formula", "value"], ["Result variable", "id"], ["Unit", "unit"], ["Decimals", "decimals", "number"]],
  };
  const error = el("p", { class: "artifact-error", role: "alert", hidden: true });
  const group = (kind, name, entries, values, maximum) => {
    const list = el("div", { class: "calc-edit-list" });
    const add = el("button", { type: "button", class: "ghost", onclick: () => append({}) }, `Add ${kind}`);
    function append(value) {
      const controls = fields[kind].map(([label, key, type]) => ({ key, type, ...field(label, value[key] ?? (key === "value" ? value.formula : ""), type) }));
      const entry = { value, controls };
      const remove = el("button", { type: "button", class: "ghost", "aria-label": `Remove ${kind}`, onclick: () => {
        values.splice(values.indexOf(entry), 1);
        row.remove();
        add.disabled = false;
        add.focus();
      } }, "Remove");
      const row = el("div", { class: "calc-edit-row" }, controls.map(control => control.label), remove);
      values.push(entry);
      list.append(row);
      add.disabled = values.length >= maximum;
      return controls[0].input;
    }
    entries.slice(0, maximum).forEach(append);
    add.addEventListener("click", () => values.at(-1)?.controls[0].input.focus());
    return el("fieldset", {}, el("legend", { text: name }), list, add);
  };
  const read = ({ value, controls }) => {
    const entry = { ...value };
    for (const { input, key, type } of controls) {
      const text = input.value.trim();
      if (!text || (key === "type" && text === "number")) delete entry[key];
      else entry[key] = type === "number" ? Number(text) : text;
    }
    return entry;
  };
  const save = () => {
    const next = { ...spec, title: title.input.value, note: note.input.value, inputs: inputs.map(read), rows: rows.map(read) };
    const seen = new Set();
    const ids = [...next.inputs.map(input => input.id), ...next.rows.map(row => row.id).filter(Boolean)];
    const invalidIDs = ids.some(id => {
      if (!CALC_ID.test(id ?? "") || seen.has(id)) return true;
      seen.add(id);
      return false;
    });
    const incomplete = !next.inputs.length || !next.rows.length ||
      next.inputs.some(input => !input.label || !Number.isFinite(input.value) ||
        (input.min ?? -Infinity) > (input.max ?? Infinity) || (input.step !== undefined && input.step <= 0)) ||
      next.rows.some(row => !row.label || !row.value || (row.decimals !== undefined &&
        (!Number.isInteger(row.decimals) || row.decimals < 0 || row.decimals > 6)));
    const fresh = !invalidIDs && !incomplete && artifactFromBlock("calculator", JSON.stringify(next), el);
    if (!fresh) {
      error.hidden = false;
      error.textContent = "Enter a label and starting value for each input, a label and formula for each result, and use unique variable names.";
      return;
    }
    article.replaceWith(fresh);
    fresh.limaLive = true;
    fresh.dispatchEvent(new Event("input", { bubbles: true }));
  };
  article.replaceChildren(el("div", { class: "calc-editor" }, title.label,
    group("input", "Inputs", spec.inputs, inputs, 8), group("row", "Results", spec.rows, rows, 60), note.label, error,
    el("div", { class: "row" },
      el("button", { type: "button", class: "primary", onclick: save }, "Save"),
      el("button", { type: "button", class: "ghost", onclick: () => article.replaceChildren(...original) }, "Cancel"))));
  title.input.focus();
}

function copyResult(el, label, text) {
  return el("button", { type: "button", class: "ghost result-copy", "aria-label": label, title: label,
    onmousedown: event => event.preventDefault(),
    onclick: async event => {
      const button = event.currentTarget;
      const value = text();
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        button.textContent = "Copied";
      } catch {
        button.textContent = "Copy failed";
      }
      setTimeout(() => { button.textContent = "Copy"; }, 1400);
    } }, "Copy");
}

function stringItems(items) {
  return Array.isArray(items) ? items.slice(0, 30).map(item => typeof item === "string" ? item.slice(0, 600) : "").filter(Boolean) : [];
}

function barChart(values, el) {
  const scale = Math.max(1, ...values.map(row => Math.abs(row.value)));
  return el("div", { class: "bar-chart" }, values.map(row => el("div", {},
    el("span", { text: row.label, title: row.label }),
    el("span", { class: "chart-bars", "aria-hidden": "true", "data-negative": row.value < 0 ? "true" : "false" },
      el("i", { style: { width: (Math.abs(row.value) / scale * 50) + "%" } })),
    el("strong", { text: row.error ? "?" : String(row.value), title: row.error ?? null }))));
}

/** A pie of the positive values, each slice in a palette colour with its
 * share in the legend. */
function pieChart(values, title, el) {
  const SVG = "http://www.w3.org/2000/svg";
  const slices = values.filter(row => row.value > 0);
  const total = slices.reduce((sum, row) => sum + row.value, 0);
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 160 160");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", title || "Pie chart");
  svg.classList.add("pie-chart");
  let angle = -Math.PI / 2;
  slices.forEach((row, index) => {
    const share = row.value / total;
    const end = angle + share * Math.PI * 2;
    const path = document.createElementNS(SVG, share >= 0.9999 ? "circle" : "path");
    if (share >= 0.9999) { path.setAttribute("cx", 80); path.setAttribute("cy", 80); path.setAttribute("r", 72); }
    else {
      const [x1, y1, x2, y2] = [80 + 72 * Math.cos(angle), 80 + 72 * Math.sin(angle), 80 + 72 * Math.cos(end), 80 + 72 * Math.sin(end)];
      path.setAttribute("d", `M80,80 L${x1},${y1} A72,72 0 ${share > 0.5 ? 1 : 0} 1 ${x2},${y2} z`);
    }
    path.setAttribute("class", `pie-slice pie-${index % 8}`);
    const label = document.createElementNS(SVG, "title");
    label.textContent = `${row.label} · ${row.value} (${Math.round(share * 100)}%)`;
    path.append(label);
    svg.append(path);
    angle = end;
  });
  return el("div", { class: "pie-wrap" }, svg, el("ul", { class: "pie-legend" }, slices.map((row, index) =>
    el("li", {}, el("i", { class: `pie-${index % 8}` }), el("span", { text: row.label }), el("strong", { text: `${Math.round(row.value / total * 100)}%` })))));
}

function lineChart(values, title) {
  const SVG = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 560 160");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", title || "Line chart");
  const floor = Math.min(...values.map(row => row.value));
  const span = Math.max(1, Math.max(...values.map(row => row.value)) - floor);
  const points = values.map((row, index) => [
    values.length === 1 ? 280 : (16 + 528 * index / (values.length - 1)),
    144 - 128 * ((row.value - floor) / span),
  ]);
  const line = document.createElementNS(SVG, "polyline");
  line.setAttribute("points", points.map(point => point.join(",")).join(" "));
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "currentColor");
  line.setAttribute("stroke-width", "2.5");
  svg.append(line);
  points.forEach(([x, y], index) => {
    const dot = document.createElementNS(SVG, "circle");
    dot.setAttribute("cx", x); dot.setAttribute("cy", y); dot.setAttribute("r", 4); dot.setAttribute("fill", "currentColor");
    const label = document.createElementNS(SVG, "title");
    label.textContent = values[index].label + " · " + values[index].value;
    dot.append(label);
    svg.append(dot);
  });
  return svg;
}

function offlineMap(spec, title, el) {
  const W = 720, H = 360;
  const project = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) &&
    Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [(lon + 180) * 2, (90 - lat) * 2] : null;
  const markers = (Array.isArray(spec.markers) ? spec.markers.slice(0, 100) : []).flatMap(marker => {
    const point = project(marker?.latitude, marker?.longitude);
    return point ? [{ point, label: typeof marker.label === "string" ? marker.label.slice(0, 100) : "Location" }] : [];
  });
  const routes = (Array.isArray(spec.routes) ? spec.routes.slice(0, 25) : []).flatMap(route => {
    const points = Array.isArray(route?.points) && route.points.slice(0, 1500).map(point =>
      Array.isArray(point) && project(...point.slice(0, 2)));
    return points?.length >= 2 && points.every(Boolean)
      ? [{ points, label: typeof route.label === "string" ? route.label.slice(0, 100) : "Route",
        minutes: Number.isFinite(route.durationMinutes) && route.durationMinutes > 0 ? Math.round(route.durationMinutes) : null,
        mode: typeof route.mode === "string" ? route.mode.slice(0, 30) : null }] : [];
  });
  if (!markers.length && !routes.length) return null;
  const svg = (name, attributes) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  const canvas = svg("svg", { class: "offline-map-canvas", role: "group", "aria-label": title || "Map showing locations and routes" });
  const image = svg("image", { href: "resource://lima-ui/marks/offline-map.svg", width: W, height: H });
  canvas.append(image);
  for (const { points, label } of routes) {
    const path = svg("path", { class: "offline-map-route", "vector-effect": "non-scaling-stroke" });
    const segments = [];
    for (let i = 1; i < points.length; i++) {
      const [x, y] = points[i - 1];
      let [nextX, nextY] = points[i];
      if (Math.abs(nextX - x) <= W / 2) {
        segments.push(`M${x},${y}L${nextX},${nextY}`);
      } else {
        const edge = nextX < x ? W : 0;
        const shift = nextX < x ? W : -W;
        nextX += shift;
        const edgeY = y + (nextY - y) * (edge - x) / (nextX - x || 1);
        segments.push(`M${x},${y}L${edge},${edgeY}M${edge - shift},${edgeY}L${nextX - shift},${nextY}`);
      }
    }
    path.setAttribute("d", segments.join(" "));
    const hint = svg("title", {});
    hint.textContent = label;
    path.append(hint);
    canvas.append(path);
  }
  const selectedLocation = el("p", { class: "offline-map-selection", hidden: true, role: "status" });
  let selectedPin;
  function selectPin(pin, label) {
    selectedPin?.removeAttribute("data-selected");
    selectedPin = pin;
    pin.setAttribute("data-selected", "");
    selectedLocation.textContent = label;
    selectedLocation.hidden = false;
  }
  const pins = markers.map(({ point: [x, y], label }) => {
    const pin = svg("circle", { cx: x, cy: y, class: "offline-map-pin", "vector-effect": "non-scaling-stroke",
      role: "button", tabindex: "0", "aria-label": label });
    pin.addEventListener("click", () => selectPin(pin, label));
    pin.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      selectPin(pin, label);
    });
    const hint = svg("title", {});
    hint.textContent = label;
    pin.append(hint);
    canvas.append(pin);
    return pin;
  });

  const points = [...markers.map(marker => marker.point), ...routes.flatMap(route => route.points)];
  let box;
  function update(x, y, scale) {
    const width = W * Math.max(.008, Math.min(1, scale)), height = width / 2;
    box = {
      x: Math.max(0, Math.min(W - width, x - width / 2)),
      y: Math.max(0, Math.min(H - height, y - height / 2)),
      width, height,
    };
    canvas.setAttribute("viewBox", `${box.x} ${box.y} ${width} ${height}`);
    for (const pin of pins) pin.setAttribute("r", width / 160);
  }
  function fit() {
    const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
    update((left + right) / 2, (top + bottom) / 2, Math.max(.025, (right - left) / 590, (bottom - top) / 295));
  }
  function zoom(by) { update(box.x + box.width / 2, box.y + box.height / 2, box.width * by / W); }
  let drag;
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.target.closest(".offline-map-pin")) return;
    drag = { x: event.clientX, y: event.clientY, start: box, ratio: box.width / canvas.getBoundingClientRect().width };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", event => {
    if (!drag) return;
    const { start, x, y, ratio } = drag;
    update(start.x + start.width / 2 - (event.clientX - x) * ratio,
      start.y + start.height / 2 - (event.clientY - y) * ratio, start.width / W);
  });
  canvas.addEventListener("lostpointercapture", () => { drag = undefined; });
  fit();
  const button = (label, name, onclick) => el("button", { class: "ghost", "aria-label": name, onclick }, label);
  const estimates = routes.filter(route => route.minutes != null);
  return el("div", { class: "offline-map" }, canvas, selectedLocation,
    estimates.length ? el("ul", { class: "offline-map-estimates", "aria-label": "Travel time estimates" },
      estimates.map(route => el("li", {}, el("strong", { text: route.label }),
        ` · about ${route.minutes} min${route.mode ? ` (${route.mode})` : ""}`))) : null,
    el("div", { class: "offline-map-controls row" },
      button("−", "Zoom out", () => zoom(1.7)), button("+", "Zoom in", () => zoom(1 / 1.7)),
      button("Fit", "Fit route and locations", fit), button("World", "Show world map", () => update(W / 2, H / 2, 1)),
      el("span", { class: "spacer" }), el("small", { text: "Made with Natural Earth" })),
    markers.length ? el("details", {}, el("summary", {}, "Locations"),
      el("ul", {}, markers.map(({ point: [x, y], label }, index) => el("li", {},
        button(label, `Center map on ${label}`, () => { update(x, y, .025); selectPin(pins[index], label); }))))) : null);
}

/* Calculators: inputs and rows computed from them, such as a recipe whose
 * ingredients scale with the servings you enter. Formulas are read by a
 * small parser (no script runs). They can use numbers, the names of values
 * in the note, + - * / % ^, comparisons (< <= > >= == !=, giving 1 or 0),
 * and/or/not, parentheses, the constants pi, yes and no, and the functions
 * in CALC_FUNCTIONS. */
export const CALC_FUNCTIONS = {
  round: (x, digits = 0) => { const f = 10 ** Math.max(0, Math.min(6, Math.trunc(digits))); return Math.round(x * f) / f; },
  ceil: Math.ceil, floor: Math.floor, min: Math.min, max: Math.max, abs: Math.abs, sqrt: Math.sqrt,
  if: (test, then, otherwise = 0) => (test ? then : otherwise),
  sum: (...values) => values.reduce((total, value) => total + value, 0),
  avg: (...values) => values.length ? values.reduce((total, value) => total + value, 0) / values.length : NaN,
  pow: Math.pow, clamp: (x, low, high) => Math.min(Math.max(x, low), high),
  pct: (part, whole) => part / whole * 100, log: Math.log10, ln: Math.log, exp: Math.exp, sign: Math.sign,
  not: x => (x ? 0 : 1),
  // Dates are day numbers (days since 1970-01-01), so `trip - today` is days.
  date: (year, month = 1, day = 1) => Math.round(Date.UTC(year, month - 1, day) / DAY_MS),
  year: d => new Date(d * DAY_MS).getUTCFullYear(), month: d => new Date(d * DAY_MS).getUTCMonth() + 1,
  day: d => new Date(d * DAY_MS).getUTCDate(), weekday: d => ((new Date(d * DAY_MS).getUTCDay() + 6) % 7) + 1,
};
const DAY_MS = 86_400_000;
/** Today as a day number, in the Mac's time zone. */
export const todayNumber = (now = new Date()) => Math.round(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS);
const isoDay = text => { const [y, m, d] = text.split("-").map(Number); const value = Date.UTC(y, m - 1, d); return Number.isFinite(value) && new Date(value).getUTCDate() === d ? Math.round(value / DAY_MS) : null; };
const dayISO = number => new Date(number * DAY_MS).toISOString().slice(0, 10);
const CALC_CONSTANTS = { pi: Math.PI, yes: 1, no: 0, true: 1, false: 0 };
const KEYWORDS = new Set(["and", "or", "as", "in", "step"]);

export function evaluateFormula(source, scope, functions = null) {
  const text = String(source ?? "");
  if (!text.trim()) throw new Error("Empty formula");
  if (text.length > 300) throw new Error("Formula is too long");
  const tokens = [];
  const pattern = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|([A-Za-z_][A-Za-z0-9_]*)|(<=|>=|==|!=|[-+*/%^(),×÷<>]))/y;
  let match;
  while (pattern.lastIndex < text.length && (match = pattern.exec(text))) {
    if (match[1] !== undefined) tokens.push({ number: Number(match[1]) });
    else if (match[2] !== undefined) tokens.push(KEYWORDS.has(match[2]) ? { op: match[2] } : { name: match[2] });
    else tokens.push({ op: match[3] === "×" ? "*" : match[3] === "÷" ? "/" : match[3] });
    if (tokens.length > 200) throw new Error("Formula is too long");
  }
  const rest = text.slice(pattern.lastIndex).trim();
  if (rest) throw new Error(`Can't read “${rest.slice(0, 12)}”`);
  let at = 0;
  const peek = () => tokens[at];
  const take = op => (peek()?.op === op ? (at++, true) : false);
  const expect = op => { if (!take(op)) throw new Error(`Expected “${op}”`); };
  const either = () => {
    let value = both();
    while (take("or")) { const right = both(); value = value || right ? 1 : 0; }
    return value;
  };
  function both() {
    let value = compare();
    while (take("and")) { const right = compare(); value = value && right ? 1 : 0; }
    return value;
  }
  function compare() {
    const left = expression();
    for (const op of ["<=", ">=", "==", "!=", "<", ">"]) {
      if (!take(op)) continue;
      const right = expression();
      const close = Math.abs(left - right) < 1e-9;
      return { "<=": left <= right || close, ">=": left >= right || close, "==": close, "!=": !close, "<": left < right && !close, ">": left > right && !close }[op] ? 1 : 0;
    }
    return left;
  }
  function expression() {
    let value = term();
    for (;;) {
      if (take("+")) value += term();
      else if (take("-")) value -= term();
      else return value;
    }
  }
  function term() {
    let value = unary();
    for (;;) {
      if (take("*")) value *= unary();
      else if (take("/")) value /= unary();
      else if (take("%")) value %= unary();
      else return value;
    }
  }
  // Exponents bind tighter than a leading minus: -2^2 is -4.
  function unary() {
    if (take("-")) return -unary();
    if (take("+")) return unary();
    return power();
  }
  function power() {
    const base = primary();
    return take("^") ? base ** unary() : base;
  }
  function primary() {
    const token = tokens[at++];
    if (!token) throw new Error("The formula ends too soon");
    if (token.number !== undefined) return token.number;
    if (token.op === "(") { const value = either(); expect(")"); return value; }
    if (token.name !== undefined) {
      if (peek()?.op === "(") {
        // A note script's function (=vat(B2)) when the calculator has none by that name.
        const custom = !Object.hasOwn(CALC_FUNCTIONS, token.name) && functions?.has(token.name);
        const fn = Object.hasOwn(CALC_FUNCTIONS, token.name) ? CALC_FUNCTIONS[token.name] : custom ? (...args) => functions.call(token.name, args) : null;
        if (!fn) throw new Error(`No function named “${token.name}”`);
        at++;
        const args = [];
        if (!take(")")) { do args.push(either()); while (take(",")); expect(")"); }
        return fn(...args);
      }
      if (Object.hasOwn(scope, token.name)) return scope[token.name];
      if (Object.hasOwn(CALC_CONSTANTS, token.name)) return CALC_CONSTANTS[token.name];
      if (token.name === "today") return todayNumber();
      throw new Error(`Nothing is named “${token.name}”`);
    }
    throw new Error(`Unexpected “${token.op}”`);
  }
  const value = either();
  if (at !== tokens.length) throw new Error(`Unexpected “${tokens[at].op ?? tokens[at].name ?? tokens[at].number}”`);
  if (!Number.isFinite(value)) throw new Error("The result isn't a number (dividing by zero?)");
  return value;
}

const CALC_ID = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;

/** The calculator's own state from its JSON, or null when it's unusable. */
export function calculatorSpec(spec) {
  const inputs = (Array.isArray(spec.inputs) ? spec.inputs : []).slice(0, 8).filter(input => CALC_ID.test(input?.id ?? "")).map(input => ({
    id: input.id, label: typeof input.label === "string" ? input.label.slice(0, 80) : input.id,
    type: ["slider", "toggle"].includes(input.type) ? input.type : "number",
    value: input.type === "toggle" ? (input.value ? 1 : 0) : Number.isFinite(input.value) ? input.value : 1,
    min: Number.isFinite(input.min) ? input.min : undefined, max: Number.isFinite(input.max) ? input.max : undefined,
    step: Number.isFinite(input.step) && input.step > 0 ? input.step : "any",
    unit: typeof input.unit === "string" ? input.unit.slice(0, 20) : "",
  }));
  const rows = (Array.isArray(spec.rows) ? spec.rows : []).slice(0, 60).filter(row => typeof row?.label === "string").map(row => ({
    id: CALC_ID.test(row.id ?? "") ? row.id : null, label: row.label.slice(0, 120),
    formula: String(row.value ?? row.formula ?? "").slice(0, 300), unit: typeof row.unit === "string" ? row.unit.slice(0, 20) : "",
    decimals: Number.isInteger(row.decimals) ? Math.max(0, Math.min(6, row.decimals)) : 2,
    // Shown only while this formula is true; shown as money, a date, etc.
    when: typeof row.when === "string" ? row.when.slice(0, 200) : "",
    format: typeof row.format === "string" && (FORMAT.test(row.format) || ["date", "progress"].includes(row.format)) ? row.format : "",
  }));
  return inputs.length && rows.length ? { inputs, rows, note: typeof spec.note === "string" ? spec.note.slice(0, 400) : "" } : null;
}

const formatNumber = (value, decimals) => {
  const fixed = Number(value.toFixed(decimals));
  return fixed.toLocaleString(undefined, { maximumFractionDigits: decimals });
};

function calculator(spec, el) {
  const calc = calculatorSpec(spec);
  if (!calc) return null;
  const outputs = calc.rows.map(row => el("output", { class: "calc-value" }));
  const readouts = calc.inputs.map(input => input.type === "slider" ? el("output", { class: "calc-readout", text: String(input.value) }) : null);
  const boxes = calc.inputs.map((input, index) => {
    if (input.type === "toggle") {
      return el("input", { type: "checkbox", role: "switch", class: "calc-toggle", checked: !!input.value, "aria-label": input.label, onchange: () => compute() });
    }
    const slider = input.type === "slider";
    return el("input", { type: slider ? "range" : "number", value: String(input.value), step: String(input.step),
      min: String(input.min ?? (slider ? 0 : "")), max: String(input.max ?? (slider ? 100 : "")),
      "aria-label": input.label, oninput: () => { if (readouts[index]) readouts[index].textContent = boxes[index].value; compute(); } });
  });
  const inputValue = (input, index) => {
    if (input.type === "toggle") return boxes[index].checked ? 1 : 0;
    const value = Number(boxes[index].value);
    return Number.isFinite(value) && boxes[index].value !== "" ? value : input.value;
  };
  // Inputs you change in a reply stay changed after Lima restarts.
  const memory = `lima.artifact.${sourceKey(JSON.stringify(spec))}`;
  const remember = () => { try { if (!node.closest("[contenteditable='true']")) pageStorage.setItem(memory, JSON.stringify(calc.inputs.map(inputValue))); } catch {} };
  function restore() {
    let saved = null;
    try { saved = JSON.parse(pageStorage.getItem(memory) ?? "null"); } catch {}
    if (!Array.isArray(saved) || node.closest("[contenteditable='true']")) return;
    calc.inputs.forEach((input, index) => {
      const value = saved[index];
      if (!Number.isFinite(value)) return;
      if (input.type === "toggle") boxes[index].checked = !!value;
      else { boxes[index].value = String(value); if (readouts[index]) readouts[index].textContent = String(value); }
    });
  }
  function compute() {
    remember();
    // Values defined elsewhere in the note are usable here too.
    const host = node.closest(".md, .page-body");
    const scope = host ? Object.fromEntries(Object.entries(noteScope(host)).filter(([key]) => !calc.inputs.some(input => input.id === key))) : {};
    calc.inputs.forEach((input, index) => { scope[input.id] = inputValue(input, index); });
    calc.rows.forEach((row, index) => {
      try {
        const value = evaluateFormula(row.formula, scope);
        if (row.id) scope[row.id] = value;
        outputs[index].textContent = row.format ? formatValue(value, row.format) : formatNumber(value, row.decimals);
        let shown = true;
        if (row.when) { try { shown = !!evaluateFormula(row.when, scope); } catch { shown = true; } }
        outputs[index].closest("tr")?.toggleAttribute("hidden", !shown);
        outputs[index].removeAttribute("data-error");
        outputs[index].removeAttribute("data-reason");
        outputs[index].removeAttribute("title");
      } catch (error) {
        // The reason shows beside the row (prism.css), and is its title.
        outputs[index].textContent = "—";
        outputs[index].dataset.error = "true";
        outputs[index].dataset.reason = outputs[index].title = `${error.message} in “${row.formula}”`;
      }
    });
    const figure = node.closest("figure[data-artifact]");
    if (figure) {
      figure.limaValues = Object.fromEntries([...calc.inputs.map(input => input.id), ...calc.rows.map(row => row.id).filter(Boolean)]
        .filter(key => Object.hasOwn(scope, key)).map(key => [key, scope[key]]));
    }
    node.dispatchEvent(new CustomEvent("lima-recalc", { bubbles: true }));
  }
  const node = el("div", { class: "calculator" },
    el("div", { class: "calc-inputs" }, calc.inputs.map((input, index) =>
      el("label", { class: "calc-input", "data-type": input.type }, el("span", { text: input.label }), boxes[index], readouts[index],
        input.unit ? el("span", { class: "calc-unit", text: input.unit }) : null))),
    el("table", { class: "calc-rows" }, el("tbody", {}, calc.rows.map((row, index) =>
      el("tr", {}, el("th", { scope: "row", text: row.label }), el("td", {}, outputs[index], row.unit ? el("span", { class: "calc-unit", text: ` ${row.unit}` }) : null))))),
    calc.note ? el("p", { class: "calc-note", text: calc.note }) : null);
  node.limaCopy = copyResult(el, "Copy calculator as text", () => [
      typeof spec.title === "string" ? spec.title : "",
      ...calc.inputs.map((input, index) => `${input.label}: ${input.type === "toggle" ? (inputValue(input, index) ? "yes" : "no") : inputValue(input, index)}${input.unit ? ` ${input.unit}` : ""}`),
      ...calc.rows.map((row, index) => `${row.label}: ${outputs[index].textContent}${row.unit ? ` ${row.unit}` : ""}`),
      calc.note,
    ].filter(Boolean).join("\n"));
  node.limaCompute = compute;
  // The calculator as it stands, for Save to note, Duplicate and Export.
  node.limaSnapshot = () => ({ ...spec, inputs: (spec.inputs ?? []).map(input => {
    const index = calc.inputs.findIndex(entry => entry.id === input?.id);
    return index < 0 ? input : { ...input, value: inputValue(calc.inputs[index], index) };
  }) });
  // Once in a note, read its values (they may be defined below this block).
  queueMicrotask(() => { restore(); compute(); });
  return node;
}

/** A short, stable key for an artifact's source. */
export function sourceKey(text) {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${hash.toString(36)}${text.length.toString(36)}`;
}

/** A starting calculator for the Notes Insert menu. */
export const CALCULATOR_TEMPLATE = JSON.stringify({
  title: "Recipe",
  inputs: [{ id: "servings", label: "Servings", value: 4, min: 1, step: 1 }],
  rows: [
    { label: "Flour", value: "250 * servings / 4", unit: "g" },
    { label: "Milk", value: "300 * servings / 4", unit: "ml" },
    { label: "Eggs", value: "ceil(2 * servings / 4)", decimals: 0 },
  ],
  note: "Written for 4 servings.",
}, null, 2);

/* Note values: light grey blocks that name a number or compute one, so a
 * note works like a small low-code flow. In Markdown:
 *   {{budget := 120}}                         a number you can change
 *   {{guests := 4 in 1..12}}                  a slider (add "step 2" for steps)
 *   {{vegan := yes}}                          a switch (1 when on, 0 when off)
 *   {{size := medium in small=1, medium=1.5, large=2}}   a choice; its value is the number
 *   {{budget / guests}}                       a live result
 *   {{each = budget / guests as $}}           a named result other formulas can use
 * Results take a display format after "as": $ € £ (money), % (percent sign),
 * 0 / 0.0 / 0.00 (decimals), or a short unit such as g or kg, e.g. "as 0.0 kg".
 * Formulas can also use calculator inputs and rows, and facts about the note:
 * tasks and done (its checklist), and for each table column with numbers,
 * <column>_sum, <column>_avg, <column>_min, <column>_max and <column>_count
 * (the column's header in lower case, spaces as _). */
const NAME = "[A-Za-z_][A-Za-z0-9_]{0,39}";
const NUMBER = "-?\\d+(?:\\.\\d+)?";
const FORMAT = /^(?:([$€£%])|(0(?:\.0{1,6})?|int))?\s*([A-Za-zµ°%/²³]{1,12})?$/;
export const TONES = ["red", "amber", "green", "blue", "grey", "bold"];
const CONDITION = /^(red|amber|green|blue|grey|bold)\s+(?:if\s+|when\s+)?(<=|>=|==|!=|<|>)\s*(\S[^|]{0,120})$/;

/** The tone of the first rule that holds for `value` ({{x | red < 0}}), or
 * "" when none does. A rule's right side can use the note's names. */
export function conditionTone(value, rules = [], scope = {}) {
  for (const rule of rules) {
    let limit;
    try { limit = evaluateFormula(rule.formula, scope); } catch { continue; }
    const holds = { "<": value < limit, "<=": value <= limit, ">": value > limit, ">=": value >= limit,
      "==": Math.abs(value - limit) < 1e-9, "!=": Math.abs(value - limit) >= 1e-9 }[rule.op];
    if (holds) return rule.tone;
  }
  return "";
}

/** Search's calculator for what note formulas don't read themselves:
 * units ("5 km in mi"), percentages ("15% of 80"), dates ("days until dec
 * 25", "today + 45 days") and number bases. The note's names are put in
 * first, so "distance km in mi" works. Returns { value, date? } or null. */
export function sharedCalculation(source, scope = {}, now = new Date()) {
  const text = String(source ?? "").replace(/[A-Za-z_][A-Za-z0-9_]*/g, word => Object.hasOwn(scope, word) && Number.isFinite(scope[word]) ? String(scope[word]) : word);
  const units = convertUnits(text);
  if (units) return { value: units.value, unit: units.unit };
  const dates = dateMath(text, now);
  if (dates) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(dates.copy)) return { value: isoDay(dates.copy), date: true };
    const number = Number(dates.copy);
    if (Number.isFinite(number)) return { value: number };
  }
  const value = calculate(text);
  return Number.isFinite(value) ? { value } : null;
}

/** What a {{…}} block holds, or { kind: "result" } for anything else. */
export function parseValueSource(source) {
  const raw = String(source ?? "").trim().slice(0, 300);
  // {{price := 12 as $}}, {{rate := 5 in 0..20 as %}}: an input shown with
  // a currency, percent or unit. The format is kept with the value.
  const inputFormat = /^([A-Za-z_][A-Za-z0-9_]{0,39}\s*:=\s*-?[\d.]+(?:\s+in\s+-?[\d.]+\s*\.\.\s*-?[\d.]+(?:\s+step\s+[\d.]+)?)?)\s+as\s+(\S[^]*)$/.exec(raw);
  if (inputFormat && FORMAT.test(inputFormat[2].trim())) {
    const spec = parseValueSource(inputFormat[1]);
    if (spec.kind === "number" || spec.kind === "slider") return { ...spec, format: inputFormat[2].trim() };
  }
  // {{balance as $ | red < 0 | green >= 1000}}: a result whose colour
  // follows its value. Each rule is a colour and a comparison.
  const parts = raw.split(/\s+\|\s+/);
  if (parts.length > 1 && !raw.includes(":=")) {
    const rules = parts.slice(1).map(part => CONDITION.exec(part.trim())).filter(Boolean)
      .map(([, tone, op, formula]) => ({ tone, op, formula: formula.trim() }));
    if (rules.length === parts.length - 1 && rules.length <= 6) {
      const spec = parseValueSource(parts[0]);
      if (spec.kind === "result") return { ...spec, rules };
    }
  }
  const text = raw;
  // {{trip := 2026-12-24}}: a date you can change (a day number in formulas).
  let match = new RegExp(`^(${NAME})\\s*:=\\s*(\\d{4}-\\d{2}-\\d{2})$`).exec(text);
  if (match && isoDay(match[2]) !== null) return { kind: "date", name: match[1], value: isoDay(match[2]) };
  // {{rate := live "https://…" at data.rate}}: a number from a site, fetched when you ask.
  match = new RegExp(`^(${NAME})\\s*:=\\s*live\\s+"(https://[^"\\s]{1,500})"(?:\\s+at\\s+([\\w.\\[\\]-]{1,100}))?$`).exec(text);
  if (match) return { kind: "live", name: match[1], url: match[2], path: match[3] ?? "", value: NaN };
  // {{budget := from "Trip plan"}}: the value named budget in another note.
  match = new RegExp(`^(${NAME})\\s*:=\\s*from\\s+"([^"]{1,80})"$`).exec(text);
  if (match) return { kind: "linked", name: match[1], note: match[2], value: NaN };
  // {{button "Reset": guests = 4}}: sets a value when pressed (nothing else).
  match = new RegExp(`^button\\s+"([^"]{1,40})"\\s*:\\s*(${NAME})\\s*=\\s*(.+)$`).exec(text);
  if (match) return { kind: "button", label: match[1], target: match[2], formula: match[3].trim() };
  match = new RegExp(`^(${NAME})\\s*:=\\s*(${NUMBER})\\s+in\\s+(${NUMBER})\\s*\\.\\.\\s*(${NUMBER})(?:\\s+step\\s+(\\d+(?:\\.\\d+)?))?$`).exec(text);
  if (match) {
    const [min, max] = [Number(match[3]), Number(match[4])].sort((a, b) => a - b);
    const step = match[5] ? Number(match[5]) : 1;
    return { kind: "slider", name: match[1], value: Math.min(max, Math.max(min, Number(match[2]))), min, max, step: step > 0 ? step : 1 };
  }
  match = new RegExp(`^(${NAME})\\s*:=\\s*([^=]+?)\\s+in\\s+(.+)$`).exec(text);
  if (match) {
    const options = match[3].split(",").map(part => /^\s*([^=,]{1,30}?)\s*=\s*(-?\d+(?:\.\d+)?)\s*$/.exec(part)).filter(Boolean)
      .map(([, label, value]) => ({ label, value: Number(value) })).slice(0, 20);
    if (options.length >= 2 && options.length === match[3].split(",").length) {
      const choice = options.find(option => option.label === match[2].trim()) ?? options[0];
      return { kind: "choice", name: match[1], choice: choice.label, value: choice.value, options };
    }
  }
  match = new RegExp(`^(${NAME})\\s*:=\\s*(yes|no|on|off|true|false)$`, "i").exec(text);
  if (match) return { kind: "toggle", name: match[1], value: /^(yes|on|true)$/i.test(match[2]) ? 1 : 0 };
  match = new RegExp(`^(${NAME})\\s*:=\\s*(${NUMBER})$`).exec(text);
  if (match) return { kind: "number", name: match[1], value: Number(match[2]) };
  let formula = text, name = null, format = "";
  const as = /\s+as\s+([^]*)$/.exec(formula);
  if (as && (FORMAT.test(as[1].trim()) || ["date", "progress"].includes(as[1].trim()))) { format = as[1].trim(); formula = formula.slice(0, as.index); }
  match = new RegExp(`^(${NAME})\\s*=(?!=)\\s*([^]+)$`).exec(formula);
  if (match) { name = match[1]; formula = match[2]; }
  return { kind: "result", name, formula: formula.trim(), format };
}

/** The Markdown source for an input block holding `value`. */
export function valueSource(spec, value) {
  if (spec.format && (spec.kind === "number" || spec.kind === "slider")) return `${valueSource({ ...spec, format: "" }, value)} as ${spec.format}`;
  if (spec.kind === "date") return `${spec.name} := ${dayISO(value)}`;
  if (spec.kind === "slider") return `${spec.name} := ${value} in ${spec.min}..${spec.max}${spec.step !== 1 ? ` step ${spec.step}` : ""}`;
  if (spec.kind === "toggle") return `${spec.name} := ${value ? "yes" : "no"}`;
  if (spec.kind === "choice") return `${spec.name} := ${value} in ${spec.options.map(option => `${option.label}=${option.value}`).join(", ")}`;
  return `${spec.name} := ${value}`;
}

/** A number shown with a block's format ("" is up to two decimals). */
export function formatValue(value, format = "") {
  if (format === "date") return new Date(Math.round(value) * DAY_MS).toLocaleDateString(undefined, { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });
  if (format === "progress") return `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`;
  const [, money, decimals, unit] = FORMAT.exec(String(format).trim()) ?? [];
  const places = money && money !== "%" ? 2 : decimals === "int" ? 0 : decimals ? (decimals.split(".")[1] ?? "").length : null;
  const text = Number(value.toFixed(places ?? 2)).toLocaleString(undefined,
    places === null ? { maximumFractionDigits: 2 } : { minimumFractionDigits: places, maximumFractionDigits: places });
  if (money === "%") return `${text}%${unit ? ` ${unit}` : ""}`;
  if (money) return `${value < 0 ? "−" : ""}${money}${text.replace(/^-/, "")}${unit ? ` ${unit}` : ""}`;
  return unit ? `${text} ${unit}` : text;
}

/** The grey block for one {{…}} source. */
/** The named values a note's Markdown defines: its inputs, and named results
 * computed from them (for linked values in other notes). */
export function valuesInMarkdown(markdown) {
  const scope = {};
  const results = [];
  for (const match of String(markdown ?? "").matchAll(/(`[^`]*`)|\{\{([^{}\n]{1,300})\}\}/g)) {
    if (match[2] === undefined) continue;
    const spec = parseValueSource(match[2]);
    if (["number", "slider", "toggle", "choice", "date"].includes(spec.kind)) scope[spec.name] = spec.value;
    else if (spec.kind === "result" && spec.name) results.push(spec);
  }
  for (let pass = 0; pass < 4 && results.length; pass++) {
    for (const spec of [...results]) {
      try { scope[spec.name] = evaluateFormula(spec.formula, scope); results.splice(results.indexOf(spec), 1); } catch {}
    }
  }
  return scope;
}

/** Reads a value from another note: set by the Notes page (it can reach
 * the notebook); elsewhere linked values show why they're unavailable. */
export const linkedValues = { resolve: null };

export function valueChip(source, el) {
  const text = String(source).slice(0, 300);
  const spec = parseValueSource(text);
  if (spec.kind === "button") {
    // Sets one value in the note to a formula's result; never anything else.
    const button = el("button", { type: "button", class: "note-value note-value-button", contenteditable: "false", "data-value-source": text,
      title: `Sets ${spec.target} to ${spec.formula}`, onclick: event => {
        event.preventDefault();
        // The nearest container whose values are live (a note, a reply).
        let root = button.parentElement;
        while (root && !root.limaValuesWired) root = root.parentElement;
        const target = [...(root?.querySelectorAll(".note-value[data-define]") ?? [])].find(chip => chip.dataset.define === spec.target);
        if (!target?.limaSet) { button.dataset.error = "true"; button.title = `Nothing here is named “${spec.target}”`; return; }
        try {
          target.limaSet(evaluateFormula(spec.formula, noteScope(root)));
          button.removeAttribute("data-error");
        } catch (error) { button.dataset.error = "true"; button.title = error.message; }
      } }, spec.label);
    button.limaLive = true;
    return button;
  }
  if (spec.kind === "live") {
    // Fetched only when you press refresh; the site is shown first.
    const memory = `lima.live.${sourceKey(spec.url + spec.path)}`;
    let value = NaN;
    try { value = Number(pageStorage.getItem(memory) ?? NaN); } catch {}
    let host = spec.url;
    try { host = new URL(spec.url).host; } catch {}
    const out = el("span", { class: "note-value-out", text: Number.isFinite(value) ? formatValue(value) : "—" });
    const refresh = el("button", { type: "button", class: "note-value-refresh", title: `Get the latest from ${host}`, "aria-label": `Refresh ${spec.name} from ${host}`, onclick: async event => {
      event.preventDefault();
      event.stopPropagation();
      let allowed = [];
      try { allowed = JSON.parse(pageStorage.getItem("lima.live.hosts") ?? "[]"); } catch {}
      if (!allowed.includes(host)) {
        if (!confirm(`Get ${spec.name} from ${host}? Lima asks that site for its data (no cookies or sign-in) each time you refresh.`)) return;
        try { pageStorage.setItem("lima.live.hosts", JSON.stringify([...allowed, host])); } catch {}
      }
      chip.dataset.loading = "";
      try {
        const result = await renderers.live?.(spec.url, spec.path);
        if (!Number.isFinite(result)) throw new Error("not a number");
        value = result;
        try { pageStorage.setItem(memory, String(result)); } catch {}
        out.textContent = formatValue(result);
        chip.removeAttribute("data-error");
        chip.title = `${spec.name} from ${host}, ${new Date().toLocaleTimeString()}`;
      } catch (error) { chip.dataset.error = "true"; chip.title = `Couldn't read ${spec.path || "a number"} from ${host}`; }
      delete chip.dataset.loading;
      chip.dispatchEvent(new CustomEvent("lima-recalc", { bubbles: true }));
    } }, "↻");
    const chip = el("span", { class: "note-value live", contenteditable: "false", "data-value-source": text, "data-define": spec.name, "data-kind": "live", title: `${spec.name} from ${host}` },
      el("span", { class: "note-value-name", text: spec.name }), out, refresh);
    chip.limaValue = () => value;
    chip.limaLive = true;
    return chip;
  }
  if (spec.kind === "linked") {
    const out = el("span", { class: "note-value-out", text: "…" });
    const chip = el("span", { class: "note-value linked", contenteditable: "false", "data-value-source": text, "data-define": spec.name, "data-kind": "linked",
      title: `${spec.name} from “${spec.note}”` }, el("span", { class: "note-value-name", text: spec.name }), out);
    let value = NaN;
    chip.limaValue = () => value;
    chip.limaLive = true;
    const load = () => Promise.resolve(linkedValues.resolve?.(spec.note, spec.name)).then(result => {
      if (Number.isFinite(result)) { value = result; out.textContent = formatValue(result); chip.removeAttribute("data-error"); }
      else { value = NaN; out.textContent = "?"; chip.dataset.error = "true"; chip.title = linkedValues.resolve ? `No value “${spec.name}” in a note named “${spec.note}”` : "Linked values work in Notes"; }
      chip.dispatchEvent(new CustomEvent("lima-recalc", { bubbles: true }));
    }).catch(() => { out.textContent = "?"; chip.dataset.error = "true"; });
    queueMicrotask(load);
    chip.limaRefresh = load;
    return chip;
  }
  if (spec.kind !== "result") {
    const chip = el("span", { class: "note-value", contenteditable: "false", "data-value-source": text, "data-define": spec.name, "data-kind": spec.kind });
    const changed = value => {
      chip.dataset.valueSource = valueSource(spec, value);
      chip.dispatchEvent(new Event("input", { bubbles: true }));
      chip.dispatchEvent(new CustomEvent("lima-recalc", { bubbles: true }));
    };
    let control;
    if (spec.kind === "date") {
      control = el("input", { type: "date", class: "note-value-date", value: dayISO(spec.value), "aria-label": spec.name,
        onchange: () => { const day = isoDay(control.value); if (day !== null) changed(day); } });
    } else if (spec.kind === "toggle") {
      control = el("input", { type: "checkbox", role: "switch", class: "note-value-toggle", checked: !!spec.value, "aria-label": spec.name,
        onchange: () => changed(control.checked ? 1 : 0) });
    } else if (spec.kind === "choice") {
      control = el("select", { class: "note-value-select", "aria-label": spec.name, onchange: () => changed(control.value) },
        spec.options.map(option => el("option", { value: option.label, selected: option.label === spec.choice, text: option.label })));
    } else if (spec.kind === "slider") {
      const shown = number => spec.format ? formatValue(number, spec.format) : String(number);
      const readout = el("output", { class: "note-value-readout", text: shown(spec.value) });
      control = el("input", { type: "range", class: "note-value-range", min: String(spec.min), max: String(spec.max), step: String(spec.step),
        value: String(spec.value), "aria-label": spec.name, oninput: () => { readout.textContent = shown(Number(control.value)); changed(Number(control.value)); } });
      chip.append(el("span", { class: "note-value-name", text: spec.name }), control, readout);
    } else {
      control = el("input", { type: "number", value: String(spec.value), step: "any", "aria-label": spec.name, class: "note-value-input",
        oninput: () => { if (control.value !== "" && Number.isFinite(Number(control.value))) changed(Number(control.value)); } });
    }
    if (!chip.firstChild) {
      // A currency sits before the number, a percent or unit after it.
      const [, money, , unit] = spec.format ? FORMAT.exec(spec.format) ?? [] : [];
      chip.append(el("span", { class: "note-value-name", text: spec.name }),
        money && money !== "%" ? el("span", { class: "note-value-unit", text: money }) : null, control,
        money === "%" || unit ? el("span", { class: "note-value-unit", text: [money === "%" ? "%" : "", unit].filter(Boolean).join(" ") }) : null);
    }
    // A button sets this value (and the note's source with it).
    chip.limaSet = value => {
      if (!Number.isFinite(value)) return;
      if (spec.kind === "toggle") control.checked = !!value;
      else if (spec.kind === "date") control.value = dayISO(Math.round(value));
      else if (spec.kind === "choice") { const option = spec.options.find(entry => Math.abs(entry.value - value) < 1e-9); if (!option) return; control.value = option.label; }
      else {
        const next = spec.kind === "slider" ? Math.min(spec.max, Math.max(spec.min, value)) : value;
        control.value = String(next);
        chip.querySelector(".note-value-readout")?.replaceChildren(String(next));
      }
      changed(spec.kind === "choice" ? control.value : spec.kind === "toggle" ? (control.checked ? 1 : 0) : spec.kind === "date" ? Math.round(value) : Number(control.value));
    };
    chip.limaValue = () => spec.kind === "date" ? (isoDay(control.value) ?? spec.value) : spec.kind === "toggle" ? (control.checked ? 1 : 0)
      : spec.kind === "choice" ? spec.options.find(option => option.label === control.value)?.value ?? spec.value
      : Number(control.value);
    chip.limaLive = true;
    // Typing in the block mustn't move the note's caret or start a new line.
    control.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); control.blur(); } event.stopPropagation(); });
    return chip;
  }
  // A result: click (or Enter) copies it.
  const out = el("span", { class: "note-value-out", text: "…" });
  const chip = el("span", { class: "note-value result", contenteditable: "false", "data-value-source": text, role: "button", tabindex: "0",
    ...(spec.name ? { "data-result-name": spec.name } : {}) },
    spec.name ? el("span", { class: "note-value-name", text: spec.name }) : null, out);
  const copy = async () => {
    if (chip.hasAttribute("data-error")) return;
    try { await navigator.clipboard.writeText(out.textContent); chip.dataset.copied = "true"; } catch {}
    setTimeout(() => chip.removeAttribute("data-copied"), 1200);
  };
  chip.addEventListener("click", copy);
  chip.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); copy(); } });
  chip.limaLive = true;
  return chip;
}

const columnName = header => header.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30);
const cellNumber = text => {
  const clean = String(text).replace(/[$€£,\s%]/g, "").replace(/^\((.*)\)$/, "-$1");
  return /^-?\d+(?:\.\d+)?$/.test(clean) ? Number(clean) : null;
};

/** Table formulas: a cell that starts with = computes from other cells.
 * `=B2*C2` uses cells by column letter and row (row 1 is the header),
 * `=qty * price` uses this row's cells by column name, `=sum(B2:B9)` (or
 * avg, min, max, count) a range, and any value in the note works too.
 * Returns { values, errors, recomputed }: numbers (null for text), for each
 * formula that can't be worked out why, and the cells calculated this time.
 * Pass the same `graph` (a CalcGraph) on every edit of one table and only
 * the edited cells and what depends on them are calculated again. */
export function evaluateTable(rows, scope = {}, graph = new CalcGraph(), functions = null) {
  const headers = (rows[0] ?? []).map(columnName);
  const letter = index => String.fromCharCode(65 + index);
  const id = (c, r) => `${letter(c)}${r + 1}`;
  const defined = new Set();
  const define = (name, spec) => { defined.add(name); graph.define(name, spec); };
  const RANGE = /\b(sum|avg|min|max|count)\(\s*([A-Z])(\d{1,4})\s*:\s*([A-Z])(\d{1,4})\s*\)/gi;
  const cellsIn = (c1, r1, c2, r2) => {
    const out = [];
    for (let row = Math.min(r1, r2); row <= Math.max(r1, r2); row++) {
      for (let code = Math.min(c1.charCodeAt(0), c2.charCodeAt(0)); code <= Math.max(c1.charCodeAt(0), c2.charCodeAt(0)); code++) out.push(`${String.fromCharCode(code)}${row}`);
    }
    return out;
  };
  const present = new Set(rows.flatMap((row, r) => row.map((_, c) => id(c, r))));
  const word = name => new RegExp(`(?<![\\w.])${name.replace(/[^\w]/g, "")}(?![\\w(])`);
  // The note's values are cells too, so changing one recalculates its users.
  for (const [name, value] of Object.entries(scope)) define(`$${name}`, { key: `v:${value}`, value: Number.isFinite(value) ? value : null });
  rows.forEach((row, r) => row.forEach((raw, c) => {
    const text = String(raw).trim();
    const self = id(c, r);
    if (!text.startsWith("=")) { define(self, { key: `c:${text}`, value: cellNumber(text) }); return; }
    const source = text.slice(1);
    const deps = new Set();
    const ranges = [];
    for (const [, , c1, r1, c2, r2] of source.matchAll(RANGE)) {
      const cells = cellsIn(c1, Number(r1), c2, Number(r2)).filter(cell => cell !== self && present.has(cell));
      ranges.push(cells);
      for (const cell of cells) deps.add(cell);
    }
    const bare = source.replace(RANGE, "");
    const columns = new Map();
    headers.forEach((name, column) => {
      if (name && column !== c && word(name).test(bare)) { columns.set(name, id(column, r)); deps.add(id(column, r)); }
    });
    const refs = [...new Set([...bare.matchAll(/\b([A-Z])(\d{1,4})\b/g)].map(match => match[0]))];
    for (const ref of refs) deps.add(ref);
    const names = Object.keys(scope).filter(name => !columns.has(name) && word(name).test(bare));
    for (const name of names) deps.add(`$${name}`);
    // A formula using a note script's function recalculates when that
    // function's results arrive (`functions.version` moves on).
    const custom = functions && /[A-Za-z_][A-Za-z0-9_]*\s*\(/.test(source) ? `|s${functions.version}` : "";
    define(self, { key: `f:${source}|${headers.join(",")}|${rows.length}x${row.length}${custom}`, deps: [...deps], compute: get => {
      let index = 0;
      const expression = source.replace(RANGE, (_, fn) => {
        const cells = (ranges[index++] ?? []).map(get).filter(Number.isFinite);
        const name = fn.toLowerCase();
        const result = name === "count" ? cells.length : !cells.length ? 0 : name === "sum" ? cells.reduce((a, b) => a + b, 0)
          : name === "avg" ? cells.reduce((a, b) => a + b, 0) / cells.length : name === "min" ? Math.min(...cells) : Math.max(...cells);
        return `(${result})`;
      });
      const local = {};
      for (const name of names) local[name] = get(`$${name}`) ?? 0;
      for (const [name, cell] of columns) local[name] = get(cell) ?? 0;
      for (const ref of refs) {
        if (!present.has(ref)) throw new Error(`There's no cell ${ref}`);
        local[ref] = get(ref) ?? 0;
      }
      return evaluateFormula(expression, local, functions);
    } });
  }));
  for (const old of graph.ids()) if (!defined.has(old)) graph.remove(old);
  const recomputed = graph.recalc().filter(name => !name.startsWith("$"));
  const values = rows.map((row, r) => row.map((_, c) => graph.value(id(c, r))));
  const errors = rows.map((row, r) => row.map((_, c) => graph.error(id(c, r))));
  return { values, errors, recomputed };
}

/** Facts about the note itself: its checklist and its tables' number columns. */
export function noteFacts(root) {
  const facts = {};
  const boxes = [...root.querySelectorAll("li > input[type=checkbox], .interactive-checklist input[type=checkbox]")];
  facts.tasks = boxes.length;
  facts.done = boxes.filter(box => box.checked).length;
  for (const table of root.querySelectorAll("table:not(.calc-rows)")) {
    if (table.closest(".rich-artifact")) continue;
    const rows = [...table.rows];
    const headers = [...(rows.shift()?.cells ?? [])].map(cell => columnName(cell.textContent));
    headers.forEach((name, column) => {
      if (!/^[a-z_]/.test(name)) return;
      // A formula cell counts with its result (the editor puts it on the cell).
      const values = rows.map(row => { const cell = row.cells[column]; return cell?.dataset?.value !== undefined ? cellNumber(cell.dataset.value) : cellNumber(cell?.textContent ?? ""); })
        .filter(value => value !== null);
      if (!values.length) return;
      const total = values.reduce((sum, value) => sum + value, 0);
      Object.assign(facts, { [`${name}_sum`]: total, [`${name}_avg`]: total / values.length, [`${name}_min`]: Math.min(...values),
        [`${name}_max`]: Math.max(...values), [`${name}_count`]: values.length });
    });
  }
  return facts;
}

/** Every named number in `root`: note facts, calculator inputs and rows, and value blocks. */
export function noteScope(root) {
  const scope = noteFacts(root);
  for (const figure of root.querySelectorAll("figure[data-artifact='calculator']")) Object.assign(scope, figure.limaValues ?? {});
  for (const chip of root.querySelectorAll(".note-value[data-define]")) {
    const value = chip.limaValue ? chip.limaValue() : parseValueSource(chip.dataset.valueSource).value;
    if (Number.isFinite(value)) scope[chip.dataset.define] = value;
  }
  for (const chip of root.querySelectorAll(".note-value[data-result-name]")) {
    if (Number.isFinite(chip.limaResult)) scope[chip.dataset.resultName] = chip.limaResult;
  }
  return scope;
}

/** Results that can't be computed because they need each other: each one
 * mapped to "Circular: a → b → a". `items` are { spec } with names. */
export function circularResults(items) {
  const byName = new Map(items.filter(item => item.spec.name).map(item => [item.spec.name, item]));
  const uses = item => [...new Set((item.spec.formula.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).filter(word => byName.has(word)))];
  const found = new Map();
  for (const start of items) {
    if (!start.spec.name) continue;
    // Depth-first along names still pending, looking for the way back.
    const path = [start.spec.name];
    const seen = new Set();
    const walk = item => {
      for (const name of uses(item)) {
        if (name === start.spec.name) return true;
        if (seen.has(name)) continue;
        seen.add(name);
        path.push(name);
        if (walk(byName.get(name))) return true;
        path.pop();
      }
      return false;
    };
    if (walk(start)) found.set(start, `Circular: ${[...path, start.spec.name].join(" → ")}`);
  }
  return found;
}

/** Recomputes every result block in `root`. Named results feed later ones,
 * in whatever order they appear; a loop or a missing name shows why. */
export function evaluateValues(root) {
  const scope = noteScope(root);
  const results = [...root.querySelectorAll(".note-value.result")].map(chip => ({ chip, spec: parseValueSource(chip.dataset.valueSource) }));
  for (const { spec } of results) if (spec.name) delete scope[spec.name];
  let pending = results;
  const errors = new Map();
  while (pending.length) {
    const next = [];
    for (const item of pending) {
      try {
        const value = evaluateFormula(item.spec.formula, scope);
        item.value = value;
        if (item.spec.name) scope[item.spec.name] = value;
      } catch (error) {
        // Units, percentages and dates go to Search's calculator.
        const shared = /^Can't read|^Unexpected/.test(error.message) ? sharedCalculation(item.spec.formula, scope) : null;
        if (shared) {
          item.value = shared.value;
          if (shared.date && !item.spec.format) item.spec = { ...item.spec, format: "date" };
          else if (shared.unit && !item.spec.format && FORMAT.test(shared.unit)) item.spec = { ...item.spec, format: shared.unit };
          if (item.spec.name) scope[item.spec.name] = shared.value;
        } else { errors.set(item, error.message); next.push(item); }
      }
    }
    if (next.length === pending.length) {
      // What's left may wait on each other: say which loop it is.
      for (const [item, message] of circularResults(next)) errors.set(item, message);
      break;
    }
    pending = next;
  }
  for (const item of results) {
    const { chip, spec } = item;
    const out = chip.querySelector(".note-value-out");
    if (item.value !== undefined) {
      chip.limaResult = item.value;
      out.textContent = formatValue(item.value, spec.format);
      if (spec.format === "progress") {
        const bar = document.createElement("span");
        bar.className = "note-value-bar";
        bar.style.setProperty("--progress", String(Math.min(1, Math.max(0, item.value))));
        out.prepend(bar);
      }
      chip.removeAttribute("data-error");
      const tone = spec.rules ? conditionTone(item.value, spec.rules, scope) : "";
      if (tone) chip.dataset.tone = tone; else chip.removeAttribute("data-tone");
      chip.title = `${spec.formula} — click to copy`;
      chip.setAttribute("aria-label", `${spec.name ? `${spec.name}: ` : ""}${out.textContent}. Copy`);
    } else {
      chip.limaResult = NaN;
      out.textContent = "?";
      chip.dataset.error = "true";
      const reason = errors.get(item) ?? "Can't compute";
      chip.removeAttribute("data-tone");
      chip.title = reason.startsWith("Circular") ? `${reason}. Each of these needs the other.` : /Nothing is named/.test(reason) && spec.name && reason.includes(`“${spec.name}”`) ? "This result uses itself" : `${reason} in “${spec.formula}”`;
      chip.setAttribute("aria-label", `${spec.name ? `${spec.name}: ` : ""}${chip.title}`);
    }
  }
}

/** Keeps `root`'s results live as values, calculators, checklists and tables change. */
export function wireValues(root) {
  if (root.limaValuesWired) { root.limaRecalc?.(); return; }
  root.limaValuesWired = true;
  // One pass: calculators first (they may read values), then results.
  // Calculators announce their own changes; a pass already running ignores them.
  const run = () => {
    if (root.limaRecalculating) return;
    root.limaRecalculating = true;
    try {
      for (const calculator of root.querySelectorAll(".calculator")) calculator.limaCompute?.();
      evaluateValues(root);
      // A calculator may read a named result computed just now.
      if (root.querySelector(".calculator") && root.querySelector(".note-value[data-result-name]")) {
        for (const calculator of root.querySelectorAll(".calculator")) calculator.limaCompute?.();
        evaluateValues(root);
      }
      // Charts and conditional sections follow the values.
      const figures = root.querySelectorAll("figure[data-artifact='chart'], figure[data-artifact='when'], figure[data-artifact='toc']");
      if (figures.length) { const scope = noteScope(root); for (const figure of figures) figure.limaCompute?.(scope); }
    } finally { root.limaRecalculating = false; }
  };
  let timer = 0;
  root.limaRecalc = run;
  root.addEventListener("lima-recalc", run);
  root.addEventListener("input", event => {
    if (event.target.closest?.(".calculator, .note-value")) queueMicrotask(run);
    // Typing in a table or ticking a to-do changes the note's facts.
    else { clearTimeout(timer); timer = setTimeout(run, 150); }
  });
  root.addEventListener("change", event => { if (event.target.matches?.("input[type=checkbox]")) queueMicrotask(run); });
  run();
}
