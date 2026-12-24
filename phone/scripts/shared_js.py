"""Copy the Mac's shared modules, and every module they import, into the phone app.

A module that needs Firefox (ChromeUtils, Services, IOUtils) can't run on the phone,
so finding one stops the build instead of shipping something that fails at runtime.
"""
import pathlib, re, shutil, sys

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
]
# Classic scripts the modules are given rather than import: the vendored
# ProseMirror bundle carries Yjs and y-prosemirror, which note-crdt needs.
VENDOR = ["vendor/prosemirror.js"]
FIREFOX = re.compile(r"\b(ChromeUtils|Services\.|IOUtils|Cu\.import|Components\.)")
IMPORT = re.compile(r"""(?:from|import)\s*["'](\./[^"']+)["']""")


def main(src: str, dest: str) -> None:
    src_dir, dest_dir = pathlib.Path(src).resolve(), pathlib.Path(dest)
    seen, todo = set(), list(ROOTS)
    while todo:
        name = todo.pop()
        if name in seen:
            continue
        seen.add(name)
        text = (src_dir / name).read_text()
        if FIREFOX.search(text):
            sys.exit(f"shared_js: {name} needs Firefox and can't run on the phone")
        todo += [m[2:] for m in IMPORT.findall(text)]
    if dest_dir.exists():
        shutil.rmtree(dest_dir)
    dest_dir.mkdir(parents=True)
    for name in sorted(seen):
        shutil.copy2(src_dir / name, dest_dir / name)
    for name in VENDOR:
        (dest_dir / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_dir / name, dest_dir / name)
    print(f"shared_js: copied {len(seen)} modules and {len(VENDOR)} vendored script: {', '.join(sorted(seen) + VENDOR)}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
