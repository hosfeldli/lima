/* Settings → Appearance: a small Lima window at the top of the page that
 * shows your appearance settings before you leave it. It follows the theme,
 * sidebar width, tab size, tab domains, folder guides and close buttons as
 * you change them below (each control announces its value with a
 * "lima-appearance" event), and the real sidebar changes as it always did. */
import { bridge, el, icon } from "./lib.js";

const TABS = [
  { glyph: "web", title: "Lima — Release notes", domain: "lima.liamhosfeld.com" },
  { glyph: "note", title: "Trip ideas", domain: "Notebook", selected: true },
  { glyph: "globe", title: "Weather · San Francisco", domain: "open-meteo.com" },
];
const FOLDER = [{ glyph: "code", title: "Pull requests", domain: "github.com" }, { glyph: "file", title: "Design review", domain: "docs.example.com" }];

/** Applies one or more appearance values to a preview node (pure DOM, so it
 * is easy to test): theme (system, light, dark), width (px), tabHeight
 * (px), showDomains, showGuides, closeButtons (hover, always, never). */
export function paintPreview(node, values) {
  const state = Object.assign(node.limaPreview ??= { theme: "system", width: 248, tabHeight: 28, showDomains: false, showGuides: true, closeButtons: "hover" }, values);
  const dark = state.theme === "dark" || (state.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  node.setAttribute("lima-theme", dark ? "dark" : "light");
  // The preview is a third of real size, so the sidebar's share of the window reads true.
  node.style.setProperty("--pv-sidebar", `${Math.round(Math.min(360, Math.max(200, Number(state.width) || 248)) * 0.62)}px`);
  node.style.setProperty("--pv-row", `${Math.round((Number(state.tabHeight) || 28) * 0.78 + 3)}px`);
  node.dataset.domains = String(!!state.showDomains);
  node.dataset.guides = String(!!state.showGuides);
  node.dataset.close = state.closeButtons ?? "hover";
  return state;
}

function tab({ glyph, title, domain, selected }, inFolder = false) {
  return el("div", { class: `pv-tab${selected ? " selected" : ""}${inFolder ? " in-folder" : ""}` }, icon(glyph, "icon pv-favicon"),
    el("span", { class: "pv-words" }, el("span", { class: "pv-title", text: title }), el("span", { class: "pv-domain", text: domain })),
    el("span", { class: "pv-close", "aria-hidden": "true" }, icon("close")));
}

/** The preview card. Its controls live in the cards below it. */
export function appearancePreview() {
  const frame = el("div", { class: "appearance-preview", "aria-hidden": "true" },
    el("div", { class: "pv-sidebar" },
      el("div", { class: "pv-lights" }, el("i"), el("i"), el("i")),
      el("div", { class: "pv-search" }, icon("search"), el("span", { text: "Search, enter an address or run a command" })),
      el("div", { class: "pv-essentials" }, ["github", "calendar", "inbox"].map(glyph => el("span", {}, icon(glyph)))),
      el("div", { class: "pv-folder" }, icon("folder"), el("span", { text: "Work" })),
      el("div", { class: "pv-folder-tabs" }, FOLDER.map(item => tab(item, true))),
      el("div", { class: "pv-header" }, el("span", { text: "Tabs" }), el("span", { text: "Clear All" })),
      TABS.map(item => tab(item))),
    el("div", { class: "pv-page" }, el("i", { class: "pv-line wide" }), el("i", { class: "pv-line" }), el("i", { class: "pv-line short" }),
      el("i", { class: "pv-block" }), el("i", { class: "pv-line" }), el("i", { class: "pv-line short" })));
  paintPreview(frame, {});
  document.addEventListener("lima-appearance", event => paintPreview(frame, event.detail ?? {}));
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => paintPreview(frame, {}));
  bridge.browser("sidebarPrefs", {}).then(prefs => paintPreview(frame, {
    width: prefs?.width, showDomains: prefs?.showDomains, showGuides: prefs?.showGuides, closeButtons: prefs?.closeButtons })).catch(() => {});
  bridge.browser("browsingPrefs", {}).then(prefs => paintPreview(frame, { tabHeight: prefs?.tabHeight ?? 28 })).catch(() => {});
  return el("section", { class: "card appearance-preview-card" }, el("h2", { text: "Preview" }), frame,
    el("p", { class: "muted", text: "Shows your choices below as you make them." }));
}

/** Tells the preview about a change: `appearanceChanged({ width: 280 })`. */
export function appearanceChanged(detail) {
  document.dispatchEvent(new CustomEvent("lima-appearance", { detail }));
}
