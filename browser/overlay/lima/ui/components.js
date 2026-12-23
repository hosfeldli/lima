/* Prism components shared by every Lima surface. */
import { bridge, call, CATEGORY_HUES, el, errorText, icon, markdown, onEvent } from "./lib.js";
import { markupEditor } from "./markup.js";

let manifest = null;
/** The capability manifest — the single source for tiles and tools. */
export function capabilities() {
  manifest ??= call("capabilities.list").catch(() => []);
  return manifest;
}

export function aurora() {
  return el("div", { class: "aurora", "aria-hidden": "true" }, el("i"), el("i"), el("i"));
}

export function hueFor(category) {
  return CATEGORY_HUES[category] ?? 225;
}

export function tile(capability, onActivate) {
  return el("button", {
    class: "tile", "data-category": capability.category, title: capability.summary,
    onclick: () => onActivate(capability),
  }, el("span", { class: "chip" }, icon(capability.icon)), el("strong", { text: capability.title }), el("span", { text: capability.summary }));
}

export function empty(iconName, message, ...actions) {
  return el("div", { class: "empty" }, icon(iconName), el("p", { text: message }), actions.length ? el("div", { class: "row", style: { justifyContent: "center" } }, ...actions) : null);
}

export function skeleton(lines = 3) {
  return el("div", {}, Array.from({ length: lines }, (_, i) => el("div", { class: "skeleton", style: { width: `${90 - i * 15}%` } })));
}

/* One toast (LimaToast): a Lima page's notices show in the window's own
 * toast at the foot of the sidebar, over the bridge (`toast`), so a page's
 * Undo is in ⌘K's undo history like every other. The chrome calls back with
 * a `toast.action` event when you choose Undo or another action. Only when
 * there's no Lima window to show it in (or the bridge is missing) does the
 * page show its own small toast. `detail` is a second line; `actions` are
 * [label, run] pairs. */
const toastActions = new Map();
let toastEvents = null;
function heardToastAction({ event, data }) {
  if (event !== "toast.action") return;
  const run = toastActions.get(data?.id)?.get(data?.label);
  if (!run) return;
  toastActions.delete(data.id);
  Promise.resolve().then(run).catch(error => toast(errorText(error), "bad"));
}

export function toast(message, tone = "ok", iconName = tone === "bad" ? "warning" : "check", { undo = null, detail = "", actions = [] } = {}) {
  if (bridge?.browser) {
    const id = crypto.randomUUID();
    const runs = new Map([...undo ? [["Undo", undo]] : [], ...actions]);
    if (runs.size) toastActions.set(id, runs);
    toastEvents ??= onEvent(heardToastAction);
    bridge.browser("toast", { id, title: String(message), detail: String(detail ?? ""), tone: tone === "bad" ? "bad" : "ok",
      undo: !!undo, actions: actions.map(([label]) => label) }).then(shown => {
      if (shown) {
        // The chrome's Undo waits in ⌘K's history for a while; so does this.
        if (runs.size) setTimeout(() => toastActions.delete(id), 30 * 60_000);
        return;
      }
      toastActions.delete(id);
      pageToast(message, tone, iconName, { undo, detail, actions });
    }, () => {
      toastActions.delete(id);
      pageToast(message, tone, iconName, { undo, detail, actions });
    });
    return null;
  }
  return pageToast(message, tone, iconName, { undo, detail, actions });
}

let toastHost = null;
/** The fallback: a page's own toast, at its bottom left. */
function pageToast(message, tone = "ok", iconName = "check", { undo = null, detail = "", actions = [] } = {}) {
  toastHost ??= document.body.appendChild(el("div", { class: "toasts", role: "status" }));
  // Like LimaToast: a few words and, for a change you can take back, Undo in
  // the accent. It closes when you act on it, otherwise after 10 seconds.
  const node = el("div", { class: `toast ${tone}` }, icon(iconName), el("span", { text: detail ? `${message} · ${detail}` : message }),
    undo ? el("button", { type: "button", class: "toast-undo", onclick: () => { node.remove(); undo(); } }, "Undo") : null,
    ...actions.map(([label, run]) => el("button", { type: "button", class: "toast-undo", onclick: () => { node.remove(); run(); } }, label)));
  for (const old of [...toastHost.children].slice(0, -1)) old.remove();
  toastHost.append(node);
  setTimeout(() => node.remove(), undo || actions.length ? 10_000 : 3200);
  return node;
}

/** Runs a capability through the single runtime entry point. `open` results
 * navigate (same tab or new tab); everything else is returned for display.
 * Each invocation has its own execution ID, so a repeated request returns
 * the stored result instead of running the command again. */
export async function runCapability(id, input = "", { inPlace = false, executionId = crypto.randomUUID() } = {}) {
  const result = await call("capabilities.run", { id, input, executionId });
  if (result?.type === "open") {
    if (inPlace) bridge.replaceURL(result.url);
    else bridge.openTab(result.url);
    return null;
  }
  return result;
}

/** Renders every capability result shape identically everywhere. */
export function resultView(result) {
  const root = el("div", { class: "result" });
  if (!result) return root;
  switch (result.type) {
    case "text":
      root.append(el("pre", { text: result.text }), el("div", { class: "row" },
        el("button", { class: "primary", onclick: () => { bridge.copy(result.text); toast("Copied"); } }, icon("copy"), "Copy")));
      break;
    case "list":
      root.append(result.items.length ? el("ul", { class: "list" }, result.items.map(item => el("li", {
        class: "clickable",
        onclick: () => { if (/^https?:/.test(item.value)) bridge.openTab(item.value); else { bridge.copy(item.value); toast(`Copied ${item.title}`); } },
      }, el("strong", { text: item.title, style: { minWidth: "48px" } }), el("span", { class: "grow muted", text: item.subtitle }),
        /^https?:/.test(item.value) ? icon("external") : icon("copy"))))
        : empty("search", "No results"));
      break;
    case "markdown":
      root.append(markdown(result.markdown));
      break;
    case "notice":
      root.append(el("div", { class: `notice ${result.tone ?? "ok"}` }, icon(result.tone === "bad" ? "warning" : "check"), result.message));
      break;
    case "image": {
      // A screenshot: mark it up, copy it (the usual next step), save it,
      // keep it in a note, or read its text. Marks and redactions are drawn
      // into what's copied or saved.
      const status = el("span", { class: "muted", role: "status", text: `${result.width} × ${result.height}` });
      const editor = markupEditor(result.png);
      const copy = async () => {
        try { await bridge.browser("copyImage", { png: await editor.exportPNG() }); toast("Copied"); }
        catch (error) { status.textContent = errorText(error); }
      };
      const save = async () => {
        const bytes = Uint8Array.from(atob(await editor.exportPNG()), c => c.charCodeAt(0));
        const link = el("a", { href: URL.createObjectURL(new Blob([bytes], { type: "image/png" })),
          download: `Lima Screenshot ${new Date().toISOString().replace(/[:.]/g, "-")}.png` });
        document.body.append(link); link.click(); link.remove();
      };
      const toNote = async () => {
        try {
          const { id } = await call("notes.attachment.put", { data: await editor.exportPNG() });
          const note = await bridge.browser("createNote", { kind: "classic", title: `Screenshot ${new Date().toLocaleString()}`,
            markdown: `![Screenshot](lima-attachment:${id})` });
          bridge.openTab(`about:lima?note=${encodeURIComponent(note.id)}`);
        } catch (error) { status.textContent = errorText(error); }
      };
      root.append(editor.node,
        el("div", { class: "row", style: { marginTop: "12px" } },
          el("button", { class: "primary", onclick: copy }, icon("copy"), "Copy"),
          el("button", { onclick: save }, icon("download"), "Save PNG"),
          el("button", { onclick: toNote }, icon("note"), "Save to Notebook"),
          result.id ? el("button", { onclick: () => bridge.openTab(`about:lima?view=extract&capture=${encodeURIComponent(result.id)}`) }, icon("paragraph"), "Copy text…") : null,
          status));
      break;
    }
    case "devices": {
      const draw = items => root.replaceChildren(el("ul", { class: "list" }, items.map(d => el("li", {
        class: "clickable", "aria-selected": String(d.isDefault),
        onclick: async () => { draw(await call("audio.setOutput", { id: d.id })); toast(`Output: ${d.name}`); },
      }, el("span", { class: "dot", style: { color: d.isDefault ? "var(--lima-success)" : "var(--lima-muted)" } }), el("span", { class: "grow", text: d.name }), el("span", { class: "badge", text: d.transport })))));
      draw(result.items);
      break;
    }
    default:
      root.append(el("pre", { text: JSON.stringify(result, null, 2) }));
  }
  return root;
}

export function urlForAction(action) {
  const p = action.payload ?? {};
  const q = encodeURIComponent;
  switch (action.type) {
    case "openNote": return `about:lima?note=${q(p.id)}`;
    case "openReport": return `about:lima?view=context&report=${q(p.id)}`;
    case "openContext": return "about:lima?view=activity";
    case "runCapability": return `about:lima?run=${q(p.id)}`;
    default: return null;
  }
}

/** Live counter of capability runs from every surface, for headers. */
export function onCapabilityRun(fn) {
  return onEvent(message => { if (message.event === "capability.finished") fn(message.data); });
}
