/* Lima's unlock card: Touch ID inside a card of Lima's own, centred over
 * the window that asked, with "Use PIN" and "Use Mac Password" in the same
 * card, instead of macOS's sheet. The Lock, PIN settings,
 * locked notes and the vault all ask through it.
 *
 * Gecko can't draw AppKit views, so the runtime starts Lima's helper app to
 * show it (`security.auth.present`; native/Sources/LimaHost/UnlockCardPanel
 * .swift). The card takes the keyboard while it shows and gives it back to
 * this window when it closes, so "Use PIN" lands in the page's PIN dots.
 *
 * Only a build without the helper (or a runtime that isn't running) falls
 * back to macOS's own prompt, so Touch ID or the Mac's password always
 * unlocks. Tests stand in for the card in the runtime (see
 * UnlockCardPresenter.standIn), never here. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
});

/** Where the card goes: the window's frame in Gecko's screen points. */
export function windowFrame(win) {
  try {
    const frame = { x: win.screenX, y: win.screenY, width: win.outerWidth, height: win.outerHeight };
    return Object.values(frame).every(Number.isFinite) && frame.width > 0 && frame.height > 0 ? frame : null;
  } catch {
    return null;
  }
}

/** macOS's own prompt, only when Lima's card can't be shown. */
async function systemPrompt(win, reason) {
  const reauth = Cc["@mozilla.org/security/osreauthenticator;1"]?.getService(Ci.nsIOSReauthenticator);
  if (!reauth) throw new Error("This Mac can't confirm it's you.");
  const result = await reauth.asyncReauthenticateUser(reason, "Lima", win);
  return Array.isArray(result) ? !!result[0] : !!result;
}

/** What a method that needs you takes after the card said yes: the
 * runtime's one-time grant, or `deviceOwner` after macOS's own prompt (the
 * runtime accepts that only when its card was unavailable). */
export function ownerProof(answer) {
  return answer?.grant ? { grant: answer.grant } : { deviceOwner: true };
}

const REASONS = { unlock: "unlock Lima", censor: "unlock Lima", settings: "change Lima's PIN", sharing: "share with your paired Macs" };

export const LimaUnlockCard = {
  ownerProof,

  /**
   * Asks in Lima's card. Resolves to { result, method?, message? }:
   * "authenticated" (method "touchid" or "password"), "pin" (you chose the
   * PIN: focus the dots) or "cancelled". The runtime clears wrong-PIN
   * waits itself when it's you.
   */
  async confirm(win, { purpose = "unlock", allowPIN = false, detail } = {}) {
    let answer = null;
    try {
      answer = await lazy.LimaBridge.request("security.auth.present", {
        purpose, allowPIN: !!allowPIN, detail, frame: windowFrame(win), pid: Services.appinfo.processID,
      });
    } catch (error) {
      answer = { result: "unavailable", message: error?.message };
    }
    if (answer?.result !== "unavailable") {
      return { result: answer?.result ?? "cancelled", method: answer?.method, message: answer?.message, grant: answer?.grant, resume: answer?.resume };
    }
    // No card in this build: macOS's prompt, so you're never locked out.
    const ok = await systemPrompt(win, REASONS[purpose] ?? REASONS.unlock);
    return ok ? { result: "authenticated", method: "system", fallback: true } : { result: "cancelled" };
  },
};
