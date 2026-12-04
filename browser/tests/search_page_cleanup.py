#!/usr/bin/env python3
"""Search-page cleanup removes ads and AI answers and never a real result.

Each page in fixtures/search-pages marks what cleanup must hide
(data-expect="hide") and keep (data-expect="keep"), including real results
whose titles or labels read like an AI block's heading ("AI Overview",
"Copilot", "Summarizer") and navigation tabs such as Google's "AI Mode".

    python3 browser/tests/search_page_cleanup.py build/Lima.app
"""
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima, run_script

PAGES = Path(__file__).resolve().parent / "fixtures" / "search-pages"

CHECK = """
const [pages] = arguments;
const done = arguments[arguments.length - 1];
const { sweepAI, isHidden, countHidden } = ChromeUtils.importESModule("resource://lima/actors/LimaSearchCleanChild.sys.mjs");
const out = {};
try {
  for (const [engine, html] of Object.entries(pages)) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    sweepAI(doc, engine);
    const wrong = [];
    for (const node of doc.querySelectorAll("[data-expect]")) {
      const hidden = isHidden(node, engine);
      const want = node.getAttribute("data-expect") === "hide";
      if (hidden !== want) wrong.push(`${want ? "kept" : "hid"}: ${node.textContent.replace(/\\s+/g, " ").trim().slice(0, 70)}`);
    }
    // With cleanup off, nothing is hidden.
    const off = new DOMParser().parseFromString(html, "text/html");
    const offHidden = [...off.querySelectorAll("[data-expect]")].filter(node => isHidden(node, engine, { ai: false, ads: false }));
    out[engine] = { wrong, offHidden: offHidden.length, counts: countHidden(doc, engine, { ai: true, ads: true, shorts: false }),
      expected: doc.querySelectorAll("[data-expect]").length };
  }
  done(out);
} catch (error) { done({ error: String(error), stack: error.stack }); }
"""


def main():
    app = Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app").resolve()
    pages = {path.stem: path.read_text() for path in sorted(PAGES.glob("*.html"))}
    failures = []
    with tempfile.TemporaryDirectory(prefix="lima-search-clean-") as temp:
        lima = Lima(app, Path(temp))
        lima.start()
        try:
            result = run_script(lima.send, "chrome", CHECK, [pages])
            if "error" in result:
                raise RuntimeError(result)
            for engine, seen in result.items():
                for problem in seen["wrong"]:
                    failures.append(f"{engine}: {problem}")
                if seen["offHidden"]:
                    failures.append(f"{engine}: {seen['offHidden']} hidden with cleanup off")
                if seen["expected"] < 5:
                    failures.append(f"{engine}: fixture has only {seen['expected']} marked blocks")
                print(f"{engine}: {seen['expected']} blocks checked, hidden {seen['counts']}")
        finally:
            lima.shut_down()
    if failures:
        print("FAIL\n" + "\n".join(failures))
        sys.exit(1)
    print(f"PASS: {len(pages)} search engines, no real result hidden")


if __name__ == "__main__":
    main()
