#!/usr/bin/env python3
"""The sync relay's own tests: python3 -m unittest services/sync-relay/test_relay.py"""
import base64
import http.client
import json
import os
import sys
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import relay as relay_module  # noqa: E402
from relay import Refused, Relay  # noqa: E402

GROUP = "g" * 32
TOKEN = bytes(range(32))
OTHER = bytes(range(1, 33))
A, B = "deviceAAAA", "deviceBBBB"
CHAN = "chan0001"


def bearer(token):
    return "Bearer " + base64.urlsafe_b64encode(token).decode().rstrip("=")


class Clock:
    def __init__(self):
        self.now = 1_000_000.0

    def __call__(self):
        return self.now


class RelayLogic(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.relay = Relay(clock=self.clock, group_bytes=10_000)
        self.assertEqual(self.relay.put_pairing(GROUP, TOKEN, b"sealed-pairing", "1.2.3.4")[0], 201)

    def test_pairing_is_made_once_and_hidden_from_wrong_tokens(self):
        self.assertEqual(self.relay.put_pairing(GROUP, TOKEN, b"sealed-pairing", "1.2.3.4")[0], 200)
        self.assertEqual(self.relay.put_pairing(GROUP, TOKEN, b"another", "1.2.3.4")[0], 409)
        self.assertEqual(self.relay.get_pairing(GROUP, TOKEN), b"sealed-pairing")
        for token in (OTHER, None):
            with self.assertRaises(Refused) as caught:
                self.relay.get_pairing(GROUP, token)
            self.assertEqual(caught.exception.status, 404)
        # A group that doesn't exist answers the same way.
        with self.assertRaises(Refused) as caught:
            self.relay.get_pairing("h" * 32, TOKEN)
        self.assertEqual(caught.exception.status, 404)
        with self.assertRaises(Refused):
            self.relay.put_pairing(GROUP, OTHER, b"sealed-pairing", "1.2.3.4")

    def test_stores_only_a_hash_of_the_token(self):
        row = self.relay.db.execute("SELECT verifier FROM groups").fetchone()
        self.assertNotEqual(row[0], TOKEN)
        self.assertEqual(len(row[0]), 32)

    def test_streams_forward_from_cursors_and_restart_on_a_new_generation(self):
        self.relay.append(GROUP, TOKEN, CHAN, A, "gen00001", b"one")
        self.relay.append(GROUP, TOKEN, CHAN, A, "gen00001", b"two")
        first = self.relay.read(GROUP, TOKEN, CHAN, {})
        self.assertEqual(len(first["streams"]), 1)
        stream = first["streams"][0]
        self.assertEqual(base64.b64decode(stream["data"]), b"onetwo")
        self.assertEqual((stream["g"], stream["next"]), ("gen00001", 2))
        self.assertEqual(self.relay.read(GROUP, TOKEN, CHAN, {A: ("gen00001", 2)})["streams"], [])
        self.relay.append(GROUP, TOKEN, CHAN, A, "gen00001", b"three")
        later = self.relay.read(GROUP, TOKEN, CHAN, {A: ("gen00001", 2)})["streams"][0]
        self.assertEqual(base64.b64decode(later["data"]), b"three")
        # A compaction: a new generation replaces the log; readers start again.
        self.relay.append(GROUP, TOKEN, CHAN, A, "gen00002", b"all")
        again = self.relay.read(GROUP, TOKEN, CHAN, {A: ("gen00001", 3)})["streams"][0]
        self.assertEqual((base64.b64decode(again["data"]), again["g"], again["next"]), (b"all", "gen00002", 1))
        used = self.relay.db.execute("SELECT bytes FROM groups").fetchone()[0]
        self.assertEqual(used, len(b"sealed-pairing") + 3)

    def test_size_caps(self):
        with self.assertRaises(Refused) as caught:
            self.relay.append(GROUP, TOKEN, CHAN, A, "gen00001", b"x" * 20_000)
        self.assertEqual(caught.exception.status, 507)
        small = Relay(clock=self.clock, max_body=10)
        small.put_pairing(GROUP, TOKEN, b"p", "addr")
        with self.assertRaises(Refused) as caught:
            small.append(GROUP, TOKEN, CHAN, A, "gen00001", b"x" * 11)
        self.assertEqual(caught.exception.status, 413)
        with self.assertRaises(Refused):
            self.relay.put_pairing("k" * 32, TOKEN, b"x" * (relay_module.PAIRING_MAX + 1), "addr")

    def test_ids_are_checked(self):
        for bad in ("short", "../../etc", "a" * 65, "with space1"):
            with self.assertRaises(Refused):
                self.relay.append(GROUP, TOKEN, bad, A, "gen00001", b"x")

    def test_states_expire_and_fade_when_a_mac_goes_away(self):
        self.relay.put_state(GROUP, TOKEN, CHAN, A, b"tabs", 600)
        self.assertEqual(len(self.relay.states(GROUP, TOKEN, CHAN)["states"]), 1)
        inbox = self.relay.listen(GROUP, TOKEN, A)
        self.relay.unlisten(GROUP, A, inbox)
        self.clock.now += relay_module.STATE_GRACE + 1
        self.assertEqual(self.relay.states(GROUP, TOKEN, CHAN)["states"], [])
        self.relay.put_state(GROUP, TOKEN, CHAN, B, b"tabs", 30)
        self.clock.now += 31
        self.assertEqual(self.relay.states(GROUP, TOKEN, CHAN)["states"], [])

    def test_a_state_put_to_last_outlives_its_mac_being_closed(self):
        self.relay.put_state(GROUP, TOKEN, CHAN, A, b"open tabs", 24 * 3600)
        self.relay.unlisten(GROUP, A, self.relay.listen(GROUP, TOKEN, A))
        self.clock.now += 23 * 3600
        self.assertEqual(len(self.relay.states(GROUP, TOKEN, CHAN)["states"]), 1)
        self.assertEqual([d for d in self.relay.devices(GROUP, TOKEN)["devices"] if d.get("connected")], [])
        self.clock.now += 3601
        self.assertEqual(self.relay.states(GROUP, TOKEN, CHAN)["states"], [])
        # Told to go, it goes at once.
        self.relay.put_state(GROUP, TOKEN, CHAN, A, b"open tabs", 24 * 3600)
        self.relay.put_state(GROUP, TOKEN, CHAN, A, b"", 10)
        self.assertEqual(self.relay.states(GROUP, TOKEN, CHAN)["states"], [])

    def test_mailboxes_deliver_once_and_expire(self):
        sent = self.relay.send(GROUP, TOKEN, B, b"take-over")
        messages = self.relay.inbox(GROUP, TOKEN, B)["messages"]
        self.assertEqual([base64.b64decode(m["data"]) for m in messages], [b"take-over"])
        self.relay.ack(GROUP, TOKEN, B, sent["id"])
        self.assertEqual(self.relay.inbox(GROUP, TOKEN, B)["messages"], [])
        self.relay.send(GROUP, TOKEN, B, b"late")
        self.clock.now += 8 * 86400
        self.relay.sweep()
        self.assertEqual(self.relay.inbox(GROUP, TOKEN, B)["messages"], [])

    def test_push_reaches_other_macs_not_the_writer(self):
        mine, theirs = self.relay.listen(GROUP, TOKEN, A), self.relay.listen(GROUP, TOKEN, B)
        self.relay.append(GROUP, TOKEN, CHAN, A, "gen00001", b"x")
        self.assertEqual(theirs.get_nowait(), {"k": "stream", "c": CHAN, "d": A})
        self.assertTrue(mine.empty())
        self.relay.send(GROUP, TOKEN, A, b"for A")
        self.assertEqual(mine.get_nowait()["k"], "mail")
        self.assertTrue(theirs.empty())

    def test_listener_caps(self):
        capped = Relay(clock=self.clock, group_listeners=2)
        capped.put_pairing(GROUP, TOKEN, b"p", "addr")
        capped.listen(GROUP, TOKEN, A)
        capped.listen(GROUP, TOKEN, B)
        with self.assertRaises(Refused) as caught:
            capped.listen(GROUP, TOKEN, "deviceCCCC")
        self.assertEqual(caught.exception.status, 503)

    def test_rate_limits(self):
        limited = Relay(clock=self.clock, group_rate=3, create_rate=1)
        limited.put_pairing(GROUP, TOKEN, b"p", "addr")
        for _ in range(3):
            limited.devices(GROUP, TOKEN)
        with self.assertRaises(Refused) as caught:
            limited.devices(GROUP, TOKEN)
        self.assertEqual(caught.exception.status, 429)
        with self.assertRaises(Refused) as caught:
            limited.put_pairing("n" * 32, TOKEN, b"p", "addr")
        self.assertEqual(caught.exception.status, 429)

    def test_retention_and_forgetting(self):
        self.relay.append(GROUP, TOKEN, CHAN, A, "gen00001", b"a")
        self.relay.append(GROUP, TOKEN, CHAN, B, "gen00001", b"b")
        self.relay.forget(GROUP, TOKEN, A)
        self.assertEqual([s["d"] for s in self.relay.read(GROUP, TOKEN, CHAN, {})["streams"]], [B])
        self.relay.forget(GROUP, TOKEN, B)
        # The last Mac left: the pairing is gone too.
        with self.assertRaises(Refused):
            self.relay.get_pairing(GROUP, TOKEN)
        self.relay.put_pairing(GROUP, TOKEN, b"p", "addr")
        self.relay.append(GROUP, TOKEN, CHAN, A, "gen00001", b"a")
        self.clock.now += 181 * 86400
        self.relay.sweep()
        self.assertEqual(self.relay.db.execute("SELECT COUNT(*) FROM groups").fetchone()[0], 0)

    def test_a_connected_mac_keeps_the_pairing_when_the_only_writer_leaves(self):
        self.relay.append(GROUP, TOKEN, CHAN, A, "gen00001", b"a")
        inbox = self.relay.listen(GROUP, TOKEN, B)
        self.relay.forget(GROUP, TOKEN, A)
        # Still there for B (get_pairing refuses a pairing that's gone), and A is out of it.
        self.relay.get_pairing(GROUP, TOKEN)
        self.assertEqual(self.relay.read(GROUP, TOKEN, CHAN, {})["streams"], [])
        # B writes later, with the same code: no new pairing needed.
        self.relay.append(GROUP, TOKEN, CHAN, B, "gen00001", b"b")
        self.assertEqual([s["d"] for s in self.relay.read(GROUP, TOKEN, CHAN, {})["streams"]], [B])
        self.relay.unlisten(GROUP, B, inbox)
        # Once B leaves too, nothing of the pairing stays.
        self.relay.forget(GROUP, TOKEN, B)
        with self.assertRaises(Refused):
            self.relay.get_pairing(GROUP, TOKEN)

    def test_the_relay_keeps_nothing_readable(self):
        # What a Mac sends is sealed; the relay stores exactly those bytes and
        # nothing else about the sender.
        self.relay.append(GROUP, TOKEN, CHAN, A, "gen00001", os.urandom(64))
        tables = [row[0] for row in self.relay.db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
        columns = {t: [c[1] for c in self.relay.db.execute(f"PRAGMA table_info({t})")] for t in tables}
        flat = {c for cols in columns.values() for c in cols}
        self.assertFalse(flat & {"ip", "address", "name", "account", "url", "title", "user_agent"})


class RelayHTTP(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.relay = Relay(group_rate=10_000, address_rate=10_000)
        cls.server = relay_module.serve(cls.relay, "127.0.0.1", 0)
        cls.port = cls.server.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def request(self, method, path, body=None, token=TOKEN):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        headers = {"Authorization": bearer(token)} if token else {}
        connection.request(method, path, body=body, headers=headers)
        response = connection.getresponse()
        data = response.read()
        connection.close()
        return response.status, data

    def test_round_trip_over_http(self):
        group = "httpgroup" + "x" * 20
        self.assertEqual(self.request("PUT", f"/v1/g/{group}/pairing", b"sealed")[0], 201)
        self.assertEqual(self.request("GET", f"/v1/g/{group}/pairing"), (200, b"sealed"))
        self.assertEqual(self.request("GET", f"/v1/g/{group}/pairing", token=OTHER)[0], 404)
        status, data = self.request("POST", f"/v1/g/{group}/s/{CHAN}/{A}?generation=gen00001", b"frames")
        self.assertEqual((status, json.loads(data)["next"]), (200, 1))
        status, data = self.request("GET", f"/v1/g/{group}/s/{CHAN}?after=")
        self.assertEqual(base64.b64decode(json.loads(data)["streams"][0]["data"]), b"frames")
        status, data = self.request("GET", f"/v1/g/{group}/s/{CHAN}?after={A}:gen00001:1")
        self.assertEqual(json.loads(data)["streams"], [])
        self.assertEqual(self.request("PUT", f"/v1/g/{group}/state/{CHAN}/{A}?ttl=60", b"open")[0], 200)
        self.assertEqual(len(json.loads(self.request("GET", f"/v1/g/{group}/state/{CHAN}")[1])["states"]), 1)
        mid = json.loads(self.request("POST", f"/v1/g/{group}/m/{B}", b"msg")[1])["id"]
        self.assertEqual(len(json.loads(self.request("GET", f"/v1/g/{group}/m/{B}")[1])["messages"]), 1)
        self.assertEqual(self.request("DELETE", f"/v1/g/{group}/m/{B}/{mid}")[0], 200)
        devices = json.loads(self.request("GET", f"/v1/g/{group}/devices")[1])["devices"]
        self.assertEqual([d["d"] for d in devices], [A])
        self.assertEqual(self.request("GET", "/v1/health", token=None)[0], 200)
        self.assertEqual(self.request("GET", "/v1/nothing")[0], 404)

    def test_server_sent_events_push_changes(self):
        group = "ssegroup" + "y" * 20
        self.request("PUT", f"/v1/g/{group}/pairing", b"sealed")
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        connection.request("GET", f"/v1/g/{group}/events?d={B}", headers={"Authorization": bearer(TOKEN)})
        response = connection.getresponse()
        self.assertEqual(response.getheader("Content-Type"), "text/event-stream")
        self.assertEqual(response.readline(), b": lima\n")
        response.readline()
        for _ in range(50):
            if self.relay.listeners.get(group):
                break
            time.sleep(0.02)
        self.request("POST", f"/v1/g/{group}/s/{CHAN}/{A}?generation=gen00001", b"x")
        line = response.readline()
        self.assertTrue(line.startswith(b"data: "), line)
        self.assertEqual(json.loads(line[6:]), {"k": "stream", "c": CHAN, "d": A})
        connection.close()

    def test_oversized_bodies_are_refused_before_reading(self):
        group = "biggroup" + "z" * 20
        self.request("PUT", f"/v1/g/{group}/pairing", b"sealed")
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        connection.putrequest("POST", f"/v1/g/{group}/s/{CHAN}/{A}?generation=gen00001")
        connection.putheader("Authorization", bearer(TOKEN))
        connection.putheader("Content-Length", str(self.relay.max_body + 1))
        connection.endheaders()
        self.assertEqual(connection.getresponse().status, 413)
        connection.close()


if __name__ == "__main__":
    unittest.main()
