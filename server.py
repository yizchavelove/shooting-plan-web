#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""拍摄方案库 · 独立网页版 v2.0（零第三方依赖：Python 标准库 + SQLite）

启动：python3 server.py   （环境变量 PORT 默认 8080，DB_PATH 默认 ./data/app.db）
"""
import base64
import gzip
import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from seed_data import SEED_PLAN
import byok
from byok import AIError

BASE = Path(__file__).resolve().parent
STATIC_DIR = BASE / "static"
PORT = int(os.environ.get("PORT", "8080"))
HOST = os.environ.get("HOST", "0.0.0.0")
DB_PATH = Path(os.environ.get("DB_PATH", str(BASE / "data" / "app.db")))
UPLOAD_DIR = DB_PATH.resolve().parent / "uploads"
SESSION_DAYS = int(os.environ.get("SESSION_DAYS", "30"))
COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "") == "1"
AI_DAILY_LIMIT = int(os.environ.get("AI_DAILY_LIMIT", "30"))
MAX_UPLOAD_BYTES = 2_500_000  # 2.5 MB 压缩参考图上限

PLAN_FIELDS = [
    "title", "work", "costumes", "status", "overview",
    "set_desc", "order_desc", "pitfalls", "notes",
    "shoot_date", "location", "call_time", "crew", "budget", "diagram_json", "ref_gallery",
]
STATUSES = ["筹备中", "已拍", "已出图", "搁置"]
POSE_TYPES = byok.POSE_TYPES
LIGHTING_TYPES = byok.LIGHTING_TYPES
SHOT_SIZES = byok.SHOT_SIZES
ASPECTS = byok.ASPECTS

# 线程安全的登录失败限速 + 注册频率限制
_login_lock = threading.Lock()
_login_fails_user = {}
_login_fails_ip = {}
_reg_by_ip = {}
_last_session_gc = 0.0
REGISTER_HOURLY_LIMIT = int(os.environ.get("REGISTER_HOURLY_LIMIT", "10"))

# 静态文件缓存：{rel_path: (mtime_ns, raw_bytes, gz_bytes, etag, mime)}
_static_lock = threading.Lock()
_static_cache = {}

MIME_MAP = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
}


def db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA busy_timeout=10000")
    return conn


def _ensure_column(conn, table, column, col_def):
    cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {col_def}")


def init_db():
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    conn = db()
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS users(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        pw_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS plans(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL, work TEXT DEFAULT '', characters TEXT DEFAULT '[]',
        costumes TEXT DEFAULT '', tags TEXT DEFAULT '[]', status TEXT DEFAULT '筹备中',
        overview TEXT DEFAULT '', set_desc TEXT DEFAULT '', order_desc TEXT DEFAULT '',
        pitfalls TEXT DEFAULT '', notes TEXT DEFAULT '',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS plan_sets(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL,
        name TEXT NOT NULL, lighting_type TEXT DEFAULT 'generic',
        lighting_desc TEXT DEFAULT '', sort INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS shots(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
        set_id INTEGER REFERENCES plan_sets(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL, focal TEXT DEFAULT '', camera TEXT DEFAULT '',
        composition TEXT DEFAULT '', pose TEXT DEFAULT '', guide TEXT DEFAULT '',
        pose_type TEXT DEFAULT 'duo', done INTEGER DEFAULT 0, sort INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS props(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL,
        name TEXT NOT NULL, category TEXT DEFAULT '必备',
        style_tag TEXT DEFAULT '',
        done INTEGER DEFAULT 0, sort INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS api_settings(
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL DEFAULT 'gemini',
        base_url TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        key_enc TEXT,
        key_last4 TEXT DEFAULT '',
        updated_at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS api_provider_keys(
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        base_url TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        key_enc TEXT,
        key_last4 TEXT DEFAULT '',
        updated_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(user_id, provider));
    CREATE TABLE IF NOT EXISTS ai_usage(
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        day TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(user_id, day));
    """)

    # 非破坏性增量迁移（兼容 v1.0 数据库）
    for col, col_def in [
        ("shoot_date", "TEXT DEFAULT ''"),
        ("location", "TEXT DEFAULT ''"),
        ("call_time", "TEXT DEFAULT ''"),
        ("crew", "TEXT DEFAULT ''"),
        ("budget", "TEXT DEFAULT ''"),
        ("diagram_json", "TEXT DEFAULT ''"),
        ("ref_gallery", "TEXT DEFAULT '[]'"),
        ("share_token", "TEXT DEFAULT ''"),
    ]:
        _ensure_column(conn, "plans", col, col_def)

    for col, col_def in [
        ("lighting_json", "TEXT DEFAULT ''"),
        ("duration_min", "INTEGER DEFAULT 45"),
    ]:
        _ensure_column(conn, "plan_sets", col, col_def)

    for col, col_def in [
        ("shot_size", "TEXT DEFAULT ''"),
        ("aspect", "TEXT DEFAULT '3:4'"),
        ("camera_params", "TEXT DEFAULT ''"),
        ("duration_min", "INTEGER DEFAULT 10"),
        ("ref_image", "TEXT DEFAULT ''"),
        ("scene_props", "TEXT DEFAULT '[]'"),
    ]:
        _ensure_column(conn, "shots", col, col_def)

    _ensure_column(conn, "props", "style_tag", "TEXT DEFAULT ''")
    _ensure_column(conn, "ai_usage", "input_tokens", "INTEGER DEFAULT 0")
    _ensure_column(conn, "ai_usage", "output_tokens", "INTEGER DEFAULT 0")

    # 非破坏性迁移：将历史单平台 api_settings 的 Key 自动归入对应平台的独立记录
    conn.execute(
        "INSERT OR IGNORE INTO api_provider_keys(user_id,provider,base_url,model,key_enc,key_last4,updated_at) "
        "SELECT user_id,provider,base_url,model,key_enc,key_last4,updated_at "
        "FROM api_settings WHERE key_enc IS NOT NULL AND key_enc!=''"
    )

    conn.executescript("""
    CREATE INDEX IF NOT EXISTS idx_plans_user ON plans(user_id);
    CREATE INDEX IF NOT EXISTS idx_plans_share ON plans(share_token);
    CREATE INDEX IF NOT EXISTS idx_sets_plan ON plan_sets(plan_id);
    CREATE INDEX IF NOT EXISTS idx_shots_plan ON shots(plan_id);
    CREATE INDEX IF NOT EXISTS idx_shots_set ON shots(set_id);
    CREATE INDEX IF NOT EXISTS idx_props_plan ON props(plan_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);
    """)
    conn.commit()
    conn.close()


# ---------- 密码与会话 ----------
def hash_password(password):
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=1)
    return "scrypt$16384$8$1$" + salt.hex() + "$" + dk.hex()


def verify_password(password, stored):
    try:
        _, n, r, p, salt_hex, dk_hex = stored.split("$")
        dk = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt_hex),
                            n=int(n), r=int(r), p=int(p))
        return hmac.compare_digest(dk.hex(), dk_hex)
    except Exception:
        return False


def create_session(conn, user_id):
    global _last_session_gc
    now = time.time()
    if now - _last_session_gc > 3600:
        _last_session_gc = now
        conn.execute("DELETE FROM sessions WHERE expires_at<?", (int(now),))
    token = secrets.token_urlsafe(32)
    th = hashlib.sha256(token.encode()).hexdigest()
    conn.execute("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)",
                 (th, user_id, int(now) + SESSION_DAYS * 86400))
    return token


def user_from_cookie(conn, cookie_header):
    if not cookie_header:
        return None
    c = cookies.SimpleCookie()
    try:
        c.load(cookie_header)
    except Exception:
        return None
    if "session" not in c:
        return None
    th = hashlib.sha256(c["session"].value.encode()).hexdigest()
    row = conn.execute(
        "SELECT u.id,u.username FROM sessions s JOIN users u ON u.id=s.user_id "
        "WHERE s.token_hash=? AND s.expires_at>?", (th, int(time.time()))).fetchone()
    return dict(row) if row else None


def _check_login_rate(username, ip):
    now = time.time()
    with _login_lock:
        # 定期清理过期记录防内存增长
        if len(_login_fails_user) > 500:
            for k in list(_login_fails_user):
                _login_fails_user[k] = [t for t in _login_fails_user[k] if now - t < 600]
                if not _login_fails_user[k]:
                    _login_fails_user.pop(k, None)
        if len(_login_fails_ip) > 500:
            for k in list(_login_fails_ip):
                _login_fails_ip[k] = [t for t in _login_fails_ip[k] if now - t < 600]
                if not _login_fails_ip[k]:
                    _login_fails_ip.pop(k, None)
        u_fails = [t for t in _login_fails_user.get(username, []) if now - t < 600]
        ip_fails = [t for t in _login_fails_ip.get(ip, []) if now - t < 600]
        _login_fails_user[username] = u_fails
        _login_fails_ip[ip] = ip_fails
        return len(u_fails) >= 10 or len(ip_fails) >= 25


def _record_login_fail(username, ip):
    now = time.time()
    with _login_lock:
        _login_fails_user.setdefault(username, []).append(now)
        _login_fails_ip.setdefault(ip, []).append(now)


def _clear_login_fail(username):
    with _login_lock:
        _login_fails_user.pop(username, None)


def _check_register_rate(ip):
    if REGISTER_HOURLY_LIMIT <= 0:
        return False
    now = time.time()
    with _login_lock:
        if len(_reg_by_ip) > 500:
            for k in list(_reg_by_ip):
                _reg_by_ip[k] = [t for t in _reg_by_ip[k] if now - t < 3600]
                if not _reg_by_ip[k]:
                    _reg_by_ip.pop(k, None)
        recent = [t for t in _reg_by_ip.get(ip, []) if now - t < 3600]
        _reg_by_ip[ip] = recent
        return len(recent) >= REGISTER_HOURLY_LIMIT


def _record_register(ip):
    with _login_lock:
        _reg_by_ip.setdefault(ip, []).append(time.time())


# ---------- 种子数据 & 完整方案写入 ----------
def insert_full_plan(conn, user_id, p):
    now = int(time.time())
    status = clean_str(p.get("status"), 20)
    if status not in STATUSES:
        status = "筹备中"
    cur = conn.execute(
        "INSERT INTO plans(user_id,title,work,characters,costumes,tags,status,overview,"
        "set_desc,order_desc,pitfalls,notes,shoot_date,location,call_time,crew,budget,"
        "diagram_json,ref_gallery,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            user_id,
            clean_str(p.get("title"), 120) or "未命名方案",
            clean_str(p.get("work"), 120),
            json.dumps(clean_list(p.get("characters")), ensure_ascii=False),
            clean_str(p.get("costumes"), 200),
            json.dumps(clean_list(p.get("tags")), ensure_ascii=False),
            status,
            clean_str(p.get("overview")),
            clean_str(p.get("set_desc")),
            clean_str(p.get("order_desc")),
            clean_str(p.get("pitfalls")),
            clean_str(p.get("notes")),
            clean_str(p.get("shoot_date"), 40),
            clean_str(p.get("location"), 200),
            clean_str(p.get("call_time"), 60),
            clean_str(p.get("crew"), 300),
            clean_str(p.get("budget"), 120),
            clean_json_str(p.get("diagram_json")),
            json.dumps(byok.clean_ref_gallery(p.get("ref_gallery")), ensure_ascii=False),
            now, now,
        ),
    )
    plan_id = cur.lastrowid
    raw_sets = p.get("sets") if isinstance(p.get("sets"), list) else []
    for si, s in enumerate(raw_sets[:20]):
        if not isinstance(s, dict):
            continue
        lt = s.get("lighting_type") if s.get("lighting_type") in LIGHTING_TYPES else "generic"
        cur = conn.execute(
            "INSERT INTO plan_sets(plan_id,user_id,name,lighting_type,lighting_desc,"
            "lighting_json,duration_min,sort) VALUES(?,?,?,?,?,?,?,?)",
            (
                plan_id, user_id,
                clean_str(s.get("name"), 80) or f"第{si + 1}套",
                lt,
                clean_str(s.get("lighting_desc")),
                clean_json_str(s.get("lighting_json")),
                clean_int(s.get("duration_min"), 45, 5, 480),
                si,
            ),
        )
        set_id = cur.lastrowid
        for i, sh in enumerate((s.get("shots") or [])[:50]):
            if not isinstance(sh, dict):
                continue
            pt = sh.get("pose_type") if sh.get("pose_type") in POSE_TYPES else "duo"
            sz = sh.get("shot_size") if sh.get("shot_size") in SHOT_SIZES else ""
            asp = sh.get("aspect") if sh.get("aspect") in ASPECTS else "3:4"
            conn.execute(
                "INSERT INTO shots(plan_id,set_id,user_id,title,focal,camera,composition,"
                "pose,guide,pose_type,shot_size,aspect,camera_params,duration_min,ref_image,scene_props,done,sort) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    plan_id, set_id, user_id,
                    clean_str(sh.get("title"), 80) or f"分镜 {i + 1}",
                    clean_str(sh.get("focal"), 40),
                    clean_str(sh.get("camera"), 200),
                    clean_str(sh.get("composition"), 500),
                    clean_str(sh.get("pose"), 500),
                    clean_str(sh.get("guide"), 500),
                    pt, sz, asp,
                    clean_str(sh.get("camera_params"), 120),
                    clean_int(sh.get("duration_min"), 10, 1, 180),
                    clean_ref_image(sh.get("ref_image")),
                    json.dumps(byok.clean_scene_props(sh.get("scene_props")), ensure_ascii=False),
                    1 if sh.get("done") else 0,
                    i,
                ),
            )
    for i, sh in enumerate((p.get("loose_shots") or [])[:50]):
        if not isinstance(sh, dict):
            continue
        pt = sh.get("pose_type") if sh.get("pose_type") in POSE_TYPES else "duo"
        sz = sh.get("shot_size") if sh.get("shot_size") in SHOT_SIZES else ""
        asp = sh.get("aspect") if sh.get("aspect") in ASPECTS else "3:4"
        conn.execute(
            "INSERT INTO shots(plan_id,set_id,user_id,title,focal,camera,composition,"
            "pose,guide,pose_type,shot_size,aspect,camera_params,duration_min,ref_image,scene_props,done,sort) "
            "VALUES(?,NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                plan_id, user_id,
                clean_str(sh.get("title"), 80) or f"未分组分镜 {i + 1}",
                clean_str(sh.get("focal"), 40),
                clean_str(sh.get("camera"), 200),
                clean_str(sh.get("composition"), 500),
                clean_str(sh.get("pose"), 500),
                clean_str(sh.get("guide"), 500),
                pt, sz, asp,
                clean_str(sh.get("camera_params"), 120),
                clean_int(sh.get("duration_min"), 10, 1, 180),
                clean_ref_image(sh.get("ref_image")),
                json.dumps(byok.clean_scene_props(sh.get("scene_props")), ensure_ascii=False),
                1 if sh.get("done") else 0,
                i,
            ),
        )
    raw_props = p.get("props") if isinstance(p.get("props"), list) else []
    for i, pr in enumerate(raw_props[:100]):
        if isinstance(pr, (tuple, list)) and len(pr) >= 2:
            name = clean_str(pr[0], 80)
            cat = clean_str(pr[1], 20) or "必备"
            st = clean_str(pr[2], 60) if len(pr) >= 3 else ""
            done = 0
        elif isinstance(pr, dict):
            name = clean_str(pr.get("name"), 80)
            cat = clean_str(pr.get("category"), 20) or "必备"
            st = clean_str(pr.get("style_tag") or pr.get("style"), 60)
            done = 1 if pr.get("done") else 0
        else:
            continue
        if st in ("通用", "全部"):
            st = ""
        if name:
            conn.execute(
                "INSERT INTO props(plan_id,user_id,name,category,style_tag,done,sort) VALUES(?,?,?,?,?,?,?)",
                (plan_id, user_id, name, cat, st, done, i),
            )
    return plan_id


def seed_for_user(conn, user_id):
    return insert_full_plan(conn, user_id, SEED_PLAN)


# ---------- 序列化 ----------
def _hydrate_plan_row(row):
    d = dict(row)
    d["characters"] = json.loads(d.get("characters") or "[]")
    d["tags"] = json.loads(d.get("tags") or "[]")
    d["ref_gallery"] = byok.clean_ref_gallery(d.get("ref_gallery"))
    return d


def _hydrate_shot_row(row):
    d = dict(row)
    d["scene_props"] = byok.clean_scene_props(d.get("scene_props"))
    return d


def plan_detail(conn, plan_id, user_id=None, share_token=None):
    if share_token:
        row = conn.execute("SELECT * FROM plans WHERE share_token=? AND share_token!=''",
                           (share_token,)).fetchone()
    else:
        row = conn.execute("SELECT * FROM plans WHERE id=? AND user_id=?",
                           (plan_id, user_id)).fetchone()
    if not row:
        return None
    pid = row["id"]
    uid = row["user_id"]
    d = _hydrate_plan_row(row)
    sets = []
    shot_total = 0
    shot_done = 0
    total_min = 0
    for s in conn.execute(
            "SELECT * FROM plan_sets WHERE plan_id=? AND user_id=? ORDER BY sort,id",
            (pid, uid)):
        sd = dict(s)
        sd["shots"] = [_hydrate_shot_row(r) for r in conn.execute(
            "SELECT * FROM shots WHERE set_id=? AND user_id=? ORDER BY sort,id",
            (s["id"], uid))]
        shot_total += len(sd["shots"])
        shot_done += sum(1 for x in sd["shots"] if x["done"])
        total_min += sum(int(x.get("duration_min") or 10) for x in sd["shots"])
        sets.append(sd)
    d["sets"] = sets
    d["loose_shots"] = [_hydrate_shot_row(r) for r in conn.execute(
        "SELECT * FROM shots WHERE plan_id=? AND user_id=? AND set_id IS NULL ORDER BY sort,id",
        (pid, uid))]
    shot_total += len(d["loose_shots"])
    shot_done += sum(1 for x in d["loose_shots"] if x["done"])
    total_min += sum(int(x.get("duration_min") or 10) for x in d["loose_shots"])
    d["props"] = [dict(r) for r in conn.execute(
        "SELECT * FROM props WHERE plan_id=? AND user_id=? ORDER BY category,sort,id",
        (pid, uid))]
    d["shot_total"] = shot_total
    d["shot_done"] = shot_done
    d["prop_total"] = len(d["props"])
    d["prop_done"] = sum(1 for x in d["props"] if x["done"])
    d["total_min"] = total_min
    if share_token:
        # 只读分享不暴露 user_id 与 share_token 以外的敏感元信息
        d.pop("user_id", None)
    return d


def clean_list(v, limit=20):
    if isinstance(v, str):
        v = re.split(r"[,，、\n]", v)
    if not isinstance(v, list):
        return []
    out = []
    for x in v:
        x = str(x).strip()[:40]
        if x and x not in out:
            out.append(x)
    return out[:limit]


def clean_str(v, limit=8000):
    return str(v or "").strip()[:limit]


def clean_int(v, default=10, lo=0, hi=1000):
    try:
        n = int(v)
        return max(lo, min(hi, n))
    except Exception:
        return default


def clean_json_str(v, limit=30000):
    if not v:
        return ""
    if isinstance(v, (dict, list)):
        s = json.dumps(v, ensure_ascii=False)
        return s[:limit] if len(s) <= limit else ""
    s = str(v).strip()
    if not s or len(s) > limit:
        return ""
    try:
        json.loads(s)
        return s
    except Exception:
        return ""


def clean_ref_image(v):
    s = str(v or "").strip()[:400]
    if not s:
        return ""
    if s.startswith("/uploads/") and re.fullmatch(r"/uploads/[a-f0-9]{24,48}\.(jpg|jpeg|png|webp)", s):
        return s
    parsed = urlparse(s)
    if parsed.scheme in ("https", "http") and parsed.hostname:
        return s
    return ""


def _detect_image_ext(raw):
    if raw.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return ".webp"
    return None


class OptimizedThreadingHTTPServer(ThreadingHTTPServer):
    request_queue_size = 64
    daemon_threads = True
    allow_reuse_address = True


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "ShootingPlanWeb/2.0"

    def version_string(self):
        return self.server_version

    def log_message(self, fmt, *args):
        pass

    def handle(self):
        try:
            super().handle()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError):
            pass

    def _client_ip(self):
        fwd = self.headers.get("X-Forwarded-For", "").split(",")[0].strip()
        return fwd or (self.client_address[0] if self.client_address else "unknown")

    def _accepts_gzip(self):
        return "gzip" in (self.headers.get("Accept-Encoding") or "").lower()

    def _send_security_headers(self, is_api=False):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if is_api:
            self.send_header("Cache-Control", "no-store")
        else:
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data: blob: https: http:; connect-src 'self'; "
                "font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'",
            )

    def _write_body(self, body, status, content_type, extra_headers=None,
                    is_api=False, head_only=False, cache_control=None, etag=None):
        if etag and self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self._send_security_headers(is_api=is_api)
            if cache_control:
                self.send_header("Cache-Control", cache_control)
            self.send_header("ETag", etag)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        use_gz = self._accepts_gzip() and len(body) >= 512 and (
            content_type.startswith(("text/", "application/json", "application/javascript", "image/svg"))
        )
        out = gzip.compress(body, compresslevel=6) if use_gz else body
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(out)))
        self.send_header("Vary", "Accept-Encoding")
        if use_gz:
            self.send_header("Content-Encoding", "gzip")
        if cache_control:
            self.send_header("Cache-Control", cache_control)
        if etag:
            self.send_header("ETag", etag)
        self._send_security_headers(is_api=is_api)
        for k, v in (extra_headers or []):
            self.send_header(k, v)
        self.end_headers()
        if not head_only and out:
            try:
                self.wfile.write(out)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    def send_json(self, obj, status=200, extra_headers=None, head_only=False):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self._write_body(body, status, "application/json; charset=utf-8",
                         extra_headers=extra_headers, is_api=True, head_only=head_only)

    def read_json(self, max_bytes=1_500_000):
        raw_len = self.headers.get("Content-Length") or "0"
        try:
            length = int(raw_len)
        except ValueError:
            return None
        if length < 0 or length > max_bytes:
            return None
        raw = self.rfile.read(length) if length else b"{}"
        try:
            obj = json.loads(raw.decode("utf-8", "replace") or "{}")
            return obj if isinstance(obj, dict) else None
        except Exception:
            return None

    def session_cookie(self, token):
        parts = [f"session={token}", "Path=/", "HttpOnly", "SameSite=Lax",
                 f"Max-Age={SESSION_DAYS * 86400}"]
        if COOKIE_SECURE:
            parts.append("Secure")
        return "; ".join(parts)

    def clear_cookie(self):
        parts = ["session=", "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"]
        if COOKIE_SECURE:
            parts.append("Secure")
        return "; ".join(parts)

    def require_user(self, conn):
        user = user_from_cookie(conn, self.headers.get("Cookie"))
        if not user:
            self.send_json({"error": "未登录"}, 401)
        return user

    # ----- 静态资源与上传图片 -----
    def _serve_static_file(self, rel_path, head_only=False, cache_control="public, max-age=300"):
        try:
            target = (STATIC_DIR / rel_path).resolve()
            if not str(target).startswith(str(STATIC_DIR.resolve())) or not target.is_file():
                return self.send_json({"error": "not found"}, 404, head_only=head_only)
            st = target.stat()
            mtime_ns = st.st_mtime_ns
            with _static_lock:
                cached = _static_cache.get(rel_path)
                if not cached or cached[0] != mtime_ns:
                    raw = target.read_bytes()
                    etag = f'"{hashlib.md5(raw).hexdigest()[:16]}"'
                    mime = MIME_MAP.get(target.suffix.lower()) or (
                        mimetypes.guess_type(str(target))[0] or "application/octet-stream"
                    )
                    _static_cache[rel_path] = (mtime_ns, raw, etag, mime)
                    cached = _static_cache[rel_path]
            _, raw, etag, mime = cached
            self._write_body(raw, 200, mime, is_api=False, head_only=head_only,
                             cache_control=cache_control, etag=etag)
        except OSError:
            return self.send_json({"error": "not found"}, 404, head_only=head_only)

    def _serve_upload(self, filename, head_only=False):
        if not re.fullmatch(r"[a-f0-9]{24,48}\.(jpg|jpeg|png|webp)", filename):
            return self.send_json({"error": "not found"}, 404, head_only=head_only)
        target = (UPLOAD_DIR / filename).resolve()
        if not str(target).startswith(str(UPLOAD_DIR.resolve())) or not target.is_file():
            return self.send_json({"error": "not found"}, 404, head_only=head_only)
        raw = target.read_bytes()
        mime = MIME_MAP.get(target.suffix.lower(), "application/octet-stream")
        etag = f'"{filename}"'
        self._write_body(raw, 200, mime, is_api=False, head_only=head_only,
                         cache_control="public, max-age=31536000, immutable", etag=etag)

    # ----- 路由 -----
    def do_HEAD(self):
        self._route_get(head_only=True)

    def do_GET(self):
        self._route_get(head_only=False)

    def _route_get(self, head_only=False):
        parsed = urlparse(self.path)
        path, qs = parsed.path, parse_qs(parsed.query)
        if path == "/healthz":
            return self.send_json({"ok": True, "version": "2.0"}, 200, head_only=head_only)
        if path in ("/", "/index.html") or re.fullmatch(r"/share/[A-Za-z0-9_-]{12,64}", path):
            return self._serve_static_file("index.html", head_only=head_only,
                                           cache_control="no-cache")
        if path == "/favicon.ico":
            svg = (
                b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
                b'<rect width="64" height="64" rx="14" fill="#16283f"/>'
                b'<circle cx="32" cy="34" r="14" fill="none" stroke="#9fd8a8" stroke-width="5"/>'
                b'<rect x="24" y="14" width="16" height="6" rx="3" fill="#9fd8a8"/>'
                b'<circle cx="32" cy="34" r="5" fill="#f5c542"/></svg>'
            )
            return self._write_body(svg, 200, "image/svg+xml", head_only=head_only,
                                    cache_control="public, max-age=86400")
        if path.startswith("/static/"):
            rel = path[len("/static/"):]
            return self._serve_static_file(rel, head_only=head_only,
                                           cache_control="public, max-age=3600")
        if path.startswith("/uploads/"):
            fname = path[len("/uploads/"):]
            return self._serve_upload(fname, head_only=head_only)
        if head_only:
            return self.send_json({"error": "not found"}, 404, head_only=True)
        if path == "/api/me":
            conn = db()
            user = user_from_cookie(conn, self.headers.get("Cookie"))
            conn.close()
            return self.send_json({"user": user})
        if path == "/api/plans":
            return self.api_list_plans(qs)
        m = re.fullmatch(r"/api/plans/(\d+)", path)
        if m:
            return self.api_get_plan(int(m.group(1)))
        m = re.fullmatch(r"/api/share/([A-Za-z0-9_-]{12,64})", path)
        if m:
            return self.api_get_shared_plan(m.group(1))
        if path == "/api/settings/api":
            return self.api_get_api_settings()
        return self.send_json({"error": "not found"}, 404)

    def do_POST(self):
        path = urlparse(self.path).path
        routes = {
            "/api/register": self.api_register,
            "/api/login": self.api_login,
            "/api/logout": self.api_logout,
            "/api/plans": self.api_create_plan,
            "/api/plans/seed": self.api_seed_plan,
            "/api/uploads": self.api_upload_image,
            "/api/settings/api/test": self.api_test_api_settings,
            "/api/settings/api/models": self.api_list_api_models,
            "/api/ai/generate": self.api_ai_generate,
        }
        if path in routes:
            return routes[path]()
        for pat, fn in [
            (r"/api/plans/(\d+)/sets", self.api_create_set),
            (r"/api/plans/(\d+)/ai-sets", self.api_ai_add_set),
            (r"/api/plans/(\d+)/shots", self.api_create_shot),
            (r"/api/plans/(\d+)/props", self.api_create_prop),
            (r"/api/plans/(\d+)/duplicate", self.api_duplicate_plan),
            (r"/api/plans/(\d+)/share", self.api_enable_share),
            (r"/api/plans/(\d+)/reorder", self.api_reorder_plan),
        ]:
            m = re.fullmatch(pat, path)
            if m:
                return fn(int(m.group(1)))
        m = re.fullmatch(r"/api/plans/(\d+)/sets/(\d+)/ai-shots", path)
        if m:
            return self.api_ai_expand_shots(int(m.group(1)), int(m.group(2)))
        return self.send_json({"error": "not found"}, 404)

    def do_PUT(self):
        path = urlparse(self.path).path
        if path == "/api/settings/api":
            return self.api_save_api_settings()
        for pat, fn in [
            (r"/api/plans/(\d+)", self.api_update_plan),
            (r"/api/sets/(\d+)", self.api_update_set),
            (r"/api/shots/(\d+)", self.api_update_shot),
            (r"/api/props/(\d+)", self.api_update_prop),
        ]:
            m = re.fullmatch(pat, path)
            if m:
                return fn(int(m.group(1)))
        return self.send_json({"error": "not found"}, 404)

    def do_DELETE(self):
        path = urlparse(self.path).path
        if path == "/api/settings/api/key":
            return self.api_delete_api_key()
        for pat, fn in [
            (r"/api/plans/(\d+)/share", self.api_disable_share),
            (r"/api/plans/(\d+)", self.api_delete_plan),
            (r"/api/sets/(\d+)", self.api_delete_set),
            (r"/api/shots/(\d+)", self.api_delete_shot),
            (r"/api/props/(\d+)", self.api_delete_prop),
        ]:
            m = re.fullmatch(pat, path)
            if m:
                return fn(int(m.group(1)))
        return self.send_json({"error": "not found"}, 404)

    # ----- 账号 -----
    def api_register(self):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        username = clean_str(data.get("username"), 40)
        password = str(data.get("password") or "")
        if not re.fullmatch(r"[\w\u4e00-\u9fff.-]{2,40}", username):
            return self.send_json({"error": "用户名需 2–40 位（字母/数字/中文/._-）"}, 400)
        if len(password) < 8:
            return self.send_json({"error": "密码至少 8 位"}, 400)
        ip = self._client_ip()
        if _check_register_rate(ip):
            return self.send_json({"error": "注册过于频繁，请稍后再试"}, 429)
        conn = db()
        try:
            cur = conn.execute(
                "INSERT INTO users(username,pw_hash,created_at) VALUES(?,?,?)",
                (username, hash_password(password), int(time.time())))
            user_id = cur.lastrowid
            token = create_session(conn, user_id)
            conn.commit()
        except sqlite3.IntegrityError:
            conn.rollback()
            conn.close()
            return self.send_json({"error": "用户名已被注册"}, 409)
        conn.close()
        _record_register(ip)
        return self.send_json({"user": {"id": user_id, "username": username}},
                              201, [("Set-Cookie", self.session_cookie(token))])

    def api_login(self):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        username = clean_str(data.get("username"), 40)
        password = str(data.get("password") or "")
        ip = self._client_ip()
        if _check_login_rate(username, ip):
            return self.send_json({"error": "登录失败次数过多，请 10 分钟后再试"}, 429)
        conn = db()
        row = conn.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
        if not row or not verify_password(password, row["pw_hash"]):
            _record_login_fail(username, ip)
            conn.close()
            return self.send_json({"error": "用户名或密码不对"}, 401)
        _clear_login_fail(username)
        token = create_session(conn, row["id"])
        conn.commit()
        conn.close()
        return self.send_json({"user": {"id": row["id"], "username": username}},
                              200, [("Set-Cookie", self.session_cookie(token))])

    def api_logout(self):
        conn = db()
        c = cookies.SimpleCookie()
        try:
            c.load(self.headers.get("Cookie") or "")
            if "session" in c:
                th = hashlib.sha256(c["session"].value.encode()).hexdigest()
                conn.execute("DELETE FROM sessions WHERE token_hash=?", (th,))
                conn.commit()
        except Exception:
            pass
        conn.close()
        return self.send_json({"ok": True}, 200, [("Set-Cookie", self.clear_cookie())])

    # ----- 方案 -----
    def api_list_plans(self, qs):
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        # 单次聚合查询，消除 N+1
        rows = conn.execute("""
            SELECT p.*,
                COALESCE(sh.total, 0) AS shot_total,
                COALESCE(sh.done, 0) AS shot_done,
                COALESCE(sh.mins, 0) AS total_min,
                COALESCE(st.cnt, 0) AS set_count,
                COALESCE(pr.total, 0) AS prop_total,
                COALESCE(pr.done, 0) AS prop_done
            FROM plans p
            LEFT JOIN (
                SELECT plan_id, COUNT(*) AS total,
                       SUM(CASE WHEN done=1 THEN 1 ELSE 0 END) AS done,
                       SUM(COALESCE(duration_min, 10)) AS mins
                FROM shots GROUP BY plan_id
            ) sh ON sh.plan_id = p.id
            LEFT JOIN (
                SELECT plan_id, COUNT(*) AS cnt FROM plan_sets GROUP BY plan_id
            ) st ON st.plan_id = p.id
            LEFT JOIN (
                SELECT plan_id, COUNT(*) AS total,
                       SUM(CASE WHEN done=1 THEN 1 ELSE 0 END) AS done
                FROM props GROUP BY plan_id
            ) pr ON pr.plan_id = p.id
            WHERE p.user_id=?
            ORDER BY p.updated_at DESC
        """, (user["id"],)).fetchall()
        all_plans = [_hydrate_plan_row(r) for r in rows]
        characters = sorted({c for p in all_plans for c in p["characters"]})
        stats = {
            "plan_count": len(all_plans),
            "prep_count": sum(1 for p in all_plans if p["status"] == "筹备中"),
            "shot_total": sum(p["shot_total"] for p in all_plans),
            "shot_done": sum(p["shot_done"] for p in all_plans),
        }
        plans = all_plans
        q = (qs.get("q") or [""])[0].strip().lower()
        character = (qs.get("character") or [""])[0].strip()
        status = (qs.get("status") or [""])[0].strip()
        if character:
            plans = [p for p in plans if character in p["characters"]]
        if status:
            plans = [p for p in plans if p["status"] == status]
        if q:
            plans = [p for p in plans if q in (
                p["title"] + " " + p["work"] + " " + p.get("location", "") + " " +
                " ".join(p["characters"]) + " " + " ".join(p["tags"])
            ).lower()]
        conn.close()
        return self.send_json({
            "plans": plans, "characters": characters,
            "statuses": STATUSES, "stats": stats,
        })

    def api_get_plan(self, plan_id):
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        d = plan_detail(conn, plan_id, user["id"])
        conn.close()
        if not d:
            return self.send_json({"error": "方案不存在"}, 404)
        return self.send_json({"plan": d})

    def api_get_shared_plan(self, token):
        conn = db()
        d = plan_detail(conn, None, share_token=token)
        conn.close()
        if not d:
            return self.send_json({"error": "分享链接无效或已被关闭"}, 404)
        return self.send_json({"plan": d, "readonly": True})

    def _plan_values(self, data, existing=None):
        title = clean_str(data.get("title", existing["title"] if existing else ""), 120)
        if not title:
            return None
        status = clean_str(data.get("status", existing["status"] if existing else "筹备中"), 20)
        if status not in STATUSES:
            status = "筹备中"
        vals = {}
        for f in PLAN_FIELDS:
            if f in data:
                if f == "diagram_json":
                    vals[f] = clean_json_str(data.get(f))
                elif f == "ref_gallery":
                    vals[f] = json.dumps(byok.clean_ref_gallery(data.get(f)), ensure_ascii=False)
                else:
                    vals[f] = clean_str(data.get(f))
            elif existing is not None:
                vals[f] = existing[f]
            else:
                vals[f] = "[]" if f == "ref_gallery" else ""
        vals["title"] = title
        vals["status"] = status
        if "characters" in data or existing is None:
            vals["characters"] = json.dumps(clean_list(data.get("characters")), ensure_ascii=False)
        else:
            vals["characters"] = existing["characters"]
        if "tags" in data or existing is None:
            vals["tags"] = json.dumps(clean_list(data.get("tags")), ensure_ascii=False)
        else:
            vals["tags"] = existing["tags"]
        return vals

    def api_create_plan(self):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        vals = self._plan_values(data)
        if not vals:
            return self.send_json({"error": "标题不能为空"}, 400)
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        now = int(time.time())
        cols = ",".join(vals.keys())
        cur = conn.execute(
            f"INSERT INTO plans(user_id,{cols},created_at,updated_at) "
            f"VALUES(?,{','.join('?' * len(vals))},?,?)",
            (user["id"], *vals.values(), now, now))
        plan_id = cur.lastrowid
        conn.execute("INSERT INTO plan_sets(plan_id,user_id,name,lighting_type,sort) "
                     "VALUES(?,?,?,?,0)", (plan_id, user["id"], "第一套", "generic"))
        conn.commit()
        d = plan_detail(conn, plan_id, user["id"])
        conn.close()
        return self.send_json({"plan": d}, 201)

    def api_seed_plan(self):
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        plan_id = seed_for_user(conn, user["id"])
        conn.commit()
        d = plan_detail(conn, plan_id, user["id"])
        conn.close()
        return self.send_json({"plan": d}, 201)

    def api_duplicate_plan(self, plan_id):
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        orig = plan_detail(conn, plan_id, user["id"])
        if not orig:
            conn.close()
            return self.send_json({"error": "方案不存在"}, 404)
        copy_data = dict(orig)
        copy_data["title"] = (orig["title"] + "（副本）")[:120]
        copy_data["status"] = "筹备中"
        for s in copy_data.get("sets", []):
            for sh in s.get("shots", []):
                sh["done"] = 0
        for sh in copy_data.get("loose_shots", []):
            sh["done"] = 0
        for pr in copy_data.get("props", []):
            pr["done"] = 0
        new_id = insert_full_plan(conn, user["id"], copy_data)
        conn.commit()
        d = plan_detail(conn, new_id, user["id"])
        conn.close()
        return self.send_json({"plan": d}, 201)

    def api_enable_share(self, plan_id):
        data = self.read_json() or {}
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        row = conn.execute("SELECT id,share_token FROM plans WHERE id=? AND user_id=?",
                           (plan_id, user["id"])).fetchone()
        if not row:
            conn.close()
            return self.send_json({"error": "方案不存在"}, 404)
        token = row["share_token"]
        if not token or data.get("regenerate"):
            token = secrets.token_urlsafe(18)
            conn.execute("UPDATE plans SET share_token=?,updated_at=? WHERE id=?",
                         (token, int(time.time()), plan_id))
            conn.commit()
        conn.close()
        return self.send_json({"share_token": token, "share_path": f"/share/{token}"})

    def api_disable_share(self, plan_id):
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        cur = conn.execute("UPDATE plans SET share_token='',updated_at=? WHERE id=? AND user_id=?",
                           (int(time.time()), plan_id, user["id"]))
        conn.commit()
        conn.close()
        if cur.rowcount == 0:
            return self.send_json({"error": "方案不存在"}, 404)
        return self.send_json({"ok": True})

    def api_reorder_plan(self, plan_id):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        if not self._own_plan(conn, plan_id, user["id"]):
            conn.close()
            return self.send_json({"error": "方案不存在"}, 404)
        if isinstance(data.get("set_ids"), list):
            for idx, sid in enumerate(data["set_ids"]):
                if isinstance(sid, int):
                    conn.execute("UPDATE plan_sets SET sort=? WHERE id=? AND plan_id=? AND user_id=?",
                                 (idx, sid, plan_id, user["id"]))
        if isinstance(data.get("shot_ids"), list):
            set_id = data.get("set_id")
            if set_id is not None:
                ok = conn.execute("SELECT id FROM plan_sets WHERE id=? AND plan_id=? AND user_id=?",
                                  (set_id, plan_id, user["id"])).fetchone()
                if not ok:
                    set_id = None
            for idx, shid in enumerate(data["shot_ids"]):
                if isinstance(shid, int):
                    if set_id is not None:
                        conn.execute(
                            "UPDATE shots SET sort=?,set_id=? WHERE id=? AND plan_id=? AND user_id=?",
                            (idx, set_id, shid, plan_id, user["id"]))
                    else:
                        conn.execute(
                            "UPDATE shots SET sort=? WHERE id=? AND plan_id=? AND user_id=?",
                            (idx, shid, plan_id, user["id"]))
        self._touch_plan(conn, plan_id)
        conn.commit()
        d = plan_detail(conn, plan_id, user["id"])
        conn.close()
        return self.send_json({"plan": d})

    def api_update_plan(self, plan_id):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        existing = conn.execute("SELECT * FROM plans WHERE id=? AND user_id=?",
                                (plan_id, user["id"])).fetchone()
        if not existing:
            conn.close()
            return self.send_json({"error": "方案不存在"}, 404)
        vals = self._plan_values(data, existing=existing)
        if not vals:
            conn.close()
            return self.send_json({"error": "标题不能为空"}, 400)
        sets = ",".join(f"{k}=?" for k in vals)
        conn.execute(f"UPDATE plans SET {sets},updated_at=? WHERE id=? AND user_id=?",
                     (*vals.values(), int(time.time()), plan_id, user["id"]))
        conn.commit()
        d = plan_detail(conn, plan_id, user["id"])
        conn.close()
        return self.send_json({"plan": d})

    def api_delete_plan(self, plan_id):
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        cur = conn.execute("DELETE FROM plans WHERE id=? AND user_id=?",
                           (plan_id, user["id"]))
        conn.commit()
        conn.close()
        if cur.rowcount == 0:
            return self.send_json({"error": "方案不存在"}, 404)
        return self.send_json({"ok": True})

    # ----- 图片上传（参考图/情绪板） -----
    def api_upload_image(self):
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        conn.close()
        data = self.read_json(max_bytes=MAX_UPLOAD_BYTES * 2)
        if data is None:
            return self.send_json({"error": "图片数据过大或格式错误"}, 400)
        b64 = str(data.get("data_url") or data.get("base64") or "").strip()
        if "," in b64 and b64.startswith("data:image/"):
            b64 = b64.split(",", 1)[1]
        try:
            raw = base64.b64decode(b64, validate=True)
        except Exception:
            return self.send_json({"error": "图片编码解析失败"}, 400)
        if not raw or len(raw) > MAX_UPLOAD_BYTES:
            return self.send_json({"error": "单张参考图不能超过 2.5 MB"}, 413)
        ext = _detect_image_ext(raw)
        if not ext:
            return self.send_json({"error": "仅支持 JPG / PNG / WebP 图片"}, 400)
        UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
        fname = secrets.token_hex(16) + ext
        target = UPLOAD_DIR / fname
        target.write_bytes(raw)
        try:
            os.chmod(target, 0o644)
        except OSError:
            pass
        return self.send_json({"url": f"/uploads/{fname}", "size": len(raw)}, 201)

    # ----- 套 / 分镜 / 道具 -----
    def _own_plan(self, conn, plan_id, user_id):
        return conn.execute("SELECT id FROM plans WHERE id=? AND user_id=?",
                            (plan_id, user_id)).fetchone() is not None

    def _touch_plan(self, conn, plan_id):
        conn.execute("UPDATE plans SET updated_at=? WHERE id=?",
                     (int(time.time()), plan_id))

    def api_create_set(self, plan_id):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        name = clean_str(data.get("name"), 80) or "新的一套"
        lt = data.get("lighting_type") if data.get("lighting_type") in LIGHTING_TYPES else "generic"
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        if not self._own_plan(conn, plan_id, user["id"]):
            conn.close()
            return self.send_json({"error": "方案不存在"}, 404)
        sort = conn.execute("SELECT COALESCE(MAX(sort),-1)+1 s FROM plan_sets WHERE plan_id=?",
                            (plan_id,)).fetchone()["s"]
        cur = conn.execute(
            "INSERT INTO plan_sets(plan_id,user_id,name,lighting_type,lighting_desc,"
            "lighting_json,duration_min,sort) VALUES(?,?,?,?,?,?,?,?)",
            (plan_id, user["id"], name, lt, clean_str(data.get("lighting_desc")),
             clean_json_str(data.get("lighting_json")),
             clean_int(data.get("duration_min"), 45, 5, 480), sort))
        self._touch_plan(conn, plan_id)
        conn.commit()
        sid = cur.lastrowid
        conn.close()
        return self.send_json({"id": sid}, 201)

    def api_update_set(self, set_id):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        row = conn.execute("SELECT * FROM plan_sets WHERE id=? AND user_id=?",
                           (set_id, user["id"])).fetchone()
        if not row:
            conn.close()
            return self.send_json({"error": "不存在"}, 404)
        name = clean_str(data.get("name", row["name"]), 80) or row["name"]
        lt = data.get("lighting_type", row["lighting_type"])
        if lt not in LIGHTING_TYPES:
            lt = row["lighting_type"]
        ldesc = clean_str(data.get("lighting_desc", row["lighting_desc"]))
        ljson = clean_json_str(data["lighting_json"]) if "lighting_json" in data else row["lighting_json"]
        dmin = clean_int(data.get("duration_min", row["duration_min"]), 45, 5, 480)
        conn.execute(
            "UPDATE plan_sets SET name=?,lighting_type=?,lighting_desc=?,lighting_json=?,duration_min=? "
            "WHERE id=? AND user_id=?",
            (name, lt, ldesc, ljson, dmin, set_id, user["id"]))
        self._touch_plan(conn, row["plan_id"])
        conn.commit()
        conn.close()
        return self.send_json({"ok": True})

    def api_delete_set(self, set_id):
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        row = conn.execute("SELECT plan_id FROM plan_sets WHERE id=? AND user_id=?",
                           (set_id, user["id"])).fetchone()
        if not row:
            conn.close()
            return self.send_json({"error": "不存在"}, 404)
        conn.execute("DELETE FROM plan_sets WHERE id=? AND user_id=?", (set_id, user["id"]))
        self._touch_plan(conn, row["plan_id"])
        conn.commit()
        conn.close()
        return self.send_json({"ok": True})

    def api_create_shot(self, plan_id):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        title = clean_str(data.get("title"), 80)
        if not title:
            return self.send_json({"error": "分镜标题不能为空"}, 400)
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        if not self._own_plan(conn, plan_id, user["id"]):
            conn.close()
            return self.send_json({"error": "方案不存在"}, 404)
        set_id = data.get("set_id")
        if set_id is not None:
            ok = conn.execute("SELECT id FROM plan_sets WHERE id=? AND plan_id=? AND user_id=?",
                              (set_id, plan_id, user["id"])).fetchone()
            if not ok:
                set_id = None
        pose_type = data.get("pose_type") if data.get("pose_type") in POSE_TYPES else "duo"
        shot_size = data.get("shot_size") if data.get("shot_size") in SHOT_SIZES else ""
        aspect = data.get("aspect") if data.get("aspect") in ASPECTS else "3:4"
        sort = conn.execute("SELECT COALESCE(MAX(sort),-1)+1 s FROM shots WHERE plan_id=?",
                            (plan_id,)).fetchone()["s"]
        sp_json = json.dumps(byok.clean_scene_props(data.get("scene_props")), ensure_ascii=False)
        cur = conn.execute(
            "INSERT INTO shots(plan_id,set_id,user_id,title,focal,camera,composition,pose,"
            "guide,pose_type,shot_size,aspect,camera_params,duration_min,ref_image,scene_props,sort) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (plan_id, set_id, user["id"], title, clean_str(data.get("focal"), 40),
             clean_str(data.get("camera"), 200), clean_str(data.get("composition"), 500),
             clean_str(data.get("pose"), 500), clean_str(data.get("guide"), 500),
             pose_type, shot_size, aspect, clean_str(data.get("camera_params"), 120),
             clean_int(data.get("duration_min"), 10, 1, 180),
             clean_ref_image(data.get("ref_image")), sp_json, sort))
        self._touch_plan(conn, plan_id)
        conn.commit()
        sid = cur.lastrowid
        conn.close()
        return self.send_json({"id": sid}, 201)

    def api_update_shot(self, shot_id):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        row = conn.execute("SELECT * FROM shots WHERE id=? AND user_id=?",
                           (shot_id, user["id"])).fetchone()
        if not row:
            conn.close()
            return self.send_json({"error": "不存在"}, 404)
        title = clean_str(data.get("title", row["title"]), 80) or row["title"]
        pose_type = data.get("pose_type", row["pose_type"])
        if pose_type not in POSE_TYPES:
            pose_type = row["pose_type"]
        shot_size = data.get("shot_size", row["shot_size"])
        if shot_size not in SHOT_SIZES:
            shot_size = "" if "shot_size" in data else row["shot_size"]
        aspect = data.get("aspect", row["aspect"])
        if aspect not in ASPECTS:
            aspect = row["aspect"] or "3:4"
        set_id = row["set_id"]
        if "set_id" in data:
            cand = data.get("set_id")
            if cand is None or cand == "":
                set_id = None
            else:
                ok = conn.execute("SELECT id FROM plan_sets WHERE id=? AND plan_id=? AND user_id=?",
                                  (cand, row["plan_id"], user["id"])).fetchone()
                if ok:
                    set_id = ok["id"]
        done = 1 if data.get("done", row["done"]) else 0
        ref_img = clean_ref_image(data["ref_image"]) if "ref_image" in data else row["ref_image"]
        sp_json = (json.dumps(byok.clean_scene_props(data["scene_props"]), ensure_ascii=False)
                   if "scene_props" in data else (row["scene_props"] or "[]"))
        conn.execute(
            "UPDATE shots SET set_id=?,title=?,focal=?,camera=?,composition=?,pose=?,guide=?,"
            "pose_type=?,shot_size=?,aspect=?,camera_params=?,duration_min=?,ref_image=?,scene_props=?,done=? "
            "WHERE id=? AND user_id=?",
            (set_id, title, clean_str(data.get("focal", row["focal"]), 40),
             clean_str(data.get("camera", row["camera"]), 200),
             clean_str(data.get("composition", row["composition"]), 500),
             clean_str(data.get("pose", row["pose"]), 500),
             clean_str(data.get("guide", row["guide"]), 500),
             pose_type, shot_size, aspect,
             clean_str(data.get("camera_params", row["camera_params"]), 120),
             clean_int(data.get("duration_min", row["duration_min"]), 10, 1, 180),
             ref_img, sp_json, done, shot_id, user["id"]))
        self._touch_plan(conn, row["plan_id"])
        conn.commit()
        conn.close()
        return self.send_json({"ok": True})

    def api_delete_shot(self, shot_id):
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        row = conn.execute("SELECT plan_id FROM shots WHERE id=? AND user_id=?",
                           (shot_id, user["id"])).fetchone()
        if not row:
            conn.close()
            return self.send_json({"error": "不存在"}, 404)
        conn.execute("DELETE FROM shots WHERE id=? AND user_id=?", (shot_id, user["id"]))
        self._touch_plan(conn, row["plan_id"])
        conn.commit()
        conn.close()
        return self.send_json({"ok": True})

    def api_create_prop(self, plan_id):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        name = clean_str(data.get("name"), 80)
        if not name:
            return self.send_json({"error": "道具名不能为空"}, 400)
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        if not self._own_plan(conn, plan_id, user["id"]):
            conn.close()
            return self.send_json({"error": "方案不存在"}, 404)
        style_tag = clean_str(data.get("style_tag"), 60)
        if style_tag in ("通用", "全部"):
            style_tag = ""
        sort = conn.execute("SELECT COALESCE(MAX(sort),-1)+1 s FROM props WHERE plan_id=?",
                            (plan_id,)).fetchone()["s"]
        cur = conn.execute(
            "INSERT INTO props(plan_id,user_id,name,category,style_tag,sort) VALUES(?,?,?,?,?,?)",
            (plan_id, user["id"], name, clean_str(data.get("category"), 20) or "必备", style_tag, sort))
        self._touch_plan(conn, plan_id)
        conn.commit()
        pid = cur.lastrowid
        conn.close()
        return self.send_json({"id": pid}, 201)

    def api_update_prop(self, prop_id):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        row = conn.execute("SELECT * FROM props WHERE id=? AND user_id=?",
                           (prop_id, user["id"])).fetchone()
        if not row:
            conn.close()
            return self.send_json({"error": "不存在"}, 404)
        if "style_tag" in data:
            st = clean_str(data.get("style_tag"), 60)
            if st in ("通用", "全部"):
                st = ""
        else:
            st = row["style_tag"] or ""
        conn.execute(
            "UPDATE props SET name=?,category=?,style_tag=?,done=? WHERE id=? AND user_id=?",
            (clean_str(data.get("name", row["name"]), 80) or row["name"],
             clean_str(data.get("category", row["category"]), 20) or "必备",
             st,
             1 if data.get("done", row["done"]) else 0, prop_id, user["id"]))
        self._touch_plan(conn, row["plan_id"])
        conn.commit()
        conn.close()
        return self.send_json({"ok": True})

    def api_delete_prop(self, prop_id):
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        row = conn.execute("SELECT plan_id FROM props WHERE id=? AND user_id=?",
                           (prop_id, user["id"])).fetchone()
        if not row:
            conn.close()
            return self.send_json({"error": "不存在"}, 404)
        conn.execute("DELETE FROM props WHERE id=? AND user_id=?", (prop_id, user["id"]))
        self._touch_plan(conn, row["plan_id"])
        conn.commit()
        conn.close()
        return self.send_json({"ok": True})

    # ----- API 设置（BYOK：每个平台独立加密保存 Key 与配置） -----
    def _settings_view(self, conn, user_id):
        row = conn.execute("SELECT * FROM api_settings WHERE user_id=?",
                           (user_id,)).fetchone()
        prows = conn.execute(
            "SELECT * FROM api_provider_keys WHERE user_id=? ORDER BY updated_at DESC",
            (user_id,)).fetchall()
        today = time.strftime("%Y-%m-%d")
        used = conn.execute("SELECT count, input_tokens, output_tokens FROM ai_usage WHERE user_id=? AND day=?",
                            (user_id, today)).fetchone()
        providers = {}
        for pr in prows:
            providers[pr["provider"]] = {
                "provider": pr["provider"],
                "base_url": pr["base_url"],
                "model": pr["model"],
                "has_key": bool(pr["key_enc"]),
                "key_masked": ("••••" + pr["key_last4"]) if pr["key_enc"] else "",
            }
        # 兼容旧库未触发回填的极端情况
        if row and row["provider"] not in providers and row["key_enc"]:
            providers[row["provider"]] = {
                "provider": row["provider"],
                "base_url": row["base_url"],
                "model": row["model"],
                "has_key": True,
                "key_masked": "••••" + row["key_last4"],
            }
        view = {
            "presets": byok.PROVIDER_PRESETS,
            "daily_limit": AI_DAILY_LIMIT,
            "used_today": used["count"] if used else 0,
            "today_input_tokens": (used["input_tokens"] or 0) if used else 0,
            "today_output_tokens": (used["output_tokens"] or 0) if used else 0,
            "settings": None,
            "providers": providers,
        }
        if row:
            saved_active = providers.get(row["provider"])
            has_k = bool(saved_active["has_key"]) if saved_active else bool(row["key_enc"])
            masked = saved_active["key_masked"] if saved_active else (("••••" + row["key_last4"]) if row["key_enc"] else "")
            view["settings"] = {
                "provider": row["provider"],
                "base_url": row["base_url"],
                "model": row["model"],
                "has_key": has_k,
                "key_masked": masked,
            }
        return view

    def _validate_settings_input(self, data):
        provider = clean_str(data.get("provider"), 24)
        if provider not in byok.PROVIDER_PRESETS:
            raise AIError("请选择有效的服务商", 400, "bad_provider")
        preset = byok.PROVIDER_PRESETS[provider]
        base_url = clean_str(data.get("base_url"), 300) or preset["base_url"]
        base_url = byok.validate_base_url(base_url, provider)
        model = clean_str(data.get("model"), 100) or preset["model"]
        return provider, base_url, model

    def api_get_api_settings(self):
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        view = self._settings_view(conn, user["id"])
        conn.close()
        return self.send_json(view)

    def api_save_api_settings(self):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        try:
            provider, base_url, model = self._validate_settings_input(data)
        except AIError as e:
            conn.close()
            return self.send_json({"error": e.message, "code": e.code}, e.status)
        new_key = str(data.get("api_key") or "").strip()
        prow = conn.execute(
            "SELECT * FROM api_provider_keys WHERE user_id=? AND provider=?",
            (user["id"], provider)).fetchone()
        active_row = conn.execute("SELECT * FROM api_settings WHERE user_id=?",
                                  (user["id"],)).fetchone()
        if new_key:
            if len(new_key) > 500:
                conn.close()
                return self.send_json({"error": "API Key 太长，请确认没贴错"}, 400)
            key_enc = byok.encrypt_key(new_key, DB_PATH)
            key_last4 = new_key[-4:]
        elif prow and prow["key_enc"]:
            key_enc, key_last4 = prow["key_enc"], prow["key_last4"]
        elif active_row and active_row["provider"] == provider and active_row["key_enc"]:
            key_enc, key_last4 = active_row["key_enc"], active_row["key_last4"]
        else:
            conn.close()
            label = byok.PROVIDER_PRESETS[provider]["label"]
            return self.send_json(
                {"error": f"请填写「{label}」的 API Key（每个平台独立保存，保存后只显示末 4 位）"}, 400)
        now = int(time.time())
        conn.execute(
            "INSERT INTO api_provider_keys(user_id,provider,base_url,model,key_enc,key_last4,updated_at) "
            "VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id,provider) DO UPDATE SET "
            "base_url=excluded.base_url,model=excluded.model,key_enc=excluded.key_enc,"
            "key_last4=excluded.key_last4,updated_at=excluded.updated_at",
            (user["id"], provider, base_url, model, key_enc, key_last4, now))
        conn.execute(
            "INSERT INTO api_settings(user_id,provider,base_url,model,key_enc,key_last4,updated_at) "
            "VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET provider=excluded.provider,"
            "base_url=excluded.base_url,model=excluded.model,key_enc=excluded.key_enc,"
            "key_last4=excluded.key_last4,updated_at=excluded.updated_at",
            (user["id"], provider, base_url, model, key_enc, key_last4, now))
        conn.commit()
        view = self._settings_view(conn, user["id"])
        conn.close()
        return self.send_json(view)

    def api_delete_api_key(self):
        qs = parse_qs(urlparse(self.path).query)
        target_provider = clean_str((qs.get("provider") or [""])[0], 24)
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        row = conn.execute("SELECT * FROM api_settings WHERE user_id=?",
                           (user["id"],)).fetchone()
        if not target_provider and row:
            target_provider = row["provider"]
        if target_provider:
            conn.execute("DELETE FROM api_provider_keys WHERE user_id=? AND provider=?",
                         (user["id"], target_provider))
            if row and row["provider"] == target_provider:
                conn.execute("UPDATE api_settings SET key_enc=NULL,key_last4='',updated_at=? "
                             "WHERE user_id=?", (int(time.time()), user["id"]))
        conn.commit()
        view = self._settings_view(conn, user["id"])
        conn.close()
        return self.send_json(view)

    def _resolve_api_config(self, conn, user_id, data):
        row = conn.execute("SELECT * FROM api_settings WHERE user_id=?",
                           (user_id,)).fetchone()
        if data.get("provider"):
            provider, base_url, model = self._validate_settings_input(data)
        elif row:
            provider, base_url, model = row["provider"], row["base_url"], row["model"]
            base_url = byok.validate_base_url(base_url, provider)
        else:
            raise AIError("还没设置 API，请先到「API 设置」填入你自己的 Key。",
                          400, "no_api_key")
        api_key = str(data.get("api_key") or "").strip()
        if not api_key:
            prow = conn.execute(
                "SELECT key_enc FROM api_provider_keys WHERE user_id=? AND provider=?",
                (user_id, provider)).fetchone()
            if prow and prow["key_enc"]:
                api_key = byok.decrypt_key(prow["key_enc"], DB_PATH)
            elif row and row["provider"] == provider and row["key_enc"]:
                api_key = byok.decrypt_key(row["key_enc"], DB_PATH)
            else:
                label = byok.PROVIDER_PRESETS.get(provider, {}).get("label", provider)
                raise AIError(f"当前平台「{label}」尚未保存 API Key，请填入该平台的 Key。",
                              400, "no_api_key")
        return provider, base_url, model, api_key

    def _consume_ai_quota(self, conn, user_id):
        today = time.strftime("%Y-%m-%d")
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT count FROM ai_usage WHERE user_id=? AND day=?",
                           (user_id, today)).fetchone()
        used = row["count"] if row else 0
        if used >= AI_DAILY_LIMIT:
            conn.rollback()
            return None
        conn.execute(
            "INSERT INTO ai_usage(user_id,day,count) VALUES(?,?,1) "
            "ON CONFLICT(user_id,day) DO UPDATE SET count=count+1",
            (user_id, today))
        conn.commit()
        return today

    def _refund_ai_quota(self, user_id, today):
        conn = db()
        conn.execute("UPDATE ai_usage SET count=MAX(count-1,0) WHERE user_id=? AND day=?",
                     (user_id, today))
        conn.commit()
        conn.close()

    def _record_ai_tokens(self, user_id, today, usage):
        if not usage:
            return
        in_tok = int(usage.get("input_tokens") or 0)
        out_tok = int(usage.get("output_tokens") or 0)
        if in_tok <= 0 and out_tok <= 0:
            return
        conn = db()
        conn.execute(
            "INSERT INTO ai_usage(user_id,day,count,input_tokens,output_tokens) VALUES(?,?,0,?,?) "
            "ON CONFLICT(user_id,day) DO UPDATE SET "
            "input_tokens=COALESCE(input_tokens,0)+excluded.input_tokens,"
            "output_tokens=COALESCE(output_tokens,0)+excluded.output_tokens",
            (user_id, today, in_tok, out_tok))
        conn.commit()
        conn.close()

    def api_test_api_settings(self):
        data = self.read_json() or {}
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        try:
            provider, base_url, model, api_key = self._resolve_api_config(
                conn, user["id"], data)
        except AIError as e:
            conn.close()
            return self.send_json({"error": e.message, "code": e.code}, e.status)
        conn.close()
        try:
            _, usage = byok.call_model_with_usage(
                provider, base_url, model, api_key,
                '只回复 JSON：{"ok": true}', max_tokens=1024, timeout=60)
        except AIError as e:
            return self.send_json({"error": "连接测试失败：" + e.message,
                                   "code": e.code}, e.status)
        brief = byok.format_usage_brief(usage)
        return self.send_json({
            "ok": True,
            "message": f"连接成功，模型 {model} 可用。" + (f" 本次测试：{brief}" if brief else ""),
            "usage": usage,
        })

    def api_list_api_models(self):
        data = self.read_json() or {}
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        try:
            provider, base_url, _, api_key = self._resolve_api_config(
                conn, user["id"], data)
        except AIError as e:
            conn.close()
            return self.send_json({"error": e.message, "code": e.code}, e.status)
        conn.close()
        try:
            models = byok.list_models(provider, base_url, api_key, timeout=20)
        except AIError as e:
            return self.send_json({"error": "拉取模型列表失败：" + e.message,
                                   "code": e.code}, e.status)
        return self.send_json({"models": models, "count": len(models)})

    def api_ai_generate(self):
        data = self.read_json()
        if data is None:
            return self.send_json({"error": "请求格式不正确"}, 400)
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        characters = clean_list(data.get("characters"))
        if not characters:
            conn.close()
            return self.send_json({"error": "请至少填一个角色"}, 400)
        styles = clean_list(data.get("styles"), 8)
        free_style_raw = clean_str(data.get("style_free"), 120)
        if free_style_raw:
            for fs in re.split(r"[,，、/／\n]+", free_style_raw):
                fs = fs.strip()[:40]
                if fs and fs not in styles:
                    styles.append(fs)
        if not styles:
            styles = ["还原"]
        form = {
            "work": clean_str(data.get("work"), 120),
            "characters": characters,
            "costumes": clean_str(data.get("costumes"), 200),
            "styles": styles[:6],
            "location": clean_str(data.get("location"), 200),
            "model_count": clean_str(data.get("model_count"), 40),
            "experience": clean_str(data.get("experience"), 100),
            "equipment": clean_str(data.get("equipment"), 300),
            "existing_props": clean_str(data.get("existing_props"), 300),
            "budget": clean_str(data.get("budget"), 100),
            "extra": clean_str(data.get("extra"), 500),
        }
        try:
            provider, base_url, model, api_key = self._resolve_api_config(conn, user["id"], {})
        except AIError as e:
            conn.close()
            return self.send_json({"error": e.message, "code": e.code}, e.status)
        today = self._consume_ai_quota(conn, user["id"])
        conn.close()
        if not today:
            return self.send_json(
                {"error": f"今天的 AI 生成次数已达上限（{AI_DAILY_LIMIT} 次/天），明天再来。",
                 "code": "daily_limit"}, 429)
        req_t0 = time.monotonic()
        set_cnt = len(form["styles"])
        first_max_tokens = 20480 if set_cnt >= 4 else (16384 if set_cnt == 3 else 12288)
        all_usages = []
        auto_added_sets = 0
        auto_added_shots = 0
        warnings = []
        usage = None
        try:
            text, usage = byok.call_model_with_usage(
                provider, base_url, model, api_key,
                byok.build_prompt(form), max_tokens=first_max_tokens, timeout=120)
            self._record_ai_tokens(user["id"], today, usage)
            all_usages.append(usage)
            parsed = byok.extract_json(text, finish_reason=usage.get("finish_reason", ""), usage=usage)
            plan = byok.clean_generated_plan(parsed, form)
        except AIError as e:
            self._refund_ai_quota(user["id"], today)
            return self.send_json({"error": e.message, "code": e.code, "usage": usage}, e.status)

        # 若首轮触及模型输出上限导致最后一套分镜截断不足 4 镜，先自动补齐该套剩余分镜
        target_shots = 4 if set_cnt >= 4 else 5
        was_truncated = str(usage.get("finish_reason", "")).lower() in ("length", "max_tokens")
        if was_truncated and plan["sets"] and len(plan["sets"][-1]["shots"]) < 4 and (time.monotonic() - req_t0) < 115:
            last_set = plan["sets"][-1]
            need_sh = max(1, target_shots - len(last_set["shots"]))
            try:
                ex_prompt = byok.build_expand_shots_prompt(
                    plan, last_set, last_set["shots"], count=need_sh, extra=form["extra"])
                ex_text, ex_usage = byok.call_model_with_usage(
                    provider, base_url, model, api_key, ex_prompt, max_tokens=8192, timeout=60)
                self._record_ai_tokens(user["id"], today, ex_usage)
                all_usages.append(ex_usage)
                ex_parsed = byok.extract_json(ex_text, finish_reason=ex_usage.get("finish_reason", ""), usage=ex_usage)
                def_pose = "duo" if len(plan["characters"]) > 1 else "single"
                extra_shots = byok.clean_generated_shots(ex_parsed.get("shots"), default_pose=def_pose, limit=need_sh)
                if extra_shots:
                    last_set["shots"].extend(extra_shots)
                    last_set["duration_min"] = sum(int(sh.get("duration_min") or 10) for sh in last_set["shots"])
                    auto_added_shots += len(extra_shots)
            except AIError:
                pass

        # 若模型漏掉部分勾选的风格（如因 8192 输出上限被截断），自动按套续写补齐，绝不少套
        missing_styles = byok.find_missing_styles(form["styles"], plan["sets"])
        exist_prop_names = {str(pr.get("name", "")).strip().lower() for pr in plan.get("props") or []}
        for m_style in missing_styles:
            if (time.monotonic() - req_t0) >= 135:
                warnings.append(f"剩余套系「{m_style}」因总耗时较长暂未自动补完，可在方案中点击「✨ AI 生成新一套」继续补齐。")
                break
            add_req = {
                "style": m_style,
                "costume": form["costumes"],
                "lighting_hint": "",
                "shot_count": target_shots,
                "extra": form["extra"],
            }
            try:
                sub_prompt = byok.build_add_set_prompt(plan, add_req)
                sub_text, sub_usage = byok.call_model_with_usage(
                    provider, base_url, model, api_key, sub_prompt, max_tokens=8192, timeout=65)
                self._record_ai_tokens(user["id"], today, sub_usage)
                all_usages.append(sub_usage)
                sub_parsed = byok.extract_json(sub_text, finish_reason=sub_usage.get("finish_reason", ""), usage=sub_usage)
                new_set = byok.clean_generated_set(sub_parsed, plan, add_req)
                plan["sets"].append({
                    "name": new_set["name"],
                    "lighting_type": new_set["lighting_type"],
                    "lighting_desc": new_set["lighting_desc"],
                    "duration_min": new_set["duration_min"],
                    "shots": new_set["shots"],
                })
                for pr in new_set.get("props") or []:
                    pk = str(pr.get("name", "")).strip().lower()
                    if pk and pk not in exist_prop_names:
                        exist_prop_names.add(pk)
                        plan["props"].append({
                            "name": pr["name"],
                            "category": pr.get("category", "必备"),
                            "style_tag": clean_str(new_set["name"], 60),
                        })
                auto_added_sets += 1
            except AIError as sub_e:
                warnings.append(f"自动补全「{m_style}」套系失败（{sub_e.message}），可在方案中点「✨ AI 生成新一套」补齐。")

        combined_usage = byok.merge_usage_summaries(
            all_usages, auto_added_sets=auto_added_sets, auto_added_shots=auto_added_shots)
        conn = db()
        plan_id = insert_full_plan(conn, user["id"], plan)
        conn.commit()
        d = plan_detail(conn, plan_id, user["id"])
        conn.close()
        return self.send_json({
            "plan": d,
            "usage": combined_usage,
            "requested_sets": set_cnt,
            "generated_sets": len(d["sets"]),
            "auto_completed_sets": auto_added_sets,
            "auto_topped_shots": auto_added_shots,
            "warnings": warnings,
        }, 201)

    def api_ai_expand_shots(self, plan_id, set_id):
        data = self.read_json() or {}
        count = clean_int(data.get("count"), 4, 1, 6)
        extra = clean_str(data.get("extra"), 300)
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        plan = plan_detail(conn, plan_id, user["id"])
        if not plan:
            conn.close()
            return self.send_json({"error": "方案不存在"}, 404)
        target_set = next((s for s in plan["sets"] if s["id"] == set_id), None)
        if not target_set:
            conn.close()
            return self.send_json({"error": "套系不存在"}, 404)
        try:
            provider, base_url, model, api_key = self._resolve_api_config(conn, user["id"], {})
        except AIError as e:
            conn.close()
            return self.send_json({"error": e.message, "code": e.code}, e.status)
        today = self._consume_ai_quota(conn, user["id"])
        conn.close()
        if not today:
            return self.send_json(
                {"error": f"今天的 AI 生成次数已达上限（{AI_DAILY_LIMIT} 次/天），明天再来。",
                 "code": "daily_limit"}, 429)
        usage = None
        try:
            prompt = byok.build_expand_shots_prompt(
                plan, target_set, target_set["shots"], count=count, extra=extra)
            text, usage = byok.call_model_with_usage(
                provider, base_url, model, api_key, prompt, timeout=120)
            self._record_ai_tokens(user["id"], today, usage)
            parsed = byok.extract_json(text, finish_reason=usage.get("finish_reason", ""), usage=usage)
            default_pose = "duo" if len(plan["characters"]) > 1 else "single"
            new_shots = byok.clean_generated_shots(parsed.get("shots"), default_pose=default_pose, limit=count)
            if not new_shots:
                raise AIError("模型没有返回有效分镜，请重试一次。", 502, "empty_shots")
        except AIError as e:
            self._refund_ai_quota(user["id"], today)
            return self.send_json({"error": e.message, "code": e.code, "usage": usage}, e.status)
        conn = db()
        sort = conn.execute("SELECT COALESCE(MAX(sort),-1)+1 s FROM shots WHERE plan_id=?",
                            (plan_id,)).fetchone()["s"]
        for sh in new_shots:
            conn.execute(
                "INSERT INTO shots(plan_id,set_id,user_id,title,focal,camera,composition,pose,"
                "guide,pose_type,shot_size,aspect,camera_params,duration_min,scene_props,sort) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (plan_id, set_id, user["id"], sh["title"], sh["focal"], sh["camera"],
                 sh["composition"], sh["pose"], sh["guide"], sh["pose_type"],
                 sh["shot_size"], sh["aspect"], sh["camera_params"], sh["duration_min"],
                 json.dumps(sh.get("scene_props") or [], ensure_ascii=False), sort))
            sort += 1
        self._touch_plan(conn, plan_id)
        conn.commit()
        d = plan_detail(conn, plan_id, user["id"])
        conn.close()
        return self.send_json({"plan": d, "added": len(new_shots), "usage": usage}, 201)

    def api_ai_add_set(self, plan_id):
        data = self.read_json() or {}
        style = clean_str(data.get("style"), 60)
        if not style:
            return self.send_json({"error": "请填写新套系的风格或主题"}, 400)
        req = {
            "style": style,
            "costume": clean_str(data.get("costume"), 200),
            "lighting_hint": clean_str(data.get("lighting_hint"), 200),
            "shot_count": clean_int(data.get("shot_count"), 5, 2, 8),
            "extra": clean_str(data.get("extra"), 400),
            "add_props": bool(data.get("add_props", True)),
        }
        conn = db()
        user = self.require_user(conn)
        if not user:
            return conn.close()
        plan = plan_detail(conn, plan_id, user["id"])
        if not plan:
            conn.close()
            return self.send_json({"error": "方案不存在"}, 404)
        try:
            provider, base_url, model, api_key = self._resolve_api_config(conn, user["id"], {})
        except AIError as e:
            conn.close()
            return self.send_json({"error": e.message, "code": e.code}, e.status)
        today = self._consume_ai_quota(conn, user["id"])
        conn.close()
        if not today:
            return self.send_json(
                {"error": f"今天的 AI 生成次数已达上限（{AI_DAILY_LIMIT} 次/天），明天再来。",
                 "code": "daily_limit"}, 429)
        usage = None
        try:
            prompt = byok.build_add_set_prompt(plan, req)
            text, usage = byok.call_model_with_usage(
                provider, base_url, model, api_key, prompt, timeout=120)
            self._record_ai_tokens(user["id"], today, usage)
            parsed = byok.extract_json(text, finish_reason=usage.get("finish_reason", ""), usage=usage)
            new_set = byok.clean_generated_set(parsed, plan, req)
        except AIError as e:
            self._refund_ai_quota(user["id"], today)
            return self.send_json({"error": e.message, "code": e.code, "usage": usage}, e.status)
        conn = db()
        set_sort = conn.execute("SELECT COALESCE(MAX(sort),-1)+1 s FROM plan_sets WHERE plan_id=?",
                                (plan_id,)).fetchone()["s"]
        cur = conn.execute(
            "INSERT INTO plan_sets(plan_id,user_id,name,lighting_type,lighting_desc,"
            "lighting_json,duration_min,sort) VALUES(?,?,?,?,?,?,?,?)",
            (plan_id, user["id"], new_set["name"], new_set["lighting_type"],
             new_set["lighting_desc"], "", new_set["duration_min"], set_sort))
        new_set_id = cur.lastrowid
        shot_sort = conn.execute("SELECT COALESCE(MAX(sort),-1)+1 s FROM shots WHERE plan_id=?",
                                 (plan_id,)).fetchone()["s"]
        for sh in new_set["shots"]:
            conn.execute(
                "INSERT INTO shots(plan_id,set_id,user_id,title,focal,camera,composition,pose,"
                "guide,pose_type,shot_size,aspect,camera_params,duration_min,scene_props,sort) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (plan_id, new_set_id, user["id"], sh["title"], sh["focal"], sh["camera"],
                 sh["composition"], sh["pose"], sh["guide"], sh["pose_type"],
                 sh["shot_size"], sh["aspect"], sh["camera_params"], sh["duration_min"],
                 json.dumps(sh.get("scene_props") or [], ensure_ascii=False), shot_sort))
            shot_sort += 1
        added_props = 0
        if req["add_props"] and new_set["props"]:
            exist_names = {
                r["name"].strip().lower()
                for r in conn.execute("SELECT name FROM props WHERE plan_id=?", (plan_id,)).fetchall()
            }
            prop_sort = conn.execute("SELECT COALESCE(MAX(sort),-1)+1 s FROM props WHERE plan_id=?",
                                     (plan_id,)).fetchone()["s"]
            for pr in new_set["props"]:
                key = pr["name"].strip().lower()
                if key and key not in exist_names:
                    exist_names.add(key)
                    conn.execute(
                        "INSERT INTO props(plan_id,user_id,name,category,style_tag,done,sort) VALUES(?,?,?,?,?,0,?)",
                        (plan_id, user["id"], pr["name"], pr["category"], clean_str(new_set["name"], 60), prop_sort))
                    prop_sort += 1
                    added_props += 1
        self._touch_plan(conn, plan_id)
        conn.commit()
        d = plan_detail(conn, plan_id, user["id"])
        conn.close()
        return self.send_json({
            "plan": d,
            "set_id": new_set_id,
            "set_name": new_set["name"],
            "added_shots": len(new_set["shots"]),
            "added_props": added_props,
            "usage": usage,
        }, 201)

def main():
    init_db()
    conn = db()
    conn.execute("DELETE FROM sessions WHERE expires_at<?", (int(time.time()),))
    conn.commit()
    conn.close()
    server = OptimizedThreadingHTTPServer((HOST, PORT), Handler)
    print(f"拍摄方案库 v2.0 已启动：http://{HOST}:{PORT}  数据库：{DB_PATH}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
