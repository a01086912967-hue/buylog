"""SQLite 저장소 - 회원, 로그인 세션, 입금 신청, 방"""
import hashlib
import os
import secrets
import sqlite3
import threading
import time

DATA_DIR = os.getenv("DATA_DIR", os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(DATA_DIR, "soddu.db")
_lock = threading.Lock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  pw_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  is_admin INTEGER DEFAULT 0,
  plan TEXT DEFAULT '',
  plan_expires INTEGER DEFAULT 0,
  created INTEGER
);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created INTEGER
);
CREATE TABLE IF NOT EXISTS payments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  plan TEXT NOT NULL,
  amount INTEGER NOT NULL,
  depositor TEXT NOT NULL,
  status TEXT DEFAULT 'pending',
  reason TEXT DEFAULT '',
  created INTEGER,
  decided INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rooms(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  link TEXT NOT NULL,
  name TEXT DEFAULT '',
  status TEXT DEFAULT 'joining',
  subhost INTEGER DEFAULT 0,
  enabled INTEGER DEFAULT 1,
  error TEXT DEFAULT '',
  created INTEGER
);
"""


def conn():
    c = sqlite3.connect(DB_PATH, check_same_thread=False)
    c.row_factory = sqlite3.Row
    return c


def init():
    os.makedirs(DATA_DIR, exist_ok=True)
    with _lock, conn() as c:
        c.executescript(SCHEMA)
        cols = [r[1] for r in c.execute("PRAGMA table_info(users)")]
        if "discord_id" not in cols:   # 디코 구매로그 사이트와 연결용 (예전 DB도 자동 업그레이드)
            c.execute("ALTER TABLE users ADD COLUMN discord_id TEXT DEFAULT ''")
            c.execute("ALTER TABLE users ADD COLUMN display_name TEXT DEFAULT ''")
        c.commit()


def q(sql, args=(), one=False):
    with _lock, conn() as c:
        cur = c.execute(sql, args)
        rows = [dict(r) for r in cur.fetchall()]
        c.commit()
        if one:
            return rows[0] if rows else None
        return rows


def run(sql, args=()):
    with _lock, conn() as c:
        cur = c.execute(sql, args)
        c.commit()
        return cur.lastrowid


# ---------------- 비밀번호 ----------------
def hash_pw(pw, salt=None):
    salt = salt or secrets.token_hex(16)
    h = hashlib.pbkdf2_hmac("sha256", pw.encode(), bytes.fromhex(salt), 200_000).hex()
    return h, salt


def check_pw(pw, h, salt):
    return secrets.compare_digest(hash_pw(pw, salt)[0], h)


def now():
    return int(time.time())
