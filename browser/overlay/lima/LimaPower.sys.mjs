/* Low-power awareness: on battery or in Low Power Mode, Lima unloads idle
 * background tabs sooner (LimaMemory), and pauses Browsing Rewind's page
 * pictures (the music notes keep going). It says so once, in a toast, the first time
 * it starts saving in a session. Settings → Browsing → Advanced turns it off
 * (`lima.power.saveOnBattery`).
 *
 * The power state comes from the runtime (`system.power`, IOKit and
 * ProcessInfo) when a window opens or comes forward: nothing polls. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
});

export const SAVE_PREF = "lima.power.saveOnBattery";
export const POWER_TOPIC = "lima-power-changed";
/** With no unload time set, idle tabs unload after this long while saving. */
export const SAVING_UNLOAD_MINUTES = 30;

const state = { onBattery: false, lowPower: false, saving: false, told: false, checkedAt: 0 };

/** How long a tab waits before it unloads (ms), with your setting `after`
 * (0 for never) and whether the Mac is saving power. Saving halves your
 * setting (not below 5 minutes), or uses 30 minutes when none is set. */
export function unloadAfterWhileSaving(after, saving) {
  if (!saving) return after;
  if (!after) return SAVING_UNLOAD_MINUTES * 60_000;
  return Math.max(5 * 60_000, Math.round(after / 2));
}

/** The one-time words for the toast. */
export function savingWords({ onBattery, lowPower }) {
  return { title: lowPower ? "Low Power Mode: saving energy" : "On battery: saving energy",
    detail: "Idle tabs unload sooner and page pictures pause" };
}

export const LimaPower = {
  /** Whether Lima is saving power now (and allowed to). */
  saving() {
    return state.saving && Services.prefs.getBoolPref(SAVE_PREF, true);
  },

  state() { return { ...state, saving: this.saving() }; },

  /** Asks the runtime, at most every 20 s; tells LimaMemory and the rest. */
  async refresh(win = null, { force = false } = {}) {
    if (!force && Date.now() - state.checkedAt < 20_000) return this.saving();
    state.checkedAt = Date.now();
    let answer = null;
    try { answer = await lazy.LimaBridge.request("system.power"); } catch { return this.saving(); }
    if (!answer || typeof answer !== "object") return this.saving();
    // Headless test runs on a laptop shouldn't get a toast they didn't ask for.
    this.apply(answer, Services.env.get("MOZ_HEADLESS") ? null : win);
    return this.saving();
  },

  /** Takes a power state ({ onBattery, lowPower, saving }); tests call it directly. */
  apply(answer, win = null) {
    const was = this.saving();
    state.onBattery = !!answer.onBattery;
    state.lowPower = !!answer.lowPower;
    state.batteryPercent = typeof answer.batteryPercent === "number" ? answer.batteryPercent : null;
    state.saving = !!answer.saving;
    const now = this.saving();
    if (now === was) return;
    Services.obs.notifyObservers(null, POWER_TOPIC, now ? "saving" : "normal");
    if (now && !state.told && win && !win.closed) {
      state.told = true;
      lazy.showToast(win, { ...savingWords(state), actions: [["Settings", () =>
        lazy.LimaTabs.openOrFocus(win, "about:lima?view=integrations&section=browsing")]] });
    }
  },

  install(win) {
    if (win.limaPower) return;
    win.limaPower = true;
    // When the window comes forward (you may have unplugged meanwhile).
    const check = () => this.refresh(win).catch(() => {});
    win.addEventListener("activate", check);
    win.setTimeout(check, 3000);
    win.addEventListener("unload", () => win.removeEventListener("activate", check), { once: true });
    if (!state.observing) {
      state.observing = true;
      Services.prefs.addObserver(SAVE_PREF, () => Services.obs.notifyObservers(null, POWER_TOPIC, this.saving() ? "saving" : "normal"));
    }
  },
};
