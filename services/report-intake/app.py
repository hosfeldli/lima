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

Counts (round 8): each report also leaves an empty marker in a second
bucket, named by day, Lima version and kind (report, crash, freeze), so the
rollout guard can see whether a release brought more crashes or freezes.

POST /v1/site-fixes takes, from people who agreed, only a site's name and
which fix made it load ({"schema": 1, "site": "example.com", "fix":
"dns+tracking"}), gzipped with the same proof of work, and counts it the
same way. Nothing else is kept.

GET /v1/stats?days=N (at most 30), with "Authorization: Bearer
<STATS_TOKEN>", answers with totals only: reports, crashes and freezes per
version per day, and site-fix counts. Never a report, a reference or who
sent anything. Without STATS_TOKEN set, it doesn't exist.

Environment:
  REPORTS_BUCKET  the private bucket (required unless REPORTS_DIR is set)
  REPORTS_DIR     write to this folder instead (local runs and tests)
  COUNTS_BUCKET   the bucket for counts (optional; COUNTS_DIR locally)
  STATS_TOKEN     the bearer token GET /v1/stats needs (optional)
  PORT            8080 by default (Cloud Run sets it)
  POW_BITS        leading zero bits the proof needs (18, as Lima sends)
  RATE_LIMIT      reports per address per RATE_WINDOW seconds (5 per 600)
  PROXY_HOPS      proxies in front that append to X-Forwarded-For (Cloud Run: 0)

Slow senders can't hold the service: an IPv6 sender counts by its /64 (one
connection's worth of addresses), each sender may have two requests in
flight, headers must arrive within HEADER_SECONDS and a body at least
MIN_BYTES_PER_SECOND after a short grace, or the connection is dropped.
"""
import collections
import datetime
import hashlib
import hmac
import ipaddress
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
HEADER_SECONDS = 10            # the request line and headers, and each read after
BODY_GRACE_SECONDS = 5         # a body may start slowly...
MIN_BYTES_PER_SECOND = 50_000  # ...then must keep at least this pace (2 MB: 45 s at most)
MAX_IN_FLIGHT = 2              # requests one sender may have open at once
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


class CountBucket:
    """The counts bucket: empty markers the service creates and lists. It
    holds no report and nothing about who sent one."""

    def __init__(self, name):
        from google.cloud import storage
        self.client = storage.Client()
        self.bucket = self.client.bucket(name)

    def create(self, name, data):
        from google.api_core import exceptions
        try:
            self.bucket.blob(name).upload_from_string(data, content_type="application/octet-stream", if_generation_match=0)
        except exceptions.PreconditionFailed:
            return False
        return True

    def list(self, prefix):
        return [blob.name for blob in self.client.list_blobs(self.bucket, prefix=prefix)]


class FolderStore:
    """A folder on disk, for local runs and tests."""

    def __init__(self, path):
        self.path = path

    def list(self, prefix):
        found = []
        for root, _, names in os.walk(self.path):
            for name in names:
                relative = os.path.relpath(os.path.join(root, name), self.path).replace(os.sep, "/")
                if relative.startswith(prefix):
                    found.append(relative)
        return sorted(found)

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

def sender(address):
    """Who is sending, for the limits: an IPv4 address, or an IPv6 address's
    /64 (one subscriber's block, so rotating addresses within it doesn't
    help). Anything else is taken as given."""
    text = str(address or "").strip()
    try:
        ip = ipaddress.ip_address(text[1:-1] if text.startswith("[") and text.endswith("]") else text)
    except ValueError:
        return text
    if ip.version == 6:
        if ip.ipv4_mapped:
            return str(ip.ipv4_mapped)
        return str(ipaddress.IPv6Network((ip, 64), strict=False))
    return str(ip)


class InFlight:
    """At most `limit` open requests per sender (salted hashes, kept only
    while a request is open), so one sender's slow bodies can't take every
    worker."""

    def __init__(self, limit=MAX_IN_FLIGHT):
        self.limit = limit
        self.salt = secrets.token_bytes(16)
        self.open = collections.Counter()
        self.lock = threading.Lock()

    def enter(self, address):
        key = hashlib.sha256(self.salt + sender(address).encode()).digest()
        with self.lock:
            if self.open[key] >= self.limit:
                return None
            self.open[key] += 1
            return key

    def leave(self, key):
        with self.lock:
            self.open[key] -= 1
            if self.open[key] <= 0:
                del self.open[key]


class TooSlow(Exception):
    pass


def read_body(rfile, length, clock=time.monotonic):
    """`length` bytes, or TooSlow when they come slower than the minimum
    pace (each read also times out after HEADER_SECONDS)."""
    started = clock()
    deadline = started + BODY_GRACE_SECONDS + length / MIN_BYTES_PER_SECOND
    chunks, got = [], 0
    while got < length:
        if clock() > deadline:
            raise TooSlow()
        read = getattr(rfile, "read1", rfile.read)
        chunk = read(min(65536, length - got))
        if not chunk:
            raise TooSlow()
        chunks.append(chunk)
        got += len(chunk)
    return b"".join(chunks)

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
        key = hashlib.sha256(self.salt + sender(address).encode()).digest()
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


# MARK: Counts

VERSION = re.compile(r"^Lima (\d{1,3}\.\d{1,3}\.\d{1,3}) ")
SITE = re.compile(r"^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
FIXES = ("adblock", "connections", "dns", "tracking")
KINDS = ("report", "crash", "freeze")


def classify(report):
    """(version, kinds) for a validated report: the version from "This Mac"
    and whether its crash notes or freeze reports hold anything."""
    version = "unknown"
    kinds = ["report"]
    for section in report["sections"]:
        if section["id"] == "system":
            for line in section["lines"]:
                match = VERSION.match(line)
                if match:
                    version = match.group(1)
        if section["id"] in ("crashes", "freezes") and [line for line in section["lines"] if line.strip() and line.strip() != "None"]:
            kinds.append("crash" if section["id"] == "crashes" else "freeze")
    return version, kinds


def valid_fix(value):
    """{"schema": 1, "site", "fix"} → (site, fix), or raises Invalid."""
    if not isinstance(value, dict) or set(value) != {"schema", "site", "fix"} or value["schema"] != 1:
        raise Invalid(400, "fields")
    site, fix = value["site"], value["fix"]
    if not isinstance(site, str) or not SITE.match(site):
        raise Invalid(400, "site")
    parts = fix.split("+") if isinstance(fix, str) else []
    if not parts or parts != sorted(set(parts)) or any(part not in FIXES for part in parts) or fix == "connections":
        raise Invalid(400, "fix")
    return site, fix


def tally(counts, days, now=None):
    """Totals from the counts store for the last `days` days (today included)."""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    wanted = {(now - datetime.timedelta(days=offset)).strftime("%Y-%m-%d") for offset in range(days)}
    versions = {}
    fixes = collections.Counter()
    for name in counts.list("counts/"):
        parts = name.split("/")
        if len(parts) != 5 or parts[1] not in wanted or parts[3] not in KINDS:
            continue
        _, day, version, kind, _ = parts
        entry = versions.setdefault(version, {"report": 0, "crash": 0, "freeze": 0, "byDay": {}})
        entry[kind] += 1
        entry["byDay"].setdefault(day, {"report": 0, "crash": 0, "freeze": 0})[kind] += 1
    for name in counts.list("sitefixes/"):
        parts = name.split("/")
        if len(parts) == 5 and parts[1] in wanted:
            fixes[f"{parts[2]}|{parts[3]}"] += 1
    return {"days": days, "versions": versions, "siteFixes": dict(sorted(fixes.items()))}


# MARK: The service

class Intake:
    def __init__(self, store, bits=18, limit=5, window=600, proxy_hops=0, counts=None, stats_token=None):
        self.store, self.bits, self.proxy_hops = store, bits, proxy_hops
        self.counts, self.stats_token = counts, stats_token
        self.rate = RateLimit(limit, window)
        self.in_flight = InFlight()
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
                    self.count(day, ref, report)
                    return 201, {"reference": ref}
            raise Invalid(503, "try again")
        except Invalid as error:
            return error.status, {"error": str(error)}
        except Exception:  # noqa: BLE001 — the answer never says more
            log.exception("report failed")
            return 500, {"error": "couldn't store the report"}

    def count(self, day, ref, report):
        """Markers for the rollout guard: day, version and kind, nothing else."""
        if not self.counts:
            return
        version, kinds = classify(report)
        for kind in kinds:
            try:
                self.counts.create(f"counts/{day}/{version}/{kind}/{ref}", b"")
            except Exception:  # noqa: BLE001 — a count never fails a report
                log.warning("couldn't count a report")

    def take_fix(self, address, headers, body, now=None):
        """POST /v1/site-fixes: a site and the fix that worked. Returns (status, answer)."""
        try:
            if not self.counts:
                raise Invalid(404, "not found")
            if not self.rate.allow(address, now):
                raise Invalid(429, "slow down")
            if (headers.get("Content-Encoding") or "").lower() != "gzip":
                raise Invalid(415, "gzip only")
            body_hash = check_proof(headers.get("X-Lima-Proof"), body, self.bits, now)
            site, fix = valid_fix(self.parse(unzip(body)))
            # Many people send the same few bytes, so a replay is the same
            # body with the same proof, not just the same body.
            replay = hashlib.sha256(f"{body_hash}:{headers.get('X-Lima-Proof')}".encode()).hexdigest()
            if not self.seen.add(replay, time.time() if now is None else now):
                raise Invalid(409, "already received")
            day = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
            self.counts.create(f"sitefixes/{day}/{site}/{fix}/{secrets.token_hex(8)}", b"")
            log.info("counted a site fix")
            return 202, {"ok": True}
        except Invalid as error:
            return error.status, {"error": str(error)}
        except Exception:  # noqa: BLE001
            log.exception("site fix failed")
            return 500, {"error": "couldn't count it"}

    def stats(self, authorization, query, now=None):
        """GET /v1/stats: totals only, for the rollout guard. Returns (status, answer)."""
        if not self.counts or not self.stats_token:
            return 404, {"error": "not found"}
        given = (authorization or "").removeprefix("Bearer ").strip()
        if not given or not hmac.compare_digest(given.encode(), self.stats_token.encode()):
            return 401, {"error": "not authorized"}
        match = re.fullmatch(r"days=(\d{1,2})", query or "days=2")
        days = min(30, max(1, int(match.group(1)))) if match else 2
        return 200, tally(self.counts, days, now)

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
        # Each socket read (the request line, headers and every body read)
        # gives up after this long; read_body also enforces a minimum pace.
        timeout = HEADER_SECONDS

        def log_message(self, *_):
            pass  # no access log: it would hold addresses

        def answer(self, status, body):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            try:
                self.end_headers()
                self.wfile.write(data)
            except OSError:
                # The sender went away. Nothing is logged: the default
                # error handler would print its address.
                self.close_connection = True

        def do_GET(self):
            if self.path == "/health":
                return self.answer(200, {"ok": True})
            path, _, query = self.path.partition("?")
            if path == "/v1/stats":
                return self.answer(*intake.stats(self.headers.get("Authorization"), query))
            self.answer(404, {"error": "not found"})

        def do_POST(self):
            if self.path not in ("/v1/reports", "/v1/site-fixes"):
                return self.answer(404, {"error": "not found"})
            try:
                length = int(self.headers.get("Content-Length", ""))
            except ValueError:
                return self.answer(411, {"error": "length required"})
            if length < 0 or length > MAX_BYTES:
                self.close_connection = True
                return self.answer(413, {"error": "too large"})
            address = intake.address(self.client_address[0], self.headers.get("X-Forwarded-For"))
            slot = intake.in_flight.enter(address)
            if slot is None:
                self.close_connection = True
                return self.answer(429, {"error": "slow down"})
            try:
                try:
                    body = read_body(self.rfile, length)
                except (TooSlow, OSError):
                    self.close_connection = True
                    return self.answer(408, {"error": "too slow"})
                take = intake.take_fix if self.path == "/v1/site-fixes" else intake.take
                status, answer = take(address, self.headers, body)
                self.answer(status, answer)
            finally:
                intake.in_flight.leave(slot)

    return Handler


def intake_from_environment():
    folder = os.environ.get("REPORTS_DIR")
    store = FolderStore(folder) if folder else BucketStore(os.environ["REPORTS_BUCKET"])
    counts_folder, counts_bucket = os.environ.get("COUNTS_DIR"), os.environ.get("COUNTS_BUCKET")
    counts = FolderStore(counts_folder) if counts_folder else CountBucket(counts_bucket) if counts_bucket else None
    return Intake(store, bits=int(os.environ.get("POW_BITS", "18")), limit=int(os.environ.get("RATE_LIMIT", "5")),
                  window=int(os.environ.get("RATE_WINDOW", "600")), proxy_hops=int(os.environ.get("PROXY_HOPS", "0")),
                  counts=counts, stats_token=os.environ.get("STATS_TOKEN") or None)


def main():
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    server = ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), handler_for(intake_from_environment()))
    log.info("listening")
    server.serve_forever()


if __name__ == "__main__":
    main()
