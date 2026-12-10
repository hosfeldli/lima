"""Test certificates and local HTTPS servers for the security checks.

Certificate authorities made here exist only in the test's folder and are
trusted only in the test's own profile (`trust_script`). Nothing touches
this Mac's Keychain or any other profile."""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import ssl
import subprocess
import threading


def _openssl(*args, cwd):
    subprocess.run(["openssl", *args], cwd=cwd, check=True, capture_output=True)


class Authority:
    """A throwaway certificate authority in `folder`."""

    def __init__(self, folder: Path, name: str):
        self.folder, self.name = folder, name
        self.slug = name.lower().replace(" ", "-")
        folder.mkdir(parents=True, exist_ok=True)
        _openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", f"{self.slug}.key", "-out", f"{self.slug}.pem", "-days", "30",
                 "-subj", f"/O={name}/CN={name}", "-addext", "basicConstraints=critical,CA:TRUE",
                 "-addext", "keyUsage=critical,keyCertSign,cRLSign", cwd=folder)
        self.pem = folder / f"{self.slug}.pem"
        self.issued = 0

    def base64(self):
        lines = self.pem.read_text().strip().splitlines()
        return "".join(line for line in lines if "-----" not in line)

    def issue(self, *names, days=20):
        """A new key and certificate for `names` (DNS names or IPs): (cert, key) paths."""
        self.issued += 1
        stem = f"{self.slug}-leaf{self.issued}"
        san = ",".join(f"IP:{name}" if name.replace(".", "").isdigit() else f"DNS:{name}" for name in names)
        (self.folder / f"{stem}.ext").write_text(f"subjectAltName={san}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\n")
        _openssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", f"{stem}.key", "-out", f"{stem}.csr", "-subj", f"/CN={names[0]}", cwd=self.folder)
        _openssl("x509", "-req", "-in", f"{stem}.csr", "-CA", self.pem.name, "-CAkey", f"{self.slug}.key", "-CAcreateserial",
                 "-out", f"{stem}.pem", "-days", str(days), "-extfile", f"{stem}.ext", cwd=self.folder)
        return self.folder / f"{stem}.pem", self.folder / f"{stem}.key"


TRUST = r"""
const done = arguments[arguments.length - 1];
const [roots] = arguments;
const db = Cc["@mozilla.org/security/x509certdb;1"].getService(Ci.nsIX509CertDB);
for (const root of roots) db.addCertFromBase64(root, "C,,");
done(true);
"""


def trust_script():
    """A chrome script that trusts the given roots (base64 DER) in this profile only."""
    return TRUST


class Page(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    body = b"<!doctype html><title>secure test</title><p>hello"

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(self.body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(self.body)

    def log_message(self, *_):
        pass


class HTTPSServer:
    """An HTTPS server on 127.0.0.1 whose certificate can be swapped (new connections get the new one)."""

    def __init__(self, cert, key, handler=Page, port=0):
        self.server = ThreadingHTTPServer(("127.0.0.1", port), handler)
        self.port = self.server.server_port
        self.use(cert, key)
        self.server.socket = _SwappingSocket(self.server.socket, self)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def use(self, cert, key):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(str(cert), str(key))
        # No session resumption: every connection sees the current certificate.
        context.options |= ssl.OP_NO_TICKET
        context.set_alpn_protocols(["http/1.1"])
        self.context = context

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class _SwappingSocket:
    """Wraps each accepted connection with the server's current certificate."""

    def __init__(self, sock, owner):
        self._sock, self._owner = sock, owner

    def accept(self):
        conn, address = self._sock.accept()
        try:
            return self._owner.context.wrap_socket(conn, server_side=True), address
        except (ssl.SSLError, OSError):
            conn.close()
            raise

    def __getattr__(self, name):
        return getattr(self._sock, name)


def der_base64(pem: Path):
    lines = pem.read_text().strip().splitlines()
    return "".join(line for line in lines if "-----" not in line)


__all__ = ["Authority", "HTTPSServer", "Page", "trust_script", "der_base64", "base64"]
