#!/usr/bin/env python3
"""Bundle the about:lima UI modules into one classic script.

about:lima pages have an about: origin, and module scripts must be
same-origin or CORS-enabled, which resource:// cannot be. Sources stay as
readable ES modules; this concatenates them in dependency order inside one
IIFE, dropping import lines and `export` keywords.
"""
import json
import re
import sys
from pathlib import Path

ORDER = ["markdown-link.sys.mjs", "page-prefs.sys.mjs", "calculator.sys.mjs", "live-data.sys.mjs", "icons.js", "motion.sys.mjs", "signal.sys.mjs", "lima-pages.sys.mjs", "recipe-typical-times.sys.mjs", "recipe.sys.mjs", "calc-graph.sys.mjs", "rich-content.js", "recipe-view.js", "tex-mathml.sys.mjs", "note-nodes.sys.mjs", "note-format.sys.mjs", "table-data.sys.mjs", "fuzzy.sys.mjs", "note-diff.sys.mjs", "note-templates.sys.mjs", "note-tasks.sys.mjs", "notebook.sys.mjs", "lib.js", "mascot-look.sys.mjs", "mascot.js", "companion.js", "markup.js", "components.js", "note-extras.js", "note-scripts.sys.mjs", "note-script-host.sys.mjs", "note-scripts.js", "text-editing.sys.mjs", "text-editor.js", "documents.sys.mjs", "viewer.js", "note-crdt.sys.mjs", "note-share.sys.mjs", "note-share.js", "note-blocks.js", "note-table.js", "note-live.js", "note-panels.js", "find-match.sys.mjs", "note-find.js", "note-editor.js", "canvas-geometry.sys.mjs", "canvas-input.sys.mjs", "canvas-menu.js", "canvas.js", "notes.js", "extract.js", "sidebar-appearance.sys.mjs", "settings-motion.js", "settings-preview.js", "sidebar-settings.js", "settings-sections.sys.mjs", "browser-settings.sys.mjs", "settings-index.sys.mjs", "browser-settings-view.js", "device-check.sys.mjs", "report-issue.sys.mjs", "report-issue.js", "schema-form.sys.mjs", "mcp-activity.sys.mjs", "mcp-access.js", "site-permissions.sys.mjs", "learning.sys.mjs", "adblock.sys.mjs", "privacy.js", "recall-settings.js", "extensions-view.js", "qr.js", "automations.sys.mjs", "download-rules.sys.mjs", "automations.js", "today.sys.mjs", "today.js", "pin-entry.sys.mjs", "live-tabs.sys.mjs", "sync-kinds.sys.mjs", "auto-cleanup.sys.mjs", "sync-settings.js", "containers-settings.js", "page-parts-settings.js", "reliability.js", "views.js", "home.js", "page-identity.sys.mjs", "tab-cleanup.sys.mjs", "cleanup.js", "import.js", "welcome.js", "whatsnew-art.sys.mjs", "upgrade-guide.sys.mjs", "whatsnew.js", "mini.js", "rewind-timeline.sys.mjs", "rewind.js", "cookbook-drawings.sys.mjs", "cookbook-pantry.sys.mjs", "cookbook.sys.mjs", "recipe-tips.sys.mjs", "timer-sync.sys.mjs", "cookbook.js", "theme-tokens.js", "design-system.js", "app.js"]

# One icon set in one colour token: chrome passes its text colour in with
# -moz-context-properties, so light and dark need no separate files. Without
# a context (a page, or a favicon elsewhere) it falls back to graphite.
SVG = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="context-stroke #383838" '
       'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="{d}"/></svg>\n')

# Menus follow macOS's appearance, not Lima's theme, so their icons carry no
# colour of their own. Firefox's menus pass in the menu's text colour. macOS
# tints an icon itself only when it is pure black, the fallback.
MENU_SVG = SVG.replace('stroke="context-stroke #383838"', 'stroke="context-stroke #000"')

def icons_module(icons: dict) -> str:
    """icons.js, the pages' icon map, from icons.json (the phone builds the same file)."""
    return "// Generated from icons.json by bundle_ui.py\nexport const ICONS = " + json.dumps(icons, indent=1) + ";\n"


def main(src: Path, out: Path) -> None:
    # One icon set: a JS map for pages, and SVG files (used as masks) for the
    # rail and address bar, which live outside the page.
    icons = json.loads((src / "icons.json").read_text())
    (src / "icons.js").write_text(icons_module(icons))
    # theme.css's token names, in order, for the Design System page: a page
    # can't read a resource:// stylesheet's rules from its about: origin.
    tokens = list(dict.fromkeys(re.findall(r"(--lima-[a-z0-9-]+)\s*:", (src / "theme.css").read_text())))
    (src / "theme-tokens.js").write_text("// Generated from theme.css by bundle_ui.py\nexport const THEME_TOKENS = " + json.dumps(tokens) + ";\n")
    icon_dir = out.parent / "icons"
    (icon_dir / "menu").mkdir(parents=True, exist_ok=True)
    for name, d in icons.items():
        (icon_dir / f"{name}.svg").write_text(SVG.format(d=d))
        (icon_dir / "menu" / f"{name}.svg").write_text(MENU_SVG.format(d=d))
    # Each module keeps its own scope: it becomes a closure returning its
    # exports, and `import { a } from "./x.js"` becomes destructuring.
    parts = []
    done = set()
    for name in ORDER:
        text = (src / name).read_text()
        var = "__" + re.sub(r"\W", "_", Path(name).stem)
        def rewrite_import(match):
            names = match.group(1)
            # It would become broken destructuring, and no page would load.
            if re.search(r"\bas\b", names):
                sys.exit(f"{name}: renamed imports aren't supported: {match.group(0)}")
            module = "__" + re.sub(r"\W", "_", Path(match.group(2)).stem)
            # A module bundled later (or not at all) would be undefined here,
            # and the one script every page shares would fail to load.
            if match.group(2) not in done:
                sys.exit(f"{name}: imports {match.group(2)}, which isn't in ORDER before it")
            return f"const {{{names}}} = {module};"
        text = re.sub(r'^import\s+\{([^}]*)\}\s+from\s+"\./([^"]+)";\s*$', rewrite_import, text, flags=re.M)
        if re.search(r"^\s*import\b|\bimport\(", text, flags=re.M):
            sys.exit(f"{name}: unsupported import form")
        exports = re.findall(r"^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+(\w+)", text, flags=re.M)
        text = re.sub(r"^export\s+", "", text, flags=re.M)
        done.add(name)
        parts.append(f"// ---- {name}\nconst {var} = (() => {{\n{text}\nreturn {{ {', '.join(exports)} }};\n}})();")
    out.write_text('"use strict";\n(() => {\n' + "\n".join(parts) + "\n})();\n")
    # The note-script sandbox's worker, whole, as one string: a Lima page
    # starts it from a blob so it takes the page's CSP (no network), and a
    # blob worker can't importScripts resource:// files. Loaded only when a
    # note has a script (note-scripts.js).
    sandbox = "\n".join((src / name).read_text() for name in ("vendor/quickjs.js", "note-script-engine.js", "note-script-worker.js"))
    (out.parent / "note-script-sources.js").write_text(
        "// Generated by bundle_ui.py from vendor/quickjs.js, note-script-engine.js and note-script-worker.js\n"
        "globalThis.LimaNoteScriptSource = " + json.dumps(sandbox, ensure_ascii=False) + ";\n", encoding="utf-8")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
