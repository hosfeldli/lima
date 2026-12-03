import { bridge, el, errorText, icon, limaMark, setPage } from "./lib.js";
import { companion } from "./companion.js";
import { importChooser } from "./import.js";

/* The walkthrough: three screens, under a minute. Welcome (with Pip),
 * Import (bookmarks, skippable) and Start Browsing (what makes Lima
 * different, and a quiet default-browser checkbox). */

const STEPS = ["welcome", "bookmarks", "start"];

// What Start Browsing shows. Each line is true of this build.
const HIGHLIGHTS = [
  { icon: "folder", title: "A sidebar that stays tidy",
    text: "Folders and pinned tabs stay. Everything else is a temporary tab: Clear All closes them, and the broom closes duplicates and groups the rest. Both undo." },
  { icon: "search", title: "⌘K for everything",
    text: "Every command, setting and tool in one list. ⌘T opens a new tab." },
  { icon: "notebook", title: "A Notebook at hand",
    text: "⌥⌘N writes a Quick Note. ⌥⌘S saves the page or your selection to the Notebook." },
  { icon: "history", title: "A timeline of your browsing",
    text: "History, recently closed and cleared tabs in one place: History → Browsing Rewind." },
];

export function renderWelcome(app) {
  setPage("Welcome to Lima");
  document.documentElement.classList.add("welcome-page");
  let index = 0;
  let imported = false;

  const status = el("p", { class: "welcome-status", role: "status" });
  const progress = el("ol", { class: "welcome-progress", "aria-label": "Steps" },
    STEPS.map((step, position) => el("li", { "data-step": step, "aria-label": `Step ${position + 1} of ${STEPS.length}` })));
  const stage = el("div", { class: "welcome-stage" });
  const root = el("main", { class: "welcome", "aria-labelledby": "welcome-title" }, stage, progress);

  const heading = text => el("h1", { id: "welcome-title", class: "welcome-title", tabindex: "-1", text });
  const lede = text => el("p", { class: "welcome-lede", text });
  const actions = (...buttons) => el("div", { class: "welcome-actions" }, ...buttons);
  const next = (label = "Continue") => el("button", { type: "button", class: "primary welcome-next", onclick: () => go(index + 1) }, label);
  const back = () => el("button", { type: "button", class: "ghost", onclick: () => go(index - 1) }, "Back");

  const screens = {
    welcome: () => el("section", { class: "welcome-screen welcome-hello" },
      el("div", { class: "welcome-pip" }, companion("home")),
      limaMark("welcome-mark", 48),
      heading("Welcome to Lima"),
      lede("A calm Mac browser, built on Zen, that keeps your tabs in order."),
      actions(next("Get Started"))),

    bookmarks: () => {
      const skip = el("button", { type: "button", class: "ghost", onclick: () => go(index + 1) }, "Skip");
      const onward = next();
      onward.hidden = !imported;
      const chooser = importChooser({ onImported: result => {
        if (!result.added) return;
        imported = true;
        skip.hidden = true;
        onward.hidden = false;
      } });
      chooser.addEventListener("import-undone", () => { imported = false; skip.hidden = false; onward.hidden = true; });
      return el("section", { class: "welcome-screen welcome-import" },
        heading("Bring your bookmarks"),
        lede("Each browser’s bookmarks go into a folder of their own. Nothing changes in the other browser."),
        chooser,
        actions(back(), el("span", { class: "spacer" }), skip, onward));
    },

    start: () => {
      const makeDefault = el("input", { type: "checkbox", id: "welcome-default" });
      const defaultRow = el("label", { class: "welcome-default", for: "welcome-default", hidden: true }, makeDefault, "Make Lima your default browser");
      bridge.browser("welcomeDefaultStatus", {}).then(isDefault => { defaultRow.hidden = !!isDefault; }).catch(() => {});
      const start = el("button", { type: "button", class: "primary welcome-next", onclick: async () => {
        start.disabled = true;
        try { await bridge.browser("finishWelcome", { makeDefault: makeDefault.checked }); }
        catch (error) { status.textContent = errorText(error); start.disabled = false; }
      } }, "Start Browsing");
      return el("section", { class: "welcome-screen welcome-start" },
        heading("Ready when you are"),
        el("ul", { class: "welcome-highlights" }, HIGHLIGHTS.map(item => el("li", {},
          el("span", { class: "welcome-highlight-icon" }, icon(item.icon)),
          el("div", {}, el("strong", { text: item.title }), el("p", { text: item.text }))))),
        el("p", { class: "welcome-note", text: "⌘Space can open a new tab too, once you change Spotlight’s shortcut in System Settings → Keyboard." }),
        actions(back(), el("span", { class: "spacer" }), defaultRow, start));
    },
  };

  function go(target) {
    index = Math.max(0, Math.min(STEPS.length - 1, target));
    const step = STEPS[index];
    root.dataset.step = step;
    status.textContent = "";
    for (const [position, item] of [...progress.children].entries()) {
      item.dataset.state = position < index ? "done" : position === index ? "current" : "";
      if (position === index) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
    }
    stage.replaceChildren(screens[step](), status);
    stage.querySelector(".welcome-title")?.focus({ preventScroll: true });
  }

  app.replaceChildren(root);
  go(0);
}
