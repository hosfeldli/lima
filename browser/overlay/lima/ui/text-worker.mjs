/* Runs the slow or risky parts of the formatter (ui/formatter.sys.mjs) off
 * the main thread: regular expressions, which LimaFormatter stops after a
 * time limit, and file hashes, fed in chunks. */
import { createHash, regexMatches } from "./formatter.sys.mjs";

let hashers = null;

self.onmessage = ({ data }) => {
  try {
    switch (data?.type) {
      case "regex":
        self.postMessage({ ok: true, result: regexMatches(data.pattern, data.flags, data.text, { replace: data.replace ?? null }) });
        break;
      case "hash-start":
        hashers = data.algorithms.map(name => [name, createHash(name)]);
        self.postMessage({ ok: true });
        break;
      case "hash-chunk":
        for (const [, hash] of hashers) hash.update(new Uint8Array(data.bytes));
        self.postMessage({ ok: true });
        break;
      case "hash-end":
        self.postMessage({ ok: true, result: Object.fromEntries(hashers.map(([name, hash]) => [name, hash.digest()])) });
        hashers = null;
        break;
      default:
        self.postMessage({ ok: false, error: "Unknown request." });
    }
  } catch (error) {
    self.postMessage({ ok: false, error: String(error?.message ?? error) });
  }
};
