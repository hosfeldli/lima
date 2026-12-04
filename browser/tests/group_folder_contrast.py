#!/usr/bin/env python3
"""Temporary groups and folders are easy to tell apart, in light and dark.

Measures the sidebar as drawn: a folder row has its folder glyph and
disclosure chevron and full-strength label text; a temporary group row has
neither glyph, a quieter label in the section style, and sits below the
Tabs header. Reports each label's contrast against the sidebar and the
contrast between the two labels, and fails if a group could pass for a
folder (no visible marker apart, or a label under WCAG AA 4.5:1).

  python3 browser/tests/group_folder_contrast.py build/Lima.app [screenshot-dir]
"""
import base64
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima

SCENE = r"""
const done = arguments[arguments.length - 1];
const [THEME] = arguments[0] ? [arguments[0]] : [arguments[0]];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const space = gZenWorkspaces.activeWorkspace;
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const add = (url, title) => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true, lazyTabTitle: title });
    tab.setAttribute("zen-workspace-id", space);
    return tab;
  };
  if (!window.__scene) {
    const folder = gZenFolders.createFolder([add("https://a.example/", "Inside folder")], { label: "Folder", workspaceId: space });
    const loose = [add("https://b.example/", "Inside group"), add("https://c.example/", "Also in group")];
    const group = gBrowser.addTabGroup(loose, { label: "Group", color: "gray", insertBefore: loose[0] });
    window.__scene = { folder, group };
  }
  Services.prefs.setStringPref("lima.theme", THEME);
  await wait(900);
  const { folder, group } = window.__scene;
  const rgb = text => (text.match(/[\d.]+/g) ?? []).slice(0, 4).map(Number);
  const lum = ([r, g, b]) => { const f = c => { c /= 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return Math.round((x + .05) / (y + .05) * 100) / 100; };
  // The sidebar's own background, the first opaque one up from the row.
  const backdrop = node => {
    for (let at = node; at; at = at.parentElement) {
      const color = rgb(getComputedStyle(at).backgroundColor);
      if (color.length >= 3 && (color[3] ?? 1) > 0.5) return color.slice(0, 3);
    }
    return THEME === "dark" ? [30, 30, 30] : [255, 255, 255];
  };
  const blend = (fg, bg) => fg.length > 3 && fg[3] < 1 ? fg.slice(0, 3).map((c, i) => c * fg[3] + bg[i] * (1 - fg[3])) : fg.slice(0, 3);
  const describe = node => {
    const label = node.querySelector(".tab-group-label");
    const style = getComputedStyle(label);
    const bg = backdrop(node.querySelector(".tab-group-label-container"));
    const icon = node.querySelector(".tab-group-label-container > .tab-group-folder-icon");
    const glyph = icon ? getComputedStyle(icon, "::after") : null;
    const chevron = getComputedStyle(node.querySelector(".tab-group-label-container"), "::after");
    const rect = node.querySelector(".tab-group-label-container").getBoundingClientRect();
    return { color: blend(rgb(style.color), bg).map(Math.round), background: bg, size: style.fontSize, weight: style.fontWeight,
      contrast: ratio(blend(rgb(style.color), bg), bg), glyph: !!icon && icon.getBoundingClientRect().width > 0 && glyph?.content !== "none",
      chevron: chevron.content !== "none" && chevron.display !== "none", height: Math.round(rect.height),
      belowTabsHeader: !!node.closest(".zen-workspace-normal-tabs-section") };
  };
  const f = describe(folder), g = describe(group);
  done({ theme: THEME, folder: f, group: g, labelsApart: ratio(f.color, g.color) });
})().catch(error => done({ error: String(error), stack: error.stack }));
"""


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-group-folder-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        problems, out = [], {}
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1100, "height": 760})
            for theme in ("light", "dark"):
                result = lima.run_args(SCENE, theme)
                out[theme] = result
                if result.get("error"):
                    problems.append(f"{theme}: {result}")
                    continue
                f, g = result["folder"], result["group"]
                markers = [name for name in ("glyph", "chevron", "belowTabsHeader", "size") if f[name] != g[name]]
                if len(markers) < 2:
                    problems.append(f"{theme}: a group and a folder differ only by {markers}")
                if f["contrast"] < 4.5 or g["contrast"] < 4.5:
                    problems.append(f"{theme}: label contrast folder {f['contrast']}, group {g['contrast']} (needs 4.5)")
                if shots:
                    shot = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
                    (Path(shots) / f"group-folder-{theme}.png").write_bytes(base64.b64decode(shot))
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
        print(json.dumps(out, indent=1))
        if problems:
            raise SystemExit("\n".join(problems))
        print("Temporary groups and folders are distinct in light and dark.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
