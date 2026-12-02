import { SETTLE } from "./motion.sys.mjs";
/* about:lima router. Each URL is one tab with one job; everything that
 * organizes them lives in Zen's sidebar (docs/architecture/sidebar-workspaces.md).
 * Sources are ES modules; the build bundles them into one classic script
 * because module scripts cannot load cross-origin into about:lima. */
import { bridge, el, icon, loadPrefs, setPage } from "./lib.js";
import { LIMA_PAGES, limaPage, pageURL } from "./lima-pages.sys.mjs";
import { renderActivity, renderAutomations, renderBrowsingRewind, renderRun, renderTools } from "./home.js";
import { renderCleanup } from "./cleanup.js";
import { renderIndex, renderNote, renderNoteGraph, renderNotesHelp } from "./notes.js";
import { renderExtract, renderStudio } from "./studio.js";
import { renderWelcome } from "./welcome.js";
import { renderWhatsNew } from "./whatsnew.js";
import { renderMini } from "./mini.js";
import { renderAudio, renderIntegrations } from "./views.js";
import { renderImageStudio } from "./image-studio.js";
import { renderStudioAnimation, renderStudioVector } from "./studio-production.js";

document.documentElement.style.setProperty("--lima-motion-settle", SETTLE);
const params = new URLSearchParams(location.search);
const app = document.getElementById("app");

function renderStart(root) {
  setPage("Lima");
  root.replaceChildren(el("main", { class: "page narrow" },
    el("h1", { text: "Lima" }),
    el("p", { class: "muted", text: "Your browser, organized." }),
    el("div", { class: "row" },
      el("button", { class: "primary", onclick: () => bridge.browser("searchText", { text: "" }) }, "Search the web"),
      el("button", { class: "ghost", onclick: () => bridge.openTab("about:lima?view=notes") }, "Open Notebook"))));
}

const routes = [
  [() => params.get("view") === "welcome", () => renderWelcome(app)],
  [() => params.get("view") === "whats-new", () => renderWhatsNew(app)],
  [() => params.get("view") === "mini", () => renderMini(app)],
  [() => params.get("view") === "notes-help", () => renderNotesHelp(app)],
  [() => params.get("view") === "rewind", () => renderBrowsingRewind(app)],
  [() => params.get("view") === "tools", () => renderTools(app)],
  [() => params.get("view") === "automations", () => renderAutomations(app, params.get("id"))],
  [() => params.get("view") === "cleanup", () => renderCleanup(app, params.get("scope"))],
  [() => params.get("view") === "extract" && params.has("capture"), () => renderExtract(app, params.get("capture"))],
  [() => params.get("view") === "graph" && params.has("note"), () => renderNoteGraph(app, params.get("note"))],
  [() => params.get("view") === "image", () => {
    const workspace = params.get("imageWorkspace") || "local";
    if (workspace && params.has("vectorDocument")) return renderStudioVector(app, workspace, params.get("vectorDocument"));
    if (workspace && params.has("animationDocument")) return renderStudioAnimation(app, workspace, params.get("animationDocument"));
    return renderImageStudio(app, workspace, params.get("imageDocument"));
  }],
  [() => ["workspaces", "agents"].includes(params.get("view")), () => renderStart(app)],
  [() => params.has("note"), () => renderNote(app, params.get("note"))],
  [() => params.get("view") === "notes", () => renderIndex(app)],
  // Old tool URLs open the ordinary start page.
  [() => params.has("terminal") || params.get("view") === "terminal", () => renderStart(app)],
  [() => params.has("chat") || ["chat", "attachment", "media"].includes(params.get("view")),
    () => renderIntegrations(app, "data")],
  [() => params.has("run"), () => renderRun(app, params.get("run"), params.get("input"), params.get("execution"))],
  [() => params.has("tool"), () => renderRun(app, params.get("tool"), params.get("input"))],
  [() => params.get("view") === "activity", () => renderActivity(app, params.get("tab") ?? "commands")],
  [() => params.get("view") === "context", () => renderActivity(app, "reports", params.get("report"))],
  [() => params.get("view") === "studio", () => renderStudio(app)],
  [() => params.get("view") === "audio", () => renderAudio(app)],
  [() => params.get("view") === "integrations", () => renderIntegrations(app, params.get("section"))],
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

// ⌘K opens the command palette from a Lima page.
document.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    bridge?.browser("search", { commands: true });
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
