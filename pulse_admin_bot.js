/**
 * 오픈채팅 방 관리봇 (메신저봇R / API2 전용)
 *
 * 기능
 *  - 명령어: !도움말 !규칙 !공지 !출석 !출석순위 !주사위 !가위바위보 !금지어추가/삭제 !금지어목록
 *  - 금지어 감지 → 경고 누적 (3회면 방장에게 알림 메시지)
 *  - 도배 감지 (같은 사람이 짧은 시간에 연속으로 보내면 경고)
 *  - 데이터는 폰 저장소에 JSON으로 저장 (봇 재시작해도 유지)
 *
 * 동작 방(방 목록)은 PULSE 컨트롤러가 /sdcard/msgbot/pulse_rooms.json 으로 자동 관리함.
 * 사이트에서 링크 추가 → 봇 입장 → 부방장 확인되면 그 방에서만 명령어가 켜짐.
 *
 * ※ 메시지 읽기는 알림 기반이라 "내보내기/가리기" 같은 방장 기능은 직접 못 함.
 *   경고 메시지만 보내고 실제 조치는 방장/부방장이 해야 함.
 */

const bot = BotManager.getCurrentBot();

/* ===================== 설정 ===================== */
const CONFIG = {
  // 관리자 닉네임 (방 안에서 보이는 이름)
  admins: ["방장닉네임"],
  prefix: "!",
  botName: "SODDU 방관리 BOT",
  warnLimit: 3,        // 경고 몇 번이면 알림
  spamCount: 5,        // 이 개수 이상을
  spamWindowMs: 5000,  // 이 시간(ms) 안에 보내면 도배
  dataPath: "/sdcard/msgbot/pulse_data.json",
};

/* ===================== 저장소 ===================== */
function loadData() {
  try {
    const raw = FileStream.read(CONFIG.dataPath);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return { rooms: {} };
}

let DB = loadData();

function save() {
  try {
    FileStream.write(CONFIG.dataPath, JSON.stringify(DB));
  } catch (e) {
    Log.e("저장 실패: " + e);
  }
}

function roomData(room) {
  if (!DB.rooms[room]) {
    DB.rooms[room] = {
      notice: "아직 공지가 없습니다.",
      rules: "1. 욕설·비방 금지\n2. 도배 금지\n3. 홍보 금지",
      badWords: ["시발", "병신", "ㅅㅂ"],
      warns: {},       // { 닉네임: 횟수 }
      attendance: {},  // { 닉네임: { last: "YYYY-MM-DD", count: n } }
    };
  }
  return DB.rooms[room];
}

/* ===================== 유틸 ===================== */
function today() {
  const d = new Date();
  const kst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().slice(0, 10);
}

function isAdmin(name) {
  return CONFIG.admins.indexOf(name) !== -1;
}

/* 컨트롤러(웹사이트)가 올려주는 방 목록: { "방이름": { subhost: true, active: true } } */
const ROOMS_FILE = "/sdcard/msgbot/pulse_rooms.json";
let roomsCache = {};
let roomsLoadedAt = 0;

function getRooms() {
  if (Date.now() - roomsLoadedAt > 10000) {
    try {
      const raw = FileStream.read(ROOMS_FILE);
      roomsCache = raw ? JSON.parse(raw) : {};
    } catch (e) {
      roomsCache = {};
    }
    roomsLoadedAt = Date.now();
  }
  return roomsCache;
}

// 사이트에 등록됐고 + 부방장 받은 방에서만 동작
function isTargetRoom(room) {
  const r = getRooms()[room];
  return !!(r && r.active && r.subhost);
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/* ===================== 도배 감지 ===================== */
const recentMsgs = {}; // { "방|닉네임": [timestamp, ...] }

function checkSpam(room, name) {
  const key = room + "|" + name;
  const now = Date.now();
  const list = (recentMsgs[key] || []).filter(function (t) {
    return now - t < CONFIG.spamWindowMs;
  });
  list.push(now);
  recentMsgs[key] = list;
  if (list.length >= CONFIG.spamCount) {
    recentMsgs[key] = [];
    return true;
  }
  return false;
}

/* ===================== 경고 ===================== */
function addWarn(msg, data, name, reason) {
  data.warns[name] = (data.warns[name] || 0) + 1;
  save();
  const n = data.warns[name];
  let text = "⚠️ " + name + "님 경고 (" + n + "/" + CONFIG.warnLimit + ")\n사유: " + reason;
  if (n >= CONFIG.warnLimit) {
    text += "\n\n🚨 경고 누적! 방장님 확인 부탁드립니다.";
  }
  msg.reply(text);
}

/* ===================== 명령어 ===================== */
const commands = {
  "도움말": function (msg) {
    msg.reply(
      "📌 " + CONFIG.botName + " 명령어\n\n" +
      "!규칙 - 방 규칙\n" +
      "!공지 - 공지 보기\n" +
      "!출석 - 출석체크\n" +
      "!출석순위 - 출석 TOP 10\n" +
      "!주사위 - 1~100 주사위\n" +
      "!가위바위보 [가위/바위/보]\n" +
      "!내경고 - 내 경고 횟수\n\n" +
      "👑 관리자\n" +
      "!공지설정 [내용]\n!규칙설정 [내용]\n" +
      "!금지어추가 [단어] / !금지어삭제 [단어] / !금지어목록\n" +
      "!경고초기화 [닉네임]"
    );
  },

  "규칙": function (msg, data) {
    msg.reply("📜 방 규칙\n\n" + data.rules);
  },

  "공지": function (msg, data) {
    msg.reply("📢 공지\n\n" + data.notice);
  },

  "출석": function (msg, data, args, name) {
    const t = today();
    const a = data.attendance[name] || { last: "", count: 0 };
    if (a.last === t) {
      msg.reply("✅ " + name + "님은 오늘 이미 출석했어요! (누적 " + a.count + "회)");
      return;
    }
    a.last = t;
    a.count += 1;
    data.attendance[name] = a;
    save();
    msg.reply("🎉 " + name + "님 출석 완료! (누적 " + a.count + "회)");
  },

  "출석순위": function (msg, data) {
    const list = Object.keys(data.attendance)
      .map(function (n) { return { name: n, count: data.attendance[n].count }; })
      .sort(function (a, b) { return b.count - a.count; })
      .slice(0, 10);
    if (list.length === 0) return msg.reply("아직 출석한 사람이 없어요.");
    const medals = ["🥇", "🥈", "🥉"];
    msg.reply(
      "🏆 출석 순위\n\n" +
      list.map(function (x, i) {
        return (medals[i] || (i + 1) + ".") + " " + x.name + " - " + x.count + "회";
      }).join("\n")
    );
  },

  "주사위": function (msg, data, args, name) {
    msg.reply("🎲 " + name + "님의 주사위: " + randInt(1, 100));
  },

  "가위바위보": function (msg, data, args, name) {
    const hands = ["가위", "바위", "보"];
    const me = args[0];
    if (hands.indexOf(me) === -1) return msg.reply("사용법: !가위바위보 가위");
    const botHand = hands[randInt(0, 2)];
    let result;
    if (me === botHand) result = "비겼어요 🤝";
    else if (
      (me === "가위" && botHand === "보") ||
      (me === "바위" && botHand === "가위") ||
      (me === "보" && botHand === "바위")
    ) result = "이겼어요! 🎉";
    else result = "졌어요 😢";
    msg.reply(name + ": " + me + "\n봇: " + botHand + "\n\n" + result);
  },

  "내경고": function (msg, data, args, name) {
    msg.reply(name + "님 경고: " + (data.warns[name] || 0) + "/" + CONFIG.warnLimit);
  },

  /* ---- 관리자 전용 ---- */
  "공지설정": function (msg, data, args) {
    if (!args.length) return msg.reply("사용법: !공지설정 [내용]");
    data.notice = args.join(" ");
    save();
    msg.reply("✅ 공지가 설정됐어요.");
  },

  "규칙설정": function (msg, data, args) {
    if (!args.length) return msg.reply("사용법: !규칙설정 [내용]");
    data.rules = args.join(" ");
    save();
    msg.reply("✅ 규칙이 설정됐어요.");
  },

  "금지어추가": function (msg, data, args) {
    const w = args[0];
    if (!w) return msg.reply("사용법: !금지어추가 [단어]");
    if (data.badWords.indexOf(w) === -1) data.badWords.push(w);
    save();
    msg.reply("✅ 금지어 추가: " + w);
  },

  "금지어삭제": function (msg, data, args) {
    const w = args[0];
    data.badWords = data.badWords.filter(function (x) { return x !== w; });
    save();
    msg.reply("🗑️ 금지어 삭제: " + w);
  },

  "금지어목록": function (msg, data) {
    msg.reply("🚫 금지어 목록\n" + (data.badWords.join(", ") || "없음"));
  },

  "경고초기화": function (msg, data, args) {
    const n = args.join(" ");
    if (!n) return msg.reply("사용법: !경고초기화 [닉네임]");
    delete data.warns[n];
    save();
    msg.reply("♻️ " + n + "님 경고 초기화");
  },
};

const ADMIN_ONLY = ["공지설정", "규칙설정", "금지어추가", "금지어삭제", "금지어목록", "경고초기화"];

/* ===================== 메시지 처리 ===================== */
function onMessage(msg) {
  const room = msg.room;
  if (!isTargetRoom(room)) return;

  const name = msg.author.name;
  const content = String(msg.content || "").trim();
  const data = roomData(room);

  // 1) 명령어
  if (content.indexOf(CONFIG.prefix) === 0) {
    const parts = content.slice(CONFIG.prefix.length).split(/\s+/);
    const cmd = parts.shift();
    const fn = commands[cmd];
    if (fn) {
      if (ADMIN_ONLY.indexOf(cmd) !== -1 && !isAdmin(name)) {
        msg.reply("❌ 관리자만 쓸 수 있는 명령어예요.");
        return;
      }
      try {
        fn(msg, data, parts, name);
      } catch (e) {
        Log.e("명령어 오류(" + cmd + "): " + e);
      }
      return;
    }
  }

  // 관리자는 필터 제외
  if (isAdmin(name)) return;

  // 2) 금지어
  const hit = data.badWords.filter(function (w) {
    return w && content.indexOf(w) !== -1;
  })[0];
  if (hit) {
    addWarn(msg, data, name, "금지어 사용");
    return;
  }

  // 3) 도배
  if (checkSpam(room, name)) {
    addWarn(msg, data, name, "도배");
  }
}

bot.addListener(Event.MESSAGE, onMessage);
