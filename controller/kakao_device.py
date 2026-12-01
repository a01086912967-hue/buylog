"""
안드로이드(공기계 또는 에뮬레이터)에 설치된 카카오톡을 ADB + uiautomator2로 조작하는 모듈.

- join_room(link, code)    : 오픈채팅 링크로 방 입장
- is_subhost(link)         : 봇 계정이 그 방의 부방장인지 확인
- ensure_alive()           : 카톡 / 메신저봇R이 꺼져 있으면 다시 켬 (24시간 유지용)
- push_rooms(rooms)        : 봇 스크립트가 읽는 방 목록 파일을 폰에 업로드

※ 버튼 글자(참여하기, 부방장 등)는 카톡 버전에 따라 조금씩 다를 수 있음.
  안 눌리면 TEXT 딕셔너리만 실제 화면 글자로 고치면 됨.
"""
import json
import os
import subprocess
import tempfile
import threading
import time
import xml.etree.ElementTree as ET

import uiautomator2 as u2

KAKAO_PKG = "com.kakao.talk"
MSGBOT_PKG = "com.xfl.msgbot"
ROOMS_FILE_ON_PHONE = "/sdcard/msgbot/pulse_rooms.json"

TEXT = {
    "join": ["참여하기", "채팅방 참여하기", "참여"],
    "confirm": ["확인", "참여하기", "입장"],
    "code_hint": "참여코드",
    "subhost": "부방장",
    "me": "나",
    "menu_desc": ["메뉴", "채팅방 서랍", "더보기"],
}


def _bounds(node):
    # "[x1,y1][x2,y2]" -> (x1, y1, x2, y2)
    b = node.get("bounds", "[0,0][0,0]").replace("][", ",").strip("[]")
    return tuple(int(v) for v in b.split(","))


class KakaoDevice:
    def __init__(self, serial=None, bot_nickname="SODDU 방관리 BOT"):
        self.serial = serial
        self.bot_nickname = bot_nickname
        self.lock = threading.Lock()  # 화면 조작은 한 번에 하나만
        self.d = None
        self.connect()

    # ---------------- 연결 ----------------
    def _adb_connect(self):
        # 클라우드(redroid)처럼 네트워크로 붙는 기기면 adb connect 먼저
        if self.serial and ":" in self.serial:
            subprocess.run(["adb", "connect", self.serial], capture_output=True, timeout=15)

    def connect(self):
        self._adb_connect()
        self.d = u2.connect(self.serial) if self.serial else u2.connect()
        self.d.settings["wait_timeout"] = 8
        return self.d

    def _click_any(self, texts, timeout=6):
        end = time.time() + timeout
        while time.time() < end:
            for t in texts:
                el = self.d(text=t)
                if el.exists:
                    el.click()
                    return True
            time.sleep(0.5)
        return False

    def _open_link(self, link):
        self.d.screen_on()
        self.d.shell(f'am start -a android.intent.action.VIEW -d "{link}" {KAKAO_PKG}')
        time.sleep(3)

    def _read_title(self):
        """현재 화면 위쪽에서 가장 큰 제목 글자를 방 이름으로 사용"""
        root = ET.fromstring(self.d.dump_hierarchy())
        h = self.d.window_size()[1]
        best = ""
        for n in root.iter("node"):
            t = (n.get("text") or "").strip()
            if not t or t in TEXT["join"]:
                continue
            x1, y1, x2, y2 = _bounds(n)
            if y2 < h * 0.45 and len(t) > len(best) and len(t) < 60:
                best = t
        return best

    # ---------------- 방 입장 ----------------
    def join_room(self, link, code=None):
        with self.lock:
            self._open_link(link)
            title = self._read_title()

            if not self._click_any(TEXT["join"], timeout=8):
                # 이미 들어가 있는 방이면 바로 채팅방이 열림
                if self.d(className="android.widget.EditText").exists:
                    self.d.press("back")
                    return {"ok": True, "name": title, "already": True}
                return {"ok": False, "error": "참여하기 버튼을 못 찾음"}

            # 참여코드 입력창이 뜨는 방
            if code:
                box = self.d(className="android.widget.EditText")
                if box.wait(timeout=4):
                    box.set_text(code)

            # 프로필 선택/확인 단계
            self._click_any(TEXT["confirm"], timeout=6)
            time.sleep(3)

            joined = self.d(className="android.widget.EditText").exists
            if joined:
                name = self._read_title() or title
                self.d.press("back")
                return {"ok": True, "name": name}
            return {"ok": False, "error": "입장 실패 (코드 필요/정원 초과/강퇴 이력 확인)"}

    # ---------------- 부방장 확인 ----------------
    def is_subhost(self, link):
        """채팅방 → 서랍(메뉴) → 참여자 목록에서 봇 닉네임 줄에 '부방장'이 있는지 확인"""
        with self.lock:
            self._open_link(link)
            opened = False
            for desc in TEXT["menu_desc"]:
                el = self.d(description=desc)
                if el.exists:
                    el.click()
                    opened = True
                    break
            if not opened:
                self.d.press("back")
                return None
            time.sleep(2)

            root = ET.fromstring(self.d.dump_hierarchy())
            nodes = list(root.iter("node"))
            me_rows = [
                _bounds(n) for n in nodes
                if (n.get("text") or "").strip() in (self.bot_nickname, TEXT["me"])
            ]
            result = False
            for (_, y1, _, y2) in me_rows:
                for n in nodes:
                    if (n.get("text") or "").strip() == TEXT["subhost"]:
                        _, ny1, _, ny2 = _bounds(n)
                        if ny1 >= y1 - 20 and ny2 <= y2 + 20:
                            result = True
            self.d.press("back")
            self.d.press("back")
            return result

    # ---------------- 24시간 유지 ----------------
    def ensure_alive(self):
        with self.lock:
            try:
                self.d.screen_on()
                for pkg in (KAKAO_PKG, MSGBOT_PKG):
                    pid = self.d.shell(f"pidof {pkg}").output.strip()
                    if not pid:
                        self.d.app_start(pkg)
                        time.sleep(3)
                self.d.press("home")
                return True
            except Exception:
                # 연결이 끊겼으면 재연결 시도
                try:
                    self.connect()
                except Exception:
                    pass
                return False

    # ---------------- 봇 스크립트용 방 목록 ----------------
    def push_rooms(self, rooms):
        data = {
            r["name"]: {"subhost": r.get("subhost", False), "active": r.get("active", True)}
            for r in rooms if r.get("name")
        }
        fd, path = tempfile.mkstemp(suffix=".json")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
        with self.lock:
            self.d.push(path, ROOMS_FILE_ON_PHONE)
        os.remove(path)
