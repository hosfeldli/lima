/* Settings for round 8's reliability features:
 * - About → Diagnostics and support → Features: every feature flag, where
 *   its state comes from (default, beta, this Mac, the remote switch or an
 *   error boundary), this Mac's override, the channel and this Mac's code;
 *   features switched off after repeated errors, with Turn Back On; how
 *   this launch started (safe start).
 * - Data → Before updates: snapshots of the store, folders and session
 *   taken before each update or data migration (the last three), with
 *   Restore. */
import { bridge, call, el, errorText } from "./lib.js";

const RELIABILITY_SOURCES = { default: "Default", beta: "Beta channel", override: "Set on this Mac", remote: "Remote switch", boundary: "Switched off after errors" };

function reliabilityAsk(action, data = {}) {
  return bridge.browser("reliability", { action, ...data });
}

export function reliabilityFlagSettings() {
  const list = el("ul", { class: "diagnostics-list reliability-flags", "aria-label": "Feature flags" });
  const off = el("ul", { class: "diagnostics-list reliability-off", "aria-label": "Features switched off" });
  const facts = el("p", { class: "muted reliability-facts" });
  const status = el("p", { class: "muted", role: "status" });
  const channel = el("select", { "aria-label": "Channel", onchange: () => reliabilityAsk("setChannel", { channel: channel.value }).then(paint, fail) },
    el("option", { value: "stable", text: "Stable" }), el("option", { value: "beta", text: "Beta" }));
  const fail = error => { status.textContent = errorText(error); };
  function paint(state) {
    if (!state) return;
    channel.value = state.channel;
    list.replaceChildren(...state.flags.map(flag => {
      const choice = el("select", { "aria-label": `${flag.title}: on this Mac`, "data-flag": flag.name,
        onchange: () => reliabilityAsk("setFlag", { name: flag.name, value: choice.value === "default" ? null : choice.value === "on" }).then(paint, fail) },
        el("option", { value: "default", text: "Automatic" }), el("option", { value: "on", text: "On" }), el("option", { value: "off", text: "Off" }));
      choice.value = flag.source === "override" ? (flag.enabled ? "on" : "off") : "default";
      return el("li", { "data-flag": flag.name, "data-state": flag.enabled ? "on" : "off", "data-source": flag.source },
        el("div", { class: "row" }, el("strong", { text: flag.title }), el("span", { class: "spacer" }),
          el("span", { class: `badge ${flag.enabled ? "ok" : ""}`, text: flag.enabled ? "On" : "Off" }), choice),
        el("span", { class: "muted", text: `${flag.name} · ${RELIABILITY_SOURCES[flag.source] ?? flag.source}${flag.beta ? " · beta" : ""}` }));
    }));
    off.replaceChildren(...state.switchedOff.map(item => el("li", { "data-feature": item.feature },
      el("div", { class: "row" }, el("strong", { text: item.feature }), el("span", { class: "spacer" }),
        el("button", { class: "ghost", onclick: () => reliabilityAsk("turnOn", { feature: item.feature }).then(paint, fail) }, "Turn Back On")),
      el("span", { class: "muted", text: `Switched off ${new Date(item.at).toLocaleString()} after repeated errors: ${item.error}` }))));
    if (!state.switchedOff.length) off.replaceChildren(el("li", { class: "muted", text: "No feature has been switched off." }));
    const safe = state.safeStart?.safe;
    facts.replaceChildren(
      el("span", { text: `This Mac's code: ` }), el("code", { class: "reliability-mac", text: state.macCode }),
      el("span", { text: ` · Build ${state.build || "development"} · ${state.switchSerial == null ? "No remote switch received" : `Remote switch #${state.switchSerial}`}` }),
      state.disabledRules?.length ? el("span", { text: ` · ${state.disabledRules.length} cleanup rule${state.disabledRules.length === 1 ? "" : "s"} switched off` }) : null,
      safe ? el("strong", { class: "reliability-safe", text: " · This launch is a safe start: Lima's features are off." }) : null,
      state.skippedSteps?.length ? el("span", { text: ` · Skipped at startup: ${state.skippedSteps.join(", ")}` }) : null);
    status.textContent = "";
  }
  reliabilityAsk("status").then(paint, fail);
  return el("div", { class: "reliability-settings" },
    el("p", { class: "muted", text: "Lima's newer features each have a switch. Automatic follows Lima's default, the beta channel and Lima's signed remote switch, which can turn a feature off for everyone if it misbehaves. To have a feature turned on for only this Mac, give Lima this Mac's code; nothing is sent to learn it." }),
    el("label", { class: "row" }, "Channel", channel),
    list,
    el("h4", { text: "Switched off after errors" }),
    off,
    facts,
    status);
}

export function reliabilitySnapshotSettings() {
  const list = el("ul", { class: "backup-list reliability-snapshots" });
  const status = el("p", { class: "muted", role: "status" });
  const when = ms => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  async function draw() {
    let snapshots = [];
    try { snapshots = await call("storage.safetySnapshots"); } catch (error) { status.textContent = errorText(error); }
    list.replaceChildren(...snapshots.map(snapshot => el("li", { class: "row", "data-snapshot": snapshot.id },
      el("span", { text: `${when(snapshot.createdAt)}: ${snapshot.label}` }),
      el("span", { class: "spacer" }),
      el("button", { class: "ghost", onclick: async () => {
        if (!confirm(`Put back your notes, folders and tabs as they were ${when(snapshot.createdAt)}, ${snapshot.label.toLowerCase()}? Lima restarts to do it; what you have now is kept as a backup.`)) return;
        try { await reliabilityAsk("restoreSnapshot", { id: snapshot.id }); status.textContent = "Restarting to restore…"; }
        catch (error) { status.textContent = errorText(error); }
      } }, "Restore…"))));
    if (!snapshots.length) list.replaceChildren(el("li", { class: "muted", text: "Lima takes one before each update or data migration and keeps the last three." }));
  }
  draw();
  return el("div", {},
    el("p", { class: "muted", text: "Before each update or change to how Lima stores your data, Lima keeps a copy of your encrypted notes and settings, your folders and your open tabs. The last three are here." }),
    list, status);
}
