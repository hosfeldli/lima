/* Smaller Lima surfaces, each its own tab. */
import { deviceFailure } from "./device-check.sys.mjs";
import { bar, bridge, call, el, errorText, icon, markdown, onEvent, prefs, relativeTime, setPage, permissionSheet, markTextLive, keepDraft } from "./lib.js";
import { resultView } from "./components.js";
import { sidebarFeatureCards } from "./sidebar-settings.js";
import { agentControls, PROVIDERS } from "./composer.js";
import { companion, setCompanionState } from "./companion.js";
import { mascotTheme, setMascotTheme, THEMES } from "./mascot.js";
import { generationSettings } from "./studio-production.js";
import { companionMemorySettings, locationSettings, personalMemoryForm } from "./personal-memory.js";

const page = (...children) => el("div", { class: "page narrow" }, ...children);
const card = (title, ...children) => el("section", { class: "card" }, title ? el("h2", { text: title }) : null, ...children);
const fail = (node, error) => node.replaceChildren(el("p", { class: "error", text: errorText(error) }));

// MARK: Quick Ask (spec v1 §3.4): no tools, no page access, lowest effort.

export async function renderAsk(app, prompt) {
  setPage(`Ask: ${prompt}`, "chat");
  const provider = prefs.get("provider", "claude");
  const answer = el("div", { class: "typing" });
  const meta = el("p", { class: "muted", text: `Quick Ask via ${provider} · no tools, no page or file access` });
  const actions = el("div", { class: "row", hidden: true });
  app.replaceChildren(bar("Quick Ask"), el("div", { class: "prism-rule" }),
    page(el("h2", { text: prompt, style: { marginTop: 0 } }), meta, answer, actions));

  const requestId = crypto.randomUUID();
  let text = "";
  const off = onEvent(message => {
    if (message.event === "quickAsk.delta" && message.data.requestId === requestId) {
      text += message.data.text;
      markTextLive();
      answer.replaceChildren(markdown(text));
    }
  });
  const started = performance.now();
  try {
    const result = await call("quickAsk", { requestId, prompt, provider });
    off();
    answer.classList.remove("typing");
    if (result.error) {
      answer.replaceChildren(el("div", { class: "notice bad" }, el("strong", { text: `${result.error.kind}: ` }), result.error.message));
      actions.replaceChildren(el("button", { onclick: () => bridge.replaceURL(location.href) }, "Retry"));
    } else {
      text = result.text;
      answer.replaceChildren(markdown(text));
      actions.replaceChildren(
        el("button", { onclick: () => bridge.copy(text) }, "Copy"),
        el("button", { onclick: () => bridge.openTab(`about:lima?chat=new&prompt=${encodeURIComponent(prompt)}`) }, "Continue in chat"));
    }
    actions.hidden = false;
    // Lima overhead is measured apart from model latency (spec v1 §3.4).
    meta.textContent += ` · ${Math.round(result.elapsedMs)} ms in CLI, ${Math.round(performance.now() - started - result.elapsedMs)} ms Lima overhead`;
  } catch (error) {
    off();
    answer.classList.remove("typing");
    fail(answer, error);
  }
}

// MARK: Context Shelf

/** Activity history, weekly reports and privacy settings. Embedded as the
 * "Activity" / "Reports" tabs of the Activity page. */
export async function renderContext(app, reportId, { embedded = false, section = "activity" } = {}) {
  const reportsNode = el("div"), eventsNode = el("div"), settingsNode = el("div"), viewer = el("div");
  const generate = el("button", { onclick: async () => { const r = await call("context.generateReport"); showReport(r); drawReports(); } }, icon("bolt"), "Generate report now");
  const sections = section === "reports"
    ? [el("div", { class: "row", style: { justifyContent: "flex-end", marginBottom: "12px" } }, generate), viewer, card("Weekly reports · Fridays 3:00 PM", reportsNode)]
    : [card("Recent activity", eventsNode), card("Privacy & retention", settingsNode)];
  if (embedded) {
    app.replaceChildren(...sections);
  } else {
    setPage("Activity", "activity");
    app.replaceChildren(bar("Activity"), page(...sections));
  }

  let reports = [];
  function showReport(report) {
    viewer.replaceChildren(card(null, el("div", { class: "row" }, el("span", { class: "grow muted", text: `Generated ${new Date(report.generatedAt).toLocaleString()}` }),
      el("button", { class: "ghost", onclick: () => viewer.replaceChildren() }, "Close")), markdown(report.markdown)));
    if (!embedded) setPage(`Report ${report.id}`, "context");
  }

  async function drawReports() {
    try {
      reports = await call("context.reports");
      reportsNode.replaceChildren(reports.length ? el("ul", { class: "list" }, reports.map(r => el("li", { class: "clickable", onclick: () => showReport(r) },
        el("span", { class: "grow", text: `Week of ${r.id.replace("-draft", "")}` }), r.id.endsWith("-draft") ? el("span", { class: "badge", text: "draft" }) : null,
        el("span", { class: "muted", text: `${r.stats.events ?? 0} events` })))) : el("p", { class: "muted", text: "No reports yet. The first one is generated on Friday at 3 PM (or when your Mac is next awake)." }));
      if (reportId) { const match = reports.find(r => r.id === reportId); if (match) showReport(match); reportId = null; }
    } catch (error) { fail(reportsNode, error); }
  }

  async function drawEvents() {
    try {
      const events = await call("context.recent", { limit: 150 });
      const icons = { app: "app", browser: "web", terminal: "terminal", git: "github", agent: "star", note: "note", media: "audio", meeting: "calendar", task: "check", report: "context" };
      eventsNode.replaceChildren(events.length ? el("ul", { class: "list" }, events.map(e => el("li", {},
        icon(icons[e.kind] ?? "activity"),
        el("span", { class: "grow" }, e.title, e.detail ? el("span", { class: "muted", text: ` — ${e.detail}` }) : null),
        el("span", { class: "muted", text: relativeTime(e.timestamp) })))) : el("p", { class: "muted", text: "No activity recorded yet." }));
    } catch (error) { fail(eventsNode, error); }
  }

  async function drawSettings() {
    try {
      const [settings, background] = await Promise.all([call("context.settings.get"), call("background.status")]);
      const save = async patch => { await call("context.settings.set", { settings: { ...settings, ...patch } }); drawSettings(); drawEvents(); };
      const retention = el("select", {}, [7, 30, 90, 180, 365].map(d => el("option", { value: d, text: `${d} days`, selected: d === settings.retentionDays })));
      retention.addEventListener("change", () => save({ retentionDays: Number(retention.value) }));
      const excluded = el("input", { type: "text", value: settings.excludedApps.join(", "), style: { width: "100%" } });
      excluded.addEventListener("change", () => save({ excludedApps: excluded.value.split(",").map(s => s.trim()).filter(Boolean) }));
      settingsNode.replaceChildren(
        toggle("Record activity metadata (apps, commands, notes, agents, browsing, music titles)", settings.collectActivity, v => save({ collectActivity: v })),
        toggle("Generate weekly reports", settings.generateReports, v => save({ generateReports: v })),
        el("div", { class: "toggle" }, "Keep activity for ", retention),
        el("label", { class: "muted", text: "Excluded apps (bundle IDs)" }), excluded,
        el("p", { class: "muted", text: "Never recorded: keystrokes, passwords, field contents, screen images, audio, and private browsing windows." }),
        el("div", { class: "row" },
          el("span", { class: "grow", text: background.loaded ? "Lima runs in the background, so reports are generated even with the browser closed." : "Reports currently run only while Lima is open." }),
          background.installed
            ? el("button", { onclick: async () => { await call("background.uninstall"); drawSettings(); } }, "Stop running in background")
            : el("button", { class: "primary", onclick: async () => { await call("background.install"); drawSettings(); } }, "Run in background")),
        el("div", { class: "row", style: { marginTop: "10px" } }, el("button", { class: "danger", onclick: async () => {
          if (confirm("Delete all recorded activity? Reports are kept.")) { await call("context.deleteAll"); drawEvents(); }
        } }, "Delete all activity")));
    } catch (error) { fail(settingsNode, error); }
  }

  if (section === "reports") drawReports(); else { drawEvents(); drawSettings(); }
  onEvent(m => { if (m.event === "context.event") drawEvents(); if (m.event === "context.report") drawReports(); });
}

function toggle(label, value, onChange) {
  const box = el("input", { type: "checkbox", checked: value });
  box.addEventListener("change", () => onChange(box.checked));
  return el("label", { class: "toggle" }, box, label);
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
  setPage("Integrations & Settings", "integrations");
  const services = el("div"), mcp = el("div"), storage = el("div");
  const personality = el("select", { "aria-label": "Companion Animations", onchange: event => {
    prefs.set("personality", event.target.value);
    bridge.browser("personalityChanged", { value: event.target.value }).catch(() => {});
  } }, ["Full", "Subtle", "Off"].map(label => el("option", { value: label.toLowerCase(), text: label })));
  personality.value = prefs.get("personality", "full");
  // Naps and celebrations (mascot.js): quiet by default, off entirely if you like.
  const pipNap = el("select", { "aria-label": "Pip naps when idle", onchange: event => bridge.browser("pipPrefsChanged", { key: "nap", value: Number(event.target.value) }).catch(() => {}) },
    [[2, "After 2 minutes"], [5, "After 5 minutes"], [10, "After 10 minutes"], [30, "After 30 minutes"], [0, "Never"]].map(([value, text]) => el("option", { value: String(value), text })));
  const celebrations = el("select", { "aria-label": "Celebrations", onchange: event => bridge.browser("pipPrefsChanged", { key: "celebrations", value: event.target.value }).catch(() => {}) },
    [["subtle", "Subtle"], ["expressive", "Expressive"], ["off", "Off"]].map(([value, text]) => el("option", { value, text })));
  bridge.browser("agentPreferences", {}).then(data => { pipNap.value = String(data?.nap ?? 5); celebrations.value = data?.celebrations ?? "subtle"; }).catch(() => {});
  bridge.browser("agentPreferences", {}).then(data => { if (data?.personality) personality.value = data.personality; }).catch(() => {});
  const mascotStyle = el("select", { "aria-label": "Mascot style", onchange: event => {
    setMascotTheme(event.target.value);
    bridge.browser("mascotThemeChanged", { value: event.target.value }).catch(() => {});
  } }, Object.entries(THEMES).map(([value, text]) => el("option", { value, text })));
  mascotStyle.value = mascotTheme();
  const theme = el("select", { "aria-label": "Theme", onchange: event =>
    bridge.browser("themeChanged", { value: event.target.value }).catch(() => {}) },
    [["system", "Match macOS"], ["light", "Light"], ["dark", "Dark"]].map(([value, text]) => el("option", { value, text })));
  bridge.browser("agentPreferences", {}).then(data => { if (data?.themeSetting) theme.value = data.themeSetting; }).catch(() => {});
  const overlay = el("input", { type: "checkbox", onchange: event =>
    bridge.browser("browserActionOverlayChanged", { value: event.target.checked }).catch(() => {}) });
  bridge.browser("agentPreferences", {}).then(data => { overlay.checked = data?.browserActionOverlay === true; }).catch(() => {});
  const groups = [
    ["general", "General", "appearance theme dark light mode animation preferences tabs size height compact large passwords icloud keychain apple autofill", [
      card("Appearance", el("label", { class: "row" }, "Theme", theme),
        el("label", { class: "row" }, "Pip’s animations", personality),
        el("label", { class: "row" }, "Pip naps when idle", pipNap),
        el("label", { class: "row" }, "Celebrations", celebrations),
        el("label", { class: "row" }, "Pip’s style", mascotStyle),
        el("p", { class: "muted", text: "Pip is Lima’s companion, and each workspace gets a Pip of its own. Graphite keeps them in Lima's greys; Pastel gives each its own soft colour. Off keeps them still, and Lima respects macOS Reduce Motion." }),
        el("label", { class: "row appearance-checkbox" }, overlay, "Show agent click and typing markers on webpages")),
      card("Tabs", tabSizeSettings()),
      card("Mini Lima", miniSettings()),
      card("Passwords", passwordSettings()),
    ]],
    ["search", "Search", "universal search suggestions dimming sources files history tools commands address bar ai overview answers copilot sponsored ads google bing duckduckgo yahoo brave results youtube shorts ranking index", searchSettings()],
    ["sidebar", "Sidebar", "dock shortcuts edit order spotify music calendar mail dictation workspace focus hover summaries spaces", [card("Sidebar shortcuts", sidebarSettings()), ...sidebarFeatureCards().map(([title, node]) => card(title, node))]],
    ["personal", "Personal Memory", "profile name email phone home address location privacy context companion memory learned daily", [
      card("Your information", personalMemoryForm()), card("What the Companion remembers", companionMemorySettings()),
      card("Location Services", locationSettings()),
    ]],
    ["agents", "AI providers", "claude codex opencode sign in install default model setup limits steps minutes guardrails", [
      card("AI providers", providerSettings(), policyLinks([["AI Usage Policy", "ai-usage"], ["Acceptable Use", "acceptable-use"]])),
      card("Limits for one run", limitSettings()),
      card("Autonomous execution", autonomySettings()),
    ]],
    ["image-generation", "Image Generation", "local ComfyUI checkpoints model artwork generator", [card("Local provider", generationSettings())]],
    ["writing", "Writing tools", "grammar accessibility global shortcut ai replace", [card("Grammar checker", grammarSettings())]],
    ["connections", "Integrations", "gmail google calendar oauth github reminders login spotify automation messages imessage sms texts", [
      card("Gmail & Google Calendar", googleSettings()), card("GitHub", services),
      card("Messages", messagesSettings()),
    ]],
    ["privacy", "Privacy", "privacy data tracking legal license terms disclaimer trademark", [
      card("Your data stays on your Mac", privacySummary(), policyLinks([["Privacy Policy", "privacy"]])),
      card("Legal & notices", legalNotices()),
    ]],
    ["data", "Data & permissions", "backup recovery encryption MCP storage grants permission", [
      card("Backups & export", backupSettings()),
      card("MCP for external agents", mcp), card("Encrypted storage", storage, policyLinks([["Data Retention", "retention"], ["Security Policy", "security"], ["Incident Response", "incident-response"]])),
    ]],
    ["help", "Help & support", "help support bug report problem crash logs feedback contact email diagnostics camera microphone speaker device test signature", [
      card("Diagnostics", diagnosticsSettings()), card("Camera & microphone", deviceSettings()), card("Report a problem", supportSettings())]],
    ["updates", "Updates", "version download release restart stable check", [card(null, updateSettings())]],
  ];
  const aliases = { google: "connections", grammar: "writing", browsing: "search" };
  let active = aliases[section] ?? (groups.some(([id]) => id === section) ? section : "general");
  const search = el("input", { type: "search", placeholder: "Search settings", "aria-label": "Search settings" });
  const nav = el("nav", { class: "settings-nav", "aria-label": "Settings categories" });
  const empty = el("p", { class: "muted", hidden: true, text: "No settings match your search." });
  const panes = groups.map(([id, label, words, cards]) => {
    const pane = el("section", { class: "settings-pane", "aria-label": label }, el("h1", { text: label }), cards);
    const button = el("button", { class: "ghost", onclick: () => { active = id; search.value = ""; paint(); } }, label);
    nav.append(button);
    return { id, label, words, pane, button };
  });
  function paint() {
    const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    for (const { id, label, words, pane, button } of panes) {
      const index = `${label} ${words} ${pane.textContent}`.toLowerCase();
      pane.hidden = terms.length ? !terms.every(term => index.includes(term)) : id !== active;
      button.setAttribute("aria-current", String(id === active && !terms.length));
    }
    empty.hidden = panes.some(item => !item.pane.hidden);
  }
  search.addEventListener("input", paint);
  app.replaceChildren(el("header", { class: "settings-header" }, el("strong", { text: "Settings" }), search),
    el("div", { class: "settings-layout" }, nav, el("div", { class: "settings-content" }, ...panes.map(item => item.pane), empty)));
  paint();

  call("integrations.status").then(list => {
    const github = list.find(service => service.id === "github");
    const connected = github?.state === "connected";
    services.replaceChildren(
      el("div", { class: "integration-service row" },
        el("div", { class: "grow" }, el("strong", { text: connected ? "Connected" : "Sign-in required" }),
          el("p", { class: "muted", text: "Review pull requests using the GitHub CLI account on this Mac." })),
        connected ? el("button", { class: "ghost", onclick: () => bridge.openTab("about:lima?tool=github.inbox") }, "Open inbox") : null),
      connected ? null : el("details", {}, el("summary", {}, "Set up GitHub"), el("code", { text: "gh auth login" }),
        el("button", { class: "ghost", onclick: () => bridge.copy("gh auth login") }, "Copy command")));
  }).catch(error => fail(services, error));

  async function drawMCP() {
    const scopes = new Set(await call("mcp.grants.get"));
    const all = [["notes:read", "Read notes"], ["search:read", "Search Lima"], ["context:read", "Read activity & reports"],
      ["notes:write", "Create and edit notes (undoable agent edits)"],
      ["clipboard:read", "Search your clipboard history (text and links only)"]];
    const save = async () => { await call("mcp.grants.set", { scopes: [...scopes] }); };
    const host = await bridge.browser("hostPath", {}).catch(() => "/Applications/Lima.app/Contents/MacOS/lima-host");
    const json = value => JSON.stringify(value, null, 2);
    // In a shell, $HOME stands in for your home folder (configs need the real path).
    const shellHost = host.replace(/^\/Users\/[^/]+(?=\/)/, "$HOME");
    // How to add Lima to each AI client, as a command or a config entry.
    const CLIENTS = [
      { id: "claude", name: "Claude Code", steps: [["Run in Terminal", `claude mcp add --scope user lima -- "${shellHost}" mcp`]],
        note: "Available in every project. Check it with claude mcp list." },
      { id: "codex", name: "Codex", steps: [["Run in Terminal", `codex mcp add lima -- "${shellHost}" mcp`],
        ["Or add to ~/.codex/config.toml", `[mcp_servers.lima]\ncommand = ${JSON.stringify(host)}\nargs = ["mcp"]`]],
        note: "Check it with codex mcp list." },
      { id: "opencode", name: "OpenCode", steps: [["Add to ~/.config/opencode/opencode.json", json({ $schema: "https://opencode.ai/config.json", mcp: { servers: { lima: { type: "local", command: [host, "mcp"] } } } })]],
        note: "For OpenCode 2. Merge the mcp entry into your existing file, then restart OpenCode." },
      { id: "gemini", name: "Gemini CLI", steps: [["Run in Terminal", `gemini mcp add --scope user lima "${shellHost}" mcp`]],
        note: "Or add it under mcpServers in ~/.gemini/settings.json." },
      { id: "desktop", name: "Claude app", steps: [["Add to ~/Library/Application Support/Claude/claude_desktop_config.json", json({ mcpServers: { lima: { command: host, args: ["mcp"] } } })]],
        note: "Settings → Developer → Edit Config opens this file. Restart the app afterwards." },
      { id: "other", name: "Other", steps: [["Any MCP client (stdio)", json({ command: host, args: ["mcp"] })]],
        note: "Cursor, VS Code, Zed and others take the same command and argument." },
    ];
    let chosen = prefs.get("mcpClient") ?? "claude";
    const panel = el("div", { class: "mcp-client-panel", role: "tabpanel" });
    const tabs = el("div", { class: "mcp-clients", role: "tablist", "aria-label": "AI client" });
    const paint = () => {
      const client = CLIENTS.find(item => item.id === chosen) ?? CLIENTS[0];
      for (const tab of tabs.children) tab.setAttribute("aria-selected", String(tab.dataset.id === client.id));
      panel.setAttribute("aria-label", client.name);
      panel.replaceChildren(...client.steps.map(([label, text]) => el("div", { class: "mcp-step" },
        el("div", { class: "row" }, el("span", { class: "muted", text: label }), el("span", { class: "spacer" }),
          el("button", { class: "ghost", onclick: event => { bridge.copy(text); const button = event.currentTarget; button.textContent = "Copied"; setTimeout(() => { button.textContent = "Copy"; }, 1400); } }, "Copy")),
        el("pre", { class: "mcp-code", text }))),
        el("p", { class: "muted mcp-note", text: client.note }));
    };
    tabs.append(...CLIENTS.map(client => el("button", { type: "button", role: "tab", class: "mcp-client", "data-id": client.id,
      onclick: () => { chosen = client.id; prefs.set("mcpClient", chosen); paint(); } }, client.name)));
    tabs.addEventListener("keydown", event => {
      const items = [...tabs.children];
      const at = items.indexOf(document.activeElement);
      const next = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1 : -2;
      if (next === -2 || !items[(next + items.length) % items.length]) return;
      items[(next + items.length) % items.length].click();
      items[(next + items.length) % items.length].focus();
      event.preventDefault();
    });
    paint();
    mcp.replaceChildren(
      el("p", { class: "muted", text: "Use Lima's notes, search and activity from your AI tools. Pick your client and add Lima as a local (stdio) MCP server:" }),
      tabs, panel,
      ...all.map(([scope, label]) => toggle(`${label} (${scope})`, scopes.has(scope), v => { v ? scopes.add(scope) : scopes.delete(scope); save(); })));
  }
  drawMCP().catch(e => fail(mcp, e));

  async function drawStorage() {
    const s = await call("storage.status");
    const passphrase = el("input", { type: "password", placeholder: "Recovery passphrase (12+ characters)", style: { minWidth: "280px" } });
    storage.replaceChildren(
      el("p", { text: `Encrypted locally with a key in your Keychain. ${s.notes} notes · ${s.conversations} conversations · ${s.events} activity events. Works offline.` }),
      el("p", { class: "muted", text: s.location }),
      s.legacyNotesMigration ? el("p", { class: "muted", text: `Lima 4.x notes imported and verified (${s.legacyNotesMigration}).` })
        : el("button", { onclick: async () => { const r = await call("notes.migrateLegacy"); alert(`Imported ${r.imported} of ${r.found} notes${r.verified ? " (verified)" : " — verification failed, originals untouched"}.`); drawStorage(); } }, "Import Lima 4.x notes"),
      s.legacyPlaintext.length ? el("div", { class: "notice warn" }, "Lima 4.x plaintext data still on disk (not deleted automatically): ", el("code", { text: s.legacyPlaintext.join(", ") })) : null,
      el("div", { class: "row-label", text: "Recovery key" }),
      el("p", { class: "muted", text: "Without a recovery key, losing this Mac's Keychain makes your Lima data unrecoverable." }),
      el("div", { class: "row" }, passphrase, el("button", { onclick: async () => {
        try { const r = await call("storage.exportRecoveryKey", { passphrase: passphrase.value }); passphrase.value = ""; alert(`Recovery key saved to ${r.path}. Keep it and the passphrase somewhere safe.`); }
        catch (error) { alert(errorText(error)); }
      } }, "Export recovery key")));
  }
  drawStorage().catch(e => fail(storage, e));
}

/** Tab height with a preview of sidebar tabs at that size. */
function tabSizeSettings() {
  const PRESETS = [["Compact", 22], ["Balanced", 28], ["Comfortable", 34]];
  const slider = el("input", { type: "range", min: 22, max: 40, step: 1, value: 28, "aria-label": "Tab height" });
  const readout = el("span", { class: "muted tab-size-readout" });
  const sample = [["web", "Lima — Release notes"], ["note", "Trip ideas"], ["globe", "Weather · San Francisco"], ["chat", "Plan the launch"]];
  const preview = el("div", { class: "tab-size-preview", "aria-hidden": "true" },
    sample.map(([glyph, label], index) => el("div", { class: index === 1 ? "tab-size-row selected" : "tab-size-row" }, icon(glyph), el("span", { text: label }))));
  const presets = el("div", { class: "row tab-size-presets" }, PRESETS.map(([label, value]) =>
    el("button", { class: "ghost", "data-height": String(value), onclick: () => apply(value, true) }, label)));
  function paint(height) {
    slider.value = String(height);
    preview.style.setProperty("--preview-height", `${height + 4}px`);
    preview.style.setProperty("--preview-font", `${(13 + (height - 28) * 0.2).toFixed(2)}px`);
    readout.textContent = `${height + 4} px`;
    for (const button of presets.children) button.setAttribute("aria-pressed", String(Number(button.dataset.height) === height));
  }
  function apply(height, save) {
    paint(height);
    if (save) bridge.browser("browsingPrefs", { key: "tabHeight", value: height }).catch(() => {});
  }
  slider.addEventListener("input", () => apply(Number(slider.value), false));
  slider.addEventListener("change", () => apply(Number(slider.value), true));
  // Unloading idle tabs keeps memory in check; they reload when clicked.
  const unload = el("select", { "aria-label": "Unload tabs you haven't used for",
    onchange: () => bridge.browser("browsingPrefs", { key: "unloadAfter", value: Number(unload.value) }).catch(() => {}) },
    [[15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"], [0, "Never"]].map(([value, text]) => el("option", { value: String(value), text })));
  bridge.browser("browsingPrefs", {}).then(prefs => { paint(prefs?.tabHeight ?? 28); unload.value = String(prefs?.unloadAfter ?? 30); }).catch(() => paint(28));
  return el("div", { class: "tab-size-settings" },
    el("label", { class: "row" }, "Tab size", slider, readout), presets, preview,
    el("p", { class: "muted", text: "Changes every window's sidebar tabs as you drag." }),
    el("label", { class: "row" }, "Unload tabs you haven't used for", unload),
    el("p", { class: "muted", text: "Unloaded tabs stay in your sidebar and load again when you click them. Tabs playing sound, sharing your camera or holding unsaved input stay loaded." }));
}

/** Autonomous mode, Lima-wide: what autonomous chats may do and the list of
 * chats that have it (revoke one or all). Payments are always protected. */
function autonomySettings() {
  const box = (key, label, detail) => {
    const input = el("input", { type: "checkbox" });
    input.addEventListener("change", async () => { current[key] = input.checked; current = await call("autonomy.settings", { settings: current }).catch(() => current); });
    return [key, input, el("label", { class: "row appearance-checkbox setting-check" }, input, el("span", {}, el("strong", { text: label }), el("small", { class: "muted", text: detail })))];
  };
  let current = { remember: true, helpers: true, notify: true };
  const boxes = [
    box("remember", "Remember autonomous chats", "Keep a chat's mode across restarts. Interrupted work isn't restarted on its own."),
    box("helpers", "Allow helper agents", "Helpers an autonomous chat starts inherit its authorization (never more)."),
    box("notify", "Notify when tasks complete", "One notice when an autonomous chat finishes."),
  ];
  const list = el("ul", { class: "list" });
  const paintList = async () => {
    const chats = await call("chat.autonomous").catch(() => []);
    list.replaceChildren(...(chats.length ? chats.map(chat => el("li", {},
      el("span", { class: "grow" }, el("strong", { text: `⚡ ${chat.title}` }), el("span", { class: "muted", text: chat.running ? " · working" : "" })),
      el("button", { class: "ghost", onclick: () => bridge.openTab(`about:lima?chat=${encodeURIComponent(chat.id)}`) }, "Open"),
      el("button", { class: "ghost", onclick: async () => { await call("chat.setAutonomy", { id: chat.id, on: false }); paintList(); } }, "Revoke")))
      : [el("li", { class: "muted", text: "No chat has Autonomous mode. Turn it on from a workspace chat's composer." })]));
  };
  call("autonomy.settings", {}).then(settings => { current = settings ?? current; for (const [key, input] of boxes) input.checked = current[key] !== false; }).catch(() => {});
  paintList();
  return el("div", {}, ...boxes.map(([, , row]) => row),
    el("p", { class: "row" }, el("strong", { text: "Payment protection" }), el("span", { class: "badge", text: "Always enforced" })),
    el("p", { class: "muted", text: "Autonomous chats never pay, buy, subscribe, trade or bet: they prepare everything and hand the payment to you. Lima's security settings, your clipboard and other personal data still ask, and the sandbox still applies. Background work continues while you browse; closing Lima stops it unless background running is on." }),
    el("h3", { text: "Autonomous chats" }), list,
    el("div", { class: "row" }, el("button", { class: "danger", onclick: async () => { if (confirm("Return every chat to Standard mode?")) { await call("chat.revokeAllAutonomy"); paintList(); } } }, "Revoke all autonomous authorizations")));
}

/** The global shortcut that reads text from any part of the screen. */
function extractionSettings() {
  const choices = [["cmd+shift+2", "⇧⌘2"], ["ctrl+cmd+e", "⌃⌘E"], ["alt+cmd+t", "⌥⌘T"], ["ctrl+shift+cmd+x", "⌃⇧⌘X"], ["", "Off"]];
  const select = el("select", { "aria-label": "Text extraction shortcut", onchange: () => call("shortcuts.extract", { value: select.value }).catch(error => alert(errorText(error))) },
    choices.map(([value, text]) => el("option", { value, text })));
  call("shortcuts.extract", {}).then(value => { select.value = typeof value === "string" ? value : "cmd+shift+2"; }).catch(() => {});
  return card("Text from the screen",
    el("label", { class: "row" }, "Shortcut, anywhere on your Mac", select),
    el("p", { class: "muted", text: "Press it, drag over any part of the screen, and Lima shows the text, tables, links, QR codes and numbers it reads there, on your Mac. The first time, macOS asks to allow Screen Recording for Lima." }));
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
    try { paint(await call("clipboard.settings", { settings })); status.textContent = settings.enabled ? (settings.paused ? "Paused." : "Recording. Press ⌘⇧V to open it anywhere.") : "Off. Nothing is kept."; }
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
      el("small", { class: "muted", text: "Find and paste earlier copies with ⌘⇧V or @clipboard in Search. Stored encrypted on this Mac; agents can't read it." }))),
    el("label", { class: "row appearance-checkbox setting-check" }, paused, el("span", {}, el("strong", { text: "Pause recording" }))),
    el("label", { class: "row" }, "Keep for", days), el("label", { class: "row" }, "Keep at most", entries),
    el("label", { class: "row column" }, el("span", { text: "Never record from" }), excluded),
    el("p", { class: "muted", text: "Never recorded: password managers, anything an app marks as a password or one-time code, and text that looks like a key or token. Spotting secrets is a safeguard, not a guarantee." }),
    el("div", { class: "row" },
      el("button", { class: "danger", onclick: async () => { if (confirm("Clear your clipboard history? Pinned items are cleared too.")) { await call("clipboard.clear", {}); status.textContent = "Cleared."; } } }, "Clear history")),
    status);
}

/** Settings → Search: Lima Search, result-page filters per engine, YouTube. */
function searchSettings() {
  const save = (key, value) => bridge.browser("browsingPrefs", { key, value }).catch(() => {});
  const box = (key, label, detail) => {
    const input = el("input", { type: "checkbox", onchange: () => { save(key, input.checked); paintEngines(); } });
    return [input, el("label", { class: "row appearance-checkbox setting-check" }, input,
      el("span", {}, el("strong", { text: label }), detail ? el("small", { class: "muted", text: detail }) : null))];
  };
  const [address, addressRow] = box("searchAsAddressBar", "Use Lima Search as the address bar", "⌘L opens it with the current address; pages open in this tab.");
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
    ["searchWorkspaces", "Search AI workspaces"], ["searchTools", "Show native tool results", "Calculations, conversions, time zones, colors and generators, computed on your Mac."],
    ["searchRecent", "Show recent items when Search opens"],
  ].map(([key, label, detail]) => [key, ...box(key, label, detail)]);
  const [suggest, suggestRow] = box("searchSuggest", "Show search suggestions",
    "As you type, the letters you've typed so far are sent to your search engine to get suggestions. Turn this off to keep partial searches on your Mac.");
  const webCount = el("select", { "aria-label": "Search suggestions to show", onchange: () => save("searchWebSuggestions", Number(webCount.value)) },
    [0, 1, 2, 3, 4, 5, 6, 8].map(value => el("option", { value: String(value), text: value ? String(value) : "None" })));
  const dimming = el("input", { type: "range", min: "0", max: "30", step: "2", "aria-label": "Background dimming" });
  const dimValue = el("span", { class: "muted" });
  const paintDim = () => { dimValue.textContent = `${dimming.value}%`; };
  dimming.addEventListener("input", paintDim);
  dimming.addEventListener("change", () => save("searchDimming", Number(dimming.value)));
  const paintSearch = prefs => {
    if (!prefs) return;
    for (const [key, input] of sources) input.checked = prefs[key] === true;
    suggest.checked = prefs.searchSuggest !== false;
    webCount.value = String(prefs?.searchWebSuggestions ?? 3);
    dimming.value = String(prefs?.searchDimming ?? 0);
    paintDim();
  };
  const restore = el("button", { onclick: async () => paintSearch(await bridge.browser("browsingPrefs", { key: "searchDefaults", value: true }).catch(() => null)) }, "Restore defaults");
  bridge.browser("browsingPrefs", {}).then(prefs => {
    ai.checked = prefs?.hideSearchAI !== false; ads.checked = prefs?.hideSearchAds !== false;
    address.checked = prefs?.searchAsAddressBar !== false; shorts.checked = prefs?.hideShorts !== false;
    if (Array.isArray(prefs?.cleanEngines)) enabled = new Set(prefs.cleanEngines);
    paintEngines();
    paintSearch(prefs);
  }).catch(() => paintEngines());
  return [
    card("Universal Search", ...sources.map(([, , row]) => row), suggestRow,
      el("label", { class: "row" }, "Search suggestions to show", webCount),
      el("label", { class: "row" }, "Background dimming", dimming, dimValue),
      el("p", { class: "muted", text: "Type > for commands, ? to ask Lima, or @tabs, @notes, @files, @workspaces, @history, @bookmarks, @web and @page to search one place. ⌥↩ gets a quick answer; ⌘↩ assigns the request to an agent." }),
      el("div", { class: "row" }, restore)),
    card("Lima Search", addressRow, policyLinks([["Search and Commercial Data", "commercial-data"]]),
      el("div", { class: "row" },
        el("button", { onclick: async () => { await call("search.resetLearning"); alert("Learned ranking reset."); } }, "Reset learned ranking"),
        el("button", { onclick: async () => { const n = await call("search.rebuild", { source: "app" }); alert(`Index rebuilt (${n} items).`); } }, "Rebuild app index"))),
    clipboardSettings(),
    extractionSettings(),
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

/** Standard notices that hold for every user, with links to the full texts. */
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
    shortcutNote.textContent = "";
    save("shortcut", [...mods, event.code].join("+"));
  });
  const shortcutNote = el("small", { class: "muted", role: "status" });
  const sites = el("textarea", { rows: 2, placeholder: "github.com, docs.google.com", "aria-label": "Sites that always open in your main window" });
  sites.addEventListener("change", () => save("siteRules", sites.value.split(/[\s,]+/).filter(Boolean)));
  const apps = el("div", { class: "mini-app-rules" });
  function paint(state) {
    if (!state) { bridge.browser("miniPrefs", {}).then(paint).catch(() => {}); return; }
    for (const [key, box] of Object.entries(boxes)) box.checked = !!state[key];
    outside.value = state.outside;
    if (!recording) shortcut.textContent = state.shortcutLabel;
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
    check("external", "Open links from other apps in Mini Lima", "Links you click in Mail, Messages or Slack open in a small window instead of your sidebar."),
    check("restoreFocus", "Go back to the app the link came from", "When you close Mini Lima."),
    check("reuse", "Reuse the open Mini Lima", "A second link joins it as a tab instead of opening another window."),
    check("rememberSize", "Remember its size", "For each arrangement of displays."),
    check("pinned", "Keep it above other apps", "Every Mini Lima starts pinned. ⇧⌘P pins one."),
    check("hints", "Show quick keyboard hints"),
    el("label", { class: "row" }, "Clicking outside", outside),
    el("div", { class: "row" }, el("span", { class: "grow" }, "Open Mini Lima"), shortcut), shortcutNote,
    el("label", { class: "mini-setting wide" }, el("span", {}, el("strong", { text: "Sites that open in your Lima window" }),
      el("small", { class: "muted", text: "Links to these skip Mini Lima." })), sites),
    el("div", { class: "mini-setting wide" }, el("strong", { text: "Apps" }), apps),
    el("p", { class: "muted" }, "In Mini Lima: ", el("kbd", { text: "esc" }), " closes, ", el("kbd", { text: "⌘O" }), " opens it in Lima, ",
      el("kbd", { text: "⇧⌘O" }), " chooses where, ", el("kbd", { text: "⌘L" }), " edits the address."),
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

/* How far one agent run may go before Lima stops it and says so. */
function limitSettings() {
  const steps = el("input", { type: "number", min: "10", max: "2000", step: "10", "aria-label": "Most steps in one run" });
  const minutes = el("input", { type: "number", min: "2", max: "600", step: "1", "aria-label": "Most minutes in one run" });
  const status = el("p", { class: "muted", role: "status" });
  const save = async () => {
    try {
      const limits = await call("agents.limits", { maxSteps: Number(steps.value), maxMinutes: Number(minutes.value) });
      steps.value = limits.maxSteps; minutes.value = limits.maxMinutes;
      status.textContent = "Saved. Runs already going keep the limits they started with.";
    } catch (error) { status.textContent = errorText(error); }
  };
  steps.addEventListener("change", save);
  minutes.addEventListener("change", save);
  call("agents.limits", {}).then(limits => { steps.value = limits.maxSteps; minutes.value = limits.maxMinutes; }).catch(() => {});
  return el("div", {},
    el("p", { class: "muted", text: "Lima stops a run that goes past these and tells you in the chat; reply “continue” to let it keep going. Agents also read web pages as information only, and a reply lists any files it changed outside its workspace." }),
    el("label", { class: "row" }, "Most steps", steps), el("label", { class: "row" }, "Most minutes", minutes), status);
}

/* Report a problem: Lima writes a report on this Mac (recent logs with
 * personal details removed) and opens an email draft; nothing is sent until
 * you send it. */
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
    el("p", { class: "muted", text: "Checks Lima on this Mac. It doesn't read your pages, notes or chats, or turn on your camera or microphone, and Lima never uploads the results. If an OpenCode provider has its own address, Lima checks that it answers." }),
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
    let stop = null;
    let waiting = false;
    const button = el("button", { class: "ghost", onclick: async () => {
      if (stop) { stop("Stopped."); return; }
      if (waiting) return;
      waiting = true;
      button.disabled = true;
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
        const rows = await bridge.browser("diagnostics").catch(() => []);
        status.textContent = deviceFailure(error?.name, rows.find(row => row.id === id)?.access);
      } finally {
        waiting = false;
        button.disabled = false;
      }
    } }, `Test ${name.toLowerCase()}`);
    if (!navigator.mediaDevices?.getUserMedia) {
      button.disabled = true;
      status.textContent = "This page can't open devices.";
    }
    return el("div", { class: "device-test" }, el("div", { class: "row" }, el("strong", { text: name }), el("span", { class: "spacer" }), button), status, view);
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
  return el("div", {},
    el("p", { class: "muted", text: "Uses the browser feature websites use. The microphone or camera turns on only when you start its test. Nothing is recorded." }),
    microphone, camera,
    el("div", { class: "device-test" }, el("div", { class: "row" }, el("strong", { text: "Speakers" }), el("span", { class: "spacer" }), sound), heard));
}

function supportSettings() {
  const description = el("textarea", { rows: "4", placeholder: "What happened, and what did you expect?", "aria-label": "What happened" });
  const settled = keepDraft(description);
  const logs = el("input", { type: "checkbox", checked: true });
  const checks = el("input", { type: "checkbox", checked: true });
  const status = el("p", { class: "muted", role: "status" });
  const preview = el("pre", { class: "support-preview", hidden: true, tabindex: "0", "aria-label": "Report preview" });
  // What you read is what's saved: the preview's text, until something changes.
  let reviewed = null;
  const changed = () => { reviewed = null; preview.hidden = true; };
  for (const input of [description, logs, checks]) input.addEventListener("input", changed);
  const options = async () => ({ description: description.value, includeLogs: logs.checked,
    diagnostics: checks.checked ? (await collectDiagnostics()).map(({ name, state, detail }) => ({ name, state, detail })) : [] });
  const run = async (message, work) => {
    read.disabled = send.disabled = true;
    status.textContent = message;
    try { await work(); } catch (error) { status.textContent = errorText(error); }
    read.disabled = send.disabled = false;
  };
  const read = el("button", { class: "ghost", onclick: () => run("Preparing the report…", async () => {
    const { text } = await call("support.report", { ...(await options()), preview: true });
    reviewed = text;
    preview.textContent = text;
    preview.hidden = false;
    status.textContent = "This is exactly what Create report saves.";
  }) }, "Preview");
  const send = el("button", { class: "primary", onclick: () => run("Writing the report…", async () => {
    const report = await call("support.report", reviewed === null ? await options() : { description: description.value, text: reviewed });
    status.textContent = `Saved ${report.path.split("/").pop()} and opened an email draft. Attach the report (it's selected in Finder) and send when you're ready.`;
    settled();
  }) }, "Create report");
  return el("div", { class: "support-form" },
    el("p", { class: "muted", text: "Lima doesn't send anything about you automatically. This writes a report on your Mac and opens an email to lima.issues@gmail.com for you to review and send." }),
    description,
    el("label", { class: "row appearance-checkbox" }, logs, "Include recent logs and crash notes"),
    el("label", { class: "row appearance-checkbox" }, checks, "Include diagnostics"),
    el("p", { class: "muted", text: "Lima removes email addresses, tokens and your home folder from logs, crash notes and diagnostics. What you write above is included as it is." }),
    el("div", { class: "row" }, read, send), status, preview);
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
      el("button", { class: "ghost", onclick: async () => {
        if (!confirm(`Restore Lima's notes, chats and workspaces to ${when(snapshot.createdAt)}? It takes effect when Lima restarts; what you have now is kept as a backup.`)) return;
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
      const result = await call("data.export", {});
      status.textContent = `Exported ${result.notes} note${result.notes === 1 ? "" : "s"} and ${result.workspaces} workspace${result.workspaces === 1 ? "" : "s"} to ${result.path.replace(/^\/Users\/[^/]+/, "~")}.`;
    } catch (error) { status.textContent = errorText(error); }
  } }, "Export notes & workspaces…");
  draw().catch(error => { status.textContent = errorText(error); });
  return el("div", {},
    el("p", { class: "muted", text: "Lima backs up its encrypted store once a day and keeps a week of backups on this Mac. Export saves your notes as Markdown files (with their images) and your workspaces as JSON." }),
    list, el("div", { class: "row" }, now, exporter), status);
}

function legalNotices() {
  const notices = [
    ["AI can make mistakes.", "Agents and answers can be wrong or out of date. Check important details before you rely on them."],
    ["You approve what agents do.", "Purchases, messages, account changes and commands you approve are your decisions and your responsibility."],
    ["Other services have their own terms.", "Your AI provider, Google, websites and other services you use through Lima are governed by their own terms and privacy policies."],
    ["No tracking.", "Lima collects no usage statistics, analytics or telemetry."],
    ["Google is the default search engine.", "For new installs. Change it in Settings → Search; Lima never changes your choice."],
    ["Provided as is.", "Lima is free software provided without warranties of any kind, to the extent the law allows."],
    ["Not affiliated.", "Lima isn't affiliated with or endorsed by Mozilla, Zen, Anthropic, OpenAI, Spotify, Apple or Google. Their names and logos are trademarks of their owners."],
    ["Open source.", "Lima is open source under the Mozilla Public License 2.0, built on Zen and Firefox under the same license. Bundled components keep their own licenses."],
  ];
  const link = (label, url) => el("button", { class: "ghost", onclick: () => bridge.openTab(url) }, label);
  return el("div", { class: "legal-notices" },
    el("ul", { class: "privacy-facts" }, notices.map(([title, text]) => el("li", {}, icon("check"), el("span", {}, el("strong", { text: title }), " ", text)))),
    el("div", { class: "row" },
      link("Licenses", "about:license"),
      link("Legal Center and PDFs", "https://lima.liamhosfeld.com/legal")),
    policyLinks([["Terms of Service", "terms"], ["End User License Agreement", "eula"], ["Open-source licenses", "licenses"],
      ["Partner Terms", "partner"]]));
}

/** What Lima keeps and where: plain facts, first. */
function privacySummary() {
  const facts = [
    "Notes, chats, activity and memory are encrypted on this Mac with a key in your Keychain. Lima has no account and no cloud copy.",
    "Your AI provider (Claude, Codex or OpenCode) receives what you send and what its agents read while working for you, under that provider's own terms. Lima keeps no copy on any server.",
    "Once a day, Companion memory sends your recent requests and activity to your default AI to update its notes. Turn it off in Personal Memory.",
    "Agents and outside AI tools ask before they read your chats, take screenshots, open apps or touch your settings.",
    "Private windows are never recorded, counted or shown to agents.",
    "Page cleanup (hiding AI answers, ads and Shorts) runs on your Mac and sends nothing anywhere.",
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
  const names = { tools: "Tools (everything Lima can do)", inbox: "Gmail", calendar: "Calendar", spotify: "Music (Spotify, Apple Music, tabs)", schedules: "Scheduled tasks", downloads: "Downloads", mic: "Dictation", grammar: "Grammar settings" };
  async function draw() {
    const saved = await bridge.browser("sidebarShortcuts", {});
    const order = [...new Set([...(saved.order ?? []), ...Object.keys(names)])].filter(id => Object.hasOwn(names, id));
    const hidden = new Set(saved.hidden ?? ["grammar"]);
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

export function setupAction(id, label, approval, finished) {
  const row = el("div", { class: "settings-setup" });
  const start = el("button", { class: "primary", onclick: () => { confirm.hidden = false; } }, label);
  const feedback = el("span", { class: "muted", role: "status" });
  const open = el("button", { class: "primary", hidden: true }, "Continue in browser");
  const confirm = el("div", { class: "notice", hidden: true }, el("p", { text: approval }),
    el("div", { class: "row" }, el("button", { class: "primary", onclick: run }, "Approve"),
      el("button", { class: "ghost", onclick: () => { confirm.hidden = true; } }, "Cancel")));
  let previous;
  function show(state) {
    if (state?.id !== id) return;
    start.disabled = ["running", "consent"].includes(state.phase);
    feedback.textContent = state.message ?? ({ running: "Working…", consent: "Waiting for your sign-in.", done: "Completed." }[state.phase] ?? "");
    open.hidden = state.phase !== "consent" || !state.url;
    open.onclick = () => bridge.openTab(state.url);
    if (state.phase === "done" && previous && previous !== "done") finished?.();
    previous = state.phase;
  }
  async function run() {
    confirm.hidden = true;
    start.disabled = true;
    try { show(await call("integrations.setup.start", { id })); }
    catch (error) { feedback.textContent = errorText(error); start.disabled = false; }
  }
  const off = onEvent(({ event, data }) => {
    if (!row.isConnected) { off(); return; }
    if (event === "integrations.setup.updated") show(data);
  });
  window.addEventListener("pagehide", off, { once: true });
  call("integrations.setup.status", { id }).then(show).catch(() => {});
  row.append(el("div", { class: "row" }, start, open, feedback), confirm);
  return row;
}

function providerSettings() {
  const node = el("div");
  const items = el("div");
  const controls = agentControls();
  const mappings = {
    claude: ["brew install --cask claude-code", "https://code.claude.com/docs/en/setup"],
    codex: ["npm install -g @openai/codex", "https://github.com/openai/codex#quickstart"],
    opencode: ["brew install anomalyco/tap/opencode-v2", "https://opencode.ai/docs/providers"],
  };
  // One row per provider. The state separates a missing CLI, a CLI that
  // won't report its version, and an installed CLI that isn't signed in.
  const STATES = {
    ready: ["Ready", name => `${name} is installed and signed in.`],
    configured: ["Configured", name => `${name} uses a provider from its own configuration, so no sign-in is needed.`],
    notInstalled: ["Not Installed", name => `${name} isn't installed on this Mac. Install it, then check again.`],
    signIn: ["Sign-In Required", name => name === "OpenCode"
      ? "OpenCode is installed, but Lima found no sign-in and no provider in its configuration that answers. Sign in, or check your provider's address, then check again."
      : `${name} is installed, but Lima couldn't verify its sign-in. Sign in and check again.`],
    unavailable: ["Unavailable", name => `${name} was found, but it didn't respond to Lima's version check. Reinstall it or view the details.`],
  };
  async function draw() {
    items.replaceChildren(el("p", { class: "muted", role: "status", text: "Checking…" }));
    let providers, readiness;
    try {
      [providers, readiness] = await Promise.all([call("agents.discover"), call("agents.readiness")]);
    } catch (error) {
      items.replaceChildren(el("div", { class: "notice bad" }, icon("warning"),
        el("span", { class: "grow" }, el("strong", { text: "Disconnected. " }), "Lima's runtime didn't answer, so provider status is unknown. ", errorText(error)),
        el("button", { class: "ghost", onclick: () => draw() }, "Check Again")));
      return;
    }
    await controls.refresh();
    items.replaceChildren(...providers.map(provider => {
      const id = provider.provider;
      const name = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" }[id] ?? PROVIDERS[id];
      const [command, docs] = mappings[id];
      const installed = provider.status === "available";
      const ready = ["signed_in", "configured"].includes(readiness[id]);
      const state = ready ? (readiness[id] === "configured" ? "configured" : "ready") : provider.status === "not_installed" ? "notInstalled" : provider.status === "version_probe_failed" ? "unavailable" : "signIn";
      const [label, explain] = STATES[state];
      return el("article", { class: "settings-provider", "data-state": state },
        el("div", { class: "row" }, el("strong", { text: name }), el("span", { class: "spacer" }), el("span", { class: "badge", text: label })),
        el("p", { class: "muted", text: explain(name) }),
        provider.executablePath ? el("code", { text: provider.executablePath, title: provider.installations?.[0]?.resolvedPath }) : null,
        state === "notInstalled" ? setupAction("install." + id, "Install", "Run " + command + " on this Mac?", draw) : null,
        installed && !ready && id !== "opencode" ? setupAction(id, "Sign In", "Start " + name + " sign-in?", draw) : null,
        !ready ? el("div", { class: "row" },
          el("button", { class: "ghost", onclick: () => bridge.openTab(docs) }, "Open Setup"),
          el("button", { class: "ghost", onclick: () => draw() }, "Check Again")) : null,
        provider.diagnostic || provider.version ? el("details", {}, el("summary", { text: "View Details" }),
          el("pre", { class: "muted", text: [provider.version && `Version: ${provider.version}`, provider.diagnostic].filter(Boolean).join("\n") })) : null);
    }));
  }
  const failover = el("input", { type: "checkbox", disabled: true, onchange: async () => {
    failover.disabled = true;
    try { failover.checked = await call("agents.failover", { enabled: failover.checked }); }
    catch { failover.checked = !failover.checked; }
    finally { failover.disabled = false; }
  } });
  call("agents.failover").then(enabled => { failover.checked = enabled !== false; failover.disabled = false; }).catch(() => {});
  node.append(el("div", { class: "row" }, el("strong", { text: "Default AI" }), controls.provider, controls.model,
    el("button", { class: "ghost", onclick: () => draw().catch(error => fail(items, error)) }, "Check Again")),
  el("label", { class: "personal-check" }, failover, "When a provider hits its usage limit, continue with another signed-in provider"), items);
  draw().catch(error => fail(items, error));
  return node;
}

/* Messages: agents can read recent texts and send one, with your OK each
 * time. Off until turned on; reading needs Full Disk Access for Lima. */
function messagesSettings() {
  const toggle = el("input", { type: "checkbox" });
  const access = el("p", { class: "muted", role: "status" });
  const allow = el("button", { class: "ghost", hidden: true, onclick: () => call("system.openSettings", { pane: "fullDisk" }).catch(() => {}) },
    "Open Full Disk Access…");
  const paint = state => {
    toggle.checked = !!state.enabled;
    allow.hidden = !state.enabled || state.fullDiskAccess;
    access.textContent = !state.enabled ? "Off. Agents can't read or send your texts."
      : state.fullDiskAccess ? "On. An agent asks before it reads your texts (once per task) and before it sends each one."
      : "On, but Lima can't read Messages yet: allow Lima in System Settings → Privacy & Security → Full Disk Access. Sending works once macOS asks about Messages.";
  };
  // Check access: reads the newest text and asks Messages for your account,
  // so both permissions are settled (and shown) before an agent needs them.
  const results = el("ul", { class: "messages-checks", hidden: true });
  const verify = el("button", { class: "ghost", hidden: true }, "Check access");
  const test = el("button", { class: "ghost", hidden: true }, "Send yourself a test text");
  let account = "";
  const line = (ok, title, detail) => el("li", { class: ok ? "ok" : "fail" },
    el("strong", { text: `${ok ? "✓" : "✕"} ${title}` }), detail ? el("span", { class: "muted", text: ` ${detail}` }) : "");
  verify.addEventListener("click", async () => {
    verify.disabled = test.disabled = true;
    results.hidden = false;
    results.replaceChildren(el("li", { class: "muted", text: "Checking… macOS may ask whether Lima can use Messages." }));
    try {
      const { read, send } = await call("messages.verify", {});
      account = send.ok ? send.account : "";
      results.replaceChildren(
        line(read.ok, read.ok ? "Lima can read your texts." : "Lima can't read your texts yet.",
          read.ok ? (read.latest ? `Newest: ${new Date(read.latest).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}.` : "No texts yet.") : read.detail),
        line(send.ok, send.ok ? "Lima can send texts." : "Lima can't send texts yet.", send.ok ? `From ${send.account}.` : send.detail));
      test.hidden = !send.ok;
      check();
    } catch (error) {
      results.replaceChildren(line(false, "The check didn't finish.", errorText(error)));
    } finally { verify.disabled = test.disabled = false; }
  });
  test.addEventListener("click", async () => {
    if (!account || !confirm(`Send “Lima test ✓” to yourself (${account})?`)) return;
    test.disabled = true;
    try {
      await call("messages.test");
      results.append(line(true, "Test text sent.", "It should appear in Messages in a moment."));
    } catch (error) { results.append(line(false, "The test text didn't send.", errorText(error))); }
    finally { test.disabled = false; }
  });
  const repaint = state => { paint(state); verify.hidden = !state.enabled; if (!state.enabled) { results.hidden = test.hidden = true; } };
  toggle.addEventListener("change", () => call("messages.settings", { enabled: toggle.checked }).then(repaint).catch(error => { access.textContent = errorText(error); }));
  const check = () => call("messages.settings", {}).then(repaint).catch(error => { access.textContent = errorText(error); });
  check();
  addEventListener("focus", check);
  return el("div", { class: "messages-settings" },
    el("label", { class: "row appearance-checkbox" }, toggle, "Let agents read and send texts"),
    el("p", { class: "muted", text: "Lets an agent check a conversation (“did the restaurant text back?”) or send a text for you. Texts an agent reads go to your AI provider for that task." }),
    access, el("div", { class: "row" }, verify, test, allow), results);
}

function googleSettings() {
  const node = el("div", { id: "google-settings" });
  const detail = el("div");
  const progress = el("p", { class: "muted", role: "status" });
  node.append(detail, progress);
  const install = "npm install -g @googleworkspace/cli";
  function action(label, handler, primary = false) {
    return el("button", { class: primary ? "primary" : "ghost", onclick: async event => {
      event.currentTarget.disabled = true;
      const button = event.currentTarget;
      progress.textContent = "";
      try { await handler(); }
      catch (error) { progress.textContent = errorText(error); }
      finally { button.disabled = false; }
    } }, label);
  }
  async function refresh() {
    progress.textContent = "Checking Google Workspace…";
    try { draw(await call("integrations.google.refresh", { force: true })); }
    finally { progress.textContent = ""; }
  }
  let displayed, current;
  let essentials = {};
  function draw(value) {
    current = value;
    const state = JSON.stringify([value.installed, value.enabled, value.mail, value.calendar, value.mailReconnect,
      value.calendarReconnect, value.mailIssue, value.calendarIssue, essentials.mail, essentials.calendar]);
    if (state === displayed) return;
    displayed = state;
    const connected = value.mail === "connected" && value.calendar === "connected";
    function row(title, service, api) {
      const state = value[service];
      const issue = value[`${service}Issue`];
      const status = state === "connected" ? "Connected"
        : issue === "apiDisabled" ? "API disabled"
        : value[`${service}Reconnect`] ? "Reconnect needed"
        : state === "unavailable" ? "Couldn’t verify" : "Not connected";
      return el("div", { class: "integration-service google-service" },
        el("strong", { class: "grow", text: title }),
        essentials[service] && state !== "connected" ? el("span", { class: "badge", text: "Via Essentials" }) : null,
        el("span", { class: `badge ${state === "connected" ? "ok" : issue ? "warn" : ""}`, text: status }),
        issue === "apiDisabled" ? el("div", { class: "google-service-help" },
          action("Open API settings", () => bridge.openTab(`https://console.cloud.google.com/apis/library/${api}.googleapis.com`))) : null);
    }
    const needsSignIn = ["mail", "calendar"].some(service => value[service] === "setup" && value[`${service}Issue`] !== "apiDisabled");
    const firstStep = !value.installed
      ? setupAction("install.google", "Install Google Workspace CLI", "Install the Google Workspace CLI on this Mac?", () => call("integrations.google.status").then(draw))
      : !value.enabled ? action("Connect Google Workspace", async () => {
        await call("integrations.google.configure", { enabled: true });
        await refresh();
      }, true)
      : needsSignIn ? setupAction("google", value.mailReconnect || value.calendarReconnect ? "Sign in again" : "Sign in with Google",
        "Allow read-only Google sign-in for unread mail and upcoming meetings?", refresh)
      : !connected ? action("Check connection", refresh, true) : null;
    detail.replaceChildren(
      el("p", { class: "muted", text: "Summary counts and upcoming meetings appear in the sidebar. Gmail and Calendar tabs in Essentials can also supply reminders." }),
      row("Gmail", "mail", "gmail"), row("Google Calendar", "calendar", "calendar"),
      firstStep,
      el("details", { class: "integration-help" }, el("summary", {}, connected ? "Connection options" : "Setup help"),
        el("p", { class: "muted", text: value.installed
          ? "Lima checks for an existing Google Workspace CLI login first. If Google asks for an OAuth client, use the setup guide."
          : "The Google Workspace CLI is required for account access outside Essentials." }),
        el("div", { class: "row" },
          action("Check connection", refresh),
          value.installed ? action("Google sign-in guide", () => bridge.openTab("https://github.com/googleworkspace/cli#authentication"))
            : action("Copy install command", () => bridge.copy(install)),
          value.enabled ? action("Turn off account access", async () => draw(await call("integrations.google.configure", { enabled: false }))) : null)));
  }
  function readEssentials() {
    bridge.browser("googleEssentialStatus", {}).then(result => {
      essentials = result ?? {};
      if (current) draw(current);
    }).catch(() => {});
  }
  call("integrations.google.status").then(value => {
    draw(value);
    if (value.enabled) return call("integrations.google.refresh").then(draw);
  }).catch(error => { progress.textContent = errorText(error); });
  readEssentials();
  window.addEventListener("focus", readEssentials);
  const off = onEvent(({ event, data }) => { if (event === "integrations.google.updated" && data) draw(data); });
  window.addEventListener("pagehide", off, { once: true });
  return node;
}

function grammarSettings() {
  const node = el("div", { id: "grammar-settings" });
  const status = el("p", { class: "muted", role: "status" });
  const control = el("input", { type: "checkbox", disabled: true });
  const SHORTCUTS = { commandG: "⌘G", controlOptionG: "⌃⌥G", optionCommandG: "⌥⌘G" };
  const keys = el("select", { "aria-label": "Grammar shortcut", disabled: true },
    Object.entries(SHORTCUTS).map(([value, text]) => el("option", { value, text })));
  let last = null;
  function draw(value) {
    last = value;
    control.checked = value.enabled;
    keys.value = value.shortcut ?? "commandG";
    status.textContent = !value.enabled ? "" : value.running ? `${SHORTCUTS[keys.value]} works in every app.`
      : `Lima couldn't use ${SHORTCUTS[keys.value]}. Another app may be using it, so choose a different shortcut, or turn this off and on again.`;
  }
  const save = async () => {
    control.disabled = keys.disabled = true;
    try {
      await call("integrations.grammar.configure", { enabled: control.checked, shortcut: keys.value });
      await new Promise(resolve => setTimeout(resolve, 350));
      draw(await call("integrations.grammar.status"));
    } catch (error) {
      if (last) draw(last);
      status.textContent = errorText(error);
    } finally { control.disabled = keys.disabled = false; }
  };
  control.addEventListener("change", save);
  keys.addEventListener("change", save);
  node.append(el("p", { class: "muted", text: "Select text in any app and press the shortcut to fix its grammar, rewrite it, shorten it or change its tone with your AI. Lima sends only the selection, and nothing changes until you choose Replace. With nothing selected, Lima does nothing and passes the shortcut to the app, so ⌘G can still be Find Next." }),
    el("p", { class: "muted", text: "If an app doesn't share the selection, Lima copies it for a moment, then puts your clipboard back unless something else was copied. That copy stays out of Lima's clipboard history, and you can only copy the result. Lima doesn't do this while macOS is protecting what you type, as in password fields." }),
    el("label", { class: "toggle" }, control, "Improve selected text with a shortcut"), keys,
    el("button", { class: "ghost", onclick: () => permissionSheet("accessibility", { onGranted: () => call("integrations.grammar.status").then(draw).catch(() => {}) }) }, "Allow Accessibility…"),
    el("p", { class: "muted", text: "Allow Lima’s grammar helper in macOS Accessibility to read and replace your selection." }), status);
  call("integrations.grammar.status").then(draw).catch(error => { status.textContent = errorText(error); })
    .finally(() => { control.disabled = keys.disabled = false; });
  return node;
}
