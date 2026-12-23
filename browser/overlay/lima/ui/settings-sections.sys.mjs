export const SETTINGS_SECTIONS = [
  ["general", "General", "startup home new tab default browser import update"],
  ["appearance", "Appearance", "theme dark light macos sidebar width tab density preview animations utility shortcuts toolbar tint color"],
  ["browsing", "Browsing", "navigation tabs unload memory passwords passkeys apple keychain search suggestions history files results ranking youtube mini lima links other apps glance preview option click watch watches tell me when this changes price alert monitor pop out popout send tabs other mac pair handoff multipeer"],
  ["organization", "Organization", "cleanup grouping folders temporary tabs clear all recently cleared history archive recovery undo live folders live tabs feeds rss"],
  ["notes", "Notes", "notebook editor new editor advanced folders storage defaults formatting revisions markdown scripts script library permissions javascript"],
  ["shortcuts", "Shortcuts", "keyboard commands quick note save notebook capture screenshot text clipboard mini lima scan ocr screen recording paste plain spotlight space search anywhere global"],
  ["integrations", "Integrations", "mcp ai apps let ai apps use lima switch install connect disconnect block claude codex opencode cursor permission local server connection activity automation automations shortcut schedule download rules move downloads folder google gmail calendar mail meetings today weather location briefing gws sign in with sign-off"],
  ["privacy", "Privacy & Security", "privacy permissions site permissions camera microphone notifications location autoplay pop-ups security cookies tracking protection forget site data blocked sites block clipboard data history app access grants revoke pin lock passcode touch id censor mode blur scramble hide text screen share on close ad blocking ads adblock ublock origin trackers easylist easyprivacy allow list extensions add-ons addons certificate fingerprint"],
  ["sync", "Sync", "sync between macs other mac icloud drive code pair join folders essentials pinned tabs folder rules settings learned habits containers notebook"],
  ["data", "Data & Backup", "import export data backup verify restore delete data recovery recovery key storage free up space disk space encrypted notes bookmarks clipboard history automation history caches move a notebook other mac"],
  ["about", "About Lima", "version license release help support diagnostics camera microphone crash report report issue bug feedback send freeze freezes hang hangs frozen not responding tour tutorial onboarding welcome"],
];

/* The left rail's icon for each group, from icons.json. */
export const SETTINGS_ICONS = {
  general: "sliders", appearance: "sun", browsing: "globe", organization: "broom", notes: "notebook", shortcuts: "keyboard",
  integrations: "integrations", privacy: "lock", sync: "cloud", data: "archive", about: "lima",
};
