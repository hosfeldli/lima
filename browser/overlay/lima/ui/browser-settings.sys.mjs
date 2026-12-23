/* Every Firefox and Zen setting, in Lima's Settings (Liam, round 7).
 *
 * browser/tests/fixtures/preferences-inventory.json lists each preference
 * Firefox's about:preferences and Zen's settings window use (made by
 * browser/scripts/preferences_inventory.py from a built Lima.app). Each one
 * has exactly one home here:
 *
 *   BROWSER_SETTINGS  a control in Lima's Settings: its group (section), the
 *                     card it sits in, and whether it's behind Advanced
 *   BROWSER_ACTIONS   a button or picker for settings that aren't one plain
 *                     preference (the download folder, the search engine…)
 *   EXISTING          a preference one of Lima's own controls already sets
 *   NOT_OFFERED       left out, with the reason (internal flags, Windows-only,
 *                     Mozilla services, AI features Lima doesn't have)
 *
 * browser/tests/settings-coverage.test.mjs fails when an inventory
 * preference has no home. docs/architecture/settings-coverage.md is the
 * written mapping. Pure data and helpers, so Node runs it; Settings
 * (views.js), Lima Search (settings-index.sys.mjs) and LimaParent read it.
 *
 * A setting: { id, title, description, section, card, advanced, pref,
 *   prefType: "bool" | "int" | "string", type: "bool" | "choice" | "int" | "string" | "color",
 *   default, on?, off? (a switch on an int or string preference, or an
 *   inverted one), choices?, min?, max?, unit?, covers? (related preferences
 *   Firefox sets from this one, which the control accounts for), from:
 *   "Firefox" | "Zen", aliases } */

const F = "Firefox", Z = "Zen";
const bool = (id, pref, title, description, place, extra = {}) =>
  ({ id, pref, title, description, ...place, type: "bool", prefType: "bool", default: false, ...extra });
const flip = (id, pref, title, description, place, extra = {}) =>
  bool(id, pref, title, description, place, { on: false, off: true, default: true, ...extra });
const choice = (id, pref, title, description, place, choices, extra = {}) =>
  ({ id, pref, title, description, ...place, type: "choice", prefType: typeof choices[0][0] === "number" ? "int" : "string", choices, default: choices[0][0], ...extra });
const text = (id, pref, title, description, place, extra = {}) =>
  ({ id, pref, title, description, ...place, type: "string", prefType: "string", default: "", ...extra });
const number = (id, pref, title, description, place, min, max, extra = {}) =>
  ({ id, pref, title, description, ...place, type: "int", prefType: "int", default: min, min, max, ...extra });

// Where each card sits.
const startup = { section: "general", card: "Startup", from: F };
const home = { section: "general", card: "Home page", advanced: true, from: F };
const language = { section: "general", card: "Language and spelling", from: F };
const downloads = { section: "general", card: "Downloads", from: F };
const looks = { section: "appearance", card: "Websites", from: F };
const looksMore = { section: "appearance", card: "Fonts and colours", advanced: true, from: F };
const zenLooks = { section: "appearance", card: "Sidebar and window", advanced: true, from: Z };
const tabs = { section: "browsing", card: "Opening tabs and links", from: F };
const tabsMore = { section: "browsing", card: "Tabs", advanced: true, from: F };
const zenTabs = { section: "browsing", card: "Tabs", advanced: true, from: Z };
const scrolling = { section: "browsing", card: "Scrolling and keyboard", advanced: true, from: F };
const media = { section: "browsing", card: "Video and sound", from: F };
const performance = { section: "browsing", card: "Performance", advanced: true, from: F };
const search = { section: "browsing", card: "Search engine", from: F };
const addressField = { section: "browsing", card: "Zen's address field", advanced: true, from: F };
const containers = { section: "browsing", card: "Containers", advanced: true, from: F };
const passwords = { section: "browsing", card: "Passwords and forms", advanced: true, from: F };
const pinned = { section: "organization", card: "Pinned tabs, the Shelf and windows", advanced: true, from: Z };
const keys = { section: "shortcuts", card: "Page shortcuts", advanced: true, from: Z };
const tracking = { section: "privacy", card: "Tracking protection", advanced: true, from: F };
const privacyWeb = { section: "privacy", card: "What sites are told", from: F };
const https = { section: "privacy", card: "Secure connections", advanced: true, from: F };
const history = { section: "privacy", card: "History and clearing", advanced: true, from: F };
const security = { section: "privacy", card: "Security", advanced: true, from: F };
const network = { section: "privacy", card: "Network and proxy", advanced: true, from: F };
const sync = { section: "data", card: "Firefox Sync", advanced: true, from: F };

export const BROWSER_SETTINGS = [
  // General → Startup
  bool("restore-session", "browser.startup.page", "Reopen Windows and Tabs", "When Lima opens, bring back the windows and tabs you had", startup,
    { prefType: "int", on: 3, off: 1, default: true, aliases: ["restore session", "restore previous session", "startup"] }),
  bool("warn-quit", "browser.warnOnQuitShortcut", "Confirm Before Quitting with ⌘Q", "Ask before ⌘Q closes Lima", startup, { default: true, aliases: ["quit warning", "cmd q"] }),
  bool("warn-close-tabs", "browser.tabs.warnOnClose", "Confirm Before Closing Several Tabs", "Ask before closing a window with more than one tab", startup, { aliases: ["close warning"] }),
  // General → Home page (Advanced)
  text("home-page", "browser.startup.homepage", "Home Page", "The page Home opens; Lima opens on a new tab or your last one", home,
    { default: "about:home", aliases: ["homepage", "home button", "start page"] }),
  bool("firefox-new-tab", "browser.newtabpage.enabled", "Firefox's New Tab Page", "A tab opened without Lima Search shows Firefox's page instead of a blank one", home, { default: true, aliases: ["new tab page"] }),
  bool("new-tab-on-restore", "browser.sessionstore.newTabOnRestore", "New Tab After Restoring", "Open a new tab beside the tabs Lima brings back", home),
  // General → Language and spelling
  text("website-languages", "intl.accept_languages", "Website Languages", "Languages you'd like pages in, most preferred first, such as en-US, en", language,
    { localized: true, default: "en-US, en", aliases: ["languages", "accept language", "preferred language"] }),
  bool("os-formats", "intl.regional_prefs.use_os_locales", "Use macOS Formats", "Dates, times and numbers follow your Mac's region", language, { aliases: ["region", "date format", "locale"] }),
  bool("spellcheck", "layout.spellcheckDefault", "Check Spelling as You Type", "Underline misspelled words in text fields", language,
    { prefType: "int", on: 1, off: 0, default: true, aliases: ["spelling", "spell check", "dictionary"] }),
  bool("translations", "browser.translations.enable", "Translate Pages", "Firefox's translation, on your Mac", language, { default: true, aliases: ["translate", "translation"] }),
  bool("translations-offer", "browser.translations.automaticallyPopup", "Offer to Translate", "Offer when a page is in a language you don't read", language, { default: true, aliases: ["translation popup"] }),
  // General → Downloads
  flip("ask-download-folder", "browser.download.useDownloadDir", "Ask Where to Save Each File", "Choose a folder for every download instead of saving to your downloads folder", downloads,
    { default: false, aliases: ["download location", "save files to", "always ask"] }),
  bool("ask-new-types", "browser.download.always_ask_before_handling_new_types", "Ask What to Do with New Kinds of Files", "Ask whether to open or save a kind of file Lima hasn't seen", downloads,
    { advanced: true, aliases: ["file types", "applications"] }),
  bool("delete-private-downloads", "browser.download.deletePrivate", "Delete Private Window Downloads", "Files downloaded in a private window are deleted when it closes", downloads,
    { advanced: true, aliases: ["private downloads"] }),

  // Appearance → Websites
  choice("website-appearance", "layout.css.prefers-color-scheme.content-override", "Website Appearance", "Whether sites that offer both show their light or dark look", looks,
    [[2, "Match Lima"], [1, "Light"], [0, "Dark"]], { aliases: ["dark websites", "light websites", "web appearance", "dark mode for sites"] }),
  flip("zoom-text-only", "browser.zoom.full", "Zoom Text Only", "Zooming makes text bigger and leaves pictures as they are", looks, { advanced: true, aliases: ["text zoom"] }),
  bool("underline-links", "layout.css.always_underline_links", "Always Underline Links", "Underline every link on a page", looks, { advanced: true, aliases: ["links", "accessibility"] }),
  bool("tab-preview-pictures", "browser.tabs.hoverPreview.showThumbnails", "Pictures in Tab Previews", "Tab Previews show a small picture of the page", { section: "appearance", card: "Websites", advanced: true, from: F },
    { default: true, aliases: ["thumbnails", "hover preview"] }),
  // Appearance → Fonts and colours (Advanced)
  bool("page-fonts", "browser.display.use_document_fonts", "Let Pages Choose Their Fonts", "Off, every page uses your fonts", looksMore,
    { prefType: "int", on: 1, off: 0, default: true, aliases: ["fonts", "document fonts"] }),
  number("font-size", "font.size.variable.x-western", "Font Size", "The size of ordinary text on pages that don't set one", looksMore, 9, 72,
    { default: 16, unit: "pt", aliases: ["text size", "default font size"], inventory: false }),
  number("minimum-font-size", "font.minimum-size.x-western", "Minimum Font Size", "Text on pages is never smaller than this (0 for no minimum)", looksMore, 0, 24,
    { default: 0, unit: "pt", aliases: ["small text", "min font"], inventory: false }),
  choice("override-colors", "browser.display.document_color_use", "Use Your Colours on Pages", "Replace a page's colours with the ones below", looksMore,
    [[0, "Only with Increase Contrast"], [1, "Never"], [2, "Always"]], { aliases: ["colors", "high contrast", "page colors"] }),
  { id: "text-color", pref: "browser.display.foreground_color", title: "Text Colour", description: "Text on pages when your colours are used", ...looksMore, type: "color", prefType: "string", default: "#000000", aliases: ["foreground color"] },
  { id: "background-color", pref: "browser.display.background_color", title: "Background Colour", description: "Page backgrounds when your colours are used", ...looksMore, type: "color", prefType: "string", default: "#ffffff", aliases: ["background"] },
  { id: "link-color", pref: "browser.anchor_color", title: "Link Colour", description: "Links you haven't visited, when your colours are used", ...looksMore, type: "color", prefType: "string", default: "#0000ee", aliases: ["link colour"] },
  { id: "visited-color", pref: "browser.visited_color", title: "Visited Link Colour", description: "Links you've visited, when your colours are used", ...looksMore, type: "color", prefType: "string", default: "#551a8b", aliases: ["visited links"] },
  // Appearance → Sidebar and window (Advanced, Zen)
  flip("collapsed-sidebar", "zen.view.sidebar-expanded", "Collapse the Sidebar to Icons", "Zen's collapsed layout: tabs show as icons until you point at them", zenLooks,
    { aliases: ["compact sidebar", "icons only", "collapsed layout"] }),
  bool("newtab-row", "zen.tabs.show-newtab-vertical", "New Tab Row in the Sidebar", "Show Zen's New Tab row in the sidebar", zenLooks, { default: true, aliases: ["new tab button"] }),
  bool("newtab-row-top", "zen.view.show-newtab-button-top", "New Tab Row Above the Tabs", "Put the New Tab row above your tabs instead of after them", zenLooks, { aliases: ["new tab button top"] }),
  bool("toolbar-flash", "zen.view.compact.toolbar-flash-popup", "Show the Toolbar Briefly in Compact Mode", "In compact mode, the toolbar appears for a moment when the page changes", zenLooks, { aliases: ["compact mode"] }),
  bool("drag-from-content", "zen.view.drag-window-from-content", "Move the Window from the Page's Edge", "Drag the window by the space around the page", zenLooks, { aliases: ["drag window"] }),
  bool("zen-haptics", "zen.haptic-feedback.enabled", "Trackpad Feedback", "A light tap on Force Touch trackpads for some actions", zenLooks, { default: true, aliases: ["haptics", "haptic feedback"] }),

  // Browsing → Opening tabs and links
  bool("links-in-tabs", "browser.link.open_newwindow", "Open New Windows in a Tab", "Links that ask for a new window open in a tab instead", tabs,
    { prefType: "int", on: 3, off: 2, default: true, aliases: ["new window", "open links in tabs"] }),
  flip("switch-to-new-tab", "browser.tabs.loadInBackground", "Switch to Tabs You Open from Links", "A link opened in a new tab comes to the front", tabs,
    { aliases: ["background tabs", "load in background"] }),
  bool("recent-on-close", "zen.tabs.select-recently-used-on-close", "After Closing a Tab, Go to the One You Used Last", "Instead of its neighbour in the sidebar", { ...tabs, from: Z },
    { default: true, aliases: ["close tab", "recently used"] }),
  bool("external-next-to-active", "browser.link.open_newwindow.override.external", "Open Links from Other Apps Next to This Tab", "Instead of at the end of your tabs", { ...tabs, advanced: true },
    { prefType: "int", on: 7, off: -1, aliases: ["external links", "other apps"] }),
  // Browsing → Tabs (Advanced)
  bool("close-on-back", "zen.tabs.close-on-back-with-no-history", "Back Closes a Tab It Opened", "Back on a tab with no history closes it and returns to the tab that opened it", zenTabs,
    { default: true, aliases: ["back button"] }),
  bool("warn-many-tabs", "browser.tabs.warnOnOpen", "Confirm Before Opening Many Tabs", "Ask before opening a lot of tabs at once", tabsMore, { default: true }),
  bool("ctrl-tab-recent", "browser.ctrlTab.sortByRecentlyUsed", "⌃Tab Goes Through Recently Used Tabs", "Firefox's order; Lima's held ⌃Tab switcher is in Browsing → Advanced", tabsMore, { aliases: ["ctrl tab order"] }),
  bool("ctrl-tab-skip-unloaded", "zen.tabs.ctrl-tab.ignore-pending-tabs", "⌃Tab Skips Unloaded Tabs", "Tabs that are asleep aren't included", zenTabs, { aliases: ["ctrl tab"] }),
  bool("ctrl-tab-skip-essentials", "zen.tabs.ctrl-tab.ignore-essential-tabs", "⌃Tab Skips the Shelf", "Shelf tiles aren't included", zenTabs, { aliases: ["ctrl tab", "essentials"] }),
  bool("glance-essential-links", "zen.glance.open-essential-external-links", "Links from the Shelf Open in Glance", "A link to another site from a Shelf tile opens in Glance", zenTabs, { default: true, aliases: ["glance", "essentials"] }),
  // Browsing → Scrolling and keyboard (Advanced)
  bool("smooth-scrolling", "general.smoothScroll", "Smooth Scrolling", "Pages glide when you scroll with keys", scrolling, { default: true, aliases: ["scroll"] }),
  bool("autoscroll", "general.autoScroll", "Autoscrolling", "Middle-click and move the mouse to scroll", scrolling, { aliases: ["middle click"] }),
  bool("caret-browsing", "accessibility.browsewithcaret", "Caret Browsing", "Move through pages with a text cursor (F7)", scrolling, { aliases: ["f7", "cursor", "accessibility"] }),
  bool("find-as-you-type", "accessibility.typeaheadfind", "Find as You Type", "Start typing on a page to find text", scrolling, { aliases: ["type ahead find", "quick find"] }),
  bool("tab-to-everything", "accessibility.tabfocus", "Tab Moves to Every Control", "Tab reaches links and buttons, not only text fields (off follows macOS)", scrolling,
    { prefType: "int", on: 7, off: 1, aliases: ["keyboard navigation", "tab key", "focus"] }),
  bool("refresh-warning", "accessibility.blockautorefresh", "Warn When a Page Redirects or Reloads Itself", "Ask before a page sends you elsewhere on its own", scrolling, { aliases: ["auto refresh", "redirect"] }),
  bool("media-keys", "media.hardwaremediakeys.enabled", "Media Keys Control Pages", "Play, pause and skip on the keyboard control video and music in Lima", scrolling, { default: true, aliases: ["play pause", "keyboard media"] }),
  bool("highlight-to-search", "browser.highlightToSearch.enabled", "Search from Selected Text", "Selecting text shows a small button to search for it", scrolling, { aliases: ["selection", "highlight"] }),
  bool("highlight-search", "browser.highlightToSearch.search.enabled", "Search Button on Selected Text", "The selection button can search", scrolling, { aliases: ["selection search"] }),
  bool("highlight-copy", "browser.highlightToSearch.copy.enabled", "Copy Button on Selected Text", "The selection button can copy", scrolling, { aliases: ["selection copy"] }),
  // Browsing → Video and sound
  bool("drm", "media.eme.enabled", "Play Protected Video", "Netflix, Disney+ and other streaming sites need this (DRM)", media, { default: true, aliases: ["drm", "widevine", "netflix", "streaming"] }),
  bool("pip-button", "media.videocontrols.picture-in-picture.video-toggle.enabled", "Picture-in-Picture Button on Videos", "Pointing at a video shows the button that pops it out", media, { default: true, aliases: ["pip", "picture in picture"] }),
  bool("pip-on-switch", "media.videocontrols.picture-in-picture.enable-when-switching-tabs.enabled", "Picture-in-Picture When You Switch Tabs", "A playing video with sound follows you to another tab", media, { default: true, aliases: ["pip", "auto pip"] }),
  bool("choose-speakers", "media.setsinkid.enabled", "Let Sites Choose Speakers", "Sites can ask to play through another speaker or headset", { ...media, advanced: true }, { aliases: ["audio output", "speaker selection"] }),
  // Browsing → Performance (Advanced)
  bool("recommended-performance", "browser.preferences.defaultPerformanceSettings.enabled", "Recommended Performance Settings", "Let Lima choose hardware acceleration and process settings", performance, { default: true, aliases: ["performance"] }),
  flip("hardware-acceleration", "layers.acceleration.disabled", "Use Hardware Acceleration", "Draw pages with the graphics card when it can", performance, { aliases: ["gpu", "graphics"] }),
  number("process-limit", "dom.ipc.processCount", "Content Process Limit", "More processes use more memory and keep tabs apart", performance, 1, 8,
    { default: 8, covers: ["dom.ipc.processCount.web"], aliases: ["processes", "memory"] }),
  // Browsing → Search engine
  bool("private-suggestions", "browser.search.suggest.enabled.private", "Search Suggestions in Private Windows", "Ask your search engine for suggestions there too", search, { aliases: ["private search"] }),
  bool("private-engine", "browser.search.separatePrivateDefault.enabled", "A Different Engine in Private Windows", "Private windows search with the engine chosen below", { ...search, advanced: true }, { aliases: ["private search engine"] }),
  bool("update-engines", "browser.search.update", "Update Search Engines", "Keep the search engines you added up to date", { ...search, advanced: true }, { default: true }),
  // Browsing → Zen's address field (Advanced): used when "Use Zen's Address Field" is on.
  bool("bar-history", "browser.urlbar.suggest.history", "Suggest History", "Zen's address field suggests pages you've visited", addressField, { default: true, aliases: ["url bar", "address bar"] }),
  bool("bar-bookmarks", "browser.urlbar.suggest.bookmark", "Suggest Bookmarks", "Zen's address field suggests bookmarks", addressField, { default: true, aliases: ["url bar"] }),
  bool("bar-tabs", "browser.urlbar.suggest.openpage", "Suggest Open Tabs", "Zen's address field suggests tabs you have open", addressField, { default: true, aliases: ["url bar"] }),
  bool("bar-shortcuts", "browser.urlbar.suggest.topsites", "Suggest Shortcuts", "Zen's address field suggests your top sites", addressField, { default: true, aliases: ["top sites"] }),
  bool("bar-engines", "browser.urlbar.suggest.engines", "Suggest Search Engines", "Zen's address field offers other engines", addressField, { default: true }),
  bool("bar-searches", "browser.urlbar.suggest.searches", "Suggest Searches", "Zen's address field shows your engine's suggestions", addressField, { default: true }),
  bool("bar-recent-searches", "browser.urlbar.suggest.recentsearches", "Suggest Recent Searches", "Zen's address field shows searches you made", addressField, { default: true }),
  bool("bar-trending", "browser.urlbar.suggest.trending", "Suggest Trending Searches", "Zen's address field shows what's popular", addressField),
  bool("bar-clipboard", "browser.urlbar.suggest.clipboard", "Suggest the Copied Address", "Zen's address field offers a link you just copied", addressField, { default: true }),
  bool("bar-actions", "browser.urlbar.suggest.quickactions", "Suggest Quick Actions", "Zen's address field offers browser actions", addressField),
  bool("bar-seasonal", "browser.urlbar.suggest.temporal.seasonal", "Suggest Seasonal Searches", "Zen's address field suggests searches for the time of year", addressField),
  bool("bar-firefox-suggest", "browser.urlbar.suggest.quicksuggest.all", "Firefox Suggest", "Suggestions from Firefox's own index", addressField, { aliases: ["quicksuggest"] }),
  bool("bar-sponsored", "browser.urlbar.suggest.quicksuggest.sponsored", "Sponsored Suggestions", "Firefox Suggest may include sponsors", addressField, { aliases: ["ads"] }),
  bool("bar-suggest-online", "browser.urlbar.quicksuggest.online.enabled", "Improve Firefox Suggest", "Send what you type to Mozilla to get better suggestions", addressField),
  bool("bar-suggestions-first", "browser.urlbar.showSearchSuggestionsFirst", "Search Suggestions Before History", "Zen's address field lists your engine's suggestions first", addressField, { default: true }),
  bool("bar-search-terms", "browser.urlbar.showSearchTerms.enabled", "Keep the Search Words in the Field", "On a results page, the field shows what you searched for", addressField, { default: true }),
  // Browsing → Containers (Advanced)
  bool("containers-new-tab", "privacy.userContext.newTabContainerOnLeftClick.enabled", "Choose a Container for New Tabs", "Clicking New Tab asks which container", containers),
  bool("containers-external", "browser.link.force_default_user_context_id_for_external_opens", "Links from Other Apps Open Outside Containers", "Even when you're in a container tab", containers),
  bool("containers-hide-default", "zen.workspaces.hide-default-container-indicator", "Hide the Default Container's Mark", "Zen's Spaces with a default container don't mark their tabs (Lima uses folders and containers instead of Spaces)", { ...containers, from: Z }, { default: true }),
  // Browsing → Passwords and forms (Advanced)
  bool("save-passwords", "signon.rememberSignons", "Offer to Save Passwords", "Lima's own password manager offers to save sign-ins", passwords, { default: true, aliases: ["passwords", "logins"] }),
  bool("fill-passwords", "signon.autofillForms", "Fill Saved Passwords", "Fill sign-in forms with what Lima saved", passwords, { default: true, aliases: ["autofill"] }),
  bool("suggest-passwords", "signon.generation.enabled", "Suggest Strong Passwords", "Offer a strong password when you sign up", passwords, { default: true, aliases: ["password generator"] }),
  bool("breach-alerts", "signon.management.page.breach-alerts.enabled", "Warn About Breached Sites", "Alerts for saved passwords on sites that leaked", passwords, { default: true }),
  bool("remember-forms", "browser.formfill.enable", "Remember Search and Form History", "Offer what you typed in forms before", passwords, { default: true, aliases: ["form history", "autocomplete"] }),
  bool("cards-need-auth", "extensions.formautofill.creditCards.os-auth.locked.enabled", "Ask for Your Mac's Password to Fill Cards", "Touch ID or your Mac's password before a saved card fills", passwords, { aliases: ["credit cards", "payment"] }),
  bool("proxy-autologin", "signon.autologin.proxy", "Sign In to Proxies Without Asking", "Use a saved proxy password without asking", passwords),

  // Organization → Pinned tabs, the Shelf and windows (Advanced, Zen)
  bool("pinned-reset", "zen.pinned-tab-manager.restore-pinned-tabs-to-pinned-url", "Pinned Tabs Return to Their Page", "When Lima opens, pinned tabs go back to the page you pinned", pinned, { aliases: ["pinned tabs"] }),
  bool("separate-essentials", "zen.workspaces.separate-essentials", "Separate Shelf for Each Space", "Each of Zen's Spaces keeps its own Shelf; Lima shows one sidebar, so this matters only for Spaces kept from Zen (takes effect when Lima restarts)", pinned, { aliases: ["essentials"] }),
  bool("sync-pinned-only", "zen.window-sync.sync-only-pinned-tabs", "Share Only Pinned Tabs Between Windows", "Other tabs stay in their own window (takes effect when Lima restarts)", pinned, { aliases: ["window sync"] }),

  // Shortcuts → Page shortcuts (Advanced, Zen)
  choice("page-shortcut-conflicts", "zen.keyboard.shortcuts.override-page-shortcuts", "When a Page Uses the Same Shortcut", "Which one wins when a site uses a key Lima has", keys,
    [["ask", "Decided per shortcut"], ["zen", "Lima's"], ["website", "The website's"]], { aliases: ["shortcut conflict", "override"] }),

  // Privacy → What sites are told
  bool("global-privacy-control", "privacy.globalprivacycontrol.enabled", "Tell Sites Not to Sell or Share My Data", "Send Global Privacy Control with every request", privacyWeb, { aliases: ["gpc", "do not sell"] }),
  bool("do-not-track", "privacy.donottrackheader.enabled", "Send Do Not Track", "Ask sites not to track you; most ignore it", privacyWeb, { aliases: ["dnt"] }),
  bool("english-pages", "privacy.spoof_english", "Ask for English Pages", "With Resist Fingerprinting, request pages in English", { ...privacyWeb, advanced: true },
    { prefType: "int", on: 2, off: 1, aliases: ["spoof english"] }),
  // Privacy → Tracking protection (Advanced)
  choice("cookies", "network.cookie.cookieBehavior", "Cookies", "Which cookies sites can keep", tracking,
    [[5, "Keep each site's cookies to itself"], [4, "Block cross-site trackers"], [3, "Block cookies from sites you haven't visited"], [1, "Block all cross-site cookies"], [2, "Block all cookies"], [0, "Allow all cookies"]],
    { aliases: ["total cookie protection", "third-party cookies"] }),
  bool("block-trackers", "privacy.trackingprotection.enabled", "Block Tracking Content Everywhere", "Not only in private windows", tracking, { aliases: ["tracking content"] }),
  bool("block-trackers-private", "privacy.trackingprotection.pbmode.enabled", "Block Tracking Content in Private Windows", "Trackers inside pages are blocked there", tracking, { default: true }),
  bool("block-cryptominers", "privacy.trackingprotection.cryptomining.enabled", "Block Cryptominers", "Scripts that mine currency with your Mac", tracking, { default: true }),
  bool("block-fingerprinters", "privacy.trackingprotection.fingerprinting.enabled", "Block Known Fingerprinters", "Scripts that identify your Mac", tracking, { default: true }),
  bool("block-suspected-fingerprinters", "privacy.fingerprintingProtection", "Block Suspected Fingerprinters", "Adds noise sites can't link: the same per site and container; ⌘K Reset Fingerprint Noise draws new", tracking, { default: true, aliases: ["fingerprinting protection", "fingerprint noise", "canvas noise"] }),
  bool("block-suspected-fingerprinters-private", "privacy.fingerprintingProtection.pbmode", "Block Suspected Fingerprinters in Private Windows", "Make your Mac harder to identify there", tracking, { default: true }),
  bool("block-social", "privacy.trackingprotection.socialtracking.enabled", "Block Social Media Trackers", "Like and share buttons that follow you", tracking),
  bool("block-social-cookies", "privacy.socialtracking.block_cookies.enabled", "Block Social Media Cookies", "Cookies from social sites inside other pages", tracking, { default: true }),
  bool("block-email-trackers", "privacy.trackingprotection.emailtracking.enabled", "Block Email Trackers", "Pixels in email that report when you read it", tracking),
  bool("block-email-trackers-private", "privacy.trackingprotection.emailtracking.pbmode.enabled", "Block Email Trackers in Private Windows", "Email pixels are blocked there", tracking, { default: true }),
  bool("fix-major-breakage", "privacy.trackingprotection.allow_list.baseline.enabled", "Fix Sites That Break", "Allow what a site needs to work at all", tracking, { default: true }),
  bool("fix-minor-breakage", "privacy.trackingprotection.allow_list.convenience.enabled", "Fix Small Problems on Sites", "Allow what makes a site work as expected", tracking, { default: true }),
  bool("resist-fingerprinting", "privacy.resistFingerprinting", "Resist Fingerprinting", "Make Lima look like every other copy of Firefox; some sites break", tracking),
  bool("resist-fingerprinting-private", "privacy.resistFingerprinting.pbmode", "Resist Fingerprinting in Private Windows", "The same, in private windows only", tracking),
  bool("first-party-isolation", "privacy.firstparty.isolate", "First-Party Isolation", "Keep everything a site stores to the site you're on; some sign-ins break", tracking),
  bool("firefox-recommends-addons", "browser.newtabpage.activity-stream.asrouter.userprefs.cfr.addons", "Firefox Add-on Recommendations", "Firefox suggests add-ons as you browse", tracking),
  bool("firefox-recommends-features", "browser.newtabpage.activity-stream.asrouter.userprefs.cfr.features", "Firefox Feature Recommendations", "Firefox suggests features as you browse", tracking),
  // Privacy → Secure connections (Advanced)
  bool("https-only", "dom.security.https_only_mode", "HTTPS-Only Mode", "Every site over a secure connection; asks before an insecure one", https, { aliases: ["https", "secure"] }),
  bool("https-only-private", "dom.security.https_only_mode_pbm", "HTTPS-Only in Private Windows", "Only in private windows", https),
  bool("https-first", "dom.security.https_first", "Try HTTPS First", "Upgrade to a secure connection when a site has one", https, { default: true }),
  bool("https-first-private", "dom.security.https_first_pbm", "Try HTTPS First in Private Windows", "The same, in private windows", https, { default: true }),
  choice("dns-over-https", "network.trr.mode", "DNS over HTTPS", "Look up addresses over an encrypted connection", https,
    [[0, "Lima decides (off)"], [2, "On, falling back to your network's DNS"], [3, "Always on"], [5, "Off"]], { aliases: ["doh", "dns", "encrypted dns"] }),
  text("dns-provider", "network.trr.uri", "DNS over HTTPS Provider", "The address of the resolver", https, { covers: ["network.trr.default_provider_uri"], aliases: ["doh provider", "cloudflare", "nextdns"] }),
  text("dns-custom-provider", "network.trr.custom_uri", "Custom DNS over HTTPS Provider", "A resolver you type, used when chosen", https),
  bool("ech", "network.dns.echconfig.enabled", "Encrypted Client Hello", "Hide which site you connect to from your network", https, { default: true, aliases: ["ech", "esni"] }),
  bool("ech-http3", "network.dns.http3_echconfig.enabled", "Encrypted Client Hello over HTTP/3", "The same, for HTTP/3 connections", https, { default: true }),
  // Privacy → History and clearing (Advanced)
  bool("remember-history", "places.history.enabled", "Remember Browsing and Download History", "Off, Lima keeps no history (Browsing Rewind keeps its own)", history, { default: true, aliases: ["history"] }),
  bool("always-private", "browser.privatebrowsing.autostart", "Always Use Private Browsing", "Every window is private; restart to apply", history, { aliases: ["private browsing", "incognito"] }),
  bool("clear-on-quit", "privacy.sanitize.sanitizeOnShutdown", "Clear History When Lima Quits", "Clear what you tick below every time Lima quits", history, { aliases: ["clear on close", "sanitize"] }),
  bool("clear-on-quit-history", "privacy.clearOnShutdown_v2.browsingHistoryAndDownloads", "Clear Browsing and Download History", "When Lima quits", history, { default: true }),
  bool("clear-on-quit-cookies", "privacy.clearOnShutdown_v2.cookiesAndStorage", "Clear Cookies and Site Data", "When Lima quits", history, { default: true }),
  bool("clear-on-quit-cache", "privacy.clearOnShutdown_v2.cache", "Clear Cached Pages and Files", "When Lima quits", history, { default: true }),
  bool("clear-on-quit-site-settings", "privacy.clearOnShutdown_v2.siteSettings", "Clear Site Settings", "When Lima quits", history),
  // Privacy → Security (Advanced)
  bool("block-dangerous", "browser.safebrowsing.malware.enabled", "Block Dangerous Sites", "Warn before sites known to spread malware", security, { default: true, aliases: ["safe browsing", "malware"] }),
  bool("block-deceptive", "browser.safebrowsing.phishing.enabled", "Block Deceptive Sites", "Warn before known phishing sites", security, { default: true, aliases: ["phishing"] }),
  bool("block-dangerous-downloads", "browser.safebrowsing.downloads.enabled", "Block Dangerous Downloads", "Stop downloads known to be harmful", security, { default: true }),
  bool("warn-unwanted-software", "browser.safebrowsing.downloads.remote.block_potentially_unwanted", "Warn About Unwanted Software", "Downloads that change your Mac in ways you might not want", security, { default: true }),
  bool("warn-uncommon-software", "browser.safebrowsing.downloads.remote.block_uncommon", "Warn About Uncommon Software", "Downloads few people have", security, { default: true }),
  choice("client-certificate", "security.default_personal_cert", "When a Site Asks for Your Certificate", "Pick one for you, or ask each time", security,
    [["Ask Every Time", "Ask every time"], ["Select Automatically", "Choose automatically"]], { aliases: ["client certificate"] }),
  bool("mac-certificates", "security.enterprise_roots.enabled", "Trust Certificates Added to This Mac", "Use certificate authorities your Mac or company installed in its Keychain (read only, never asks)", security, { default: false, aliases: ["enterprise roots", "keychain certificates"] }),
  bool("local-network-prompt", "network.lna.blocking", "Ask Before Sites Reach Your Local Network", "Sites must ask before they talk to printers, routers and other devices", security, { aliases: ["local network access"] }),
  bool("frame-redirects", "dom.security.framebusting_intervention.enabled", "Stop Embedded Pages Taking Over", "A page shown inside another can't send the whole tab elsewhere", security),
  bool("block-popups", "dom.disable_open_during_load", "Block Pop-up Windows", "Pop-ups a page opens on its own (Lima's Open Pop-ups in Glance comes first)", security, { default: true, aliases: ["popups"] }),
  bool("certificate-memory", "lima.certMemory.enabled", "Remember Site Certificates", "Say when a site's certificate changes unexpectedly; kept on this Mac, never for private windows", security, { default: true, aliases: ["certificate change", "interception", "captive portal"] }),
  bool("warn-addon-installs", "xpinstall.whitelist.required", "Warn When Sites Install Add-ons", "Sites must ask before installing an add-on", security, { default: true, aliases: ["extensions"] }),
  choice("protocol-handlers", "permissions.default.register-protocol-handler", "Sites That Handle Links", "Whether sites can offer to open mailto: and other links", security,
    [[0, "Ask"], [1, "Allow"], [2, "Block"]], { aliases: ["mailto", "protocol handler"] }),
  choice("site-shortcuts-permission", "permissions.default.shortcuts", "Sites Override Lima's Shortcuts", "Whether sites can take over browser shortcuts", security,
    [[0, "Ask"], [1, "Allow"], [2, "Block"]], { aliases: ["keyboard shortcuts"] }),
  // Privacy → Network and proxy (Advanced)
  choice("proxy", "network.proxy.type", "Proxy", "How Lima connects to the internet", network,
    [[5, "Use macOS settings"], [0, "No proxy"], [4, "Detect automatically"], [1, "Manual"], [2, "From a configuration file"]], { aliases: ["proxy", "vpn", "network settings"] }),
  text("proxy-http", "network.proxy.http", "HTTP Proxy", "With a manual proxy", network),
  number("proxy-http-port", "network.proxy.http_port", "HTTP Proxy Port", "With a manual proxy", network, 0, 65535),
  bool("proxy-share", "network.proxy.share_proxy_settings", "Use the HTTP Proxy for HTTPS", "With a manual proxy", network),
  text("proxy-https", "network.proxy.ssl", "HTTPS Proxy", "With a manual proxy", network),
  number("proxy-https-port", "network.proxy.ssl_port", "HTTPS Proxy Port", "With a manual proxy", network, 0, 65535),
  text("proxy-socks", "network.proxy.socks", "SOCKS Host", "With a manual proxy", network),
  number("proxy-socks-port", "network.proxy.socks_port", "SOCKS Port", "With a manual proxy", network, 0, 65535),
  choice("proxy-socks-version", "network.proxy.socks_version", "SOCKS Version", "With a manual proxy", network, [[5, "SOCKS v5"], [4, "SOCKS v4"]]),
  bool("proxy-socks-dns", "network.proxy.socks_remote_dns", "Look Up Addresses Through the SOCKS Proxy", "DNS over SOCKS v5", network, { covers: ["network.proxy.socks5_remote_dns"] }),
  text("proxy-bypass", "network.proxy.no_proxies_on", "No Proxy For", "Addresses that skip the proxy, separated by commas", network),
  text("proxy-pac", "network.proxy.autoconfig_url", "Proxy Configuration File", "The address of the .pac file", network, { aliases: ["pac"] }),

  // Data & Backup → Firefox Sync (Advanced)
  bool("firefox-accounts", "identity.fxaccounts.enabled", "Firefox Account and Sync", "Sign in with a Mozilla account to sync with Firefox and Zen", sync, { default: true, aliases: ["mozilla account", "fxa"] }),
  bool("sync-bookmarks", "services.sync.engine.bookmarks", "Sync Bookmarks", "With Firefox Sync", sync, { default: true }),
  bool("sync-history", "services.sync.engine.history", "Sync History", "With Firefox Sync", sync, { default: true }),
  bool("sync-tabs", "services.sync.engine.tabs", "Sync Open Tabs", "With Firefox Sync", sync, { default: true }),
  bool("sync-passwords", "services.sync.engine.passwords", "Sync Passwords", "With Firefox Sync", sync, { default: true }),
  bool("sync-addresses", "services.sync.engine.addresses", "Sync Addresses", "With Firefox Sync", sync),
  bool("sync-cards", "services.sync.engine.creditcards", "Sync Payment Methods", "With Firefox Sync", sync),
  bool("sync-addons", "services.sync.engine.addons", "Sync Add-ons", "With Firefox Sync", sync, { default: true }),
  bool("sync-settings", "services.sync.engine.prefs", "Sync Settings", "With Firefox Sync", sync, { default: true }),
  bool("sync-spaces", "services.sync.engine.spaces", "Sync Spaces", "Zen's Spaces, with Firefox Sync (Lima shows one sidebar; Lima's own Sync links containers between your Macs)", { ...sync, from: Z }, { default: true }),
  bool("sync-space-tabs", "zen.spaces-sync.normal-tabs", "Sync Tabs in Spaces", "Zen's Spaces with Firefox Sync: not only pinned tabs", { ...sync, from: Z }),
].map(setting => ({ advanced: false, aliases: [], ...setting }));

/** Settings that aren't one plain preference: a picker or a button. */
export const BROWSER_ACTIONS = [
  { id: "default-browser", title: "Default Browser", description: "Open links from other apps in Lima", section: "general", card: "Startup", action: "defaultBrowser",
    prefs: [], aliases: ["make default", "default browser"] },
  { id: "download-folder", title: "Save Downloads To", description: "The folder downloads go to", section: "general", card: "Downloads", action: "downloadFolder",
    prefs: ["browser.download.dir", "browser.download.folderList"], aliases: ["downloads folder", "download location"] },
  { id: "default-zoom", title: "Default Zoom", description: "How big pages are until you zoom one", section: "appearance", card: "Websites", action: "defaultZoom",
    prefs: [], aliases: ["zoom", "page size"] },
  { id: "search-engine", title: "Search Engine", description: "Lima Search and the address field search with it", section: "browsing", card: "Search engine", action: "searchEngine",
    prefs: [], aliases: ["default search", "google", "duckduckgo", "bing"] },
  { id: "private-search-engine", title: "Search Engine in Private Windows", description: "Used when A Different Engine in Private Windows is on", section: "browsing", card: "Search engine",
    advanced: true, action: "privateSearchEngine", prefs: [], aliases: ["private search"] },
  { id: "saved-logins", title: "Saved Passwords", description: "Passwords Lima's own password manager saved", section: "browsing", card: "Passwords and forms", advanced: true,
    action: "savedLogins", prefs: [], aliases: ["logins", "passwords"] },
  { id: "certificates", title: "Certificates", description: "Certificate authorities and your own certificates", section: "privacy", card: "Security", advanced: true,
    action: "certificates", prefs: [], aliases: ["certificate manager"] },
  { id: "security-devices", title: "Security Devices", description: "Smart cards and other security modules", section: "privacy", card: "Security", advanced: true,
    action: "securityDevices", prefs: [], aliases: ["pkcs11", "smart card"] },
  { id: "firefox-sync", title: "Firefox Sync Account", description: "Sign in, or see the account Lima syncs with", section: "data", card: "Firefox Sync", advanced: true,
    action: "syncAccount", prefs: [], aliases: ["sign in", "mozilla account"] },
].map(action => ({ advanced: false, ...action }));

/** Preferences Lima's own controls already set: pref → [section, control]. */
export const EXISTING = {
  "browser.search.suggest.enabled": ["browsing", "Search Suggestions (search-suggestions)"],
  "browser.tabs.hoverPreview.enabled": ["appearance", "Tab Previews (tab-previews)"],
  "zen.workspaces.continue-where-left-off": ["general", "Open on the Tab You Were On (continue-where-left-off)"],
  "media.autoplay.default": ["privacy", "New sites → Autoplay"],
  "browser.contentblocking.category": ["privacy", "New sites → Tracking Protection"],
  "zen.glance.activation-method": ["browsing", "Shift-Click Opens Glance (glance-shift-click)"],
  "zen.glance.activation-modifiers": ["browsing", "Shift-Click Opens Glance (glance-shift-click)"],
};

/** Preferences Lima leaves out, and why. [pref or /pattern/, reason]. */
export const NOT_OFFERED = [
  ["privacy.userContext.enabled", "Lima's containers are built on it; locked on in lima.cfg, since turning it off would close every container tab"],
  ["privacy.userContext.ui.enabled", "Lima's own Open in Container menus replace Firefox's container menus"],
  [/^browser\.(ai|smartwindow|ml)\./, "Firefox's AI features. Lima has no generative AI (PRODUCT.md)"],
  ["browser.tabs.groups.smart.enabled", "Firefox's AI tab grouping. Lima's Cleanup groups tabs on your Mac"],
  ["browser.tabs.groups.smart.userEnabled", "Firefox's AI tab grouping. Lima's Cleanup groups tabs on your Mac"],
  ["browser.tabs.groups.enabled", "Zen's folders are built on it; turning it off would break folders"],
  ["browser.tabs.dragDrop.createGroup.enabled", "Firefox's horizontal tab groups; Lima uses Zen's folders"],
  ["sidebar.verticalTabs", "Firefox's vertical tabs; Lima uses Zen's sidebar"],
  ["zen.view.use-single-toolbar", "Lima has one layout, locked in lima.cfg"],
  ["zen.workspaces.force-container-workspace", "Locked off in lima.cfg"],
  ["zen.tabs.vertical.right-side", "Lima keeps the sidebar on the left: the right edge stays clear (DESIGN.md)"],
  ["zen.keyboard.global-shortcuts.enabled", "Zen's Little window shortcut; Lima's global shortcuts are in Settings → Shortcuts"],
  ["browser.shell.checkDefaultBrowser", "Locked off in lima.cfg; Default Browser (General) makes Lima the default"],
  ["browser.startup.windowsLaunchOnLogin.enabled", "Windows only"],
  ["browser.taskbar.previews.enable", "Windows only"],
  ["browser.touchmode.auto", "Windows only"],
  ["network.http.windows-sso.enabled", "Windows only"],
  ["ui.osk.enabled", "Windows and Linux only"],
  ["widget.gtk.overlay-scrollbars.enabled", "Linux only"],
  ["widget.windows.mica.toplevel-backdrop", "Windows only"],
  ["network.proxy.system_wpad", "Windows only"],
  [/^app\.update\./, "Lima has its own updater (General → Updates); Firefox's is off"],
  [/^browser\.ipProtection\./, "Mozilla's VPN service, not part of Lima"],
  ["signon.firefoxRelay.feature", "Mozilla's Relay email service, not part of Lima"],
  ["datareporting.usage.uploadEnabled", "Lima has no telemetry; the DisableTelemetry policy keeps it off"],
  ["nimbus.rollouts.enabled", "Lima has no telemetry or studies; the DisableTelemetry policy keeps them off"],
  ["browser.dataFeatureRecommendations.enabled", "Lima has no telemetry"],
  ["browser.crashReports.unsubmittedCheck.autoSubmit2", "Lima sends nothing on its own; About Lima → Report Issue sends a report you've read"],
  [/^privacy\.clearOnShutdown\./, "Earlier names for the same choices; Lima uses the clearOnShutdown_v2 ones (Privacy → History and clearing)"],
  ["privacy.history.custom", "Firefox's settings page sets it from the history choices; it does nothing alone"],
  ["privacy.sanitize.timeSpan", "The Clear Data dialog's last choice; Lima's Data & Backup clears by kind"],
  ["browser.contentblocking.features.strict", "The list Strict tracking protection turns on; set by the Tracking Protection choice"],
  ["network.cookie.blockFutureCookies", "Set with the Cookies choice"],
  ["network.trr_ui.fallback_was_checked", "Remembers a checkbox Firefox's page showed"],
  ["doh-rollout.disable-heuristics", "Set by Firefox's page when you choose DNS over HTTPS"],
  [/^network\.proxy\.backup\./, "Firefox keeps the previous HTTPS proxy here while Use the HTTP Proxy for HTTPS is on"],
  [/^urlclassifier\./, "The lists Safe Browsing and tracking protection use, set by those switches"],
  ["browser.urlbar.trackerCount.enabled", "Firefox's address-field counter; not a choice"],
  [/^browser\.urlbar\.trustPanel\./, "Firefox's site panel experiments"],
  [/\.featureGate$/, "Mozilla's switch for whether a feature exists; not a choice"],
  [/^browser\.urlbar\.(quicksuggest\.enabled|quicksuggest\.settingsUi|quickactions\.showPrefs|scotchBonnet\.enableOverride|resultMenu\.keyboardAccessible)$/, "Whether Firefox shows a setting; not a choice"],
  ["browser.download.enableDeletePrivate", "Whether Firefox shows Delete Private Window Downloads; not a choice"],
  [/^browser\.preferences\./, "Firefox's settings page's own memory (selected tab, dismissed warnings)"],
  ["browser.settings-redesign.enabled", "Firefox's settings page's own layout"],
  ["privacy.ui.status_card.testing.show_issue", "Firefox's testing switch"],
  [/^pref\..*\.disable_button\./, "Enterprise policy locks for buttons on Firefox's page"],
  [/^security\.disable_button\./, "Enterprise policy locks for buttons on Firefox's page"],
  ["intl.multilingual.enabled", "Lima's interface is in English"],
  ["intl.multilingual.downloadEnabled", "Lima's interface is in English"],
  ["font.language.group", "Lima's font settings are for Western text; the script Firefox's dialog shows"],
  ["browser.dictionaries.download.url", "The address of Mozilla's dictionary page; not a choice"],
];

/** Every preference Lima offers, with the control that sets it. */
export function offeredPrefs() {
  const map = new Map();
  for (const setting of BROWSER_SETTINGS) for (const pref of [setting.pref, ...(setting.covers ?? [])]) map.set(pref, setting);
  for (const action of BROWSER_ACTIONS) for (const pref of action.prefs) if (!map.has(pref)) map.set(pref, action);
  return map;
}

/** Where a preference lives in Lima's Settings, or why it isn't there.
 * { section, control, advanced } | { excluded: reason } | null */
export function homeOf(pref) {
  const setting = offeredPrefs().get(pref);
  if (setting) return { section: setting.section, card: setting.card, control: setting.title, advanced: !!setting.advanced, id: setting.id };
  if (EXISTING[pref]) return { section: EXISTING[pref][0], control: EXISTING[pref][1], advanced: false, existing: true };
  const rule = NOT_OFFERED.find(([match]) => typeof match === "string" ? match === pref : match.test(pref));
  return rule ? { excluded: rule[1] } : null;
}

export const browserSettingById = id => BROWSER_SETTINGS.find(setting => setting.id === id) ?? null;

/** The value a control shows, from what the preference holds. */
export function shownValue(setting, raw) {
  if (setting.type === "bool" && "on" in setting) return raw === setting.on;
  if (setting.type === "bool") return raw === true;
  return raw;
}

/** What the preference should hold for a control's value. Throws on a value
 * the control can't have, so a page can't write anything else. */
export function prefValue(setting, value) {
  if (setting.type === "bool") {
    if (typeof value !== "boolean") throw new Error("Expected on or off.");
    return "on" in setting ? (value ? setting.on : setting.off) : value;
  }
  if (setting.type === "choice") {
    const found = setting.choices.find(([option]) => option === value || String(option) === String(value));
    if (!found) throw new Error("That isn't one of the choices.");
    return found[0];
  }
  if (setting.type === "int") {
    const number = Math.round(Number(value));
    if (!Number.isFinite(number)) throw new Error("Enter a number.");
    return Math.max(setting.min ?? number, Math.min(setting.max ?? number, number));
  }
  if (setting.type === "color") {
    if (!/^#[0-9a-f]{6}$/i.test(String(value))) throw new Error("Choose a colour.");
    return String(value).toLowerCase();
  }
  const string = String(value ?? "").trim();
  if (string.length > 2000 || /[\u0000-\u001f]/.test(string)) throw new Error("That's too long or has line breaks.");
  return string;
}

/** Reads a setting through a Services.prefs-like object. */
export function readBrowserSetting(prefs, setting) {
  const fallback = "on" in setting ? (setting.default ? setting.on : setting.off) : setting.default;
  try {
    const raw = setting.prefType === "bool" ? prefs.getBoolPref(setting.pref, fallback)
      : setting.prefType === "int" ? prefs.getIntPref(setting.pref, fallback)
        : prefs.getStringPref(setting.pref, fallback);
    return shownValue(setting, raw);
  } catch {
    return shownValue(setting, fallback);
  }
}

/** Writes a setting through a Services.prefs-like object; returns what it shows now. */
export function writeBrowserSetting(prefs, setting, value) {
  if (prefs.prefIsLocked?.(setting.pref)) throw new Error("Lima keeps this setting as it is.");
  const raw = prefValue(setting, value);
  if (setting.prefType === "bool") prefs.setBoolPref(setting.pref, raw);
  else if (setting.prefType === "int") prefs.setIntPref(setting.pref, raw);
  else prefs.setStringPref(setting.pref, raw);
  return readBrowserSetting(prefs, setting);
}

// MARK: Where Firefox's and Zen's settings pages send you

/** Firefox's pane ids (paneGeneral, privacy-permissions, #search) and Zen's
 * settings window panes (tabs, links, language…) → a Lima Settings group. */
export function limaSectionForPane(pane) {
  const name = String(pane ?? "").replace(/^#/, "").replace(/^pane/, "").toLowerCase();
  if (!name) return null;
  const [head] = name.split(/[-_]/);
  const map = {
    general: "general", home: "general", language: "general", languages: "general", startup: "general", downloads: "general",
    appearance: "appearance", fonts: "appearance", zoom: "appearance",
    search: "browsing", tabs: "browsing", links: "browsing", containers: "browsing", advanced: "browsing", performance: "browsing", browsing: "browsing",
    shortcuts: "shortcuts", keyboard: "shortcuts",
    privacy: "privacy", permissions: "privacy", security: "privacy", passwords: "browsing", logins: "browsing",
    sync: "data", data: "data", backup: "data",
    about: "about", moreFromMozilla: "general", morefrommozilla: "general", experimental: "browsing",
  };
  return map[name] ?? map[head] ?? "general";
}

/** about:lima's Settings address for a group (or the last one you used). */
export function limaSettingsURL(section = null) {
  return section ? `about:lima?view=integrations&section=${encodeURIComponent(section)}` : "about:lima?view=integrations";
}
