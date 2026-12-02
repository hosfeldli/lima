import { bridge, el, errorText, setPage } from "./lib.js";

export function renderWelcome(app) {
  setPage("Welcome to Lima");
  const feedback = el("p", { class: "muted", role: "status" });
  const importButton = el("button", { type: "button", class: "ghost", onclick: async () => {
    importButton.disabled = true;
    try {
      const { imported } = await bridge.browser("welcomeImport", {});
      feedback.textContent = imported ? "Import complete." : "";
    } catch (error) { feedback.textContent = errorText(error); }
    finally { importButton.disabled = false; }
  } }, "Import browser data…");
  const start = el("button", { type: "button", class: "primary", onclick: async () => {
    start.disabled = true;
    try { await bridge.browser("finishWelcome", {}); }
    catch (error) { feedback.textContent = errorText(error); start.disabled = false; }
  } }, "Start browsing");
  app.replaceChildren(el("main", { class: "page narrow" },
    el("section", { class: "welcome-copy" },
      el("h1", { text: "Welcome to Lima" }),
      el("p", { class: "muted", text: "Your browser, organized." }),
      el("div", { class: "row" }, start, importButton), feedback)));
}
