#!/usr/bin/env python3
"""Lima's sync relay: stores and forwards sealed records between a person's
own Macs, and can't read any of them.

Lima seals every record on the Mac (ChaChaPoly, with a key derived from the
pairing code only the Macs know) before it reaches this server. What the
relay sees is a pairing group's opaque id, each Mac's opaque handle, opaque
channel ids, sealed bytes, their sizes and times. It never sees the code, the
key, an Apple ID, a name, an address or a title. docs/architecture/
sync-relay.md has the protocol and the threat model.

Every group has three kinds of storage, all opaque:

  streams   one append-only log per Mac per channel (records, the Notebook,
            container tabs, sign-ins). Readers keep a cursor per Mac
            (generation:seq). A Mac compacts by posting under a new
            generation, which replaces its log.
  states    one small blob per Mac per channel (which tabs are open), kept
            while the Mac is connected and briefly after.
  mailboxes messages for one Mac (Take Over), deleted when it acknowledges
            them or after seven days.

A Mac that keeps GET /v1/g/<group>/events open hears, as server-sent
events, which channel changed, so changes arrive in about a second without
anyone polling.

Auth: the group's token (32 bytes, derived from the pairing code on the Mac,
separately from the sealing key) as "Authorization: Bearer <base64url>". The
relay keeps only its SHA-256, set by the first PUT of the group's pairing
record. A wrong token and a missing group both answer 404.

Nothing about the sender is kept or logged: no addresses, no access log.
Rate limits keep salted hashes of addresses in memory only.

Python's standard library only (http.server, sqlite3), as report-intake.

Environment:
  RELAY_DB          the SQLite file (/var/lib/lima-sync-relay/relay.db)
  PORT              8080; HOST 127.0.0.1 (Caddy in front terminates TLS)
  PROXY_HOPS        proxies that append to X-Forwarded-For (Caddy: 1)
  GROUP_BYTES       storage per group (268435456, 256 MB)
  MAX_BODY          one request's body (16777216, 16 MB)
  GROUP_RATE        requests per group per minute (600)
  ADDRESS_RATE      requests per address per minute (900)
  CREATE_RATE       new groups per address per hour (20)
  MAX_LISTENERS     open event streams in all (2000), per group 16
  GROUP_IDLE_DAYS   a group nobody used for this long is deleted (120)
  DEVICE_IDLE_DAYS  a Mac's logs, unused this long, are deleted (180)
  MAIL_DAYS         undelivered messages are deleted after (7)
"""
import base64
import collections
import hashlib
import hmac
import json
import logging
import os
import queue
import re
import secrets
import sqlite3
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

log = logging.getLogger("lima-sync-relay")

ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
STATE_MAX = 512 * 1024
PAIRING_MAX = 64 * 1024
MAIL_MAX = 4 * 1024 * 1024
MAILBOX_MESSAGES = 200
STATE_TTL_MAX = 24 * 3600
STATE_GRACE = 90          # a short-lived state (the live view) outlives its Mac's event stream by this long
STATE_LASTING = 3600      # one put for longer than this (open tabs, timers) keeps its own time instead
READ_LIMIT = 24 * 1024 * 1024
HEARTBEAT = 25
STREAM_LIFETIME = 3600
HEADER_SECONDS = 15

SCHEMA = """
CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, verifier BLOB NOT NULL, pairing BLOB NOT NULL,
  created REAL NOT NULL, seen REAL NOT NULL, bytes INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS streams (grp TEXT NOT NULL, channel TEXT NOT NULL, device TEXT NOT NULL, generation TEXT NOT NULL,
  next INTEGER NOT NULL, bytes INTEGER NOT NULL, seen REAL NOT NULL, PRIMARY KEY (grp, channel, device));
CREATE TABLE IF NOT EXISTS batches (grp TEXT NOT NULL, channel TEXT NOT NULL, device TEXT NOT NULL, seq INTEGER NOT NULL,
  data BLOB NOT NULL, at REAL NOT NULL, PRIMARY KEY (grp, channel, device, seq));
CREATE TABLE IF NOT EXISTS states (grp TEXT NOT NULL, channel TEXT NOT NULL, device TEXT NOT NULL, data BLOB NOT NULL,
  at REAL NOT NULL, expires REAL NOT NULL, PRIMARY KEY (grp, channel, device));
CREATE TABLE IF NOT EXISTS mail (id TEXT PRIMARY KEY, grp TEXT NOT NULL, device TEXT NOT NULL, data BLOB NOT NULL, at REAL NOT NULL);
CREATE INDEX IF NOT EXISTS mail_box ON mail (grp, device, at);
"""


class Refused(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def b64(data):
    return base64.b64encode(data).decode()


class Window:
    """Counts per key in a sliding window, by salted hash, in memory only."""

    def __init__(self, limit, seconds):
        self.limit, self.seconds = limit, seconds
        self.salt = secrets.token_bytes(16)
        self.hits = collections.defaultdict(collections.deque)
        self.lock = threading.Lock()

    def allow(self, key, now=None):
        now = time.time() if now is None else now
        digest = hashlib.sha256(self.salt + key.encode()).digest()[:12]
        with self.lock:
            hits = self.hits[digest]
            while hits and hits[0] <= now - self.seconds:
                hits.popleft()
            if len(hits) >= self.limit:
                return False
            hits.append(now)
            if len(self.hits) > 100_000:
                for stale in [k for k, v in self.hits.items() if not v or v[-1] <= now - self.seconds]:
                    del self.hits[stale]
            return True


class Relay:
    def __init__(self, path=":memory:", group_bytes=256 * 1024 * 1024, max_body=16 * 1024 * 1024, group_rate=600,
                 address_rate=900, create_rate=20, max_listeners=2000, group_listeners=16, group_idle_days=120,
                 device_idle_days=180, mail_days=7, proxy_hops=0, clock=time.time):
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.db.execute("PRAGMA journal_mode=WAL") if path != ":memory:" else None
        self.db.execute("PRAGMA synchronous=NORMAL")
        self.db.executescript(SCHEMA)
        self.lock = threading.RLock()
        self.group_bytes, self.max_body = group_bytes, max_body
        self.group_rate = Window(group_rate, 60)
        self.address_rate = Window(address_rate, 60)
        self.create_rate = Window(create_rate, 3600)
        self.max_listeners, self.group_listeners = max_listeners, group_listeners
        self.group_idle, self.device_idle, self.mail_age = group_idle_days * 86400, device_idle_days * 86400, mail_days * 86400
        self.proxy_hops = proxy_hops
        self.clock = clock
        self.listeners = collections.defaultdict(list)   # group -> [(device, queue)]

    # MARK: Auth

    @staticmethod
    def verifier(token):
        return hashlib.sha256(token).digest()

    @staticmethod
    def token(authorization):
        value = (authorization or "").strip()
        if not value.startswith("Bearer "):
            return None
        try:
            raw = base64.urlsafe_b64decode(value[7:].strip() + "==")
        except (ValueError, TypeError):
            return None
        return raw if len(raw) == 32 else None

    def check_ids(self, *ids):
        for value in ids:
            if not ID.match(value or ""):
                raise Refused(404, "not found")

    def authorize(self, group, token):
        """The group's row, when `token` is its token. A missing group and a
        wrong token look the same."""
        self.check_ids(group)
        if not self.group_rate.allow(group):
            raise Refused(429, "slow down")
        if token is None:
            raise Refused(404, "not found")
        with self.lock:
            row = self.db.execute("SELECT verifier, bytes FROM groups WHERE id = ?", (group,)).fetchone()
            if row is None or not hmac.compare_digest(row[0], self.verifier(token)):
                raise Refused(404, "not found")
            self.db.execute("UPDATE groups SET seen = ? WHERE id = ?", (self.clock(), group))
        return row

    def address(self, peer, forwarded):
        hops = [part.strip() for part in (forwarded or "").split(",") if part.strip()]
        if self.proxy_hops and len(hops) >= self.proxy_hops:
            return hops[-self.proxy_hops]
        return peer

    # MARK: Pairing

    def put_pairing(self, group, token, data, address):
        """Makes the group with its sealed pairing record, or confirms it.
        201 made, 200 the same record, 409 another one (another code)."""
        self.check_ids(group)
        if token is None:
            raise Refused(404, "not found")
        if not data or len(data) > PAIRING_MAX:
            raise Refused(413, "too large")
        with self.lock:
            row = self.db.execute("SELECT verifier, pairing FROM groups WHERE id = ?", (group,)).fetchone()
            if row is not None:
                if not hmac.compare_digest(row[0], self.verifier(token)):
                    raise Refused(404, "not found")
                return (200 if row[1] == data else 409), {}
            if not self.create_rate.allow(address):
                raise Refused(429, "slow down")
            now = self.clock()
            self.db.execute("INSERT INTO groups (id, verifier, pairing, created, seen, bytes) VALUES (?, ?, ?, ?, ?, ?)",
                            (group, self.verifier(token), data, now, now, len(data)))
        return 201, {}

    def get_pairing(self, group, token):
        self.authorize(group, token)
        with self.lock:
            return self.db.execute("SELECT pairing FROM groups WHERE id = ?", (group,)).fetchone()[0]

    # MARK: Streams

    def append(self, group, token, channel, device, generation, data):
        """Adds a batch of sealed records to `device`'s log on `channel`. A
        new generation replaces the log (a compaction)."""
        self.check_ids(channel, device, generation)
        _, used = self.authorize(group, token)
        if not data:
            raise Refused(400, "empty")
        if len(data) > self.max_body:
            raise Refused(413, "too large")
        now = self.clock()
        with self.lock:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                row = self.db.execute("SELECT generation, next, bytes FROM streams WHERE grp = ? AND channel = ? AND device = ?",
                                      (group, channel, device)).fetchone()
                freed = 0
                if row is None or row[0] != generation:
                    if row is not None:
                        freed = row[2]
                        self.db.execute("DELETE FROM batches WHERE grp = ? AND channel = ? AND device = ?", (group, channel, device))
                    seq, size = 0, 0
                else:
                    seq, size = row[1], row[2]
                if used - freed + len(data) > self.group_bytes:
                    raise Refused(507, "this pairing is full")
                self.db.execute("INSERT INTO batches (grp, channel, device, seq, data, at) VALUES (?, ?, ?, ?, ?, ?)",
                                (group, channel, device, seq, data, now))
                self.db.execute("INSERT OR REPLACE INTO streams (grp, channel, device, generation, next, bytes, seen) VALUES (?, ?, ?, ?, ?, ?, ?)",
                                (group, channel, device, generation, seq + 1, size + len(data), now))
                self.db.execute("UPDATE groups SET bytes = bytes - ? + ? WHERE id = ?", (freed, len(data), group))
                self.db.execute("COMMIT")
            except BaseException:
                self.db.execute("ROLLBACK")
                raise
        self.notify(group, device, {"k": "stream", "c": channel, "d": device})
        return {"generation": generation, "next": seq + 1}

    @staticmethod
    def cursors(text):
        """"device:generation:next,…" as {device: (generation, next)}."""
        out = {}
        for part in (text or "").split(","):
            pieces = part.split(":")
            if len(pieces) == 3 and ID.match(pieces[0]) and ID.match(pieces[1]) and pieces[2].isdigit():
                out[pieces[0]] = (pieces[1], int(pieces[2]))
        return out

    def read(self, group, token, channel, after):
        """Every Mac's batches on `channel` after the reader's cursors: from
        the start when the generation changed. At most READ_LIMIT bytes;
        `more` says to read again."""
        self.check_ids(channel)
        self.authorize(group, token)
        streams, total, more = [], 0, False
        with self.lock:
            rows = self.db.execute("SELECT device, generation, next FROM streams WHERE grp = ? AND channel = ? ORDER BY device",
                                   (group, channel)).fetchall()
            for device, generation, end in rows:
                known = after.get(device)
                start = known[1] if known and known[0] == generation else 0
                if start >= end:
                    continue
                parts, last = [], start
                for seq, data in self.db.execute("SELECT seq, data FROM batches WHERE grp = ? AND channel = ? AND device = ? AND seq >= ? ORDER BY seq",
                                                 (group, channel, device, start)):
                    if total + len(data) > READ_LIMIT and (parts or streams):
                        more = True
                        break
                    parts.append(data)
                    total += len(data)
                    last = seq + 1
                if parts:
                    streams.append({"d": device, "g": generation, "next": last, "data": b64(b"".join(parts))})
                if more:
                    break
        return {"streams": streams, "more": more}

    # MARK: States

    def put_state(self, group, token, channel, device, data, ttl):
        self.check_ids(channel, device)
        self.authorize(group, token)
        if len(data) > STATE_MAX:
            raise Refused(413, "too large")
        now = self.clock()
        ttl = max(10, min(STATE_TTL_MAX, ttl))
        with self.lock:
            if data:
                self.db.execute("INSERT OR REPLACE INTO states (grp, channel, device, data, at, expires) VALUES (?, ?, ?, ?, ?, ?)",
                                (group, channel, device, data, now, now + ttl))
            else:
                self.db.execute("DELETE FROM states WHERE grp = ? AND channel = ? AND device = ?", (group, channel, device))
        self.notify(group, device, {"k": "state", "c": channel, "d": device})
        return {}

    def states(self, group, token, channel):
        self.check_ids(channel)
        self.authorize(group, token)
        now = self.clock()
        with self.lock:
            rows = self.db.execute("SELECT device, data, at FROM states WHERE grp = ? AND channel = ? AND expires > ? ORDER BY device",
                                   (group, channel, now)).fetchall()
        return {"states": [{"d": d, "data": b64(data), "at": at} for d, data, at in rows]}

    # MARK: Mailboxes

    def send(self, group, token, device, data):
        self.check_ids(device)
        self.authorize(group, token)
        if not data:
            raise Refused(400, "empty")
        if len(data) > MAIL_MAX:
            raise Refused(413, "too large")
        ident = uuid.uuid4().hex
        with self.lock:
            count = self.db.execute("SELECT COUNT(*) FROM mail WHERE grp = ? AND device = ?", (group, device)).fetchone()[0]
            if count >= MAILBOX_MESSAGES:
                raise Refused(507, "that Mac's mailbox is full")
            self.db.execute("INSERT INTO mail (id, grp, device, data, at) VALUES (?, ?, ?, ?, ?)", (ident, group, device, data, self.clock()))
        self.notify(group, None, {"k": "mail", "d": device}, only=device)
        return {"id": ident}

    def inbox(self, group, token, device):
        self.check_ids(device)
        self.authorize(group, token)
        with self.lock:
            rows = self.db.execute("SELECT id, data, at FROM mail WHERE grp = ? AND device = ? ORDER BY at", (group, device)).fetchall()
        return {"messages": [{"id": i, "data": b64(data), "at": at} for i, data, at in rows]}

    def ack(self, group, token, device, ident):
        self.check_ids(device)
        self.authorize(group, token)
        with self.lock:
            self.db.execute("DELETE FROM mail WHERE id = ? AND grp = ? AND device = ?", (ident, group, device))
        return {}

    # MARK: Devices

    def devices(self, group, token):
        self.authorize(group, token)
        now = self.clock()
        with self.lock:
            rows = self.db.execute("SELECT device, MAX(seen) FROM streams WHERE grp = ? GROUP BY device", (group,)).fetchall()
            seen = {d: at for d, at in rows}
            for d, at in self.db.execute("SELECT device, MAX(at) FROM states WHERE grp = ? AND expires > ? GROUP BY device", (group, now)):
                seen[d] = max(seen.get(d, 0), at)
        live = {d for d, _ in self.listeners.get(group, [])}
        return {"devices": [{"d": d, "seen": at, "connected": d in live} for d, at in sorted(seen.items())]}

    def forget(self, group, token, device):
        """A Mac left the pairing: its logs, states and mail go."""
        self.check_ids(device)
        self.authorize(group, token)
        with self.lock:
            freed = self.db.execute("SELECT COALESCE(SUM(bytes), 0) FROM streams WHERE grp = ? AND device = ?", (group, device)).fetchone()[0]
            for table in ("streams", "batches", "states", "mail"):
                self.db.execute(f"DELETE FROM {table} WHERE grp = ? AND device = ?", (group, device))
            self.db.execute("UPDATE groups SET bytes = MAX(0, bytes - ?) WHERE id = ?", (freed, group))
            left = self.db.execute("SELECT COUNT(*) FROM streams WHERE grp = ?", (group,)).fetchone()[0]
            # A Mac that's connected but hasn't written yet is still paired.
            listening = any(d != device for d, _ in self.listeners.get(group, []))
            if left == 0 and not listening:
                # The last Mac left: nothing of the pairing stays.
                self.db.execute("DELETE FROM groups WHERE id = ?", (group,))
                self.db.execute("DELETE FROM states WHERE grp = ?", (group,))
                self.db.execute("DELETE FROM mail WHERE grp = ?", (group,))
        self.notify(group, device, {"k": "left", "d": device})
        return {}

    # MARK: Push

    def listen(self, group, token, device):
        self.check_ids(device)
        self.authorize(group, token)
        with self.lock:
            total = sum(len(v) for v in self.listeners.values())
            mine = self.listeners[group]
            if total >= self.max_listeners or len(mine) >= self.group_listeners:
                raise Refused(503, "busy")
            inbox = queue.Queue(maxsize=256)
            mine.append((device, inbox))
        return inbox

    def unlisten(self, group, device, inbox):
        with self.lock:
            mine = self.listeners.get(group, [])
            if (device, inbox) in mine:
                mine.remove((device, inbox))
            if not mine:
                self.listeners.pop(group, None)
            still = any(d == device for d, _ in mine)
            if not still:
                # The live view of a Mac that went away fades soon. Its open tabs
                # and timers stay as long as it asked: a closed MacBook's pages are
                # what you want on the phone, and readers see it isn't connected.
                self.db.execute("UPDATE states SET expires = MIN(expires, ?) WHERE grp = ? AND device = ? AND expires - at <= ?",
                                (self.clock() + STATE_GRACE, group, device, STATE_LASTING))
        if not still:
            self.notify(group, device, {"k": "away", "d": device})

    def notify(self, group, writer, event, only=None):
        with self.lock:
            targets = [(d, q) for d, q in self.listeners.get(group, []) if d != writer and (only is None or d == only)]
        for _, inbox in targets:
            try:
                inbox.put_nowait(event)
            except queue.Full:
                pass

    # MARK: Retention

    def sweep(self):
        now = self.clock()
        with self.lock:
            self.db.execute("DELETE FROM states WHERE expires <= ?", (now,))
            self.db.execute("DELETE FROM mail WHERE at <= ?", (now - self.mail_age,))
            for group, device, size in self.db.execute("SELECT grp, device, SUM(bytes) FROM streams GROUP BY grp, device HAVING MAX(seen) <= ?",
                                                       (now - self.device_idle,)).fetchall():
                self.db.execute("DELETE FROM batches WHERE grp = ? AND device = ?", (group, device))
                self.db.execute("DELETE FROM streams WHERE grp = ? AND device = ?", (group, device))
                self.db.execute("UPDATE groups SET bytes = MAX(0, bytes - ?) WHERE id = ?", (size, group))
            for (group,) in self.db.execute("SELECT id FROM groups WHERE seen <= ?", (now - self.group_idle,)).fetchall():
                for table in ("streams", "batches", "states", "mail"):
                    self.db.execute(f"DELETE FROM {table} WHERE grp = ?", (group,))
                self.db.execute("DELETE FROM groups WHERE id = ?", (group,))


def handler_for(relay):
    route = re.compile(r"^/v1/g/([^/]+)(?:/(pairing|s|state|m|d|events|devices)(?:/([^/]+))?(?:/([^/]+))?)?$")

    class Handler(BaseHTTPRequestHandler):
        server_version = "lima-sync-relay"
        sys_version = ""
        protocol_version = "HTTP/1.1"
        timeout = HEADER_SECONDS

        def log_message(self, *_):
            pass  # no access log: it would hold addresses

        def reply(self, status, body=None, raw=None):
            data = raw if raw is not None else json.dumps(body or {}).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/octet-stream" if raw is not None else "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            try:
                self.end_headers()
                self.wfile.write(data)
            except OSError:
                self.close_connection = True

        def body(self):
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                raise Refused(411, "length required")
            if length < 0 or length > relay.max_body:
                self.close_connection = True
                raise Refused(413, "too large")
            data = b""
            while len(data) < length:
                chunk = self.rfile.read(min(1 << 20, length - len(data)))
                if not chunk:
                    raise Refused(400, "short body")
                data += chunk
            return data

        def handle_one(self, method):
            path, _, query = self.path.partition("?")
            params = {k: v[-1] for k, v in parse_qs(query).items()}
            address = relay.address(self.client_address[0], self.headers.get("X-Forwarded-For"))
            try:
                if path in ("/health", "/v1/health") and method == "GET":
                    return self.reply(200, {"ok": True})
                if not relay.address_rate.allow(address):
                    raise Refused(429, "slow down")
                match = route.match(path)
                if not match:
                    raise Refused(404, "not found")
                group, kind, one, two = match.groups()
                token = relay.token(self.headers.get("Authorization"))
                if kind == "pairing" and method == "PUT" and one is None:
                    status, answer = relay.put_pairing(group, token, self.body(), address)
                    return self.reply(status, answer)
                if kind == "pairing" and method == "GET" and one is None:
                    return self.reply(200, raw=relay.get_pairing(group, token))
                if kind == "s" and method == "POST" and one and two:
                    return self.reply(200, relay.append(group, token, one, two, params.get("generation", ""), self.body()))
                if kind == "s" and method == "GET" and one and two is None:
                    return self.reply(200, relay.read(group, token, one, relay.cursors(params.get("after"))))
                if kind == "state" and method == "PUT" and one and two:
                    return self.reply(200, relay.put_state(group, token, one, two, self.body(), int(params.get("ttl", "600") or 600)))
                if kind == "state" and method == "GET" and one and two is None:
                    return self.reply(200, relay.states(group, token, one))
                if kind == "m" and method == "POST" and one and two is None:
                    return self.reply(200, relay.send(group, token, one, self.body()))
                if kind == "m" and method == "GET" and one and two is None:
                    return self.reply(200, relay.inbox(group, token, one))
                if kind == "m" and method == "DELETE" and one and two:
                    return self.reply(200, relay.ack(group, token, one, two))
                if kind == "devices" and method == "GET" and one is None:
                    return self.reply(200, relay.devices(group, token))
                if kind == "d" and method == "DELETE" and one and two is None:
                    return self.reply(200, relay.forget(group, token, one))
                if kind == "events" and method == "GET" and one is None:
                    return self.events(group, token, params.get("d", ""))
                raise Refused(404, "not found")
            except Refused as refused:
                if method in ("PUT", "POST") and refused.status in (404, 413, 429):
                    self.close_connection = True
                return self.reply(refused.status, {"error": refused.message})
            except ValueError:
                return self.reply(400, {"error": "bad request"})

        def events(self, group, token, device):
            inbox = relay.listen(group, token, device)
            try:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Accel-Buffering", "no")
                self.end_headers()
                self.close_connection = True
                self.wfile.write(b": lima\n\n")
                self.wfile.flush()
                end = time.time() + STREAM_LIFETIME
                while time.time() < end:
                    try:
                        event = inbox.get(timeout=HEARTBEAT)
                        self.wfile.write(b"data: " + json.dumps(event).encode() + b"\n\n")
                    except queue.Empty:
                        self.wfile.write(b": .\n\n")
                    self.wfile.flush()
            except OSError:
                pass
            finally:
                relay.unlisten(group, device, inbox)

        def do_GET(self):
            self.handle_one("GET")

        def do_PUT(self):
            self.handle_one("PUT")

        def do_POST(self):
            self.handle_one("POST")

        def do_DELETE(self):
            self.handle_one("DELETE")

    return Handler


def relay_from_environment():
    env = os.environ.get
    return Relay(path=env("RELAY_DB", "/var/lib/lima-sync-relay/relay.db"), group_bytes=int(env("GROUP_BYTES", str(256 << 20))),
                 max_body=int(env("MAX_BODY", str(16 << 20))), group_rate=int(env("GROUP_RATE", "600")),
                 address_rate=int(env("ADDRESS_RATE", "900")), create_rate=int(env("CREATE_RATE", "20")),
                 max_listeners=int(env("MAX_LISTENERS", "2000")), group_idle_days=int(env("GROUP_IDLE_DAYS", "120")),
                 device_idle_days=int(env("DEVICE_IDLE_DAYS", "180")), mail_days=int(env("MAIL_DAYS", "7")),
                 proxy_hops=int(env("PROXY_HOPS", "0")))


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128


def serve(relay, host="127.0.0.1", port=8080):
    server = Server((host, port), handler_for(relay))

    def sweeper():
        while True:
            time.sleep(600)
            try:
                relay.sweep()
            except Exception:  # noqa: BLE001 — never let retention stop the server
                log.exception("sweep")

    threading.Thread(target=sweeper, daemon=True).start()
    return server


def main():
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    relay = relay_from_environment()
    relay.sweep()
    server = serve(relay, os.environ.get("HOST", "127.0.0.1"), int(os.environ.get("PORT", "8080")))
    log.info("listening")
    print(f"listening on {server.server_address[0]}:{server.server_address[1]}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
