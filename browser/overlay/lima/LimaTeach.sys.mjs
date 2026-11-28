/* Teach Lima: record a task once in one tab, get a readable automation.
 *
 * Recording: a small control in the toolbar shows the time and steps; only
 * the chosen tab is recorded (LimaPageChild reports clicks, choices and
 * fields by what they are, never passwords). Done opens the automation for
 * review before it's saved.
 *
 * Playback: each step is checked first — the site is the same, the control
 * is still there — and stops for review when the page changed. Anything
 * sensitive (purchases, submissions, accounts) asks you, as agents' steps
 * do. A first run is supervised: you step through it. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  sidebarCard: "resource://lima/LimaSidebar.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const uuid = () => Services.uuid.generateUUID().toString().slice(1, -1);
let recording = null;

function setShared(value) {
  Services.ppmm.sharedData.set("lima.teach.recording", value);
  Services.ppmm.sharedData.flush();
}

function el(doc, tag, props = {}, ...children) {
  const node = doc.createElementNS(HTML, tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter(Boolean));
  return node;
}

/** Steps that repeat (typing the same field twice) collapse into one. */
function addStep(step) {
  const steps = recording.steps;
  const last = steps.at(-1);
  if (last && step.type === "fill" && last.type === "fill" && JSON.stringify(last.target) === JSON.stringify(step.target)) { last.value = step.value; return; }
  steps.push({ id: uuid(), enabled: true, ...step });
}

function paintControl() {
  if (!recording) return;
  const seconds = Math.floor((Date.now() - recording.startedAt) / 1000);
  recording.clock.textContent = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  recording.count.textContent = `${recording.steps.length} step${recording.steps.length === 1 ? "" : "s"}`;
}

export const LimaTeach = {
  get recording() { return !!recording; },

  /** Starts recording the selected tab. */
  start(win) {
    if (recording) { recording.win.focus(); return; }
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Teach Lima works in your normal windows.");
    const tab = win.gBrowser.selectedTab;
    const url = lazy.tabURL(tab) ?? "";
    if (!/^https?:/.test(url)) throw new Error("Open the website you want to teach first.");
    const doc = win.document;
    const clock = el(doc, "span", { class: "lima-teach-clock", text: "00:00" });
    const count = el(doc, "span", { class: "lima-teach-count", text: "1 step" });
    const control = el(doc, "div", { id: "lima-teach", role: "status", "aria-label": "Teach Lima is recording this tab" },
      el(doc, "span", { class: "lima-teach-dot", "aria-hidden": "true" }), el(doc, "strong", { text: "Teaching Lima" }), clock, count,
      el(doc, "button", { type: "button", onclick: () => this.finish() }, "Done"),
      el(doc, "button", { type: "button", class: "ghost", onclick: () => this.cancel() }, "Cancel"));
    (doc.getElementById("nav-bar") ?? doc.documentElement).append(control);
    recording = { win, tab, browser: tab.linkedBrowser, origin: new URL(url).origin, startedAt: Date.now(), steps: [], clock, count, control, lastAction: 0 };
    addStep({ type: "open", url, label: `Open ${new URL(url).host}` });
    setShared(true);
    try { tab.linkedBrowser.browsingContext.currentWindowGlobal?.getActor("LimaPage").sendQuery("teach:start"); } catch {}
    recording.timer = win.setInterval(paintControl, 1000);
    // Downloads during the recording become a step.
    recording.view = { onDownloadAdded: download => { if (recording) { addStep({ type: "download", label: `Download ${download.target?.path?.split("/").pop() ?? "a file"}` }); paintControl(); } } };
    lazy.Downloads.getList(lazy.Downloads.ALL).then(list => { recording && (recording.list = list, list.addView(recording.view)); });
    tab.addEventListener("TabClose", () => this.cancel(), { once: true });
    paintControl();
  },

  /** From LimaPageParent: a page in the recorded tab loaded. */
  pageLoaded(browser, url) {
    if (!recording || browser !== recording.browser) return false;
    // A page you went to yourself (not by clicking a recorded control).
    if (Date.now() - recording.lastAction > 3000 && /^https?:/.test(url)) {
      try {
        const page = new URL(url);
        if (page.origin === recording.origin && recording.steps.at(-1)?.url !== url) addStep({ type: "open", url, label: `Go to ${page.pathname}` });
      } catch {}
    }
    paintControl();
    return true;
  },

  addStep(browser, data) {
    if (!recording || browser !== recording.browser || !data || typeof data.type !== "string") return;
    if (!["click", "fill", "select", "press", "manual"].includes(data.type)) return;
    recording.lastAction = Date.now();
    addStep({ type: data.type, target: data.target ?? null, value: typeof data.value === "string" ? data.value.slice(0, 500) : null, label: String(data.label ?? data.type).slice(0, 160) });
    paintControl();
  },

  stop() {
    if (!recording) return null;
    const done = recording;
    recording = null;
    setShared(false);
    done.win.clearInterval(done.timer);
    done.control.remove();
    done.list?.removeView(done.view);
    return done;
  },

  cancel() { this.stop(); },

  /** Saves a draft and opens it for review. */
  async finish() {
    const done = this.stop();
    if (!done) return;
    const host = new URL(done.origin).host;
    const automation = { id: uuid(), title: `${host} task`, site: done.origin, steps: done.steps, parameters: [], manual: true, agents: false, tested: false,
      createdAt: Date.now(), updatedAt: Date.now(), version: 1, revision: 1, previous: [], runs: [] };
    const saved = await lazy.LimaBridge.request("automation.save", { automation });
    lazy.LimaTabs.openOrFocus(done.win, `about:lima?view=automations&id=${encodeURIComponent(saved.id)}`);
  },

  /** Runs an automation. Supervised: you confirm each step. Background
   * runs (scheduled, an agent's) never take the selected tab. */
  async run(win, id, { supervised = false, parameters = {}, by = "you" } = {}) {
    const automation = await lazy.LimaBridge.request("automation.get", { id });
    if (!supervised && !automation.tested) throw new Error("Run it once as a test first.");
    const values = Object.fromEntries(automation.parameters.map(parameter => [parameter.id, String(parameters[parameter.id] ?? parameter.defaultValue ?? "")]));
    const fill = text => String(text ?? "").replace(/\{\{(\w+)\}\}/g, (_, name) => values[name] ?? "");
    const steps = automation.steps.filter(step => step.enabled !== false);
    const first = steps.find(step => step.type === "open");
    if (!first) throw new Error("This automation doesn't open a page.");
    const background = by !== "you";
    const tab = win.gBrowser.addTab(fill(first.url), { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}), inBackground: background });
    if (!background) win.gBrowser.selectedTab = tab;
    const sleep = ms => new Promise(resolve => win.setTimeout(resolve, ms));
    const loaded = async () => {
      for (let tries = 0; tries < 60; tries++) {
        await sleep(250);
        if (!tab.linkedBrowser.webProgress?.isLoadingDocument && tab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec !== "about:blank") return;
      }
    };
    const ask = (title, detail, buttons) => new Promise(resolve => {
      const card = lazy.sidebarCard(win, { tone: "ask", label: title });
      const fallback = buttons[buttons.length - 1][1];
      if (!card) { resolve(fallback); return; }
      const doc = win.document;
      let answered = false;
      const answer = value => { if (answered) return; answered = true; card.close(); resolve(value); };
      card.notice.limaCloseRequest = () => answer(fallback);
      card.paint(el(doc, "strong", { text: title }), el(doc, "span", { text: detail }),
        el(doc, "div", { class: "lima-action-buttons" }, buttons.map(([label, value], index) =>
          el(doc, "button", { type: "button", class: index === 0 ? "primary" : "", onclick: () => answer(value) }, label))));
      card.popIn();
      card.closed.then(() => answer(fallback));
    });
    let done = 0;
    let error = null;
    let runAll = !supervised;
    await loaded();
    for (const [index, step] of steps.entries()) {
      if (index === 0 && step === first) { done++; continue; }
      if (!runAll) {
        const answer = await ask(`Step ${index + 1} of ${steps.length}: ${step.label}`, "Supervised test run", [["Run step", "step"], ["Run the rest", "all"], ["Stop", "stop"]]);
        if (answer === "stop") { error = "Stopped by you"; break; }
        if (answer === "all") runAll = true;
      }
      if (step.type === "manual") {
        if (background) { error = `“${step.label}” needs you; it can't run on its own.`; break; }
        const answer = await ask(step.label, "Do this step in the tab, then continue.", [["Continue", "go"], ["Stop", "stop"]]);
        if (answer === "stop") { error = "Stopped by you"; break; }
        done++;
        continue;
      }
      if (step.type === "open") {
        const url = fill(step.url);
        if (new URL(url).origin !== automation.site) { error = "A step leaves the automation's website."; break; }
        tab.linkedBrowser.fixupAndLoadURIString(url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });
        await loaded();
        done++;
        continue;
      }
      if (step.type === "download") {
        const list = await lazy.Downloads.getList(lazy.Downloads.ALL);
        const before = (await list.getAll()).length;
        let started = false;
        for (let tries = 0; tries < 60 && !started; tries++) { await sleep(500); started = (await list.getAll()).length > before; }
        if (!started) { error = "The download didn't start."; break; }
        done++;
        continue;
      }
      let result = null;
      for (let tries = 0; tries < (step.type === "wait" ? 40 : 12); tries++) {
        try {
          result = await tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor("LimaPage").sendQuery("teach:play", { step: { ...step, value: fill(step.value) }, site: automation.site });
        } catch { result = { retry: true }; }
        if (result?.needsApproval) {
          const answer = await ask(`Allow “${result.needsApproval.control || step.label}”?`, result.needsApproval.reason ?? "This step may change something on the site.", [["Allow once", "yes"], ["Stop", "no"]]);
          if (answer !== "yes") { result = { stop: "You didn't allow a sensitive step." }; break; }
          result = await tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor("LimaPage").sendQuery("teach:play", { step: { ...step, value: fill(step.value) }, site: automation.site, confirmed: true }).catch(() => ({ retry: true }));
        }
        if (result?.ok || result?.stop) break;
        await sleep(500);
      }
      if (!result?.ok) { error = result?.stop ?? result?.missing ?? `“${step.label}” didn't work. The page may have changed; review the automation.`; break; }
      done++;
      if (["click", "press"].includes(step.type)) await loaded();
    }
    const ok = !error;
    await lazy.LimaBridge.request("automation.recordRun", { id, run: { at: Date.now(), ok, stepsDone: done, error, by, supervised } }).catch(() => {});
    lazy.showSidebarNotice(win, ok ? { title: `“${automation.title}” finished`, detail: supervised ? "Test run passed. It can now run on its own." : `${done} steps`, tone: "ok" }
      : { title: `“${automation.title}” stopped`, detail: error, tone: "ask", actions: [["Review", () => lazy.LimaTabs.openOrFocus(win, `about:lima?view=automations&id=${encodeURIComponent(id)}`)]] });
    return { ok, done, error };
  },

  /** Scheduled and agent runs arrive from the runtime. */
  install(win) {
    if (win.limaTeach || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.document.documentElement.hasAttribute("lima-mini")) return;
    win.limaTeach = true;
    const off = lazy.LimaBridge.onEvent(message => {
      if (message.event !== "automation.run" || Services.wm.getMostRecentWindow("navigator:browser") !== win) return;
      this.run(win, message.data.id, { by: message.data.by ?? "schedule", parameters: message.data.parameters ?? {} }).catch(error =>
        lazy.showSidebarNotice(win, { title: "An automation couldn't run", detail: String(error?.message ?? error), tone: "ask" }));
    });
    win.addEventListener("unload", off, { once: true });
  },
};
