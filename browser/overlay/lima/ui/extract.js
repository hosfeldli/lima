/* Visual Text Extraction: a capture read on this Mac and shaped as text, a
 * table, links, QR codes, numbers, code or a document. Everything is
 * editable, and nothing leaves the Mac. */
import { bar, bridge, call, el, errorText, setPage } from "./lib.js";
import { resultView } from "./components.js";

/** A screenshot or page capture, ready to mark up, copy or save. It lives
 * only in the runtime's memory until you save it. */
export async function renderCapture(app, id) {
  setPage("Screenshot", "studio");
  app.replaceChildren(bar("Screenshot"));
  try {
    const record = await call("capture.get", { id });
    app.append(resultView({ type: "image", png: record.pngBase64, width: record.width, height: record.height, id: record.id }));
  } catch (error) {
    app.append(el("p", { class: "error", text: errorText(error) }));
  }
}

export async function renderExtract(app, id) {
  setPage("Extracted text", "studio");
  const status = el("span", { class: "muted", role: "status", text: "Reading…" });
  app.replaceChildren(bar("Extracted text", status));
  let result;
  try { result = await call("capture.extract", { id }); }
  catch (error) { app.replaceChildren(bar("Extracted text"), el("p", { class: "error", text: errorText(error) })); return; }
  const modes = [["text", "Text"], ["document", "Document"], ["table", "Table"], ["urls", "Links"], ["qr", "QR codes"], ["numbers", "Numbers"], ["code", "Code"]];
  let mode = result.table.length > 2 ? "table" : result.qr.length ? "qr" : "text";
  const tabs = el("div", { class: "segmented extract-modes", role: "tablist", "aria-label": "Extract as" });
  const body = el("div", { class: "extract-body" });
  const uncertain = result.uncertain.length ? el("p", { class: "extract-uncertain" }, el("strong", { text: "Check these: " }), result.uncertain.slice(0, 12).join(" · ")) : null;
  let editor = null;
  const current = () => {
    if (mode === "table") return [...body.querySelectorAll("tr")].map(tr => [...tr.cells].map(td => td.textContent.trim()));
    return editor?.value ?? "";
  };
  const asText = () => mode === "table" ? current().map(row => row.join("\t")).join("\n") : String(current());
  const textArea = value => { editor = el("textarea", { class: `extract-text${mode === "code" ? " mono" : ""}`, spellcheck: mode === "code" ? "false" : "true", "aria-label": "Extracted text" }); editor.value = value; return editor; };
  function paint() {
    for (const tab of tabs.children) tab.setAttribute("aria-selected", String(tab.dataset.mode === mode));
    editor = null;
    if (mode === "table") {
      body.replaceChildren(result.table.length
        ? el("table", { class: "extract-table", contenteditable: "true" }, result.table.map((row, index) => el("tr", {}, row.map(cell => el(index ? "td" : "th", { text: cell })))))
        : el("p", { class: "muted", text: "No table found. The text tab has everything Lima read." }));
    } else if (mode === "urls" || mode === "qr") {
      const items = mode === "urls" ? result.urls : result.qr;
      body.replaceChildren(items.length ? el("ul", { class: "extract-list" }, items.map(item => el("li", {},
        el("code", { text: item }),
        el("button", { class: "ghost", onclick: () => bridge.copy(item) }, "Copy"),
        /^https?:/i.test(item) ? el("button", { class: "ghost", onclick: () => bridge.openTab(item) }, "Open") : null)))
        : el("p", { class: "muted", text: mode === "qr" ? "No QR code found." : "No web addresses found." }));
      if (mode === "qr" && items.length) body.append(el("p", { class: "muted", text: "QR codes are decoded, never opened for you." }));
    } else if (mode === "numbers") {
      body.replaceChildren(textArea(result.numbers.join("\n")));
    } else {
      body.replaceChildren(textArea(mode === "document" ? result.document : mode === "code" ? result.code : result.text));
      if (mode === "code" && result.language) body.prepend(el("p", { class: "muted", text: `Looks like ${result.language}.` }));
    }
  }
  for (const [id, label] of modes) tabs.append(el("button", { role: "tab", "data-mode": id, onclick: () => { mode = id; paint(); } }, label));
  const saveNote = async () => {
    const value = asText();
    const markdown = mode === "table" ? (() => { const rows = current(); return rows.length ? [`| ${rows[0].join(" | ")} |`, `|${" --- |".repeat(rows[0].length)}`, ...rows.slice(1).map(row => `| ${row.join(" | ")} |`)].join("\n") : ""; })()
      : mode === "code" ? `\`\`\`${(result.language ?? "").toLowerCase()}\n${value}\n\`\`\`` : value;
    const note = await call("notes.create", { title: (result.text.split("\n")[0] || "Extracted text").slice(0, 60), markdown });
    bridge.openTab(`about:lima?note=${encodeURIComponent(note.id)}`);
  };
  const exportCSV = () => {
    const rows = mode === "table" ? current() : result.table;
    if (!rows.length) { status.textContent = "There's no table to export."; return; }
    const csv = rows.map(row => row.map(cell => /[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell).join(",")).join("\n");
    const link = el("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })), download: "Extracted table.csv" });
    document.body.append(link); link.click(); link.remove();
  };
  status.textContent = `${result.lines.length} line${result.lines.length === 1 ? "" : "s"} read on this Mac`;
  app.replaceChildren(
    bar("Extracted text", tabs, status,
      el("button", { onclick: () => { bridge.copy(asText()); status.textContent = "Copied"; } }, "Copy"),
      el("button", { onclick: saveNote }, "Save to Notebook"),
      el("button", { onclick: exportCSV }, "Export table"),
      el("button", { onclick: () => bridge.browser("searchText", { text: asText().slice(0, 300) }).catch(() => {}) }, "Search")),
    el("main", { class: "page extract-page" }, uncertain, body));
  paint();
}
