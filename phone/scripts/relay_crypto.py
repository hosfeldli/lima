"""What a sync code derives, and live sealing, in plain Python: the same as
native/Sources/LimaRelay (HKDF-SHA256 with "Lima Relay v1", ChaChaPoly with
the live key), so phone/scripts/timer_sync_e2e.py can play a Mac against the
local relay with Python's standard library only. ChaCha20-Poly1305 follows
RFC 8439; CryptoKit's combined form is nonce (12) + ciphertext + tag (16).
"""
import base64
import hashlib
import hmac
import json
import os
import struct

ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def normalize(code):
    cleaned = "".join(c for c in code.upper().replace("O", "0").replace("I", "1").replace("L", "1") if c in ALPHABET)
    if len(cleaned) != 26:
        raise ValueError("not a sync code")
    return cleaned


def new_code():
    value = int.from_bytes(os.urandom(16), "big") << 2  # 128 bits, padded to 130
    chars = "".join(ALPHABET[(value >> (5 * (25 - i))) & 31] for i in range(26))
    return "-".join(chars[i:i + 5] for i in range(0, 26, 5))


def hkdf(ikm, info, length, salt=b"Lima Relay v1"):
    prk = hmac.new(salt, ikm, hashlib.sha256).digest()
    out, block, counter = b"", b"", 1
    while len(out) < length:
        block = hmac.new(prk, block + info + bytes([counter]), hashlib.sha256).digest()
        out += block
        counter += 1
    return out[:length]


class Credentials:
    def __init__(self, code):
        root = normalize(code).encode()
        self.root = root
        self.group = hkdf(root, b"group", 16).hex()
        self.token = hkdf(root, b"auth", 32)
        self.pairing_key = hkdf(root, b"pairing", 32)
        self.live_key = hkdf(root, b"live", 32)

    def channel(self, name):
        return hkdf(self.root, f"channel:{name}".encode(), 8).hex()

    def handle(self, device):
        return hkdf(self.root, f"device:{device}".encode(), 10).hex()

    @property
    def bearer(self):
        return "Bearer " + base64.urlsafe_b64encode(self.token).rstrip(b"=").decode()


# ChaCha20-Poly1305 (RFC 8439)

def _rotl(v, c):
    return ((v << c) & 0xFFFFFFFF) | (v >> (32 - c))


def _quarter(s, a, b, c, d):
    s[a] = (s[a] + s[b]) & 0xFFFFFFFF; s[d] = _rotl(s[d] ^ s[a], 16)
    s[c] = (s[c] + s[d]) & 0xFFFFFFFF; s[b] = _rotl(s[b] ^ s[c], 12)
    s[a] = (s[a] + s[b]) & 0xFFFFFFFF; s[d] = _rotl(s[d] ^ s[a], 8)
    s[c] = (s[c] + s[d]) & 0xFFFFFFFF; s[b] = _rotl(s[b] ^ s[c], 7)


def _block(key, counter, nonce):
    state = [0x61707865, 0x3320646E, 0x79622D32, 0x6B206574, *struct.unpack("<8L", key), counter, *struct.unpack("<3L", nonce)]
    work = list(state)
    for _ in range(10):
        _quarter(work, 0, 4, 8, 12); _quarter(work, 1, 5, 9, 13); _quarter(work, 2, 6, 10, 14); _quarter(work, 3, 7, 11, 15)
        _quarter(work, 0, 5, 10, 15); _quarter(work, 1, 6, 11, 12); _quarter(work, 2, 7, 8, 13); _quarter(work, 3, 4, 9, 14)
    return struct.pack("<16L", *((w + s) & 0xFFFFFFFF for w, s in zip(work, state)))


def _chacha(key, counter, nonce, data):
    out = bytearray()
    for i in range(0, len(data), 64):
        stream = _block(key, counter + i // 64, nonce)
        out += bytes(a ^ b for a, b in zip(data[i:i + 64], stream))
    return bytes(out)


def _poly1305(key, message):
    r = int.from_bytes(key[:16], "little") & 0x0FFFFFFC0FFFFFFC0FFFFFFC0FFFFFFF
    s = int.from_bytes(key[16:], "little")
    p, acc = (1 << 130) - 5, 0
    for i in range(0, len(message), 16):
        acc = (acc + int.from_bytes(message[i:i + 16] + b"\x01", "little")) * r % p
    return ((acc + s) & ((1 << 128) - 1)).to_bytes(16, "little")


def _tag(key, nonce, ciphertext, aad=b""):
    one_time = _block(key, 0, nonce)[:32]
    pad = lambda b: b + b"\x00" * (-len(b) % 16)  # noqa: E731
    return _poly1305(one_time, pad(aad) + pad(ciphertext) + struct.pack("<QQ", len(aad), len(ciphertext)))


def seal(plain, key, nonce=None):
    nonce = nonce or os.urandom(12)
    ciphertext = _chacha(key, 1, nonce, plain)
    return nonce + ciphertext + _tag(key, nonce, ciphertext)


def open_sealed(data, key):
    nonce, ciphertext, tag = data[:12], data[12:-16], data[-16:]
    if len(data) < 28 or not hmac.compare_digest(_tag(key, nonce, ciphertext), tag):
        return None
    return _chacha(key, 1, nonce, ciphertext)


def seal_json(value, key):
    return seal(json.dumps(value, separators=(",", ":")).encode(), key)


def open_json(data, key):
    plain = open_sealed(data, key)
    return None if plain is None else json.loads(plain)


# The two logs' keys (LimaRelay RelaySyncKeys), apart from the relay's ids.

def notebook_key(code):
    return hkdf(normalize(code).encode(), b"notebook-sync", 32, salt=b"Lima Notebook Sync v1")


def records_key(code):
    return hkdf(normalize(code).encode(), b"lima-records", 32, salt=b"Lima Sync v1")


def frame(sealed):
    return struct.pack(">L", len(sealed)) + sealed


def unframe(data):
    out, position = [], 0
    while position + 4 <= len(data):
        length = struct.unpack(">L", data[position:position + 4])[0]
        if length == 0 or position + 4 + length > len(data):
            break
        out.append(data[position + 4:position + 4 + length])
        position += 4 + length
    return out
