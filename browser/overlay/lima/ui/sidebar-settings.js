/* Settings → Sidebar cards. The browser validates and persists the values. */
import { bridge, el } from "./lib.js";

export function sidebarFeatureCards() {
  const status = el("p", { class: "muted", role: "status", hidden: true });
  const checkbox = (label, detail) => {
    const input = el("input", { type: "checkbox", disabled: true });
    return [input, el("label", { class: "row appearance-checkbox setting-check" }, input,
      el("span", {}, el("strong", { text: label }), detail ? el("small", { class: "muted", text: detail }) : null))];
  };
  const [domains, domainRow] = checkbox("Show tab domains", "Show the website below its title when the row is tall enough.");
  const [shading, shadingRow] = checkbox("Shade expanded workspaces");
  const [guides, guideRow] = checkbox("Show folder guides");
  const [lazy, lazyRow] = checkbox("Render large tab trees on demand", "When 80 or more tabs are open, defer drawing rows outside the sidebar viewport.");
  const [workspaceFocus, focusRow] = checkbox("Focus a workspace on double-click", "Show one workspace in the sidebar. Use the breadcrumb to return.");
  const [workspaceSummaries, summariesRow] = checkbox("Show workspace summaries on hover", "Pause over a workspace to see its activity and latest result.");
  const [spaces, spacesRow] = checkbox("Show Spaces controls", "Organize tabs and workspaces in separate browser Spaces. Hiding the controls keeps your Spaces and their tabs.");
  const close = el("select", { disabled: true }, [
    ["hover", "On hover or keyboard focus"], ["always", "Always"], ["never", "Never"],
  ].map(([value, text]) => el("option", { value, text })));
  const density = el("select", { disabled: true }, [["22", "Compact"], ["28", "Balanced"], ["34", "Comfortable"], ["custom", "Custom"]]
    .map(([value, text]) => el("option", { value, text, disabled: value === "custom" })));
  const width = el("input", { type: "number", min: 200, max: 360, step: 1, disabled: true });
  const controls = { density, width, shadeWorkspaces: shading, showDomains: domains, showGuides: guides, lazyRows: lazy, closeButtons: close, workspaceFocus, workspaceSummaries, spaces };
  const showStatus = message => {
    status.textContent = message;
    status.hidden = !message;
  };
  const writeValue = (control, value) => {
    if (control.type === "checkbox") control.checked = value === true;
    else if (control === density) control.value = [22, 28, 34].includes(value) ? String(value) : "custom";
    else control.value = value;
  };
  for (const [key, control] of Object.entries(controls)) {
    control.addEventListener("change", async () => {
      control.disabled = true;
      const value = control.type === "checkbox" ? control.checked : control === width || control === density ? Number(control.value) : control.value;
      try {
        const prefs = await bridge.browser("sidebarPrefs", { key, value });
        writeValue(control, prefs[key]);
        showStatus("");
      } catch {
        if (control.type === "checkbox") control.checked = !value;
        else control.value = control.dataset.saved;
        showStatus("Couldn’t save this sidebar setting.");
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
  bridge.browser("sidebarPrefs", {}).then(paint).catch(() => showStatus("Couldn’t load sidebar settings."));
  const restore = el("button", { onclick: async () => {
    try { paint(await bridge.browser("sidebarPrefs", { key: "restoreAppearance" })); showStatus(""); }
    catch { showStatus("Couldn’t restore sidebar appearance."); }
  } }, "Restore defaults");
  return [
    ["Workspace layouts and colors", el("p", { class: "muted", text: "Right-click a workspace to choose Freeform, Grouped, or Compact and set its color." })],
    ["Sidebar appearance", el("div", {}, el("label", { class: "row" }, "Tab density", density), el("label", { class: "row" }, "Sidebar width", width, "px"),
      domainRow, guideRow, shadingRow, el("label", { class: "row" }, "Tab close buttons", close), lazyRow, restore, status)],
    ["Workspace focus", el("div", {}, focusRow, summariesRow)],
    ["Spaces", spacesRow],
  ];
}
