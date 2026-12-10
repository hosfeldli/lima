/* Settings → Sync: pairing your Macs and what syncs, a switch per kind
 * (LimaSync, RecordSync.swift; the Notebook through LimaNotebookSync).
 * Settings → Data → Storage cleanup: automatic cleanup and Clean Up Now
 * (LimaAutoCleanup, AutoCleanup.swift). */
import { bridge, call, el, errorText } from "./lib.js";
import { SYNC_KINDS, syncStatusText } from "./sync-kinds.sys.mjs";
import { storageBytesLabel, storageCleanupLines, storageCleanupSummary } from "./auto-cleanup.sys.mjs";

export function syncSettings() {
  const status = el("p", { class: "muted sync-status", role: "status" });
  const codeRow = el("div", { class: "notebook-sync-code sync-code", hidden: true });
  const join = el("input", { type: "text", placeholder: "Code from your other Mac", "aria-label": "Sync code from your other Mac", autocomplete: "off", spellcheck: "false" });
  const pairButton = el("button", { type: "button", class: "primary sync-pair" }, "Turn On Sync");
  const joinButton = el("button", { type: "button", class: "sync-join" }, "Join");
  const pairRow = el("div", { class: "row sync-pair-row" }, pairButton, join, joinButton);
  const syncNow = el("button", { type: "button", class: "ghost sync-now", hidden: true }, "Sync Now");
  const kinds = el("div", { class: "sync-kinds", role: "group", "aria-label": "What syncs" });
  let state = null;

  const showCode = code => {
    codeRow.hidden = !code;
    if (!code) return;
    codeRow.replaceChildren(el("span", { class: "muted", text: "Code for your other Macs: " }), el("code", { text: code }),
      el("button", { type: "button", class: "ghost", onclick: () => navigator.clipboard.writeText(code).then(() => { status.textContent = "Code copied."; }) }, "Copy"));
  };

  async function paint() {
    try {
      const [records, notebook] = await Promise.all([call("sync.status"), call("notes.sync.status").catch(() => ({}))]);
      state = records;
      status.textContent = syncStatusText(records);
      showCode(records.paired ? records.code : null);
      pairRow.hidden = records.paired || !records.available;
      syncNow.hidden = !records.paired;
      kinds.replaceChildren(...SYNC_KINDS.map(kind => {
        const on = kind.id === "notebook" ? !!notebook.enabled : records.kinds?.[kind.id] !== false;
        const input = el("input", { type: "checkbox", checked: on, disabled: !records.paired, "data-kind": kind.id, onchange: () => setKind(kind.id, input) });
        return el("label", { class: "row appearance-checkbox setting-check sync-kind" }, input,
          el("span", {}, el("strong", { text: kind.title }), el("small", { class: "muted", text: kind.detail })));
      }));
    } catch (error) {
      status.textContent = errorText(error);
    }
  }

  async function setKind(kind, input) {
    try {
      if (kind === "notebook") {
        await bridge.browser("noteHistory", { action: input.checked ? "enable" : "disable", code: "" });
      } else {
        await call("sync.setKind", { kind, on: input.checked });
        if (input.checked) await bridge.browser("syncNow", {});
      }
      await paint();
    } catch (error) {
      input.checked = !input.checked;
      status.textContent = errorText(error);
    }
  }

  async function pair(code = "") {
    status.textContent = code ? "Joining…" : "Turning on…";
    try {
      await call("sync.pair", { code: code.trim() });
      join.value = "";
      const result = await bridge.browser("syncNow", {});
      await paint();
      if (result?.applied) status.textContent = `${status.textContent} ${result.applied} ${result.applied === 1 ? "change" : "changes"} from your other Macs.`;
    } catch (error) {
      status.textContent = errorText(error);
    }
  }

  pairButton.addEventListener("click", () => pair());
  joinButton.addEventListener("click", () => pair(join.value));
  syncNow.addEventListener("click", async () => {
    syncNow.disabled = true;
    status.textContent = "Syncing…";
    try {
      const result = await bridge.browser("syncNow", {});
      await paint();
      status.textContent = `${syncStatusText(state)} ${result?.applied ?? 0} received, ${result?.sent ?? 0} sent.`;
    } catch (error) { status.textContent = errorText(error); } finally { syncNow.disabled = false; }
  });
  paint();
  return [
    el("p", { class: "muted", text: "Through iCloud Drive, sealed with a code only your Macs know: Apple sees only encrypted data. Each record keeps the latest change; lists like Essentials merge. Cookies, site data, sign-ins and security settings never sync." }),
    status, codeRow, pairRow,
    el("h3", { class: "sync-heading", text: "What syncs" }), kinds,
    el("div", { class: "row" }, syncNow),
  ];
}

export function storageCleanupSettings() {
  const automatic = el("input", { type: "checkbox", checked: true, "aria-describedby": "cleanup-detail" });
  const summary = el("p", { class: "muted cleanup-summary", role: "status" });
  const lines = el("ul", { class: "list cleanup-lines", "aria-label": "What the last cleanup removed" });
  const now = el("button", { type: "button", class: "cleanup-now" }, "Clean Up Now");
  const show = (report, on) => {
    if (typeof on === "boolean") automatic.checked = on;
    summary.textContent = storageCleanupSummary(report);
    lines.replaceChildren(...storageCleanupLines(report).map(text => el("li", { text })));
  };
  bridge.browser("cleanupNow", { action: "status" }).then(({ automatic: on, report }) => show(report, on)).catch(error => { summary.textContent = errorText(error); });
  automatic.addEventListener("change", () => bridge.browser("cleanupNow", { action: "automatic", on: automatic.checked }).catch(error => { summary.textContent = errorText(error); }));
  now.addEventListener("click", async () => {
    now.disabled = true;
    summary.textContent = "Cleaning up…";
    try {
      const report = await bridge.browser("cleanupNow", { action: "run" });
      show(report);
      summary.textContent = `Reclaimed ${storageBytesLabel(report.bytes)}. ${storageBytesLabel(report.total)} in all.`;
    } catch (error) { summary.textContent = errorText(error); } finally { now.disabled = false; }
  });
  return [
    el("label", { class: "row appearance-checkbox setting-check" }, automatic, el("span", {}, el("strong", { text: "Clean up automatically" }),
      el("small", { id: "cleanup-detail", class: "muted", text: "Once a day, while you're away from your Mac: expired Browsing Rewind pages, unused thumbnails and files, and leftovers in Lima's caches. Never tabs, notes, bookmarks, history, sign-ins or backups." }))),
    summary, lines, el("div", { class: "row" }, now),
  ];
}
