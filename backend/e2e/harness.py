"""
End-to-end harness: an isolated Tracker server on a fresh, fully migrated database, driven over real
HTTP with real JWT logins. Nothing here touches the development database, media or keys.

- Database: a new SQLite file in a temp folder, built by `manage.py migrate` (so migrations are tested too).
- Files: MEDIA_ROOT / PRIVATE_MEDIA_ROOT point into the temp folder.
- Email: Django's file backend; every message the server sends is read back from disk.
- Push: a local HTTPS "push service" (self-signed certificate the server is told to trust). The server's
  real pywebpush code encrypts and sends to it; the harness decrypts with keys it generated itself.
- Database checks read the SQLite file directly with sqlite3, independent of Django and the API.
"""
import base64
import datetime as dt
import json
import os
import re
import shutil
import socket
import sqlite3
import ssl
import subprocess
import tempfile
import threading
import time
import traceback
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
SERVER_PY = BACKEND / ".venv" / "bin" / "python"


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


# ---------------------------------------------------------------- results


class Results:
    def __init__(self):
        self.cases = []
        self.current = None
        self.findings = []

    @contextmanager
    def case(self, cid: str, area: str, title: str):
        rec = {"id": cid, "area": area, "title": title, "checks": [], "status": "PASS", "error": "", "seconds": 0}
        self.cases.append(rec)
        self.current = rec
        t = time.time()
        try:
            yield rec
        except AssertionError as e:
            rec["status"] = "FAIL"
            rec["error"] = str(e)
        except Exception as e:  # noqa: BLE001 - a crash is a result too
            rec["status"] = "ERROR"
            rec["error"] = f"{type(e).__name__}: {e}\n{traceback.format_exc(limit=4)}"
        rec["seconds"] = round(time.time() - t, 2)
        mark = {"PASS": "✓", "FAIL": "✗", "ERROR": "!"}[rec["status"]]
        print(f"  {mark} {cid} {title}" + (f"  →  {rec['error'].splitlines()[0]}" if rec["error"] else ""), flush=True)

    def check(self, cond, label: str, detail=""):
        self.current["checks"].append({"label": label, "ok": bool(cond), "detail": str(detail)[:300] if not cond else ""})
        if not cond:
            raise AssertionError(f"{label}" + (f" ({str(detail)[:300]})" if detail != "" else ""))

    def expect(self, res, status, label):
        """Check an HTTP status, keeping the response body as evidence when it's wrong."""
        codes = status if isinstance(status, (tuple, list, set)) else (status,)
        body = ""
        if res.status_code not in codes:
            try:
                body = res.json()
            except ValueError:
                body = res.text[:200]
        self.check(res.status_code in codes, f"{label} → HTTP {res.status_code} (expected {'/'.join(map(str, codes))})", body)
        return res

    def finding(self, severity, title, detail, fixed=False):
        self.findings.append({"severity": severity, "title": title, "detail": detail, "fixed": fixed})


# ---------------------------------------------------------------- HTTP client


class Api:
    def __init__(self, base: str, label: str = "anonymous"):
        self.base = base
        self.label = label
        self.access = None
        self.refresh = None
        self.user = None
        self.s = requests.Session()

    def _headers(self, extra=None):
        h = {}
        if self.access:
            h["Authorization"] = f"Bearer {self.access}"
        h.update(extra or {})
        return h

    def req(self, method, path, json_body=None, data=None, files=None, params=None, headers=None, token=None):
        h = self._headers(headers)
        if token is not None:
            h["Authorization"] = f"Bearer {token}" if token else ""
            if not token:
                h.pop("Authorization")
        url = path if path.startswith("http") else self.base + path
        return self.s.request(method, url, json=json_body, data=data, files=files, params=params, headers=h, timeout=60)

    def get(self, path, **kw):
        return self.req("GET", path, **kw)

    def post(self, path, body=None, **kw):
        return self.req("POST", path, json_body=body if "files" not in kw and "data" not in kw else None, **kw)

    def patch(self, path, body=None, **kw):
        return self.req("PATCH", path, json_body=body, **kw)

    def put(self, path, body=None, **kw):
        return self.req("PUT", path, json_body=body, **kw)

    def delete(self, path, **kw):
        return self.req("DELETE", path, **kw)

    def login(self, email, password):
        for _ in range(3):  # many people signing in from one address can meet the per-IP limit: wait like a person would
            r = self.req("POST", "/api/auth/login/", json_body={"email": email, "password": password}, token="")
            if r.status_code != 429:
                break
            time.sleep(int(r.headers.get("Retry-After", 60)) + 1)
        if r.status_code == 200:
            self.access, self.refresh = r.json()["access"], r.json()["refresh"]
            self.user = self.get("/api/auth/me/").json()
        return r


def results_of(res):
    data = res.json()
    return data["results"] if isinstance(data, dict) and "results" in data else data


# ---------------------------------------------------------------- database (read-only, outside Django)


class Db:
    def __init__(self, path: Path):
        self.path = path

    def _conn(self):
        c = sqlite3.connect(f"file:{self.path}?mode=ro", uri=True, timeout=10)
        c.row_factory = sqlite3.Row
        return c

    def one(self, sql, *params):
        with self._conn() as c:
            row = c.execute(sql, params).fetchone()
            return None if row is None else row[0]

    def row(self, sql, *params):
        with self._conn() as c:
            r = c.execute(sql, params).fetchone()
            return dict(r) if r else None

    def rows(self, sql, *params):
        with self._conn() as c:
            return [dict(r) for r in c.execute(sql, params).fetchall()]


# ---------------------------------------------------------------- email (Django file backend)


class Mailbox:
    def __init__(self, folder: Path):
        self.folder = folder

    def messages(self):
        out = []
        for f in sorted(self.folder.glob("*.log")):
            raw = f.read_text(errors="replace")
            for part in re.split(r"\n-{79}\n", raw):
                if part.strip():
                    out.append(part)
        return out

    def to(self, address):
        address = address.lower()
        return [m for m in self.messages() if re.search(rf"^To: .*{re.escape(address)}", m, re.M | re.I)]


def decode_mail(message: str) -> str:
    """Plain-text part of a stored email, decoded (Django's file backend keeps it MIME-encoded)."""
    import email
    from email import policy

    msg = email.message_from_string(message.split("\n", 0)[0], policy=policy.default)
    if msg.is_multipart():
        for part in msg.walk():
            if part.get_content_type() == "text/plain":
                return part.get_content()
    try:
        return msg.get_content()
    except Exception:  # noqa: BLE001
        return message


# ---------------------------------------------------------------- push service stand-in (HTTPS)


class PushCapture:
    """Receives Web Push requests like FCM would: records them and answers 201, or 410 for 'gone' paths."""

    def __init__(self, workdir: Path):
        self.received = []
        self.gone = set()
        self.port = free_port()
        self.cert, self.key = workdir / "push-cert.pem", workdir / "push-key.pem"
        self._make_cert()
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                outer.received.append({"path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()}, "body": body, "at": time.time()})
                code = 410 if self.path in outer.gone else 201
                self.send_response(code)
                self.end_headers()

            def log_message(self, *a):
                pass

        self.httpd = HTTPServer(("127.0.0.1", self.port), Handler)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(self.cert, self.key)
        self.httpd.socket = ctx.wrap_socket(self.httpd.socket, server_side=True)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def _make_cert(self):
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.x509.oid import NameOID

        key = ec.generate_private_key(ec.SECP256R1())
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
        now = dt.datetime.utcnow()
        cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
                .serial_number(x509.random_serial_number()).not_valid_before(now - dt.timedelta(minutes=5))
                .not_valid_after(now + dt.timedelta(days=1))
                .add_extension(x509.SubjectAlternativeName([x509.DNSName("localhost")]), critical=False)
                .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
                .sign(key, hashes.SHA256()))
        self.cert.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
        self.key.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))

    def endpoint(self, name):
        return f"https://localhost:{self.port}/push/{name}"

    def for_path(self, name):
        return [r for r in self.received if r["path"] == f"/push/{name}"]

    def stop(self):
        self.httpd.shutdown()


class BrowserKeys:
    """What a browser holds for one push subscription: a P-256 key pair and a 16-byte auth secret."""

    def __init__(self):
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import ec

        self.private = ec.generate_private_key(ec.SECP256R1())
        self.auth = os.urandom(16)
        pub = self.private.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        self.p256dh = base64.urlsafe_b64encode(pub).rstrip(b"=").decode()
        self.auth_b64 = base64.urlsafe_b64encode(self.auth).rstrip(b"=").decode()

    def decrypt(self, body: bytes) -> dict:
        import http_ece

        plain = http_ece.decrypt(body, private_key=self.private, auth_secret=self.auth, version="aes128gcm")
        return json.loads(plain)


def vapid_claims(headers: dict) -> dict:
    """Decode the VAPID JWT in an Authorization header ('vapid t=<jwt>, k=<key>')."""
    auth = headers.get("authorization", "")
    m = re.search(r"t=([^,\s]+)", auth)
    if not m:
        return {}
    payload = m.group(1).split(".")[1]
    return json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))


def verify_vapid(headers: dict, public_key_b64: str) -> bool:
    """Check the VAPID JWT signature (ES256) against the server's public key."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

    m = re.search(r"t=([^,\s]+)", headers.get("authorization", ""))
    if not m:
        return False
    head, body, sig = m.group(1).split(".")
    raw = base64.urlsafe_b64decode(sig + "=" * (-len(sig) % 4))
    der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
    pub = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), base64.urlsafe_b64decode(public_key_b64 + "=" * (-len(public_key_b64) % 4)))
    try:
        pub.verify(der, f"{head}.{body}".encode(), ec.ECDSA(hashes.SHA256()))
        return True
    except Exception:  # noqa: BLE001
        return False


# ---------------------------------------------------------------- the isolated server


class Server:
    def __init__(self):
        self.dir = Path(tempfile.mkdtemp(prefix="tracker-e2e-"))
        self.db_path = self.dir / "e2e.sqlite3"
        self.mail_dir = self.dir / "mail"
        self.mail_dir.mkdir()
        self.port = free_port()
        self.base = f"http://127.0.0.1:{self.port}"
        self.secret = base64.urlsafe_b64encode(os.urandom(48)).decode()
        self.admin_email = "e2e.superadmin@example.com"
        self.admin_password = "E2e!" + base64.urlsafe_b64encode(os.urandom(12)).decode()
        self.push = PushCapture(self.dir)
        from py_vapid import Vapid01  # noqa: F401 - only to be sure the dependency exists
        keys = json.loads(subprocess.check_output([str(SERVER_PY), "-c",
                                                   "import json,sys; sys.path.insert(0,'.');"
                                                   "from apps.notifications.push import generate_keys; print(json.dumps(generate_keys()))"],
                                                  cwd=BACKEND, env=self._env(minimal=True)))
        self.vapid_public = keys["public_key"]
        self.env = self._env(vapid=keys)
        self.proc = None
        self.log = self.dir / "server.log"

    def _env(self, minimal=False, vapid=None):
        env = {k: v for k, v in os.environ.items() if k not in ("REDIS_URL", "DATABASE_URL", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY")}
        env.update({
            "DJANGO_SETTINGS_MODULE": "config.settings",
            "DATABASE_URL": f"sqlite:///{self.db_path}",
            "SECRET_KEY": self.secret,
            "DEBUG": "0",
            "ALLOWED_HOSTS": "127.0.0.1,localhost",
            "MEDIA_ROOT": str(self.dir / "media"),
            "PRIVATE_MEDIA_ROOT": str(self.dir / "private_media"),
            "EMAIL_BACKEND": "django.core.mail.backends.filebased.EmailBackend",
            "EMAIL_FILE_PATH": str(self.mail_dir),
            "FRONTEND_URL": "http://localhost:5180",
            "PUSH_ALLOWED_HOSTS": "localhost",
            "REQUESTS_CA_BUNDLE": str(self.push.cert),
        })
        if vapid:
            env["VAPID_PUBLIC_KEY"], env["VAPID_PRIVATE_KEY"] = vapid["public_key"], vapid["private_key"]
        return env

    def manage(self, *args, check=True):
        return subprocess.run([str(SERVER_PY), "manage.py", *args], cwd=BACKEND, env=self.env, capture_output=True, text=True, check=check)

    def start(self):
        out = self.manage("migrate", "--noinput")
        self.migrate_output = out.stdout
        # Bootstrap the first Super Admin, the way a real installation starts (there is no sign-up).
        self.manage("shell", "-c", (
            "from datetime import date\n"
            "from apps.accounts.models import User, Role\n"
            "from apps.employees.models import Department, Employee\n"
            f"u = User.objects.create_user(email='{self.admin_email}', password='{self.admin_password}', first_name='Esha', last_name='Admin', role=Role.SUPER_ADMIN)\n"
            "d = Department.objects.create(name='Leadership')\n"
            "Employee.objects.create(user=u, emp_code='ADM001', department=d, designation='CTO', join_date=date(2024, 1, 1))\n"
        ))
        self.proc = subprocess.Popen([str(SERVER_PY), "manage.py", "runserver", f"127.0.0.1:{self.port}", "--noreload"],
                                     cwd=BACKEND, env=self.env, stdout=open(self.log, "w"), stderr=subprocess.STDOUT)
        for _ in range(120):
            try:
                if requests.get(self.base + "/api/auth/me/", timeout=1).status_code in (401, 403):
                    return
            except requests.RequestException:
                time.sleep(0.25)
        raise RuntimeError("server did not start:\n" + self.log.read_text()[-2000:])

    def stop(self, keep=False):
        if self.proc:
            self.proc.terminate()
            self.proc.wait(10)
        self.push.stop()
        if not keep:
            shutil.rmtree(self.dir, ignore_errors=True)


# ---------------------------------------------------------------- real test files


def png_bytes(width=4, height=3, rgb=(220, 40, 60)) -> bytes:
    import struct
    import zlib

    def chunk(t, data):
        return struct.pack(">I", len(data)) + t + data + struct.pack(">I", zlib.crc32(t + data) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def mp4_bytes() -> bytes:
    """A small, structurally valid ISO-BMFF file (ftyp + free + mdat) as a stand-in for a screen recording."""
    import struct

    def box(t, data=b""):
        return struct.pack(">I", 8 + len(data)) + t + data

    return box(b"ftyp", b"isom\x00\x00\x02\x00isomiso2mp41") + box(b"free") + box(b"mdat", os.urandom(2048))


def next_weekday(d: dt.date, weekday: int) -> dt.date:
    return d + dt.timedelta(days=(weekday - d.weekday()) % 7 or 7)
