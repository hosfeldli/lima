/* Settings → Privacy & Security → Extensions: every add-on, what it can
 * see and change in plain words, warnings first (LimaExtensionCheck). */
import { bridge, el, errorText } from "./lib.js";

const extensions = (action = "list", id = "") => bridge.browser("extensions", { action, id });

export function extensionSettings() {
  const list = el("div", { class: "extension-checks", id: "lima-extension-checks" });
  const status = el("p", { class: "muted", role: "status" });
  const paint = checks => {
    if (!checks.length) {
      list.replaceChildren(el("p", { class: "muted", text: "No extensions are installed." }));
      return;
    }
    list.replaceChildren(...checks.map(check => el("section", { class: `extension-check${check.warn ? " warn" : ""}`, "data-id": check.id, "data-level": check.level },
      el("h4", { text: check.headline }),
      el("ul", {}, ...check.sees.map(text => el("li", { text }))),
      check.level === "bundled" ? null : el("div", { class: "row" },
        el("button", { type: "button", class: "ghost", onclick: () => run(check.enabled ? "disable" : "enable", check.id, check.enabled ? `${check.name} is off.` : `${check.name} is on.`) },
          check.enabled ? "Turn Off" : "Turn On"),
        el("button", { type: "button", class: "ghost", onclick: () => run("remove", check.id, `${check.name} is removed.`) }, "Remove")))));
  };
  const run = async (action, id, done) => {
    status.textContent = "";
    try { paint(await extensions(action, id)); status.textContent = done; } catch (error) { status.textContent = errorText(error); }
  };
  extensions().then(paint).catch(error => { status.textContent = errorText(error); });
  return el("div", { class: "extension-settings" },
    el("p", { class: "muted", text: "What each extension can see and change. Lima warns when one can change Lima's own pages or read every website." }),
    list, status);
}
