/* The host side of the note-script sandbox: owns one worker
 * (note-script-worker.js), runs one script at a time in it, answers its
 * fetchJSON requests through the caller's fetcher, and throws the worker
 * away (and starts a fresh one) whenever a run breaks a limit or stops
 * answering. The editor uses it in a Lima page (a blob worker under the
 * page's CSP); LimaNoteScripts.sys.mjs uses it for scheduled runs (a
 * ChromeWorker). Plain JavaScript, so `browser/tests` drives it in Node with
 * the engine in place of a worker. */
import { LIMITS } from "./note-scripts.sys.mjs";

export class ScriptHost {
  #createWorker;
  #fetchJSON;
  #worker = null;
  #queue = Promise.resolve();
  #nextId = 1;
  #limits;
  #timers;

  /** createWorker() → a Worker-like object (postMessage, onmessage,
   * onerror, terminate). fetchJSON(url, context) → Promise<JSON>. */
  constructor({ createWorker, fetchJSON = null, limits = LIMITS, timers = globalThis }) {
    this.#createWorker = createWorker;
    this.#fetchJSON = fetchJSON;
    this.#limits = { ...LIMITS, ...limits };
    this.#timers = timers;
    /** How many workers this host has thrown away (tests read it). */
    this.restarts = 0;
    this.started = 0;
  }

  /** Runs `job` (see note-script-engine.js) after any run before it.
   * `context` goes to fetchJSON with each request (which note asks). Never
   * rejects: a broken run answers { ok: false, error }. */
  run(job, context = {}) {
    const next = this.#queue.then(() => this.#runNow({ limits: this.#limits, ...job }, context));
    this.#queue = next.catch(() => {});
    return next;
  }

  /** Stops the worker; the next run starts a new one. */
  terminate() {
    try { this.#worker?.terminate(); } catch {}
    this.#worker = null;
  }

  #restart() {
    this.restarts++;
    this.terminate();
  }

  #ensureWorker() {
    if (!this.#worker) {
      this.#worker = this.#createWorker();
      this.started++;
    }
    return this.#worker;
  }

  #runNow(job, context) {
    return new Promise(resolve => {
      let worker;
      try { worker = this.#ensureWorker(); } catch (error) {
        resolve(failed(`The script sandbox couldn't start: ${String(error?.message ?? error)}`));
        return;
      }
      const id = this.#nextId++;
      const { setTimeout, clearTimeout } = this.#timers;
      let finished = false;
      // A run that stops answering (stuck outside QuickJS's own checks) is
      // stopped from here: the whole worker goes.
      const ceiling = this.#limits.timeMs + this.#limits.waitMs + 3000;
      const watchdog = setTimeout(() => finish(failed(`The script stopped answering, so Lima stopped it.`, "time"), true), ceiling);
      const finish = (result, kill = false) => {
        if (finished) return;
        finished = true;
        clearTimeout(watchdog);
        worker.onmessage = null;
        worker.onerror = null;
        if (kill || result?.violation) this.#restart();
        resolve(result);
      };
      worker.onmessage = event => {
        const data = event.data;
        if (data?.type === "failed") { finish(failed(`The script sandbox couldn't start: ${data.error}`, "crash"), true); return; }
        if (data?.id !== id) return;
        if (data.type === "result") { finish(data.result ?? failed("The sandbox gave no answer.")); return; }
        if (data.type === "fetch") {
          const reply = message => { if (!finished) try { worker.postMessage({ type: "fetched", request: data.request, ...message }); } catch {} };
          if (!this.#fetchJSON) { reply({ ok: false, error: "Fetching isn't available here." }); return; }
          Promise.resolve().then(() => this.#fetchJSON(String(data.url), context))
            .then(value => reply({ ok: true, value }), error => reply({ ok: false, error: String(error?.message ?? error ?? "The fetch failed.").slice(0, 300) }));
        }
      };
      worker.onerror = event => {
        event?.preventDefault?.();
        finish(failed(`The script sandbox failed: ${String(event?.message ?? "unknown error")}`, "crash"), true);
      };
      try { worker.postMessage({ type: "run", id, job }); }
      catch (error) { finish(failed(`Lima couldn't hand the script to its sandbox: ${String(error?.message ?? error)}`), true); }
    });
  }
}

function failed(message, violation = null) {
  return { ok: false, value: null, results: [], console: [], changes: { tables: [], clipboard: null }, needs: [], state: null,
    error: { message, line: null }, violation };
}

/** A worker-like object that runs the engine in this thread (Node tests). */
export function inProcessWorker(engine) {
  const worker = {
    onmessage: null, onerror: null, terminated: false,
    fetches: new Map(),
    postMessage(data) {
      if (worker.terminated) return;
      if (data?.type === "fetched") {
        const waiting = worker.fetches.get(data.request);
        worker.fetches.delete(data.request);
        if (waiting) data.ok ? waiting.resolve(data.value) : waiting.reject(new Error(data.error));
        return;
      }
      if (data?.type !== "run") return;
      let request = 1;
      Promise.resolve().then(() => engine.run(structuredClone(data.job), {
        fetchJSON: url => new Promise((resolve, reject) => {
          const number = request++;
          worker.fetches.set(number, { resolve, reject });
          worker.onmessage?.({ data: { type: "fetch", id: data.id, request: number, url } });
        }),
      })).then(result => { if (!worker.terminated) worker.onmessage?.({ data: { type: "result", id: data.id, result: structuredClone(result) } }); });
    },
    terminate() { worker.terminated = true; },
  };
  return worker;
}
