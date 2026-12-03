/* The call shelf: while a camera, microphone or screen call is live in a
 * tab you aren't looking at, a small pill sits at the bottom of the sidebar,
 * above the utility bar. It shows the site's icon and name and whether the
 * microphone and camera are on. Clicking it goes to the call; its buttons
 * mute and unmute the tab's microphone and camera, through the same WebRTC
 * actor messages Zen's media card and Firefox's sharing indicator use. The
 * pill goes when the call ends or when you're on its tab.
 *
 * Which devices a call uses comes from Gecko's webrtcUI (the streams it
 * tracks for its own sharing indicators). Gecko mutes a device without
 * changing that state, so the mute you set here is remembered with the
 * tab's page, as Zen's media card does. A page that pauses a device itself
 * shows as off too. */
import { popIn, sinkAway } from "resource://lima/LimaMotion.sys.mjs";
import { knownName } from "resource://lima/ui/tab-cleanup.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  webrtcUI: "resource:///modules/webrtcUI.sys.mjs",
});

const HTML = "http://www.w3.org/1999/xhtml";
const ICON = name => `resource://lima-ui/icons/${name}.svg`;
const ENABLED = () => Ci.nsIMediaManagerService.STATE_CAPTURE_ENABLED;
const DISABLED = () => Ci.nsIMediaManagerService.STATE_CAPTURE_DISABLED;

function el(doc, tag, props = {}, ...children) {
  const node = doc.createElementNS(HTML, tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child) node.append(child);
  return node;
}

function glyph(doc, name) {
  const node = el(doc, "span", { class: "lima-glyph", "aria-hidden": "true" });
  node.style.maskImage = `url("${ICON(name)}")`;
  return node;
}

/** The site's name: "meet.google.com" → "Google Meet"-style names when
 * known, otherwise the host without "www.". */
export function siteName(url) {
  let host = "";
  try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
  const named = { "meet.google.com": "Google Meet", "zoom.us": "Zoom", "app.zoom.us": "Zoom", "teams.microsoft.com": "Teams", "teams.live.com": "Teams",
    "whereby.com": "Whereby", "meet.jit.si": "Jitsi Meet", "discord.com": "Discord", "app.slack.com": "Slack", "facetime.apple.com": "FaceTime" };
  return named[host] ?? knownName(host) ?? host;
}

/** What you muted, by page (the browser's permanent key). */
const mutedBy = new WeakMap();

/** Each tab in this window with a live capture, and what it captures:
 * { tab, camera, microphone, screen } where each device is "on", "off"
 * (muted) or null. */
export function liveCalls(win) {
  let streams = [];
  try { streams = lazy.webrtcUI.getActiveStreams(true, true, true, true, true); } catch { return []; }
  const tabs = new Set(streams.map(stream => stream.tab).filter(tab => tab?.ownerDocument === win.document && tab.isConnected && !tab.closing));
  // With every device muted Gecko stops listing the capture, though the
  // call goes on: it's still the page you muted, still connected.
  for (const tab of win.gBrowser.tabs) {
    const muted = tab.linkedPanel && mutedBy.get(tab.linkedBrowser?.permanentKey);
    const page = muted && tab.linkedBrowser.browsingContext?.currentWindowGlobal;
    if (page && page.innerWindowId === muted.page && page.hasActivePeerConnections()) tabs.add(tab);
  }
  return [...tabs].map(tab => {
    let state = {};
    try { state = lazy.webrtcUI.getCombinedStateForBrowser(tab.linkedBrowser.browsingContext); } catch {}
    // A mute belongs to the page you muted; a new page starts as Gecko says.
    const entry = mutedBy.get(tab.linkedBrowser?.permanentKey);
    const muted = entry && entry.page === tab.linkedBrowser.browsingContext?.currentWindowGlobal?.innerWindowId ? entry : {};
    const device = (value, name) => value === ENABLED() ? (muted[name] ? "off" : "on") : value === DISABLED() ? "off"
      : name in muted ? (muted[name] ? "off" : "on") : null;
    return { tab, camera: device(state.camera, "camera"), microphone: device(state.microphone, "microphone"),
      screen: state.screen ? (state.screen.includes("Paused") ? "off" : "on") : null };
  });
}

/** Mutes or unmutes a tab's microphone or camera. */
export function setMuted(tab, device, muted) {
  const actor = tab?.linkedBrowser?.browsingContext?.currentWindowGlobal?.getActor("WebRTC");
  if (!actor) return false;
  const name = device === "camera" ? "Camera" : "Microphone";
  actor.sendAsyncMessage(`webrtc:${muted ? "Mute" : "Unmute"}${name}`);
  const key = tab.linkedBrowser.permanentKey;
  const page = tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
  const before = mutedBy.get(key)?.page === page ? mutedBy.get(key) : {};
  mutedBy.set(key, { ...before, [device]: muted, page });
  return true;
}

const installed = new WeakSet();

export const LimaSidebarCalls = {
  install(win) {
    if (installed.has(win)) return;
    installed.add(win);
    const doc = win.document;
    let shelf = null;
    const pills = new Map();

    const host = () => {
      if (shelf?.isConnected) return shelf;
      const main = doc.getElementById("lima-dock-float") ?? doc.getElementById("lima-dock-main");
      if (!main) return null;
      shelf = el(doc, "div", { id: "lima-call-shelf", role: "group", "aria-label": "Calls in other tabs" });
      main.append(shelf);
      return shelf;
    };

    const paint = (pill, call) => {
      const { tab } = call;
      const { microphone: mic, camera } = call;
      const name = siteName(tab.linkedBrowser?.currentURI?.spec ?? "") || tab.label;
      const icon = pill.querySelector(".lima-call-icon");
      icon.style.backgroundImage = tab.image ? `url("${String(tab.image).replace(/["\\\n]/g, encodeURIComponent)}")` : "";
      // No icon of its own: a plain globe.
      icon.toggleAttribute("data-generic", !tab.image);
      pill.querySelector(".lima-call-name").textContent = name;
      const parts = [call.screen === "on" && "Sharing screen", mic && (mic === "on" ? "Mic on" : "Muted"), camera && (camera === "on" ? "Camera on" : "Camera off")].filter(Boolean);
      pill.querySelector(".lima-call-state").textContent = parts.join(" · ");
      pill.querySelector(".lima-call-open").setAttribute("aria-label", `Go to the call on ${name}`);
      pill.querySelector(".lima-call-open").title = `Go to the call on ${name}`;
      const micButton = pill.querySelector('[data-device="microphone"]');
      micButton.hidden = !mic;
      micButton.setAttribute("aria-pressed", String(mic === "off"));
      micButton.title = mic === "off" ? "Unmute" : "Mute";
      micButton.setAttribute("aria-label", micButton.title);
      micButton.querySelector(".lima-glyph").style.maskImage = `url("${ICON(mic === "off" ? "mic-off" : "mic")}")`;
      const cameraButton = pill.querySelector('[data-device="camera"]');
      cameraButton.hidden = !camera;
      cameraButton.setAttribute("aria-pressed", String(camera === "off"));
      cameraButton.title = camera === "off" ? "Turn camera on" : "Turn camera off";
      cameraButton.setAttribute("aria-label", cameraButton.title);
      cameraButton.querySelector(".lima-glyph").style.maskImage = `url("${ICON(camera === "off" ? "camera-off" : "camera")}")`;
      pill.toggleAttribute("data-muted", mic === "off");
    };

    const make = call => {
      const { tab } = call;
      const toggle = device => event => {
        event.stopPropagation();
        const current = liveCalls(win).find(item => item.tab === tab)?.[device];
        if (current && setMuted(tab, device, current === "on")) refresh();
      };
      const pill = el(doc, "div", { class: "lima-call-pill", role: "group", hidden: true },
        el(doc, "button", { type: "button", class: "lima-call-open", onclick: () => { if (tab.isConnected) win.gBrowser.selectedTab = tab; } },
          el(doc, "span", { class: "lima-call-icon", "aria-hidden": "true" }, glyph(doc, "web")),
          el(doc, "span", { class: "lima-call-text" }, el(doc, "span", { class: "lima-call-name" }), el(doc, "span", { class: "lima-call-state" }))),
        el(doc, "button", { type: "button", class: "lima-call-toggle", "data-device": "microphone", onclick: toggle("microphone") }, glyph(doc, "mic")),
        el(doc, "button", { type: "button", class: "lima-call-toggle", "data-device": "camera", onclick: toggle("camera") }, glyph(doc, "camera")));
      pill.limaTab = tab;
      return pill;
    };

    const refresh = () => {
      if (win.closed) return;
      const calls = liveCalls(win).filter(call => !call.tab.selected);
      const shown = new Set(calls.map(call => call.tab));
      for (const [tab, pill] of pills) {
        if (shown.has(tab)) continue;
        pills.delete(tab);
        sinkAway(pill, { flow: true, gap: 4, done: () => pill.remove() });
      }
      if (!calls.length) return;
      const parent = host();
      if (!parent) return;
      for (const call of calls) {
        let pill = pills.get(call.tab);
        if (!pill) {
          pill = make(call);
          pills.set(call.tab, pill);
          parent.append(pill);
          paint(pill, call);
          popIn(pill, { flow: true, gap: 4 });
        } else paint(pill, call);
      }
    };
    let queued = false;
    const soon = () => {
      if (queued) return;
      queued = true;
      win.requestAnimationFrame(() => { queued = false; refresh(); });
    };
    const container = win.gBrowser.tabContainer;
    container.addEventListener("TabSelect", soon);
    container.addEventListener("TabClose", soon);
    container.addEventListener("TabAttrModified", event => {
      if (event.detail?.changed?.some(name => ["sharing", "image", "label"].includes(name))) soon();
    });
    // Gecko announces every change to what pages capture, including mutes.
    const observer = { observe: () => soon() };
    Services.obs.addObserver(observer, "recording-device-events");
    win.addEventListener("unload", () => Services.obs.removeObserver(observer, "recording-device-events"), { once: true });
    win.limaRefreshCalls = refresh;
    refresh();
  },
};
