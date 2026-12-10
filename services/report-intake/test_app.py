#!/usr/bin/env python3
"""Tests for the report intake, against a folder standing in for the bucket.

    python3 -m unittest services/report-intake/test_app.py
"""
import gzip
import hashlib
import http.client
import io
import json
import logging
import os
import re
import sys
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import app  # noqa: E402

BITS = 8


def proof(body, bits=BITS, at=None):
    seconds = int(time.time() if at is None else at)
    body_hash = hashlib.sha256(body).hexdigest()
    nonce = 0
    while not app.leading_zero_bits(hashlib.sha256(f"lima-report-v1:{seconds}:{body_hash}:{nonce}".encode()).digest(), bits):
        nonce += 1
    return f"{seconds}.{nonce}"


def report(**extra):
    return {"schema": 1, "sections": [
        {"id": "summary", "title": "What happened", "lines": ["It froze after Clear All"]},
        {"id": "operations", "title": "Lima's activity, last 30 minutes", "lines": ["12:00:01  tab  switched to a tab on github.com"]},
    ], **extra}


class FakeBucket:
    """Write-only, like the real service account: create, never overwrite."""

    def __init__(self):
        self.objects = {}

    def create(self, name, data):
        if name in self.objects:
            return False
        self.objects[name] = data
        return True


class IntakeTests(unittest.TestCase):
    def setUp(self):
        self.bucket = FakeBucket()
        self.intake = app.Intake(self.bucket, bits=BITS, limit=3, window=600)

    def send(self, body_json=None, raw=None, headers=None, address="203.0.113.9"):
        body = raw if raw is not None else gzip.compress(json.dumps(body_json if body_json is not None else report()).encode())
        sent = {"Content-Encoding": "gzip", "X-Lima-Proof": proof(body)}
        sent.update(headers or {})
        return self.intake.take(address, sent, body)

    def test_a_report_is_stored_and_gets_a_reference(self):
        status, answer = self.send(report(replyTo="me@example.com"))
        self.assertEqual(status, 201)
        self.assertRegex(answer["reference"], r"^LIMA-[2-9A-HJKMNP-Z]{6}$")
        [(name, data)] = self.bucket.objects.items()
        self.assertRegex(name, r"^reports/\d{4}-\d{2}-\d{2}/LIMA-[0-9A-Z]{6}\.json\.gz$")
        self.assertIn(answer["reference"], name)
        self.assertEqual(json.loads(gzip.decompress(data)), report(replyTo="me@example.com"))

    def test_a_diagnostics_bundle_is_kept_with_the_report(self):
        sent = report(attachment={"name": "lima-example.com-diagnostics-2026-12-10.zip", "type": "application/zip", "data": "UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA=="})
        status, _ = self.send(sent)
        self.assertEqual(status, 201)
        [(_, data)] = self.bucket.objects.items()
        self.assertEqual(json.loads(gzip.decompress(data))["attachment"], sent["attachment"])

    def test_the_proof_of_work_is_required(self):
        body = gzip.compress(json.dumps(report()).encode())
        self.assertEqual(self.intake.take("a", {"Content-Encoding": "gzip"}, body)[0], 403)
        self.assertEqual(self.intake.take("b", {"Content-Encoding": "gzip", "X-Lima-Proof": f"{int(time.time())}.1"}, body)[0], 403)
        stale = proof(body, at=time.time() - 3600)
        self.assertEqual(self.intake.take("c", {"Content-Encoding": "gzip", "X-Lima-Proof": stale}, body)[0], 403)
        other = gzip.compress(json.dumps(report(replyTo="x@example.com")).encode())
        self.assertEqual(self.intake.take("d", {"Content-Encoding": "gzip", "X-Lima-Proof": proof(other)}, body)[0], 403,
                         "a proof is for one body")
        self.assertEqual(self.bucket.objects, {})

    def test_a_replayed_report_is_refused(self):
        body = gzip.compress(json.dumps(report()).encode())
        headers = {"Content-Encoding": "gzip", "X-Lima-Proof": proof(body)}
        self.assertEqual(self.intake.take("a", headers, body)[0], 201)
        self.assertEqual(self.intake.take("b", headers, body)[0], 409)

    def test_each_address_is_rate_limited(self):
        statuses = [self.send(report(replyTo=f"n{i}@example.com"))[0] for i in range(4)]
        self.assertEqual(statuses, [201, 201, 201, 429])
        self.assertEqual(self.send(report(replyTo="other@example.com"), address="198.51.100.7")[0], 201)

    def test_ipv6_senders_count_by_their_64(self):
        self.assertEqual(app.sender("2001:db8:1:2:aaaa::1"), app.sender("2001:db8:1:2:bbbb::2"))
        self.assertNotEqual(app.sender("2001:db8:1:2::1"), app.sender("2001:db8:1:3::1"))
        self.assertEqual(app.sender("[2001:db8:1:2::1]"), "2001:db8:1:2::/64")
        self.assertEqual(app.sender("::ffff:198.51.100.7"), "198.51.100.7")
        self.assertEqual(app.sender("198.51.100.7"), "198.51.100.7")
        self.assertEqual(app.sender("not an address"), "not an address")
        statuses = [self.send(report(replyTo=f"v{i}@example.com"), address=f"2001:db8:9:9::{i + 1:x}")[0] for i in range(4)]
        self.assertEqual(statuses, [201, 201, 201, 429])
        self.assertEqual(self.send(report(replyTo="w@example.com"), address="2001:db8:9:a::1")[0], 201)

    def test_the_schema_is_checked(self):
        bad = [
            {"schema": 2, "sections": report()["sections"]},
            {"schema": 1, "sections": []},
            report(installId="abc"),
            report(replyTo="not an email"),
            {"schema": 1, "sections": [{"id": "x", "title": "t", "lines": [1]}]},
            {"schema": 1, "sections": [{"id": "x", "title": "t", "lines": ["a"], "more": 1}]},
            report(screenshot={"type": "image/gif", "data": ""}),
            report(screenshot={"type": "image/png", "data": "<script>"}),
            report(attachment={"name": "b.zip", "type": "text/html", "data": "UEsFBg=="}),
            report(attachment={"name": "../b.zip", "type": "application/zip", "data": "UEsFBg=="}),
            report(attachment={"name": "b.zip", "type": "application/zip", "data": "PGh0bWw+"}),
            report(attachment={"name": "b.zip", "type": "application/zip", "data": "UEs" + "A" * 1_500_000}),
            {"schema": 1, "sections": [{"id": "x", "title": "t", "lines": ["\x1b]52;c;aGk=\x07"]}]},
            {"schema": 1, "sections": [{"id": "x", "title": "\x1b[2J", "lines": ["a"]}]},
            {"schema": 1, "sections": [{"id": "x", "title": "t", "lines": ["\x9b31m"]}]},
            {"schema": 1, "sections": [{"id": "x", "title": "t", "lines": ["a\u202eb"]}]},
            {"schema": 1, "sections": [{"id": "x", "title": "t", "lines": ["a\tb"]}]},
            [1, 2],
        ]
        for index, body in enumerate(bad):
            self.assertEqual(self.send(body, address=f"10.0.0.{index}")[0], 400, body)
        self.assertEqual(self.send(raw=b"not gzip at all", address="10.0.1.1")[0], 400)
        self.assertEqual(self.send(report(), headers={"Content-Encoding": "identity"}, address="10.0.1.2")[0], 415)
        self.assertEqual(self.bucket.objects, {})

    def test_a_zip_bomb_is_refused(self):
        bomb = gzip.compress(b" " * (app.MAX_JSON_BYTES + 10))
        self.assertLess(len(bomb), app.MAX_BYTES)
        self.assertEqual(self.send(raw=bomb)[0], 413)

    def test_the_rate_limit_address_comes_from_the_nearest_proxy(self):
        self.assertEqual(self.intake.address("10.1.1.1", None), "10.1.1.1")
        self.assertEqual(self.intake.address("10.1.1.1", "1.2.3.4, 5.6.7.8"), "5.6.7.8")
        two = app.Intake(self.bucket, proxy_hops=1)
        self.assertEqual(two.address("10.1.1.1", "1.2.3.4, 5.6.7.8"), "1.2.3.4")


class CountBucketFake(FakeBucket):
    """The counts bucket: create and list."""

    def list(self, prefix):
        return sorted(name for name in self.objects if name.startswith(prefix))


def crash_report(version="6.3.3", crashes=("lima-host 2026-12-09.ips", "frame 0: lima-host+0x1a (UUID)"), freezes=("None",)):
    return {"schema": 1, "sections": [
        {"id": "summary", "title": "What happened", "lines": ["It crashed"]},
        {"id": "system", "title": "This Mac", "lines": ["Created 2026-12-09T10:00:00Z", f"Lima {version} · macOS 15.1 · Mac15,3 · 8 cores, 16 GB"]},
        {"id": "crashes", "title": "Crash notes (last 7 days)", "lines": list(crashes)},
        {"id": "freezes", "title": "Freezes", "lines": list(freezes)},
    ]}


class CountTests(unittest.TestCase):
    """Round 8: counts for the rollout guard, shared site fixes and the
    authenticated, aggregate-only stats."""

    def setUp(self):
        self.bucket = FakeBucket()
        self.counts = CountBucketFake()
        self.intake = app.Intake(self.bucket, bits=BITS, limit=50, window=600, counts=self.counts, stats_token="s3cret-token")

    def send(self, value, path="report", address="203.0.113.9"):
        body = gzip.compress(json.dumps(value).encode())
        headers = {"Content-Encoding": "gzip", "X-Lima-Proof": proof(body)}
        return (self.intake.take_fix if path == "fix" else self.intake.take)(address, headers, body)

    def test_a_report_is_counted_by_version_and_kind_only(self):
        status, answer = self.send(crash_report())
        self.assertEqual(status, 201)
        names = sorted(self.counts.objects)
        self.assertEqual([name.split("/")[2:4] for name in names], [["6.3.3", "crash"], ["6.3.3", "report"]])
        self.assertTrue(all(data == b"" for data in self.counts.objects.values()), "markers hold nothing")
        self.send(crash_report(crashes=("None",), freezes=("{\"state\": \"frozen\"}",)))
        self.send(report())
        kinds = sorted("/".join(name.split("/")[2:4]) for name in self.counts.objects)
        self.assertEqual(kinds, ["6.3.3/crash", "6.3.3/freeze", "6.3.3/report", "6.3.3/report", "unknown/report"])

    def test_classify_reads_the_version_from_this_mac(self):
        self.assertEqual(app.classify(crash_report(version="7.0.12")), ("7.0.12", ["report", "crash"]))
        self.assertEqual(app.classify(report()), ("unknown", ["report"]))

    def test_a_site_fix_is_only_a_site_and_a_fix(self):
        self.assertEqual(self.send({"schema": 1, "site": "example.com", "fix": "dns+tracking"}, "fix")[0], 202)
        [name] = [name for name in self.counts.objects if name.startswith("sitefixes/")]
        self.assertRegex(name, r"^sitefixes/\d{4}-\d{2}-\d{2}/example\.com/dns\+tracking/[0-9a-f]{16}$")
        bad = [
            {"schema": 1, "site": "localhost", "fix": "dns"},
            {"schema": 1, "site": "10.0.0.1", "fix": "dns"},
            {"schema": 1, "site": "example.com", "fix": "tracking+dns"},
            {"schema": 1, "site": "example.com", "fix": "connections"},
            {"schema": 1, "site": "example.com", "fix": "dns+rm -rf"},
            {"schema": 1, "site": "example.com", "fix": "dns", "url": "https://example.com/private"},
            {"schema": 2, "site": "example.com", "fix": "dns"},
            ["example.com", "dns"],
        ]
        for index, value in enumerate(bad):
            self.assertEqual(self.send(value, "fix", address=f"10.9.0.{index}")[0], 400, value)
        no_proof = gzip.compress(b'{"schema": 1, "site": "example.com", "fix": "dns"}')
        self.assertEqual(self.intake.take_fix("x", {"Content-Encoding": "gzip"}, no_proof)[0], 403)

    def test_site_fixes_are_off_without_a_counts_bucket(self):
        intake = app.Intake(self.bucket, bits=BITS)
        body = gzip.compress(b'{"schema": 1, "site": "example.com", "fix": "dns"}')
        self.assertEqual(intake.take_fix("a", {"Content-Encoding": "gzip", "X-Lima-Proof": proof(body)}, body)[0], 404)
        self.assertEqual(intake.stats("Bearer anything", "days=2")[0], 404)

    def test_stats_need_the_token_and_hold_only_totals(self):
        self.send(crash_report())
        self.send(crash_report(version="6.3.2", crashes=("None",)))
        self.send({"schema": 1, "site": "example.com", "fix": "dns"}, "fix")
        # Someone else, a few seconds apart, sends the same bytes: counted too.
        same = gzip.compress(json.dumps({"schema": 1, "site": "example.com", "fix": "dns"}).encode())
        self.assertEqual(self.intake.take_fix("198.51.100.2", {"Content-Encoding": "gzip", "X-Lima-Proof": proof(same, at=time.time() - 5)}, same)[0], 202)
        self.assertEqual(self.intake.take_fix("198.51.100.3", {"Content-Encoding": "gzip", "X-Lima-Proof": proof(same, at=time.time() - 5)}, same)[0], 409,
                         "the same proof again is a replay")
        self.assertEqual(self.intake.stats(None, "days=2")[0], 401)
        self.assertEqual(self.intake.stats("Bearer wrong", "days=2")[0], 401)
        status, totals = self.intake.stats("Bearer s3cret-token", "days=7")
        self.assertEqual(status, 200)
        self.assertEqual(totals["days"], 7)
        self.assertEqual(totals["versions"]["6.3.3"]["crash"], 1)
        self.assertEqual(totals["versions"]["6.3.2"]["report"], 1)
        self.assertEqual(totals["versions"]["6.3.2"]["crash"], 0)
        self.assertEqual(totals["siteFixes"], {"example.com|dns": 2})
        text = json.dumps(totals)
        self.assertNotIn("LIMA-", text, "no references")
        self.assertEqual(self.intake.stats("Bearer s3cret-token", "days=999")[1]["days"], 2, "an odd query falls back")

    def test_old_counts_are_left_out(self):
        self.counts.create("counts/2020-01-01/6.0.0/crash/LIMA-AAAAAA", b"")
        self.assertEqual(self.intake.stats("Bearer s3cret-token", "days=30")[1]["versions"], {})


class ServerTests(unittest.TestCase):
    """The HTTP service: limits before reading, no addresses in the log."""

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.intake = app.Intake(app.FolderStore(self.folder.name), bits=BITS)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), app.handler_for(self.intake))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.logs = io.StringIO()
        self.handler = logging.StreamHandler(self.logs)
        app.log.addHandler(self.handler)
        app.log.setLevel(logging.INFO)

    def tearDown(self):
        app.log.removeHandler(self.handler)
        self.server.shutdown()
        self.server.server_close()
        self.folder.cleanup()

    def post(self, body, headers):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
        connection.request("POST", "/v1/reports", body=body, headers=headers)
        response = connection.getresponse()
        return response.status, json.loads(response.read() or b"{}")

    def test_end_to_end(self):
        body = gzip.compress(json.dumps(report(replyTo="me@example.com")).encode())
        status, answer = self.post(body, {"Content-Encoding": "gzip", "X-Lima-Proof": proof(body), "Content-Type": "application/json",
                                          "X-Forwarded-For": "203.0.113.77"})
        self.assertEqual(status, 201)
        stored = [os.path.join(root, name) for root, _, names in os.walk(self.folder.name) for name in names]
        self.assertEqual(len(stored), 1)
        self.assertTrue(stored[0].endswith(answer["reference"] + ".json.gz"))
        logged = self.logs.getvalue()
        self.assertIn(answer["reference"], logged)
        for secret in ("203.0.113.77", "127.0.0.1", "me@example.com", "github.com", "froze"):
            self.assertNotIn(secret, logged)

    def test_too_large_is_refused_before_reading(self):
        # Only the headers: the service answers without waiting for the body.
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
        connection.putrequest("POST", "/v1/reports")
        connection.putheader("Content-Length", str(app.MAX_BYTES + 1))
        connection.putheader("Content-Encoding", "gzip")
        connection.endheaders()
        self.assertEqual(connection.getresponse().status, 413)

    def test_a_slow_body_is_dropped(self):
        # Headers, then a trickle: the service gives up instead of waiting.
        original = (app.BODY_GRACE_SECONDS, app.MIN_BYTES_PER_SECOND)
        app.BODY_GRACE_SECONDS, app.MIN_BYTES_PER_SECOND = 0.3, 1_000_000
        try:
            connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
            connection.putrequest("POST", "/v1/reports")
            connection.putheader("Content-Length", "1000")
            connection.putheader("Content-Encoding", "gzip")
            connection.endheaders()
            started = time.monotonic()
            for _ in range(4):
                connection.send(b"x")
                time.sleep(0.15)
            self.assertEqual(connection.getresponse().status, 408)
            self.assertLess(time.monotonic() - started, 5)
        finally:
            app.BODY_GRACE_SECONDS, app.MIN_BYTES_PER_SECOND = original

    def test_one_sender_may_hold_only_two_requests(self):
        def open_slow():
            connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
            connection.putrequest("POST", "/v1/reports")
            connection.putheader("Content-Length", "1000")
            connection.putheader("Content-Encoding", "gzip")
            connection.putheader("X-Forwarded-For", "2001:db8:1:2::1")
            connection.endheaders()
            return connection
        held = [open_slow(), open_slow()]
        time.sleep(0.3)
        # Another address in the same /64 is the same sender.
        third = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
        third.request("POST", "/v1/reports", body=b"x" * 10, headers={"Content-Encoding": "gzip", "X-Forwarded-For": "2001:db8:1:2:ffff::9"})
        self.assertEqual(third.getresponse().status, 429)
        for connection in held:
            connection.close()

    def test_health(self):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
        connection.request("GET", "/health")
        self.assertEqual(connection.getresponse().status, 200)


if __name__ == "__main__":
    unittest.main()
