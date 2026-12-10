#!/usr/bin/env python3
"""Tests for the symbolicator, against a tiny program built here with its
dSYM, the way release.sh archives Lima's own binaries.

    python3 -m unittest services/symbolicate/test_symbolicate.py
"""
import http.client
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import symbolicate  # noqa: E402

SOURCE = """
#include <stdio.h>
__attribute__((noinline)) int lima_crashes_here(int value) { return value * 7 + 3; }
int main(int argc, char **argv) { printf("%d\\n", lima_crashes_here(argc)); return 0; }
"""

CAN_BUILD = sys.platform == "darwin" and all(shutil.which(tool) for tool in ("clang", "dsymutil", "dwarfdump", "nm", "atos"))


def build(folder):
    source = folder / "crashy.c"
    source.write_text(SOURCE)
    binary = folder / "crashy"
    # Compiled and linked separately, as a build does: dsymutil reads the debug info from the object file.
    subprocess.run(["clang", "-c", "-g", "-O0", "-arch", "arm64", "-o", str(folder / "crashy.o"), str(source)], check=True)
    subprocess.run(["clang", "-arch", "arm64", "-o", str(binary), str(folder / "crashy.o")], check=True)
    subprocess.run(["dsymutil", str(binary), "-o", str(folder / "crashy.dSYM")], check=True, capture_output=True)
    uuid = subprocess.run(["dwarfdump", "--uuid", str(binary)], capture_output=True, text=True, check=True).stdout.split()[1]
    address = next(int(line.split()[0], 16) for line in subprocess.run(["nm", str(binary)], capture_output=True, text=True).stdout.splitlines()
                   if line.endswith(" _lima_crashes_here"))
    (folder / "symbols.json").write_text(json.dumps({"images": {uuid: {"binary": "crashy", "dsym": "crashy.dSYM", "arch": "arm64"}}}))
    return uuid, address - 0x100000000


class ParsingTests(unittest.TestCase):
    def test_frames_are_found_in_crash_notes(self):
        text = "Crashed thread:\nlima-host+0x1a2b (0F1E2D3C-4B5A-6978-8796-A5B4C3D2E1F0)\nlibsystem_kernel.dylib+0x10 (AA)\nnothing here"
        self.assertEqual(symbolicate.frames(text), [
            ("lima-host+0x1a2b (0F1E2D3C-4B5A-6978-8796-A5B4C3D2E1F0)", "lima-host", 0x1a2b, "0F1E2D3C-4B5A-6978-8796-A5B4C3D2E1F0"),
            ("libsystem_kernel.dylib+0x10 (AA)", "libsystem_kernel.dylib", 0x10, "AA")])

    def test_a_manifest_cannot_point_outside_its_folder(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "symbols.json").write_text(json.dumps({"images": {"AA": {"binary": "../../etc/passwd"}}}))
            self.assertEqual(symbolicate.Symbols(folder).file_for("AA"), (None, None))

    def test_only_a_version_names_an_archive(self):
        with self.assertRaises(ValueError):
            symbolicate.archived("../../x")


@unittest.skipUnless(CAN_BUILD, "needs macOS with clang, dsymutil and atos")
class SymbolicationTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp())
        self.uuid, self.offset = build(self.folder)

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def test_a_frame_is_matched_to_its_build_and_line(self):
        report = f"Crashed thread:\ncrashy+0x{self.offset + 4:x} ({self.uuid})\nother+0x10 (BB)"
        annotated = symbolicate.annotate(report, symbolicate.Symbols(self.folder))
        self.assertIn("lima_crashes_here", annotated)
        self.assertIn("crashy.c:3", annotated)
        self.assertIn("other+0x10 (BB)\n", annotated + "\n", "a frame from another build is left as it is")
        self.assertNotIn("other+0x10 (BB) →", annotated)

    def test_the_command_line_annotates_a_report(self):
        report = f"crashy+0x{self.offset:x} ({self.uuid})\n"
        out = subprocess.run([sys.executable, symbolicate.__file__, "annotate", "--symbols", str(self.folder)], input=report,
                             capture_output=True, text=True, check=True).stdout
        self.assertIn("lima_crashes_here", out)

    def test_the_service_answers_frames_with_a_token(self):
        handler = symbolicate.handler_for(lambda _version: symbolicate.Symbols(self.folder), token="t0ken")
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            def post(body, token):
                connection = http.client.HTTPConnection("127.0.0.1", server.server_address[1], timeout=30)
                data = json.dumps(body).encode()
                connection.request("POST", "/v1/symbolicate", body=data, headers={"Authorization": f"Bearer {token}", "Content-Length": str(len(data))})
                response = connection.getresponse()
                return response.status, json.loads(response.read())
            status, _ = post({"version": "6.3.3", "frames": []}, "wrong")
            self.assertEqual(status, 401)
            status, answer = post({"version": "6.3.3", "frames": [f"crashy+0x{self.offset:x} ({self.uuid})", "nonsense"]}, "t0ken")
            self.assertEqual(status, 200)
            self.assertIn("lima_crashes_here", answer["frames"][0]["symbol"])
            self.assertIsNone(answer["frames"][1]["symbol"])
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
