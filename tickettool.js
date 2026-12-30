// ==================== 티켓 구매로그 (판매자 전용) ====================
// 1) 이름에 ticket / 티켓 이 들어간 채널이 열리면(티켓툴 포함) 작은 [구매로그 설정] 버튼만 띄워요.
//    구매자에게는 아무것도 묻지 않아요. 티켓툴 양식에 적은 내용을 읽어서 조용히 저장해요 (늦게 떠도 다시 읽어요).
// 2) 판매자/관리자가 버튼을 누르면 본인에게만 보이는 화면이 떠요. (구매자가 누르면 안내만 나와요)
//    거기서 판매자 · 구매자 · 상품 · 수량 · 금액 수정, 패스 계산, 지급완료를 해요.
// 3) 판매자가 티켓에서 $가격 / $로벅스 를 쓰면 수량·금액이 자동으로 채워져요.
// 4) [지급완료]  : /지급완료 명령어와 똑같이 구매로그 전송 (빈 칸이 있으면 빈 칸만 묻는 창이 떠요)
//    [추가 구매] : 같은 티켓에서 또 구매할 때 새 버튼 생성 (구매자·판매자·로블록스 아이디 유지)
// 패널 정보는 data.json 에 저장되므로 Railway 재배포 후에도 그대로 이어져요.

const {
    ActionRowBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ChannelType
} = require('discord.js');
const store = require('./store');
const ownerTools = require('./ownerTools');

// ---------- 설정 ----------
// 티켓툴 봇 ID (기존 Ticket Tool + 이름이 같은 새 Ticket Tool 봇. 프리미엄/커스텀 봇이면 여기에 추가)
const TICKET_TOOL_BOT_IDS = ['557628352828014614', '1506999581722804274'];
const TICKET_NAME_RE = /ticket|티켓/i;               // 이 이름이 들어간 채널이 열리면 패널 생성
const PANEL_WINDOW_MS = 5 * 60 * 1000;               // 채널이 만들어진 지 5분 안에만 패널 생성
const COLLECT_DELAY_MS = 4000;                       // 티켓툴이 환영 메시지·양식 답변을 보낼 때까지 기다리기
const FORM_RETRY = 4;                                // 양식이 아직 안 보이면 2초 간격으로 더 확인하는 횟수
const FORM_RETRY_MS = 2000;
const LATE_FORM_MS = 10 * 60 * 1000;                 // 티켓이 열리고 이 시간 안에 양식이 늦게 뜨면 그때 채우기
// 채널 이름 / 카테고리 이름에 이 단어가 있으면 패널을 만들지 않아요 (문의 티켓 등)
const SKIP_KEYWORDS = ['문의', '신고', '셀러', '지원', 'support', 'report', 'closed'];
// 판매자 이름 → 디스코드 유저 ID 는 이제 /판매자설정 명령어로 관리해요 (ownerTools.js)
const PANEL_COLOR = 0xA9D8FF;
const DONE_COLOR = 0x7BD88F;
const FLAG_V2 = 1 << 15;
const FLAG_EPHEMERAL = 1 << 6;
const META_KEY = 'ttPanels';

const KIND_LABEL = { robux: '로벅스', ingame: '인게임', etc: '기타' };
const FIELD_NAME = { buyer: '구매자 (디스코드 유저 ID)', kind: '종류', item: '상품 이름', count: '수량', price: '금액', roblox: '로블록스 아이디' };

let deps = null; // { completePurchase, canUse, purchaseCode, sellerRoleId, lookupRoblox }
const handled = new Set();     // 패널을 이미 만든(만드는 중인) 채널
const settingUp = new Set();   // 지금 패널을 만드는 중인 채널
const lateTimers = new Map();  // 늦게 뜬 양식 읽기 예약
const busy = new Set();        // 지급완료 처리 중인 패널 (중복 클릭 방지)

// ---------- 패널 데이터 저장 (data.json) ----------
function allPanels() {
    const v = store.getMeta(META_KEY);
    return v && typeof v === 'object' ? v : {};
}
const getPanel = (msgId) => allPanels()[msgId] || null;
function savePanel(msgId, d) {
    const all = allPanels();
    all[msgId] = { ...d, ts: d.ts || Date.now() };
    const cut = Date.now() - 30 * 24 * 60 * 60 * 1000; // 30일 지난 패널 정보는 정리
    for (const [k, v] of Object.entries(all)) if (!v || v.ts < cut) delete all[k];
    store.setMeta(META_KEY, all);
}
function activePanelOf(channelId) {
    const list = Object.entries(allPanels()).filter(([, p]) => p.channelId === channelId && !p.done);
    if (!list.length) return null;
    list.sort((a, b) => b[1].ts - a[1].ts);
    return { id: list[0][0], d: list[0][1] };
}
const isTicketToolChannel = (channelId) =>
    handled.has(channelId) || Object.values(allPanels()).some((p) => p.channelId === channelId);

// ---------- 티켓툴 메시지에서 글자 모으기 (임베드 + 컴포넌트 V2 둘 다) ----------
function textsOfComponent(c, out) {
    if (!c || typeof c !== 'object') return;
    if (typeof c.content === 'string') out.push(c.content);
    for (const k of ['components', 'accessory']) {
        const v = c[k];
        if (Array.isArray(v)) v.forEach((x) => textsOfComponent(x, out));
        else if (v) textsOfComponent(v, out);
    }
}
function messageTexts(m) {
    const out = [];
    if (m.content) out.push(m.content);
    for (const e of m.embeds) {
        out.push([e.author && e.author.name, e.title, e.description, e.footer && e.footer.text].filter(Boolean).join('\n'));
    }
    for (const c of m.components || []) textsOfComponent(typeof c.toJSON === 'function' ? c.toJSON() : c, out);
    // 눈에 안 보이는 글자(폭 0 공백 등)는 지워요
    return out.map((t) => t.replace(/[\u200b-\u200f\u2060\ufeff]/g, '')).filter(Boolean);
}

// 코드 블록 언어 이름 (이것만 지워요. 아무 영어나 지우면 "```Builderman\n```" 같은 아이디 답이 사라져요)
const LANG = '(?:(?:css|fix|yaml|yml|diff|ini|md|markdown|txt|text|ansi|js|json|py|html|xml|bash)\\n)?';
const LANG_RE = new RegExp('^' + LANG, 'i');
const CODE_OPEN_RE = new RegExp('```' + LANG, 'gi');
const clean = (v) => String(v || '')
    .replace(CODE_OPEN_RE, '')
    .replace(/`/g, '')
    .replace(/\*\*|__|~~/g, '')
    .replace(/^\s*(?:#{1,3}\s|>\s?|-#\s|[-•]\s)/gm, '')
    .replace(/[:：]\s*$/, '')
    .trim();

// 티켓툴 양식의 [질문, 답변] 목록
function extractQA(msgs) {
    const qa = [];
    const push = (q, a) => {
        q = clean(q); a = clean(a);
        if (q && a && q.length <= 80) qa.push([q, a]);
    };
    for (const m of msgs) {
        for (const e of m.embeds) for (const f of e.fields || []) push(f.name, f.value);
        for (const t of messageTexts(m)) {
            let r;
            // 코드 블록 답변: ``` 바로 앞에 있는 마지막 줄이 질문이에요
            // (티켓툴은 "**질문**```답```" 처럼 줄바꿈 없이 붙여 보내기도 해서 줄바꿈에 기대지 않아요)
            const parts = t.split('```');
            for (let i = 1; i < parts.length - 1; i += 2) {
                const q = parts[i - 1].split('\n').map((x) => x.trim()).filter(Boolean).pop();
                if (q) push(q, parts[i].replace(LANG_RE, ''));
            }
            const boldRe = /\*\*([^*\n]+)\*\*\s*\n\s*([^\n`*][^\n]*)/g;
            while ((r = boldRe.exec(t))) push(r[1], r[2]);
            const colonRe = /^[\s*_#>\-]*([^:\n：`]{1,40}?)[\s*_]*[:：]\s*([^\n]+)$/gm;
            while ((r = colonRe.exec(t))) if (!/^https?$/i.test(r[1].trim())) push(r[1], r[2]);
        }
    }
    return qa;
}

function matchKey(q) {
    const s = q.toLowerCase().replace(/\s/g, '');
    if (/지급.?방|방식|방법/.test(s)) return null; // "로벅스 지급방식" 을 수량으로 읽지 않게
    if (/로블|roblox|닉네임|닉|아이디|username|아바타/.test(s)) return 'roblox';
    if (/금액|가격|price|결제|얼마/.test(s)) return 'price';
    if (/수량|개수|갯수|몇|amount|qty|로벅스/.test(s)) return 'count';
    if (/상품|아이템|품목|게임|item|product|무엇|뭐/.test(s)) return 'item';
    if (/종류|유형|type/.test(s)) return 'kind';
    return null;
}

function detectKind(text) {
    const s = String(text || '').toLowerCase();
    if (/로벅스|robux|rbx/.test(s)) return 'robux';
    if (/인게임|ingame|in-game|게임상품|게임아이템/.test(s)) return 'ingame';
    if (/기타|etc/.test(s)) return 'etc';
    return null;
}
const parseKindInput = (v) => detectKind(v) || (String(v || '').trim() ? 'etc' : null);
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_.·|]/g, '');
const num = (v) => parseFloat(String(v).replace(/,/g, ''));
const fmt = (n) => Math.round(n).toLocaleString('ko-KR');

// ---------- 판매자 / 구매자 찾기 ----------
// 서버 멤버 전체 불러오기는 30분에 한 번만 (티켓마다 하면 디스코드가 막아서 봇이 멈춰요)
const memberFetchAt = new Map();
async function sellerMembers(guild) {
    if (Date.now() - (memberFetchAt.get(guild.id) || 0) > 30 * 60 * 1000) {
        memberFetchAt.set(guild.id, Date.now());
        // 최대 5초만 기다리고, 늦어지면 지금 있는 목록으로 진행
        await Promise.race([
            guild.members.fetch().catch((e) => console.log('[티켓] 멤버 불러오기 실패:', e.message)),
            new Promise((r) => setTimeout(r, 5000))
        ]);
    }
    const roleId = deps.sellerRoleId;
    return guild.members.cache.filter((m) => !m.user.bot && roleId && m.roles.cache.has(roleId));
}

function findSellerByName(text, sellers) {
    const t = norm(text);
    const mapped = ownerTools.findSeller(text); // /판매자설정 목록 먼저
    if (mapped) return mapped;
    let best = null, bestLen = 0;
    for (const m of sellers.values()) {
        for (const n of [m.nickname, m.user.globalName, m.user.username, m.displayName]) {
            const k = norm(n);
            if (k.length >= 2 && k.length > bestLen && t.includes(k)) { best = m.id; bestLen = k.length; }
        }
    }
    return best;
}

// 티켓툴이 보낸 메시지인지 (봇 이름을 바꿔 ID가 다른 티켓툴도 양식 임베드면 읽어요. 우리 봇 메시지는 제외)
function isFormSource(m) {
    if (!m.author || m.author.id === m.client.user.id) return false;
    if (TICKET_TOOL_BOT_IDS.includes(m.author.id)) return true;
    return !!m.author.bot && (m.embeds.length > 0 || (m.components || []).length > 0);
}
const isFormKey = (k) => k === 'roblox' || k === 'count' || k === 'item';

// 양식 답을 쓸 수 있는 값으로 정리 (수량은 숫자로, 로블록스 아이디는 실제로 있는지 확인)
async function normalizeAnswers(d) {
    if (d.count) {
        const v = parseCount(d.count);
        d.count = v ? fmt(v) : '';
    }
    if (d.roblox) {
        const r = await checkRoblox(d.roblox, d.kind === 'etc');
        // 로블록스에 없는 아이디여도 적은 그대로 남겨서 판매자가 보고 고칠 수 있게 해요
        d.robloxBad = !r.value;
        d.roblox = r.value || firstNick(d.roblox);
    }
}

async function gatherFromChannel(channel) {
    // 티켓 맨 처음 메시지부터 읽어요 (대화가 길어져도 양식을 찾을 수 있게)
    const all = [...(await channel.messages.fetch({ after: channel.id, limit: 25, cache: false })).values()];
    const msgs = all.filter(isFormSource)
        .sort((a, b) => a.createdTimestamp - b.createdTimestamp);

    const d = { channelId: channel.id, buyerId: null, sellerId: null, kind: null, item: '', count: '', price: '', roblox: '' };

    for (const [q, a] of extractQA(msgs)) {
        const key = matchKey(q);
        if (!key) continue;
        if (isFormKey(key)) d.formRead = true;
        if (key === 'kind') { if (!d.kind) d.kind = parseKindInput(a); }
        else if (!d[key]) d[key] = a.slice(0, 200);
    }

    // 양식을 못 읽었을 때 원인을 알 수 있게 개수만 남겨요 (내용은 안 남겨요)
    if (!d.formRead) d.diag = `메시지 ${all.length} · 티켓툴 ${msgs.length} · 임베드 ${msgs.reduce((n, m) => n + m.embeds.length, 0)} · 글자 ${msgs.flatMap(messageTexts).join('').length}`;

    const sellers = await sellerMembers(channel.guild);
    const allText = msgs.flatMap(messageTexts).join('\n');

    // 멘션된 유저: 판매자 역할 → 판매자, 아니면 → 구매자
    const mentioned = [];
    for (const m of msgs) for (const u of m.mentions.users.values()) if (!u.bot) mentioned.push(u.id);
    for (const r of allText.matchAll(/<@!?(\d{15,25})>/g)) mentioned.push(r[1]);
    for (const id of mentioned) {
        if (sellers.has(id)) { if (!d.sellerId) d.sellerId = id; }
        else if (!d.buyerId) d.buyerId = id;
    }
    // 티켓을 연 사람 = 채널 권한에 직접 추가된 유저
    const memberOws = [...channel.permissionOverwrites.cache.values()].filter((o) =>
        o.type === 1 && o.id !== channel.client.user.id && !TICKET_TOOL_BOT_IDS.includes(o.id));
    if (!d.buyerId) {
        const ow = memberOws.find((o) => !sellers.has(o.id));
        if (ow) d.buyerId = ow.id;
    }
    // 판매자 역할이 있는 사람이 직접 연 티켓(테스트 등)이어도 구매자로 잡기
    if (!d.buyerId && mentioned.length) d.buyerId = mentioned[0];
    if (!d.buyerId && memberOws.length) d.buyerId = memberOws[0].id;
    if (!d.buyerId && channel.topic) d.buyerId = (channel.topic.match(/(\d{17,20})/) || [])[1] || null;

    // 판매자: 카테고리 이름(/판매자설정 목록) → 티켓 이름 → 카테고리 이름(닉네임) → 티켓툴 메시지 내용
    // 예: "라프" 카테고리에 열린 티켓 → 판매자 라프 (잘못 잡히면 [구매로그 설정]에서 바꾸면 돼요)
    const parentName = (channel.parent && channel.parent.name) || '';
    const nameSeller = ownerTools.findSeller(parentName) || ownerTools.findSeller(channel.name)
        || findSellerByName(channel.name, sellers) || findSellerByName(parentName, sellers) || findSellerByName(allText, sellers);
    if (nameSeller) d.sellerId = nameSeller;
    if (d.sellerId === d.buyerId) d.sellerId = null;

    // 종류: 양식 답변 → 티켓 이름 → 카테고리 이름 → 티켓툴 메시지 내용
    // 티켓 카테고리 이름(로벅스 / 인게임 / 기타)으로 종류가 정해지면 그걸 우선 → 종류 선택 창 없이 바로 질문
    const categoryKind = detectKind(parentName);
    if (categoryKind) {
        d.kind = categoryKind;
        d.kindFixed = true;
        if (categoryKind !== 'robux' && d.item === '로벅스') d.item = '';
    }
    if (!d.kind) d.kind = detectKind(channel.name) || detectKind(allText);
    if (d.kind === 'robux') d.item = '로벅스';
    await normalizeAnswers(d);

    console.log(`[티켓] ${channel.name} 정보 읽기 → ${JSON.stringify(d)}`);
    return d;
}

// ---------- 입력값 해석 ----------
// 로블록스 아이디 규칙: 3~20자, 영어/숫자/_ , _ 는 한 번만 + 처음/끝 불가
const RBX_RE = /^(?=.{3,20}$)[A-Za-z0-9]+(?:_[A-Za-z0-9]+)?$/;
const RBX_STOP = new Set(['roblox', 'id', 'nick', 'nickname', 'name', 'username', 'display', 'robux', 'rbx', 'ingame',
    'hello', 'hey', 'hii', 'thanks', 'thank', 'thx', 'okay', 'yes', 'yeah', 'nope', 'lol', 'please', 'plz', 'wait', 'sorry']);

// 문장 속에서 로블록스 아이디 후보 찾기 (예: "제 닉은 Builderman입니다" → Builderman)
function robloxCandidates(t, inOrder = false) {
    const out = [];
    for (const raw of String(t).match(/(?<![A-Za-z0-9_])[A-Za-z0-9_]{3,20}(?![A-Za-z0-9_])/g) || []) {
        const c = raw.replace(/^_+|_+$/g, '');
        if (!RBX_RE.test(c) || RBX_STOP.has(c.toLowerCase()) || out.includes(c)) continue;
        out.push(c);
    }
    if (inOrder) return out; // 적은 순서 그대로
    // 글자가 들어간 것 먼저, 숫자만 있는 건 나중에
    return out.sort((a, b) => (/^\d+$/.test(a) ? 1 : 0) - (/^\d+$/.test(b) ? 1 : 0));
}

// 아이디 칸에 두 개 이상 적었으면 맨 앞 아이디만 (띄어쓰기 · 쉼표 · / 등으로 구분)
// 예: "Builderman, Roblox123" → Builderman
function firstNick(text) {
    const t = String(text || '').trim();
    if (!/[^A-Za-z0-9_]/.test(t)) return t;
    return robloxCandidates(t, true)[0] || t;
}

// 로블록스 아이디 확인 → { value } 또는 { bad: 'format' | 'notfound' }
// 여러 개를 적었으면 맨 앞 아이디부터 확인하고, 로블록스에 없는 아이디일 때만 다음 걸 봐요
async function checkRoblox(text, allowNone, inOrder = true) {
    const t = String(text || '').trim();
    if (allowNone && /^(x|없음|없어요|없습니다)$/i.test(t)) return { value: 'X' };
    const cands = robloxCandidates(t, inOrder).slice(0, 3);
    if (!cands.length) return { bad: 'format' };
    let apiDown = false;
    for (const c of cands) {
        const r = deps.lookupRoblox ? await deps.lookupRoblox(c).catch(() => null) : null;
        if (r && r.status === 'ok') return { value: r.name || c };
        if (!r || r.status === 'error') apiDown = true;
    }
    // 로블록스 서버 오류일 때만 형식이 맞는 아이디를 그대로 써요
    return apiDown ? { value: cands[0] } : { bad: 'notfound' };
}

// 숫자 덩어리 해석: "2,400" "1.5만" "1만 5천" "천" "오천" "이만오천"
const KO_DIGIT = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const UNIT = { 십: 10, 백: 100, 천: 1000, 만: 10000 };
const PART_RE = /(\d[\d,]*(?:\.\d+)?)\s*([십백천만])?|([일이삼사오육칠팔구])?([십백천만])/g;
function evalSegment(seg) {
    let total = 0, m;
    PART_RE.lastIndex = 0;
    while ((m = PART_RE.exec(seg))) {
        if (m[1] !== undefined) total += num(m[1]) * (m[2] ? UNIT[m[2]] : 1);
        else total += (m[3] ? KO_DIGIT[m[3]] : 1) * UNIT[m[4]];
    }
    return total;
}

// 문장에서 수량만 찾기 (예: "1000 로벅스입니다" → 1000, "로벅스 1만5천개 12000원" → 15000)
function parseCount(t) {
    const segRe = /(?:\d[\d,]*(?:\.\d+)?\s*[십백천만]?|[일이삼사오육칠팔구]?[십백천만])(?:\s*(?:\d[\d,]*(?:\.\d+)?\s*[십백천만]?|[일이삼사오육칠팔구]?[십백천만]))*/g;
    const cands = [];
    let m;
    while ((m = segRe.exec(t))) {
        const seg = m[0].trim();
        const after = t.slice(m.index + m[0].length);
        const before = t.slice(0, m.index);
        const hasDigit = /\d/.test(seg);
        // 한글 숫자만 있는 경우(예: "만약", "천천히") 잘못 읽지 않게: 뒤에 단위가 오거나 메시지 전체일 때만
        if (!hasDigit && !/^\s*(?:로벅스|robux|rbx|알|개|장|세트)/i.test(after) && seg !== t.trim()) continue;
        if (/^\s*원/.test(after)) continue; // 금액은 수량이 아님
        if (/[A-Za-z_]$/.test(before)) continue; // 닉네임 속 숫자 (예: abc123)
        const v = evalSegment(seg);
        if (v > 0) cands.push({ v, unit: /^\s*(?:로벅스|robux|rbx|알|개|장|세트)/i.test(after) });
    }
    if (!cands.length) return null;
    return (cands.find((c) => c.unit) || cands[0]).v;
}

const hasBlank = (d) => ['item', 'count', 'roblox'].some((k) => !d[k]);

// ---------- 티켓 대화에서 자동으로 채우기 ($가격 / $로벅스 / 금액) ----------
function scanStaffMessage(d, t) {
    let m, changed = false;
    const set = (k, v) => { if (v && d[k] !== v) { d[k] = v; changed = true; } };
    if ((m = t.match(/^\$가격\s+([\d.,]+)\s+([\d.,]+)/))) {
        const rate = num(m[1]), robux = num(m[2]);
        if (rate > 0 && robux > 0) {
            set('count', fmt(robux));
            set('price', `${fmt(Math.ceil((robux / rate) * 10000 / 100) * 100)}원`);
        }
    } else if ((m = t.match(/^\$로벅스\s+([\d.,]+)\s+([\d.,]+)/))) {
        const rate = num(m[1]), money = num(m[2]);
        if (rate > 0 && money > 0) {
            set('count', fmt(Math.floor((money / 10000) * rate)));
            set('price', `${fmt(money)}원`);
        }
    }
    return changed;
}

function scanPrice(d, t) {
    if (d.price || t.startsWith('$')) return false;
    let m;
    if ((m = t.match(/([\d.]+)\s*만\s*원/))) d.price = `${fmt(num(m[1]) * 10000)}원`;
    else if ((m = t.match(/(\d[\d,]{2,})\s*원/))) d.price = `${fmt(num(m[1]))}원`;
    else return false;
    return true;
}

async function onChatMessage(message) {
    if (!message.guild || message.author.bot) return;
    const p = activePanelOf(message.channel.id);
    if (!p) return;
    const { id, d } = p;
    const t = String(message.content || '').trim();
    const staff = message.member ? deps.canUse(message.member) : false;

    // 구매자를 못 찾았던 티켓: 처음 말한 (판매자가 아닌) 사람을 구매자로 저장
    if (!d.buyerId && !staff) {
        d.buyerId = message.author.id;
        await refreshPanel(message.channel, id, d);
        return;
    }

    if (staff && scanStaffMessage(d, t)) return refreshPanel(message.channel, id, d);
    if ((staff || message.author.id === d.buyerId) && scanPrice(d, t)) return refreshPanel(message.channel, id, d);
}

// ---------- 화면 (컴포넌트 V2) ----------
const mention = (id) => (id ? `<@${id}>` : '미지정');

function summaryLine(d) {
    const parts = [
        d.kind ? KIND_LABEL[d.kind] : '종류 미정',
        d.kind === 'robux' ? null : (d.item || '상품 미입력'),
        d.count ? (d.kind === 'robux' ? `${d.count} 로벅스` : `${d.count}개`) : '수량 미입력',
        d.price || '금액 미입력',
        d.roblox && d.roblox.toLowerCase() !== 'x' ? d.roblox : (d.roblox ? '로블록스 없음' : '로블록스 미입력')
    ].filter(Boolean);
    return `-# ${parts.join(' · ')}`;
}

// 티켓에 보이는 것: 버튼 하나만 (주문 내용은 판매자가 눌렀을 때만 보여요)
function panelPayload(d) {
    return {
        components: [{
            type: 17,
            accent_color: d.done ? DONE_COLOR : PANEL_COLOR,
            components: [{
                type: 9,
                components: [{ type: 10, content: d.done ? '**구매로그 전송 완료**\n-# 판매자 전용' : '**구매로그**\n-# 판매자 전용' }],
                accessory: { type: 2, style: 2, label: d.done ? '열기' : '구매로그 설정', custom_id: 'ttlog_edit' }
            }]
        }],
        allowedMentions: { parse: [] }
    };
}

// 지급완료된 뒤 판매자에게만 보이는 화면
function donePayload(panelId, d) {
    return {
        components: [{
            type: 17,
            accent_color: DONE_COLOR,
            components: [
                { type: 10, content: ['### 구매로그 전송 완료', `구매자 ${mention(d.buyerId)} · 판매자 ${mention(d.sellerId)}`, summaryLine(d), `-# ${d.code ? `구매 ID ${d.code} · ` : ''}처리 ${mention(d.by)}`].join('\n') },
                { type: 14, divider: true, spacing: 1 },
                { type: 1, components: [
                    { type: 2, style: 2, label: '구매로그 수정', custom_id: `ttlog_fix:${panelId}` },
                    { type: 2, style: 1, label: '추가 구매', custom_id: `ttlog_more:${panelId}` }
                ] }
            ]
        }],
        allowedMentions: { parse: [] }
    };
}

// [구매로그 설정] 눌렀을 때 판매자 본인에게만 보이는 화면: 확인 · 수정 · 지급완료를 여기서 다 해요
function editPayload(panelId, d) {
    const body = [
        '### 구매로그 설정',
        `**종류** ${d.kind ? KIND_LABEL[d.kind] : '미정'}`,
        `**상품** ${d.item || '미입력'}`,
        `**수량** ${d.count || '미입력'}`,
        `**금액** ${d.price || '미입력'}`,
        `**로블록스 아이디** ${d.roblox || '미입력'}${d.roblox && d.robloxBad ? ' (로블록스에 없는 아이디예요)' : ''}`,
        ...(d.diag && hasBlank(d) ? [`-# 티켓툴 양식을 못 읽었어요. 직접 적어 주세요. (${d.diag})`] : []),
        '-# 판매자 / 구매자는 아래 메뉴에서 이름을 검색해 고르면 바로 적용돼요.'
    ].join('\n');
    const sel = (cid, ph, id) => ({
        type: 1,
        components: [{
            type: 5, custom_id: `${cid}:${panelId}`, placeholder: ph, min_values: 1, max_values: 1,
            ...(id ? { default_values: [{ id, type: 'user' }] } : {})
        }]
    });
    return {
        components: [{
            type: 17,
            accent_color: PANEL_COLOR,
            components: [
                { type: 10, content: body },
                { type: 14, divider: true, spacing: 1 },
                { type: 10, content: '**판매자**' },
                sel('ttlog_seller', '판매자 선택', d.sellerId),
                { type: 10, content: '**구매자**' },
                sel('ttlog_buyer', '구매자 선택', d.buyerId),
                { type: 14, divider: true, spacing: 1 },
                { type: 1, components: [
                    { type: 2, style: 1, label: '내용 수정', custom_id: `ttlog_info:${panelId}` },
                    ...(d.kind === 'robux' ? [{ type: 2, style: 2, label: '패스 계산', custom_id: `ttlog_pass:${panelId}` }] : []),
                    { type: 2, style: 3, label: '지급완료', custom_id: `ttlog_done:${panelId}` }
                ] }
            ]
        }],
        allowedMentions: { parse: [] }
    };
}

function infoModal(panelId, d) {
    const input = (cid, label, value, placeholder, required = true) => {
        const t = new TextInputBuilder().setCustomId(cid).setLabel(label).setStyle(TextInputStyle.Short).setRequired(required).setMaxLength(200);
        if (placeholder) t.setPlaceholder(placeholder);
        if (value) t.setValue(String(value).slice(0, 200));
        return new ActionRowBuilder().addComponents(t);
    };
    return new ModalBuilder().setCustomId(`ttlog_modal:${panelId}`).setTitle('구매로그 정보 수정').addComponents(
        input('kind', '종류 (로벅스 / 인게임 / 기타)', d.kind ? KIND_LABEL[d.kind] : '', '로벅스'),
        input('item', '상품', d.item, '로벅스는 "로벅스"'),
        input('count', '수량 (로벅스는 로벅스 수량)', d.count, '1000'),
        input('price', '금액', d.price, '10000원'),
        input('roblox', '로블록스 아이디 (없으면 X)', d.roblox, 'X', false)
    );
}

// 지급완료 때 빈 칸만 묻는 창
function missingForDone(d) {
    return ['buyer', 'kind', 'item', 'count', 'price'].filter((k) => (k === 'buyer' ? !d.buyerId : !d[k]));
}
function doneModal(panelId, d, miss) {
    const keys = [...miss];
    if (!d.roblox && keys.length < 5) keys.push('roblox');
    const ph = { buyer: '123456789012345678', kind: '로벅스 / 인게임 / 기타', item: '상품 이름', count: d.kind === 'robux' ? '로벅스 수량' : '수량', price: '10000원', roblox: '없으면 비워두기 (디스코드 프로필로 전송)' };
    const modal = new ModalBuilder().setCustomId(`ttlog_donemodal:${panelId}`).setTitle('빈 칸만 채워주세요');
    for (const k of keys.slice(0, 5)) {
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId(k).setLabel(FIELD_NAME[k]).setStyle(TextInputStyle.Short)
                .setRequired(k !== 'roblox').setMaxLength(100).setPlaceholder(ph[k])
        ));
    }
    return modal;
}

// ---------- 패스 계산기 (로블록스 수수료 30%) ----------
const ROBLOX_FEE = 0.3;
const received = (price) => Math.floor(price * (1 - ROBLOX_FEE));
// 원하는 로벅스를 받으려면 패스 가격을 얼마로 해야 하는지
function priceFor(want) {
    let p = Math.ceil(want / (1 - ROBLOX_FEE));
    while (received(p) < want) p++;
    while (p > 1 && received(p - 1) >= want) p--;
    return p;
}

function passPayload(panelId, { want = null, price = null } = {}) {
    let body;
    if (price) {
        const get = received(price);
        body = [
            '### 패스 계산',
            `**패스 가격** ${fmt(price)} 로벅스`,
            `**로블록스 수수료 (30%)** ${fmt(price - get)} 로벅스`,
            `**실제로 받는 로벅스** ${fmt(get)} 로벅스`
        ];
    } else if (want) {
        const p = priceFor(want);
        body = [
            '### 패스 계산',
            `**받을 로벅스** ${fmt(want)} 로벅스`,
            `**패스 가격** ${fmt(p)} 로벅스`,
            `**로블록스 수수료 (30%)** ${fmt(p - received(p))} 로벅스`,
            `**실제로 받는 로벅스** ${fmt(received(p))} 로벅스`,
            `-# 패스 가격을 **${fmt(p)}** 로 설정하면 ${fmt(want)} 로벅스를 받아요.`
        ];
    } else {
        body = ['### 패스 계산', '아직 수량이 없어요. 아래 버튼으로 직접 계산해 보세요.'];
    }
    const quick = [1000, 5000, 10000].map((w) => `${fmt(w)} → ${fmt(priceFor(w))}`).join(' · ');
    body.push(`-# 로블록스가 패스 판매 금액의 30%를 수수료로 가져가요. 자주 쓰는 수량: ${quick}`);
    return {
        components: [{
            type: 17,
            accent_color: PANEL_COLOR,
            components: [
                { type: 10, content: body.join('\n') },
                { type: 14, divider: true, spacing: 1 },
                { type: 1, components: [{ type: 2, style: 2, label: '다른 수량 계산', custom_id: `ttlog_passin:${panelId}` }] }
            ]
        }],
        allowedMentions: { parse: [] }
    };
}

function passModal(panelId) {
    const row = (cid, label, ph) => new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId(cid).setLabel(label).setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(20).setPlaceholder(ph)
    );
    return new ModalBuilder().setCustomId(`ttlog_passmodal:${panelId}`).setTitle('패스 계산').addComponents(
        row('want', '받고 싶은 로벅스 (패스 가격을 알려줘요)', '1000'),
        row('price', '또는 패스 가격 (받는 로벅스를 알려줘요)', '1429')
    );
}

// ---------- 패널 생성 / 갱신 ----------
async function sendPanel(channel, d) {
    const msg = await channel.send({ flags: FLAG_V2, ...panelPayload(d) });
    savePanel(msg.id, d);
    return msg;
}

async function refreshPanel(channel, panelId, d) {
    savePanel(panelId, d);
    const msg = await channel.messages.fetch(panelId).catch(() => null);
    if (msg) await msg.edit(panelPayload(d)).catch((e) => console.error('[티켓] 패널 수정 실패:', e.message));
}

function shouldSkip(channel) {
    const text = `${channel.name || ''} ${(channel.parent && channel.parent.name) || ''}`.toLowerCase();
    return SKIP_KEYWORDS.some((k) => text.includes(k.toLowerCase()));
}

async function setupTicket(channel) {
    if (!channel || !channel.guild || handled.has(channel.id)) return;
    if (!channel.createdTimestamp || Date.now() - channel.createdTimestamp > PANEL_WINDOW_MS) return;
    if (shouldSkip(channel)) return;
    handled.add(channel.id);
    settingUp.add(channel.id);

    await new Promise((r) => setTimeout(r, COLLECT_DELAY_MS));
    try {
        // 재시작 직후 등으로 이미 패널이 있으면 다시 만들지 않기
        if (Object.values(allPanels()).some((p) => p.channelId === channel.id)) return;
        let d = await gatherFromChannel(channel);
        // 티켓툴이 느려서 양식이 아직 안 떴으면 조금 더 기다려요
        for (let i = 0; i < FORM_RETRY && !d.formRead; i++) {
            await new Promise((r) => setTimeout(r, FORM_RETRY_MS));
            d = await gatherFromChannel(channel);
        }
        await sendPanel(channel, d);
        // 구매자를 못 찾았으면 처음 채팅한 사람을 구매자로 저장해요 (onChatMessage)
    } catch (e) {
        handled.delete(channel.id);
        console.error('[티켓] 구매로그 패널 생성 실패:', e.message);
    } finally {
        settingUp.delete(channel.id);
    }
}

// 이미 만든 패널의 빈 칸을 양식에서 다시 읽어 채우기. 채운 게 있으면 true
async function fillFromForm(channel) {
    const cur = activePanelOf(channel.id);
    if (!cur || cur.d.extra) return false; // [추가 구매] 는 처음 양식과 다른 주문이라 안 채워요
    const f = await gatherFromChannel(channel);
    const p = activePanelOf(channel.id); // 읽는 동안 바뀌었을 수 있어서 다시 가져와요
    if (!p) return false;
    const { id, d } = p;
    if (!f.formRead) {
        d.diag = f.diag;
        savePanel(id, d);
        return false;
    }
    let changed = !d.formRead;
    d.formRead = true;
    d.diag = null;
    for (const k of ['item', 'count', 'price', 'roblox']) if (!d[k] && f[k] && !(k === 'item' && d.kind === 'robux')) { d[k] = f[k]; if (k === 'roblox') d.robloxBad = f.robloxBad; changed = true; }
    if (!changed) return false;
    await refreshPanel(channel, id, d);
    return true;
}

// 티켓툴 메시지가 늦게 오거나 나중에 수정됐을 때 (2초 모았다가 한 번만 읽어요)
function onFormMessage(message) {
    const ch = message.channel;
    if (!message.guild || !ch || !ch.createdTimestamp || Date.now() - ch.createdTimestamp > LATE_FORM_MS) return;
    if (!handled.has(ch.id) || !isFormSource(message)) return;
    clearTimeout(lateTimers.get(ch.id));
    const run = () => {
        if (settingUp.has(ch.id)) return void lateTimers.set(ch.id, setTimeout(run, 2000));
        lateTimers.delete(ch.id);
        fillFromForm(ch).catch((e) => console.error('[티켓] 양식 다시 읽기 실패:', e.message));
    };
    lateTimers.set(ch.id, setTimeout(run, 2000));
}

// ---------- 이미 열려 있던 티켓에 패널 보내기 (/티켓패널복구) ----------
// 봇이 꺼져 있거나 고장 났을 때 열린 티켓 중, 아직 패널이 없는 티켓에만 보내요.
// 건너뛰는 티켓: 이미 패널이 있음 / 이미 /지급완료 처리됨 / 닫힌·문의 티켓
const hasPanelMessage = (msgs, botId) => msgs.some((m) => m.author.id === botId &&
    JSON.stringify((m.components || []).map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c))).includes('ttlog_'));
const hasDoneMessage = (msgs, botId) => msgs.some((m) => m.author.id === botId &&
    m.embeds.some((e) => String(e.description || '').includes('정상적으로 지급')));

async function recoverPanels(guild) {
    const result = { sent: [], filled: [], hasPanel: 0, done: 0, failed: 0 };
    const botId = guild.client.user.id;
    const stored = new Set(Object.values(allPanels()).map((p) => p.channelId));
    const candidates = [...guild.channels.cache.values()].filter((ch) =>
        ch.type === ChannelType.GuildText && !shouldSkip(ch) &&
        (TICKET_NAME_RE.test(ch.name) || (ch.parent && detectKind(ch.parent.name))));

    for (const ch of candidates) {
        if (stored.has(ch.id) || handled.has(ch.id)) {
            result.hasPanel++;
            // 패널은 있는데 빈 칸이 있으면 양식을 다시 읽어서 조용히 채워요
            const p = activePanelOf(ch.id);
            if (p && hasBlank(p.d) && await fillFromForm(ch).catch(() => false)) result.filled.push(ch.id);
            continue;
        }
        const msgs = [...(await ch.messages.fetch({ limit: 50 }).catch(() => new Map())).values()];
        // 이름에 ticket 이 없는 채널은 티켓툴이 연 티켓일 때만 (카테고리 안의 안내 채널 등 제외)
        if (!TICKET_NAME_RE.test(ch.name) && !msgs.some((m) => TICKET_TOOL_BOT_IDS.includes(m.author.id))) continue;
        if (hasPanelMessage(msgs, botId)) { result.hasPanel++; continue; }
        if (hasDoneMessage(msgs, botId)) { result.done++; continue; }

        handled.add(ch.id);
        try {
            const d = await gatherFromChannel(ch);
            await sendPanel(ch, d);
            result.sent.push(ch.id);
        } catch (e) {
            handled.delete(ch.id);
            result.failed++;
            console.error(`[티켓] 패널 복구 실패 (${ch.name}):`, e.message);
        }
        await new Promise((r) => setTimeout(r, 1500)); // 디스코드 요청 제한 피하기
    }
    console.log(`[티켓] 패널 복구: 보냄 ${result.sent.length} / 이미 있음 ${result.hasPanel} / 지급완료됨 ${result.done} / 실패 ${result.failed}`);
    return result;
}

// ---------- 지급완료 ----------
async function finishPurchase(interaction, channel, panelId, d) {
    busy.add(panelId);
    try {
        const client = interaction.client;
        const buyer = await client.users.fetch(d.buyerId);
        const seller = d.sellerId ? await client.users.fetch(d.sellerId) : interaction.user;

        const res = await deps.completePurchase({
            guild: interaction.guild,
            channel,
            buyer,
            kind: d.kind,
            item: d.item,
            count: d.count,
            price: d.price,
            robloxInput: d.roblox || 'X',
            seller,
            fallbackDiscord: true // 로블록스 아이디가 맞지 않으면 디스코드 프로필로
        });
        if (!res.ok) {
            savePanel(panelId, d);
            await interaction.editReply({ content: res.error });
            return;
        }

        Object.assign(d, {
            done: true,
            sellerId: d.sellerId || seller.id,
            by: interaction.user.id,
            code: res.purchaseId ? deps.purchaseCode(res.purchaseId) : null
        });
        await refreshPanel(channel, panelId, d);
        for (const w of res.warns) interaction.followUp(eph(w)).catch(() => {});
        await interaction.editReply({ content: '지급완료 처리가 완료되었습니다.' }).catch(() => {});
    } catch (e) {
        console.error('[티켓] 지급완료 처리 실패:', e);
        await interaction.editReply({ content: '처리 중 오류가 났어요. 잠시 후 다시 시도하거나 /지급완료 명령어를 사용해 주세요.' }).catch(() => {});
    } finally {
        busy.delete(panelId);
    }
}

// ---------- 버튼 / 선택 / 양식 처리 ----------
const eph = (content) => ({ content, ephemeral: true });

async function handleInteraction(interaction) {
    const cid = interaction.customId || '';
    if (!cid.startsWith('ttlog_')) return false;
    const [action, ref, extra] = cid.split(':');
    const staff = deps.canUse(interaction.member);

    const panelId = ref || (interaction.message && interaction.message.id);
    const d = getPanel(panelId);

    // 예전 질문 메시지에 남아 있는 버튼 (이제 구매자에게 묻지 않아요)
    if (action === 'ttlog_kind' || action === 'ttlog_ans') {
        await interaction.reply(eph('이제 입력하지 않아도 돼요. 판매자가 확인 후 진행해 드릴게요.')).catch(() => {});
        return true;
    }

    if (!staff) {
        await interaction.reply(eph('판매자만 볼 수 있어요. 판매자가 확인 후 진행해 드릴게요.')).catch(() => {});
        return true;
    }

    // 패스 계산 (나만 보이게)
    if (action === 'ttlog_pass') {
        const want = d && d.count ? Math.round(num(d.count)) : null;
        await interaction.reply({ flags: FLAG_V2 | FLAG_EPHEMERAL, ...passPayload(panelId, { want: want > 0 ? want : null }) });
        return true;
    }
    if (action === 'ttlog_passin') {
        await interaction.showModal(passModal(panelId));
        return true;
    }
    if (action === 'ttlog_passmodal' && interaction.isModalSubmit()) {
        const read = (k) => { const v = parseCount(interaction.fields.getTextInputValue(k) || ''); return v > 0 ? Math.round(v) : null; };
        const want = read('want'), price = read('price');
        const payload = passPayload(panelId, price && !want ? { price } : { want });
        if (interaction.message && interaction.message.flags && interaction.message.flags.has(FLAG_EPHEMERAL)) await interaction.update(payload);
        else await interaction.reply({ flags: FLAG_V2 | FLAG_EPHEMERAL, ...payload });
        return true;
    }

    if (!d) {
        await interaction.reply(eph('패널 정보를 찾을 수 없어요. 예전 버전 패널이면 /지급완료 명령어를 사용해 주세요.')).catch(() => {});
        return true;
    }
    const channel = interaction.channel;

    // 추가 구매 (같은 티켓에서 또 구매) → 새 버튼 (구매자 · 판매자 · 로블록스 아이디는 그대로)
    if (action === 'ttlog_more') {
        await interaction.deferUpdate();
        const nd = {
            channelId: channel.id, buyerId: d.buyerId, sellerId: d.sellerId,
            kind: d.kindFixed ? d.kind : '', kindFixed: !!d.kindFixed,
            item: d.kindFixed && d.kind === 'robux' ? '로벅스' : '', count: '', price: '', roblox: d.roblox, extra: true
        };
        await sendPanel(channel, nd);
        return true;
    }

    // 구매로그 수정 (지급완료된 패널) → /구매로그수정 과 같은 화면
    if (action === 'ttlog_fix') {
        if (!d.code) {
            await interaction.reply(eph('구매 ID가 없어서 열 수 없어요. /구매로그수정 유저:(구매자) 로 찾아주세요.'));
            return true;
        }
        await deps.openPurchaseEditor(interaction, d.code);
        return true;
    }

    // 구매로그 설정 → 나만 보이는 화면
    if (action === 'ttlog_edit') {
        if (!d.done && !d.extra && hasBlank(d)) {
            // 빈 칸이 있으면 누르는 순간 양식을 다시 읽어서 채워요
            await interaction.deferReply({ flags: FLAG_EPHEMERAL });
            await fillFromForm(channel).catch((e) => console.error('[티켓] 양식 다시 읽기 실패:', e.message));
            await interaction.editReply({ flags: FLAG_V2, ...editPayload(panelId, getPanel(panelId) || d) });
            return true;
        }
        await interaction.reply({ flags: FLAG_V2 | FLAG_EPHEMERAL, ...(d.done ? donePayload(panelId, d) : editPayload(panelId, d)) });
        return true;
    }

    if (d.done) {
        await interaction.reply(eph('이미 지급완료 처리된 패널이에요. 추가 구매는 [열기] → [추가 구매] 를 눌러주세요.')).catch(() => {});
        return true;
    }

    // 판매자 / 구매자 선택 → 바로 적용
    if (interaction.isUserSelectMenu()) {
        const u = interaction.users.first();
        if (!u || u.bot) {
            await interaction.reply(eph('봇은 선택할 수 없어요.'));
            return true;
        }
        if (action === 'ttlog_seller') d.sellerId = u.id;
        if (action === 'ttlog_buyer') d.buyerId = u.id;
        await interaction.update(editPayload(panelId, d));
        await refreshPanel(channel, panelId, d);
        return true;
    }

    // 상품 · 수량 · 금액 수정
    if (action === 'ttlog_info') {
        await interaction.showModal(infoModal(panelId, d));
        return true;
    }
    if (action === 'ttlog_modal' && interaction.isModalSubmit()) {
        const v = (k) => interaction.fields.getTextInputValue(k).trim();
        d.kind = parseKindInput(v('kind')) || d.kind;
        d.item = v('item');
        d.count = v('count');
        d.price = v('price');
        const nick = firstNick(v('roblox'));
        if (nick !== d.roblox) d.robloxBad = false;
        d.roblox = nick;
        if (interaction.message) await interaction.update(editPayload(panelId, d));
        else await interaction.deferUpdate();
        await refreshPanel(channel, panelId, d);
        return true;
    }

    // 지급완료 → 빈 칸이 있으면 빈 칸만 묻는 창
    if (action === 'ttlog_done') {
        if (busy.has(panelId)) {
            await interaction.reply(eph('지금 처리 중이에요. 잠시만 기다려 주세요.'));
            return true;
        }
        const miss = missingForDone(d);
        if (miss.length) {
            await interaction.showModal(doneModal(panelId, d, miss));
            return true;
        }
        await interaction.reply(eph('지급완료를 처리 중입니다.'));
        await finishPurchase(interaction, channel, panelId, d);
        return true;
    }
    if (action === 'ttlog_donemodal' && interaction.isModalSubmit()) {
        for (const k of ['buyer', 'kind', 'item', 'count', 'price', 'roblox']) {
            let v = null;
            try { v = interaction.fields.getTextInputValue(k).trim(); } catch (e) {}
            if (!v) continue;
            if (k === 'kind') d.kind = parseKindInput(v);
            else if (k === 'buyer') d.buyerId = (v.match(/\d{15,25}/) || [])[0] || d.buyerId;
            else d[k] = k === 'roblox' ? firstNick(v) : v;
        }
        if (d.kind === 'robux' && !d.item) d.item = '로벅스';
        const miss = missingForDone(d);
        if (miss.length) {
            savePanel(panelId, d);
            await interaction.reply(eph(`아직 비어 있어요: **${miss.map((k) => FIELD_NAME[k]).join(', ')}**`));
            return true;
        }
        if (busy.has(panelId)) {
            await interaction.reply(eph('지금 처리 중이에요. 잠시만 기다려 주세요.'));
            return true;
        }
        await interaction.reply(eph('지급완료를 처리 중입니다.'));
        await finishPurchase(interaction, channel, panelId, d);
        return true;
    }

    // 예전 버전 패널의 버튼 (구매로그 확인 / 구매 정보 입력 등)
    await interaction.reply(eph('예전 버전 버튼이에요. [구매로그 설정] 을 사용해 주세요.')).catch(() => {});
    return true;
}

function init(client, d) {
    deps = d;
    // 이름에 ticket / 티켓 이 들어간 채널이 만들어지면 패널 생성
    client.on('channelCreate', (channel) => {
        if (channel.type === ChannelType.GuildText && TICKET_NAME_RE.test(channel.name)) {
            setupTicket(channel).catch((e) => console.error('[티켓] 오류:', e.message));
        }
    });
    client.on('messageCreate', (message) => {
        // 티켓 이름이 ticket 이 아니어도(예: "라프-0012") 티켓툴이 연 티켓이면 패널 생성
        if (message.author && TICKET_TOOL_BOT_IDS.includes(message.author.id)) {
            setupTicket(message.channel).catch((e) => console.error('[티켓] 오류:', e.message));
            onFormMessage(message);
        } else if (message.author && message.author.bot) {
            onFormMessage(message);
        } else {
            onChatMessage(message).catch((e) => console.error('[티켓] 대화 읽기 오류:', e.message));
        }
    });
    client.on('messageUpdate', (_, message) => { if (message.author && message.author.bot) onFormMessage(message); });
    client.on('channelDelete', (ch) => handled.delete(ch.id));
}

module.exports = { firstNick, init, handleInteraction, isTicketToolChannel, recoverPanels };
