#!/usr/bin/env python3
"""Lima's report intake: takes the problem reports people send from Lima.

POST /v1/reports with a gzipped JSON report (Content-Encoding: gzip) and an
X-Lima-Proof header. The report is checked (size, proof of work, schema),
written to a private bucket as reports/<date>/<reference>.json.gz, and the
answer is {"reference": "LIMA-XXXXXX"}. The bucket deletes reports after 90
days (deploy.sh sets that up).

Nothing about the sender is kept or logged: no IP address, no headers, no
report body. The rate limit keeps salted hashes of addresses in memory for
a few minutes only.

Environment:
  REPORTS_BUCKET  the private bucket (required unless REPORTS_DIR is set)
  REPORTS_DIR     write to this folder instead (local runs and tests)
  PORT            8080 by default (Cloud Run sets it)
  POW_BITS        leading zero bits the proof needs (18, as Lima sends)
  RATE_LIMIT      reports per address per RATE_WINDOW seconds (5 per 600)
  PROXY_HOPS      proxies in front that append to X-Forwarded-For (Cloud Run: 0)
"""
import collections
import datetime
import hashlib
import json
import logging
import os
import re
import secrets
import threading
import time
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BYTES = 2_000_000          # the gzipped body
MAX_JSON_BYTES = 8_000_000     # the body once unzipped
PROOF_SKEW = 600               # seconds a proof's time may be off
ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
EMAIL = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
# Characters that could steer a terminal or reorder what a reader sees: C0 and
# C1 controls (tab and newline included: Lima sends one line per string), DEL
# and the bidirectional overrides. Report text is untrusted either way.
CONTROL = re.compile("[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]")

log = logging.getLogger("report-intake")


class Invalid(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


# MARK: Storage

class BucketStore:
    """A private Cloud Storage bucket. Write-only: the service account can
    create objects and nothing else, so it can never read reports back."""

    def __init__(self, name):
        from google.cloud import storage  # imported here so tests need no SDK
        self.bucket = storage.Client().bucket(name)

    def create(self, name, data):
        from google.api_core import exceptions
        blob = self.bucket.blob(name)
        blob.content_encoding = "gzip"
        try:
            blob.upload_from_string(data, content_type="application/json", if_generation_match=0)
        except exceptions.PreconditionFailed:
            return False
        return True


class FolderStore:
    """A folder on disk, for local runs and tests."""

    def __init__(self, path):
        self.path = path

    def create(self, name, data):
        target = os.path.join(self.path, name)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        try:
            with open(target, "xb") as file:
                file.write(data)
        except FileExistsError:
            return False
        return True


# MARK: Checks

def leading_zero_bits(digest, bits):
    value = int.from_bytes(digest, "big")
    return value >> (len(digest) * 8 - bits) == 0 if bits > 0 else True


def check_proof(header, body, bits, now=None, seen=None):
    """`header` is "<unix seconds>.<nonce>"; SHA-256 of
    "lima-report-v1:<seconds>:<sha256 hex of body>:<nonce>" must start with
    `bits` zero bits, and the time must be within ten minutes."""
    now = time.time() if now is None else now
    match = re.fullmatch(r"(\d{9,12})\.(\d{1,20})", header or "")
    if not match:
        raise Invalid(403, "missing proof")
    seconds, nonce = match.groups()
    if abs(now - int(seconds)) > PROOF_SKEW:
        raise Invalid(403, "stale proof")
    body_hash = hashlib.sha256(body).hexdigest()
    digest = hashlib.sha256(f"lima-report-v1:{seconds}:{body_hash}:{nonce}".encode()).digest()
    if not leading_zero_bits(digest, bits):
        raise Invalid(403, "bad proof")
    if seen is not None and not seen.add(body_hash, now):
        raise Invalid(409, "already received")
    return body_hash


def unzip(body):
    inflater = zlib.decompressobj(16 + zlib.MAX_WBITS)
    try:
        data = inflater.decompress(body, MAX_JSON_BYTES + 1)
    except zlib.error:
        raise Invalid(400, "not gzip")
    if len(data) > MAX_JSON_BYTES or inflater.unconsumed_tail:
        raise Invalid(413, "too large")
    return data


def validate(report):
    """The report Lima sends: {schema: 1, sections: [{id, title, lines}],
    replyTo?, screenshot?: {type, data}, attachment?: {name, type, data}},
    nothing else. The attachment is Inspect Page's diagnostics bundle: a zip
    the sender previewed part by part."""
    if not isinstance(report, dict):
        raise Invalid(400, "not an object")
    extra = set(report) - {"schema", "sections", "replyTo", "screenshot", "attachment"}
    if extra or report.get("schema") != 1:
        raise Invalid(400, "unknown fields or schema")
    sections = report.get("sections")
    if not isinstance(sections, list) or not 1 <= len(sections) <= 20:
        raise Invalid(400, "sections")
    for section in sections:
        if not isinstance(section, dict) or set(section) != {"id", "title", "lines"}:
            raise Invalid(400, "section fields")
        if not isinstance(section["id"], str) or len(section["id"]) > 40:
            raise Invalid(400, "section id")
        if not isinstance(section["title"], str) or len(section["title"]) > 120:
            raise Invalid(400, "section title")
        lines = section["lines"]
        if not isinstance(lines, list) or len(lines) > 6000 or not all(isinstance(line, str) and len(line.encode()) <= 4000 for line in lines):
            raise Invalid(400, "section lines")
        if any(CONTROL.search(text) for text in [section["id"], section["title"], *lines]):
            raise Invalid(400, "control characters")
    reply = report.get("replyTo")
    if reply is not None and (not isinstance(reply, str) or len(reply) > 254 or not EMAIL.match(reply) or CONTROL.search(reply)):
        raise Invalid(400, "replyTo")
    shot = report.get("screenshot")
    if shot is not None:
        if not isinstance(shot, dict) or set(shot) != {"type", "data"} or shot["type"] not in ("image/jpeg", "image/png"):
            raise Invalid(400, "screenshot")
        if not isinstance(shot["data"], str) or len(shot["data"]) > 1_500_000 or not re.fullmatch(r"[A-Za-z0-9+/=]*", shot["data"]):
            raise Invalid(400, "screenshot data")
    attachment = report.get("attachment")
    if attachment is not None:
        if not isinstance(attachment, dict) or set(attachment) != {"name", "type", "data"} or attachment["type"] != "application/zip":
            raise Invalid(400, "attachment")
        if not isinstance(attachment["name"], str) or not re.fullmatch(r"[A-Za-z0-9._-]{1,116}\.zip", attachment["name"]):
            raise Invalid(400, "attachment name")
        data = attachment["data"]
        if not isinstance(data, str) or len(data) > 1_500_000 or not re.fullmatch(r"[A-Za-z0-9+/=]*", data) or not data.startswith("UEs"):
            raise Invalid(400, "attachment data")
    return report


# MARK: Limits kept in memory

class RateLimit:
    """At most `limit` reports per address per `window` seconds. Addresses
    are kept only as salted hashes (a new salt each start), and only while
    they count."""

    def __init__(self, limit, window):
        self.limit, self.window = limit, window
        self.salt = secrets.token_bytes(16)
        self.hits = collections.defaultdict(collections.deque)
        self.lock = threading.Lock()

    def allow(self, address, now=None):
        now = time.time() if now is None else now
        key = hashlib.sha256(self.salt + address.encode()).digest()
        with self.lock:
            for old in [k for k, times in self.hits.items() if times and now - times[-1] > self.window]:
                del self.hits[old]
            times = self.hits[key]
            while times and now - times[0] > self.window:
                times.popleft()
            if len(times) >= self.limit:
                return False
            times.append(now)
            return True


class Seen:
    """Bodies already taken (by hash), so a proof can't be replayed."""

    def __init__(self):
        self.hashes = {}
        self.lock = threading.Lock()

    def add(self, body_hash, now):
        with self.lock:
            for old in [h for h, at in self.hashes.items() if now - at > PROOF_SKEW * 2]:
                del self.hashes[old]
            if body_hash in self.hashes:
                return False
            self.hashes[body_hash] = now
            return True


def reference():
    return "LIMA-" + "".join(secrets.choice(ALPHABET) for _ in range(6))


# MARK: The service

class Intake:
    def __init__(self, store, bits=18, limit=5, window=600, proxy_hops=0):
        self.store, self.bits, self.proxy_hops = store, bits, proxy_hops
        self.rate = RateLimit(limit, window)
        self.seen = Seen()

    def take(self, address, headers, body, now=None):
        """Returns (status, answer). Raises nothing."""
        try:
            if not self.rate.allow(address, now):
                raise Invalid(429, "slow down")
            if (headers.get("Content-Encoding") or "").lower() != "gzip":
                raise Invalid(415, "gzip only")
            # The proof first: it costs the sender, not the service.
            body_hash = check_proof(headers.get("X-Lima-Proof"), body, self.bits, now)
            report = validate(self.parse(unzip(body)))
            if not self.seen.add(body_hash, time.time() if now is None else now):
                raise Invalid(409, "already received")
            day = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
            for _ in range(5):
                ref = reference()
                if self.store.create(f"reports/{day}/{ref}.json.gz", body):
                    # The reference and size only: never who sent it or what it says.
                    log.info("stored %s (%d bytes, %d parts)", ref, len(body), len(report["sections"]))
                    return 201, {"reference": ref}
            raise Invalid(503, "try again")
        except Invalid as error:
            return error.status, {"error": str(error)}
        except Exception:  # noqa: BLE001 — the answer never says more
            log.exception("report failed")
            return 500, {"error": "couldn't store the report"}

    @staticmethod
    def parse(data):
        try:
            return json.loads(data)
        except ValueError:
            raise Invalid(400, "not JSON")

    def address(self, peer, forwarded):
        """The sender's address for the rate limit: the entry the nearest
        trusted proxy added to X-Forwarded-For, or the connection's peer."""
        hops = [part.strip() for part in (forwarded or "").split(",") if part.strip()]
        if hops and len(hops) > self.proxy_hops:
            return hops[-1 - self.proxy_hops]
        return peer


def handler_for(intake):
    class Handler(BaseHTTPRequestHandler):
        server_version = "lima-report-intake"
        sys_version = ""

        def log_message(self, *_):
            pass  # no access log: it would hold addresses

        def answer(self, status, body):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == "/health":
                return self.answer(200, {"ok": True})
            self.answer(404, {"error": "not found"})

        def do_POST(self):
            if self.path != "/v1/reports":
                return self.answer(404, {"error": "not found"})
            try:
                length = int(self.headers.get("Content-Length", ""))
            except ValueError:
                return self.answer(411, {"error": "length required"})
            if length < 0 or length > MAX_BYTES:
                self.close_connection = True
                return self.answer(413, {"error": "too large"})
            body = self.rfile.read(length)
            address = intake.address(self.client_address[0], self.headers.get("X-Forwarded-For"))
            status, answer = intake.take(address, self.headers, body)
            self.answer(status, answer)

    return Handler


def intake_from_environment():
    folder = os.environ.get("REPORTS_DIR")
    store = FolderStore(folder) if folder else BucketStore(os.environ["REPORTS_BUCKET"])
    return Intake(store, bits=int(os.environ.get("POW_BITS", "18")), limit=int(os.environ.get("RATE_LIMIT", "5")),
                  window=int(os.environ.get("RATE_WINDOW", "600")), proxy_hops=int(os.environ.get("PROXY_HOPS", "0")))


def main():
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    server = ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), handler_for(intake_from_environment()))
    log.info("listening")
    server.serve_forever()


if __name__ == "__main__":
    main()
