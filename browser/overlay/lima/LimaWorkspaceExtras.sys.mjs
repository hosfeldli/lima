/* Rows under a top-level workspace's name, above its tabs:
 *
 *   agents at work   while the rows that would show them are closed
 *   Last viewed      the page you were last on, when no row shows it
 *   Notes            the Notebook, showing this workspace's notes
 *   Project files    the file explorer, in its own tab
 *
 * They sit beside Zen's tab list, not in it: Zen measures only that list to
 * open and close a folder. Nothing here opens or closes a folder. */
const HTML = "http://www.w3.org/1999/xhtml";
const panels = new WeakMap();

function make(doc, tag, className, text) {
  const node = doc.createElementNS(HTML, tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function row(doc, className, title, run) {
  const button = make(doc, "button", `lima-extra-row ${className}`);
  button.type = "button";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.addEventListener("click", run);
  return button;
}

/** `agents`: [{ id, name, status, statusText, detail, depth, source, open }],
 * parents before children. `source` is "chat" (listed under its chat too) or
 * "folder" (has its own folder in Agents). `last`: { url, title, open }. */
export function paintWorkspaceExtras(win, folder, { agents, last, notes, openNotes, openFiles }) {
  const label = folder.querySelector(":scope > .tab-group-label-container");
  if (!label) return;
  const signature = JSON.stringify([agents.map(({ open, ...agent }) => agent), last && [last.url, last.title], notes]);
  let state = panels.get(folder);
  if (!state) {
    const panel = make(win.document, "div", "lima-workspace-extras");
    // Zen would read these as clicks on the folder.
    for (const type of ["mousedown", "mouseup", "click", "dblclick"]) panel.addEventListener(type, event => event.stopPropagation());
    state = { panel, signature: "" };
    panels.set(folder, state);
  }
  if (label.nextElementSibling !== state.panel) label.after(state.panel);
  if (signature === state.signature) return;
  state.signature = signature;
  const doc = win.document;
  // A repaint mustn't lose your place on the keyboard.
  const focused = state.panel.contains(doc.activeElement) ? doc.activeElement.dataset.key : null;
  const nodes = agents.map(agent => {
    const title = [agent.name, agent.statusText, agent.detail].filter(Boolean).join(" · ");
    const node = row(doc, "lima-extra-agent", title, agent.open);
    node.dataset.key = `agent:${agent.id}`;
    node.dataset.status = agent.status;
    node.dataset.source = agent.source;
    node.style.setProperty("--lima-extra-depth", Math.min(agent.depth, 4));
    const dot = make(doc, "i", "lima-agent-dot");
    dot.setAttribute("aria-hidden", "true");
    node.append(dot, make(doc, "strong", "", agent.name), make(doc, "span", "", agent.statusText));
    return node;
  });
  if (last) {
    let host = "";
    try { host = new URL(last.url).hostname.replace(/^www\./, ""); } catch {}
    const node = row(doc, "lima-extra-last", `Last viewed: ${last.title || last.url}`, last.open);
    node.dataset.key = "last";
    const icon = make(doc, "img");
    icon.alt = "";
    // Only from Lima's saved icons: nothing is downloaded.
    icon.src = `page-icon:${last.url}`;
    const text = make(doc, "span", "lima-extra-text");
    text.append(make(doc, "small", "", "Last viewed"), make(doc, "strong", "", last.title || host || last.url));
    node.append(icon, text, make(doc, "span", "", host));
    nodes.push(node);
  }
  if (notes) {
    const node = row(doc, "lima-extra-notes", `Notes: ${notes}`, openNotes);
    node.dataset.key = "notes";
    const glyph = make(doc, "i", "lima-extra-glyph");
    glyph.setAttribute("aria-hidden", "true");
    node.append(glyph, make(doc, "strong", "", "Notes"), make(doc, "span", "", String(notes)));
    nodes.push(node);
  }
  const files = row(doc, "lima-extra-files", "Project files", openFiles);
  files.dataset.key = "files";
  const folderGlyph = make(doc, "i", "lima-extra-glyph");
  folderGlyph.setAttribute("aria-hidden", "true");
  files.append(folderGlyph, make(doc, "strong", "", "Project files"));
  nodes.push(files);
  state.panel.replaceChildren(...nodes);
  state.panel.hidden = !nodes.length;
  if (focused) nodes.find(node => node.dataset.key === focused)?.focus();
}
