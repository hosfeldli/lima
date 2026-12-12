#!/usr/bin/env python3
"""Reject a stored engine that disagrees with the lock or the build mode.

The engine (a Lima.app compiled from hosfeldli/lima-gecko by engine.yml)
arrives from the bucket with a manifest. Before assembly uses it, this
checks the archive's SHA-256, that the manifest names the engine pinned in
browser/lima.lock.json, and that the app looks like a Lima engine: the
compiled executable is Contents/MacOS/lima (arm64 only, no MacOS/zen) and
the compiled bootstrap is present. The engine is the same for development
and release builds; assembly adds the release preferences.

  verify_source_bundle.py <Lima.app> <engine.json> <release 0|1> --archive <file>
"""
import hashlib
import json
from pathlib import Path
import struct
import sys
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
TARGET = "aarch64-apple-darwin"
PINNED = ("repository", "commit", "firefoxTag", "firefoxVersion")
MH_MAGIC_64 = 0xFEEDFACF
CPU_TYPE_ARM64 = 0x0100000C


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def thin_arm64(path):
    with open(path, "rb") as handle:
        header = handle.read(8)
    if len(header) < 8:
        return False
    magic, cputype = struct.unpack("<II", header)
    return magic == MH_MAGIC_64 and cputype == CPU_TYPE_ARM64


def verify(app, manifest_path, release, archive=None, lock=None):
    lock = lock if lock is not None else json.loads((ROOT / "browser/lima.lock.json").read_text())
    engine = lock.get("engine") or {}
    if not engine.get("commit"):
        raise ValueError("browser/lima.lock.json pins no engine commit yet.")
    manifest = json.loads(Path(manifest_path).read_text())
    if manifest.get("schemaVersion") != 1:
        raise ValueError("Unsupported engine manifest.")
    for key in PINNED:
        if manifest.get(key) != engine.get(key):
            raise ValueError(f"Engine manifest {key} is {manifest.get(key)!r}; the lock pins {engine.get(key)!r}.")
    if manifest.get("target") != TARGET:
        raise ValueError(f"Engine target is {manifest.get('target')!r}, not {TARGET}.")
    if release and manifest.get("webdriver") is not False:
        raise ValueError("Release builds need the engine built with --disable-webdriver.")
    if archive is None:
        raise ValueError("The engine archive is required: pass --archive so its SHA-256 can be checked.")
    if not manifest.get("archiveSha256") or sha256(archive) != manifest.get("archiveSha256"):
        raise ValueError("Engine archive SHA-256 does not match its manifest.")

    app = Path(app)
    executable = app / "Contents/MacOS/lima"
    if not executable.is_file():
        raise ValueError("Compiled Gecko executable Contents/MacOS/lima is missing.")
    if (app / "Contents/MacOS/zen").exists():
        raise ValueError("Compiled engine still carries Zen's executable name.")
    if not thin_arm64(executable):
        raise ValueError("Contents/MacOS/lima is not an arm64-only executable.")
    resources = app / "Contents/Resources"
    if not (resources / "application.ini").is_file():
        raise ValueError("Contents/Resources/application.ini is missing.")
    for name in (resources / "omni.ja", resources / "browser/omni.ja"):
        if name.is_file():
            with ZipFile(name) as omni:
                if any(entry.endswith("/LimaSourceBootstrap.sys.mjs") for entry in omni.namelist()):
                    return manifest
    raise ValueError("Compiled Lima bootstrap is missing from the application.")


def main(argv):
    args = argv[1:]
    archive = None
    if "--archive" in args:
        at = args.index("--archive")
        if at + 1 >= len(args):
            sys.exit(__doc__)
        archive = args[at + 1]
        del args[at:at + 2]
    if archive is None or len(args) != 3 or args[2] not in ("0", "1"):
        sys.exit(__doc__)
    try:
        manifest = verify(Path(args[0]), Path(args[1]), args[2] == "1", archive)
    except (OSError, ValueError, KeyError) as error:
        sys.exit(f"error: {error}")
    print(f"    engine: {manifest['repository']}@{manifest['commit'][:12]} ({manifest['firefoxTag']})")


if __name__ == "__main__":
    main(sys.argv)
