/* Back-forward cache: did going back or forward show the page instantly
 * (restored from the cache), and if not, what in the page kept it out
 * (LimaBFCache, roadmap G4). Reads only the page's top frame, sends the
 * parent its address and short reason codes, and nothing else. */

/** Why this page can't be kept for Back, as far as a page can tell. */
export function pageReasons({ unloadListener = false, loading = false, noStore = false, opener = false, otherWindows = false,
  liveConnections = false, media = false } = {}) {
  const reasons = [];
  if (unloadListener) reasons.push("unload-handler");
  if (loading) reasons.push("still-loading");
  if (noStore) reasons.push("no-store");
  if (opener || otherWindows) reasons.push("opener");
  if (liveConnections) reasons.push("open-connection");
  if (media) reasons.push("media-capture");
  return reasons;
}

export class LimaBFCacheChild extends JSWindowActorChild {
  handleEvent(event) {
    const win = this.contentWindow;
    if (!win || win.top !== win) return;
    const url = this.document?.documentURI ?? "";
    if (!/^https?:/i.test(url)) return;
    if (event.type === "pagehide") {
      // persisted: going into the cache. Otherwise, say why not.
      if (event.persisted) return;
      this.sendAsyncMessage("Hidden", { url, reasons: pageReasons(this.inspect(win)) });
    } else if (event.type === "pageshow") {
      let type = "";
      try { type = win.performance.getEntriesByType("navigation")[0]?.type ?? ""; } catch {}
      if (event.persisted) this.sendAsyncMessage("Shown", { url, restored: true });
      else if (type === "back_forward") this.sendAsyncMessage("Shown", { url, restored: false });
    }
  }

  inspect(win) {
    const facts = {};
    try {
      const listeners = Services.els.getListenerInfoFor(win) ?? [];
      facts.unloadListener = listeners.some(info => info.type === "unload") || typeof win.onunload === "function";
    } catch {}
    try { facts.loading = this.document.readyState !== "complete"; } catch {}
    try {
      const channel = this.docShell?.currentDocumentChannel;
      facts.noStore = channel instanceof Ci.nsIHttpChannel && channel.isNoStoreResponse();
    } catch {}
    try { facts.opener = !!win.opener; } catch {}
    try { facts.otherWindows = (this.browsingContext.group?.getToplevels?.().length ?? 1) > 1; } catch {}
    try {
      const streams = [...this.document.querySelectorAll("video, audio")].some(el => el.srcObject && el.srcObject.active);
      facts.media = streams;
    } catch {}
    return facts;
  }
}
