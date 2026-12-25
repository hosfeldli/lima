#!/usr/bin/env python3
"""Import Bookmarks finds Firefox-family profiles in packaged Lima.

A home folder with Firefox's profiles.ini (LIMA_IMPORT_HOME): a relative
profile, one marked IsRelative=0 with a relative path (Firefox reads it
against its folder), an absolute one, and a junk entry. Each real profile is
listed with its bookmarks, and the junk entry is skipped instead of failing the
whole list (before 6.5.14 any Firefox profile failed it with "PathUtils.join:
Could not initialize path").

    python3 browser/tests/bookmark_import_profiles.py build/Lima.app
"""
import sqlite3
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "scripts"))
from lima_fixture import Lima  # noqa: E402
from sync_everything import chrome  # noqa: E402

SOURCES = r"""
const { LimaBookmarkImport } = ChromeUtils.importESModule("resource://lima/LimaBookmarkImport.sys.mjs");
try { return await LimaBookmarkImport.sources(); } catch (error) { return { error: String(error) }; }
"""


def places(folder, titles):
    """A minimal places.sqlite with `titles` as bookmarks in the toolbar."""
    folder.mkdir(parents=True)
    db = sqlite3.connect(folder / "places.sqlite")
    db.executescript("""
      CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT);
      CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER,
        title TEXT, guid TEXT);
      INSERT INTO moz_bookmarks VALUES (1, 2, NULL, 0, 0, '', 'root________');
      INSERT INTO moz_bookmarks VALUES (2, 2, NULL, 1, 0, 'toolbar', 'toolbar_____');
    """)
    for index, title in enumerate(titles):
        db.execute("INSERT INTO moz_places VALUES (?, ?, ?)", (index + 1, f"https://example.org/{index}", title))
        db.execute("INSERT INTO moz_bookmarks VALUES (?, 1, ?, 2, ?, ?, ?)", (index + 10, index + 1, index, title, f"bm{index:010d}"))
    db.commit()
    db.close()


def main(app):
    with tempfile.TemporaryDirectory(prefix="lbi-") as base:
        base = Path(base)
        firefox = base / "home/Library/Application Support/Firefox"
        places(firefox / "Profiles/abc.default-release", ["One", "Two"])
        places(firefox / "Profiles/moved", ["Three"])
        places(base / "elsewhere", ["Four"])
        (firefox / "profiles.ini").write_text(
            "[General]\nStartWithLastProfile=1\n\n"
            "[Profile0]\nName=default-release\nIsRelative=1\nPath=Profiles/abc.default-release\n\n"
            "[Profile1]\nName=moved\nIsRelative=0\nPath=Profiles/moved\n\n"
            f"[Profile2]\nName=absolute\nIsRelative=0\nPath={base / 'elsewhere'}\n\n"
            "[Profile3]\nName=junk\nIsRelative=0\nPath=..\n\n"
            "[InstallABCDEF]\nDefault=Profiles/abc.default-release\nLocked=1\n")
        (base / "lima").mkdir()
        lima = Lima(app, base / "lima")
        lima.environment["LIMA_IMPORT_HOME"] = str(base / "home")
        lima.start()
        try:
            found = chrome(lima, SOURCES)
        finally:
            lima.quit()
    if isinstance(found, dict):
        sys.exit(f"Import Bookmarks failed to list browsers: {found.get('error')}")
    profiles = {profile["name"]: profile["count"] for browser in found if browser["id"] == "firefox" for profile in browser["profiles"]}
    want = {"default-release": 2, "moved": 1, "absolute": 1}
    if profiles != want:
        sys.exit(f"Firefox's profiles: {profiles}, wanted {want}")
    print("Import Bookmarks lists every Firefox profile, relative, moved and absolute, and skips a broken entry.")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app").resolve())
