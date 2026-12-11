/* Risky file work, isolated. Lima's document viewers never parse a file in
 * the browser: ZIP, EPUB, Excel and iWork archives, Word/RTF/OpenDocument
 * conversion and pictures Gecko can't decode go to `lima-host isolate`,
 * which opens the one file it is given, locks itself into a macOS sandbox
 * (no network, no other files, no child processes, no writing) with time
 * and memory limits, and answers with JSON. A helper that crashes, hangs
 * or balloons is stopped and reported as a plain error; the browser carries
 * on. See native/Sources/LimaRuntime/Isolation.swift. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const MAX_OUTPUT = 400_000_000;

function hostPath() {
  const file = Services.dirsvc.get("GreBinD", Ci.nsIFile);
  file.append("lima-host");
  return file.path;
}

/** Plain words for how the helper ended. */
export function failureMessage(exitCode, timedOut) {
  if (timedOut || exitCode === 71) return "Lima stopped reading this file because it took too long.";
  if (exitCode === 70) return "Lima stopped reading this file because it needed too much memory.";
  if (exitCode === 72) return "Lima's file helper couldn't lock itself down, so it didn't read the file.";
  return "Lima stopped reading this file because its reader crashed.";
}

/**
 * Runs `job` on the file at `path` in the isolated helper and returns its
 * result. `seconds` and `memoryMB` bound the helper; the browser kills it
 * a little after `seconds` if it hasn't stopped itself.
 */
export async function isolate(job, path, args = {}, { seconds = 30, memoryMB = 1500 } = {}) {
  const proc = await lazy.Subprocess.call({
    command: hostPath(),
    arguments: ["isolate", job, "--path", path, "--args", JSON.stringify(args), "--seconds", String(seconds), "--memory-mb", String(memoryMB)],
    environment: { PATH: "/usr/bin:/bin", TMPDIR: "/private/var/empty" },
    environmentAppend: false,
    stderr: "pipe",
  });
  const chunks = [];
  let size = 0;
  const reading = (async () => {
    for (let chunk; (chunk = await proc.stdout.readString());) {
      size += chunk.length;
      if (size > MAX_OUTPUT) { await proc.kill().catch(() => {}); break; }
      chunks.push(chunk);
    }
  })().catch(() => {});
  const draining = (async () => { while (await proc.stderr.readString()); })().catch(() => {});
  let timer;
  const late = new Promise(resolve => { timer = lazy.setTimeout(() => resolve(null), (seconds + 5) * 1000); });
  const result = await Promise.race([proc.wait(), late]);
  lazy.clearTimeout(timer);
  if (!result) {
    await proc.kill().catch(() => {});
    throw new Error(failureMessage(-1, true));
  }
  await reading;
  await draining;
  if (result.exitCode !== 0) throw new Error(failureMessage(result.exitCode, false));
  let reply;
  // The answer is the helper's first line; frameworks may print after it.
  try { reply = JSON.parse(chunks.join("").split("\n", 1)[0]); } catch { throw new Error("Lima's file helper gave an answer Lima couldn't read."); }
  if (!reply?.ok) throw new Error(String(reply?.error || "Lima couldn't read this file."));
  return reply.result;
}

/** Bytes from base64 (the helper's form for binary entries). */
export function fromBase64(text) {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export const LimaIsolate = {
  isolate,

  /** A ZIP's files: [{ name, size, packed }]. */
  async zipList(path) {
    return (await isolate("zip.list", path)).entries ?? [];
  },

  /** Named entries of a ZIP as text (`{ text: true }`) or bytes; a missing entry is left out. */
  async zipRead(path, names, { text = false, limit } = {}) {
    const result = await isolate("zip.read", path, { names, text, ...(limit ? { limit } : {}) });
    const entries = new Map();
    for (const [name, value] of Object.entries(result.entries ?? {})) entries.set(name, text ? value : fromBase64(value));
    return entries;
  },

  /** Word, RTF, OpenDocument, WordML or a web archive as HTML. */
  async documentHTML(path, format) {
    return (await isolate("document.html", path, { format }, { seconds: 40 })).html;
  },

  /** Any picture ImageIO reads, as PNG bytes no longer than `maxSide` on a side. */
  async imagePNG(path, maxSide = 4096) {
    const result = await isolate("image.png", path, { maxSide }, { seconds: 30, memoryMB: 2000 });
    return { png: fromBase64(result.png), width: result.width, height: result.height };
  },
};
