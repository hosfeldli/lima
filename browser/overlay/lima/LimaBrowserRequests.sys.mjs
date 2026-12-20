import { LimaBridge } from "resource://lima/LimaBridge.sys.mjs";
import { LimaMCPTools } from "resource://lima/LimaMCPTools.sys.mjs";
import { LimaNotesBookmarks } from "resource://lima/LimaNotesBookmarks.sys.mjs";
import { answerTransform } from "resource://lima/LimaFormatter.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  LimaNoteRows: "resource://lima/LimaNoteRows.sys.mjs",
  runShortcutAction: "resource://lima/LimaShortcutActions.sys.mjs",
});

const noteRequests = {
  notesOutline: () => LimaNotesBookmarks.outline(),
  notesOrganize: ({ noteId, folder }) => LimaNotesBookmarks.organize(noteId, folder),
  notesArchive: ({ noteId }) => LimaNotesBookmarks.archiveNote(noteId),
  notesUnarchive: ({ noteId }) => LimaNotesBookmarks.unarchiveNote(noteId),
  // MCP utilities: the same formatter as ⌘K. The calculator runs in the runtime (JavaScriptCore).
  "utils.transform": request => answerTransform(request),

};

async function answer(request) {
  const win = lazy.BrowserWindowTracker.getOrderedWindows({ private: false })
    .find(window => !window.limaMini && !lazy.PrivateBrowsingUtils.isWindowPrivate(window));
  if (!win) throw new Error("Open a regular Lima window.");
  if (Object.hasOwn(noteRequests, request.kind)) {
    const result = await noteRequests[request.kind](request);
    await placeNoteRows(win, request);
    return result;
  }
  if (request.kind === "shortcut") return { message: await lazy.runShortcutAction(win, request) };
  // Apple Shortcuts: run one automation in the front regular window, as ⌘K would.
  if (request.kind === "automation.run") {
    const { LimaAutomations } = ChromeUtils.importESModule("resource://lima/LimaAutomations.sys.mjs");
    return LimaAutomations.run(win, String(request.id ?? ""), { trigger: "shortcuts" });
  }
  if (LimaMCPTools.handles(request.kind)) {
    const result = await LimaMCPTools.answer(request);
    await placeNoteRows(win, request);
    return result;
  }
  throw new Error("This browser request has been retired.");
}

/** A request that filed notes (it names `noteId` or `noteIds`): each one's
 * row goes in the sidebar folder its Notebook folder names (LimaNoteRows).
 * Whatever happens there, the request itself has already succeeded. */
async function placeNoteRows(win, request) {
  const ids = [request.noteId, ...Array.isArray(request.noteIds) ? request.noteIds : []].filter(id => typeof id === "string" && id);
  for (const id of new Set(ids)) {
    await lazy.LimaNoteRows.place(win, id).catch(error => Services.console.logStringMessage(`[lima] note row: ${error}`));
  }
}

export function startBrowserRequests() {
  LimaMCPTools.start();
  LimaBridge.onEvent(({ event, data }) => {
    if (event === "notes.deleted" && data?.id) lazy.LimaNoteRows.forget(data.id);
  });
  LimaBridge.onEvent(({ event, data: request }) => {
    if (event !== "browser.request") return;
    answer(request).then(
      result => LimaBridge.request("browser.reply", { requestId: request.requestId, result }),
      error => LimaBridge.request("browser.reply", { requestId: request.requestId, error: error.message })
    ).catch(Cu.reportError);
  });
}
