"""
SODDU BOT 사이트
- 회원가입/로그인
- 플랜 신청 → 계좌 입금 → 관리자가 패널에서 수동 승인 → 플랜 기간 추가
- 내 방: 오픈채팅 링크 추가 → 봇 입장 → 부방장 확인 → 사용 중
- 플랜이 끝나면 그 사람 방에서 봇이 자동으로 멈춤 (봇 스크립트가 읽는 방 목록에서 빠짐)

실행: python app.py  →  http://localhost:8000  (관리자 패널: /admin)
"""
import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
import urllib.request

import uvicorn
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import db

BASE = os.path.dirname(os.path.abspath(__file__))
DEVICE_SERIAL = os.getenv("DEVICE_SERIAL")
BOT_NICKNAME = os.getenv("BOT_NICKNAME", "SODDU 방관리 BOT")
ADMIN_USERNAME = os.getenv("ADMIN_USERNAME", "")        # 이 아이디로 가입하면 관리자 (.env에서 꼭 정하기)
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "0") == "1"  # HTTPS 도메인이면 1
DISCORD_WEBHOOK = os.getenv("DISCORD_WEBHOOK_URL", "")  # 입금 신청 오면 디코로 알림 (선택)
BANK = {
    "bank": os.getenv("BANK_NAME", "[은행 이름]"),
    "account": os.getenv("BANK_ACCOUNT", "[계좌번호]"),
    "holder": os.getenv("BANK_HOLDER", "[예금주]"),
}
PLANS = {
    "lite":     {"name": "라이트",   "price": int(os.getenv("PRICE_LITE", "0")),     "days": 30, "rooms": 1},
    "standard": {"name": "스탠다드", "price": int(os.getenv("PRICE_STANDARD", "0")), "days": 30, "rooms": 3},
    "pro":      {"name": "프로",     "price": int(os.getenv("PRICE_PRO", "0")),      "days": 30, "rooms": 10},
}
# 디코 구매로그 사이트(sodx.shop)에서 버튼 하나로 넘어오기
SSO_SECRET = os.getenv("SSO_SECRET", "")                 # 구매로그 사이트와 똑같은 긴 비밀값
ADMIN_DISCORD_IDS = {x.strip() for x in os.getenv("ADMIN_DISCORD_IDS", "").split(",") if x.strip()}
BUYLOG_URL = os.getenv("BUYLOG_URL", "")                 # 사이드바 "구매로그로 돌아가기" 링크
SUBHOST_CHECK_SEC = 90
ALIVE_CHECK_SEC = 60
EXPIRE_CHECK_SEC = 300

db.init()
app = FastAPI()
app.mount("/static", StaticFiles(directory=os.path.join(BASE, "static")), name="static")


# ================= 카톡 기기 (없어도 사이트는 켜짐) =================
class DeviceHolder:
    def __init__(self):
        self.dev = None
        threading.Thread(target=self._connect_loop, daemon=True).start()

    def _connect_loop(self):
        while self.dev is None:
            try:
                from kakao_device import KakaoDevice
                self.dev = KakaoDevice(DEVICE_SERIAL, BOT_NICKNAME)
                print("[기기] 연결됨")
                push_rooms()
            except Exception as e:
                print("[기기 연결 대기]", e)
                time.sleep(15)

    @property
    def ready(self):
        return self.dev is not None


device = DeviceHolder()


def push_rooms():
    """봇 스크립트가 읽는 방 목록을 폰에 올림. 플랜이 살아 있는 사람 방만 켜짐."""
    rows = db.q("""SELECT r.*, u.plan_expires FROM rooms r JOIN users u ON u.id = r.user_id
                   WHERE r.name != ''""")
    t = db.now()
    data = [{
        "name": r["name"],
        "subhost": bool(r["subhost"]),
        "active": bool(r["enabled"]) and r["plan_expires"] > t,
    } for r in rows]
    if device.ready:
        try:
            device.dev.push_rooms(data)
        except Exception as e:
            print("[방 목록 업로드 실패]", e)


def notify_discord(text):
    if not DISCORD_WEBHOOK:
        return
    try:
        req = urllib.request.Request(DISCORD_WEBHOOK, data=json.dumps({"content": text}).encode(),
                                     headers={"Content-Type": "application/json", "User-Agent": "soddu-bot"})
        urllib.request.urlopen(req, timeout=8)
    except Exception as e:
        print("[디코 알림 실패]", e)


# ================= 로그인 =================
def current_user(request: Request, need_admin=False):
    token = request.cookies.get("sid", "")
    s = db.q("SELECT * FROM sessions WHERE token=?", (token,), one=True) if token else None
    u = db.q("SELECT * FROM users WHERE id=?", (s["user_id"],), one=True) if s else None
    if not u:
        raise HTTPException(401, "로그인이 필요해요")
    if need_admin and not u["is_admin"]:
        raise HTTPException(403, "관리자만 볼 수 있어요")
    return u


def public_user(u):
    t = db.now()
    plan = PLANS.get(u["plan"])
    active = u["plan_expires"] > t
    return {
        "id": u["id"], "username": u["username"], "is_admin": bool(u["is_admin"]),
        "plan": u["plan"], "plan_name": plan["name"] if plan else "없음",
        "plan_expires": u["plan_expires"], "active": active,
        "days_left": max(0, (u["plan_expires"] - t) // 86400) if active else 0,
        "room_limit": plan["rooms"] if (plan and active) else 0,
    }


class Cred(BaseModel):
    username: str
    password: str


def set_session(resp: Response, user_id):
    token = secrets.token_urlsafe(32)
    db.run("INSERT INTO sessions VALUES(?,?,?)", (token, user_id, db.now()))
    resp.set_cookie("sid", token, httponly=True, samesite="lax", secure=COOKIE_SECURE, max_age=60 * 60 * 24 * 30)


@app.post("/api/signup")
def signup(body: Cred, resp: Response):
    name = body.username.strip()
    if not (3 <= len(name) <= 20) or not name.replace("_", "").isalnum():
        raise HTTPException(400, "아이디는 영어/숫자/_ 로 3~20자예요")
    if len(body.password) < 8:
        raise HTTPException(400, "비밀번호는 8자 이상이에요")
    if db.q("SELECT id FROM users WHERE username=?", (name,), one=True):
        raise HTTPException(400, "이미 있는 아이디예요")
    h, salt = db.hash_pw(body.password)
    uid = db.run("INSERT INTO users(username,pw_hash,salt,is_admin,created) VALUES(?,?,?,?,?)",
                 (name, h, salt, 1 if ADMIN_USERNAME and name == ADMIN_USERNAME else 0, db.now()))
    set_session(resp, uid)
    return {"ok": True}


@app.post("/api/login")
def login(body: Cred, resp: Response):
    u = db.q("SELECT * FROM users WHERE username=?", (body.username.strip(),), one=True)
    if not u or not db.check_pw(body.password, u["pw_hash"], u["salt"]):
        raise HTTPException(400, "아이디나 비밀번호가 달라요")
    set_session(resp, u["id"])
    return {"ok": True}


@app.post("/api/logout")
def logout(request: Request, resp: Response):
    db.run("DELETE FROM sessions WHERE token=?", (request.cookies.get("sid", ""),))
    resp.delete_cookie("sid")
    return {"ok": True}


@app.get("/api/me")
def me(request: Request):
    u = current_user(request)
    return {**public_user(u), "name": u.get("display_name") or u["username"], "bank": BANK, "plans": PLANS,
            "device": device.ready, "buylog_url": BUYLOG_URL}


# ================= 플랜 신청 (수동 입금) =================
class PayReq(BaseModel):
    plan: str
    depositor: str


@app.post("/api/payments")
def create_payment(body: PayReq, request: Request):
    u = current_user(request)
    if body.plan not in PLANS:
        raise HTTPException(400, "없는 플랜이에요")
    dep = body.depositor.strip()
    if not (2 <= len(dep) <= 20):
        raise HTTPException(400, "입금자명을 2~20자로 넣어 주세요")
    if db.q("SELECT id FROM payments WHERE user_id=? AND status='pending'", (u["id"],), one=True):
        raise HTTPException(400, "이미 확인을 기다리는 신청이 있어요")
    p = PLANS[body.plan]
    pid = db.run("INSERT INTO payments(user_id,plan,amount,depositor,created) VALUES(?,?,?,?,?)",
                 (u["id"], body.plan, p["price"], dep, db.now()))
    notify_discord(f"💸 입금 확인 요청 #{pid}\n아이디: {u['username']}\n플랜: {p['name']} ({p['price']:,}원)\n입금자명: {dep}")
    return {"ok": True, "id": pid}


@app.get("/api/payments")
def my_payments(request: Request):
    u = current_user(request)
    return db.q("SELECT * FROM payments WHERE user_id=? ORDER BY id DESC LIMIT 20", (u["id"],))


@app.delete("/api/payments/{pid}")
def cancel_payment(pid: int, request: Request):
    u = current_user(request)
    db.run("UPDATE payments SET status='canceled', decided=? WHERE id=? AND user_id=? AND status='pending'",
           (db.now(), pid, u["id"]))
    return {"ok": True}


# ================= 관리자 =================
def add_days(user_id, plan, days):
    u = db.q("SELECT * FROM users WHERE id=?", (user_id,), one=True)
    start = max(db.now(), u["plan_expires"])        # 남은 기간 위에 이어서 추가
    db.run("UPDATE users SET plan=?, plan_expires=? WHERE id=?", (plan or u["plan"], start + days * 86400, user_id))


@app.get("/api/admin/payments")
def admin_payments(request: Request, status: str = "pending"):
    current_user(request, need_admin=True)
    return db.q("""SELECT p.*, u.username FROM payments p JOIN users u ON u.id=p.user_id
                   WHERE (?='all' OR p.status=?) ORDER BY p.id DESC LIMIT 100""", (status, status))


@app.post("/api/admin/payments/{pid}/approve")
def approve(pid: int, request: Request):
    current_user(request, need_admin=True)
    p = db.q("SELECT * FROM payments WHERE id=? AND status='pending'", (pid,), one=True)
    if not p:
        raise HTTPException(400, "이미 처리된 신청이에요")
    add_days(p["user_id"], p["plan"], PLANS[p["plan"]]["days"])
    db.run("UPDATE payments SET status='approved', decided=? WHERE id=?", (db.now(), pid))
    push_rooms()
    return {"ok": True}


class Reason(BaseModel):
    reason: str = ""


@app.post("/api/admin/payments/{pid}/reject")
def reject(pid: int, body: Reason, request: Request):
    current_user(request, need_admin=True)
    db.run("UPDATE payments SET status='rejected', reason=?, decided=? WHERE id=? AND status='pending'",
           (body.reason.strip() or "입금이 확인되지 않았어요", db.now(), pid))
    return {"ok": True}


@app.get("/api/admin/users")
def admin_users(request: Request):
    current_user(request, need_admin=True)
    users = db.q("SELECT * FROM users ORDER BY id DESC")
    counts = {r["user_id"]: r["n"] for r in db.q("SELECT user_id, COUNT(*) n FROM rooms GROUP BY user_id")}
    return [{**public_user(u), "rooms": counts.get(u["id"], 0), "created": u["created"],
             "display_name": u.get("display_name", "")} for u in users]


class Extend(BaseModel):
    days: int
    plan: str | None = None


@app.post("/api/admin/users/{uid}/extend")
def admin_extend(uid: int, body: Extend, request: Request):
    current_user(request, need_admin=True)
    if body.plan and body.plan not in PLANS:
        raise HTTPException(400, "없는 플랜이에요")
    if body.days > 0:
        add_days(uid, body.plan, body.days)
    else:  # 0 이하면 바로 만료
        db.run("UPDATE users SET plan_expires=? WHERE id=?", (db.now() - 1, uid))
    push_rooms()
    return {"ok": True}


@app.get("/api/admin/stats")
def admin_stats(request: Request):
    current_user(request, need_admin=True)
    t = db.now()
    month = t - 30 * 86400
    return {
        "users": db.q("SELECT COUNT(*) n FROM users", one=True)["n"],
        "active": db.q("SELECT COUNT(*) n FROM users WHERE plan_expires>?", (t,), one=True)["n"],
        "pending": db.q("SELECT COUNT(*) n FROM payments WHERE status='pending'", one=True)["n"],
        "revenue30": db.q("SELECT COALESCE(SUM(amount),0) n FROM payments WHERE status='approved' AND decided>?", (month,), one=True)["n"],
        "rooms": db.q("SELECT COUNT(*) n FROM rooms", one=True)["n"],
        "device": device.ready,
    }


# ================= 내 방 =================
class AddRoom(BaseModel):
    link: str
    code: str | None = None


def own_room(rid, u):
    r = db.q("SELECT * FROM rooms WHERE id=? AND user_id=?", (rid, u["id"]), one=True)
    if not r:
        raise HTTPException(404, "방을 찾을 수 없어요")
    return r


@app.get("/api/rooms")
def list_rooms(request: Request):
    u = current_user(request)
    return db.q("SELECT * FROM rooms WHERE user_id=? ORDER BY id", (u["id"],))


@app.post("/api/rooms")
def add_room(body: AddRoom, request: Request):
    u = current_user(request)
    pu = public_user(u)
    if not pu["active"]:
        raise HTTPException(400, "플랜이 있어야 방을 추가할 수 있어요")
    count = db.q("SELECT COUNT(*) n FROM rooms WHERE user_id=?", (u["id"],), one=True)["n"]
    if count >= pu["room_limit"]:
        raise HTTPException(400, f"지금 플랜은 방 {pu['room_limit']}개까지예요")
    link = body.link.strip()
    if not link.startswith("https://open.kakao.com/o/"):
        raise HTTPException(400, "오픈채팅 링크(https://open.kakao.com/o/...)를 넣어 주세요")
    if db.q("SELECT id FROM rooms WHERE link=?", (link,), one=True):
        raise HTTPException(400, "이미 등록된 방이에요")
    rid = db.run("INSERT INTO rooms(user_id,link,created) VALUES(?,?,?)", (u["id"], link, db.now()))

    def worker():
        if not device.ready:
            db.run("UPDATE rooms SET status='error', error='봇 기기가 아직 연결되지 않았어요' WHERE id=?", (rid,))
            return
        res = device.dev.join_room(link, body.code)
        if res.get("ok"):
            db.run("UPDATE rooms SET name=?, status='waiting_subhost', error='' WHERE id=?", (res.get("name", ""), rid))
        else:
            db.run("UPDATE rooms SET status='error', error=? WHERE id=?", (res.get("error", ""), rid))
        push_rooms()

    threading.Thread(target=worker, daemon=True).start()
    return {"ok": True, "id": rid}


@app.post("/api/rooms/{rid}/check")
def check_room(rid: int, request: Request):
    r = own_room(rid, current_user(request))
    _check_subhost(r)
    return {"ok": True}


@app.post("/api/rooms/{rid}/toggle")
def toggle_room(rid: int, request: Request):
    r = own_room(rid, current_user(request))
    db.run("UPDATE rooms SET enabled=? WHERE id=?", (0 if r["enabled"] else 1, rid))
    push_rooms()
    return {"ok": True}


class Rename(BaseModel):
    name: str


@app.post("/api/rooms/{rid}/rename")
def rename_room(rid: int, body: Rename, request: Request):
    own_room(rid, current_user(request))
    db.run("UPDATE rooms SET name=? WHERE id=?", (body.name.strip(), rid))
    push_rooms()
    return {"ok": True}


@app.delete("/api/rooms/{rid}")
def delete_room(rid: int, request: Request):
    own_room(rid, current_user(request))
    db.run("DELETE FROM rooms WHERE id=?", (rid,))
    push_rooms()
    return {"ok": True}


# ================= 디코 구매로그 사이트 → 카카오봇 패널 (한 번에 로그인) =================
_used_nonces = {}


def _b64d(x):
    return base64.urlsafe_b64decode(x + "=" * (-len(x) % 4))


@app.get("/sso")
def sso(t: str = ""):
    """구매로그 사이트가 만든 서명된 표를 확인하고 바로 로그인시켜요.
    표 모양: base64url(JSON) + "." + base64url(HMAC-SHA256(JSON, SSO_SECRET))
    JSON: {"id": 디코 유저ID, "name": 디코 이름, "exp": 만료(초), "nonce": 랜덤}"""
    if not SSO_SECRET:
        raise HTTPException(400, "SSO_SECRET이 설정되지 않았어요")
    try:
        body_b64, sig_b64 = t.split(".", 1)
        body = _b64d(body_b64)
        good = hmac.new(SSO_SECRET.encode(), body, hashlib.sha256).digest()
        if not hmac.compare_digest(good, _b64d(sig_b64)):
            raise ValueError("bad sig")
        data = json.loads(body)
    except Exception:
        raise HTTPException(400, "잘못된 접속 링크예요. 구매로그 사이트에서 다시 눌러 주세요")
    t_now = db.now()
    if int(data.get("exp", 0)) < t_now:
        raise HTTPException(400, "접속 링크가 만료됐어요. 다시 눌러 주세요")
    nonce = str(data.get("nonce", ""))
    for k in [k for k, v in _used_nonces.items() if v < t_now]:
        _used_nonces.pop(k, None)
    if not nonce or nonce in _used_nonces:
        raise HTTPException(400, "이미 사용한 접속 링크예요. 다시 눌러 주세요")
    _used_nonces[nonce] = int(data["exp"])

    did, name = str(data.get("id", "")), str(data.get("name", ""))[:40]
    if not did.isdigit():
        raise HTTPException(400, "디스코드 정보가 없어요")
    is_admin = 1 if did in ADMIN_DISCORD_IDS else 0
    u = db.q("SELECT * FROM users WHERE discord_id=?", (did,), one=True)
    if u:
        db.run("UPDATE users SET display_name=?, is_admin=MAX(is_admin,?) WHERE id=?", (name, is_admin, u["id"]))
        uid = u["id"]
    else:
        h, salt = db.hash_pw(secrets.token_hex(16))   # 디코로만 들어오는 계정 (비밀번호 로그인 없음)
        uid = db.run("""INSERT INTO users(username,pw_hash,salt,is_admin,created,discord_id,display_name)
                        VALUES(?,?,?,?,?,?,?)""", ("dc_" + did, h, salt, is_admin, t_now, did, name))
    resp = RedirectResponse("/", status_code=303)
    set_session(resp, uid)
    return resp


# ================= 백그라운드 (24시간) =================
def _check_subhost(r):
    if not device.ready:
        return
    try:
        ok = device.dev.is_subhost(r["link"])
    except Exception as e:
        print("[부방장 확인 오류]", e)
        return
    if ok is None:
        return
    db.run("UPDATE rooms SET subhost=?, status=? WHERE id=?", (1 if ok else 0, "active" if ok else "waiting_subhost", r["id"]))
    push_rooms()


def subhost_loop():
    while True:
        for r in db.q("SELECT * FROM rooms WHERE status='waiting_subhost'"):
            _check_subhost(r)
        time.sleep(SUBHOST_CHECK_SEC)


def alive_loop():
    while True:
        if device.ready:
            device.dev.ensure_alive()
        time.sleep(ALIVE_CHECK_SEC)


def expire_loop():
    # 플랜이 끝난 사람 방을 봇 목록에서 끄기 (5분마다)
    while True:
        push_rooms()
        time.sleep(EXPIRE_CHECK_SEC)


@app.on_event("startup")
def start_workers():
    for fn in (subhost_loop, alive_loop, expire_loop):
        threading.Thread(target=fn, daemon=True).start()


# ================= 화면 =================
@app.get("/")
def index():
    return FileResponse(os.path.join(BASE, "static", "index.html"))


@app.get("/admin")
def admin_page():
    return FileResponse(os.path.join(BASE, "static", "admin.html"))


@app.get("/logo.png")
def logo():
    return FileResponse(os.path.join(BASE, "static", "logo.png"))


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "8000")))
