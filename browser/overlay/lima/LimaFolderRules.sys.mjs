import { matchesFolderRule, normalizeFolderRule } from "resource://lima-ui/folder-rules.sys.mjs";
import { tabURL } from "resource://lima/LimaTabs.sys.mjs";
import { sidebarCard } from "resource://lima/LimaSidebar.sys.mjs";

const PREF = "lima.folders.rules";
const CORRECTIONS = "lima.folders.filingCorrections";
const HTML = "http://www.w3.org/1999/xhtml";

function saved() {
  try { return new Map(JSON.parse(Services.prefs.getStringPref(PREF, "[]"))); }
  catch { return new Map(); }
}

export function allowsFolderRules(folder) {
  return folder?.isZenFolder && !folder.isLiveFolder;
}

export function matchingRules(win) {
  return [...saved()].flatMap(([id, rule]) => {
    const folder = win.document.getElementById(id);
    return allowsFolderRules(folder) && folder.closest("zen-workspace")?.id === win.gZenWorkspaces.activeWorkspace ?
      [{ folder, rule }] : [];
  });
}

/** Count deliberate drops to the same folder locally and offer a rule after
 * two separate moves. Opening or dismissing the offer leaves filing unchanged. */
export function recordManualFiling(folder, tabs) {
  if (!allowsFolderRules(folder) || saved().has(folder.id)) return null;
  const domains = tabs.map(tab => {
    try {
      const url = new URL(tabURL(tab));
      return /^https?:$/.test(url.protocol) ? url.hostname : "";
    } catch { return ""; }
  });
  const domain = domains[0];
  if (!domain || !domains.every(host => host === domain)) return null;
  const key = JSON.stringify([folder.id, domain]);
  let counts;
  try { counts = new Map(JSON.parse(Services.prefs.getStringPref(CORRECTIONS, "[]"))); }
  catch { counts = new Map(); }
  const count = (counts.get(key) ?? 0) + 1;
  counts.delete(key);
  counts.set(key, count);
  Services.prefs.setStringPref(CORRECTIONS, JSON.stringify([...counts].slice(-50)));
  return count === 2 ? domain : null;
}

export function openFolderRules(win, folder, defaults = {}) {
  if (!allowsFolderRules(folder)) return;
  const doc = win.document;
  const card = sidebarCard(win, { label: "Folder Rules" });
  if (!card) return;
  const rule = saved().get(folder.id) ?? defaults;
  const element = (tag, text = "") => {
    const node = doc.createElementNS(HTML, tag);
    node.textContent = text;
    return node;
  };

  const form = element("form");
  const fields = new Map();
  const status = element("p");
  status.setAttribute("role", "status");
  for (const [key, text, example, max] of [
    ["domain", "Domain", "example.com", 253], ["address", "URL pattern", "https://example.com/docs/*", 300],
    ["title", "Title contains", "Reference", 120],
  ]) {
    const label = element("label", text);
    const field = element("input");
    field.value = rule[key] ?? "";
    field.placeholder = example;
    field.maxLength = max;
    label.append(field);
    form.append(label);
    fields.set(key, field);
  }

  let preview;
  const buttons = element("div");
  buttons.className = "lima-action-buttons";
  const previewButton = element("button", "Preview");
  const enable = element("button", "Enable Rule");
  enable.type = "button";
  enable.disabled = true;
  form.addEventListener("input", () => {
    preview = null;
    enable.disabled = true;
    status.textContent = "";
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    try {
      preview = normalizeFolderRule(Object.fromEntries([...fields].map(([key, field]) => [key, field.value])));
      const tabs = [...win.gBrowser.tabs].filter(tab => !tab.closing && !tab.pinned && !tab.group && !tab.selected &&
        !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab") &&
        matchesFolderRule({ url: tabURL(tab), title: tab.label }, preview));
      status.textContent = tabs.length ? tabs.length + " matching tabs. " + tabs.slice(0, 4).map(tab => tab.label).join(" · ") :
        "There are no matching tabs in this window.";
      enable.disabled = false;
    } catch (error) { status.textContent = error.message; }
  });

  enable.addEventListener("click", () => {
    if (!preview || !allowsFolderRules(folder) || !folder.isConnected) return;
    const rules = saved();
    rules.set(folder.id, preview);
    Services.prefs.setStringPref(PREF, JSON.stringify([...rules]));
    card.close();
  });
  const remove = element("button", "Remove Rule");
  remove.type = "button";
  remove.hidden = !saved().has(folder.id);
  remove.addEventListener("click", () => {
    const rules = saved();
    rules.delete(folder.id);
    Services.prefs.setStringPref(PREF, JSON.stringify([...rules]));
    card.close();
  });

  buttons.append(previewButton, enable, remove);
  form.className = "lima-folder-rule-form";
  form.append(status, buttons);
  card.paint(element("strong", "Folder Rules for " + folder.label),
    element("span", "Enabled rules file matching loose tabs when you run Cleanup."), form);
  card.popIn();
  fields.get("domain").focus();
}
