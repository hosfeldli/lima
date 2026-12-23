/* What Lima's browser side can tell about itself, for Settings → Help. It only
 * reads: no page, address, tab or note is included, no device is opened and
 * nothing is sent. A check that can't be made is "unknown", never "ok". */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaPasswords: "resource://lima/LimaPasswords.sys.mjs",
  LimaStartup: "resource://lima/LimaStartup.sys.mjs",
  LimaSpeed: "resource://lima/LimaSpeed.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
});

const PERMISSION = { 0: "notAsked", 1: "restricted", 2: "denied", 3: "allowed" };

/** macOS's answer for Lima, read without asking for access. */
export function macPermissions() {
  try {
    const service = Cc["@mozilla.org/ospermissionrequest;1"].getService(Ci.nsIOSPermissionRequest);
    const camera = {}, microphone = {};
    service.getMediaCapturePermissionState(camera, microphone);
    return { camera: PERMISSION[camera.value] ?? "unknown", microphone: PERMISSION[microphone.value] ?? "unknown" };
  } catch {
    return { camera: "unknown", microphone: "unknown" };
  }
}

/** Reset only Lima's media decisions. Call from the visible Help card after confirmation. */
export async function resetMediaPermissions() {
  const failed = [];
  for (const [service, label] of [["Camera", "camera"], ["Microphone", "microphone"], ["ScreenCapture", "screen recording"]]) {
    try {
      const process = await lazy.Subprocess.call({
        command: "/usr/bin/tccutil", arguments: ["reset", service, "dev.lima.browser"],
      });
      const { exitCode } = await process.wait();
      if (exitCode !== 0) failed.push(label);
    } catch {
      failed.push(label);
    }
  }
  return failed;
}

async function check(id, name, run) {
  try {
    return { id, name, ...(await run()) };
  } catch (error) {
    return { id, name, state: "unknown", detail: `Couldn't check: ${error.message ?? error}` };
  }
}

const ACCESS = { notAsked: "macOS hasn't asked about it yet", allowed: "macOS allows it", denied: "macOS blocks it",
  restricted: "a policy on this Mac blocks it", unknown: "macOS access unknown" };

function media(id, name, kind, win) {
  return check(id, name, async () => {
    const devices = await win.navigator.mediaDevices.enumerateDevices();
    const found = devices.some(device => device.kind === kind);
    const access = macPermissions()[id];
    const blocked = ["denied", "restricted"].includes(access);
    return { state: blocked ? "bad" : !found ? "warn" : access === "unknown" ? "unknown" : access === "notAsked" ? "warn" : "ok",
      detail: `${found ? "Detected" : "None detected"}; ${ACCESS[access]}.`, access, found };
  });
}

export const LimaDiagnostics = {
  collect(win) {
    return Promise.all([
      check("engine", "Browser engine", () => ({ state: "ok", detail: `Gecko ${Services.appinfo.platformVersion}, build ${Services.appinfo.appBuildID}` })),
      check("startup", "Startup", () => {
        const failures = lazy.LimaStartup.failures;
        return { state: failures.length ? "bad" : "ok", detail: failures.length ? failures.join("; ") : "Every step finished." };
      }),
      check("links", "Links from other apps", () => {
        const { gZenSpaceRoutingManager } = ChromeUtils.importESModule("resource:///modules/zen/spacerouting/ZenSpaceRoutingManager.sys.mjs");
        const ready = gZenSpaceRoutingManager.routeUri("https://example.com/", { fromExternal: true }) === "most-recent-space";
        return { state: ready ? "ok" : "bad", detail: ready ? "Lima handles them." : "Zen's small window opens them before Lima can." };
      }),
      check("location", "Location", () => ChromeUtils.importESModule("resource://lima/LimaLocation.sys.mjs").LimaLocation.diagnostics()),
      media("microphone", "Microphone", "audioinput", win),
      media("camera", "Camera", "videoinput", win),
      check("passwords", "Apple Passwords", async () => {
        const { available, reason, enabled } = await lazy.LimaPasswords.status();
        return { state: available ? "ok" : "warn", detail: available ? (enabled ? "On." : "Available, and off.")
          : reason === "approval" ? "Waiting for Apple's approval, so it's off." : "This Mac has no Passwords helper." };
      }),
      check("session", "Saved tabs", async () => {
        await lazy.SessionStore.promiseInitialized;
        // Every session file read back (LimaSessionRepair, self-repair at launch).
        const { LimaSessionRepair } = ChromeUtils.importESModule("resource://lima/LimaSessionRepair.sys.mjs");
        const { present, damaged, last } = await LimaSessionRepair.describe();
        if (damaged.length) return { state: "bad", detail: `Damaged: ${damaged.join(", ")}.` };
        if (last?.note) return { state: "warn", detail: last.note };
        return present ? { state: "ok", detail: `${present} saved ${present === 1 ? "copy reads" : "copies read"} back whole.` }
          : { state: "unknown", detail: "No recovery copy yet. Lima saves one soon after it starts." };
      }),
    ]).then(list => {
      // Speed and network (round 8): sites only, never addresses.
      try { return [...list, ...lazy.LimaSpeed.diagnostics()]; } catch { return list; }
    });
  },
};
