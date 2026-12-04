import { bridge, el, errorText, icon, setPage } from "./lib.js";

/* Import Bookmarks: the browsers Lima found on this Mac, each profile with
 * its bookmark count and one Import button. Used on its own page and as the
 * walkthrough's second step. Only bookmarks; passwords have their own path. */

const plural = (count, word) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

/** The chooser. `onImported(result)` runs after each import. */
export function importChooser({ onImported = () => {} } = {}) {
  const list = el("ul", { class: "import-list", "aria-busy": "true" },
    el("li", { class: "import-row import-loading" }, el("span", { class: "muted", text: "Looking for browsers on this Mac…" })));
  const outcome = el("div", { class: "import-outcome", role: "status", "aria-live": "polite" });
  const root = el("div", { class: "import-chooser" }, list, outcome);

  const showOutcome = (result, label) => {
    if (!result.added) {
      outcome.replaceChildren(el("p", { text: result.skipped
        ? `Everything from ${label} is already in your bookmarks.` : `${label} has no bookmarks to import.` }));
      return;
    }
    const undo = el("button", { type: "button", class: "import-undo", onclick: async () => {
      undo.disabled = true;
      try {
        await bridge.browser("importUndo", {});
        outcome.replaceChildren(el("p", { text: `Removed the bookmarks from ${label}.` }));
        root.dispatchEvent(new CustomEvent("import-undone"));
      } catch (error) { outcome.replaceChildren(el("p", { class: "error", text: errorText(error) })); }
    } }, icon("undo"), "Undo");
    outcome.replaceChildren(el("p", {},
      el("strong", { text: `${plural(result.added, "bookmark")} imported` }),
      el("span", { class: "muted", text: ` into “${result.folder}” in your bookmarks toolbar${result.skipped ? `. ${plural(result.skipped, "duplicate")} skipped` : ""}.` })),
    undo);
  };

  /** Before importing: how many are new, how many you have already, and where they go. */
  const confirmImport = async (browser, profile, label) => {
    let preview;
    try { preview = await bridge.browser("importPreview", { browser: browser.id, profile: profile.id }); }
    catch (error) { outcome.replaceChildren(el("p", { class: "error", text: errorText(error) })); return false; }
    if (!preview.add) {
      outcome.replaceChildren(el("p", { text: preview.skip ? `Everything from ${label} is already in your bookmarks.` : `${label} has no bookmarks to import.` }));
      return false;
    }
    return new Promise(resolve => {
      const go = el("button", { type: "button", class: "primary", onclick: () => { outcome.replaceChildren(); resolve(true); } }, `Import ${plural(preview.add, "Bookmark")}`);
      const cancel = el("button", { type: "button", class: "ghost", onclick: () => { outcome.replaceChildren(); resolve(false); } }, "Cancel");
      outcome.replaceChildren(el("div", { class: "import-preview" },
        el("p", {}, el("strong", { text: `${plural(preview.add, "new bookmark")} from ${label}` }),
          el("span", { class: "muted", text: ` ${preview.merges ? `join the “${preview.folder}” folder already` : `go into a new “${preview.folder}” folder`} in your bookmarks toolbar.` })),
        preview.skip ? el("p", { class: "muted", text: `${plural(preview.skip, "bookmark")} you already have ${preview.skip === 1 ? "is" : "are"} skipped. Nothing is replaced or removed.` })
          : el("p", { class: "muted", text: "Nothing you have is replaced or removed." }),
        el("div", { class: "row" }, go, cancel)));
      go.focus();
    });
  };

  const importButton = (browser, profile, label) => {
    const button = el("button", { type: "button", class: "import-go", onclick: async () => {
      if (!await confirmImport(browser, profile, label)) return;
      for (const other of list.querySelectorAll("button")) other.disabled = true;
      button.textContent = "Importing…";
      outcome.replaceChildren();
      try {
        const result = await bridge.browser("importBookmarks", { browser: browser.id, profile: profile.id });
        button.replaceChildren(icon("check"), "Imported");
        button.classList.add("done");
        showOutcome(result, label);
        onImported(result);
      } catch (error) {
        button.textContent = "Import";
        outcome.replaceChildren(el("p", { class: "error", text: errorText(error) }));
      } finally {
        for (const other of list.querySelectorAll("button:not(.done)")) other.disabled = false;
      }
    } }, "Import");
    if (!profile.count) button.disabled = true;
    return button;
  };

  const accessRow = browser => el("li", { class: "import-row import-access" },
    el("div", { class: "import-name" },
      el("strong", { text: browser.name }),
      el("span", { class: "muted", text: "macOS keeps Safari’s bookmarks private until you give Lima Full Disk Access. Turn Lima on there, then check again." })),
    el("div", { class: "import-actions" },
      el("button", { type: "button", class: "ghost", onclick: () => bridge.browser("importFullDiskAccess", {}).catch(() => {}) }, "Open Full Disk Access"),
      el("button", { type: "button", class: "ghost", onclick: load }, "Check Again")));

  const rows = browser => {
    if (browser.needsAccess && !browser.profiles.length) return [accessRow(browser)];
    const single = browser.profiles.length === 1;
    return browser.profiles.map((profile, index) => {
      const label = single || profile.name === "Bookmarks" ? browser.name : `${browser.name} (${profile.name})`;
      return el("li", { class: "import-row", "data-browser": browser.id, "data-first": index === 0 || null },
        el("div", { class: "import-name" },
          el("strong", { text: single || index === 0 ? browser.name : "" }),
          !single || browser.id === "arc" ? el("span", { class: "import-profile", text: profile.name }) : null),
        el("span", { class: "import-count muted", text: profile.error ?? plural(profile.count, "bookmark") }),
        el("div", { class: "import-actions" }, importButton(browser, profile, label)));
    });
  };

  async function load() {
    list.setAttribute("aria-busy", "true");
    try {
      const browsers = await bridge.browser("importSources", {});
      list.replaceChildren(...(browsers.length ? browsers.flatMap(rows)
        : [el("li", { class: "import-row import-empty" }, el("span", { class: "muted", text: "Lima didn’t find another browser on this Mac." }))]));
    } catch (error) {
      list.replaceChildren(el("li", { class: "import-row" }, el("span", { class: "error", text: errorText(error) })));
    } finally { list.removeAttribute("aria-busy"); }
  }
  load();
  return root;
}

export function renderImport(app) {
  setPage("Import Bookmarks", "bookmark");
  app.replaceChildren(el("main", { class: "page narrow import-page" },
    el("h1", { text: "Import Bookmarks" }),
    el("p", { class: "import-lede muted", text: "Each import goes into its own folder in your bookmarks toolbar, with its folders kept. Lima only reads the other browser; nothing there changes." }),
    importChooser()));
}
