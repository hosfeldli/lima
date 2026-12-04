import { matchesFolderRule, normalizeFolderRule, pickRule } from "resource://lima-ui/folder-rules.sys.mjs";
import { tabURL } from "resource://lima/LimaTabs.sys.mjs";
import { sidebarCard } from "resource://lima/LimaSidebar.sys.mjs";
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
/* Folder Rules: a folder can file loose tabs that match a site, an address
 * pattern or words in the title, when you run Cleanup. A folder with a rule
 * carries a small accent dot, and lights up when a tab lands by its rule.
 * The editor shows the open tabs a rule would match before it's enabled.
 *
 * After you drag tabs from one site into the same folder a second time,
 * Lima offers once, in the toast, to remember that as a rule. "Not for This
 * Site" is permanent for that site. */

const PREF = "lima.folders.rules";
const CORRECTIONS = "lima.folders.filingCorrections";
const DECLINED = "lima.folders.ruleOffersDeclined";
const OFFERED = "lima.folders.ruleOffersMade";
const HTML = "http://www.w3.org/1999/xhtml";

function saved() {
  try { return new Map(JSON.parse(Services.prefs.getStringPref(PREF, "[]"))); }
  catch { return new Map(); }
}

function siteList(pref) {
  try { return new Set(JSON.parse(Services.prefs.getStringPref(pref, "[]"))); }
  catch { return new Set(); }
}

function addSite(pref, domain) {
  const sites = siteList(pref);
  sites.add(domain);
  Services.prefs.setStringPref(pref, JSON.stringify([...sites].slice(-500)));
}

export function allowsFolderRules(folder) {
  return folder?.isZenFolder && !folder.isLiveFolder;
}

export function hasFolderRule(folder) {
  return !!folder && saved().has(folder.id);
}

export function matchingRules(win) {
  return [...saved()].flatMap(([id, rule]) => {
    const folder = win.document.getElementById(id);
    return allowsFolderRules(folder) && folder.closest("zen-workspace")?.id === LimaZen.activeSpaceId(win) ?
      [{ folder, rule }] : [];
  });
}

/** Marks folders that have a rule (their accent dot), in every window. */
export function paintRuleFolders() {
  const rules = saved();
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    for (const folder of win.document.querySelectorAll("zen-folder")) folder.toggleAttribute("lima-rule", rules.has(folder.id));
  }
}

/** A tab just landed in `folder` by its rule: the folder lights for a moment. */
export function flashRuleFolder(win, folder) {
  if (!folder?.isConnected) return;
  folder.removeAttribute("lima-rule-hit");
  void folder.getBoundingClientRect();
  folder.setAttribute("lima-rule-hit", "");
  win.setTimeout(() => folder.removeAttribute("lima-rule-hit"), 950);
}

let observing = false;
/** Keeps the dots right as rules change and folders are restored. */
export function installFolderRules(win) {
  if (!observing) {
    observing = true;
    Services.prefs.addObserver(PREF, paintRuleFolders);
  }
  const paint = () => paintRuleFolders();
  win.addEventListener("TabGroupCreate", paint);
  LimaZen.ready(win).then(() => { paint(); win.setTimeout(paint, 1500); }, () => {});
}

/** Never offer a rule for this site again. */
export function declineRuleOffer(domain) {
  if (domain) addSite(DECLINED, domain);
}

/** Count deliberate drops to the same folder locally and offer a rule once,
 * after the second separate move from one site. Returns the site to offer,
 * or null. Opening or dismissing the offer leaves filing unchanged. */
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
  if (count !== 2 || siteList(DECLINED).has(domain) || siteList(OFFERED).has(domain)) return null;
  addSite(OFFERED, domain);
  return domain;
}

/** The open tabs a rule would file: loose temporary tabs in this window. */
function matchingTabs(win, rule) {
  return [...win.gBrowser.tabs].filter(tab => !tab.closing && !tab.pinned && !tab.group && !tab.selected &&
    !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab") && LimaZen.inActiveSpace(win, tab) &&
    matchesFolderRule({ url: tabURL(tab), title: tab.label }, rule));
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
  for (const [key, text, example, max] of [
    ["domain", "Site", "example.com", 253], ["address", "Address pattern", "https://example.com/docs/*", 300],
    ["title", "Title contains", "Reference", 120], ["except", "Except", "news.example.com, draft", 600],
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

  // The live preview: how many open tabs match, and the first few by name.
  const status = element("div");
  status.setAttribute("role", "status");
  status.className = "lima-folder-rule-status";
  let preview = null;
  const buttons = element("div");
  buttons.className = "lima-action-buttons";
  const previewButton = element("button", "Preview");
  previewButton.hidden = true;
  const enable = element("button", saved().has(folder.id) ? "Save Rule" : "Enable Rule");
  enable.type = "button";
  enable.className = "primary";
  enable.disabled = true;
  const show = () => {
    try {
      preview = normalizeFolderRule(Object.fromEntries([...fields].map(([key, field]) => [key, field.value])));
    } catch (error) {
      preview = null;
      enable.disabled = true;
      // Nothing typed yet isn't a mistake.
      status.replaceChildren([...fields.values()].some(field => field.value.trim()) ? element("span", error.message) : "");
      return;
    }
    const tabs = matchingTabs(win, preview);
    const count = element("span", tabs.length ? `${tabs.length} matching tab${tabs.length === 1 ? "" : "s"}` : "No open tabs match yet");
    const list = element("ul");
    list.className = "lima-folder-rule-matches";
    for (const tab of tabs.slice(0, 5)) {
      const item = element("li");
      const image = tab.getAttribute("image");
      if (image) { const icon = doc.createElementNS(HTML, "img"); icon.src = image; icon.alt = ""; item.append(icon); }
      item.append(element("span", tab.label));
      list.append(item);
    }
    // Another folder's rule that also takes some of them: the narrower rule
    // files a tab, and two equally narrow ones leave it where it is.
    const others = [...saved()].filter(([id]) => id !== folder.id)
      .map(([id, rule]) => ({ folder: doc.getElementById(id), rule })).filter(other => allowsFolderRules(other.folder));
    const elsewhere = new Set();
    for (const tab of tabs) {
      const plain = { url: tabURL(tab), title: tab.label };
      const rivals = others.filter(other => matchesFolderRule(plain, other.rule));
      if (!rivals.length) continue;
      const { chosen, conflict } = pickRule([{ folder, rule: preview }, ...rivals]);
      if (chosen?.folder !== folder) for (const other of chosen ? [chosen] : conflict) if (other.folder !== folder) elsewhere.add(other.folder.label);
    }
    const note = elsewhere.size ? element("span", `Some also match ${[...elsewhere].join(", ")}: a narrower rule files them, and equal rules leave them`) : "";
    if (note) note.className = "lima-folder-rule-conflict";
    status.replaceChildren(count, tabs.length ? list : "", note);
    enable.disabled = false;
  };
  let timer;
  form.addEventListener("input", () => {
    enable.disabled = true;
    win.clearTimeout(timer);
    timer = win.setTimeout(show, 160);
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    win.clearTimeout(timer);
    show();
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
  card.paint(element("strong", `Rule for ${folder.label}`),
    element("span", "Cleanup files matching tabs here."), form);
  card.popIn();
  if (Object.values(rule).some(Boolean)) show();
  fields.get("domain").focus();
}
