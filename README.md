# SODDU BOT - 만들기 · 사용법 · 봇 연동

## 전체 구조

```
[클라우드 서버 1대]  ← 폰·PC 꺼져도 24시간 돌아감
 ├─ caddy       https://bot.sodx.shop  (HTTPS 자동)
 ├─ controller  사이트 + 관리자 패널 + 카톡 자동조작
 │                 └─ soddu.db (회원, 입금 신청, 방)
 └─ redroid     서버 안 안드로이드
                   ├─ 카카오톡 (봇 계정)
                   └─ 메신저봇R + bot/pulse_admin_bot.js
```

결제는 **수동 승인** 방식이에요.
1. 회원이 플랜을 신청하면 계좌 안내가 떠요.
2. 회원이 입금하고 "입금했어요"를 눌러요.
3. 관리자가 통장 앱으로 입금을 확인하고 패널에서 **승인**을 눌러요.
4. 그 회원의 플랜 기간이 바로 추가돼요.

---

# 1부. 만들기 (처음 한 번)

### 1) 서버 만들기
- **ARM64 서버**를 만들어요. 오라클 클라우드 Ampere(무료 티어 가능)나 Hetzner CAX를 추천해요.
- OS는 **Ubuntu 22.04 또는 24.04**로 골라요.
- 오라클이면 콘솔 → 네트워크 → 보안 목록에서 **80, 443 포트**를 열어 줘요.

### 2) 도메인 연결
가비아 → DNS 관리 → `sodx.shop`에 레코드를 추가해요.
- 호스트 `bot`, 타입 `A`, 값은 **서버 IP**

### 3) 코드 올리고 설정
```bash
ssh ubuntu@서버IP
# 이 폴더를 GitHub에 올렸다면 git clone, 아니면 zip을 업로드해서 풀기
cd pulse
sudo bash setup-server.sh          # Docker, 안드로이드 커널 모듈 설치
cp .env.example .env
nano .env                          # 관리자 아이디, 계좌, 가격, 디코 웹후크 입력
docker compose up -d --build       # 실행
```

### 4) 관리자 계정 만들기 ⚠️ 제일 먼저
`https://bot.sodx.shop`에 들어가서 **.env의 `ADMIN_USERNAME`과 같은 아이디로 회원가입**하세요.
그 계정만 관리자가 되고, 왼쪽 메뉴에 "관리자 패널"이 생겨요.
다른 사람이 먼저 그 아이디로 가입하면 안 되니까, 서버를 켜자마자 바로 하세요.

### 5) 봇 폰(서버 안 안드로이드) 세팅
1. 카카오톡과 메신저봇R **APK(arm64)**를 받아서 서버 `pulse` 폴더에 올리고 설치해요.
   ```bash
   bash install-apps.sh kakaotalk.apk msgbot.apk
   ```
2. 내 PC에서 서버 안 안드로이드 화면을 열어요 (scrcpy 설치 필요).
   ```bash
   ssh -L 5555:127.0.0.1:5555 ubuntu@서버IP     # 이 창은 켜 둔 채로
   adb connect 127.0.0.1:5555                  # 새 창에서
   scrcpy -s 127.0.0.1:5555
   ```
3. 뜬 화면에서 이렇게 해요.
   - 카카오톡에 **봇 전용 계정**으로 로그인
   - 오픈채팅 프로필 닉네임을 `.env`의 `BOT_NICKNAME`과 똑같이 설정
   - 메신저봇R: 알림 접근 허용 → `pulse` 봇 열기 → API2 → 컴파일 → 켜기

관리자 패널 위쪽에 **"봇 기기 연결됨"**이 보이면 끝이에요. 이제 PC와 폰을 꺼도 돼요.

---

# 2부. 사용법

## 회원 (손님)
1. 사이트에서 **회원가입**을 해요.
2. **플랜 · 결제** 메뉴에서 플랜을 골라 **신청하기**를 눌러요.
3. 안내된 계좌로 입금하고, 입금자명을 적은 다음 **입금했어요**를 눌러요.
   - "관리자가 입금을 확인하고 있어요"가 떠요.
4. 관리자가 승인하면 10초 안에 "플랜이 켜졌어요!"가 떠요.
5. **내 방** 메뉴에서 오픈채팅 링크를 넣고 **+ 추가**를 눌러요. 봇이 방에 들어가요.
6. 방장이 봇 계정을 **부방장**으로 지정하면, 1~2분 안에 상태가 "사용 중"으로 바뀌어요.
7. 방에서 `!도움말`로 명령어를 확인해요.

## 관리자 (나)
- **입금 확인** 메뉴
  - 디코 웹후크를 넣었다면, 신청이 올 때 디스코드로 알림이 와요.
  - 통장 앱에서 **입금자명과 금액**이 맞는지 보고 **승인**을 눌러요.
  - 입금이 없으면 **거절**을 누르고 이유를 적어요. 회원 화면에 그 이유가 보여요.
- **회원 · 기간 관리** 메뉴
  - +7일 / +30일: 플랜을 골라서 기간을 수동으로 추가해요 (이벤트, 보상 등).
  - 바로 만료: 그 회원의 봇이 5분 안에 멈춰요.
- 기간은 **남은 기간 뒤로 이어서** 붙어요. 10일 남았을 때 연장하면 40일이 돼요.

---

# 3부. 봇이 어떻게 연동되나요?

```
회원이 사이트에서 방 추가
   ↓
controller가 서버 안 카톡을 대신 눌러서 오픈채팅방에 "참여"
   ↓
90초마다 참여자 목록을 열어서 봇에 "부방장" 표시가 있는지 확인
   ↓
/sdcard/msgbot/pulse_rooms.json 파일을 안드로이드에 올림
   { "방이름": { "subhost": true, "active": true } }
   ↓
메신저봇R 스크립트가 10초마다 이 파일을 읽음
→ active + subhost 인 방에서만 명령어·금지어·도배 감지가 동작
```

- `active`는 **방 스위치가 켜져 있고, 그 방 주인 플랜이 남아 있을 때만** true예요.
- 플랜이 끝나면 5분 안에 자동으로 false가 돼서 봇이 그 방에서 조용해져요.
- 관리자가 승인하는 순간 바로 파일이 다시 올라가서 즉시 켜져요.
- 봇은 **방 이름**으로 방을 구분해요. 회원 화면에 방 이름이 이상하게 잡혔다면,
  **이름** 버튼으로 카톡에 보이는 이름과 똑같이 고쳐 주세요.

---

---

# 4부. 디코 구매로그 사이트와 합치기

구매로그 사이트(sodx.shop, Railway)에 **"카카오봇 패널" 버튼**을 달면, 누르는 순간 디스코드 계정으로 카카오봇 패널에 바로 로그인돼요.
회원가입이나 비밀번호 입력은 없어요.

```
[구매로그 사이트] 카카오봇 패널 버튼 (/kakao)
   → 디스코드 로그인 (처음 한 번만 "승인")
   → 60초짜리 서명된 표를 만들어서 https://bot.sodx.shop/sso 로 보냄
[카카오봇 패널] 표가 진짜인지 SSO_SECRET으로 확인 → 그 디코 계정으로 로그인
```
카카오봇 서버는 안드로이드를 띄워야 해서 Railway에 못 올려요. 그래서 두 사이트는 각자 따로 돌고, **버튼과 로그인만 이어 붙이는** 방식이에요.

### 구매로그 사이트(buylog) 쪽
1. `buylog-addon/kakao-sso.js`를 buylog 저장소에 복사해요 (index.js 옆).
2. index.js에서 `const app = express()` 아래에 두 줄을 추가해요.
   ```js
   const kakaoSso = require('./kakao-sso');
   kakaoSso(app);
   ```
3. 버튼을 원하는 곳에 붙여요. `buylog-addon/button.html` 내용을 그대로 쓰면 돼요.
4. Railway → buylog → Variables에 추가해요.
   | 이름 | 값 |
   |---|---|
   | `SSO_SECRET` | 카카오봇 서버 `.env`와 **똑같은** 값 |
   | `KAKAO_PANEL_URL` | `https://bot.sodx.shop` |
   | `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` | 디스코드 개발자 포털 → 구매로그 봇 → OAuth2 |
   | `PUBLIC_URL` | `https://sodx.shop` |
5. 디스코드 개발자 포털 → OAuth2 → **Redirects**에 `https://sodx.shop/kakao/callback`을 추가해요.
6. GitHub에 push하면 Railway가 알아서 다시 배포해요.

### 카카오봇 서버 쪽
`.env`에 `SSO_SECRET`, `ADMIN_DISCORD_IDS`(내 디코 유저 ID), `BUYLOG_URL`을 넣고 `docker compose up -d --build`를 실행해요.
- 디코 유저 ID는 디스코드 설정 → 고급 → 개발자 모드를 켜고, 내 프로필 우클릭 → "ID 복사"로 얻어요.
- `ADMIN_DISCORD_IDS`에 있는 사람은 버튼으로 들어오면 자동으로 관리자가 돼요. 그래서 1부의 "관리자 아이디로 먼저 가입"을 안 해도 돼요.

### 안전장치
- 표는 **60초** 안에, **한 번만** 쓸 수 있어요. 누가 링크를 훔쳐도 다시 못 써요.
- `SSO_SECRET`을 모르면 표를 만들 수 없어요. 이 값은 GitHub에 올리지 말고, Railway Variables와 서버 `.env`에만 넣으세요.

## 자주 생기는 문제
| 증상 | 해결 |
|---|---|
| 방 추가하면 "봇 기기가 아직 연결되지 않았어요" | 안드로이드가 안 켜졌거나 부팅 중이에요. `docker compose logs controller` 확인. 연결되면 방을 지웠다가 다시 추가하세요 |
| 계속 "부방장 지정 대기" | 봇 닉네임과 `BOT_NICKNAME`이 다른지 확인. `controller/kakao_device.py` 맨 위 `TEXT` 글자를 scrcpy 화면과 맞추기 |
| 명령어 반응 없음 | 서버 안 안드로이드에서 그 방 알림이 켜져 있는지, 메신저봇R이 켜져 있는지 확인 |
| 카톡 로그인이 막힘 | 카카오가 에뮬레이터를 막은 경우예요. 공기계를 USB로 연결하는 방식으로 바꿔야 해요 |

## 자주 쓰는 명령어
```bash
docker compose logs -f controller     # 사이트/봇 로그 보기
docker compose restart controller     # 사이트만 재시작
docker compose up -d --build          # 코드 고친 뒤 반영
cp controller-data/soddu.db ~/backup-$(date +%F).db   # DB 백업 (회원·결제 정보)
```

## 로컬 테스트 (내 PC, 폰 USB 연결)
```bash
cd controller
pip install -r requirements.txt
ADMIN_USERNAME=myadmin python app.py   # → http://localhost:8000
```
