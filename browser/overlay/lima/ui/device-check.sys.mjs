/* What a failed camera or microphone test means. Pure (no Gecko APIs), so
 * `browser/tests` runs it in Node. `access` is macOS's answer for Lima. */
export function deviceFailure(name, access) {
  switch (name) {
    case "NotFoundError":
    case "OverconstrainedError":
      return "None found. Check that it's connected, then try again.";
    case "NotAllowedError":
    case "SecurityError":
      if (access === "denied") return "macOS blocks Lima from using it. Allow Lima in System Settings → Privacy & Security.";
      if (access === "restricted") return "A policy on this Mac blocks it.";
      return access === "allowed" ? "Not allowed in Lima. macOS allows it, so choose Allow when Lima asks."
        : "Not allowed. Choose Allow when Lima and macOS ask.";
    case "NotReadableError":
      return "Found, but it couldn't start. Another app may be using it.";
    case "AbortError":
      return "The browser couldn't start it. Try again, or restart Lima.";
    default:
      return `It didn't work (${name || "unknown error"}).`;
  }
}
