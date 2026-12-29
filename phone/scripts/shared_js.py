"""Copy the Mac's shared modules, and every module they import, into the phone app.

A module that needs Firefox (ChromeUtils, Services, IOUtils) can't run on the phone,
so finding one stops the build instead of shipping something that fails at runtime.

The Mac's Cookbook page comes too: cookbook.js (the page itself, with lib.js,
recipe-view.js and everything they import) and its stylesheets. The phone shows
that page, unchanged, in a web view (Cookbook/RecipePage.swift), and answers its
`window.lima` calls itself (Engine/JS/phone-bridge.js, Cookbook/RecipePageBridge.swift).

So does what draws a note there (rich-content.js, note-live.js, note-extras.js):
the phone's formatted note is phone-note-page.js over them (Notebook/NoteReader.swift).
"""
import json, pathlib, re, shutil, sys

# The modules the phone uses. Their imports come along automatically.
ROOTS = [
    "recipe-detect.sys.mjs",   # finding a recipe in a page
    "recipe.sys.mjs",          # the recipe model: scaling, timers, shopping list
    "recipe-tips.sys.mjs",     # grams for cups, and Cook along's step hints
    "cookbook.sys.mjs",        # the Cookbook's chapters and records
    "note-format.sys.mjs",     # the note format
    "note-crdt.sys.mjs",       # merging note edits from several devices
    "search-ranking.sys.mjs",  # ranking results the same way as the Mac
    "search-teach.sys.mjs",    # Teach Search
    "timer-sync.sys.mjs",      # recipe timers between your devices
    "tab-elsewhere.sys.mjs",   # live pages: who holds a page, Take Over, which fields follow
    "sync-kinds.sys.mjs",      # a linked container's tree (the phone's tabs on your Macs)
    "phone-tabs.sys.mjs",      # a page a Mac went on from in the same place
    "motion.sys.mjs",          # the named motions, for the Cookbook's page turns
]
# The Mac's own about:lima pages the phone shows. Their imports come along too.
PAGES = [
    "cookbook.js",             # the Cookbook page: a recipe, and Cook along
    "note-live.js",            # a note as it looks: math, live embeds
    "note-extras.js",          # and its code's colours
    "table-data.sys.mjs",      # and its tables' column types
]
# The pages' stylesheets, as app.html loads them for the Cookbook and for notes.
STYLES = ["theme.css", "cookbook.css", "prism.css", "note-blocks.css"]
# Pictures the pages draw: the world map a note's map block stands on.
MARKS = ["marks/offline-map.svg"]
# Made at build time from the Mac's sources, as the Mac's repack makes them
# (browser/scripts/bundle_ui.py), rather than copied.
GENERATED = {"icons.js"}
# Classic scripts the modules are given rather than import: the vendored
# ProseMirror bundle carries Yjs and y-prosemirror, which note-crdt needs.
VENDOR = ["vendor/prosemirror.js"]
FIREFOX = re.compile(r"\b(ChromeUtils|Services\.|IOUtils|Cu\.import|Components\.)")
IMPORT = re.compile(r"""(?:from|import)\s*["'](\./[^"']+)["']""")


def main(src: str, dest: str) -> None:
    src_dir, dest_dir = pathlib.Path(src).resolve(), pathlib.Path(dest)
    seen, todo = set(), list(ROOTS) + list(PAGES)
    while todo:
        name = todo.pop()
        if name in seen:
            continue
        seen.add(name)
        if name in GENERATED:
            continue
        text = (src_dir / name).read_text()
        if FIREFOX.search(text):
            sys.exit(f"shared_js: {name} needs Firefox and can't run on the phone")
        todo += [m[2:] for m in IMPORT.findall(text)]
    if dest_dir.exists():
        shutil.rmtree(dest_dir)
    dest_dir.mkdir(parents=True)
    for name in sorted(seen - GENERATED):
        shutil.copy2(src_dir / name, dest_dir / name)
    if "icons.js" in seen:
        # The same file the Mac's repack writes from icons.json.
        sys.path.insert(0, str(src_dir.parents[2] / "scripts"))
        from bundle_ui import icons_module
        (dest_dir / "icons.js").write_text(icons_module(json.loads((src_dir / "icons.json").read_text())))
    for name in STYLES:
        shutil.copy2(src_dir / name, dest_dir / name)
    for name in VENDOR + MARKS:
        (dest_dir / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_dir / name, dest_dir / name)
    print(f"shared_js: copied {len(seen)} modules, {len(STYLES)} stylesheets, {len(VENDOR)} vendored script and {len(MARKS)} picture: "
          f"{', '.join(sorted(seen) + STYLES + VENDOR + MARKS)}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
