/* Settings → Sync: pairing your Macs and what syncs, a switch for each of
 * the things that can (the Notebook through LimaNotebookSync; the Cookbook
 * and linked containers' live pages through LimaSync and RecordSync.swift;
 * those containers' sign-ins and saved passwords through LimaSignInSync, off
 * until you confirm with Touch ID; nothing else syncs), what
 * each container is linked with (changed in the Sync window, LimaSyncMap),
 * tabs in use on your other Macs (LimaTabHandoff), and Turn Off Sync.
 * Through Lima's relay, sealed.
 * Settings → Data → Free Up Space: freeing up space automatically, and Free Up Space Now
 * (LimaAutoCleanup, AutoCleanup.swift). */
import { bridge, call, el, errorText } from "./lib.js";
import { kindCoverage, kindIsOn, macSummary, PRIVATE_KINDS, SYNC_KINDS, syncStatusText } from "./sync-kinds.sys.mjs";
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
  const shareRow = el("div", { class: "row sync-share-confirm", hidden: true, role: "alert" });
  const containers = el("div", { class: "sync-containers", role: "group", "aria-label": "What your containers are linked with" });
  const macs = el("ul", { class: "list sync-macs", "aria-label": "Your Macs", hidden: true });
  const macsHeading = el("h3", { class: "sync-heading", text: "Your Macs", hidden: true });
  const openSync = el("button", { type: "button", class: "primary sync-open-map" }, "Open Sync…");
  const liveTabs = el("input", { type: "checkbox", class: "sync-live-tabs", "aria-describedby": "sync-live-detail" });
  let state = null;

  const showCode = code => {
    codeRow.hidden = !code;
    if (!code) return;
    codeRow.replaceChildren(el("span", { class: "muted", text: "Code for your other Macs: " }), el("code", { text: code }),
      el("button", { type: "button", class: "ghost", onclick: () => navigator.clipboard.writeText(code).then(() => { status.textContent = "Code copied."; }) }, "Copy"),
      el("small", { class: "muted sync-phone", text: "Lima on iPhone pairs with the same code, in Settings → Sync." }));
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
      const summary = records.paired ? await bridge.browser("syncSummary", {}).catch(() => null) : null;
      const computers = summary?.computers ?? [];
      kinds.replaceChildren(...SYNC_KINDS.map(kind => {
        const on = kind.id === "notebook" ? !!notebook.enabled : kindIsOn(records.kinds, kind.id);
        // A Notebook synced before it moved here (from Data & Backup) can still be turned off.
        const input = el("input", { type: "checkbox", checked: on, disabled: !records.paired && !(kind.id === "notebook" && on), "data-kind": kind.id, onchange: () => setKind(kind.id, input) });
        // Which of your other Macs have it on: each Mac chooses for itself.
        const coverage = kindCoverage(kind.id, computers.map(mac => mac.me ? { ...mac, kinds: on ? [kind.id] : [] } : mac));
        return el("label", { class: "row appearance-checkbox setting-check sync-kind" }, input,
          el("span", {}, el("strong", { text: kind.title }), el("small", { class: "muted", text: kind.detail }),
            coverage ? el("small", { class: "muted sync-coverage", "data-kind": kind.id, text: coverage }) : ""));
      }));
      paintMacs(computers);
      await paintContainers(records, summary);
    } catch (error) {
      status.textContent = errorText(error);
    }
  }

  /** Every Mac in this sync: what it syncs, its Lima, when it last changed something. */
  function paintMacs(computers) {
    macsHeading.hidden = computers.length < 2;
    macs.hidden = computers.length < 2;
    macs.replaceChildren(...computers.map(mac => {
      const words = macSummary(mac, mac);
      return el("li", { class: "row sync-mac", "data-me": mac.me ? "true" : "false" },
        el("span", {}, el("strong", { text: words.name }), el("small", { class: "muted", text: words.detail })),
        el("small", { class: "muted sync-mac-state", text: words.state }));
    }));
  }

  /** What each container here is linked with; changed in the Sync window. */
  async function paintContainers(records, known = null) {
    const [{ liveTabs: live }, summary] = await Promise.all([bridge.browser("syncContainers", { action: "list" }),
      known ?? (records.paired ? bridge.browser("syncSummary", {}) : { items: [] })]);
    liveTabs.checked = !!live;
    liveTabs.disabled = !records.paired;
    if (!records.paired) { containers.replaceChildren(); return; }
    containers.replaceChildren(el("ul", { class: "list sync-summary" }, ...summary.items.map(item => el("li", { class: "row" },
      el("strong", { text: item.name }), el("small", { class: "muted", text: `Container: ${item.text}` })))));
  }

  /** Sharing sign-ins or passwords: what it means first, then Touch ID or
   * the Mac's password in Lima's unlock card. Off needs neither. */
  function askToShare(id, input) {
    const kind = SYNC_KINDS.find(item => item.id === id);
    input.checked = false;
    shareRow.hidden = false;
    const share = el("button", { type: "button", class: "primary sync-confirm-share", onclick: async () => {
      share.disabled = true;
      try {
        await bridge.browser("syncShare", { kind: id, on: true });
        shareRow.hidden = true;
        await paint();
      } catch (error) { status.textContent = errorText(error); } finally { share.disabled = false; }
    } }, kind.confirm);
    shareRow.replaceChildren(el("span", { class: "muted", text: kind.ask }), share,
      el("button", { type: "button", class: "ghost", onclick: () => { shareRow.hidden = true; } }, "Cancel"));
    share.focus();
  }

  async function setKind(kind, input) {
    if (PRIVATE_KINDS.includes(kind) && input.checked) return askToShare(kind, input);
    shareRow.hidden = true;
    try {
      if (kind === "notebook") {
        await bridge.browser("noteHistory", { action: input.checked ? "enable" : "disable", code: "" });
      } else if (PRIVATE_KINDS.includes(kind)) {
        await bridge.browser("syncShare", { kind, on: false });
      } else {
        await call("sync.setKind", { kind, on: input.checked });
        // Either way, so your other Macs' lists show what this Mac syncs now.
        await bridge.browser("syncNow", {});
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
    el("p", { class: "muted", text: "Through Lima's sync server, sealed on your Mac with a code only your Macs know: the server sees only encrypted data. Your Notebook, your Cookbook and the live pages in containers you link sync, and those containers' sign-ins and saved passwords if you turn them on. Nothing else does: your settings, learned habits, container setup, site data and main sidebar stay on each Mac." }),
    status, codeRow, pairRow,
    el("div", { class: "row" }, openSync, el("small", { class: "muted", text: "Set up sync step by step, and link a container here to a container on another Mac." })),
    macsHeading, macs,
    el("h3", { class: "sync-heading", text: "What syncs" }),
    el("p", { class: "muted", text: "Each Mac chooses for itself: what you switch off here stops syncing to and from this Mac, and stays as it is on your other Macs." }),
    kinds, shareRow,
    el("h3", { class: "sync-heading", text: "Containers" }),
    el("p", { class: "muted", text: "A container stays on this Mac until you link it to a container on another Mac in the Sync window; then its folders and tabs sync, nested and in order. The vault never syncs." }),
    containers,
    el("label", { class: "row appearance-checkbox setting-check" }, liveTabs, el("span", {}, el("strong", { text: "Show tabs in use on your other Macs" }),
      el("small", { id: "sync-live-detail", class: "muted", text: "A tab open in front on another Mac shows a small lock here. Open it to follow that Mac live, scrolling and typing included (never passwords or card numbers); click or type in it to take it over. Your Macs see which pages are open, sealed." }))),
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
