/* Settings → Sidebar cards. The browser validates and persists the values. */
import { bridge, el } from "./lib.js";
import { appearanceChanged } from "./settings-preview.js";

export function sidebarFeatureCards() {
  const status = el("p", { class: "muted", role: "status", hidden: true });
  const checkbox = (label, detail) => {
    const input = el("input", { type: "checkbox", disabled: true });
    return [input, el("label", { class: "row appearance-checkbox setting-check" }, input,
      el("span", {}, el("strong", { text: label }), detail ? el("small", { class: "muted", text: detail }) : null))];
  };
  const [previews, previewRow] = checkbox("Tab previews", "A picture of a tab when the pointer rests on it.");
  const [domains, domainRow] = checkbox("Show tab domains", "Show the website below its title when the row is tall enough.");
  const [guides, guideRow] = checkbox("Show folder guides");
  const [lazy, lazyRow] = checkbox("Render large tab lists on demand", "When 80 or more tabs are open, defer drawing rows outside the sidebar viewport.");
  const close = el("select", { disabled: true }, [
    ["hover", "On hover or keyboard focus"], ["always", "Always"], ["never", "Never"],
  ].map(([value, text]) => el("option", { value, text })));
  const width = el("input", { type: "number", min: 200, max: 360, step: 1, disabled: true });
  // Tab height is the Tab size card above, with its preview.
  const controls = { width, tabPreviews: previews, showDomains: domains, showGuides: guides, lazyRows: lazy, closeButtons: close };
  const showStatus = message => {
    status.textContent = message;
    status.hidden = !message;
  };
  const writeValue = (control, value) => {
    if (control.type === "checkbox") control.checked = value === true;
    else control.value = value;
    // The preview at the top of Appearance follows along.
    const key = Object.keys(controls).find(name => controls[name] === control);
    if (key) appearanceChanged({ [key]: control.type === "checkbox" ? control.checked : control.value });
  };
  for (const [key, control] of Object.entries(controls)) {
    control.addEventListener("change", async () => {
      control.disabled = true;
      const value = control.type === "checkbox" ? control.checked : control === width ? Number(control.value) : control.value;
      try {
        const prefs = await bridge.browser("sidebarPrefs", { key, value });
        writeValue(control, prefs[key]);
        showStatus("");
      } catch {
        if (control.type === "checkbox") control.checked = !value;
        else control.value = control.dataset.saved;
        showStatus("Couldn't save this sidebar setting.");
      } finally {
        control.dataset.saved = control.value;
        control.disabled = false;
      }
    });
  }
  function paint(prefs) {
    for (const [key, control] of Object.entries(controls)) {
      writeValue(control, prefs[key]);
      control.dataset.saved = control.value;
      control.disabled = false;
    }
  }
  bridge.browser("sidebarPrefs", {}).then(paint).catch(() => showStatus("Couldn't load sidebar settings."));
  const restore = el("button", { onclick: async () => {
    try { paint(await bridge.browser("sidebarPrefs", { key: "restoreAppearance" })); showStatus(""); }
    catch { showStatus("Couldn't restore sidebar appearance."); }
  } }, "Restore defaults");
  return [
    ["Sidebar appearance", el("div", {}, el("label", { class: "row" }, "Sidebar width", width, "px"),
      previewRow, domainRow, guideRow, el("label", { class: "row" }, "Tab close buttons", close), lazyRow, restore, status)],
  ];
}
