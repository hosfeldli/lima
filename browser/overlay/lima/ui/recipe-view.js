import { ICONS } from "./icons.js";
import { convertIngredient, durationText, formatQuantity, ingredientLine, parseIngredient, recipeTimeline, scaleIngredient, shoppingList, stepSize, stepTimers, substitution, timelineSegments } from "./recipe.sys.mjs";
import { renderers, sourceKey } from "./rich-content.js";
import { pageStorage } from "./page-prefs.sys.mjs";

/* A saved recipe, laid out like one: the photo, the key facts, ingredients
 * you can tick off and rescale (Metric or US), the method with large step
 * numbers and a timer on every time it mentions, a timeline of the whole
 * recipe, and an appendix (notes, storage, swaps, equipment, nutrition and
 * the details). Timers and the whole-recipe run live in the browser
 * (LimaRecipeTimers), so they keep going when you switch tabs or reload.
 * Your servings, measures, ticks, rating and favorite are saved with the
 * note (or, in a reply, on this Mac). */

const SVG = "http://www.w3.org/2000/svg";
function glyph(name) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", ICONS[name] ?? ICONS.clock);
  svg.append(path);
  return svg;
}

/* ---------- Timers, shared by every recipe on the page ---------- */

const live = new Set();
let snapshot = { now: Date.now(), sound: true, timers: [], runs: [] };
let skew = 0;
let ticking = 0;
let listening = false;

function request(payload) {
  const bridge = window.lima;
  if (!bridge?.browser) return Promise.reject(new Error("Timers need Lima."));
  return bridge.browser("recipeTimers", payload).then(update);
}

function update(next) {
  if (next && Array.isArray(next.timers)) {
    snapshot = next;
    skew = Date.now() - next.now;
    for (const view of [...live]) view.isConnected() ? view.paint() : live.delete(view);
  }
  tick();
  return snapshot;
}

function tick() {
  const running = snapshot.timers.some(timer => timer.state === "running");
  if (running && !ticking) ticking = setInterval(() => { for (const view of [...live]) view.isConnected() ? view.paintTimers() : live.delete(view); tick(); }, 500);
  if ((!running || !live.size) && ticking) { clearInterval(ticking); ticking = 0; }
}

function listen() {
  if (listening || !window.lima?.on) return;
  listening = true;
  window.lima.on(message => { if (message?.event === "recipe.timers") update(message.data); });
  request({ op: "list" }).catch(() => {});
}

const left = timer => timer.state === "running" ? Math.max(0, timer.endsAt + skew - Date.now()) : timer.remainingMs ?? timer.durationMs;
const clock = ms => {
  const seconds = Math.ceil(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const rest = `${String(Math.floor(seconds / 60) % 60).padStart(hours ? 2 : 1, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return hours ? `${hours}:${rest}` : rest;
};
const timeOfDay = date => date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** The same timers for the Cookbook (cookbook.js): a view is
 * { isConnected(), paint(), paintTimers() }, painted on every change and
 * every half second while one runs. */
export function watchTimers(view) {
  live.add(view);
  listen();
  tick();
  return () => live.delete(view);
}
export const timerRequest = payload => request(payload);
export const timerSnapshot = () => snapshot;
export const timerLeft = timer => left(timer);
export const timerClock = ms => clock(ms);

/* ---------- The recipe ---------- */

export function recipeBlock(article, spec, el) {
  if (!Array.isArray(spec.ingredients) || !Array.isArray(spec.steps)) return null;
  const key = sourceKey(JSON.stringify({ ingredients: spec.ingredients, steps: spec.steps }));
  const memory = `lima.recipe.${key}`;
  let state = { servings: spec.servings || 4, system: "metric", checked: [], done: [], rating: 0, favorite: false, ...(spec.state ?? {}) };
  if (!spec.state) { try { state = { ...state, ...JSON.parse(pageStorage.getItem(memory) ?? "{}") }; } catch {} }
  state.done ??= [];
  const written = Math.max(1, spec.servings || 4);
  const note = new URLSearchParams(location.search).get("note") ?? "";
  // Written by hand (or by an app) as plain strings: read like an imported recipe.
  const ingredients = spec.ingredients.map(item => typeof item === "string" ? parseIngredient(item) : item).filter(item => item && typeof item === "object");
  const steps = spec.steps.map(step => typeof step === "string" ? { text: step } : step).filter(step => typeof step?.text === "string")
    .map(step => ({ ...step, timers: Array.isArray(step.timers) ? step.timers : stepTimers(step.text) }));
  const timeline = recipeTimeline({ ...spec, steps });
  const appendix = spec.appendix ?? {};
  const save = () => {
    const inNote = article.closest("[contenteditable='true']");
    if (inNote) {
      article.dataset.artifactSource = JSON.stringify({ ...spec, state });
      article.dispatchEvent(new Event("input", { bubbles: true }));
    } else { try { pageStorage.setItem(memory, JSON.stringify(state)); } catch {} }
  };
  const timerId = (step, index) => `${key}:${step}:${index}`;
  const timerOf = id => snapshot.timers.find(timer => timer.id === id);
  const runOf = () => snapshot.runs.find(run => run.recipe === key);

  /* Hero and key facts. */
  const hero = el("div", { class: "recipe-hero", hidden: true });
  if (typeof spec.image === "string" && spec.image.startsWith("lima-attachment:")) {
    const img = el("img", { alt: "", decoding: "async" });
    renderers.attachment?.(spec.image.slice(16)).then(url => { img.src = url; hero.hidden = false; }).catch(() => {});
    hero.append(img);
  }
  const rating = appendix.rating;
  const servingsOut = el("output", { class: "recipe-servings-value", "aria-live": "polite" });
  const yieldUnit = spec.yieldText ? spec.yieldText.replace(/^[\d.,\s–-]+(to\s+\d+\s*)?/, "").trim() : "";
  const fact = (label, value, title) => value ? el("div", { class: "recipe-fact", title }, el("span", { class: "recipe-fact-label", text: label }), el("span", { class: "recipe-fact-value", text: value })) : null;
  const total = spec.totalMinutes || (timeline.total ? timeline.total : 0);
  const servingsFact = el("div", { class: "recipe-fact recipe-fact-servings" }, el("span", { class: "recipe-fact-label", text: yieldUnit ? "Makes" : "Serves" }),
    el("span", { class: "recipe-fact-value" }, servingsOut, yieldUnit ? el("span", { class: "recipe-yield-unit", text: ` ${yieldUnit}` }) : null));
  const facts = el("div", { class: "recipe-facts" },
    fact("Prep", spec.prepMinutes && durationText(spec.prepMinutes)),
    fact("Cook", spec.cookMinutes && durationText(spec.cookMinutes)),
    fact("Total", total && `${spec.totalMinutes ? "" : "≈ "}${durationText(total)}`, spec.totalMinutes ? "" : "Worked out from the steps"),
    servingsFact,
    spec.difficulty?.label ? fact("Effort", spec.difficulty.label, spec.difficulty.estimate ? "Estimated from the steps and ingredients" : "") : null);

  /* Controls. */
  const scale = delta => () => { state.servings = Math.max(1, Math.min(99, state.servings + delta)); paint(); save(); };
  const system = el("div", { class: "segmented recipe-system", role: "group", "aria-label": "Measures" },
    [["metric", "Metric"], ["us", "US"]].map(([id, label]) => el("button", { type: "button", "data-system": id, onclick: () => { state.system = id; paint(); save(); } }, label)));
  const cook = el("button", { type: "button", class: "primary recipe-cook", onclick: () => startRun() }, glyph("play"), "Cook along");
  const scaledNote = el("p", { class: "recipe-hint", hidden: true });
  const controls = el("div", { class: "recipe-controls" },
    el("div", { class: "recipe-servings", role: "group", "aria-label": "Servings" },
      el("button", { type: "button", class: "ghost", "aria-label": "Fewer servings", onclick: scale(-1) }, "−"),
      el("span", { class: "recipe-servings-label", text: "Servings" }),
      el("button", { type: "button", class: "ghost", "aria-label": "More servings", onclick: scale(1) }, "+")),
    system, cook);

  /* Ingredients. */
  const list = el("ul", { class: "recipe-ingredients" });
  const shown = () => ingredients.map(item => item.kind === "group" ? item : convertIngredient(scaleIngredient(item, state.servings / written), state.system));
  const lines = () => shown().filter(item => item.kind !== "group").map(ingredientLine);
  const copyList = el("button", { type: "button", class: "ghost", onclick: async event => {
    try { await navigator.clipboard.writeText(lines().map(line => `- [ ] ${line}`).join("\n")); event.currentTarget.textContent = "Copied"; } catch {}
  } }, "Copy list");
  const addList = el("button", { type: "button", class: "ghost", onclick: () => article.dispatchEvent(new CustomEvent("lima-shopping-list", { bubbles: true,
    detail: { title: spec.source?.site ? `${spec.source.site}` : "Recipe", lines: shoppingList([{ ingredients: ingredients.filter(item => item.kind !== "group"), factor: state.servings / written, system: state.system }]) } })) }, "Add to shopping list");

  /* Method, with a timer on every time a step mentions. */
  const method = el("ol", { class: "recipe-steps" });
  const chips = [];
  const stepNodes = steps.map((step, index) => {
    const body = el("p", { class: "recipe-step-text" });
    // Each time the step mentions becomes its timer, in place.
    let rest = step.text;
    const loose = [];
    step.timers.forEach((timer, timerIndex) => {
      const at = rest.indexOf(timer.label);
      const chip = timerChip(step, index, timer, timerIndex);
      chips.push(chip);
      if (at < 0) { loose.push(chip.node); return; }
      body.append(rest.slice(0, at), chip.node);
      rest = rest.slice(at + timer.label.length);
    });
    body.append(rest);
    const done = el("input", { type: "checkbox", class: "recipe-step-done", "aria-label": `Step ${index + 1} done`, checked: state.done.includes(index),
      onchange: () => { state.done = done.checked ? [...new Set([...state.done, index])] : state.done.filter(entry => entry !== index); item.toggleAttribute("data-done", done.checked); save(); } });
    const item = el("li", { class: "recipe-step", "data-step": String(index) },
      el("span", { class: "recipe-step-number", "aria-hidden": "true", text: String(index + 1) }),
      el("div", { class: "recipe-step-body" }, body, loose.length ? el("div", { class: "recipe-step-timers" }, loose) : null), done);
    item.toggleAttribute("data-done", state.done.includes(index));
    return item;
  });
  let section = null;
  stepNodes.forEach((node, index) => {
    if (steps[index].section && steps[index].section !== section) method.append(el("li", { class: "recipe-step-section", role: "presentation", text: steps[index].section }));
    section = steps[index].section ?? section;
    method.append(node);
  });

  function timerChip(step, index, timer, timerIndex) {
    const id = timerId(index, timerIndex);
    const label = timer.label;
    const face = el("span", { class: "recipe-timer-face", text: label });
    const main = el("button", { type: "button", class: "recipe-timer", "data-timer": id, title: timer.max ? `Starts at ${durationText(timer.minutes)}: check then` : "",
      onclick: () => {
        const current = timerOf(id);
        if (current?.state === "running") request({ op: "pause", id }).catch(() => {});
        else request({ op: "start", id, recipe: key, title: spec.title ?? article.closest(".page-sheet")?.querySelector(".page-title")?.textContent ?? "", note,
          label: `Step ${index + 1}, ${label}`, step: index, minutes: timer.minutes }).catch(() => {});
      } }, glyph("clock"), face);
    const reset = el("button", { type: "button", class: "recipe-timer-reset", "aria-label": `Reset ${label} timer`, title: "Reset", hidden: true,
      onclick: () => request({ op: "reset", id }).catch(() => {}) }, glyph("undo"));
    const node = el("span", { class: "recipe-timer-wrap" }, main, reset);
    const paintTimer = () => {
      const current = timerOf(id);
      const status = current?.state ?? "idle";
      main.dataset.state = status;
      reset.hidden = status === "idle";
      main.replaceChildren(glyph(status === "running" ? "pause" : status === "done" ? "check" : status === "paused" ? "play" : "clock"),
        el("span", { class: "recipe-timer-face", text: status === "idle" ? label : status === "done" ? `${label}, done` : clock(left(current)) }));
      main.setAttribute("aria-label", status === "running" ? `Pause ${label} timer, ${clock(left(current))} left` : status === "paused" ? `Resume ${label} timer` : `Start ${label} timer`);
    };
    return { node, step: index, id, timer, paint: paintTimer };
  }

  /* The timeline: every step in time, hands-off time hatched. */
  const timelineNode = timelineView(timeline, steps, el);
  const readyBy = el("span", { class: "recipe-ready" });

  /* Appendix. */
  const appendixNode = appendixView(spec, appendix, el);

  /* The whole-recipe run. */
  const runBar = el("div", { class: "recipe-run", hidden: true, role: "status" });
  let overlay = null;
  function startRun(step) {
    const run = runOf();
    request({ op: "run", recipe: key, steps: steps.length, step: step ?? run?.step ?? 0, note, title: spec.title ?? "" }).then(() => openCooking()).catch(() => openCooking());
  }
  const go = step => request({ op: "run", recipe: key, steps: steps.length, step, note }).catch(() => {});
  const stopRun = () => { overlay?.close(); request({ op: "run", recipe: key, stop: true }).catch(() => {}); };
  function openCooking() {
    if (overlay) return;
    overlay = cookingView({ steps, el, runOf, go, stop: stopRun, chipsFor: index => chips.filter(chip => chip.step === index),
      remaining: index => timeline.entries.slice(index).reduce((end, entry) => Math.max(end, entry.end), 0) - (timeline.entries[index]?.start ?? 0),
      onClose: () => { overlay = null; paintRun(); } });
  }
  let shownRunStep = -1;
  function paintRun() {
    const run = runOf();
    runBar.hidden = !run;
    for (const node of stepNodes) node.toggleAttribute("data-current", !!run && Number(node.dataset.step) === run.step);
    // The step you're on stays in view in the method as the run moves on.
    if (run && run.step !== shownRunStep) {
      shownRunStep = run.step;
      if (article.isConnected && !overlay) stepNodes[run.step]?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }
    if (run) {
      runBar.replaceChildren(el("span", { class: "recipe-run-dot", "aria-hidden": "true" }),
        el("span", { text: `Cooking: step ${run.step + 1} of ${steps.length}` }),
        el("button", { type: "button", class: "ghost", onclick: () => openCooking() }, "Show step"),
        el("button", { type: "button", class: "ghost", onclick: stopRun }, "End"));
      cook.replaceChildren(glyph("play"), "Resume");
    } else cook.replaceChildren(glyph("play"), "Cook along");
    for (const bar of timelineNode.querySelectorAll("[data-entry]")) bar.toggleAttribute("data-current", !!run && Number(bar.dataset.entry) === run.step);
    overlay?.paint();
  }

  /* Ratings and the source. */
  const stars = el("div", { class: "recipe-rating", role: "radiogroup", "aria-label": "Your rating" },
    [1, 2, 3, 4, 5].map(value => el("button", { type: "button", role: "radio", "aria-label": `${value} star${value > 1 ? "s" : ""}`, "data-value": String(value),
      onclick: () => { state.rating = state.rating === value ? 0 : value; paint(); save(); } }, "★")));
  const favorite = el("button", { type: "button", class: "ghost recipe-favorite", "aria-pressed": "false", onclick: () => { state.favorite = !state.favorite; paint(); save(); } }, "♡ Favorite");

  function paint() {
    servingsOut.textContent = String(state.servings);
    for (const button of system.children) button.setAttribute("aria-pressed", String(button.dataset.system === state.system));
    for (const button of stars.children) button.setAttribute("aria-checked", String(Number(button.dataset.value) <= state.rating));
    favorite.setAttribute("aria-pressed", String(state.favorite));
    favorite.textContent = state.favorite ? "♥ Favorite" : "♡ Favorite";
    const items = shown();
    let index = -1;
    list.replaceChildren(...items.map((item, position) => {
      if (item.kind === "group") return el("li", { class: "recipe-ingredient-group", role: "presentation", text: item.name });
      index = position;
      const at = index;
      const swap = substitution(item.name);
      const groupHead = item.group && item.group !== items[position - 1]?.group ? el("li", { class: "recipe-ingredient-group", role: "presentation", text: item.group }) : null;
      const box = el("input", { type: "checkbox", checked: state.checked.includes(at), "aria-label": ingredientLine(item),
        onchange: () => { state.checked = box.checked ? [...new Set([...state.checked, at])] : state.checked.filter(entry => entry !== at); save(); } });
      const amount = item.quantity == null ? "" : formatQuantity(item.quantity, item.unit) + (item.max != null ? `–${formatQuantity(item.max, item.unit)}` : "");
      const row = el("li", { class: "recipe-ingredient" }, el("label", {}, box,
        el("span", { class: "recipe-ingredient-text" }, amount ? el("strong", { class: "recipe-amount", text: [amount, item.unit].filter(Boolean).join(" ") }) : null,
          amount ? ` ${item.name}${item.note ? `, ${item.note}` : ""}` : item.text)),
      item.gentle ? el("span", { class: "recipe-tag", title: "Seasoning and leavening scale more gently. Taste and adjust." }, "to taste") : null,
      swap ? el("details", { class: "recipe-swap" }, el("summary", {}, "Swap"), el("p", { text: swap })) : null);
      return groupHead ? [groupHead, row] : row;
    }).flat());
    scaledNote.hidden = state.servings === written;
    scaledNote.textContent = `Scaled from ${written} to ${state.servings}. Cooking times and temperatures stay the same; check doneness as you go.`;
  }
  function paintTimers() {
    for (const chip of chips) chip.paint();
    const ready = new Date(Date.now() + timeline.total * 60000);
    readyBy.textContent = timeline.total ? `Start now and it's ready about ${timeOfDay(ready)}.` : "";
    overlay?.paintTimers();
  }

  const view = { isConnected: () => article.isConnected, paint: () => { paintTimers(); paintRun(); }, paintTimers };
  live.add(view);
  listen();
  paint();
  paintTimers();
  paintRun();
  // The recipe opens as itself; Cook along waits for its button (an old
  // link's cook=1 no longer jumps into the step-by-step view).
  return el("div", { class: "recipe" },
    hero,
    el("header", { class: "recipe-head" },
      el("p", { class: "recipe-eyebrow" }, el("span", { text: "Recipe" }), appendix.cuisine?.[0] ? el("span", { text: appendix.cuisine[0] }) : null,
        rating ? el("span", { class: "recipe-stars", title: rating.count ? `${rating.count.toLocaleString()} ratings on ${spec.source?.site || "the site"}` : "" },
          `★ ${rating.value}${rating.count ? ` (${rating.count.toLocaleString()})` : ""}`) : null),
      spec.title ? el("h2", { class: "recipe-title", text: spec.title }) : null,
      spec.description ? el("p", { class: "recipe-description", text: spec.description }) : null),
    facts, controls, scaledNote, runBar,
    el("div", { class: "recipe-columns" },
      el("section", { class: "recipe-section recipe-ingredients-section", "aria-label": "Ingredients" },
        el("h3", { class: "recipe-heading", text: "Ingredients" }), list,
        el("div", { class: "recipe-actions" }, copyList, addList)),
      el("section", { class: "recipe-section recipe-method", "aria-label": "Method" },
        el("h3", { class: "recipe-heading", text: "Method" }), method)),
    timeline.entries.length > 1 ? el("section", { class: "recipe-section recipe-timeline-section", "aria-label": "Timeline" },
      el("h3", { class: "recipe-heading" }, "Timeline", el("span", { class: "recipe-heading-note",
        text: `About ${durationText(timeline.total)} start to finish, ${durationText(Math.max(1, timeline.active))} of it hands-on` })),
      timelineNode, readyBy) : null,
    appendixNode,
    el("footer", { class: "recipe-foot" }, stars, favorite,
      spec.source?.url ? el("a", { href: spec.source.url, target: "_blank", rel: "noreferrer", class: "recipe-source" }, `Original on ${spec.source.site || "the web"}`) : null));
}

/** One line of steps in order, each sized to its time: hands-off time
 * hatched, the step you're on in lime. It wraps onto a second line only when
 * the steps don't fit the width (each needs room for its number); it never
 * stacks steps into lanes. */
function timelineView(timeline, steps, el) {
  const segments = timelineSegments(timeline);
  const items = segments.map(segment => {
    const step = steps[segment.index];
    const time = `${segment.estimated ? "~" : ""}${durationText(segment.duration)}`;
    return el("span", { class: "recipe-timeline-bar", "data-kind": segment.kind, "data-entry": String(segment.index),
      style: `--share: ${segment.share.toFixed(4)}`,
      title: `Step ${segment.index + 1}: ${step.text.slice(0, 120)}${step.text.length > 120 ? "…" : ""}\n${segment.estimated ? "About " : ""}${durationText(segment.duration)}${segment.passive ? ", hands-off" : ""}` },
      el("span", { class: "recipe-timeline-step", text: String(segment.index + 1) }),
      el("span", { class: "recipe-timeline-label", text: time }));
  });
  const legend = el("div", { class: "recipe-timeline-legend" },
    el("span", { "data-kind": "active" }, "Hands-on"), el("span", { "data-kind": "passive" }, "Hands-off"), el("span", { "data-kind": "estimated" }, "Estimated"));
  return el("div", { class: "recipe-timeline", role: "img", "aria-label": `Timeline: ${segments.map(segment => `step ${segment.index + 1}, ${durationText(segment.duration)}${segment.passive ? " hands-off" : ""}`).join("; ")}` },
    el("div", { class: "recipe-timeline-line", style: `--steps: ${segments.length}` }, ...items), legend);
}

function appendixView(spec, appendix, el) {
  const block = (title, items, className = "") => items?.length ? el("section", { class: `recipe-appendix-block ${className}` },
    el("h4", { text: title }), el("ul", {}, items.map(item => el("li", { text: item })))) : null;
  const nutrition = appendix.nutrition ?? (spec.nutrition?.calories ? { rows: [["Calories", spec.nutrition.calories]], serving: "" } : null);
  const nutritionNode = nutrition?.rows?.length ? el("section", { class: "recipe-appendix-block recipe-nutrition" },
    el("h4", { text: "Nutrition" }),
    el("p", { class: "recipe-appendix-note", text: `Per ${nutrition.serving && !/^(1|one) serving$/i.test(nutrition.serving) ? nutrition.serving : "serving"}, as the site gives it; an estimate, not measured.` }),
    el("table", {}, el("tbody", {}, nutrition.rows.map(([label, value]) => el("tr", {}, el("th", { scope: "row", text: label }), el("td", { text: value })))))) : null;
  const details = [
    ["Cuisine", (appendix.cuisine ?? []).join(", ")], ["Course", (appendix.course ?? []).join(", ")], ["Diet", (appendix.diet ?? []).join(", ")],
    ["Method", appendix.cookingMethod], ["Author", spec.author],
    ["Rating", appendix.rating ? `★ ${appendix.rating.value} of 5${appendix.rating.count ? `, ${appendix.rating.count.toLocaleString()} ratings` : ""}` : ""],
    ["Published", appendix.published], ["Keywords", (appendix.keywords ?? []).join(", ")],
  ].filter(([, value]) => value);
  const detailsNode = details.length || spec.source?.url ? el("section", { class: "recipe-appendix-block recipe-details" },
    el("h4", { text: "Details" }),
    el("dl", {}, details.flatMap(([label, value]) => [el("dt", { text: label }), el("dd", { text: value })]),
      spec.source?.url ? [el("dt", { text: "Source" }), el("dd", {}, el("a", { href: spec.source.url, target: "_blank", rel: "noreferrer", text: spec.source.site || spec.source.url }))] : [])) : null;
  const parts = [block("Notes", appendix.notes), block("Storage and make-ahead", appendix.storage), block("Swaps", appendix.substitutions),
    block("Equipment", appendix.equipment), nutritionNode, detailsNode].filter(Boolean);
  if (!parts.length) return null;
  return el("section", { class: "recipe-section recipe-appendix", "aria-label": "Appendix" }, el("h3", { class: "recipe-heading", text: "Appendix" }),
    el("div", { class: "recipe-appendix-grid" }, parts));
}

/** Cook along: one step at a time in large type, its timers, and where the
 * run is. The run continues when this closes (Esc or Close). */
function cookingView({ steps, el, runOf, go, stop, chipsFor, remaining, onClose }) {
  const count = el("p", { class: "cooking-count" });
  const section = el("p", { class: "cooking-section" });
  const text = el("p", { class: "cooking-step" });
  const timers = el("div", { class: "cooking-timer" });
  const progress = el("div", { class: "cooking-progress", "aria-hidden": "true" }, steps.map(() => el("span")));
  const ready = el("p", { class: "cooking-ready" });
  const back = el("button", { type: "button", onclick: () => move(-1) }, glyph("previous"), "Previous");
  const next = el("button", { type: "button", class: "primary", onclick: () => move(1) }, "Next", glyph("next"));
  const node = el("div", { class: "cooking-mode", role: "dialog", "aria-modal": "true", "aria-label": "Cook along" },
    el("div", { class: "cooking-top" }, count, el("div", { class: "cooking-top-actions" },
      el("button", { type: "button", class: "ghost", onclick: () => { stop(); } }, "End"),
      el("button", { type: "button", class: "ghost cooking-close", onclick: () => close() }, "Close"))),
    progress, el("div", { class: "cooking-card", tabindex: "0", role: "region", "aria-label": "Step" }, section, text), timers, ready, el("div", { class: "cooking-nav" }, back, next));
  let shownStep = -1;
  const index = () => runOf()?.step ?? 0;
  function move(delta) {
    const target = index() + delta;
    if (target >= steps.length) { stop(); return; }
    go(Math.max(0, target));
  }
  function paint() {
    const run = runOf();
    if (!run) { close(); return; }
    const step = steps[run.step];
    count.textContent = `Step ${run.step + 1} of ${steps.length}`;
    section.textContent = step.section ?? "";
    section.hidden = !step.section;
    if (shownStep !== run.step) {
      text.textContent = step.text;
      text.dataset.size = stepSize(step.text);
      // Each step starts at its top; a long one scrolls inside the card.
      text.parentNode.scrollTop = 0;
      // The step's timers, as large buttons that mirror the ones in the method.
      timers.replaceChildren(...chipsFor(run.step).map(chip => {
        const mirror = el("button", { type: "button", class: "recipe-timer cooking-timer-button", onclick: () => chip.node.querySelector(".recipe-timer").click() });
        mirror.limaChip = chip;
        return el("span", { class: "recipe-timer-wrap" }, mirror,
          el("button", { type: "button", class: "recipe-timer-reset", "aria-label": "Reset timer", onclick: () => chip.node.querySelector(".recipe-timer-reset").click() }, glyph("undo")));
      }));
      shownStep = run.step;
      next.focus();
    }
    [...progress.children].forEach((dot, position) => { dot.toggleAttribute("data-done", position < run.step); dot.toggleAttribute("data-current", position === run.step); });
    back.disabled = run.step === 0;
    next.replaceChildren(run.step === steps.length - 1 ? "Finish" : "Next", run.step === steps.length - 1 ? glyph("check") : glyph("next"));
    paintTimers();
  }
  function paintTimers() {
    for (const wrap of timers.children) {
      const mirror = wrap.firstChild;
      const source = mirror.limaChip.node.querySelector(".recipe-timer");
      mirror.dataset.state = source.dataset.state;
      mirror.replaceChildren(...[...source.childNodes].map(child => child.cloneNode(true)));
      wrap.lastChild.hidden = source.dataset.state === "idle";
    }
    const run = runOf();
    const minutes = run ? remaining(run.step) : 0;
    ready.textContent = minutes > 0 ? `About ${durationText(minutes)} to go, ready around ${timeOfDay(new Date(Date.now() + minutes * 60000))}.` : "";
  }
  const keys = event => {
    if (event.key === "Escape") { event.preventDefault(); close(); }
    else if (event.key === "ArrowRight") { event.preventDefault(); move(1); }
    // A long step scrolls in its card from the keyboard too.
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); text.parentNode.scrollBy({ top: (event.key === "ArrowDown" ? 1 : -1) * 80 }); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); move(-1); }
  };
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    node.remove();
    document.removeEventListener("keydown", keys, true);
    onClose();
  }
  document.addEventListener("keydown", keys, true);
  document.body.append(node);
  paint();
  return { paint, paintTimers, close };
}

// rich-content.js renders ```recipe blocks with this.
renderers.recipe = recipeBlock;
