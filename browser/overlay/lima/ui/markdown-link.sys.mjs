/* The address in a Markdown link Lima writes, `[label](address)`. Notes read
 * a link's address up to the first ")" or space, so an address holding
 * either (Wikipedia's "Swift_(programming_language)", a page a local app
 * shares) would end early and the rest would become Markdown of its own.
 * Percent-encoding ( ) < > and whitespace keeps it one address that still
 * opens the same page. Pure; browser/tests/markdown-link.test.mjs. */

const ENCODED = { "(": "%28", ")": "%29" };

/** `url` safe inside `[…](here)`. */
export function linkTarget(url) {
  return String(url ?? "").replace(/[()<>\s]/g, char => ENCODED[char] ?? encodeURIComponent(char));
}
