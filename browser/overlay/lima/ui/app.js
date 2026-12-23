import { SETTLE } from "./motion.sys.mjs";
/* about:lima router. Each URL is one tab with one job; everything that
 * organizes them lives in Zen's sidebar (docs/archive/sidebar-workspaces.md).
 * Sources are ES modules; the build bundles them into one classic script
 * because module scripts cannot load cross-origin into about:lima. */
import { bridge, call, el, icon, loadPrefs, setPage } from "./lib.js";
import { LIMA_PAGES, limaPage, pageURL } from "./lima-pages.sys.mjs";
import { renderActivity, renderRun, renderTools } from "./home.js";
import { renderBrowsingRewind } from "./rewind.js";
import { renderCleanup } from "./cleanup.js";
import { renderIndex, renderNote, renderNotebookGraph, renderNotesHelp } from "./notes.js";
import { renderCapture, renderExtract } from "./extract.js";
import { renderWelcome } from "./welcome.js";
import { renderImport } from "./import.js";
import { renderWhatsNew } from "./whatsnew.js";
import { renderMini } from "./mini.js";
import { renderAudio, renderIntegrations } from "./views.js";
import { renderAutomations } from "./automations.js";
import { renderBlocked } from "./privacy.js";
import { renderQR } from "./qr.js";
import { renderToday } from "./today.js";
import { renderCookbook } from "./cookbook.js";
import { renderDesignSystem } from "./design-system.js";
import { renderDocument, renderOffline } from "./viewer.js";

document.documentElement.style.setProperty("--lima-motion-settle", SETTLE);
const params = new URLSearchParams(location.search);
const app = document.getElementById("app");

/* Image Studio and Screenshot Studio were removed in Lima 6. A saved tab or
 * a link to one of their pages explains that and shows the files, which stay
 * where they were on this Mac. */
function renderRemovedStudio(root) {
  setPage("Image Studio", "lima");
  const document = params.get("imageDocument") ?? params.get("vectorDocument") ?? params.get("animationDocument");
  const status = el("p", { class: "muted", role: "status" });
  root.replaceChildren(el("main", { class: "page narrow" },
    el("h1", { text: "Image Studio is no longer part of Lima" }),
    el("p", { class: "muted", text: "Your images and their earlier versions are still on this Mac. Lima can show them in Finder." }),
    el("div", { class: "row" },
      el("button", { class: "primary", onclick: () => call("legacy.revealStudio", document ? { document } : {})
        .then(() => { status.textContent = "Shown in Finder."; })
        .catch(error => { status.textContent = error.message ?? String(error); }) }, "Show in Finder"),
      el("button", { class: "ghost", onclick: () => bridge.openTab("about:lima?view=tools") }, "Lima tools")),
    status));
}

/* Pages earlier versions had. A saved tab, bookmark or link to one says
 * where that work lives now, with the one button that goes there. */
const RETIRED = {
  workspaces: ["Workspaces are folders now", "Your workspaces became folders in the sidebar, with their tabs. Connect an AI app in Settings → Integrations to work with them.",
    ["Open Integrations", "about:lima?view=integrations&section=connections"]],
  agents: ["Lima no longer runs AI agents", "Connect Claude, Codex or another AI app in Settings → Integrations. Earlier conversations can be saved as Markdown in Data & Backup.",
    ["Open Integrations", "about:lima?view=integrations&section=connections"]],
  terminal: ["The terminal is no longer part of Lima", "Use Terminal or your own terminal app. Files and projects from earlier versions are where you left them.",
    ["Lima tools", "about:lima?view=tools"]],
  studio: ["Screenshot Studio is no longer part of Lima", "Capture a region, a window or the screen from ⌘K or Lima tools. Screenshots go to the clipboard or the Notebook.",
    ["Lima tools", "about:lima?view=tools"]],
};

function renderRetired(root, kind) {
  const [heading, text, [label, url]] = RETIRED[kind];
  setPage(heading, "lima");
  root.replaceChildren(el("main", { class: "page narrow" },
    el("h1", { text: heading }),
    el("p", { class: "muted", text }),
    el("div", { class: "row" },
      el("button", { class: "primary", onclick: () => bridge.openTab(url) }, label),
      el("button", { class: "ghost", onclick: () => bridge.openTab("about:lima?view=notes") }, "Open Notebook"))));
}

function renderStart(root) {
  setPage("Lima");
  root.replaceChildren(el("main", { class: "page narrow" },
    el("h1", { text: "Lima" }),
    el("p", { class: "muted", text: "A calm Mac browser, built on Zen, that keeps your tabs in order." }),
    el("div", { class: "row" },
      el("button", { class: "primary", onclick: () => bridge.browser("searchText", { text: "" }) }, "Search the web"),
      el("button", { class: "ghost", onclick: () => bridge.openTab("about:lima?view=notes") }, "Open Notebook"))));
}

const routes = [
  [() => params.get("page") === "design", () => renderDesignSystem(app)],
  [() => params.get("view") === "welcome", () => renderWelcome(app)],
  [() => params.get("view") === "document" && params.has("path"), () => renderDocument(app, params.get("path"))],
  [() => params.get("view") === "offline" && params.has("url"), () => renderOffline(app, params.get("url"))],
  [() => params.get("view") === "blocked", () => renderBlocked(app)],
  [() => params.get("view") === "qr", () => renderQR(app)],
  [() => params.get("view") === "import", () => renderImport(app)],
  [() => params.get("view") === "whats-new", () => renderWhatsNew(app)],
  [() => params.get("view") === "mini", () => renderMini(app)],
  [() => params.get("view") === "notes-help", () => renderNotesHelp(app)],
  [() => params.get("view") === "rewind", () => renderBrowsingRewind(app)],
  [() => params.get("view") === "tools", () => renderTools(app)],
  [() => params.get("view") === "today", () => renderToday(app)],
  [() => params.get("view") === "cookbook", () => renderCookbook(app)],
  // Automations: a tool of their own (round 7), no longer in Settings.
  [() => params.get("view") === "automations", () => renderAutomations(app)],
  [() => params.get("view") === "cleanup", () => renderCleanup(app, params.get("scope"))],
  [() => params.get("view") === "extract" && params.has("capture"), () => renderExtract(app, params.get("capture"))],
  [() => params.get("view") === "capture" && params.has("capture"), () => renderCapture(app, params.get("capture"))],
  [() => params.get("view") === "graph", () => renderNotebookGraph(app, params.get("note"))],
  [() => params.get("view") === "image", () => renderRemovedStudio(app)],
  [() => params.get("view") === "workspaces", () => renderRetired(app, "workspaces")],
  [() => params.get("view") === "agents", () => renderRetired(app, "agents")],
  // Scheduled tasks became scheduled Automations.
  [() => params.get("view") === "schedules", () => renderAutomations(app)],
  [() => params.has("note"), () => renderNote(app, params.get("note"))],
  [() => params.get("view") === "notes", () => renderIndex(app)],
  // Old tool URLs say where that work lives now.
  [() => params.has("terminal") || params.get("view") === "terminal", () => renderRetired(app, "terminal")],
  [() => params.has("chat") || ["chat", "attachment", "media"].includes(params.get("view")),
    () => renderIntegrations(app, "data")],
  [() => params.has("run"), () => renderRun(app, params.get("run"), params.get("input"), params.get("execution"))],
  [() => params.has("tool"), () => renderRun(app, params.get("tool"), params.get("input"))],
  [() => ["activity", "context"].includes(params.get("view")), () => renderActivity(app)],
  // Screenshot Studio was removed; capture runs from search and Tools.
  [() => params.get("view") === "studio", () => renderRetired(app, "studio")],
  [() => params.get("view") === "audio", () => renderAudio(app)],
  [() => params.get("view") === "integrations", () => renderIntegrations(app, params.get("section"))],
  // Settings' readable address (about:lima?view=settings&section=about): the
  // same page at its long-standing address, which decides what it may do.
  [() => params.get("view") === "settings", () => { params.set("view", "integrations"); location.replace(`about:lima?${params}`); }],
];

/** The strip above Lima's own pages, so each is one click from the others.
 * It sits outside #app, which every page redraws. */
function pageStrip(current) {
  const link = page => el("button", { type: "button", "aria-current": page === current ? "page" : null,
    onclick: () => { if (page !== current || params.get("view") !== page.id) bridge.openTab(pageURL(page)); } },
    icon(page.icon), el("span", { text: page.label }));
  const strip = el("nav", { class: "lima-pages", "aria-label": "Lima pages" }, LIMA_PAGES.map(link));
  app.before(strip);
  strip.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
}

// ⌘K opens Lima Search from a Lima page, as it does everywhere else.
document.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    bridge?.browser("search", {});
  }
});

if (!bridge) {
  setPage("Lima");
  app.append(el("div", { class: "start" }, el("p", { class: "error", text: "Lima's runtime bridge is unavailable in this tab." })));
} else {
  const route = routes.find(([match]) => match());
  const page = limaPage(params.get("view"));
  if (page) pageStrip(page);
  loadPrefs()
    .then(() => (route ? route[1]() : renderStart(app)))
    .catch(error => {
      app.replaceChildren(el("div", { class: "start" }, el("p", { class: "error", text: `Could not open this Lima page: ${error.message ?? error}` })));
    });
}
