/* Settings → Sync: pairing your Macs and what syncs, a switch per kind
 * (LimaSync, RecordSync.swift; the Notebook through LimaNotebookSync), what
 * each container is linked with (changed in the Sync window, LimaSyncMap),
 * tabs in use on your other Macs (LimaTabHandoff), and Turn Off Sync.
 * Through Lima's relay, sealed.
 * Settings → Data → Free Up Space: freeing up space automatically, and Free Up Space Now
 * (LimaAutoCleanup, AutoCleanup.swift). */
import { bridge, call, el, errorText } from "./lib.js";
import { OFF_BY_DEFAULT, SYNC_KINDS, syncStatusText } from "./sync-kinds.sys.mjs";
import { storageBytesLabel, storageCleanupLines, storageCleanupSummary } from "./auto-cleanup.sys.mjs";

export function syncSettings() {
  const status = el("p", { class: "muted sync-status", role: "status" });
  const codeRow = el("div", { class: "notebook-sync-code sync-code", hidden: true });
  const join = el("input", { type: "text", placeholder: "Code from your other Mac", "aria-label": "Sync code from your other Mac", autocomplete: "off", spellcheck: "false" });
  const pairButton = el("button", { type: "button", class: "primary sync-pair" }, "Turn On Sync");
  const joinButton = el("button", { type: "button", class: "sync-join" }, "Join");
  const pairRow = el("div", { class: "row sync-pair-row" }, pairButton, join, joinButton);
  const syncNow = el("button", { type: "button", class: "ghost sync-now", hidden: true }, "Sync Now");
  const turnOff = el("button", { type: "button", class: "ghost sync-turn-off", hidden: true }, "Turn Off Sync…");
  const offRow = el("div", { class: "row sync-off-confirm", hidden: true, role: "alert" });
  const kinds = el("div", { class: "sync-kinds", role: "group", "aria-label": "What syncs" });
  const containers = el("div", { class: "sync-containers", role: "group", "aria-label": "What your containers are linked with" });
  const openSync = el("button", { type: "button", class: "primary sync-open-map" }, "Open Sync…");
  const confirmRow = el("div", { class: "row sync-confirm", hidden: true });
  const liveTabs = el("input", { type: "checkbox", class: "sync-live-tabs", "aria-describedby": "sync-live-detail" });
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
      turnOff.hidden = !records.paired;
      if (!records.paired) offRow.hidden = true;
      kinds.replaceChildren(...SYNC_KINDS.map(kind => {
        const on = kind.id === "notebook" ? !!notebook.enabled : records.kinds?.[kind.id] ?? !OFF_BY_DEFAULT.includes(kind.id);
        // A Notebook synced before it moved here (from Data & Backup) can still be turned off.
        const input = el("input", { type: "checkbox", checked: on, disabled: !records.paired && !(kind.id === "notebook" && on), "data-kind": kind.id, onchange: () => setKind(kind.id, input) });
        return el("label", { class: "row appearance-checkbox setting-check sync-kind" }, input,
          el("span", {}, el("strong", { text: kind.title }), el("small", { class: "muted", text: kind.detail })));
      }));
      await paintContainers(records);
    } catch (error) {
      status.textContent = errorText(error);
    }
  }

  /** What each container here is linked with; changed in the Sync window. */
  async function paintContainers(records) {
    const [{ liveTabs: live }, summary] = await Promise.all([bridge.browser("syncContainers", { action: "list" }), bridge.browser("syncSummary", {})]);
    liveTabs.checked = !!live;
    liveTabs.disabled = !records.paired;
    if (!records.paired) { containers.replaceChildren(); return; }
    containers.replaceChildren(el("ul", { class: "list sync-summary" }, ...summary.items.map(item => el("li", { class: "row" },
      el("strong", { text: item.name }), el("small", { class: "muted", text: `Container: ${item.text}` })))));
  }

  async function setKind(kind, input) {
    // Sign-ins are the most sensitive thing Lima moves: say so, and ask.
    if (kind === "cookies" && input.checked && !input.dataset.confirmed) {
      input.checked = false;
      confirmRow.hidden = false;
      confirmRow.replaceChildren(
        el("span", { class: "muted", text: "Your other Macs will be signed in wherever a linked container shares sign-ins, within seconds. Anyone with your sync code could be too. Sealed on your Mac; Lima's server can't read it." }),
        el("button", { type: "button", class: "primary sync-confirm-cookies", onclick: () => { confirmRow.hidden = true; input.dataset.confirmed = "1"; input.checked = true; setKind(kind, input); } }, "Share Sign-ins"),
        el("button", { type: "button", class: "ghost", onclick: () => { confirmRow.hidden = true; } }, "Cancel"));
      return;
    }
    delete input.dataset.confirmed;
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

  turnOff.addEventListener("click", () => {
    offRow.hidden = false;
    offRow.replaceChildren(
      el("span", { class: "muted", text: "This Mac stops syncing and its copy leaves Lima's server. Your tabs, folders, notes and recipes here stay as they are, and your other Macs keep theirs. To sync again, turn it on and enter a code." }),
      el("button", { type: "button", class: "primary sync-confirm-off", onclick: async () => {
        offRow.hidden = true;
        status.textContent = "Turning off…";
        try {
          await bridge.browser("syncTurnOff", {});
          await paint();
          status.textContent = "Sync is off on this Mac.";
        } catch (error) { status.textContent = errorText(error); }
      } }, "Turn Off Sync"),
      el("button", { type: "button", class: "ghost", onclick: () => { offRow.hidden = true; } }, "Cancel"));
  });
  liveTabs.addEventListener("change", () => bridge.browser("syncContainers", { action: "liveTabs", on: liveTabs.checked }).catch(error => { status.textContent = errorText(error); }));
  openSync.addEventListener("click", () => bridge.browser("openSync", {}).catch(error => { status.textContent = errorText(error); }));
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
    el("p", { class: "muted", text: "Through Lima's sync server, sealed on your Mac with a code only your Macs know: the server sees only encrypted data. Each record keeps the latest change; a linked container's tabs merge. Your main sidebar, site data, passwords and security settings never sync; sign-ins only from containers you choose." }),
    status, codeRow, pairRow,
    el("div", { class: "row" }, openSync, el("small", { class: "muted", text: "Set up sync step by step, and link a container here to a container on another Mac." })),
    el("h3", { class: "sync-heading", text: "What syncs" }), kinds, confirmRow,
    el("h3", { class: "sync-heading", text: "Containers" }),
    el("p", { class: "muted", text: "A container stays on this Mac until you link it to a container on another Mac in the Sync window; then its folders and tabs sync, nested and in order. The vault never syncs." }),
    containers,
    el("label", { class: "row appearance-checkbox setting-check" }, liveTabs, el("span", {}, el("strong", { text: "Show tabs in use on your other Macs" }),
      el("small", { id: "sync-live-detail", class: "muted", text: "A tab open in front on another Mac shows a small lock here; open it to Take Over where you left off. Your Macs see which pages are open, sealed." }))),
    el("div", { class: "row" }, syncNow, turnOff), offRow,
  ];
}

export function storageCleanupSettings() {
  const automatic = el("input", { type: "checkbox", checked: true, "aria-describedby": "cleanup-detail" });
  const summary = el("p", { class: "muted cleanup-summary", role: "status" });
  const lines = el("ul", { class: "list cleanup-lines", "aria-label": "What the last cleanup removed" });
  const now = el("button", { type: "button", class: "cleanup-now" }, "Free Up Space Now");
  const show = (report, on) => {
    if (typeof on === "boolean") automatic.checked = on;
    summary.textContent = storageCleanupSummary(report);
    lines.replaceChildren(...storageCleanupLines(report).map(text => el("li", { text })));
  };
  bridge.browser("cleanupNow", { action: "status" }).then(({ automatic: on, report }) => show(report, on)).catch(error => { summary.textContent = errorText(error); });
  automatic.addEventListener("change", () => bridge.browser("cleanupNow", { action: "automatic", on: automatic.checked }).catch(error => { summary.textContent = errorText(error); }));
  now.addEventListener("click", async () => {
    now.disabled = true;
    summary.textContent = "Freeing up space…";
    try {
      const report = await bridge.browser("cleanupNow", { action: "run" });
      show(report);
      summary.textContent = `Reclaimed ${storageBytesLabel(report.bytes)}. ${storageBytesLabel(report.total)} in all.`;
    } catch (error) { summary.textContent = errorText(error); } finally { now.disabled = false; }
  });
  return [
    el("label", { class: "row appearance-checkbox setting-check" }, automatic, el("span", {}, el("strong", { text: "Free up space automatically" }),
      el("small", { id: "cleanup-detail", class: "muted", text: "Once a day, while you're away from your Mac: expired Browsing Rewind pages, unused thumbnails and files, and leftovers in Lima's caches. Never tabs, notes, bookmarks, history, sign-ins or backups." }))),
    summary, lines, el("div", { class: "row" }, now),
  ];
}
