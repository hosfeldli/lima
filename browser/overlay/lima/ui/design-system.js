/* The Design System reference (about:lima?page=design): theme.css's tokens
 * (their names generated from theme.css, their values read live), the icon
 * family, the toast, the motion timings with a demo of each, and the page
 * components, in whichever theme Lima is in. The written version is
 * docs/architecture/design-system.md. */
import { el, icon, setPage } from "./lib.js";
import { ICONS } from "./icons.js";
import { THEME_TOKENS } from "./theme-tokens.js";
import { SINK, SPRING, SETTLE } from "./motion.sys.mjs";

/** Groups for theme.css's tokens, by name. Anything new lands in "Other". */
export const TOKEN_GROUPS = [
  ["Colour", /^--lima-(bg|sidebar|surface|elevated|border|fg|secondary|muted|accent.*|success|warning|error|info|focus|scrim)$/],
  ["Signal (lime, only when Lima acts)", /^--lima-signal/],
  ["Shape and depth", /^--lima-(radius.*|panel-radius|hairline|.*shadow)$/],
  ["Type", /^--lima-(font|text-.*)$/],
  ["Sizes", /^--lima-(row|sidebar-(width|min|max))$/],
  ["States", /^--lima-(state-.*|focus-ring)$/],
  ["Motion", /^--lima-(ease.*|motion-.*)$/],
];

/** Every --lima-* token theme.css defines, in the order it's written
 * (theme-tokens.js, generated from theme.css by bundle_ui.py). */
export const themeTokens = () => [...THEME_TOKENS];

export function groupTokens(names) {
  const groups = TOKEN_GROUPS.map(([label]) => [label, []]);
  const other = [];
  for (const name of names) {
    const index = TOKEN_GROUPS.findIndex(([, pattern]) => pattern.test(name));
    (index < 0 ? other : groups[index][1]).push(name);
  }
  if (other.length) groups.push(["Other", other]);
  return groups.filter(([, list]) => list.length);
}

/** The page's own scale (prism.css), which maps onto the theme tokens. */
const PAGE_SCALE = [
  ["Type ramp (1.2)", ["--t-xs", "--t-sm", "--t-md", "--t-lg", "--t-xl", "--t-2xl"]],
  ["Spacing", ["--s1", "--s2", "--s3", "--s4", "--s5", "--s6"]],
];

/** The named moves, their durations (ms) and curves: what LimaSidebarMotion,
 * LimaMotion (motion.sys.mjs) and LimaToast use. */
export const MOTIONS = [
  { name: "open", ms: 140, ease: "settle", use: "Opening and closing a folder or a tab" },
  { name: "move", ms: 180, ease: "settle", use: "An ordinary move in the sidebar" },
  { name: "return", ms: 200, ease: "settle", use: "Undo: rows come back where they were" },
  { name: "gather", ms: 220, ease: "settle", use: "Cleanup and grouping: rows travel into their groups, 24 ms apart (at most 120 ms)" },
  { name: "sweep", ms: 220, ease: "exit", use: "Clear All: the cleared rows rise away as one block" },
  { name: "pop in", ms: 560, ease: "spring", use: "A toast or card rising in (about 8% overshoot, one small rebound)" },
  { name: "sink away", ms: 220, ease: "sink", use: "A toast or card leaving" },
];
const CURVES = { settle: SETTLE, exit: "cubic-bezier(.5, 0, .75, .2)", spring: SPRING, sink: SINK };

const value = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const isColour = text => /^(#|rgb|hsl|color-mix|oklch|lab\()/i.test(text);

function tokenRow(name) {
  const current = value(name);
  let sample = "";
  if (isColour(current)) sample = el("span", { class: "ds-swatch", style: `background: var(${name})` });
  else if (/radius/.test(name)) sample = el("span", { class: "ds-radius", style: `border-radius: var(${name})` });
  else if (/shadow/.test(name)) sample = el("span", { class: "ds-shadow", style: `box-shadow: var(${name})` });
  else if (/hairline/.test(name)) sample = el("span", { class: "ds-swatch", style: `background: var(${name})` });
  else if (/focus-ring/.test(name)) sample = el("span", { class: "ds-radius", style: `box-shadow: var(${name})` });
  else if (/^--lima-state-(hover|pressed|selected)/.test(name)) sample = el("span", { class: "ds-swatch", style: `background: var(${name})` });
  else if (/^--lima-text-/.test(name)) sample = el("span", { class: "ds-type", style: `font-size: var(${name})`, text: "Aa" });
  return el("li", { class: "ds-token" }, el("span", { class: "ds-sample" }, sample),
    el("code", { text: name }), el("span", { class: "ds-value", text: current || "—" }));
}

function section(id, title, intro, ...body) {
  return el("section", { class: "ds-section", id, "aria-labelledby": `${id}-title` },
    el("h2", { id: `${id}-title`, text: title }), intro ? el("p", { class: "muted", text: intro }) : "", ...body);
}

function tokensSection() {
  const groups = groupTokens(themeTokens());
  return section("tokens", "Tokens", "Every colour, shape, size, state and timing is a token in theme.css. Light and dark share the names; this page reads the values Lima is using now.",
    ...groups.map(([label, names]) => el("div", { class: "ds-group" }, el("h3", { text: label }), el("ul", { class: "ds-tokens" }, names.map(tokenRow)))),
    ...PAGE_SCALE.map(([label, names]) => el("div", { class: "ds-group" }, el("h3", { text: `Pages: ${label}` }),
      el("ul", { class: "ds-tokens" }, names.map(name => el("li", { class: "ds-token" },
        el("span", { class: "ds-sample" }, name.startsWith("--t") ? el("span", { class: "ds-type", style: `font-size: var(${name})`, text: "Aa" })
          : el("span", { class: "ds-space", style: `inline-size: var(${name})` })),
        el("code", { text: name }), el("span", { class: "ds-value", text: value(name) })))))));
}

function iconsSection() {
  const names = Object.keys(ICONS).sort();
  const filter = el("input", { type: "search", class: "ds-filter", placeholder: "Find an icon", "aria-label": "Find an icon" });
  const grid = el("ul", { class: "ds-icons" }, names.map(name => el("li", { "data-name": name, title: name }, icon(name), el("span", { text: name }))));
  filter.addEventListener("input", () => {
    const query = filter.value.trim().toLowerCase();
    for (const item of grid.children) item.hidden = !!query && !item.dataset.name.includes(query);
  });
  return section("icons", `Icons (${names.length})`, "One 24-unit line set drawn at 16 px with a 1.7 stroke, round caps and joins, in the ink of whatever holds it (context-stroke), so there are no light and dark files. Add a shape to icons.json; the repack makes icons.js and the SVG files.",
    filter, grid);
}

function toastSection() {
  const card = (title, detail, actions, tone = "ok") => el("div", { class: "ds-toast", "data-tone": tone, role: "img", "aria-label": `Example toast: ${title}` },
    el("p", { class: "ds-toast-copy" }, el("strong", { text: title }), detail ? el("span", { text: detail }) : ""),
    el("span", { class: "ds-toast-actions" }, actions), el("span", { class: "ds-toast-close" }, icon("close")));
  return section("toast", "Toast", "Every Lima action reports in one toast at the foot of the sidebar: what happened in a few words, a count, and Undo, the one button in lime. It lasts 6 seconds (longer while pointed at or focused), at most two show at once, and a failure or a question stays until you close it. Use LimaToast's showToast and ask; never make another.",
    el("div", { class: "ds-toasts" },
      card("18 tabs cleared", "1 call kept", el("span", { class: "ds-undo", text: "Undo" })),
      card("Grouped 12 tabs", "4 groups", el("span", { class: "ds-undo", text: "Undo" })),
      card("Couldn't save the note", "The disk is full", el("span", { class: "ds-plain", text: "Retry" }), "bad"),
      card("Close 9 tabs in Research?", "", [el("span", { class: "ds-plain", text: "Cancel" }), el("span", { class: "ds-primary", text: "Close" })], "ask")));
}

function motionSection() {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const rows = MOTIONS.map(motion => {
    const dot = el("span", { class: "ds-dot" });
    const play = el("button", { type: "button", class: "ghost", "aria-label": `Play ${motion.name}` }, icon("play"), "Play");
    play.addEventListener("click", () => {
      // Under Reduce Motion Lima doesn't travel; the demo crossfades instead.
      if (reduce.matches) { dot.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120 }); return; }
      const leaving = motion.ease === "exit" || motion.ease === "sink";
      dot.animate(leaving ? [{ transform: "none", opacity: 1 }, { transform: "translateX(160px)", opacity: 0 }]
        : [{ transform: "none" }, { transform: "translateX(160px)" }], { duration: motion.ms, easing: CURVES[motion.ease], fill: "forwards" })
        .finished.then(animation => setTimeout(() => animation.cancel(), 500), () => {});
    });
    return el("tr", {}, el("th", { scope: "row", text: motion.name }), el("td", { class: "ds-num", text: `${motion.ms} ms` }),
      el("td", {}, el("code", { text: motion.ease })), el("td", { text: motion.use }), el("td", { class: "ds-track" }, dot), el("td", {}, play));
  });
  return section("motion", "Motion", "Named moves, one engine. The change never waits for motion; under Reduce Motion nothing travels and things that come and go crossfade.",
    el("table", { class: "ds-table" }, el("thead", {}, el("tr", {}, ...["Move", "Time", "Curve", "Used for", "", ""].map(text => el("th", { scope: "col", text })))), el("tbody", {}, rows)),
    el("p", { class: "muted ds-curves" }, "Curves: settle ", el("code", { text: SETTLE }), ", exit ", el("code", { text: CURVES.exit }), ", sink ", el("code", { text: SINK }), ", spring ", el("code", { text: "linear(…)" }), " (motion.sys.mjs)."));
}

function componentsSection() {
  const sample = (label, ...content) => el("div", { class: "ds-sample-block" }, el("h3", { text: label }), el("div", { class: "ds-specimen" }, ...content));
  return section("components", "Components", "Lima's pages use these and nothing bespoke. Rows and controls have 8 px corners, sheets 12 px, free-floating panels 14 px; separators are hairlines, not cards.",
    sample("Buttons", el("div", { class: "row" },
      el("button", { type: "button", class: "primary" }, "Primary"), el("button", { type: "button" }, "Default"),
      el("button", { type: "button", class: "ghost" }, "Ghost"), el("button", { type: "button", class: "danger" }, "Delete"),
      el("button", { type: "button", class: "icon-only", "aria-label": "Search" }, icon("search")), el("button", { type: "button", disabled: true }, "Disabled"))),
    sample("Fields", el("div", { class: "row" }, el("input", { type: "text", placeholder: "A text field", "aria-label": "Example field" }),
      el("select", { "aria-label": "Example menu" }, el("option", { text: "A menu" }), el("option", { text: "Another" })))),
    sample("Switch (Settings)", el("div", { class: "settings-pane" },
      el("label", { class: "setting-check" }, el("input", { type: "checkbox", checked: true }), el("span", { text: "On" })),
      el("label", { class: "setting-check" }, el("input", { type: "checkbox" }), el("span", { text: "Off" })))),
    sample("Notices", el("div", { class: "notice ok", text: "Saved to this Mac." }), el("div", { class: "notice", text: "A plain notice." }),
      el("div", { class: "notice bad", text: "Something went wrong. Your draft is kept." })),
    sample("Keys", el("p", {}, el("kbd", { text: "⌘" }), " ", el("kbd", { text: "K" }), " opens Lima Search.")),
    sample("Empty state", el("div", { class: "empty" }, "Nothing here yet.")),
    sample("Loading", el("div", { class: "skeleton" }), el("div", { class: "skeleton", style: "inline-size: 70%" })),
    sample("The signal (lime)", el("p", {}, el("span", { class: "ds-signal", text: "Undo" }), " ", el("span", { class: "ds-signal-dot", "aria-hidden": "true" }),
      " Only while a Lima feature acts: the broom at work, a folder rule matching, Undo. Never decorative and never on page content.")));
}

export function renderDesignSystem(app) {
  setPage("Design System", "lima");
  const contents = [["tokens", "Tokens"], ["icons", "Icons"], ["toast", "Toast"], ["motion", "Motion"], ["components", "Components"]];
  app.replaceChildren(el("main", { class: "page ds-page" },
    el("header", { class: "ds-header" }, el("h1", { text: "Design System" }),
      el("p", { class: "muted", text: "The parts every Lima screen is made of, in the theme you're using. Change them in theme.css, icons.json, LimaToast and the motion modules, and this page follows." }),
      el("nav", { class: "ds-contents", "aria-label": "Sections" }, contents.map(([id, label]) => el("a", { href: `#${id}`, text: label })))),
    tokensSection(), iconsSection(), toastSection(), motionSection(), componentsSection()));
}
