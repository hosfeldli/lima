import { LimaBridge } from "resource://lima/LimaBridge.sys.mjs";
import { LimaMCPTools } from "resource://lima/LimaMCPTools.sys.mjs";
import { LimaNotesBookmarks } from "resource://lima/LimaNotesBookmarks.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const noteRequests = {
  notesOutline: () => LimaNotesBookmarks.outline(),
  notesOrganize: ({ noteId, folder }) => LimaNotesBookmarks.organize(noteId, folder),
  notesArchive: ({ noteId }) => LimaNotesBookmarks.archiveNote(noteId),
  notesUnarchive: ({ noteId }) => LimaNotesBookmarks.unarchiveNote(noteId),
};

async function answer(request) {
  const win = lazy.BrowserWindowTracker.getOrderedWindows({ private: false })
    .find(window => !window.limaMini && !lazy.PrivateBrowsingUtils.isWindowPrivate(window));
  if (!win) throw new Error("Open a regular Lima window.");
  if (Object.hasOwn(noteRequests, request.kind)) return noteRequests[request.kind](request);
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
