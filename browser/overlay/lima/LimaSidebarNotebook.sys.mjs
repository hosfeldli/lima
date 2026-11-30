/* One row for all your notes, above the tabs in every Space. */
import { LimaTabs, tabURL } from "resource://lima/LimaTabs.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const URL_NOTES = "about:lima?view=notes";

export const LimaSidebarNotebook = {
  install(win) {
    const doc = win.document;
    if (doc.getElementById("lima-notebook-row")) return;
    const row = doc.createElementNS(HTML, "button");
    row.id = "lima-notebook-row";
    row.type = "button";
    row.title = "Notebook: all your notes";
    const icon = doc.createElementNS(HTML, "span");
    icon.className = "lima-notebook-icon";
    icon.setAttribute("aria-hidden", "true");
    const label = doc.createElementNS(HTML, "span");
    label.className = "lima-notebook-label";
    label.textContent = "Notebook";
    row.append(icon, label);
    row.setAttribute("aria-label", "Notebook");
    row.addEventListener("click", () => LimaTabs.openOrFocus(win, URL_NOTES));
    const place = doc.getElementById("zen-sidebar-top-buttons");
    if (place) place.after(row);
    else win.gBrowser.tabContainer.before(row);
    const paint = () => {
      const url = tabURL(win.gBrowser.selectedTab) ?? "";
      if (url === URL_NOTES || url.startsWith("about:lima?note=")) row.setAttribute("aria-current", "page");
      else row.removeAttribute("aria-current");
    };
    const progress = { onLocationChange: (_progress, _request, _uri) => paint() };
    win.gBrowser.addProgressListener(progress);
    win.gBrowser.tabContainer.addEventListener("TabSelect", paint);
    win.addEventListener("unload", () => win.gBrowser?.removeProgressListener(progress), { once: true });
    paint();
  },
};
