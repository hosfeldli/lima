import { bridge, el, errorText, limaMark, setPage } from "./lib.js";
import { companion } from "./companion.js";
import { importChooser } from "./import.js";

/* The walkthrough: two screens, under a minute. Welcome (with Pip) and
 * Import (bookmarks, skippable, with quiet default-browser and Today
 * checkboxes, both unticked).
 * Start Browsing then shows the Welcome Tour as coach marks on the real
 * sidebar, broom and Lima Search (LimaTour), instead of more pages. */

const STEPS = ["welcome", "bookmarks"];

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
      const makeDefault = el("input", { type: "checkbox", id: "welcome-default" });
      const defaultRow = el("label", { class: "welcome-default", for: "welcome-default", hidden: true }, makeDefault, "Make Lima your default browser");
      bridge.browser("welcomeDefaultStatus", {}).then(isDefault => { defaultRow.hidden = !!isDefault; }).catch(() => {});
      // Today is opt-in: a page for the start of the day, from tomorrow.
      const showToday = el("input", { type: "checkbox", id: "welcome-today" });
      const todayRow = el("label", { class: "welcome-default", for: "welcome-today" }, showToday, "Show Today each morning");
      // Start Browsing finishes here; the tour then points at the real controls.
      const start = el("button", { type: "button", class: "primary welcome-next", onclick: async () => {
        start.disabled = true;
        try { await bridge.browser("finishWelcome", { makeDefault: makeDefault.checked, showToday: showToday.checked }); }
        catch (error) { status.textContent = errorText(error); start.disabled = false; }
      } }, "Start Browsing");
      const chooser = importChooser({ onImported: result => { if (result.added) imported = true; } });
      chooser.addEventListener("import-undone", () => { imported = false; });
      return el("section", { class: "welcome-screen welcome-import" },
        heading("Bring your bookmarks"),
        lede("Each browser’s bookmarks go into a folder of their own. Nothing changes in the other browser. You can skip this."),
        chooser,
        actions(back(), el("span", { class: "spacer" }), el("div", { class: "welcome-choices" }, defaultRow, todayRow), start));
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
