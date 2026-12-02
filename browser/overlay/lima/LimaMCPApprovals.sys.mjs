import { LimaBridge } from "resource://lima/LimaBridge.sys.mjs";

const pending = new Map();
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

let presenting = false;
let started = false;

async function present() {
  if (presenting) return;
  presenting = true;
  try {
    while (pending.size) {
      const window = lazy.BrowserWindowTracker.getOrderedWindows({ private: false })
        .find(win => !win.closed && !win.limaMini && !lazy.PrivateBrowsingUtils.isWindowPrivate(win));
      const [id, prompt] = pending.entries().next().value;
      let choice = 1;
      if (window) {
        const { BUTTON_TITLE_IS_STRING: text, BUTTON_POS_0: first, BUTTON_POS_1: second, BUTTON_POS_2: third,
          BUTTON_POS_1_DEFAULT: denyByDefault } = Ci.nsIPromptService;
        const labels = [prompt.question, prompt.detail, ...prompt.facts.map(({ label, value }) => label + ": " + value)].filter(Boolean);
        choice = Services.prompt.confirmEx(window, "MCP Permission", labels.join("\n\n"),
          first * text + second * text + (prompt.allowSession ? third * text : 0) + denyByDefault,
          "Allow Once", "Deny", prompt.allowSession ? "Allow for This Connection" : null, null, {});
      }
      if (!pending.delete(id)) continue;
      await LimaBridge.request("mcp.permission.reply", { id, allowed: choice === 0 || choice === 2, session: choice === 2 })
        .catch(Cu.reportError);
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
