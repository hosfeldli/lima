import { LimaBridge } from "resource://lima/LimaBridge.sys.mjs";
import { LimaNotesBookmarks } from "resource://lima/LimaNotesBookmarks.sys.mjs";
import { LimaTabCleanup } from "resource://lima/LimaBrowsingRewind.sys.mjs";
import { LimaTabs } from "resource://lima/LimaTabs.sys.mjs";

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
  if (request.kind === "tabsProposeCleanup") {
    LimaTabs.openOrFocus(win, "about:lima?view=cleanup", { background: true });
    return { opened: true, message: "The cleanup review is open in a background tab." };
  }
  if (request.kind === "tabsAnalyze") {
    const { total, protected: protectedTabs, suggestions } = LimaTabCleanup.analyze(win, null);
    return { total, protected: protectedTabs.length,
      suggestions: suggestions.filter(entry => !["file", "empty", "folders"].includes(entry.id))
        .map(entry => ({ category: entry.id, title: entry.title, detail: entry.detail,
          tabs: entry.changes.map(({ title, action, destination }) => ({ title, action, destination })) })) };
  }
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
