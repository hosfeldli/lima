import { BROWSER_ACTIONS, BROWSER_SETTINGS } from "./browser-settings.sys.mjs";
/* Individual settings ⌘K and Search can change in place ("tab previews"
 * offers the switch itself). Pure data; the panel reads and writes the
 * preferences. Each entry names the Settings section it lives in, so
 * "Open in Settings" lands on the right page.
 *
 * type: "bool" (a switch), "choice" ([value, label] pairs), "int" (min, max),
 * "text" (a few lines, such as website shortcuts), "string" (one line) or
 * "color". Every Firefox and Zen setting (browser-settings.sys.mjs) is here
 * too, after Lima's own. */

const LIMA_SETTINGS = [
  // Appearance
  { id: "theme", title: "Appearance", description: "Light, dark, or match macOS", section: "appearance", pref: "lima.theme", type: "choice",
    default: "system", choices: [["system", "Match macOS"], ["light", "Light"], ["dark", "Dark"]], aliases: ["theme", "dark mode", "light mode", "color scheme"] },
  { id: "tab-previews", title: "Tab Previews", description: "Preview a tab when the pointer rests on it", section: "appearance",
    pref: "browser.tabs.hoverPreview.enabled", type: "bool", default: false, aliases: ["preview tabs on hover", "hover preview", "tab preview"] },
  { id: "tab-domains", title: "Show Tab Domains", description: "Show the website below each tab title", section: "appearance",
    pref: "lima.sidebar.showDomains", type: "bool", default: false, aliases: ["domains", "tab urls", "site names"] },
  { id: "folder-guides", title: "Show Folder Guides", description: "Draw lines beside tabs inside folders", section: "appearance",
    pref: "lima.sidebar.showGuides", type: "bool", default: true, aliases: ["guides", "indent lines", "tree lines"] },
  { id: "close-buttons", title: "Tab Close Buttons", description: "When tabs show their close button", section: "appearance",
    pref: "lima.sidebar.closeButtons", type: "choice", default: "hover",
    choices: [["hover", "On hover or keyboard focus"], ["always", "Always"], ["never", "Never"]], aliases: ["close button", "x button"] },
  { id: "tab-density", title: "Tab Density", description: "How tall tab rows are", section: "appearance", pref: "lima.tabs.height", type: "choice",
    default: 28, choices: [[22, "Compact"], [28, "Balanced"], [34, "Comfortable"]], aliases: ["row height", "compact tabs", "tab size"] },
  { id: "tint-toolbar", title: "Tint the Toolbar to Match the Page", description: "The toolbar takes on the colour at the top of the page",
    section: "appearance", pref: "lima.toolbar.tint", type: "bool", default: true, aliases: ["toolbar color", "tinted toolbar", "theme color", "page color"] },
  { id: "lazy-rows", title: "Render Large Tab Lists on Demand", description: "Draw rows outside the sidebar only when needed at 80+ tabs",
    section: "appearance", pref: "lima.sidebar.lazyRows", type: "bool", default: true, aliases: ["lazy rows", "performance"] },

  // General
  { id: "continue-where-left-off", title: "Open on the Tab You Were On", description: "When Lima opens, go back to your last tab instead of a new one",
    section: "general", pref: "zen.workspaces.continue-where-left-off", type: "bool", default: false,
    aliases: ["continue where you left off", "restore selected tab", "startup tab", "session restore"] },

  // Browsing
  { id: "unload-after", title: "Unload Background Tabs After", description: "Minutes before an unused tab sleeps (0 never)", section: "browsing",
    pref: "lima.tabs.unloadAfterMinutes", type: "int", default: 0, min: 0, max: 1440, unit: "minutes", aliases: ["sleep tabs", "unload tabs", "discard tabs", "memory"] },
  { id: "hide-search-ai", title: "Hide AI Answers in Search Results", description: "Remove AI overviews from search engine pages", section: "browsing",
    pref: "lima.search.hideAI", type: "bool", default: true, aliases: ["ai overview", "google ai"] },
  { id: "hide-search-ads", title: "Hide Ads in Search Results", description: "Remove sponsored results from search engine pages", section: "browsing",
    pref: "lima.search.hideAds", type: "bool", default: true, aliases: ["sponsored", "search ads"] },
  { id: "hide-shorts", title: "Hide YouTube Shorts", description: "Remove Shorts from YouTube pages", section: "browsing",
    pref: "lima.youtube.hideShorts", type: "bool", default: true, aliases: ["shorts", "youtube"] },
  { id: "glance-shift-click", title: "Shift-Click Opens Glance", description: "Shift-click a link to preview it in Glance; off, it opens a new window",
    section: "browsing", pref: "lima.glance.shiftClick", type: "bool", default: true, aliases: ["glance", "shift click", "preview link", "peek"] },
  { id: "recent-tabs", title: "Hold ⌃Tab for Recent Tabs", description: "Holding ⌃Tab shows your last eight tabs; a quick ⌃Tab still moves to the next tab",
    section: "browsing", pref: "lima.tabs.recentSwitcher", type: "bool", default: true, aliases: ["ctrl tab", "control tab", "tab switcher", "recent tabs", "mru"] },
  { id: "save-energy", title: "Save Energy on Battery", description: "On battery or in Low Power Mode, unload idle tabs sooner and pause page pictures",
    section: "browsing", pref: "lima.power.saveOnBattery", type: "bool", default: true, aliases: ["battery", "low power mode", "energy", "power"] },
  { id: "instant-restore", title: "Instant Restore for Unloaded Tabs",
    description: "Keep an encrypted still copy of a page when its tab unloads, and show it at once while the page loads again",
    section: "browsing", pref: "lima.tabs.instantRestore", type: "bool", default: false, aliases: ["snapshot", "unloaded tabs", "restore", "speed"] },
  { id: "prerender", title: "Preload Links You Point At",
    description: "Load a link on the same site ahead, with scripts off, once the pointer rests on it; never on battery",
    section: "browsing", pref: "lima.network.prerender", type: "bool", default: true, aliases: ["prerender", "preload", "prefetch", "speed"] },
  { id: "folder-strips", title: "Folder Colour Strips", description: "A thin colour edge beside the tabs in coloured folders", section: "appearance",
    pref: "lima.sidebar.folderStrips", type: "bool", default: false, aliases: ["folder color", "colour strip", "color edge", "folder colors"] },
  { id: "glance-links", title: "Preview Links with ⌥-Click", description: "⌥-click links from search results and link lists to preview them",
    section: "browsing", pref: "lima.glance.linkLists", type: "bool", default: false, aliases: ["glance", "option click", "alt click", "link preview", "peek"] },
  { id: "handoff", title: "Handoff", description: "Let your iPhone and iPad pick up the page you're on",
    section: "browsing", pref: "lima.handoff.enabled", type: "bool", default: false, aliases: ["continuity", "iphone", "ipad", "continue on", "other devices"] },
  { id: "cleanup-similar", title: "Group Tabs by Meaning", description: "Cleanup uses your Mac's on-device language model to group related tabs",
    section: "organization", pref: "lima.cleanup.similar", type: "bool", default: true, aliases: ["cleanup", "broom", "group tabs", "machine learning", "on-device"] },
  { id: "clear-all-keep-typed", title: "Keep Typed Pages When Clearing", description: "Clear All leaves pages you've typed into open",
    section: "organization", pref: "lima.clearAll.keepTyped", type: "bool", default: false, aliases: ["clear all", "forms", "unsaved", "typing", "protect"] },
  // Settings → Organization → Advanced → Live folders (LimaLiveTabs).
  { id: "live-interval", title: "Live Folders Check Every", description: "How often live folders look for new items", section: "organization",
    pref: "lima.liveTabs.intervalMinutes", type: "choice", default: 30, choices: [[15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"], [360, "6 hours"]],
    aliases: ["live tabs", "live folder", "rss", "feed", "refresh interval", "fetch interval"] },
  { id: "live-max-items", title: "Items in Each Live Folder", description: "How many items a live folder shows", section: "organization",
    pref: "lima.liveTabs.maxItems", type: "choice", default: 0, choices: [[0, "All items"], [5, "5 items"], [10, "10 items"], [20, "20 items"]],
    aliases: ["live tabs", "live folder", "item limit", "feed length"] },
  { id: "live-mark-new", title: "Light Up New Live Items", description: "A new item in a live folder glows until you open it", section: "organization",
    pref: "lima.liveTabs.markNew", type: "bool", default: true, aliases: ["live tabs", "new items", "unread", "highlight new"] },
  { id: "live-dim-read", title: "Dim Opened Live Items", description: "Items you've opened from a live folder dim", section: "organization",
    pref: "lima.liveTabs.dimRead", type: "bool", default: true, aliases: ["live tabs", "read items", "seen", "mark as read"] },
  { id: "live-unload", title: "Unload Live Items After", description: "An item you've left unloads after this long (0 never)", section: "organization",
    pref: "lima.liveTabs.unloadAfterMinutes", type: "choice", default: 0, choices: [[0, "Never"], [5, "5 minutes"], [15, "15 minutes"], [60, "1 hour"]],
    aliases: ["live tabs", "sleep", "unload", "memory"] },
  { id: "live-pause-battery", title: "Pause Live Folders on Battery", description: "Live folders don't check for new items on battery or in Low Power Mode",
    section: "organization", pref: "lima.liveTabs.pauseOnBattery", type: "bool", default: true, aliases: ["live tabs", "battery", "low power", "energy"] },
  { id: "glance-popups", title: "Open Pop-ups in Glance", description: "Pop-ups and new-window links from a page open in Glance, never blocked",
    section: "browsing", pref: "lima.glance.popups", type: "bool", default: true, aliases: ["pop-ups", "popups", "popup blocker", "new window", "glance"] },
  { id: "zen-address-bar", title: "Use Zen's Address Field", description: "⌘T and ⌘L use Zen's address field instead of Lima Search", section: "browsing",
    pref: "lima.search.zenAddressBar", type: "bool", default: false, aliases: ["address bar", "url bar", "location bar", "new tab page", "command t", "command l"] },
  { id: "search-suggestions", title: "Search Suggestions", description: "Ask your search engine for suggestions as you type", section: "browsing",
    pref: "browser.search.suggest.enabled", type: "bool", default: true, aliases: ["web suggestions", "autocomplete"] },
  { id: "search-answers", title: "Instant Answers in Search", description: "Calculations, conversions, time zones and colours", section: "browsing",
    pref: "lima.search.tools", type: "bool", default: true, aliases: ["calculator", "conversions", "inline tools"] },
  { id: "search-recent", title: "Recent Places in Search", description: "Show recent tabs and notes before you type", section: "browsing",
    pref: "lima.search.recent", type: "bool", default: true, aliases: ["recent destinations"] },
  { id: "search-tabs", title: "Search Open Tabs", description: "Include open tabs in search results", section: "browsing",
    pref: "lima.search.sources.tabs", type: "bool", default: true, aliases: ["tab results"] },
  { id: "search-history", title: "Search History and Bookmarks", description: "Include history and bookmarks in search results", section: "browsing",
    pref: "lima.search.sources.history", type: "bool", default: true, aliases: ["history results", "bookmark results"] },
  { id: "search-notes", title: "Search Notes", description: "Include notes in search results", section: "browsing",
    pref: "lima.search.sources.notes", type: "bool", default: true, aliases: ["note results"] },
  { id: "search-files", title: "Search Files on This Mac", description: "Include Spotlight files in search results", section: "browsing",
    pref: "lima.search.sources.files", type: "bool", default: false, aliases: ["spotlight", "file results"] },
  { id: "search-suggestion-count", title: "Search Suggestions to Show", description: "How many suggestions from your search engine Search lists", section: "browsing",
    pref: "lima.search.webSuggestions", type: "int", default: 3, min: 0, max: 8, aliases: ["suggestion count", "more suggestions"] },
  { id: "search-dimming", title: "Search Background Dimming", description: "How much more the window darkens behind Search", section: "browsing",
    pref: "lima.search.dimming", type: "int", default: 0, min: 0, max: 30, unit: "%", aliases: ["dim", "backdrop"] },
  { id: "learning", title: "Learn from How I Organize", description: "On this Mac, Lima learns where you file tabs and notes and what you choose, to place and rank things your way",
    section: "privacy", pref: "lima.learning.enabled", type: "bool", default: false, aliases: ["on-device learning", "machine learning", "learn", "personalize", "smart filing", "what lima learned"] },
  { id: "rewind-thumbnails", title: "Browsing Rewind Thumbnails", description: "Keep small page pictures in Browsing Rewind", section: "privacy",
    pref: "lima.rewind.thumbnails", type: "bool", default: true, aliases: ["rewind previews", "history thumbnails"] },
  { id: "rewind-retention", title: "Keep Browsing Rewind For", description: "How long closed and cleared pages stay; saved sessions stay until you forget them",
    section: "privacy", pref: "lima.rewind.retentionDays", type: "choice", default: 30,
    choices: [[7, "1 week"], [30, "30 days"], [90, "90 days"], [365, "1 year"]], aliases: ["rewind history", "retention", "timeline length"] },
  { id: "rewind-thumbnail-space", title: "Browsing Rewind Picture Space", description: "How much room page pictures may use; the oldest go first",
    section: "privacy", pref: "lima.rewind.thumbnailBudgetMB", type: "choice", default: 200,
    choices: [[100, "100 MB"], [200, "200 MB"], [500, "500 MB"], [1024, "1 GB"]], aliases: ["thumbnail storage", "timeline pictures", "rewind storage"] },
  { id: "location-fallback", title: "Find My Location Through Google When macOS Can't", description: "Only for sites you let use your location: if macOS has no position after a few seconds, Lima asks Google's location service, which sees your IP address",
    section: "privacy", pref: "lima.location.networkFallback", type: "bool", default: true, aliases: ["location", "geolocation", "network location", "google location", "location fallback"] },
  // Remember what you read (LimaRecall): every part off until you turn it on.
  { id: "recall-read", title: "Remember Pages I Read", description: "Keep the text of pages you read, encrypted on this Mac, so Search finds them by what they said",
    section: "privacy", pref: "lima.recall.read", type: "bool", default: false, aliases: ["remember what you read", "reading memory", "find that article", "recall"] },
  { id: "recall-retention", title: "Keep Pages I Read For", description: "How long Remember what you read keeps pages", section: "privacy",
    pref: "lima.recall.retentionDays", type: "choice", default: 90, choices: [[30, "30 days"], [90, "90 days"], [365, "1 year"]], aliases: ["recall retention"] },
  { id: "recall-images", title: "Read Text in Pictures", description: "macOS reads text in pictures on pages you read, while the Mac is idle on power",
    section: "privacy", pref: "lima.recall.images", type: "bool", default: false, aliases: ["ocr", "image text", "text in images"] },
  { id: "recall-changes", title: "Show What Changed Since My Last Visit", description: "Underline paragraphs that changed on pages you come back to",
    section: "privacy", pref: "lima.recall.changes", type: "bool", default: false, aliases: ["page changes", "what changed", "diff page"] },
  { id: "recall-tabs-text", title: "Search Inside Open Tabs", description: "Find words inside your open tabs from Lima Search, in memory only",
    section: "privacy", pref: "lima.recall.tabsText", type: "bool", default: false, aliases: ["search tabs text", "find in tabs", "full text tabs"] },
  { id: "recall-tab-past", title: "Keep a Past for Each Tab", description: "Snapshots of each tab with scroll and form contents, to scrub through by holding Back",
    section: "privacy", pref: "lima.recall.tabPast", type: "bool", default: false, aliases: ["tab history", "scrub tab", "tab snapshots", "tab timeline"] },
];

export const SETTINGS = [...LIMA_SETTINGS, ...BROWSER_SETTINGS];

/** Settings that are a picker or a button (Default Browser, Search Engine,
 * Save Downloads To…). Lima Search finds them by name and opens their row
 * in Settings; they have no preference to flip in place. */
export const SETTING_ACTIONS = BROWSER_ACTIONS;

/** The words Settings' search box matches a setting by: its title and the
 * other names it's known by ("cookies" finds Cookies; "dark mode" finds
 * Appearance). Not its description, which names other things. */
export const settingWords = setting => [setting.title, ...(setting.aliases ?? [])].join(" · ").toLowerCase();

/** Settings and pickers every one of `terms` names, by settingWords. */
export function settingsMatching(terms) {
  const words = (Array.isArray(terms) ? terms : String(terms ?? "").trim().toLowerCase().split(/\s+/)).filter(Boolean);
  if (!words.length) return [];
  return [...SETTINGS, ...SETTING_ACTIONS].filter(setting => { const text = settingWords(setting); return words.every(word => text.includes(word)); });
}

export const settingById = id => SETTINGS.find(setting => setting.id === id) ?? SETTING_ACTIONS.find(action => action.id === id) ?? null;

/** The current value's label ("On", "Dark", "30 minutes"). */
export function settingLabel(setting, value) {
  if (setting.type === "bool") return value ? "On" : "Off";
  if (setting.type === "choice") return setting.choices.find(([choice]) => choice === value)?.[1] ?? String(value);
  if (setting.type === "string" || setting.type === "color") return String(value ?? "").trim() || "Not set";
  if (setting.type === "text") { const count = String(value ?? "").split("\n").filter(line => line.trim()).length; return count ? `${count} set` : "None"; }
  return setting.unit ? `${value} ${setting.unit}` : String(value);
}

/** The form a choice or number opens: one field, current value filled. */
export function settingSchema(setting) {
  if (setting.type === "choice") {
    return { type: "object", required: ["value"], properties: { value: { title: setting.title,
      oneOf: setting.choices.map(([value, label]) => ({ const: value, title: label })), default: setting.default } } };
  }
  if (setting.type === "int") {
    return { type: "object", required: ["value"], properties: { value: { type: "integer", title: setting.unit ? `${setting.title} (${setting.unit})` : setting.title,
      minimum: setting.min, maximum: setting.max, default: setting.default } } };
  }
  if (setting.type === "text") {
    return { type: "object", properties: { value: { type: "string", title: setting.title, format: "textarea", description: setting.description } } };
  }
  if (setting.type === "string" || setting.type === "color") {
    return { type: "object", properties: { value: { type: "string", title: setting.title, description: setting.description, default: setting.default,
      ...(setting.type === "color" ? { format: "color" } : { maxLength: 200 }) } } };
  }
  return null;
}
