/* The sheets an app connected to Lima can put in front of you. The sign-off,
 * once per app: "Claude wants to use Lima", what it will be able to do and
 * what it never can, Allow / Don't Allow. After that only a bulk close shows
 * the list of what will change, with one confirm button. Nothing is allowed
 * unless you choose it; closing a sheet is Don't Allow.
 *
 * Lima never takes focus from another app for this: a sheet waits until you
 * come back to Lima. */

import { LimaBridge } from "resource://lima/LimaBridge.sys.mjs";

const pending = new Map();
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

let presenting = false;
let started = false;

/** The sheet's text: the question, where, and for a preview each change. */
export function sheetText(prompt) {
  const items = (prompt.items ?? []).map(item => `• ${item}`);
  if (prompt.more > 0) items.push(`and ${prompt.more} more`);
  if (prompt.kind === "signoff") return [prompt.question + ".", "It will be able to:\n" + items.join("\n"), prompt.detail].filter(Boolean).join("\n\n");
  return [prompt.question + ".", prompt.detail, items.join("\n")].filter(Boolean).join("\n\n");
}

/** Asks in `win` and returns { choice: once | scope | deny, remember }. */
function ask(win, prompt) {
  const { BUTTON_TITLE_IS_STRING: text, BUTTON_POS_0: first, BUTTON_POS_1: second, BUTTON_POS_2: third,
    BUTTON_POS_1_DEFAULT: denyByDefault } = Ci.nsIPromptService;
  const preview = prompt.kind === "preview" || prompt.kind === "signoff";
  const scoped = !preview && !!prompt.scopeButton;
  const remember = { value: false };
  const choice = Services.prompt.confirmEx(win, prompt.client, sheetText(prompt),
    first * text + second * text + (scoped ? third * text : 0) + denyByDefault,
    preview ? prompt.confirmButton ?? "Allow" : "Allow Once", "Don’t Allow", scoped ? prompt.scopeButton : null,
    scoped ? "Remember after this session" : null, remember);
  if (choice === 0) return { choice: "once", remember: false };
  if (choice === 2 && scoped) return { choice: "scope", remember: remember.value };
  return { choice: "deny", remember: false };
}

const regular = item => !item.closed && !item.limaMini && !lazy.PrivateBrowsingUtils.isWindowPrivate(item);

/** Resolves once Lima is the active app again (at once if it is). */
function untilActive() {
  return new Promise(resolve => {
    const check = () => {
      if (Services.focus.activeWindow || !pending.size) resolve();
      else lazy.setTimeout(check, 500);
    };
    check();
  });
}

async function present() {
  if (presenting) return;
  presenting = true;
  try {
    while (pending.size) {
      await untilActive();
      if (!pending.size) break;
      const active = Services.focus.activeWindow;
      const win = active && regular(active) && active.gBrowser ? active
        : lazy.BrowserWindowTracker.getOrderedWindows({ private: false }).find(regular);
      const [id, prompt] = pending.entries().next().value;
      const answer = win ? ask(win, prompt) : { choice: "deny", remember: false };
      if (!pending.delete(id)) continue;
      await LimaBridge.request("mcp.permission.reply", { id, ...answer }).catch(Cu.reportError);
    }
  } finally { presenting = false; }
}

export const LimaMCPApprovals = {
  start() {
    if (started) return;
    started = true;
    LimaBridge.onEvent(({ event, data }) => {
      if (event === "mcp.permission.opened") {
        pending.set(data.id, data);
        present().catch(Cu.reportError);
      } else if (event === "mcp.permission.closed") pending.delete(data.id);
    });
    LimaBridge.request("mcp.permission.pending").then(prompts => {
      for (const prompt of prompts) pending.set(prompt.id, prompt);
      return present();
    }).catch(Cu.reportError);
  },
};
