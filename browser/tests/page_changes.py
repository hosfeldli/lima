#!/usr/bin/env python3
"""What changed since your last visit (J3) in packaged Lima.

With the switch on for a site you chose, a first visit keeps the page's
paragraph fingerprint (hashes and first words, sealed in the runtime). After
the page changes one paragraph, the next visit underlines exactly that
paragraph in lime and shows a small bar at the bottom left; Dismiss takes
the underline and the bar away. A site you didn't choose gets nothing, and
nothing is kept for it, nor for a private window.

    python3 browser/tests/page_changes.py build/Lima.app
"""
from pathlib import Path
import sys

from recall_fixture import COMMON, check, content, lima_with_site, run_script

FIRST = COMMON + r"""
const [news, otherNews] = arguments;
run(async () => {
  await ready();
  Services.prefs.setBoolPref("lima.recall.changes", true);
  Services.prefs.setStringPref("lima.recall.changeSites", "127.0.0.1");
  const out = { configured: !!(await configured(settings => settings.changes === true)) };
  await open(news);
  out.kept = !!(await until(async () => (await bridge("recall.prints.get", { url: news }))?.paragraphs?.length, 10000));
  out.paragraphs = (await bridge("recall.prints.get", { url: news }))?.paragraphs?.length;
  await open(otherNews);
  const privateWin = OpenBrowserWindow({ private: true });
  await until(() => privateWin.gBrowser && privateWin.document.readyState === "complete", 15000);
  await wait(800);
  Services.prefs.setStringPref("lima.recall.changeSites", "127.0.0.1,localhost");
  await open(news.replace("/news", "/news?private"), { win: privateWin });
  await wait(3000);
  privateWin.close();
  Services.prefs.setStringPref("lima.recall.changeSites", "127.0.0.1");
  await wait(2500);
  out.otherKept = !!(await bridge("recall.prints.get", { url: otherNews }));
  out.privateKept = !!(await bridge("recall.prints.get", { url: news.replace("/news", "/news?private") }));
  return out;
});
"""

SECOND = COMMON + r"""
const [news, otherNews] = arguments;
run(async () => {
  const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs");
  const tab = await open(news);
  const other = await open(otherNews);
  await wait(3500);
  gBrowser.selectedTab = tab;
  return { handle: NavigableManager.getIdForBrowser(tab.linkedBrowser), other: NavigableManager.getIdForBrowser(other.linkedBrowser) };
});
"""

MARKS = r"""
const done = arguments[arguments.length - 1];
const marks = [...document.querySelectorAll("[data-lima-changed]")];
const host = document.getElementById("lima-changed-bar");
const root = host?.openOrClosedShadowRoot;
const style = marks[0] ? getComputedStyle(marks[0]) : null;
const out = { marks: marks.map(node => node.textContent.slice(0, 60)), bar: root?.querySelector(".text")?.textContent ?? null,
  underline: style ? `${style.textDecorationLine} ${style.textDecorationColor}` : null,
  barLeft: host ? host.getBoundingClientRect().left : null };
root?.querySelector(".dismiss")?.click();
setTimeout(() => {
  out.afterDismiss = { marks: document.querySelectorAll("[data-lima-changed]").length, bar: !!document.getElementById("lima-changed-bar") };
  done(out);
}, 200);
"""

PLAIN = r"""
const done = arguments[arguments.length - 1];
done({ marks: document.querySelectorAll("[data-lima-changed]").length, bar: !!document.getElementById("lima-changed-bar") });
"""


def main(app):
    with lima_with_site(app, "lima-page-changes-") as (lima, site):
        news, other = site.url("/news"), site.url("/news", "localhost")
        first = run_script(lima.send, "chrome", FIRST, [news, other])
        site.version = 2
        second = run_script(lima.send, "chrome", SECOND, [news, other])
        marks = content(lima, second["handle"], MARKS, system=True)
        plain = content(lima, second["other"], PLAIN, system=True)
        result = {"first": first, "marks": marks, "other": plain}
        check(result, [
            (first.get("configured") and first.get("kept") and first.get("paragraphs") == 4, f"the first visit didn't keep the fingerprint: {first}"),
            (not first.get("otherKept"), "a site you didn't choose got a fingerprint"),
            (not first.get("privateKept"), "a private window's page got a fingerprint"),
            (len(marks.get("marks", [])) == 1 and marks["marks"][0].startswith("The council approved"), f"the changed paragraph wasn't the one underlined: {marks.get('marks')}"),
            ("underline" in (marks.get("underline") or "") and "166, 200, 74" in (marks.get("underline") or ""), f"the underline isn't lime: {marks.get('underline')}"),
            (marks.get("bar") == "1 paragraph changed since your last visit" and (marks.get("barLeft") or 999) < 40, f"no bar at the bottom left: {marks}"),
            (marks.get("afterDismiss") == {"marks": 0, "bar": False}, f"Dismiss left marks: {marks.get('afterDismiss')}"),
            (plain == {"marks": 0, "bar": False}, f"a site you didn't choose was marked: {plain}"),
        ])
        print("What changed since your last visit underlined exactly the changed paragraph, only where you chose, and Dismiss cleared it.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
