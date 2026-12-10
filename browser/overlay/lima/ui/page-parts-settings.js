/* Settings → Browsing: Watches (LimaPageWatch, the "watches" browser
 * request) and Send Tabs to Your Macs (LimaTabHandoff, "handoff"). */
import { bridge, el, errorText, onEvent, relativeTime } from "./lib.js";

const when = ms => (ms ? relativeTime(ms) : "never");
const soon = ms => {
  if (!ms) return "paused";
  const minutes = Math.round((ms - Date.now()) / 60_000);
  if (minutes <= 1) return "next check soon";
  if (minutes < 60) return `next check in ${minutes} min`;
  return `next check in ${Math.round(minutes / 60)} h`;
};
const SKIPPED = { battery: "Skipped: on battery or Low Power Mode", memory: "Skipped: the page used too much memory",
  container: "Skipped: its container is gone", missing: "The part wasn't on the page", error: "The page didn't load", running: "" };

/** Settings → Browsing → Watches. */
export function watchSettings() {
  const root = el("div", { class: "watch-settings" });
  const status = el("p", { class: "muted", role: "status" });
  const ask = payload => bridge.browser("watches", payload);
  const run = async payload => {
    try { paint(await ask(payload)); status.textContent = ""; } catch (error) { status.textContent = errorText(error); }
  };
  function row(watch) {
    const interval = el("select", { "aria-label": `How often to check ${watch.name}` },
      watch.intervals.map(([value, label]) => el("option", { value: String(value), text: label })));
    interval.value = String(watch.interval);
    interval.addEventListener("change", () => run({ action: "interval", id: watch.id, interval: Number(interval.value) }));
    const history = el("ol", { class: "watch-history" }, watch.history.map(check => el("li", {},
      el("span", { class: "muted", text: new Date(check.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) }), " ",
      check.skipped ? SKIPPED[check.skipped] ?? check.skipped : check.changed ? `${check.summary || "Changed"}${check.notified ? " · told you" : ""}` : check.summary || "No change")));
    return el("details", { class: "watch-card", "data-watch": watch.id },
      el("summary", {}, el("span", { class: "grow", text: watch.name }),
        el("span", { class: "muted", text: watch.paused ? "Paused" : `${watch.lastValue ? `“${String(watch.lastValue).slice(0, 40)}” · ` : ""}${soon(watch.nextAt)}` })),
      el("p", { class: "muted" }, el("a", { href: watch.url, text: watch.title || watch.url, onclick: event => { event.preventDefault(); bridge.openTab(watch.url); } }),
        watch.container ? ` · ${watch.container}` : "", ` · ${watch.conditionLabel} · last checked ${when(watch.lastCheckedAt)}`),
      el("div", { class: "row" }, interval,
        el("button", { class: "ghost", type: "button", onclick: () => run({ action: "check", id: watch.id }) }, "Check Now"),
        el("button", { class: "ghost", type: "button", onclick: () => run({ action: watch.paused ? "resume" : "pause", id: watch.id }) }, watch.paused ? "Resume" : "Pause"),
        el("button", { class: "ghost", type: "button", onclick: () => run({ action: "delete", id: watch.id }) }, "Remove")),
      el("h3", { text: "History" }), history);
  }
  function paint(state) {
    if (!state) return;
    const watches = (state.watches ?? []).map(watch => ({ ...watch, intervals: state.intervals }));
    root.replaceChildren(
      el("p", { class: "muted", text: "Right-click a page → Send To → Watch This Part…, or ⌘K → Watch Part of This Page. Lima loads the page in a hidden, sandboxed browser in the same container and tells you with a notification when the part changes." }),
      watches.length ? el("div", { class: "watch-list" }, watches.map(row)) : el("p", { class: "muted", text: "No watches yet." }),
      el("p", { class: "muted", text: state.note }), status);
  }
  ask({}).then(paint).catch(error => { status.textContent = errorText(error); root.replaceChildren(status); });
  onEvent(message => { if (message?.event === "watches.changed" && root.isConnected) ask({}).then(paint).catch(() => {}); });
  root.append(status);
  return root;
}

/** Settings → Browsing → Send Tabs to Your Macs. */
export function handoffSettings() {
  const root = el("div", { class: "handoff-settings" });
  const status = el("p", { class: "muted", role: "status" });
  const ask = payload => bridge.browser("handoff", payload);
  let code = null;
  const run = async payload => {
    try {
      const state = await ask(payload);
      if (state.code) code = { peer: payload.peer, code: state.code };
      paint(state);
      status.textContent = "";
    } catch (error) { status.textContent = errorText(error); }
  };
  function paint(state) {
    if (!state) return;
    const box = el("input", { type: "checkbox", checked: !!state.enabled });
    box.addEventListener("change", () => run({ action: "enable", enabled: box.checked }));
    const paired = new Set((state.paired ?? []).map(peer => peer.id));
    const nearby = (state.nearby ?? []).filter(peer => !paired.has(peer.id));
    const incoming = (state.pending ?? []).filter(item => item.incoming);
    root.replaceChildren(
      el("label", { class: "toggle" }, box, "Send tabs to and from your Macs nearby"),
      el("p", { class: "muted", text: `This Mac shows up as “${state.me?.name ?? "this Mac"}”. ${state.note}` }),
      state.enabled ? el("div", {},
        el("h3", { text: "Your Macs" }),
        state.paired?.length ? el("div", {}, state.paired.map(peer => el("div", { class: "row", "data-peer": peer.id },
          el("span", { class: "grow", text: `${peer.name}${peer.nearby ? " · nearby" : ""}` }),
          el("button", { class: "ghost", type: "button", onclick: () => run({ action: "forget", peer: peer.id }) }, "Forget"))))
          : el("p", { class: "muted", text: "None paired yet." }),
        incoming.map(item => el("div", { class: "row handoff-code" },
          el("span", { class: "grow", text: `${item.name} wants to pair. Code ${item.code}` }),
          el("button", { type: "button", onclick: () => run({ action: "answer", peer: item.peer, accept: true }) }, "Pair"),
          el("button", { class: "ghost", type: "button", onclick: () => run({ action: "answer", peer: item.peer, accept: false }) }, "Not Now"))),
        el("h3", { text: "Nearby" }),
        nearby.length ? el("div", {}, nearby.map(peer => el("div", { class: "row", "data-peer": peer.id },
          el("span", { class: "grow", text: code?.peer === peer.id ? `${peer.name}: accept on it when it shows ${code.code}` : peer.name }),
          el("button", { class: "ghost", type: "button", onclick: () => run({ action: "pair", peer: peer.id }) }, "Pair"))))
          : el("p", { class: "muted", text: "No other Mac nearby with this on. Open Lima on it and turn this on there too." }),
        el("p", { class: "muted", text: "The first time, macOS asks to let Lima find devices on your local network." })) : null,
      status);
  }
  ask({}).then(paint).catch(error => { status.textContent = errorText(error); root.replaceChildren(status); });
  onEvent(message => { if (String(message?.event ?? "").startsWith("handoff.") && root.isConnected) ask({}).then(paint).catch(() => {}); });
  root.append(status);
  return root;
}
