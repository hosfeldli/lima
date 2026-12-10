/* The note-script sandbox's worker: QuickJS (WebAssembly) and the engine,
 * nothing else. In a Lima page it starts from a blob, so it takes the page's
 * Content Security Policy (connect-src 'none': no network, no other origin's
 * scripts); for scheduled runs the browser starts it as a ChromeWorker. In
 * both it removes the worker's own ways out before any script runs, and
 * scripts run inside QuickJS, which can't see this worker's globals at all.
 *
 * In a page, the blob holds vendor/quickjs.js, note-script-engine.js and
 * this file (bundle_ui.py writes them as one string, note-script-sources.js).
 *
 * Messages in:  { type: "run", id, job }        a run (note-script-engine.js)
 *               { type: "fetched", request, ok, value | error }
 * Messages out: { type: "ready" }
 *               { type: "fetch", id, request, url }   lima.fetchJSON, for the host
 *               { type: "result", id, result } */
"use strict";
(function () {
  // From a Lima page the engine comes in the same blob; a ChromeWorker
  // loads it beside this file.
  if (!self.LimaScriptEngine) {
    const base = new URL(".", self.location.href).href;
    importScripts(`${base}vendor/quickjs.js`, `${base}note-script-engine.js`);
  }
  const NO_WAY_OUT = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "indexedDB", "caches", "BroadcastChannel",
    "Worker", "SharedWorker", "WebTransport", "Request", "ctypes"];
  const seal = () => {
    for (const name of NO_WAY_OUT) {
      try { delete self[name]; } catch {}
      try { Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false }); } catch {}
    }
  };
  const engine = self.LimaQuickJS.loadQuickJS().then(QuickJS => {
    seal();
    return self.LimaScriptEngine.create(QuickJS);
  });
  const fetches = new Map();
  let nextRequest = 1;
  self.onmessage = async event => {
    const data = event.data;
    if (data?.type === "fetched") {
      const waiting = fetches.get(data.request);
      fetches.delete(data.request);
      if (waiting) data.ok ? waiting.resolve(data.value) : waiting.reject(new Error(String(data.error ?? "The fetch failed.")));
      return;
    }
    if (data?.type !== "run") return;
    let result;
    try {
      result = await (await engine).run(data.job ?? {}, {
        fetchJSON: url => new Promise((resolve, reject) => {
          const request = nextRequest++;
          fetches.set(request, { resolve, reject });
          self.postMessage({ type: "fetch", id: data.id, request, url: String(url) });
        }),
      });
    } catch (error) {
      result = { ok: false, error: { message: `The sandbox failed: ${String(error?.message ?? error).slice(0, 200)}`, line: null }, violation: "crash",
        console: [], results: [], changes: { tables: [], clipboard: null }, needs: [] };
    }
    self.postMessage({ type: "result", id: data.id, result });
  };
  engine.then(() => self.postMessage({ type: "ready" }), error => self.postMessage({ type: "failed", error: String(error?.message ?? error) }));
})();
