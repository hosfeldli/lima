#!/usr/bin/env python3
"""Symbolicates Lima's crash and freeze notes against the exact build.

Lima's crash notes name each frame of the crashed thread as
"<binary>+0x<offset> (<UUID>)" (CrashFrames in the runtime). Every release
archives a symbols bundle privately (release.sh build → dist/<tag>-symbols,
staged to gs://<archive>/releases/<tag>/symbols/): `symbols.json` maps each
Mach-O's UUID to its binary and dSYM in the bundle, so a frame is matched to
the build that crashed, not the newest one. `atos` (or llvm-symbolizer
where there is no atos) turns the offset into a function, file and line.

    symbolicate.py annotate --version 6.3.3 < report.txt       print the report with frames symbolized
    symbolicate.py annotate --symbols DIR < report.txt         use a local symbols folder
    symbolicate.py frames < report.txt                         list the frames found
    symbolicate.py serve [--port 8787]                         POST /v1/symbolicate on 127.0.0.1

The service answers {"version": "6.3.3", "frames": ["lima-host+0x1a2b (UUID)", …]}
with {"frames": [{"frame", "symbol"}]}, and needs SYMBOLICATE_TOKEN as a
bearer token when it's set. It reads the private archive with your own
gcloud sign-in (LIMA_ARCHIVE_BUCKET), caches bundles in
~/Library/Caches/lima-symbols, and never sees a report, only frames.
"""
import argparse
import hmac
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

FRAME = re.compile(r"(?P<image>[A-Za-z0-9_.+-]{1,120})\+0x(?P<offset>[0-9a-fA-F]{1,16}) \((?P<uuid>[0-9A-Fa-f-]{2,36})\)")
VERSION = re.compile(r"^\d{1,3}\.\d{1,3}\.\d{1,3}$")
LOAD = 0x100000000
ARCHIVE = os.environ.get("LIMA_ARCHIVE_BUCKET", "lima-release-archive-940267100054")
CACHE = Path(os.environ.get("LIMA_SYMBOLS_CACHE", Path.home() / "Library/Caches/lima-symbols"))


def frames(text):
    """Every frame named in `text`: [(line, image, offset, uuid)]."""
    found = []
    for line in str(text).splitlines():
        for match in FRAME.finditer(line):
            found.append((match.group(0), match.group("image"), int(match.group("offset"), 16), match.group("uuid").upper()))
    return found


class Symbols:
    """A symbols folder: symbols.json ({"images": {UUID: {"dsym" | "binary" | "app", "arch"}}})
    beside the dSYMs and binaries it names. "app" is a binary's place inside
    Lima.app (Zen's, which ship without dSYMs): with `release_zip`, a function
    that returns the archived Lima-<version>.zip, it's read from there."""

    def __init__(self, folder, release_zip=None):
        self.folder = Path(folder)
        self.release_zip = release_zip
        manifest = self.folder / "symbols.json"
        self.images = {key.upper(): value for key, value in json.loads(manifest.read_text()).get("images", {}).items()} if manifest.exists() else {}

    def file_for(self, uuid):
        image = self.images.get(uuid.upper())
        if not image:
            return None, None
        for key in ("dsym", "binary"):
            if image.get(key):
                path = (self.folder / image[key]).resolve()
                # Only inside the bundle: a manifest can't point anywhere else.
                if self.folder.resolve() in path.parents and path.exists():
                    # A .dSYM bundle's DWARF file gives atos the file and line.
                    dwarf = path / "Contents" / "Resources" / "DWARF"
                    if path.suffix == ".dSYM" and dwarf.is_dir():
                        inside = sorted(dwarf.iterdir())
                        if inside:
                            path = inside[0]
                    return path, image.get("arch", "arm64")
        if image.get("app") and self.release_zip:
            target = (self.folder / "app" / image["app"]).resolve()
            if (self.folder / "app").resolve() not in target.parents:
                return None, None
            if not target.exists():
                try:
                    with zipfile.ZipFile(self.release_zip()) as archive:
                        target.parent.mkdir(parents=True, exist_ok=True)
                        target.write_bytes(archive.read(image["app"]))
                except (KeyError, OSError, zipfile.BadZipFile, subprocess.CalledProcessError):
                    return None, None
            return target, image.get("arch", "arm64")
        return None, None

    def lookup(self, uuid, offset):
        path, arch = self.file_for(uuid)
        if not path:
            return None
        address = hex(LOAD + offset)
        if shutil.which("atos"):
            command = ["atos", "-o", str(path), "-arch", arch, "-l", hex(LOAD), address]
        elif shutil.which("llvm-symbolizer"):
            command = ["llvm-symbolizer", "--obj", str(path), "--adjust-vma", "0", hex(offset), "--output-style=GNU", "-f", "-C"]
        else:
            return None
        try:
            answer = subprocess.run(command, capture_output=True, text=True, timeout=30).stdout.strip()
        except (OSError, subprocess.TimeoutExpired):
            return None
        answer = " ".join(answer.split())
        return None if not answer or answer.startswith("0x") or answer == "??" else answer


def archived(version):
    """The symbols bundle for `version` from the private archive, cached."""
    if not VERSION.match(version):
        raise ValueError(f"not a version: {version}")
    folder = CACHE / version

    def release_zip():
        archive = folder / f"Lima-{version}.zip"
        if not archive.exists():
            subprocess.run(["gcloud", "storage", "cp", f"gs://{ARCHIVE}/releases/v{version}/Lima-{version}.zip", str(archive)],
                           check=True, capture_output=True)
        return archive
    if (folder / "symbols.json").exists():
        return Symbols(folder, release_zip)
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as work:
        bundle = Path(work) / "symbols.zip"
        subprocess.run(["gcloud", "storage", "cp", f"gs://{ARCHIVE}/releases/v{version}/symbols/Lima-{version}-symbols.zip", str(bundle)],
                       check=True, capture_output=True)
        with zipfile.ZipFile(bundle) as archive:
            for member in archive.namelist():
                target = (folder / member).resolve()
                if folder.resolve() not in target.parents and target != folder.resolve():
                    raise ValueError(f"unsafe path in the bundle: {member}")
            archive.extractall(folder)
    return Symbols(folder, release_zip)


def annotate(text, symbols):
    """`text` with " → symbol" after each frame it could match."""
    cache = {}

    def one(match):
        key = (match.group("uuid").upper(), int(match.group("offset"), 16))
        if key not in cache:
            cache[key] = symbols.lookup(*key)
        return match.group(0) + (f" → {cache[key]}" if cache[key] else "")
    return "\n".join(FRAME.sub(one, line) for line in str(text).splitlines())


def symbolize(frame_list, symbols):
    out = []
    for text in frame_list[:200]:
        match = FRAME.fullmatch(str(text).strip())
        out.append({"frame": str(text)[:200], "symbol": symbols.lookup(match.group("uuid"), int(match.group("offset"), 16)) if match else None})
    return out


def handler_for(load, token=None):
    class Handler(BaseHTTPRequestHandler):
        server_version = "lima-symbolicate"
        sys_version = ""

        def log_message(self, *_):
            pass

        def answer(self, status, body):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            if self.path != "/v1/symbolicate":
                return self.answer(404, {"error": "not found"})
            if token and not hmac.compare_digest((self.headers.get("Authorization") or "").removeprefix("Bearer ").encode(), token.encode()):
                return self.answer(401, {"error": "not authorized"})
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 200_000:
                    return self.answer(413, {"error": "too large"})
                request = json.loads(self.rfile.read(length))
                symbols = load(str(request.get("version", "")))
                return self.answer(200, {"frames": symbolize(request.get("frames") or [], symbols)})
            except (ValueError, KeyError, subprocess.CalledProcessError) as error:
                return self.answer(400, {"error": str(error)[:200]})

    return Handler


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    annotate_parser = sub.add_parser("annotate")
    annotate_parser.add_argument("--version")
    annotate_parser.add_argument("--symbols")
    sub.add_parser("frames")
    serve = sub.add_parser("serve")
    serve.add_argument("--port", type=int, default=8787)
    serve.add_argument("--symbols", help="serve this one folder for every version (tests)")
    args = parser.parse_args(argv)
    if args.command == "frames":
        for line, image, offset, uuid in frames(sys.stdin.read()):
            print(f"{image}\t0x{offset:x}\t{uuid}")
        return 0
    if args.command == "annotate":
        text = sys.stdin.read()
        if not frames(text):
            print(text, end="")
            return 0
        if args.version == "auto" or not (args.version or args.symbols):
            # The report's own "Lima 6.3.3 · macOS …" line names its build.
            found = re.search(r"\bLima (\d{1,3}\.\d{1,3}\.\d{1,3}) ·", text)
            args.version = found.group(1) if found else ""
        try:
            symbols = Symbols(args.symbols) if args.symbols else archived(args.version or "")
        except (ValueError, subprocess.CalledProcessError, OSError) as error:
            print(f"(No symbols for this build: {error})", file=sys.stderr)
            print(text, end="")
            return 0
        print(annotate(text, symbols))
        return 0
    load = (lambda _version: Symbols(args.symbols)) if args.symbols else archived
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler_for(load, os.environ.get("SYMBOLICATE_TOKEN")))
    print(f"Symbolicating on http://127.0.0.1:{server.server_address[1]}/v1/symbolicate", flush=True)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
