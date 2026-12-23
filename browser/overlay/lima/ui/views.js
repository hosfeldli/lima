import { appAccessSettings, appGrantSettings } from "./mcp-access.js";
import { automationsLink, downloadRuleSettings } from "./automations.js";
import { googleSettings, todaySettings } from "./today.js";
import { extensionSettings } from "./extensions-view.js";
import { adBlockSettings, blockedSiteSettings, dataDeletionSettings, learningSettings, siteDataSettings, siteDefaultSettings, sitePermissionSettings } from "./privacy.js";
import { SETTINGS_SECTIONS, SETTINGS_ICONS } from "./settings-sections.sys.mjs";
import { settingById, settingsMatching } from "./settings-index.sys.mjs";
import { INTERVAL_CHOICES, MAX_ITEM_CHOICES, UNLOAD_CHOICES } from "./live-tabs.sys.mjs";
import { animateDisclosures, pulse, slideIn, watchSaves } from "./settings-motion.js";
import { appearancePreview } from "./settings-preview.js";
import { UTILITY_SHORTCUTS, utilityLayout } from "./sidebar-appearance.sys.mjs";
/* Smaller Lima surfaces, each its own tab. */
import { deviceFailure } from "./device-check.sys.mjs";
import { openReportIssue, reportIssueButton } from "./report-issue.js";
import { reliabilityFlagSettings, reliabilitySnapshotSettings } from "./reliability.js";
import { storageCleanupSettings, syncSettings } from "./sync-settings.js";
import { bar, bridge, call, el, errorText, icon, limaMark, markdown, onEvent, prefs, relativeTime, setPage, viewTransition } from "./lib.js";
import { notesSettings } from "./notes.js";
import { containerSettings, containerStorage } from "./containers-settings.js";
import { handoffSettings, watchSettings } from "./page-parts-settings.js";
import { recallSettings } from "./recall-settings.js";
import { resultView } from "./components.js";
import { sidebarFeatureCards } from "./sidebar-settings.js";
import { browserSettingCards } from "./browser-settings-view.js";
import { companion, setCompanionState } from "./companion.js";
import { lengthFromStatus, newPINSteps, pinDots } from "./pin-entry.sys.mjs";

const page = (...children) => el("div", { class: "page narrow" }, ...children);
const card = (title, ...children) => el("section", { class: "card" }, title ? el("h2", { text: title }) : null, ...children);
const fail = (node, error) => node.replaceChildren(el("p", { class: "error", text: errorText(error) }));

function toggle(label, value, onChange) {
  const box = el("input", { type: "checkbox", checked: value });
  box.addEventListener("change", () => onChange(box.checked));
  return el("label", { class: "toggle" }, box, label);
}

/** One switch backed by a browser preference (LimaParent `browsingPrefs`). */
function browsingToggle(key, label, fallback) {
  const node = toggle(label, fallback, value => bridge.browser("browsingPrefs", { key, value }).catch(() => {}));
  bridge.browser("browsingPrefs", {}).then(prefs => { node.querySelector("input").checked = prefs?.[key] ?? fallback; }).catch(() => {});
  return node;
}

/** A choice backed by a whole-number browser preference (LimaParent `browsingPrefs`). */
function browsingChoice(key, label, choices, fallback) {
  const select = el("select", { "aria-label": label, onchange: () => bridge.browser("browsingPrefs", { key, value: Number(select.value) }).catch(() => {}) },
    choices.map(([value, text]) => el("option", { value: String(value), text })));
  select.value = String(fallback);
  bridge.browser("browsingPrefs", {}).then(prefs => { select.value = String(prefs?.[key] ?? fallback); }).catch(() => {});
  return el("label", { class: "row" }, label, select);
}

/** Settings → Organization → Advanced → Live folders: Lima's options for the items Zen's live
 * folders (a feed, GitHub pull requests or issues) keep up to date. */
function liveTabSettings() {
  return [
    browsingChoice("liveInterval", "Check for new items every", INTERVAL_CHOICES, 30),
    browsingChoice("liveMaxItems", "Show in each live folder", MAX_ITEM_CHOICES, 0),
    browsingToggle("liveMarkNew", "Light up new items until you open them", true),
    browsingToggle("liveDimRead", "Dim items you've opened", true),
    browsingChoice("liveUnloadAfter", "Unload an item you've left after", UNLOAD_CHOICES, 0),
    browsingToggle("livePauseOnBattery", "Pause checking on battery or in Low Power Mode", true),
    el("p", { class: "muted", text: "Make one from the Live Folder menu: right-click an empty part of the sidebar. Right-click a live folder for its own options; ⌘K → Refresh Live Folders checks them all now. An item playing sound or in a call never unloads." }),
  ];
}

// MARK: Audio (spec v2 §10): compact output switching, one volume control.

export async function renderAudio(app) {
  setPage("Audio", "audio");
  const outputs = el("div"), nowPlaying = el("div");
  const volume = el("input", { type: "range", min: 0, max: 100, step: 1, style: { width: "min(360px, 100%)", marginTop: "8px" }, "aria-label": "Volume" });
  app.replaceChildren(bar("Audio"), el("div", { class: "prism-rule" }), page(el("div", { class: "pack" }, card("Output", outputs, volume), card("Now playing", nowPlaying))));

  const drawOutputs = () => call("audio.outputs").then(items => renderAudioOutputs(outputs, items)).catch(e => fail(outputs, e));
  call("audio.volume").then(v => { volume.value = Math.round(v * 100); });
  volume.addEventListener("input", () => call("audio.volume", { value: volume.value / 100 }).catch(e => fail(outputs, e)));

  function drawNowPlaying(item) {
    const control = action => el("button", { onclick: () => call("media.control", { action }).catch(e => nowPlaying.append(el("p", { class: "error", text: errorText(e) }))) });
    nowPlaying.replaceChildren(
      item?.title ? el("p", {}, el("strong", { text: item.title }), el("span", { class: "muted", text: ` — ${item.artist} · ${item.player} (${item.state})` })) : el("p", { class: "muted", text: "Nothing playing in Spotify or Music." }),
      el("div", { class: "row" },
        Object.assign(control("previous"), { title: "Previous" }), Object.assign(control("playpause"), { title: "Play / pause" }),
        Object.assign(control("next"), { title: "Next" }), Object.assign(control("dj"), { textContent: "Spotify DJ" })));
    const glyphs = { Previous: "previous", "Play / pause": "play", Next: "next" };
    for (const button of nowPlaying.querySelectorAll("button[title]")) { button.classList.add("icon-only"); button.append(icon(glyphs[button.title])); }
  }
  call("media.nowPlaying").then(drawNowPlaying).catch(() => drawNowPlaying(null));
  onEvent(m => { if (m.event === "media.nowPlaying") drawNowPlaying(m.data); });
  drawOutputs();
}

export function renderAudioOutputs(node, items) {
  node.replaceChildren(el("ul", { class: "list" }, items.map(d => el("li", {
    class: "clickable", onclick: async () => renderAudioOutputs(node, await call("audio.setOutput", { id: d.id })),
  }, el("span", { text: d.isDefault ? "●" : "○" }), el("span", { class: "grow", text: d.name }), el("span", { class: "badge", text: d.transport })))));
  if (items.some(d => d.isDefault && d.transport === "bluetooth")) {
    node.append(el("p", { class: "muted", text: "Bluetooth headsets may switch to lower-quality audio while their microphone is in use. Pick a different input to keep full playback quality." }));
  }
}

// MARK: Integrations & settings

export async function renderIntegrations(app, section) {
  // Automations became a tool of their own: old links go there, with what they asked for.
  if (section === "automations") {
    const params = new URLSearchParams(location.search);
    const next = new URLSearchParams({ view: "automations" });
    for (const key of ["automation", "site"]) if (params.has(key)) next.set(key, params.get(key));
    location.replace(`about:lima?${next}`);
    return;
  }
  setPage("Settings", "integrations");
  const storage = el("div");
  const link = (label, url) => el("button", { class: "ghost", onclick: () => bridge.openTab(url) }, label);
  // Support's way to Firefox's and Zen's own settings; everything else opens Lima's.
  const originalSettings = (label, which) => el("button", { class: "ghost", onclick: () =>
    bridge.browser("openOriginalSettings", { which }).catch(error => alert(errorText(error))) }, label);
  const advanced = (title, ...children) => el("details", { open: section === "help" && title === "Diagnostics and support" }, el("summary", { text: title }), ...children);
  const sections = {
    general: () => [
      card("Startup", browsingToggle("continueWhereLeftOff", "Open on the tab you were on, instead of a new tab", false)),
      card("Updates", updateSettings()),
    ],
    appearance: () => {
      const theme = el("select", { "aria-label": "Theme", onchange: event =>
        bridge.browser("themeChanged", { value: event.target.value }).catch(() => {}) },
        [["system", "Match macOS"], ["light", "Light"], ["dark", "Dark"]].map(([value, text]) => el("option", { value, text })));
      bridge.browser("appearanceTheme", {}).then(value => {
        theme.value = value;
        document.dispatchEvent(new CustomEvent("lima-appearance", { detail: { theme: value } }));
      }).catch(() => {});
      theme.addEventListener("change", () => document.dispatchEvent(new CustomEvent("lima-appearance", { detail: { theme: theme.value } })));
      return [appearancePreview(), card("Theme", el("label", { class: "row" }, "Color scheme", theme)), card("Tab size", tabSizeSettings()), card("Sidebar shortcuts", sidebarSettings()),
        ...sidebarFeatureCards().map(([title, node]) => card(title, node)),
        advanced("Advanced", card("Toolbar", browsingToggle("tintToolbar", "Tint the toolbar to match the page", true)),
          card("Folders", browsingToggle("folderStrips", "Show a thin colour strip beside coloured folders' tabs", false)))];
    },
    browsing: () => [
      card("Tabs", unloadSettings()),
      card("Search", ...searchSettings()),
      card("Website shortcuts", siteShortcutSettings()),
      card("Links from other apps", miniSettings()),
      card("Containers", containerSettings()),
      card("Passwords", passwordSettings()),
      card("Watches", watchSettings()),
      card("Send Tabs to Your Macs", handoffSettings()),
      advanced("Advanced", card("Address field", browsingToggle("zenAddressBar", "Use Zen's address field for ⌘T and ⌘L instead of Lima Search", false)),
        card("Links", browsingToggle("glanceShiftClick", "Shift-click opens links in Glance", true),
        browsingToggle("glanceLinks", "⌥-click links from search results and link lists to preview them", false),
        browsingToggle("glancePopups", "Open pop-ups and new-window links in Glance", true)),
        card("Tabs", browsingToggle("recentTabs", "Hold ⌃Tab to see your recent tabs", true),
          browsingToggle("saveEnergy", "On battery or in Low Power Mode, unload idle tabs sooner and pause page pictures", true)),
        card("Handoff", browsingToggle("handoff", "Let your iPhone and iPad pick up the page you're on", false),
          el("p", { class: "muted", text: "While you're in Lima, your other Apple devices can open the page in Safari from their app switcher. Never for private windows. Needs Handoff on in System Settings → General → AirDrop & Handoff." }))),
    ],
    organization: () => [
      card("Tab organization", link("Review Cleanup", "about:lima?view=cleanup"),
        link("Recently Cleared", "about:lima?view=rewind")),
      advanced("Advanced", card("Cleanup", browsingToggle("cleanupSimilar", "Group tabs by meaning with your Mac's on-device language model", true)),
        card("Live folders", ...liveTabSettings()),
        card("Clear All", browsingToggle("clearAllKeepTyped", "Keep pages you've typed into", false),
          el("p", { class: "muted", text: "Clear All always keeps the tab you're on, its split view and calls. Undo brings back everything else, with what you typed." }))),
    ],
    notes: () => notesSettings(),
    shortcuts: () => [
      searchShortcutSettings(),
      card("Keyboard commands", el("dl", { class: "shortcut-list" }, [
        ["Lima Search, in a new tab", "⌘T"], ["Lima Search, in this tab", "⌘L"], ["Lima Search", "⌘K"], ["Find", "⌘F"],
        ["Find next", "⌘G"], ["Find previous", "⇧⌘G"], ["Close tab", "⌘W"], ["Restore closed tab", "⇧⌘T"],
        ["Back", "⌘["], ["Forward", "⌘]"], ["Reload", "⌘R"], ["Quick Note", "⌥⌘N"], ["Save to Notebook", "⌥⌘S"], ["Censor Mode", "⌃⌘H"],
        ["Paste as plain text", "⇧⌘V"], ["Clipboard history, in Lima or any app", "⌃⌘V"], ["Downloads", "⌘J"],
      ].flatMap(([label, key]) => [el("dt", { text: label }), el("dd", {}, el("kbd", { text: key }))])),
        el("p", { class: "muted", text: "⇧⌘V pastes without formatting, Markdown or hidden characters, on any page. ⌃⌘V opens clipboard history in Lima and, while it's on (Settings → Privacy), from any app. ⌥⌘V is Zen's vertical split." }),
        el("p", { class: "muted", text: "No shortcut opens Firefox's bookmark or Library windows: ⌘D, ⌘B, ⇧⌘B, ⇧⌘O, ⌘Y and ⇧⌘H do nothing. Bookmark a page from the Bookmarks menu or Lima Search, and find bookmarks and history by typing in Lima Search." }),
        el("button", { class: "ghost", onclick: () => bridge.openTab("about:keyboard") }, "Change shortcuts…")),
      extractionSettings(),
      grammarSettings(),
    ],
    integrations: () => [...appAccessSettings(),
      card("Google Mail & Calendar", googleSettings()), card("Today", todaySettings()), card("Automations", automationsLink()), card("Download rules", downloadRuleSettings())],
    privacy: () => [
      card("Your privacy in Lima", privacySummary(), el("div", { class: "row" }, policyLinks([["Privacy Policy", "privacy"]]))),
      card("Ad blocking", adBlockSettings()),
      card("Extensions", extensionSettings()),
      card("Site permissions", sitePermissionSettings()),
      card("New sites", siteDefaultSettings()),
      lockSettings(),
      card("On-device learning", learningSettings()),
      card("Remember what you read", recallSettings()),
      card("AI apps", appGrantSettings()),
      clipboardSettings(),
      advanced("Advanced", card("Sites storing data", siteDataSettings()), card("Blocked sites", blockedSiteSettings()),
        card("Browsing Rewind", rewindPictureSettings())),
    ],
    sync: () => [card("Sync between your Macs", ...syncSettings())],
    data: () => {
      drawStorage().catch(error => fail(storage, error));
      return [card("Import", el("p", { class: "muted", text: "Bring your bookmarks from Safari, Chrome, Arc, Firefox and other browsers." }),
        link("Import Bookmarks…", "about:lima?view=import")),
      card("Notebook sync", notebookSyncSettings()),
      card("Backups & export", backupSettings()), card("Before updates", reliabilitySnapshotSettings()), card("Storage cleanup", ...storageCleanupSettings()), card("Delete data", dataDeletionSettings()), containerStorage(card), card("Encrypted storage", storage,
        policyLinks([["Data Retention", "retention"], ["Security Policy", "security"], ["Incident Response", "incident-response"]]))];
    },
    about: () => [
      card("About Lima", el("div", { class: "about-lima" }, limaMark("about-mark", 64), el("p", { text: "Your browser, organized." })), legalNotices(),
        el("div", { class: "row about-report" }, reportIssueButton(),
          el("small", { class: "muted", text: "Tell us what went wrong. You see every line before anything is sent." }))),
      card("Freezes", freezeSettings()),
      card("Help", el("p", { class: "muted", text: "A short tour of Lima Search, the sidebar, the broom and the Notebook, on the real controls. It changes no settings. Search for “tutorial” to find it any time." }),
        el("div", { class: "row" },
          el("button", { class: "primary", onclick: () => bridge.browser("showTour", {}).catch(error => alert(errorText(error))) }, "Show the Welcome Tour"),
          link("Help on the Website", "https://lima.liamhosfeld.com/help/"))),
      advanced("Diagnostics and support", card("Diagnostics", diagnosticsSettings()), card("Features", reliabilityFlagSettings()),
        card("Camera & microphone", deviceSettings()),
        card("Firefox and Zen settings", el("p", { class: "muted", text: "Every Firefox and Zen setting is in these Settings, and their settings pages open here. For support, these open the originals once." }),
          el("div", { class: "row" }, originalSettings("Open Firefox Settings", "firefox"), originalSettings("Open Zen Settings", "zen")))),
    ],
  };
  const aliases = { permissions: "privacy", blocked: "privacy", sidebar: "appearance", search: "browsing", connections: "integrations", google: "integrations", today: "integrations",
    agents: "integrations", grammar: "notes", writing: "notes", help: "about", updates: "general" };
  let active = aliases[section] ?? (Object.hasOwn(sections, section) ? section : "general");
  const search = el("input", { type: "search", placeholder: "Search settings", "aria-label": "Search settings" });
  const nav = el("nav", { class: "settings-nav", "aria-label": "Settings categories" });
  const empty = el("p", { class: "muted", hidden: true, text: "No settings match your search." });
  // Each pane links to its help page on the website instead of a panel of its own.
  const HELP = { general: "getting-started", appearance: "tabs-and-folders", browsing: "tabs-and-folders", organization: "clear-all-and-cleanup",
    notes: "notebook", shortcuts: "command-palette", integrations: "connect-an-ai-app", privacy: "privacy", sync: "sync", data: "data", about: "when-something-goes-wrong" };
  // Each group's Firefox and Zen settings (browser-settings.sys.mjs): a card
  // with the same title takes them in, the rest go before Advanced, and the
  // power-user ones inside it.
  const withBrowserSettings = (id, nodes) => {
    const list = [...nodes].filter(Boolean);
    const { cards, advanced: more } = browserSettingCards(id);
    const titled = (within, title) => [...within].find(node => node?.localName === "section" && node.classList.contains("card") && node.querySelector(":scope > h2")?.textContent === title);
    let disclosure = list.find(node => node?.localName === "details" && node.querySelector(":scope > summary")?.textContent === "Advanced");
    const at = disclosure ? list.indexOf(disclosure) : list.length;
    const added = [];
    for (const [title, children] of cards) {
      const existing = titled(list, title);
      if (existing) existing.append(...children); else added.push(card(title, ...children));
    }
    list.splice(at, 0, ...added);
    if (more.length && !disclosure) { disclosure = advanced("Advanced"); list.push(disclosure); }
    for (const [title, children] of more) {
      const existing = titled(disclosure.children, title);
      if (existing) existing.append(...children); else disclosure.append(card(title, ...children));
    }
    return list;
  };
  const panes = SETTINGS_SECTIONS.map(([id, label, words]) => {
    const build = () => withBrowserSettings(id, [sections[id]()].flat());
    const help = HELP[id] ? el("button", { type: "button", class: "ghost settings-help", title: `Help with ${label} settings, on Lima's website`,
      onclick: () => bridge.openTab(`https://lima.liamhosfeld.com/help/${HELP[id]}.html`) }, icon("help"), "Help") : null;
    const pane = el("section", { class: "settings-pane", "aria-label": label }, el("div", { class: "settings-pane-head" }, el("h1", { text: label }), help));
    const button = el("button", { class: "ghost", "data-section": id, onclick: () => { active = id; search.value = ""; paint(); } },
      icon(SETTINGS_ICONS[id] ?? "sliders"), el("span", { text: label }));
    nav.append(button);
    return { id, label, words, pane, button, build, loaded: false };
  });
  // What a pane says, including the names of controls that show no text.
  const paneText = pane => `${pane.textContent} ${[...pane.querySelectorAll("[aria-label], [title], [placeholder]")]
    .map(node => `${node.getAttribute("aria-label") ?? ""} ${node.getAttribute("title") ?? ""} ${node.getAttribute("placeholder") ?? ""}`).join(" ")}`;
  let shown = null;
  function paint() {
    const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    // Every setting is searchable: a search builds the panes you haven't opened yet.
    if (terms.length) for (const item of panes) if (!item.loaded) { item.pane.append(...item.build()); item.loaded = true; }
    // Settings known by other names ("cookies", "dark mode") show their row too.
    const named = settingsMatching(terms);
    for (const item of panes) {
      const { id, label, words, pane, button, build } = item;
      const index = `${label} ${words} ${paneText(pane)} ${named.filter(setting => setting.section === id).map(setting => setting.title).join(" ")}`.toLowerCase();
      pane.hidden = terms.length ? !terms.every(term => index.includes(term)) && !named.some(setting => setting.section === id) : id !== active;
      if (!pane.hidden && !item.loaded) {
        pane.append(...build());
        item.loaded = true;
      }
      button.setAttribute("aria-current", String(id === active && !terms.length));
      // A match inside Advanced opens it.
      if (terms.length && !pane.hidden) {
        for (const details of pane.querySelectorAll("details:not([open])")) {
          if (terms.every(term => paneText(details).toLowerCase().includes(term))) details.open = true;
        }
      }
    }
    // Only the matching rows, under their card and section names, with the
    // words marked and the first one scrolled to.
    narrowSettings(content, terms, panes.filter(item => !item.pane.hidden && !terms.every(term => item.label.toLowerCase().includes(term)))
      .map(item => ({ pane: item.pane, byWords: terms.every(term => item.words.toLowerCase().includes(term)) })));
    empty.hidden = panes.some(item => !item.pane.hidden);
    // Switching groups slides the new one in a few pixels and crossfades.
    const now = terms.length ? null : active;
    if (now && shown && now !== shown) slideIn(panes.find(item => item.id === now).pane);
    shown = now;
  }
  search.addEventListener("input", paint);
  const content = el("div", { class: "settings-content" }, ...panes.map(item => item.pane), empty);
  app.replaceChildren(el("header", { class: "settings-header" }, el("strong", { text: "Settings" }), search),
    el("div", { class: "settings-layout" }, nav, content));
  animateDisclosures(content);
  watchSaves(content);
  paint();
  // ⌘K's Site Permissions or Blocked Sites lands on that card, opened.
  const cardTitle = { permissions: "Site permissions", blocked: "Blocked sites" }[section];
  const heading = cardTitle && [...app.querySelectorAll(".settings-pane:not([hidden]) h2")].find(node => node.textContent === cardTitle);
  if (heading) {
    const details = heading.closest("details");
    if (details) details.open = true;
    requestAnimationFrame(() => { heading.scrollIntoView({ block: "start" }); pulse(heading.closest(".card") ?? heading); });
  }
  // Lima Search's "Open in Settings" names the setting: scroll to it and
  // pulse it once in lime.
  const settingId = new URLSearchParams(location.search).get("setting");
  if (settingId) setTimeout(() => jumpToSetting(content, settingId), 120);
  // Lima Search's and the Help menu's Report Issue land with the sheet open.
  if (new URLSearchParams(location.search).get("report") === "1") requestAnimationFrame(() => openReportIssue());

  async function drawStorage() {
    const s = await call("storage.status");
    const passphrase = el("input", { type: "password", placeholder: "Recovery passphrase (12+ characters)", style: { minWidth: "280px" } });
    storage.replaceChildren(
      el("p", { text: `Encrypted on this Mac with a key only its Secure Enclave can unlock. ${s.notes} ${s.notes === 1 ? "note" : "notes"}. Works offline.` }),
      el("p", { class: "muted", text: s.location }),
      s.legacyNotesMigration ? el("p", { class: "muted", text: `Lima 4.x notes imported and verified (${s.legacyNotesMigration}).` })
        : el("button", { onclick: async () => { const r = await call("notes.migrateLegacy"); alert(`Imported ${r.imported} of ${r.found} notes${r.verified ? " (verified)" : " — verification failed, originals untouched"}.`); drawStorage(); } }, "Import Lima 4.x notes"),
      s.legacyPlaintext.length ? el("div", { class: "notice warn" }, "Lima 4.x plaintext data still on disk (not deleted automatically): ", el("code", { text: s.legacyPlaintext.join(", ") })) : null,
      el("div", { class: "row-label", text: "Recovery key" }),
      el("p", { class: "muted", text: "The key works only on this Mac. To move your data to another Mac, or recover it if this one fails, export a recovery key." }),
      el("div", { class: "row" }, passphrase, el("button", { onclick: async () => {
        try { const r = await call("storage.exportRecoveryKey", { passphrase: passphrase.value }); passphrase.value = ""; alert(`Recovery key saved to ${r.path}. Keep it and the passphrase somewhere safe.`); }
        catch (error) { alert(errorText(error)); }
      } }, "Export recovery key")));
  }
}

/** Tab height with a preview of sidebar tabs at that size. */
function tabSizeSettings() {
  const PRESETS = [["Compact", 22], ["Balanced", 28], ["Comfortable", 34]];
  const slider = el("input", { type: "range", min: 22, max: 40, step: 1, value: 28, "aria-label": "Tab height" });
  const readout = el("span", { class: "muted tab-size-readout" });
  const sample = [["web", "Lima — Release notes"], ["note", "Trip ideas"], ["globe", "Weather · San Francisco"], ["bookmarks", "Reading list"]];
  const preview = el("div", { class: "tab-size-preview", "aria-hidden": "true" },
    sample.map(([glyph, label], index) => el("div", { class: index === 1 ? "tab-size-row selected" : "tab-size-row" }, icon(glyph), el("span", { text: label }))));
  const presets = el("div", { class: "row tab-size-presets" }, PRESETS.map(([label, value]) =>
    el("button", { class: "ghost", "data-height": String(value), onclick: () => apply(value, true) }, label)));
  function paint(height) {
    slider.value = String(height);
    preview.style.setProperty("--preview-height", `${height + 4}px`);
    preview.style.setProperty("--preview-font", `${(13 + (height - 28) * 0.2).toFixed(2)}px`);
    readout.textContent = `${height + 4} px`;
    document.dispatchEvent(new CustomEvent("lima-appearance", { detail: { tabHeight: height } }));
    for (const button of presets.children) button.setAttribute("aria-pressed", String(Number(button.dataset.height) === height));
  }
  function apply(height, save) {
    paint(height);
    if (save) bridge.browser("browsingPrefs", { key: "tabHeight", value: height }).catch(() => {});
  }
  slider.addEventListener("input", () => apply(Number(slider.value), false));
  slider.addEventListener("change", () => apply(Number(slider.value), true));
  bridge.browser("browsingPrefs", {}).then(prefs => paint(prefs?.tabHeight ?? 28)).catch(() => paint(28));
  return el("div", { class: "tab-size-settings" },
    el("label", { class: "row" }, "Tab size", slider, readout), presets, preview,
    el("p", { class: "muted", text: "Changes every window's sidebar tabs as you drag." }));
}

/** Firefox unloads tabs when macOS runs low on memory; a timer is optional. */
function unloadSettings() {
  const unload = el("select", { "aria-label": "Unload tabs you haven't used for",
    onchange: () => bridge.browser("browsingPrefs", { key: "unloadAfter", value: Number(unload.value) }).catch(() => {}) },
    [[0, "Only when memory is low"], [15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"]].map(([value, text]) => el("option", { value: String(value), text })));
  bridge.browser("browsingPrefs", {}).then(prefs => { unload.value = String(prefs?.unloadAfter ?? 0); }).catch(() => {});
  return el("div", {},
    el("label", { class: "row" }, "Unload tabs you haven't used for", unload),
    el("p", { class: "muted", text: "Unloaded tabs stay in your sidebar and load again when you click them. Tabs in a call, playing sound or holding unsaved input stay loaded." }));
}

const SHORTCUT_LABELS = { "cmd+space": "⌘Space", "alt+space": "⌥Space", "ctrl+space": "⌃Space", "alt+cmd+space": "⌥⌘Space",
  "cmd+shift+2": "⇧⌘2", "ctrl+cmd+e": "⌃⌘E", "alt+cmd+t": "⌥⌘T", "ctrl+shift+cmd+x": "⌃⇧⌘X",
  "ctrl+cmd+g": "⌃⌘G", "ctrl+alt+cmd+g": "⌃⌥⌘G", "ctrl+shift+cmd+g": "⌃⇧⌘G" };

/** Says whether a global shortcut works, and what to do when it doesn't. */
function shortcutStatus(node, state, { fallback = null, use = null } = {}) {
  const label = SHORTCUT_LABELS[state?.shortcut] ?? state?.shortcut;
  const keyboard = el("button", { class: "ghost", onclick: () => call("system.openSettings", { pane: "keyboard" }).catch(error => alert(errorText(error))) }, "Open Keyboard Shortcuts…");
  const switchTo = fallback ? el("button", { class: "ghost", onclick: () => use(fallback) }, `Use ${SHORTCUT_LABELS[fallback]}`) : null;
  if (!state?.shortcut) node.replaceChildren(el("p", { class: "muted", text: "Off." }));
  else if (state.spotlight) {
    node.replaceChildren(el("p", { class: "notice warn", text: `Spotlight uses ${label}, so macOS keeps it for Spotlight. Change Spotlight's shortcut in System Settings → Keyboard → Keyboard Shortcuts → Spotlight, or choose another shortcut here.` }),
      el("div", { class: "row" }, keyboard, switchTo));
  } else if (!state.registered) {
    node.replaceChildren(el("p", { class: "notice warn", text: `macOS didn't let Lima use ${label}. Another app may use it. Choose another shortcut.` }),
      el("div", { class: "row" }, switchTo));
  } else node.replaceChildren(el("p", { class: "muted", text: `${label} works in every app while Lima is open.` }));
}

/** ⌘Space anywhere: Lima Search over whatever you're doing. */
function searchShortcutSettings() {
  const choices = [["cmd+space", "⌘Space"], ["alt+space", "⌥Space"], ["ctrl+space", "⌃Space"], ["alt+cmd+space", "⌥⌘Space"], ["", "Off"]];
  const status = el("div", { class: "shortcut-status", role: "status" });
  const select = el("select", { "aria-label": "Lima Search shortcut", onchange: () => use(select.value) },
    choices.map(([value, text]) => el("option", { value, text })));
  const refresh = () => call("shortcuts.status", {}).then(state => shortcutStatus(status, state.search, { fallback: state.search.shortcut === "alt+space" ? null : "alt+space", use }))
    .catch(error => status.replaceChildren(el("p", { class: "muted", text: errorText(error) })));
  async function use(value) {
    try { select.value = await call("shortcuts.search", { value }); } catch (error) { alert(errorText(error)); }
    refresh();
  }
  call("shortcuts.search", {}).then(value => { select.value = typeof value === "string" ? value : "cmd+space"; }).catch(() => {});
  refresh();
  return card("Lima Search from anywhere",
    el("label", { class: "row" }, "Shortcut, in any app", select),
    el("p", { class: "muted", text: "Press it in any app to search your tabs, notes, history and the web. What you pick opens in Lima." }),
    status);
}

/** Scan Text on Screen: the global shortcut, and Screen Recording. */
function extractionSettings() {
  const choices = [["cmd+shift+2", "⇧⌘2"], ["ctrl+cmd+e", "⌃⌘E"], ["alt+cmd+t", "⌥⌘T"], ["ctrl+shift+cmd+x", "⌃⇧⌘X"], ["", "Off"]];
  const status = el("div", { class: "shortcut-status", role: "status" });
  const permission = el("div", { class: "shortcut-status" });
  const refresh = () => {
    call("shortcuts.status", {}).then(state => shortcutStatus(status, state.extract)).catch(() => {});
    call("capture.permission", {}).then(state => permission.replaceChildren(state?.screen
      ? el("p", { class: "muted", text: "Screen Recording is on for Lima." })
      : el("p", { class: "muted" }, "To read other apps' windows, Lima needs Screen Recording. Turn it on in System Settings, then quit and reopen Lima. ",
        el("button", { class: "ghost", onclick: () => call("system.openSettings", { pane: "screen" }).catch(error => alert(errorText(error))) }, "Open Screen Recording Settings…"))))
      .catch(() => {});
  };
  const select = el("select", { "aria-label": "Scan Text shortcut", onchange: () => call("shortcuts.extract", { value: select.value }).then(refresh).catch(error => alert(errorText(error))) },
    choices.map(([value, text]) => el("option", { value, text })));
  call("shortcuts.extract", {}).then(value => { select.value = typeof value === "string" ? value : "cmd+shift+2"; }).catch(() => {});
  refresh();
  return card("Scan Text on Screen",
    el("label", { class: "row" }, "Shortcut, in any app", select),
    el("p", { class: "muted", text: "Press it, or choose Scan Text on Screen in Lima Search, and drag over any part of the screen. Lima reads the text there on your Mac, ready to copy or save to your Notebook." }),
    status, permission);
}

/** Grammar: underlines as you type in Lima, and a shortcut for any app
 * (⌃⌘G: ⌘G is Find Next everywhere). Harper runs on this Mac. */
function grammarSettings() {
  const choices = [["ctrl+cmd+g", "⌃⌘G"], ["ctrl+alt+cmd+g", "⌃⌥⌘G"], ["ctrl+shift+cmd+g", "⌃⇧⌘G"], ["", "Off"]];
  const body = el("div", {});
  const status = el("div", { class: "shortcut-status", role: "status" });
  const asYouType = el("input", { type: "checkbox" });
  asYouType.addEventListener("change", () => call("grammar.settings", { asYouType: asYouType.checked }).catch(error => alert(errorText(error))));
  const select = el("select", { "aria-label": "Grammar shortcut", onchange: () => call("shortcuts.grammar", { value: select.value })
    .then(() => call("shortcuts.status", {})).then(state => shortcutStatus(status, state.grammar)).catch(error => alert(errorText(error))) },
    choices.map(([value, text]) => el("option", { value, text })));
  call("grammar.status", {}).then(state => {
    if (!state.available) {
      body.replaceChildren(el("p", { class: "muted", text: "This build of Lima doesn't include the grammar engine (Harper), so grammar checking is off." }));
      return;
    }
    asYouType.checked = state.asYouType !== false;
    select.value = state.shortcut ?? "";
    call("shortcuts.status", {}).then(shortcuts => shortcutStatus(status, shortcuts.grammar)).catch(() => {});
    body.replaceChildren(
      el("label", { class: "row appearance-checkbox setting-check" }, asYouType,
        el("span", {}, el("strong", { text: "Check grammar as I type" }),
          el("small", { class: "muted", text: "Underlines spelling and grammar in text fields; click one for fixes. Fields with spellcheck off, passwords and emails are never read." }))),
      el("label", { class: "row" }, "Check in any app", select),
      el("p", { class: "muted", text: "Select text in any app and press the shortcut: Lima shows what to fix and puts the corrected text back. Without a selection it checks the whole field. Reading other apps needs Accessibility. ⌘G stays Find Next." }),
      status);
  }).catch(error => body.replaceChildren(el("p", { class: "muted", text: errorText(error) })));
  return card("Grammar", body, el("p", { class: "muted", text: "Lima checks with Harper, an open source grammar checker that runs on your Mac. Nothing you write leaves it, and nothing is generated." }));
}

/** Clipboard history: off until you turn it on; kept encrypted on this Mac. */
function clipboardSettings() {
  let current = null;
  const enabled = el("input", { type: "checkbox" });
  const paused = el("input", { type: "checkbox" });
  const days = el("select", { "aria-label": "Keep clipboard history for" }, [[1, "1 day"], [7, "7 days"], [30, "30 days"], [90, "90 days"]].map(([value, text]) => el("option", { value: String(value), text })));
  const entries = el("select", { "aria-label": "Clipboard items to keep" }, [100, 250, 500, 1000, 2000].map(value => el("option", { value: String(value), text: `${value} items` })));
  const excluded = el("textarea", { rows: "3", placeholder: "One app per line, by name or bundle ID (e.g. Slack or com.tinyspeck.slackmacgap)" });
  const status = el("p", { class: "muted", role: "status" });
  const save = async () => {
    const settings = { ...(current ?? {}), enabled: enabled.checked, paused: paused.checked, retentionDays: Number(days.value), maxEntries: Number(entries.value),
      excludedApps: excluded.value.split("\n").map(line => line.trim()).filter(Boolean) };
    if (current?.enabled && !settings.enabled && !confirm("Turn off clipboard history? Everything it kept is erased.")) { enabled.checked = true; return; }
    try { paint(await call("clipboard.settings", { settings })); status.textContent = settings.enabled ? (settings.paused ? "Paused." : "Recording. Press ⌃⌘V in any app to open it.") : "Off. Nothing is kept."; }
    catch (error) { status.textContent = errorText(error); }
  };
  const paint = settings => {
    current = settings;
    enabled.checked = !!settings?.enabled;
    paused.checked = !!settings?.paused;
    paused.disabled = days.disabled = entries.disabled = excluded.disabled = !enabled.checked;
    days.value = String(settings?.retentionDays ?? 7);
    entries.value = String(settings?.maxEntries ?? 500);
    if (document.activeElement !== excluded) excluded.value = (settings?.excludedApps ?? []).join("\n");
  };
  for (const input of [enabled, paused, days, entries]) input.addEventListener("change", save);
  excluded.addEventListener("change", save);
  call("clipboard.settings", {}).then(paint).catch(error => { status.textContent = errorText(error); });
  return card("Clipboard history",
    el("label", { class: "row appearance-checkbox setting-check" }, enabled, el("span", {}, el("strong", { text: "Keep what I copy" }),
      el("small", { class: "muted", text: "Find and paste earlier copies with ⌃⌘V in any app, or @clipboard in Search. Stored encrypted on this Mac; outside apps read it only with your permission." }))),
    el("label", { class: "row appearance-checkbox setting-check" }, paused, el("span", {}, el("strong", { text: "Pause recording" }))),
    el("label", { class: "row" }, "Keep for", days), el("label", { class: "row" }, "Keep at most", entries),
    el("label", { class: "row column" }, el("span", { text: "Never record from" }), excluded),
    el("p", { class: "muted", text: "Never recorded: password managers, anything an app marks as a password or one-time code, and text that looks like a key or token. Spotting secrets is a safeguard, not a guarantee." }),
    el("div", { class: "row" },
      el("button", { class: "danger", onclick: async () => { if (confirm("Clear your clipboard history? Pinned items are cleared too.")) { await call("clipboard.clear", {}); status.textContent = "Cleared."; } } }, "Clear history")),
    status);
}

/** Settings → Data → Notebook sync: your notes on every Mac you use, through
 * iCloud Drive, sealed with a code only your Macs know (LimaNotebookSync).
 * Off until you turn it on. */
function notebookSyncSettings() {
  const ask = (action, details = {}) => bridge.browser("noteHistory", { action, ...details });
  const toggle = el("input", { type: "checkbox", "aria-describedby": "notebook-sync-detail" });
  const status = el("p", { class: "muted", role: "status" });
  const codeRow = el("div", { class: "notebook-sync-code", hidden: true });
  const join = el("input", { type: "text", placeholder: "Code from your other Mac", "aria-label": "Sync code from your other Mac", autocomplete: "off", spellcheck: "false" });
  const joinRow = el("div", { class: "row", hidden: true }, join, el("button", { type: "button", onclick: () => turnOn(join.value) }, "Join"));
  const importCode = el("input", { type: "text", placeholder: "The export's code", "aria-label": "The export's code", autocomplete: "off", spellcheck: "false" });
  const showCode = code => {
    codeRow.hidden = !code;
    codeRow.replaceChildren(el("span", { class: "muted", text: "Code for your other Macs: " }), el("code", { text: code ?? "" }),
      el("button", { type: "button", class: "ghost", onclick: () => navigator.clipboard.writeText(code).then(() => { status.textContent = "Code copied."; }) }, "Copy"));
  };
  async function paint() {
    try {
      const state = await ask("status");
      toggle.checked = !!state.enabled;
      toggle.disabled = !state.available && !state.enabled;
      if (!state.available) status.textContent = "Turn on iCloud Drive in System Settings → Apple Account → iCloud to sync your Notebook.";
      else if (state.enabled) status.textContent = state.otherMacs ? `Syncing with ${state.otherMacs} other ${state.otherMacs === 1 ? "Mac" : "Macs"}.` : "On. Turn it on on your other Mac with the code below.";
      else status.textContent = "";
      showCode(state.enabled ? await ask("code") : null);
      joinRow.hidden = state.enabled || !state.configured;
      if (joinRow.hidden === false) status.textContent = "Your Notebook already syncs from another Mac. Enter the code shown there.";
    } catch (error) { status.textContent = errorText(error); }
  }
  async function turnOn(code = "") {
    status.textContent = "Turning on…";
    try {
      const result = await ask("enable", { code: code.trim() });
      join.value = "";
      status.textContent = result.changed ? `On. ${result.changed} ${result.changed === 1 ? "note" : "notes"} updated from your other Macs.` : "On.";
      await paint();
    } catch (error) {
      toggle.checked = false;
      status.textContent = errorText(error);
      if (/another Mac/.test(errorText(error))) joinRow.hidden = false;
    }
  }
  toggle.addEventListener("change", async () => {
    if (toggle.checked) return turnOn();
    await ask("disable").catch(error => { status.textContent = errorText(error); });
    await paint();
  });
  paint();
  return [
    el("label", { class: "row appearance-checkbox setting-check" }, toggle, el("span", {}, el("strong", { text: "Sync the Notebook between your Macs" }),
      el("small", { id: "notebook-sync-detail", class: "muted", text: "Through iCloud Drive, sealed with a code only your Macs know: Apple sees only encrypted data. Edits made on two Macs at once both stay. Locked notes don't sync." }))),
    status, codeRow, joinRow,
    el("details", {}, el("summary", { text: "Move a Notebook by hand" }),
      el("p", { class: "muted", text: "Export every note's full history to one sealed file for AirDrop or a disk, and import it on another Mac with its code. Importing merges; it never replaces a note." }),
      el("div", { class: "row" },
        el("button", { type: "button", onclick: async () => {
          try { const result = await ask("export"); status.textContent = `${result.notes} notes saved to ${result.path}. Its code: ${result.code}`; }
          catch (error) { status.textContent = errorText(error); }
        } }, "Export Notebook…"),
        importCode,
        el("button", { type: "button", onclick: async () => {
          try {
            const result = await ask("import", { code: importCode.value });
            if (result) status.textContent = `${result.notes} notes imported; ${result.changed} changed.`;
          } catch (error) { status.textContent = errorText(error); }
        } }, "Import Notebook…"))),
  ];
}

/** Settings → Search: Lima Search, result-page filters per engine, YouTube. */
function searchSettings() {
  const save = (key, value) => bridge.browser("browsingPrefs", { key, value }).catch(() => {});
  const box = (key, label, detail) => {
    const input = el("input", { type: "checkbox", onchange: () => { save(key, input.checked); paintEngines(); } });
    return [input, el("label", { class: "row appearance-checkbox setting-check" }, input,
      el("span", {}, el("strong", { text: label }), detail ? el("small", { class: "muted", text: detail }) : null))];
  };
  const [ai, aiRow] = box("hideSearchAI", "Hide AI answers", "Google AI Overviews, Bing Copilot answers, DuckDuckGo Assist, Brave and Yahoo AI answers.");
  const [ads, adsRow] = box("hideSearchAds", "Hide sponsored results", "Ads at the top and bottom of results, and shopping ads.");
  const [shorts, shortsRow] = box("hideShorts", "Hide YouTube Shorts", "Shelves and the Shorts tab disappear; Shorts links play as normal videos.");
  const ENGINES = [["google", "Google"], ["bing", "Bing"], ["duckduckgo", "DuckDuckGo"], ["yahoo", "Yahoo"], ["brave", "Brave Search"]];
  const engines = el("div", { class: "engine-switches", role: "group", "aria-label": "Search engines to filter" });
  let enabled = new Set(ENGINES.map(([id]) => id));
  function paintEngines() {
    const off = !ai.checked && !ads.checked;
    engines.replaceChildren(...ENGINES.map(([id, name]) => {
      const input = el("input", { type: "checkbox", checked: enabled.has(id), disabled: off, onchange: () => {
        if (input.checked) enabled.add(id); else enabled.delete(id);
        save("cleanEngines", [...enabled]);
      } });
      return el("label", { class: "engine-switch" }, input, name);
    }));
  }
  // Universal Search: where it looks, what it shows, and what leaves the Mac.
  const sources = [
    ["searchTabs", "Search open tabs"], ["searchHistory", "Search bookmarks and history"], ["searchNotes", "Search notes and note contents"],
    ["searchFiles", "Search local files", "Files on this Mac that Spotlight can see, in every search. @files always searches them."],
    ["searchTools", "Show native tool results", "Calculations, conversions, time zones, colors and generators, computed on your Mac."],
    ["searchRecent", "Show recent items when Search opens"],
  ].map(([key, label, detail]) => [key, ...box(key, label, detail)]);
  const [suggest, suggestRow] = box("searchSuggest", "Show search suggestions from your search engine",
    "As you type, the letters you've typed so far are sent to your search engine to get suggestions. Turn this off to keep partial searches on your Mac.");
  const webCount = el("select", { "aria-label": "Search suggestions to show", onchange: () => save("searchWebSuggestions", Number(webCount.value)) },
    [0, 1, 2, 3, 4, 5, 6, 8].map(value => el("option", { value: String(value), text: value ? String(value) : "None" })));
  const dimming = el("input", { type: "range", min: "0", max: "30", step: "2", "aria-label": "Background dimming" });
  const dimValue = el("span", { class: "muted" });
  const paintDim = () => { dimValue.textContent = `${dimming.value}%`; };
  dimming.addEventListener("input", paintDim);
  dimming.addEventListener("change", () => save("searchDimming", Number(dimming.value)));
  // How many suggestions matters only while suggestions are on.
  suggest.addEventListener("change", () => { webCount.disabled = !suggest.checked; });
  const paintSearch = prefs => {
    if (!prefs) return;
    for (const [key, input] of sources) input.checked = prefs[key] === true;
    suggest.checked = prefs.searchSuggest !== false;
    webCount.value = String(prefs?.searchWebSuggestions ?? 3);
    webCount.disabled = !suggest.checked;
    dimming.value = String(prefs?.searchDimming ?? 0);
    paintDim();
  };
  const restore = el("button", { onclick: async () => paintSearch(await bridge.browser("browsingPrefs", { key: "searchDefaults", value: true }).catch(() => null)) }, "Restore defaults");
  bridge.browser("browsingPrefs", {}).then(prefs => {
    ai.checked = prefs?.hideSearchAI !== false; ads.checked = prefs?.hideSearchAds !== false;
    shorts.checked = prefs?.hideShorts !== false;
    if (Array.isArray(prefs?.cleanEngines)) enabled = new Set(prefs.cleanEngines);
    paintEngines();
    paintSearch(prefs);
  }).catch(() => paintEngines());
  return [
    card("Universal Search", ...sources.map(([, , row]) => row), suggestRow,
      el("label", { class: "row" }, "Search suggestions to show", webCount),
      el("label", { class: "row" }, "Background dimming", dimming, dimValue),
      el("p", { class: "muted", text: "Type > for commands, or @tabs, @notes, @history, @bookmarks, @files, @clipboard, @web or @page to search one place. Add a time to search history and notes then: “github yesterday”, “recipes last week”." }),
      el("div", { class: "row" }, restore)),
    card("Lima Search", el("p", { class: "muted", text: "⌘T, ⌘K, ⌘L and ⌘Space open the same Lima Search. ⌘L opens it with this page's address, and a page you choose opens in this tab; the others open a new tab." }),
      policyLinks([["Search and Commercial Data", "commercial-data"]]),
      el("div", { class: "row" },
        el("button", { onclick: async () => { await call("search.resetLearning"); alert("Learned ranking reset."); } }, "Reset learned ranking"),
        el("button", { onclick: async () => { const n = await call("search.rebuild", { source: "app" }); alert(`Index rebuilt (${n} items).`); } }, "Rebuild app index"))),
    card("Search result pages", aiRow, adsRow,
      el("p", { class: "settings-subhead", text: "Filter results on" }), engines,
      el("p", { class: "muted", text: "Lima only hides these blocks on your Mac. Your searches and results are unchanged and nothing is sent anywhere. If a results page ever looks wrong, turn its engine off here and reload the page." })),
    card("YouTube", shortsRow),
  ];
}

function policyLinks(items) {
  return el("div", { class: "row policy-links" }, items.map(([label, slug]) =>
    el("button", { type: "button", class: "ghost", onclick: () => bridge.openTab(`https://lima.liamhosfeld.com/legal/${slug}`) }, label)));
}

/* Mini Lima: links from other apps open in a small floating window. */
function miniSettings() {
  const save = (key, value) => bridge.browser("miniPrefs", { key, value }).then(paint).catch(() => {});
  const check = (key, label, hint) => {
    const box = el("input", { type: "checkbox", onchange: () => save(key, box.checked) });
    boxes[key] = box;
    return el("label", { class: "mini-setting" }, box, el("span", {}, el("strong", { text: label }), hint ? el("small", { class: "muted", text: hint }) : null));
  };
  const boxes = {};
  const outside = el("select", { "aria-label": "Clicking outside", onchange: () => save("outside", outside.value) },
    el("option", { value: "dismiss", text: "Closes it, when nothing would be lost" }), el("option", { value: "keep", text: "Keeps it open" }));
  // The shortcut: click, then press the keys you want.
  const shortcut = el("button", { type: "button", class: "shortcut-recorder", "aria-label": "Mini Lima shortcut" });
  let recording = false;
  shortcut.addEventListener("click", () => { recording = true; shortcut.textContent = "Press keys…"; shortcut.focus(); });
  shortcut.addEventListener("blur", () => { if (recording) { recording = false; paint(); } });
  shortcut.addEventListener("keydown", event => {
    if (!recording) return;
    event.preventDefault();
    if (event.key === "Escape") { recording = false; paint(); return; }
    if (["Meta", "Alt", "Shift", "Control"].includes(event.key)) return;
    const mods = [event.ctrlKey && "ctrl", event.altKey && "alt", event.shiftKey && "shift", event.metaKey && "meta"].filter(Boolean);
    recording = false;
    if (!mods.includes("meta") && !mods.includes("ctrl")) { shortcutNote.textContent = "Include ⌘ or ⌃ in the shortcut."; paint(); return; }
    const spec = [...mods, event.code].join("+");
    shortcutNote.textContent = "";
    bridge.browser("miniPrefs", { key: "shortcut", value: spec }).then(state => {
      if (state.shortcut !== spec) shortcutNote.textContent = "That shortcut belongs to the browser. Choose another.";
      paint(state);
    }).catch(() => {});
  });
  const shortcutNote = el("small", { class: "muted", role: "status" });
  const sites = el("textarea", { rows: 2, placeholder: "github.com, docs.google.com", "aria-label": "Sites that always open in your main window" });
  sites.addEventListener("change", () => save("siteRules", sites.value.split(/[\s,]+/).filter(Boolean)));
  const apps = el("div", { class: "mini-app-rules" });
  function paint(state) {
    if (!state) { bridge.browser("miniPrefs", {}).then(paint).catch(() => {}); return; }
    for (const [key, box] of Object.entries(boxes)) box.checked = !!state[key];
    outside.value = state.outside;
    if (!recording) shortcut.textContent = state.shortcutLabel || "None";
    if (document.activeElement !== sites) sites.value = state.siteRules.join(", ");
    apps.replaceChildren(...Object.entries(state.appRules).map(([bundleId, rule]) => el("div", { class: "row" },
      el("span", { class: "grow", text: `Links from ${rule.name} open in ${rule.open === "main" ? "your Lima window" : "Mini Lima"}` }),
      el("button", { class: "ghost", onclick: () => save("appRule", { bundleId, open: null }) }, "Remove"))));
    call("system.previousApp").then(app => {
      if (!app?.bundleId || state.appRules[app.bundleId]) return;
      apps.append(el("div", { class: "row" }, el("span", { class: "grow muted", text: `Links from ${app.name}:` }),
        el("button", { class: "ghost", onclick: () => save("appRule", { ...app, open: "main" }) }, "Open in Lima window"),
        el("button", { class: "ghost", onclick: () => save("appRule", { ...app, open: "mini" }) }, "Open in Mini Lima")));
    }).catch(() => {});
  }
  paint();
  return el("div", { class: "mini-settings" },
    check("external", "Open links from other apps in Mini Lima", "Off: links you click in Mail, Messages or Slack open as a new tab in your last-used window. On: they open in a small window."),
    check("restoreFocus", "Go back to the app the link came from", "When you close Mini Lima."),
    check("reuse", "Reuse the open Mini Lima", "A second link goes on top of it as a card instead of opening another window."),
    check("rememberSize", "Remember its size", "For each app links come from, and for each arrangement of displays."),
    check("pinned", "Start Kept", "Every Mini Lima stays until you close it. Keep in its header keeps one."),
    check("hints", "Show the keys the first few times"),
    el("label", { class: "row" }, "Clicking outside", outside),
    el("div", { class: "row" }, el("span", { class: "grow" }, "Open Mini Lima"), shortcut), shortcutNote,
    el("label", { class: "mini-setting wide" }, el("span", {}, el("strong", { text: "Sites that open in your Lima window" }),
      el("small", { class: "muted", text: "Links to these skip Mini Lima." })), sites),
    el("div", { class: "mini-setting wide" }, el("strong", { text: "Apps" }), apps),
    el("p", { class: "muted" }, "In Mini Lima: ", el("kbd", { text: "esc" }), " puts the page away (it waits in Browsing Rewind for 7 days), ",
      el("kbd", { text: "⌘S" }), " saves it, ", el("kbd", { text: "⌘O" }), " opens it in Lima, ", el("kbd", { text: "⌘L" }), " shows the address."),
    el("div", { class: "row" }, el("button", { class: "ghost", onclick: () => save("restoreDefaults", true) }, "Restore defaults")));
}

/* Apple Passwords: the passwords and passkeys saved on this Mac (iCloud
 * Keychain) fill in Lima through Apple's own iCloud Passwords add-on, which
 * talks to macOS's Passwords helper on this Mac. */
function passwordSettings() {
  const status = el("p", { class: "muted", role: "status" });
  const button = el("button", { class: "primary" });
  let state = null;
  const paint = next => {
    state = next;
    button.disabled = !next.available;
    button.textContent = next.installed ? "Turn off Apple Passwords" : "Use Apple Passwords";
    button.className = next.installed ? "ghost" : "primary";
    status.textContent = next.reason === "approval" ? "Waiting for Apple's approval. Until then, macOS won't let Lima use Apple Passwords, so Lima keeps Apple's add-on off."
      : !next.available ? "This Mac's Passwords helper wasn't found. Apple Passwords needs macOS 14 or later."
      : next.installed ? "On. Click the key icon in the toolbar, or a password field, to fill from Passwords. The first time, enter the code macOS shows to connect it."
      : "Off. Turn it on to fill passwords and passkeys you've saved in Safari or the Passwords app, through Apple's iCloud Passwords add-on (from Mozilla's add-ons site).";
  };
  button.addEventListener("click", async () => {
    button.disabled = true;
    status.textContent = state?.installed ? "Turning off…" : "Installing Apple's add-on…";
    try { paint(await bridge.browser("applePasswords", { action: state?.installed ? "disable" : "enable" })); }
    catch (error) { status.textContent = errorText(error); button.disabled = false; }
  });
  bridge.browser("applePasswords", { action: "status" }).then(paint).catch(error => { status.textContent = errorText(error); });
  return el("div", {}, el("div", { class: "row" }, button), status);
}

/* Diagnostics: the browser's and the runtime's checks. Report Issue
 * (report-issue.js) can include them. */
const DIAGNOSTIC_STATES = { ok: ["OK", "ok"], warn: ["Check", "warn"], bad: ["Problem", "bad"], unknown: ["Unknown", ""] };

/** Every check, from the browser and the runtime. One side failing to answer
 * is a result too. */
async function collectDiagnostics() {
  const lost = (id, name) => error => [{ id, name, state: "unknown", detail: errorText(error) }];
  const [browserRows, runtimeRows] = await Promise.all([
    bridge.browser("diagnostics").catch(lost("browser", "Browser checks")),
    call("support.diagnostics").catch(lost("runtime", "Lima's runtime")),
  ]);
  return [...runtimeRows, ...browserRows];
}

function diagnosticsSettings() {
  const list = el("ul", { class: "diagnostics-list" });
  const status = el("p", { class: "muted", role: "status" });
  const only = el("input", { type: "checkbox", onchange: () => paint() });
  let rows = [];
  function paint() {
    const shown = only.checked ? rows.filter(row => row.state !== "ok") : rows;
    list.replaceChildren(...shown.map(row => {
      const [label, tone] = DIAGNOSTIC_STATES[row.state] ?? DIAGNOSTIC_STATES.unknown;
      return el("li", { "data-check": row.id, "data-state": row.state },
        el("div", { class: "row" }, el("strong", { text: row.name }), el("span", { class: "spacer" }), el("span", { class: `badge ${tone}`, text: label })),
        el("span", { class: "muted", text: row.detail }));
    }));
    if (!rows.length) return;
    const found = rows.filter(row => row.state !== "ok").length;
    status.textContent = found ? `${found} of ${rows.length} checks aren't OK.` : `All ${rows.length} checks are OK.`;
  }
  const run = el("button", { class: "ghost", onclick: async () => {
    run.disabled = true;
    status.textContent = "Checking…";
    rows = await collectDiagnostics();
    paint();
    run.disabled = false;
  } }, "Run checks");
  return el("div", {},
    el("p", { class: "muted", text: "Checks the browser and its macOS permissions on this Mac. The results stay here and the check leaves your camera and microphone off." }),
    el("div", { class: "row" }, run, el("label", { class: "row appearance-checkbox" }, only, "Show issues only")), status, list);
}

/** Opens the microphone or camera the way a website does, only when asked,
 * and always closes it: when stopped, after 20 seconds, or on leaving. */
function deviceSettings() {
  const TEST_MS = 20_000;
  const stops = new Set();
  window.addEventListener("pagehide", () => { for (const stop of [...stops]) stop(); });
  const device = (id, name, constraints, show) => {
    const status = el("p", { class: "muted", role: "status", "data-device": id });
    const view = el("div", { class: "device-view", hidden: true });
    const settings = el("button", { class: "ghost", hidden: true, onclick: () => {
      bridge.browser("mediaPermissionSettings", { pane: id }).catch(error => { status.textContent = errorText(error); });
    } }, `Open ${name} Settings`);
    let stop = null;
    let waiting = false;
    const button = el("button", { class: "ghost", onclick: async () => {
      if (stop) { stop("Stopped."); return; }
      if (waiting) return;
      waiting = true;
      button.disabled = true;
      settings.hidden = true;
      status.textContent = `Starting the ${name.toLowerCase()}… Lima and macOS may ask first.`;
      try {
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        // Settings may have moved on while you answered.
        if (!button.isConnected) { for (const track of stream.getTracks()) track.stop(); return; }
        let finish = null;
        let timer = 0;
        stop = message => {
          clearTimeout(timer);
          stops.delete(stop);
          stop = null;
          for (const track of stream.getTracks()) track.stop();
          try { finish?.(); } catch {}
          view.replaceChildren();
          view.hidden = true;
          button.textContent = `Test ${name.toLowerCase()}`;
          if (message) status.textContent = message;
        };
        stops.add(stop);
        timer = setTimeout(() => stop?.("It works. The test has ended."), TEST_MS);
        for (const track of stream.getTracks()) track.addEventListener("ended", () => stop?.("It stopped on its own. It may have been disconnected."));
        button.textContent = "Stop";
        view.hidden = false;
        finish = await show(view, stream);
        // Stopped while its view was starting.
        if (!stop) { try { finish?.(); } catch {} }
        else status.textContent = `${name} is on. It turns off by itself in 20 seconds.`;
      } catch (error) {
        stop?.();
        const access = (await bridge.browser("mediaPermissionState").catch(() => null))?.[id];
        status.textContent = deviceFailure(error?.name, access);
        settings.hidden = access !== "denied";
      } finally {
        waiting = false;
        button.disabled = false;
      }
    } }, `Test ${name.toLowerCase()}`);
    if (!navigator.mediaDevices?.getUserMedia) {
      button.disabled = true;
      status.textContent = "This page can't open devices.";
    }
    return el("div", { class: "device-test" }, el("div", { class: "row" }, el("strong", { text: name }), el("span", { class: "spacer" }), button), status, settings, view);
  };
  const microphone = device("microphone", "Microphone", { audio: true }, (view, stream) => {
    const meter = el("meter", { min: "0", max: "1", value: "0", "aria-label": "Microphone level" });
    view.append(meter);
    const audio = new AudioContext();
    const analyser = audio.createAnalyser();
    audio.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      meter.value = Math.min(1, Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length) * 4);
    }, 80);
    return () => { clearInterval(timer); audio.close(); };
  });
  const camera = device("camera", "Camera", { video: true }, async (view, stream) => {
    const video = el("video", { "aria-label": "Camera preview" });
    video.muted = true;
    video.srcObject = stream;
    view.append(video);
    await video.play();
    return () => { video.srcObject = null; };
  });
  const heard = el("p", { class: "muted", role: "status" });
  const sound = el("button", { class: "ghost", onclick: async () => {
    sound.disabled = true;
    const audio = new AudioContext();
    try {
      await audio.resume();
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      volume.gain.value = 0.1;
      tone.frequency.value = 440;
      tone.connect(volume).connect(audio.destination);
      tone.start();
      heard.textContent = "Playing a short sound…";
      await new Promise(resolve => setTimeout(resolve, 700));
      tone.stop();
      heard.textContent = "Played. If you didn't hear it, check the volume and the sound output.";
    } catch (error) { heard.textContent = `Couldn't play it (${error?.name ?? error}).`; }
    finally { audio.close().catch(() => {}); sound.disabled = false; }
  } }, "Play test sound");
  const permissionStatus = el("p", { class: "muted", role: "status" });
  const reset = el("button", { class: "ghost", onclick: async () => {
    reset.disabled = true;
    try {
      const failed = await bridge.browser("resetMediaPermissions");
      if (failed) permissionStatus.textContent = failed.length
        ? `macOS couldn’t reset ${failed.join(", ")}. Check those permissions in System Settings.`
        : "Permissions reset. Quit and reopen Lima, then grant access when your site asks.";
    } catch (error) { permissionStatus.textContent = errorText(error); }
    finally { reset.disabled = false; }
  } }, "Reset Media Permissions…");
  const screen = el("button", { class: "ghost", onclick: () => {
    bridge.browser("mediaPermissionSettings", { pane: "screen" }).catch(error => { permissionStatus.textContent = errorText(error); });
  } }, "Open Screen Recording Settings");
  return el("div", {},
    el("p", { class: "muted", text: "Check your devices here. To verify a site’s permissions, run its own call test." }),
    microphone, camera,
    el("div", { class: "device-test" }, el("div", { class: "row" }, el("strong", { text: "Speakers" }), el("span", { class: "spacer" }), sound), heard),
    el("details", {}, el("summary", { text: "Troubleshoot macOS permissions" }),
      el("p", { class: "muted", text: "If permissions stopped working after an update, reset Lima’s camera, microphone and screen recording decisions." }),
      el("div", { class: "row" }, screen, reset), permissionStatus));
}

/** Freeze reports (HangWatchdog): when Lima stopped answering for 10 seconds,
 * what it was doing. Kept on this Mac; problem reports include the latest. */
function freezeSettings() {
  const list = el("ul", { class: "freeze-list" });
  const status = el("p", { class: "muted", role: "status" });
  const sample = el("input", { type: "checkbox" });
  const ask = (action, data = {}) => bridge.browser("hangReports", { action, ...data });
  const when = text => new Date(text).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const summary = report => report.state === "ended" ? "Lima quit unexpectedly."
    : report.state === "recovered"
      ? `Lima didn't respond for ${Math.round(report.recoveredAfter ?? report.unansweredFor)} seconds, then recovered.`
      : `Lima stopped responding (no answer for ${Math.round(report.unansweredFor)} seconds).`;
  const paint = state => {
    sample.checked = !!state?.sampling;
    const reports = state?.reports ?? [];
    list.replaceChildren(...reports.map(report => {
      const text = JSON.stringify(report, null, 2);
      const body = el("pre", { class: "support-preview", hidden: true, tabindex: "0", "aria-label": "Freeze report", text });
      return el("li", {},
        el("div", { class: "row" },
          el("span", { class: "grow" }, el("strong", { text: when(report.createdAt) }), " ", el("span", { class: "muted", text: summary(report) })),
          el("button", { class: "ghost", onclick: () => { body.hidden = !body.hidden; } }, "Show"),
          el("button", { class: "ghost", onclick: () => navigator.clipboard.writeText(text).then(() => { status.textContent = "Copied the report."; }, error => { status.textContent = errorText(error); }) }, "Copy"),
          el("button", { class: "ghost", "aria-label": `Delete the report from ${when(report.createdAt)}`,
            onclick: () => ask("delete", { id: report.id }).then(paint, error => { status.textContent = errorText(error); }) }, "Delete")),
        body);
    }));
    if (!reports.length) list.replaceChildren(el("li", { class: "muted", text: "No freezes recorded." }));
  };
  sample.addEventListener("change", () => ask("sample", { on: sample.checked }).then(paint, error => { status.textContent = errorText(error); }));
  ask("list").then(paint, error => { status.textContent = errorText(error); });
  return el("div", {},
    el("p", { class: "muted", text: "If Lima stops responding for 10 seconds, or quits unexpectedly, it saves a report here: what it was doing in the last 30 minutes, the Lima versions, and how busy it was. Reports stay on this Mac. Report Issue can include the latest two if you choose." }),
    list,
    el("label", { class: "row appearance-checkbox setting-check" }, sample, el("span", {}, el("strong", { text: "Sample the main thread during freezes" }),
      el("small", { class: "muted", text: "Reports then show the code Lima was running. Uses a little more energy while it's on." }))),
    status);
}

/* Daily encrypted backups of Lima's store, kept for a week; restoring one
 * takes effect when Lima next starts. Export writes notes as Markdown. */
function backupSettings() {
  const list = el("ul", { class: "backup-list" });
  const status = el("p", { class: "muted", role: "status" });
  const when = ms => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  async function draw() {
    const snapshots = await call("storage.snapshots");
    list.replaceChildren(...(snapshots.length ? snapshots : []).map(snapshot => el("li", { class: "row" },
      el("span", { text: snapshot.name.endsWith("-before-restore") ? `${when(snapshot.createdAt)} (before a restore)` : when(snapshot.createdAt) }),
      el("span", { class: "spacer" }),
      el("button", { class: "ghost", title: "Check this backup opens with this Mac's key, without restoring it", onclick: async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          const result = await call("storage.verifySnapshot", { name: snapshot.name });
          const items = `${result.records} records${result.attachments ? ` and ${result.attachments} attachments` : ""}`;
          status.textContent = result.ok ? `${when(snapshot.createdAt)}: all ${items} read back. It's good to restore.`
            : `${when(snapshot.createdAt)} is damaged: ${result.databaseOK ? "" : "the database failed its check. "}${result.unreadableRecords + result.unreadableAttachments} of ${items} can't be read. Restore a different backup.`;
          button.textContent = result.ok ? "Verified" : "Damaged";
        } catch (error) { status.textContent = errorText(error); }
        button.disabled = false;
      } }, "Verify"),
      el("button", { class: "ghost", onclick: async () => {
        if (!confirm(`Restore Lima's notes and settings to ${when(snapshot.createdAt)}? It takes effect when Lima restarts; what you have now is kept as a backup.`)) return;
        try { await call("storage.restoreSnapshot", { name: snapshot.name }); status.textContent = "Restart Lima to finish restoring."; }
        catch (error) { status.textContent = errorText(error); }
      } }, "Restore…"))));
    if (!snapshots.length) list.replaceChildren(el("li", { class: "muted", text: "The first backup is made automatically within a day." }));
  }
  const now = el("button", { class: "ghost", onclick: async () => {
    try { await call("storage.snapshotNow"); status.textContent = "Backed up."; await draw(); } catch (error) { status.textContent = errorText(error); }
  } }, "Back up now");
  const exporter = el("button", { class: "ghost", onclick: async () => {
    try {
      const result = await bridge.browser("browserData", { action: "export" });
      status.textContent = `Exported ${result.notes} note${result.notes === 1 ? "" : "s"}${result.automations ? ` and ${result.automations} automation${result.automations === 1 ? "" : "s"}` : ""} to ${result.path.replace(/^\/Users\/[^/]+/, "~")}.`;
    } catch (error) { status.textContent = errorText(error); }
  } }, "Export…");
  const conversations = el("button", { class: "ghost", onclick: async () => {
    try {
      const result = await bridge.browser("exportConversations", {});
      if (!result) return;
      status.textContent = `Exported ${result.conversations} conversation${result.conversations === 1 ? "" : "s"} to ${result.path.replace(/^\/Users\/[^/]+/, "~")}.`;
    } catch (error) { status.textContent = errorText(error); }
  } }, "Export AI conversations to Markdown…");
  draw().catch(error => { status.textContent = errorText(error); });
  return el("div", {},
    el("p", { class: "muted", text: "Lima backs up its encrypted store once a day and keeps a week of backups on this Mac. Verify checks a backup opens with this Mac's key before you restore it. Export saves your notes as Markdown in their folders, with their images, and your automations. Conversations with the AI that earlier versions of Lima included can be saved as Markdown too." }),
    list, el("div", { class: "row" }, now, exporter, conversations), status);
}

function legalNotices() {
  const notices = [
    ["Website terms.", "Websites and services you use through Lima have their own terms and privacy policies."],
    ["No tracking.", "Lima collects no usage statistics, analytics or telemetry, and sends nothing unless you send a report yourself."],
    ["No built-in AI.", "Apps reach Lima only if you connect them, and only with the access you grant."],
    ["Google is the default search engine.", "For new installs. Change it in Settings → Browsing; Lima never changes your choice."],
    ["Provided as is.", "Lima is free software provided without warranties of any kind, to the extent the law allows."],
    ["Not affiliated.", "Lima isn't affiliated with or endorsed by Mozilla, Zen, Apple or Google. Their names and logos are trademarks of their owners."],
    ["Open source.", "Lima is open source under the Mozilla Public License 2.0, built on Zen and Firefox under the same license. The Notebook's editor uses ProseMirror and Yjs (MIT). Bundled components keep their own licenses."],
  ];
  const link = (label, url) => el("button", { class: "ghost", onclick: () => bridge.openTab(url) }, label);
  return el("div", { class: "legal-notices" },
    el("ul", { class: "privacy-facts" }, notices.map(([title, text]) => el("li", {}, icon("check"), el("span", {}, el("strong", { text: title }), " ", text)))),
    el("div", { class: "row" },
      link("Licenses", "about:license"),
      link("Legal Center and PDFs", "https://lima.liamhosfeld.com/legal")),
    policyLinks([["Terms of Service", "terms"], ["End User License Agreement", "eula"], ["Open-source licenses", "licenses"],
      ["Connected Apps Policy", "ai-usage"], ["Partner Terms", "partner"]]));
}

/** Lima's one Lock (LimaAppLock, LimaCensor; Censor Mode and App Lock
 * merged): lock now, the PIN, and when Lima locks by itself. Only a salted
 * hash of the PIN is kept; Touch ID or the Mac's password also unlock, and
 * with no PIN they're the way. Every PIN is entered as four dots and
 * checked on its last digit. */
function lockSettings() {
  const lock = (action, data = {}) => bridge.browser("appLock", { action, ...data });
  const message = error => errorText(error).replace(/^(Error: )+/, "");
  const status = el("p", { class: "muted", role: "status", "aria-live": "polite" });
  const onOpen = el("input", { type: "checkbox" });
  const away = el("select", { "aria-label": "Lock after you're away for" },
    [[0, "Never"], [1, "1 minute"], [5, "5 minutes"], [15, "15 minutes"], [60, "1 hour"]].map(([value, text]) => el("option", { value: String(value), text })));
  const onSleep = el("input", { type: "checkbox" });
  const form = el("div", { class: "lock-form", hidden: true });
  const pinState = el("p", { class: "muted lock-pin-state" });
  const setPIN = el("button", { class: "ghost lock-set", onclick: () => showForm("set") }, "Set PIN…");
  const change = el("button", { class: "ghost lock-change", onclick: () => showForm("change") }, "Change PIN…");
  const remove = el("button", { class: "ghost lock-remove", onclick: () => showForm("remove") }, "Remove PIN…");
  const upgrade = el("p", { class: "muted lock-upgrade", hidden: true, text: "PINs are now 4 digits. Yours still works; change it to a 4-digit PIN when you're ready." });
  const pinRow = el("div", { class: "row lock-pin-row" }, setPIN, change, remove);
  const options = el("div", { class: "lock-options" },
    el("label", { class: "row appearance-checkbox setting-check" }, onOpen, el("span", {}, el("strong", { text: "Lock when Lima opens" }),
      el("small", { class: "muted", text: "Lima opens locked until you enter your PIN, or use Touch ID or your Mac's password. Needs a PIN." }))),
    el("label", { class: "row" }, "Lock after you're away for", away),
    el("label", { class: "row appearance-checkbox" }, onSleep, "Lock when your Mac sleeps"));
  let current = null;
  function paint(state) {
    current = state;
    onOpen.checked = !!state?.enabled;
    const editing = !form.hidden;
    pinState.textContent = state?.pinSet ? "Your 4-digit PIN unlocks Lima, and so do Touch ID and your Mac's password."
      : "No PIN: Touch ID or your Mac's password unlocks Lima.";
    setPIN.hidden = !!state?.pinSet;
    change.hidden = remove.hidden = !state?.pinSet;
    pinRow.hidden = editing;
    upgrade.hidden = !state?.pinNeedsUpdate;
    away.value = String(state?.awayMinutes ?? 0);
    onSleep.checked = !!state?.onSleep;
  }
  /** kind: "set" (a new PIN), "on" (a new PIN, and lock when Lima opens),
   * "reuse" (your PIN, to lock when Lima opens), "stop" (your PIN, to stop
   * that), "change" or "remove". */
  function showForm(kind) {
    const steps = newPINSteps();
    const needsCurrent = !["set", "on"].includes(kind);
    const needsNew = ["set", "on", "change"].includes(kind);
    let currentPIN = null;
    const prompt = el("p", { class: "lima-pin-prompt" });
    const hint = el("small", { class: "muted", hidden: true, text: "Press Return when you're done." });
    const dots = pinDots(document, { onComplete: pin => enter(pin), onRefused: text => { status.textContent = text; } });
    dots.input.classList.add("lock-pin");
    const stage = () => (needsCurrent && currentPIN == null ? "current" : "new");
    const paintStep = () => {
      if (stage() === "current") {
        prompt.textContent = kind === "change" ? "Enter your current PIN" : "Enter your PIN";
        dots.length = lengthFromStatus(current);
      } else {
        prompt.textContent = steps.prompt;
        dots.length = 4;
      }
      hint.hidden = dots.length != null;
      dots.clear();
      dots.focus();
    };
    const done = () => { currentPIN = null; form.hidden = true; form.replaceChildren(); paint(current); };
    const finish = (state, text) => { form.hidden = true; paint(state); status.textContent = text; done(); };
    const refuse = async text => {
      await dots.wrong();
      status.textContent = text;
      paintStep();
    };
    async function enter(pin) {
      status.textContent = "";
      try {
        if (stage() === "current") {
          if (kind === "reuse") return finish(await lock("requireOnOpen", { pin }), "Lima will lock when it opens.");
          if (kind === "stop") return finish(await lock("requireOnOpen", { pin, on: false }), "Lima opens without locking. Your PIN still unlocks it.");
          if (kind === "remove") return finish(await lock("disable", { pin }), "PIN removed. Touch ID or your Mac's password unlocks Lima.");
          // Changing: check the current PIN first, then the new one twice.
          const result = await lock("check", { pin });
          if (!result?.ok) return refuse(result?.message ?? "Wrong PIN. Try again.");
          currentPIN = pin;
          return paintStep();
        }
        if (!needsNew) return null;
        const next = steps.enter(pin);
        if (next.step === "again") return paintStep();
        if (next.step === "first") return refuse(next.error);
        if (kind === "change") return finish(await lock("setPIN", { current: currentPIN, pin: next.pin }), "PIN changed.");
        const state = await lock("setPIN", { pin: next.pin, lockOnOpen: kind === "on" });
        return finish(state, kind === "on" ? "Lima will lock when it opens." : "PIN set. It unlocks Lima.");
      } catch (error) {
        steps.reset();
        return refuse(message(error));
      }
    }
    const withMac = { stop: ["stopOnOpenWithMac", "Lima opens without locking. Your PIN still unlocks it."],
      remove: ["disableWithMac", "PIN removed. Touch ID or your Mac's password unlocks Lima."] }[kind];
    form.replaceChildren(prompt, el("div", { class: "lock-dots" }, dots.element), hint,
      el("div", { class: "row" },
        withMac ? el("button", { class: "ghost", onclick: async () => {
          try { finish(await lock(withMac[0]), withMac[1]); }
          catch (error) { status.textContent = message(error); }
        } }, "Use Mac Password…") : null,
        el("button", { class: "ghost", onclick: done }, "Cancel")));
    form.hidden = false;
    pinRow.hidden = true;
    status.textContent = "";
    paintStep();
  }
  onOpen.addEventListener("change", () => {
    onOpen.checked = !!current?.enabled;
    showForm(current?.enabled ? "stop" : current?.pinSet ? "reuse" : "on");
  });
  away.addEventListener("change", () => lock("prefs", { awayMinutes: Number(away.value) }).then(paint).catch(error => { status.textContent = message(error); }));
  onSleep.addEventListener("change", () => lock("prefs", { onSleep: onSleep.checked }).then(paint).catch(error => { status.textContent = message(error); }));
  lock("status").then(state => {
    paint(state);
    // "Set New PIN" from the notice after an older PIN unlocked Lima.
    if (state?.pinSet && new URLSearchParams(location.search).get("pin") === "change") {
      showForm("change");
      form.scrollIntoView?.({ block: "center" });
    }
  }).catch(error => { status.textContent = message(error); });
  return card("Lock",
    el("p", { class: "muted", text: "Locking Lima blurs your pages, tabs and toolbar and locks them, so you can share your screen or step away. Pages keep running underneath, and apps connected to Lima wait until you unlock. It stays locked if Lima restarts." }),
    el("div", { class: "row" },
      el("button", { class: "ghost lock-now", onclick: () => lock("lockNow").catch(error => { status.textContent = message(error); }) }, "Lock Now"),
      el("small", { class: "muted", text: "Or press ⌃⌘H." })),
    pinState, upgrade, pinRow, form, options, status);
}

/** How much room Browsing Rewind's page pictures may use, and sites they skip. */
/** Website shortcuts: type a word in the address field to open a site. */
function siteShortcutSettings() {
  const list = el("ul", { class: "site-shortcuts" });
  const word = el("input", { type: "text", placeholder: "gh", maxlength: "24", "aria-label": "Shortcut", class: "site-shortcut-word" });
  const address = el("input", { type: "text", placeholder: "github.com", "aria-label": "Website", class: "site-shortcut-address" });
  const message = el("p", { class: "muted", role: "status" });
  const paint = prefs => {
    const shortcuts = Object.entries(prefs?.siteShortcuts ?? {}).sort(([a], [b]) => a.localeCompare(b));
    list.replaceChildren(...shortcuts.map(([key, url]) => el("li", { class: "row" },
      el("kbd", { text: key }), el("span", { class: "grow", text: url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") }),
      el("button", { class: "ghost", "aria-label": `Remove ${key}`, onclick: () => save({ remove: key }) }, "Remove"))));
    list.hidden = !shortcuts.length;
  };
  const save = value => bridge.browser("browsingPrefs", { key: "siteShortcuts", value })
    .then(prefs => { paint(prefs); message.textContent = ""; return true; })
    .catch(error => { message.textContent = errorText(error); return false; });
  const add = async event => {
    event.preventDefault();
    if (await save({ word: word.value, address: address.value })) { word.value = ""; address.value = ""; word.focus(); }
  };
  bridge.browser("browsingPrefs", {}).then(paint).catch(() => {});
  return el("div", {},
    el("p", { class: "muted", text: "Type a shortcut in the address field or Lima Search and press Return to open its site. Put %s in the address (en.wikipedia.org/wiki/%s) and the words you type after the shortcut fill it in." }),
    list,
    el("form", { class: "row", onsubmit: add }, word, address, el("button", { type: "submit" }, "Add")),
    message);
}

function rewindPictureSettings() {
  const budget = el("select", { "aria-label": "Space for page pictures" },
    [[0, "Off"], [100, "100 MB"], [200, "200 MB"], [500, "500 MB"], [1024, "1 GB"]].map(([value, text]) => el("option", { value: String(value), text })));
  const used = el("span", { class: "muted" });
  const keep = el("select", { "aria-label": "Keep pages for" },
    [[7, "1 week"], [30, "30 days"], [90, "90 days"], [365, "1 year"]].map(([value, text]) => el("option", { value: String(value), text })));
  const skip = el("input", { type: "text", placeholder: "example.com, intranet.work", "aria-label": "Sites without pictures" });
  const show = state => {
    if (!state) return;
    budget.value = [0, 100, 200, 500, 1024].includes(state.budgetMB) ? String(state.budgetMB) : "200";
    keep.value = String(state.retentionDays ?? 30);
    skip.value = (state.exclusions ?? "").split(",").filter(Boolean).join(", ");
    used.textContent = state.usedBytes == null ? "" : `Using ${(state.usedBytes / 1048576).toFixed(state.usedBytes < 10485760 ? 1 : 0)} MB`;
  };
  const save = payload => bridge.browser("rewindStorage", payload).then(show).catch(error => { used.textContent = errorText(error); });
  budget.addEventListener("change", () => save({ budgetMB: Number(budget.value) }));
  skip.addEventListener("change", () => save({ exclusions: skip.value }));
  keep.addEventListener("change", () => save({ retentionDays: Number(keep.value) }));
  save({});
  return el("div", {},
    el("label", { class: "row" }, "Keep closed and cleared pages for", keep),
    el("label", { class: "row" }, "Keep page pictures up to", budget, used),
    el("label", { class: "row" }, "Never for", skip),
    el("p", { class: "muted", text: "Small pictures help you recognise pages in Browsing Rewind. They stay on this Mac, encrypted, and the oldest go first when they reach this size. Never taken in private windows or on sign-in, account, checkout, banking, mail, health or tax pages, or addresses carrying a code. Clearing History deletes them. Sessions you save stay until you forget them." }));
}

/** What Lima keeps and where: plain facts, first. */
function privacySummary() {
  const facts = [
    "Lima encrypts Notebook data, Browsing Rewind and clipboard history on this Mac with a key only this Mac's Secure Enclave can unlock.",
    "Lima collects no usage statistics or telemetry and doesn’t record your activity unless you turn on Remember what you read below, which stays on this Mac, encrypted.",
    "Other apps can’t use Lima unless you let them in Integrations, and never see passwords, cookies or private windows.",
    "Private browsing history stays out of Browsing Rewind and Recently Cleared.",
    "Page cleanup (hiding AI answers, ads and Shorts) runs on your Mac and sends nothing anywhere.",
    "Ad blocking runs on your Mac with uBlock Origin, built in. Its lists arrive only with Lima's own updates.",
    "No generative AI, cloud models or agents. On-device learning is off until you turn it on below, and stays on this Mac, encrypted.",
  ];
  return el("ul", { class: "privacy-facts" }, facts.map(text => el("li", {}, icon("check"), el("span", { text }))));
}

function updateSettings() {
  const mascot = companion("chat-avatar");
  const installed = el("span", { class: "muted" });
  const heading = el("h2", { text: "Checking update status…" });
  const detail = el("p", { class: "muted" });
  const outcome = el("p", { class: "update-outcome", role: "status", hidden: true });
  const progress = el("progress", { "aria-label": "Update in progress", hidden: true });
  const check = el("button", { class: "ghost", disabled: true, onclick: () => run("checkForUpdate") }, "Check for Updates");
  const install = el("button", { class: "primary", hidden: true, onclick: () => run("installUpdate") }, "Restart to Update");
  const notes = el("details", { id: "release-notes", class: "upgrade-notes", hidden: true, open: location.hash === "#release-notes" },
    el("summary", { text: "What’s New" }));
  const notesContent = el("section");
  notes.append(notesContent);
  const whatsNew = el("button", { class: "ghost", onclick: () => {
    if (notes.hidden) bridge.openTab("https://github.com/hosfeldli/lima/releases");
    else bridge.openTab("about:lima?view=whats-new");
  } }, "View What's New");
  const checked = el("small", { class: "muted" });
  const node = el("div", { class: "update-settings" },
    el("div", { class: "update-summary" }, mascot, el("div", { class: "grow", role: "status" }, installed, heading, detail)),
    progress, outcome, el("div", { class: "row update-actions" }, check, install, whatsNew, checked), notes);
  let state;
  let working;
  let revision = 0;
  const phases = {
    disabled: ["Automatic updates are off", "This build is outside the stable update channel."],
    idle: ["Lima is up to date", ""],
    checking: ["Checking for updates…", "Contacting the Lima release server."],
    available: ["Downloading update…", "Preparing the download."],
    downloading: ["Downloading update…", "Lima verifies the update’s signature before offering to install it."],
    verifying: ["Verifying update…", "Checking the signature and code signing before offering to install it."],
    ready: ["Ready to Restart", "Restart now, or it installs when you quit Lima. Lima reopens with this browser profile, tabs, folders and settings."],
    installing: ["Restarting Lima…", "Saving the browser session before replacing the app."],
    failed: ["Update Failed", "Your current version keeps working. Try again."],
  };
  function paint() {
    if (!state) return;
    const { phase, version, currentVersion, checkedAt, lastInstall, error } = state;
    const [label, explanation] = phases[phase] ?? phases.idle;
    const busy = working || ["checking", "available", "downloading", "verifying", "installing"].includes(phase);
    installed.textContent = currentVersion ? `Lima ${currentVersion} · ${phase === "disabled" ? "Development" : "Stable"}` : "Lima";
    heading.textContent = phase === "ready" && version ? `Lima ${version} · Ready to Restart`
      : phase === "idle" && !checkedAt ? "Check for a new version" : label;
    detail.textContent = phase === "idle" && !checkedAt ? "Check for the latest stable release." : explanation;
    notes.hidden = !state.releaseNotes;
    if (state.releaseNotes && notesContent.limaNotes !== state.releaseNotes) {
      notesContent.limaNotes = state.releaseNotes;
      notesContent.replaceChildren(markdown(state.releaseNotes));
    }
    outcome.hidden = !(error || lastInstall?.ok === false);
    outcome.textContent = error || lastInstall?.error || "";
    progress.hidden = !busy;
    // Real download progress when lima-host reports it; indeterminate otherwise.
    if (phase === "downloading" && state.progress != null) { progress.max = 1; progress.value = state.progress; }
    else progress.removeAttribute("value");
    if (phase === "downloading" && state.progress != null) detail.textContent = `${Math.round(state.progress * 100)}% · ${explanation}`;
    check.disabled = Boolean(busy);
    check.hidden = ["disabled", "ready", "installing"].includes(phase);
    check.textContent = phase === "failed" ? "Retry" : "Check for Updates";
    install.hidden = phase !== "ready";
    install.disabled = Boolean(busy);
    checked.textContent = checkedAt ? `Last checked ${new Date(checkedAt).toLocaleString()}` : "";
    setCompanionState(mascot, busy ? "think" : phase === "ready" ? "complete" : phase === "failed" ? "failed" : "idle");
  }
  async function run(kind) {
    const ticket = revision;
    working = kind !== "updateStatus";
    if (kind === "checkForUpdate") state = { ...state, phase: "checking", error: null };
    paint();
    try {
      const result = await bridge.browser(kind, {});
      if (result && revision === ticket && !(kind === "checkForUpdate" && result.phase === "idle")) state = result;
    } catch (error) {
      state = { ...state, phase: kind === "installUpdate" ? "ready" : "failed", error: errorText(error) };
    } finally { working = false; paint(); }
  }
  const unsubscribe = onEvent(({ event, data }) => {
    if (event !== "update.status" || !data) return;
    revision++;
    state = data;
    paint();
  });
  window.addEventListener("pagehide", unsubscribe, { once: true });
  run("updateStatus");
  return node;
}

function sidebarSettings() {
  const node = el("div", { class: "settings-shortcuts" });
  const names = UTILITY_SHORTCUTS;
  async function draw() {
    const saved = await bridge.browser("sidebarShortcuts", {});
    const { order, hidden } = utilityLayout(saved);
    async function save(next) {
      await bridge.browser("saveSidebarShortcuts", { order: next, hidden: [...hidden] });
      await draw();
    }
    node.replaceChildren(...order.map((id, index) => {
      const move = delta => {
        const next = [...order];
        [next[index], next[index + delta]] = [next[index + delta], next[index]];
        save(next);
      };
      return el("div", { class: "row" }, toggle(names[id], !hidden.has(id), visible => {
        if (visible) hidden.delete(id); else hidden.add(id);
        save(order);
      }), el("span", { class: "spacer" }),
      el("button", { class: "ghost icon-only", disabled: index === 0, "aria-label": "Move up " + names[id], onclick: () => move(-1) }, "↑"),
      el("button", { class: "ghost icon-only", disabled: index === order.length - 1, "aria-label": "Move down " + names[id], onclick: () => move(1) }, "↓"));
    }));
  }
  draw().catch(error => fail(node, error));
  return node;
}

const SEARCH_ROW = "label, .row, .settings-link-row, li, .browser-setting";
const SEARCH_HEADING = "h1, h2, h3, summary, legend, .settings-pane-head";
const SKIP_MARK = new Set(["BUTTON", "OPTION", "SELECT", "TEXTAREA", "INPUT", "SCRIPT", "STYLE", "KBD", "MARK"]);

/** Settings' search: in each shown pane (`panes`, [{ pane, byWords }], the
 * ones shown for their contents rather than their name), hides what doesn't match `terms` down
 * to the row, keeping card titles and section names as headings; marks the
 * words in what's left and scrolls to the first. A pane that matches only
 * by its keywords shows whole. No terms: everything back. */
export function narrowSettings(content, terms, panes) {
  for (const node of content.querySelectorAll("[data-search-hidden]")) node.removeAttribute("data-search-hidden");
  for (const mark of content.querySelectorAll("mark.settings-match")) mark.replaceWith(...mark.childNodes);
  content.normalize();
  if (!terms.length) return;
  const named = settingsMatching(terms);
  const forced = new Set(named.map(setting => rowForSetting(content, setting)).filter(Boolean));
  const textOf = node => `${node.textContent} ${[node, ...node.querySelectorAll("[aria-label], [title], [placeholder]")]
    .map(child => `${child.getAttribute?.("aria-label") ?? ""} ${child.getAttribute?.("title") ?? ""} ${child.getAttribute?.("placeholder") ?? ""}`).join(" ")}`.toLowerCase();
  const matches = node => { const text = textOf(node); return terms.every(term => text.includes(term)); };
  const hasForced = node => [...forced].some(row => node === row || node.contains(row));
  // Shows `node` only as far as it holds the words, down to the row; false
  // when nothing in it is left. A pane found only by its keywords shows whole.
  const narrow = (node, top = false, byWords = false) => {
    const kids = [...node.children];
    const hits = kids.filter(kid => !kid.matches(SEARCH_HEADING) && (hasForced(kid) || matches(kid)));
    // The words are spread over several settings: none of them matches.
    // A paragraph or control holds them itself.
    if (!hits.length) return top ? byWords : !node.querySelector(SEARCH_ROW);
    let any = false;
    for (const kid of kids) {
      if (kid.matches(SEARCH_HEADING)) continue;
      let show = hits.includes(kid);
      if (show) {
        const title = kid.querySelector(":scope > h2, :scope > summary");
        // A row, or a card whose own title matches, shows whole.
        const whole = forced.has(kid) || (kid.matches(SEARCH_ROW) && !kid.querySelector(SEARCH_ROW)) || (title && matches(title));
        if (!whole) show = narrow(kid);
        if (show && kid.localName === "details") kid.open = true;
      }
      if (!show) kid.setAttribute("data-search-hidden", "");
      any ||= show;
    }
    if (!any && top && byWords) {
      for (const kid of kids) kid.removeAttribute("data-search-hidden");
      return true;
    }
    return any;
  };
  for (const { pane, byWords } of panes) if (!narrow(pane, true, byWords)) pane.hidden = true;
  // Mark the words in what's shown.
  const pattern = new RegExp(terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
  const walker = content.ownerDocument.createTreeWalker(content, NodeFilter.SHOW_TEXT, { acceptNode: text => {
    for (let parent = text.parentElement; parent && parent !== content; parent = parent.parentElement) {
      if (SKIP_MARK.has(parent.tagName) || parent.hidden || parent.hasAttribute("data-search-hidden")) return NodeFilter.FILTER_REJECT;
    }
    pattern.lastIndex = 0;
    return pattern.test(text.data) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
  } });
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const text of texts.slice(0, 400)) {
    const parts = [];
    let last = 0;
    for (const match of text.data.matchAll(pattern)) {
      if (match.index > last) parts.push(text.data.slice(last, match.index));
      parts.push(el("mark", { class: "settings-match", text: match[0] }));
      last = match.index + match[0].length;
    }
    if (last < text.data.length) parts.push(text.data.slice(last));
    text.replaceWith(...parts);
  }
  const first = [...content.querySelectorAll("mark.settings-match")].find(mark => mark.offsetParent !== null)
    ?? [...forced].find(row => row.offsetParent !== null);
  first?.scrollIntoView({ block: "center" });
}

/** A setting's row in the shown panes, or null: Firefox's and Zen's carry
 * their id, Lima's are found by their words. */
function rowForSetting(content, setting) {
  const byId = content.querySelector(`.settings-pane:not([hidden]) [data-setting="${CSS.escape(setting.id)}"]`);
  if (byId) return byId;
  const words = [setting.title, setting.description, ...(setting.aliases ?? [])].map(text => String(text).toLowerCase());
  return [...content.querySelectorAll(".settings-pane:not([hidden]) :is(label, .row, .settings-link-row, li)")]
    .filter(node => words.some(word => word && node.textContent.toLowerCase().includes(word)))
    .sort((a, b) => a.textContent.length - b.textContent.length)[0] ?? null;
}

/** Finds the row for a setting from settings-index (by its title,
 * description or aliases), opens what hides it, scrolls to it and pulses it
 * once. Returns the row, or null when the pane doesn't show it. */
export function jumpToSetting(content, id) {
  const setting = settingById(id);
  if (!setting) return null;
  const words = [setting.title, setting.description, ...(setting.aliases ?? [])].map(text => String(text).toLowerCase());
  const rows = [...content.querySelectorAll(".settings-pane:not([hidden]) :is(label, .row, .settings-link-row, li)")]
    .filter(node => node.offsetParent !== null || node.closest("details:not([open])"));
  const text = node => node.textContent.toLowerCase();
  // Firefox's and Zen's rows carry their id; Lima's are found by their words.
  const found = content.querySelector(`.settings-pane:not([hidden]) [data-setting="${CSS.escape(id)}"]`)
    ?? rows.filter(node => words.some(word => word && text(node).includes(word)))
      .sort((a, b) => a.textContent.length - b.textContent.length)[0];
  if (!found) return null;
  for (let details = found.closest("details"); details; details = details.parentElement?.closest("details")) details.open = true;
  found.scrollIntoView({ block: "center" });
  pulse(found);
  return found;
}
