/* Focus a workspace in the sidebar without moving any tabs or folders. */
import { registerSidebarAction, watchSidebarToggle } from "resource://lima/LimaSidebarActions.sys.mjs";
import { LimaTabs, tabURL } from "resource://lima/LimaTabs.sys.mjs";
import { LimaVisualActivity } from "resource://lima/LimaVisualActivity.sys.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const WORKSPACE = "zen-folder[lima-workspace]";
const ROW = "zen-folder[lima-workspace] > .tab-group-label-container";
const FOCUSED = "lima-focused-workspace";
const SUMMARY_DELAY_MS = 700;
const controllers = new WeakMap();

function installFocus(win, tabs) {
  const doc = win.document;
  const root = doc.documentElement;
  const crumb = doc.createElementNS(HTML, "nav");
  crumb.id = "lima-workspace-breadcrumb";
  crumb.setAttribute("aria-label", "Workspace focus");
  crumb.hidden = true;
  const back = doc.createElementNS(HTML, "button");
  back.type = "button";
  back.textContent = "All";
  back.setAttribute("aria-label", "Show all workspaces");
  back.title = "Show all workspaces";
  const current = doc.createElementNS(HTML, "span");
  current.setAttribute("aria-current", "location");
  crumb.append(back, current);

  let enabled = false;
  let focused = null;
  const labelOf = folder => folder.querySelector(":scope > .tab-group-label-container");
  const updateCrumb = () => { current.textContent = focused.label; current.title = focused.label; };
  const observer = new win.MutationObserver(() => {
    if (!tabs.contains(focused)) leave();
    else updateCrumb();
  });
  function leave(returnFocus = false) {
    if (!focused) return;
    observer.disconnect();
    const previous = focused;
    focused = null;
    previous.removeAttribute(FOCUSED);
    root.removeAttribute("lima-workspace-focus");
    crumb.hidden = true;
    if (returnFocus && tabs.contains(previous)) labelOf(previous)?.focus();
  }
  const enter = folder => {
    if (!enabled || !tabs.contains(folder)) return;
    if (focused === folder) { leave(true); return; }
    leave();
    focused = folder;
    for (let node = folder; node?.isZenFolder; node = node.group) node.collapsed = false;
    focused.setAttribute(FOCUSED, "");
    root.setAttribute("lima-workspace-focus", "");
    const host = doc.getElementById("zen-sidebar-top-buttons");
    if (host) host.after(crumb);
    else tabs.before(crumb);
    updateCrumb();
    crumb.hidden = false;
    observer.observe(tabs, { subtree: true, childList: true, attributes: true, attributeFilter: ["label"] });
  };
  back.addEventListener("click", () => leave(true));
  tabs.addEventListener("dblclick", event => {
    if (!enabled || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        event.target.closest?.("button, input, .tab-reset-button")) return;
    const row = event.target.closest?.(ROW);
    if (!row) return;
    event.preventDefault();
    event.stopPropagation();
    enter(row.parentElement);
  }, true);
  doc.addEventListener("keydown", event => {
    if (!focused || event.key !== "Escape" || event.defaultPrevented || !event.target ||
        (!tabs.contains(event.target) && !crumb.contains(event.target))) return;
    event.preventDefault();
    event.stopPropagation();
    leave(true);
  });
  tabs.addEventListener("TabSelect", event => { if (focused && !focused.contains(event.target)) leave(); });
  const spaceChanged = () => leave();
  win.gZenWorkspaces?.addChangeListeners?.(spaceChanged);
  win.addEventListener("unload", () => {
    observer.disconnect();
    win.gZenWorkspaces?.removeChangeListeners?.(spaceChanged);
  }, { once: true });
  watchSidebarToggle(win, "workspaceFocus", value => { enabled = value; if (!enabled) leave(); });
  return { enter, isEnabled: () => enabled, isFocused: folder => focused === folder };
}

function installSummaries(win, tabs) {
  const doc = win.document;
  const summary = doc.createElementNS(HTML, "div");
  summary.id = "lima-workspace-summary";
  summary.setAttribute("role", "group");
  summary.setAttribute("aria-label", "Workspace summary");
  summary.hidden = true;
  (doc.getElementById("browser") ?? doc.documentElement).append(summary);

  let enabled = false;
  let row = null;
  let timer = 0;
  const hideSoon = () => {
    if (timer) win.clearTimeout(timer);
    timer = win.setTimeout(hide, 240);
  };
  const hide = () => {
    if (timer) win.clearTimeout(timer);
    timer = 0;
    row = null;
    summary.hidden = true;
  };
  const show = () => {
    timer = 0;
    if (!row?.isConnected) { hide(); return; }
    const rect = row.getBoundingClientRect();
    if (!rect.width || !rect.height) { hide(); return; }
    const folder = row.parentElement;
    const activity = LimaVisualActivity.snapshot.workspaces[folder.getAttribute("lima-workspace")];
    const ownTabs = folder.tabs.filter(tab => !tab.hasAttribute("zen-empty-tab") && tab.closest(WORKSPACE) === folder).map(tabURL);
    const pages = ownTabs.filter(url => /^https?:/.test(url ?? "")).length;
    const notes = ownTabs.filter(url => /^about:lima\?note=/.test(url ?? "")).length;
    const helpers = [...folder.querySelectorAll("zen-folder[lima-agent]")];
    const agents = helpers.length + [folder, ...helpers].reduce((count, node) => count + Number(node.getAttribute("lima-provider-agent-count") || 0), 0);
    const stats = [[pages, "tab"], [notes, "note"], [agents, "agent"]]
      .map(([count, name]) => `${count} ${name}${count === 1 ? "" : "s"}`).join(" · ");
    summary.replaceChildren();
    for (const [tag, value] of [
      ["strong", folder.label], ["span", stats], ["span", activity?.label ?? "Ready"],
      ["span", activity?.detail], ["span", activity?.lastResult], ["span", folder.limaNextRun],
    ]) {
      if (!value) continue;
      const line = doc.createElementNS(HTML, tag);
      line.textContent = value;
      summary.append(line);
    }
    const action = (label, run) => {
      const button = doc.createElementNS(HTML, "button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", () => { hide(); run(); });
      return button;
    };
    const actions = doc.createElementNS(HTML, "div");
    const controller = controllers.get(win);
    if (controller?.isEnabled()) actions.append(action("Focus workspace", () => controller.enter(folder)));
    actions.append(action("View activity", () => {
      const id = folder.getAttribute("lima-workspace");
      if (id) LimaTabs.openOrFocus(win, `about:lima?workspace=${encodeURIComponent(id)}`);
    }));
    summary.append(actions);
    summary.hidden = false;
    const { width, height } = summary.getBoundingClientRect();
    const gap = 8;
    const right = rect.right + gap;
    const left = rect.left - width - gap;
    summary.style.left = `${Math.max(gap, right + width <= win.innerWidth - gap ? right : left)}px`;
    summary.style.top = `${Math.max(gap, Math.min(rect.top, win.innerHeight - height - gap))}px`;
  };
  tabs.addEventListener("mouseover", event => {
    if (!enabled || event.buttons) return;
    const next = event.target.closest?.(ROW);
    if (!next) return;
    if (next === row) {
      if (!summary.hidden && timer) { win.clearTimeout(timer); timer = 0; }
      return;
    }
    hide();
    row = next;
    timer = win.setTimeout(show, SUMMARY_DELAY_MS);
  });
  tabs.addEventListener("mouseout", event => {
    if (row && !row.contains(event.relatedTarget)) {
      if (summary.hidden) hide();
      else hideSoon();
    }
  });
  summary.addEventListener("mouseenter", () => {
    if (timer) win.clearTimeout(timer);
    timer = 0;
  });
  summary.addEventListener("mouseleave", hideSoon);
  summary.addEventListener("focusout", event => {
    if (!summary.contains(event.relatedTarget)) hideSoon();
  });
  summary.addEventListener("keydown", event => { if (event.key === "Escape") hide(); });
  for (const event of ["mousedown", "scroll", "wheel", "dragstart", "TabSelect"]) tabs.addEventListener(event, hide, true);
  doc.addEventListener("popupshowing", hide, true);
  win.addEventListener("blur", hide);
  win.addEventListener("resize", hide);
  win.addEventListener("unload", hide, { once: true });
  watchSidebarToggle(win, "workspaceSummaries", value => { enabled = value; if (!enabled) hide(); });
}

registerSidebarAction({
  id: "workspace-focus",
  kinds: ["workspace"],
  label: (win, folder) => controllers.get(win)?.isFocused(folder) ? "Show All Workspaces" : "Focus Workspace",
  icon: "workspace",
  when: win => controllers.get(win)?.isEnabled(),
  run: (win, folder) => controllers.get(win)?.enter(folder),
});

export const LimaSidebarFocus = {
  install(win) {
    if (controllers.has(win)) return;
    const tabs = win.gBrowser.tabContainer;
    controllers.set(win, installFocus(win, tabs));
    installSummaries(win, tabs);
  },
};
