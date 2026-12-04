"""Installation Tracker: API + static PWA host (FastAPI + SQLite)."""
import csv
import hashlib
import hmac
import io
import os
import secrets
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Optional
from zoneinfo import ZoneInfo

import jwt
from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.getenv("DATA_DIR", BASE_DIR.parent / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "tracker.db"
TOKEN_DAYS = int(os.getenv("TOKEN_DAYS", "30"))
TZ_NAME = os.getenv("TZ_NAME", "Asia/Karachi")
TZ = ZoneInfo(TZ_NAME)


def _load_secret() -> str:
    env = os.getenv("SECRET_KEY")
    if env:
        return env
    f = DATA_DIR / "secret.key"
    if not f.exists():
        f.write_text(secrets.token_hex(32))
        f.chmod(0o600)
    return f.read_text().strip()


SECRET = _load_secret()


# ---------- database ----------
@contextmanager
def db():
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys=ON")
    try:
        yield con
        con.commit()
    finally:
        con.close()


def init_db():
    with db() as con:
        con.execute("PRAGMA journal_mode=WAL")
        con.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('admin','user')),
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS installations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                label TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '',
                started_at INTEGER NOT NULL,
                finished_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_inst_user ON installations(user_id, started_at);
            -- the database itself allows only one running installation per person
            CREATE UNIQUE INDEX IF NOT EXISTS idx_one_running ON installations(user_id)
                WHERE finished_at IS NULL;
            """
        )


# ---------- passwords ----------
def hash_pw(pw: str, salt: Optional[str] = None) -> str:
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", pw.encode(), bytes.fromhex(salt), 240_000)
    return f"{salt}${dk.hex()}"


def check_pw(pw: str, stored: str) -> bool:
    salt = stored.split("$", 1)[0]
    return hmac.compare_digest(hash_pw(pw, salt), stored)


def seed_admin():
    with db() as con:
        if con.execute("SELECT 1 FROM users LIMIT 1").fetchone():
            return
        name = os.getenv("ADMIN_USERNAME", "admin")
        env_pw = os.getenv("ADMIN_PASSWORD")
        pw = env_pw or secrets.token_urlsafe(9)
        con.execute(
            "INSERT INTO users (username, password_hash, role, created_at) VALUES (?,?,?,?)",
            (name, hash_pw(pw), "admin", int(time.time())),
        )
    if not env_pw:
        print(f"[setup] Admin account created -> username: {name}  password: {pw}", flush=True)


init_db()
seed_admin()

# ---------- auth ----------
_fails: dict = {}


def _rate_check(key: str):
    t = time.time()
    recent = [x for x in _fails.get(key, []) if t - x < 300]
    _fails[key] = recent
    if len(recent) >= 8:
        raise HTTPException(429, "Too many failed attempts. Wait a few minutes and try again.")


def pw_version(password_hash: str) -> str:
    """Changes when the password changes, which signs out old sessions."""
    return hashlib.sha256(password_hash.encode()).hexdigest()[:16]


def current_user(authorization: Optional[str] = Header(None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Not signed in.")
    try:
        payload = jwt.decode(authorization[7:], SECRET, algorithms=["HS256"])
        uid = int(payload["sub"])
    except (jwt.PyJWTError, KeyError, ValueError):
        raise HTTPException(401, "Session expired. Sign in again.")
    with db() as con:
        row = con.execute("SELECT id, username, role, password_hash FROM users WHERE id=?", (uid,)).fetchone()
    if not row:
        raise HTTPException(401, "Account no longer exists.")
    user = dict(row)
    if payload.get("pv") != pw_version(user.pop("password_hash")):
        raise HTTPException(401, "Session expired. Sign in again.")
    return user


def worker_only(user: dict = Depends(current_user)) -> dict:
    if user["role"] != "user":
        raise HTTPException(403, "Only user accounts can run installations.")
    return user


def admin_only(user: dict = Depends(current_user)) -> dict:
    if user["role"] != "admin":
        raise HTTPException(403, "Admin access required.")
    return user


# ---------- models ----------
class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=60)
    password: str = Field(min_length=1, max_length=200)


class StartIn(BaseModel):
    label: str = Field("", max_length=120)


class FinishIn(BaseModel):
    note: str = Field("", max_length=500)


class NewUserIn(BaseModel):
    username: str = Field(min_length=3, max_length=40, pattern=r"^[A-Za-z0-9._-]+$")
    password: str = Field(min_length=6, max_length=200)
    role: str = Field("user", pattern=r"^(user|admin)$")


class PasswordIn(BaseModel):
    password: str = Field(min_length=6, max_length=200)


def inst(row) -> dict:
    d = dict(row)
    d["duration_seconds"] = d["finished_at"] - d["started_at"] if d["finished_at"] else None
    return d


def now() -> int:
    return int(time.time())


# ---------- app ----------
app = FastAPI(title="Installation Tracker", docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def no_cache_static(request: Request, call_next):
    resp: Response = await call_next(request)
    if not request.url.path.startswith("/api"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.post("/api/login")
def login(body: LoginIn, request: Request):
    key = f"{request.client.host if request.client else '?'}:{body.username.lower()}"
    _rate_check(key)
    with db() as con:
        row = con.execute("SELECT * FROM users WHERE username=?", (body.username.strip(),)).fetchone()
    if not row or not check_pw(body.password, row["password_hash"]):
        _fails.setdefault(key, []).append(time.time())
        raise HTTPException(401, "Wrong username or password.")
    _fails.pop(key, None)
    token = jwt.encode(
        {"sub": str(row["id"]), "pv": pw_version(row["password_hash"]),
         "exp": now() + TOKEN_DAYS * 86400},
        SECRET, algorithm="HS256"
    )
    return {
        "token": token,
        "user": {"id": row["id"], "username": row["username"], "role": row["role"]},
        "server_time": now(),
    }


@app.get("/api/me")
def me(user: dict = Depends(current_user)):
    return {"user": user, "server_time": now()}


# ----- user: installations -----
@app.get("/api/installations/active")
def active(user: dict = Depends(worker_only)):
    with db() as con:
        row = con.execute(
            "SELECT * FROM installations WHERE user_id=? AND finished_at IS NULL", (user["id"],)
        ).fetchone()
    return {"installation": inst(row) if row else None, "server_time": now()}


@app.post("/api/installations/start")
def start(body: StartIn, user: dict = Depends(worker_only)):
    with db() as con:
        if con.execute(
            "SELECT 1 FROM installations WHERE user_id=? AND finished_at IS NULL", (user["id"],)
        ).fetchone():
            raise HTTPException(409, "You already have a running installation. Finish it first.")
        try:
            cur = con.execute(
                "INSERT INTO installations (user_id, label, started_at) VALUES (?,?,?)",
                (user["id"], body.label.strip(), now()),
            )
        except sqlite3.IntegrityError:  # two taps arriving at the same moment
            raise HTTPException(409, "You already have a running installation. Finish it first.")
        row = con.execute("SELECT * FROM installations WHERE id=?", (cur.lastrowid,)).fetchone()
    return {"installation": inst(row), "server_time": now()}


@app.post("/api/installations/{iid}/finish")
def finish(iid: int, body: FinishIn, user: dict = Depends(worker_only)):
    with db() as con:
        row = con.execute(
            "SELECT * FROM installations WHERE id=? AND user_id=?", (iid, user["id"])
        ).fetchone()
        if not row:
            raise HTTPException(404, "Installation not found.")
        if row["finished_at"]:
            raise HTTPException(409, "This installation is already finished.")
        cur = con.execute(
            "UPDATE installations SET finished_at=?, note=? WHERE id=? AND finished_at IS NULL",
            (now(), body.note.strip(), iid),
        )
        if cur.rowcount == 0:
            raise HTTPException(409, "This installation is already finished.")
        row = con.execute("SELECT * FROM installations WHERE id=?", (iid,)).fetchone()
    return {"installation": inst(row), "server_time": now()}


@app.get("/api/installations/mine")
def mine(user: dict = Depends(worker_only)):
    with db() as con:
        rows = con.execute(
            "SELECT * FROM installations WHERE user_id=? AND finished_at IS NOT NULL "
            "ORDER BY started_at DESC LIMIT 50",
            (user["id"],),
        ).fetchall()
        s = con.execute(
            "SELECT COUNT(*) c, AVG(finished_at-started_at) a, MIN(finished_at-started_at) mn "
            "FROM installations WHERE user_id=? AND finished_at IS NOT NULL",
            (user["id"],),
        ).fetchone()
    return {
        "items": [inst(r) for r in rows],
        "stats": {"count": s["c"], "avg": s["a"], "min": s["mn"]},
    }


# ----- admin -----
@app.get("/api/admin/summary")
def summary(_: dict = Depends(admin_only)):
    with db() as con:
        people = con.execute(
            """
            SELECT u.id, u.username,
                   COUNT(i.id) AS count,
                   AVG(i.finished_at - i.started_at) AS avg,
                   MIN(i.finished_at - i.started_at) AS min,
                   MAX(i.finished_at - i.started_at) AS max,
                   SUM(i.finished_at - i.started_at) AS total,
                   MAX(i.started_at) AS last
            FROM users u
            LEFT JOIN installations i ON i.user_id = u.id AND i.finished_at IS NOT NULL
            WHERE u.role = 'user'
            GROUP BY u.id ORDER BY u.username
            """
        ).fetchall()
        overall = con.execute(
            "SELECT COUNT(*) c, AVG(finished_at-started_at) a FROM installations WHERE finished_at IS NOT NULL"
        ).fetchone()
        running = con.execute(
            "SELECT i.*, u.username FROM installations i JOIN users u ON u.id=i.user_id "
            "WHERE i.finished_at IS NULL ORDER BY i.started_at"
        ).fetchall()
    return {
        "people": [dict(p) for p in people],
        "overall": {"count": overall["c"], "avg": overall["a"]},
        "running": [inst(r) for r in running],
        "server_time": now(),
    }


def _admin_rows(user_id: Optional[int], limit: int):
    q = (
        "SELECT i.*, u.username FROM installations i JOIN users u ON u.id=i.user_id "
        + ("WHERE i.user_id=? " if user_id else "")
        + "ORDER BY i.started_at DESC LIMIT ?"
    )
    args = (user_id, limit) if user_id else (limit,)
    with db() as con:
        return [inst(r) for r in con.execute(q, args).fetchall()]


@app.get("/api/admin/installations")
def admin_installations(user_id: Optional[int] = None, _: dict = Depends(admin_only)):
    return {"items": _admin_rows(user_id, 500), "server_time": now()}


@app.delete("/api/admin/installations/{iid}", status_code=204)
def admin_delete_installation(iid: int, _: dict = Depends(admin_only)):
    with db() as con:
        con.execute("DELETE FROM installations WHERE id=?", (iid,))
    return Response(status_code=204)


@app.get("/api/admin/export.csv")
def export_csv(_: dict = Depends(admin_only)):
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["person", "installation", "started", "finished",
                "duration_seconds", "duration_hms", "note"])

    def fmt(t):
        return datetime.fromtimestamp(t, TZ).strftime("%Y-%m-%d %H:%M:%S") if t else ""

    def safe(text):  # stop spreadsheet apps running typed text as a formula
        return "'" + text if text.startswith(("=", "+", "-", "@", "\t", "\r")) else text

    for r in _admin_rows(None, 100000):
        d = r["duration_seconds"]
        hms = f"{d // 3600:02d}:{d % 3600 // 60:02d}:{d % 60:02d}" if d is not None else ""
        w.writerow([safe(r["username"]), safe(r["label"]), fmt(r["started_at"]), fmt(r["finished_at"]),
                    d if d is not None else "", hms, safe(r["note"])])
    return Response(
        buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="installations.csv"'},
    )


@app.get("/api/admin/users")
def list_users(_: dict = Depends(admin_only)):
    with db() as con:
        rows = con.execute(
            "SELECT u.id, u.username, u.role, u.created_at, "
            "(SELECT COUNT(*) FROM installations i WHERE i.user_id=u.id AND i.finished_at IS NOT NULL) AS done "
            "FROM users u ORDER BY u.role, u.username"
        ).fetchall()
    return [dict(r) for r in rows]


@app.post("/api/admin/users", status_code=201)
def create_user(body: NewUserIn, _: dict = Depends(admin_only)):
    try:
        with db() as con:
            con.execute(
                "INSERT INTO users (username, password_hash, role, created_at) VALUES (?,?,?,?)",
                (body.username, hash_pw(body.password), body.role, now()),
            )
    except sqlite3.IntegrityError:
        raise HTTPException(409, "That username is taken.")
    return {"ok": True}


@app.post("/api/admin/users/{uid}/password")
def reset_password(uid: int, body: PasswordIn, _: dict = Depends(admin_only)):
    with db() as con:
        cur = con.execute("UPDATE users SET password_hash=? WHERE id=?", (hash_pw(body.password), uid))
    if cur.rowcount == 0:
        raise HTTPException(404, "User not found.")
    return {"ok": True}


@app.delete("/api/admin/users/{uid}", status_code=204)
def delete_user(uid: int, admin: dict = Depends(admin_only)):
    if uid == admin["id"]:
        raise HTTPException(400, "You can't remove your own account.")
    with db() as con:
        con.execute("DELETE FROM users WHERE id=?", (uid,))
    return Response(status_code=204)


app.mount("/", StaticFiles(directory=BASE_DIR / "static", html=True), name="static")
