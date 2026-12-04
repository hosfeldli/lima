/* Send To…: one place for what a page, a selection or a tab can become
 * elsewhere: a note, a reminder, a calendar event, a QR code, a sum in the
 * calculator, formatted JSON or a Markdown link. The same functions serve
 * the page's right-click menu (Send To ▸), the tab's (Remind Me ▸) and ⌘K,
 * so each target is written once. ui/send-to.sys.mjs reads the selection.
 * Never in private windows, except the QR code, calculator and copies. */

import { markdownLink, noteLinks, parseWhen, reminderTimes, shortTitle, targetsFor } from "resource://lima/ui/send-to.sys.mjs";
import { registerSidebarAction } from "resource://lima/LimaSidebarActions.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaNotebook: "resource://lima/LimaNotebook.sys.mjs",
  LimaSearchPanel: "resource://lima/LimaSearchPanel.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const XUL = "http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul";
const MENU_ICON = name => `resource://lima-ui/icons/menu/${name}.svg`;
const PRIVATE_OK = new Set(["qr", "calculator", "format", "markdown"]);

const copy = text => Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
const when = ms => new Date(ms).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** The next whole hour, for an event with no time in it. */
function nextHour(now = new Date()) {
  return +new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() + 1, 0);
}

/** Sends `item` ({ text, url, title, browser?, image?, pdf? }) to `target`.
 * `due` (ms) for a reminder. Resolves with what happened, in words. */
export async function sendTo(win, target, item, { due = null } = {}) {
  const text = String(item?.text ?? "").trim();
  const url = /^https?:/.test(item?.url ?? "") ? item.url : "";
  const title = String(item?.title ?? "").trim();
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) && !PRIVATE_OK.has(target)) throw new Error("Private windows don't send pages elsewhere.");
  const notice = (heading, detail, extra = {}) => { lazy.showSidebarNotice(win, { title: heading, detail, ...extra }); return heading; };
  switch (target) {
    case "note":
    case "append":
      if (item.browser) {
        await lazy.LimaNotebook.captureFromMenu(win, { browser: item.browser, selection: text, image: item.image ?? null, pdf: !!item.pdf, append: target === "append" });
        return target === "append" ? "Appended to note" : "Saved to Notebook";
      }
      await lazy.LimaCommands.saveToNotebook(win, shortTitle({ text, title, url }), [text && `> ${text.replace(/\n/g, "\n> ")}`, url && markdownLink(title || url, url)].filter(Boolean).join("\n\n"));
      return "Saved to Notebook";
    case "reminder": {
      const name = shortTitle({ text, title, url });
      const result = await lazy.LimaBridge.request("reminders.add", { title: name, notes: text && text !== name ? text : "", url, due });
      return notice("Added to Reminders", due ? `${name} · ${when(due)}` : `${name} · ${result?.list ?? "Reminders"}`);
    }
    case "calendar": {
      const found = parseWhen(text, new Date());
      const start = found?.at ?? nextHour();
      const name = shortTitle({ text, title, url });
      await lazy.LimaBridge.request("calendar.addEvent", { title: name, start, allDay: !!found?.allDay, notes: text, url });
      return notice("Added to Calendar", `${name} · ${found?.allDay ? new Date(start).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : when(start)}${found ? "" : " (no time found, so the next hour)"}`);
    }
    case "qr": {
      const value = text || url;
      if (!value) throw new Error("There's nothing to make a QR code from.");
      lazy.LimaTabs.openOrFocus(win, `about:lima?view=qr&text=${encodeURIComponent(value.slice(0, 2000))}`);
      return "QR code";
    }
    case "calculator":
      lazy.LimaSearchPanel.open(win, `= ${text}`);
      return "Calculator";
    case "format": {
      let value;
      try { value = JSON.stringify(JSON.parse(text), null, 2); } catch { throw new Error("That isn't valid JSON."); }
      copy(value);
      return notice("Formatted JSON copied", `${value.split("\n").length} lines`);
    }
    case "markdown":
      if (!url) throw new Error("There's no page to link to.");
      copy(markdownLink(title || url, url));
      return notice("Markdown link copied", title || url);
  }
  throw new Error("Lima can't send there.");
}

function menuItem(doc, label, icon, run) {
  const node = doc.createElementNS(XUL, "menuitem");
  node.setAttribute("label", label);
  if (icon) node.setAttribute("image", MENU_ICON(icon));
  node.classList.add("menuitem-iconic", "lima-menuitem");
  node.addEventListener("command", run);
  return node;
}

function failed(win, error) {
  lazy.showSidebarNotice(win, { title: "Not sent", detail: String(error?.message ?? error), tone: "bad" });
}

/** Fills `popup` with the targets for `item`; Reminders gets its times. */
export function fillMenu(win, popup, item) {
  const doc = win.document;
  popup.replaceChildren();
  const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  for (const target of targetsFor({ text: item.text ?? "", url: item.url ?? "" })) {
    if (isPrivate && !PRIVATE_OK.has(target.id)) continue;
    if (target.id === "reminder") {
      const menu = doc.createElementNS(XUL, "menu");
      menu.setAttribute("label", target.title);
      menu.setAttribute("image", MENU_ICON(target.icon));
      menu.classList.add("menu-iconic", "lima-menuitem");
      const times = doc.createElementNS(XUL, "menupopup");
      for (const time of reminderTimes()) {
        times.append(menuItem(doc, time.title, null, () => sendTo(win, "reminder", item, { due: time.at }).catch(error => failed(win, error))));
      }
      menu.append(times);
      popup.append(menu);
      continue;
    }
    popup.append(menuItem(doc, target.title, target.icon, () => sendTo(win, target.id, item).catch(error => failed(win, error))));
  }
  return popup.childElementCount;
}

/** The note a tab shows, by id, or null. */
const noteIdOf = tab => { const url = lazy.tabURL(tab) ?? ""; return url.startsWith("about:lima?note=") ? new URL(url).searchParams.get("note") : null; };

/** Opens a note's links as one temporary tab group named after the note,
 * behind the note (Clear All and Cleanup treat them like any temporary tabs). */
export async function openNoteLinks(win, noteId) {
  const note = await lazy.LimaBridge.request("notes.get", { id: noteId });
  const links = noteLinks(note?.markdown ?? "");
  if (!links.length) throw new Error("This note has no web links.");
  const principal = Services.scriptSecurityManager.createNullPrincipal({});
  const tabs = links.map(link => win.gBrowser.addTab(link.url, { triggeringPrincipal: principal, inBackground: true }));
  if (tabs.length > 1 && typeof win.gBrowser.addTabGroup === "function") {
    win.gBrowser.addTabGroup(tabs, { label: String(note.title || "Links").slice(0, 60), color: "gray", insertBefore: tabs[0] });
  }
  lazy.showSidebarNotice(win, { title: `Opened ${tabs.length === 1 ? "1 link" : `${tabs.length} links`}`, detail: note.title || "",
    actions: [["Close Them", () => { for (const tab of tabs) if (tab.isConnected && !tab.closing) win.gBrowser.removeTab(tab); }]] });
  return tabs.length;
}

/** What a tab sends: its page. */
const tabItem = tab => ({ url: lazy.tabURL(tab), title: String(tab.label ?? ""), text: "" });

let registered = false;
/** ⌘K commands and the tab menu's Remind Me ▸, once. */
export function registerSendTo() {
  if (registered) return;
  registered = true;
  const item = ctx => ({ text: String(ctx?.context?.text ?? ""), url: ctx?.win?.gBrowser?.selectedBrowser?.currentURI?.spec ?? "",
    title: ctx?.win?.gBrowser?.selectedBrowser?.contentTitle ?? "", browser: ctx?.win?.gBrowser?.selectedBrowser });
  const web = ctx => /^https?:/.test(ctx?.win?.gBrowser?.selectedBrowser?.currentURI?.spec ?? "") || !!String(ctx?.context?.text ?? "").trim();
  const run = target => async ctx => ({ notice: await sendTo(ctx.win, target, item(ctx)) });
  lazy.LimaCommands.registerAll([
    { id: "send-reminder", title: "Send to Reminders", description: "The selection or this page, as a reminder in the Reminders app", icon: "bell",
      group: "Tools", contexts: ["text", "page"], aliases: ["remind me", "reminder", "add reminder", "todo"], available: web,
      form: { type: "object", properties: { due: { title: "When", oneOf: reminderTimes().map(time => ({ const: time.id, title: time.title })), default: "none" } } },
      quick: true,
      run: async (ctx, values) => ({ notice: await sendTo(ctx.win, "reminder", item(ctx), { due: reminderTimes().find(time => time.id === values?.due)?.at ?? null }) }) },
    { id: "send-calendar", title: "Send to Calendar", description: "An event from the selection; a time in it (“Fri 3pm”) is used", icon: "calendar",
      group: "Tools", contexts: ["text", "page"], aliases: ["add event", "calendar event", "schedule"], available: web, run: run("calendar") },
    { id: "send-qr", title: "Show QR Code", description: "A QR code for this page or the selection, to open it on your phone", icon: "qr",
      group: "Tools", private: true, contexts: ["page", "text"], aliases: ["qr", "qr code", "barcode", "phone"], available: web, run: run("qr") },
    { id: "send-markdown", title: "Copy as Markdown Link", description: "[Title](address) for this page", icon: "link",
      group: "Tools", private: true, contexts: ["page"], aliases: ["markdown", "copy link", "md link"],
      available: ctx => /^https?:/.test(ctx?.win?.gBrowser?.selectedBrowser?.currentURI?.spec ?? ""), run: run("markdown") },
  ]);
  lazy.LimaCommands.register({ id: "note-links", title: "Open This Note's Links", description: "Every link in the note, as one temporary tab group",
    icon: "link", group: "Notes", aliases: ["open links", "open all links", "links as tabs", "tab group from note"],
    available: ctx => !!ctx?.win && !!noteIdOf(ctx.win.gBrowser.selectedTab),
    run: async ctx => ({ notice: `Opened ${await openNoteLinks(ctx.win, noteIdOf(ctx.win.gBrowser.selectedTab))} links` }) });
  registerSidebarAction({ id: "note-links", kinds: ["note"], section: 60, label: "Open Links as Tabs", icon: "link",
    run: (win, tab) => openNoteLinks(win, noteIdOf(tab)).catch(error => failed(win, error)) });

  // Right-click a tab: Remind Me ▸, the same reminder Send To makes.
  registerSidebarAction({ id: "remind-tab", kinds: ["tab"], section: 60, label: "Remind Me", icon: "bell",
    when: (win, tab) => /^https?:/.test(lazy.tabURL(tab) ?? "") && !lazy.PrivateBrowsingUtils.isWindowPrivate(win) && !tab.multiselected,
    submenu: (win, tab) => reminderTimes().map(time => ({ label: time.title,
      run: () => sendTo(win, "reminder", tabItem(tab), { due: time.at }).catch(error => failed(win, error)) })),
    run: (win, tab) => sendTo(win, "reminder", tabItem(tab)).catch(error => failed(win, error)) });
}

export const LimaSendTo = { sendTo, fillMenu, openNoteLinks, registerSendTo };
