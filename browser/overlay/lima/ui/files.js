/* A project's files, in their own tab. Names and contents only ever become
 * text, never markup, so nothing in a project can act in this page. */
import { bar, bridge, call, debounce, el, errorText, icon, onEvent, prefs, relativeTime, setPage } from "./lib.js";
import { breadcrumbs, changeFor, createHistory, deletedIn, diffLines, fileSize, joinPath, nameOf, parentOf } from "./project-files.sys.mjs";

/** +12 −3, from Git. Nothing for a file that isn't text. */
function counts({ added, removed }) {
  if (added === null || removed === null) return null;
  return el("span", { class: "file-counts" }, el("span", { class: "added", text: `+${added}` }), " ", el("span", { class: "removed", text: `−${removed}` }));
}

function diffView(diff) {
  return el("pre", { class: "file-diff", tabindex: "0", "aria-label": "Changes" },
    diffLines(diff.text).map(line => el("span", { "data-kind": line.kind, text: `${line.text}\n` })));
}

export async function renderFiles(app, id, startPath = null) {
  setPage("Project Files", "folder");
  let workspace = null;
  let worktree = null;
  let git = { files: [], agent: [], branch: null };
  let grid = prefs.get("files.view", "list") === "grid";
  let redraws = 0;
  const history = createHistory({ path: "", view: "folder" });
  // The runtime checks the path, like any other.
  if (startPath) history.go({ path: startPath, view: "diff" });
  const params = extra => ({ id, ...(worktree ? { worktree } : {}), ...extra });

  const status = el("p", { class: "muted files-status", role: "status" });
  const crumbs = el("nav", { class: "files-crumbs", "aria-label": "Folder" });
  const body = el("div", { class: "files-body" });
  const back = el("button", { class: "ghost", "aria-label": "Back", title: "Back", onclick: () => { history.back(); draw(); } }, "‹");
  const forward = el("button", { class: "ghost", "aria-label": "Forward", title: "Forward", onclick: () => { history.forward(); draw(); } }, "›");
  const search = el("input", { type: "search", placeholder: "Search files", "aria-label": "Search files" });
  const inside = el("input", { type: "checkbox", onchange: () => find() });
  const view = el("button", { class: "ghost", onclick: () => {
    grid = !grid;
    prefs.set("files.view", grid ? "grid" : "list");
    draw();
  } });
  const trees = el("select", { "aria-label": "Worktree", hidden: true, onchange: () => {
    worktree = trees.value || null;
    history.go({ path: "", view: "folder" });
    refresh();
  } });
  const branch = el("span", { class: "badge", hidden: true });
  const tools = el("div", { class: "files-tools" },
    back, forward, crumbs, el("span", { class: "spacer" }), branch, trees, view);
  app.replaceChildren(
    bar("Project Files", search, el("label", { class: "row appearance-checkbox" }, inside, "Search inside files"),
      el("button", { onclick: () => create(false) }, "New File"), el("button", { onclick: () => create(true) }, "New Folder")),
    el("div", { class: "page files-page" }, tools, status, body));

  const go = place => { history.go(place); draw(); };
  const say = text => { status.textContent = text; };
  /** Runs a change, says what went wrong, and shows what's there now. */
  async function change(run, done = "") {
    try { await run(); say(done); } catch (error) { say(errorText(error)); }
    await refresh();
  }

  function folderHere() {
    const { path, view: shown } = history.current;
    return shown === "folder" ? path : shown === "search" ? "" : parentOf(path);
  }

  function create(folder) {
    const name = prompt(folder ? "Folder name" : "File name")?.trim();
    if (name) change(() => call("project.make", params({ path: joinPath(folderHere(), name), folder })));
  }

  function rename(entry) {
    const name = prompt("New name", entry.name)?.trim();
    if (name && name !== entry.name) change(() => call("project.move", params({ path: entry.path, to: joinPath(parentOf(entry.path), name) })));
  }

  function move(entry) {
    const folder = prompt("Move to which folder in this project? Leave empty for the project folder.", parentOf(entry.path));
    if (folder === null) return;
    const to = joinPath(folder.trim().replace(/^\/+|\/+$/g, ""), entry.name);
    if (to !== entry.path) change(() => call("project.move", params({ path: entry.path, to })), "Moved.");
  }

  /** Adds the path to the chat's unsent message. Nothing is sent. */
  async function ask(path) {
    if (!workspace?.conversationID) return;
    const full = worktree ? `${worktree}/${path}` : path;
    // Saved before the chat opens, so it's there to find.
    try { await call("pages.setPref", { key: `insert.${workspace.conversationID}`, value: full }); }
    catch (error) { say(errorText(error)); return; }
    bridge.openTab(`about:lima?chat=${encodeURIComponent(workspace.conversationID)}`);
  }

  const action = (label, run) => el("button", { class: "ghost", onclick: event => { event.stopPropagation(); run(); } }, label);
  function actions(entry) {
    if (entry.kind === "deleted") return [];
    const link = entry.kind === "link";
    return [
      workspace?.conversationID && !link ? action("Ask in Chat", () => ask(entry.path)) : null,
      link ? null : action("Show in Finder", () => change(() => call("project.open", params({ path: entry.path, reveal: true })))),
      action("Rename", () => rename(entry)),
      action("Move", () => move(entry)),
      link ? null : action("Duplicate", () => change(() => call("project.duplicate", params({ path: entry.path })))),
      action("Move to Trash", () => {
        if (confirm(`Move “${entry.name}” to the Trash?`)) change(() => call("project.trash", params({ path: entry.path })), "Moved to the Trash.");
      }),
    ];
  }

  function open(entry) {
    if (entry.kind === "folder") go({ path: entry.path, view: "folder" });
    else if (entry.kind === "deleted") go({ path: entry.path, view: "diff" });
    else if (entry.kind === "file") go({ path: entry.path, view: "file" });
  }

  function row(entry, detail) {
    const changed = changeFor(entry, git.files);
    const byAgent = git.agent.includes(entry.path);
    const more = el("details", { class: "file-more", onclick: event => event.stopPropagation() },
      el("summary", { "aria-label": `Actions for ${entry.name}` }, icon("more")), el("div", { class: "file-actions" }, actions(entry)));
    return el("li", { class: "file-row", "data-path": entry.path, "data-kind": entry.kind,
      draggable: entry.kind === "deleted" ? null : "true", ondragstart: event => event.dataTransfer.setData("text/plain", entry.path) },
      el("button", { class: "file-open", disabled: entry.kind === "link", title: entry.kind === "link" ? "Links aren’t opened: they can lead outside the project." : entry.path,
        onclick: () => open(entry) },
        icon(entry.kind === "folder" ? "folder" : entry.kind === "link" ? "link" : "file"),
        el("span", { class: "grow" }, el("strong", { text: entry.name }), detail ? el("small", { class: "muted", text: detail }) : null)),
      changed ? el("span", { class: "badge", "data-change": changed.state, text: changed.label }) : null,
      byAgent ? el("span", { class: "badge", title: "An agent’s recorded edit changed this file", text: "Agent" }) : null,
      entry.kind === "file" ? el("span", { class: "muted file-size", text: fileSize(entry.size) }) : null,
      entry.modified ? el("span", { class: "muted file-time", text: relativeTime(entry.modified) }) : null,
      entry.kind === "deleted" ? null : more);
  }

  async function drawFolder(path) {
    const listing = await call("project.list", params({ path }));
    const entries = [...listing.entries, ...deletedIn(path, git.files)];
    return [entries.length ? el("ul", { class: grid ? "file-list file-grid" : "file-list" }, entries.map(entry => row(entry)))
      : el("p", { class: "muted", text: "This folder is empty." }),
      listing.truncated ? el("p", { class: "muted", text: "Only the first 2,000 items are shown." }) : null];
  }

  async function drawFile(path) {
    const changed = git.files.find(change => change.path === path);
    const file = await call("project.read", params({ path }));
    const toolbar = el("div", { class: "row" },
      el("button", { onclick: () => change(() => call("project.open", params({ path }))) }, "Open"),
      changed ? el("button", { onclick: () => go({ path, view: "diff" }) }, "Show changes") : null,
      actions({ path, name: nameOf(path), kind: "file" }));
    const shown = file.kind === "text" ? el("pre", { class: "file-text", tabindex: "0", "aria-label": nameOf(path), text: file.text })
      : file.kind === "image" ? el("img", { class: "file-image", alt: nameOf(path), src: `data:${file.type};base64,${file.data}` })
      : el("p", { class: "muted", text: file.kind === "large" ? "This image is too large to preview. Open it instead." : "There’s no preview for this kind of file. Open it instead." });
    return [toolbar, shown, file.truncated ? el("p", { class: "muted", text: "Only the first 512 KB is shown." }) : null];
  }

  async function drawDiff(path) {
    const diff = await call("project.diff", params({ path }));
    const deleted = git.files.some(change => change.path === path && change.state === "deleted");
    return [el("div", { class: "row" }, el("strong", { text: "Changes since the last commit" }), counts(diff), el("span", { class: "spacer" }),
      deleted ? null : el("button", { onclick: () => go({ path, view: "file" }) }, "Show file")),
      diff.text ? diffView(diff) : el("p", { class: "muted", text: "There are no changes." }),
      diff.truncated ? el("p", { class: "muted", text: "Only the first 256 KB is shown. The counts cover the whole file." }) : null];
  }

  async function drawSearch({ query, contents }) {
    const found = await call("project.search", params({ query, contents }));
    return [found.matches.length ? el("ul", { class: "file-list" }, found.matches.map(match =>
        row(match.entry, [parentOf(match.entry.path), match.line].filter(Boolean).join(" · "))))
      : el("p", { class: "muted", text: "Nothing matches." }),
      found.truncated ? el("p", { class: "muted", text: "There may be more matches. Try a more specific search." }) : null];
  }

  async function draw() {
    const turn = ++redraws;
    const place = history.current;
    back.disabled = !history.canBack;
    forward.disabled = !history.canForward;
    view.textContent = grid ? "List" : "Grid";
    view.setAttribute("aria-label", `Show as a ${grid ? "list" : "grid"}`);
    const trail = breadcrumbs(place.view === "search" ? "" : place.path, workspace?.name ?? "Project");
    crumbs.replaceChildren(...trail.map(([label, path], index) => {
      const last = index === trail.length - 1 && place.view !== "search";
      return el("button", { class: "ghost", "aria-current": last ? "page" : null,
        onclick: () => go(last && place.view !== "folder" ? { path, view: "file" } : { path, view: "folder" }) }, label);
    }));
    try {
      const content = place.view === "folder" ? await drawFolder(place.path) : place.view === "file" ? await drawFile(place.path)
        : place.view === "diff" ? await drawDiff(place.path) : await drawSearch(place);
      // A newer click has already started drawing something else.
      if (turn === redraws) body.replaceChildren(...content.filter(Boolean));
    } catch (error) {
      if (turn === redraws) body.replaceChildren(el("p", { class: "error", text: errorText(error) }));
    }
  }

  /** Reads Git again, then redraws. Git being unavailable hides only badges. */
  async function refresh() {
    git = await call("project.changes", params()).catch(() => ({ files: [], agent: [], branch: null }));
    branch.hidden = !git.branch;
    branch.textContent = git.branch ?? "";
    if (git.filtered && !status.textContent) say("This project’s Git settings run programs on its files, so Lima doesn’t show Git changes here.");
    await draw();
  }

  const find = () => {
    const query = search.value.trim();
    if (query) go({ path: "", view: "search", query, contents: inside.checked });
    else if (history.current.view === "search") go({ path: "", view: "folder" });
  };
  search.addEventListener("input", debounce(find, 250));

  try {
    workspace = await call("workspace.get", { id });
  } catch (error) {
    body.replaceChildren(el("p", { class: "error", text: errorText(error) }));
    return;
  }
  setPage(`${workspace.name} files`, "folder");
  call("project.worktrees", { id }).then(found => {
    if (found.length < 2) return;
    // The project's own folder is the choice with no worktree.
    trees.replaceChildren(...found.map(tree => el("option", { value: tree.path, text: tree.branch ?? nameOf(tree.path) })));
    trees.value = found.find(tree => workspace.directory.endsWith(tree.path) || tree.path.endsWith(workspace.directory))?.path ?? found[0].path;
    trees.hidden = false;
  }).catch(() => {});
  const refreshSoon = debounce(refresh, 800);
  const off = onEvent(({ event, data }) => {
    // Its agents' turns change files. A half-read file isn't pulled away.
    if (event === "chat.updated" && data.workspaceID === id && history.current.view === "folder") refreshSoon();
  });
  const focused = () => { if (history.current.view === "folder") refreshSoon(); };
  window.addEventListener("focus", focused);
  window.addEventListener("pagehide", () => { off(); window.removeEventListener("focus", focused); }, { once: true });
  await refresh();
}
