import { LimaBridge } from "resource://lima/LimaBridge.sys.mjs";
import { LimaMCPTools } from "resource://lima/LimaMCPTools.sys.mjs";
import { LimaNotesBookmarks } from "resource://lima/LimaNotesBookmarks.sys.mjs";
import { answerTransform } from "resource://lima/LimaFormatter.sys.mjs";
import { nativeTool } from "resource://lima/ui/search-tools.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  runShortcutAction: "resource://lima/LimaShortcutActions.sys.mjs",
});

const noteRequests = {
  notesOutline: () => LimaNotesBookmarks.outline(),
  notesOrganize: ({ noteId, folder }) => LimaNotesBookmarks.organize(noteId, folder),
  notesArchive: ({ noteId }) => LimaNotesBookmarks.archiveNote(noteId),
  notesUnarchive: ({ noteId }) => LimaNotesBookmarks.unarchiveNote(noteId),
  // MCP utilities: the same formatter and calculator as ⌘K and Search.
  "utils.transform": request => answerTransform(request),
  "utils.calculate": ({ input }) => {
    // The answer copy gives: a plain number, a converted amount, a time.
    const answer = nativeTool(String(input ?? ""), {});
    if (!answer || answer.tool === "generate") throw new Error(`Can't calculate “${String(input ?? "").slice(0, 80)}”.`);
    return { text: answer.tool === "calc" ? answer.copy : `${answer.title}${answer.detail ? ` (${answer.detail.replace(/\s*=$/, "")})` : ""}` };
  },
};

async function answer(request) {
  const win = lazy.BrowserWindowTracker.getOrderedWindows({ private: false })
    .find(window => !window.limaMini && !lazy.PrivateBrowsingUtils.isWindowPrivate(window));
  if (!win) throw new Error("Open a regular Lima window.");
  if (Object.hasOwn(noteRequests, request.kind)) return noteRequests[request.kind](request);
  if (request.kind === "shortcut") return { message: await lazy.runShortcutAction(win, request) };
  // Apple Shortcuts: run one automation in the front regular window, as ⌘K would.
  if (request.kind === "automation.run") {
    const { LimaAutomations } = ChromeUtils.importESModule("resource://lima/LimaAutomations.sys.mjs");
    return LimaAutomations.run(win, String(request.id ?? ""), { trigger: "shortcuts" });
  }
  if (LimaMCPTools.handles(request.kind)) return LimaMCPTools.answer(request);
  throw new Error("This browser request has been retired.");
}

export function startBrowserRequests() {
  LimaBridge.onEvent(({ event, data: request }) => {
    if (event !== "browser.request") return;
    answer(request).then(
      result => LimaBridge.request("browser.reply", { requestId: request.requestId, result }),
      error => LimaBridge.request("browser.reply", { requestId: request.requestId, error: error.message })
    ).catch(Cu.reportError);
  });
}
