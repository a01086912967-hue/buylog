// ==================== 티켓 구매로그 설정 패널 + 자동 질문 ====================
// 1) 이름에 ticket / 티켓 이 들어간 채널이 열리면(티켓툴 포함) "구매로그 설정" 패널(컴포넌트 V2)을 띄워요.
// 2) 이어서 봇이 구매자를 멘션하며 질문을 하나씩 해요 (로블록스 아이디, 수량, 상품 이름 등).
//    구매자가 채팅으로 답하면 패널에 자동 저장돼요. 티켓툴 양식에 이미 적은 항목은 묻지 않아요.
// 3) 판매자가 티켓에서 $가격 / $로벅스 를 쓰면 수량·금액이 자동으로 채워져요.
// 4) [정보 수정] : 판매자/구매자는 선택 메뉴로 바로 변경, 상품·수량·금액은 버튼으로 수정
//    [지급완료]  : /지급완료 명령어와 똑같이 구매로그 전송 (빈 칸이 있으면 빈 칸만 묻는 창이 떠요)
//    [추가 구매] : 같은 티켓에서 또 구매할 때 새 패널 생성 + 구매 종류·질문 다시 (구매자·판매자·로블록스 아이디 유지)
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
    return out.filter(Boolean);
}

const clean = (v) => String(v || '')
    .replace(/```(?:[a-z]+\n)?/gi, '')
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
            const codeRe = /(?:^|\n)([^\n`]+?)\s*\n\s*```(?:[a-z]+\n)?([\s\S]*?)```/gi;
            while ((r = codeRe.exec(t))) push(r[1], r[2]);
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

async function gatherFromChannel(channel) {
    const msgs = [...(await channel.messages.fetch({ limit: 25 })).values()]
        .filter((m) => m.author && TICKET_TOOL_BOT_IDS.includes(m.author.id))
        .sort((a, b) => a.createdTimestamp - b.createdTimestamp);

    const d = { channelId: channel.id, buyerId: null, sellerId: null, kind: null, item: '', count: '', price: '', roblox: '' };

    for (const [q, a] of extractQA(msgs)) {
        const key = matchKey(q);
        if (!key) continue;
        if (key === 'kind') { if (!d.kind) d.kind = parseKindInput(a); }
        else if (!d[key]) d[key] = a.slice(0, 200);
    }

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
    // 예: "라프" 카테고리에 열린 티켓 → 판매자 라프 (잘못 잡히면 [정보 수정]에서 바꾸면 돼요)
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
    if (d.kind === 'robux' && !d.item) d.item = '로벅스';

    console.log(`[티켓] ${channel.name} 정보 읽기 → ${JSON.stringify(d)}`);
    return d;
}

// ---------- 입력값 해석 ----------
// 로블록스 아이디 규칙: 3~20자, 영어/숫자/_ , _ 는 한 번만 + 처음/끝 불가
const RBX_RE = /^(?=.{3,20}$)[A-Za-z0-9]+(?:_[A-Za-z0-9]+)?$/;
const RBX_STOP = new Set(['roblox', 'id', 'nick', 'nickname', 'name', 'username', 'display', 'robux', 'rbx', 'ingame',
    'hello', 'hey', 'hii', 'thanks', 'thank', 'thx', 'okay', 'yes', 'yeah', 'nope', 'lol', 'please', 'plz', 'wait', 'sorry']);

// 문장 속에서 로블록스 아이디 후보 찾기 (예: "제 닉은 Builderman입니다" → Builderman)
function robloxCandidates(t) {
    const out = [];
    for (const raw of String(t).match(/[A-Za-z0-9_]{3,20}/g) || []) {
        const c = raw.replace(/^_+|_+$/g, '');
        if (!RBX_RE.test(c) || RBX_STOP.has(c.toLowerCase()) || out.includes(c)) continue;
        out.push(c);
    }
    // 글자가 들어간 것 먼저, 숫자만 있는 건 나중에
    return out.sort((a, b) => (/^\d+$/.test(a) ? 1 : 0) - (/^\d+$/.test(b) ? 1 : 0));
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

// ---------- 자동 질문 ----------
// 티켓 종류별로 구매자에게 물어볼 항목 (순서대로)
function questionKeys(d) {
    if (d.kind === 'robux') return ['roblox', 'count'];
    return ['item', 'count', 'roblox'];
}
const nextQuestion = (d) => questionKeys(d).find((k) => !d[k]) || null;

function questionText(d, key, retry) {
    if (retry === 'format') return '로블록스 아이디는 영어 · 숫자 · _ 로만 되어 있어요. 로블록스 프로필의 @ 뒤 아이디를 입력해 주세요.' + (d.kind === 'etc' ? ' (없으면 X)' : '');
    if (retry === 'notfound') return '로블록스에 없는 아이디예요. 철자를 확인하고 다시 입력해 주세요.' + (d.kind === 'etc' ? ' (없으면 X)' : '');
    if (retry === 'count') return '수량을 숫자로 입력해 주세요. (예: 1000)';
    if (key === 'roblox') return d.kind === 'etc'
        ? '로블록스 아이디를 입력해 주세요. (없으면 X)'
        : '로블록스 아이디를 입력해 주세요. (디스플레이 이름 말고 @ 뒤 아이디)';
    if (key === 'count') return d.kind === 'robux' ? '구매하실 로벅스 수량을 입력해 주세요. (예: 1000)' : '구매하실 수량을 입력해 주세요.';
    if (key === 'item') return d.kind === 'ingame'
        ? '구매하실 게임과 상품 이름을 입력해 주세요. (예: 블록스 피스 - 레오파드)'
        : '구매하실 상품 이름을 입력해 주세요.';
    return '';
}

const v2Text = (content, color = PANEL_COLOR) => ({
    flags: FLAG_V2,
    components: [{ type: 17, accent_color: color, components: [{ type: 10, content }] }]
});

async function sendQuestion(channel, d, key, retry = null, intro = false) {
    d.asking = key;
    await channel.send({
        ...v2Text(`${intro ? '### 구매하기 전 몇 가지만 여쭤볼게요\n' : ''}<@${d.buyerId}> ${questionText(d, key, retry)}`),
        allowedMentions: { users: [d.buyerId] }
    });
}

// 다음 질문 보내기. 다 끝났으면 완료 안내. (d 를 바꾸므로 호출한 쪽에서 저장)
async function askNext(channel, d, intro = false) {
    const key = nextQuestion(d);
    if (key) return sendQuestion(channel, d, key, null, intro);
    d.asking = null;
    d.asked = true;
    await channel.send({
        ...v2Text(`<@${d.buyerId}> 입력이 완료되었어요. 판매자가 확인 후 진행해 드릴게요.`, DONE_COLOR),
        allowedMentions: { users: [d.buyerId] }
    });
}

// 질문 전에 구매 종류 고르기 (로벅스 티켓을 인게임으로 여는 실수 방지)
const KIND_PICK = [
    { kind: 'robux', label: '로벅스', desc: '로벅스를 구매할 때' },
    // 인게임 지급은 버튼에서 뺐어요 (인게임 티켓은 판매자가 [정보 수정]에서 종류를 바꿔주세요)
    { kind: 'etc', label: '기타 상품 지급', desc: '로벅스 외 다른 상품을 구매할 때' }
];
function kindPickPayload(panelId, d) {
    return {
        flags: FLAG_V2,
        components: [{
            type: 17,
            accent_color: PANEL_COLOR,
            components: [
                { type: 10, content: `### 구매 종류를 선택해 주세요\n<@${d.buyerId}> 맞는 종류를 골라야 구매로그가 정확하게 기록돼요.` },
                { type: 14, divider: true, spacing: 1 },
                { type: 10, content: KIND_PICK.map((k) => `**${k.label}**\n-# ${k.desc}`).join('\n') },
                { type: 14, divider: true, spacing: 1 },
                { type: 1, components: KIND_PICK.map((k, i) => ({ type: 2, style: i === 0 ? 1 : 2, label: k.label, custom_id: `ttlog_kind:${panelId}:${k.kind}` })) }
            ]
        }],
        allowedMentions: { users: [d.buyerId] }
    };
}
// 고른 뒤에는 한 줄로 깔끔하게
const kindPickedPayload = (kind) => ({
    components: [{ type: 17, accent_color: PANEL_COLOR, components: [{ type: 10, content: `**구매 종류** ${(KIND_PICK.find((k) => k.kind === kind) || { label: "선택 완료" }).label}` }] }],
    allowedMentions: { parse: [] }
});

async function startQuestions(channel, panelId, d) {
    d.asked = false;
    // 카테고리로 종류가 정해진 티켓은 종류 선택 없이 바로 질문
    if (d.kindFixed && d.kind) {
        d.asking = null;
        await askNext(channel, d, true);
        savePanel(panelId, d);
        return;
    }
    d.asking = 'pick';
    await channel.send(kindPickPayload(panelId, d));
    savePanel(panelId, d);
}

async function retryQuestion(channel, panelId, d, key, why) {
    await sendQuestion(channel, d, key, why);
    savePanel(panelId, d);
    return true;
}

// ---------- 답이 아닌 잡담 거르기 ----------
// 구매자가 "안녕하세요", "잠시만요", 멘션, 질문 등을 치면 답으로 안 받고 조용히 넘어가요 (봇이 다시 묻지 않아요)
const GREET_TOKEN = /^(안녕\S*|안뇽\S*|하이\S*|ㅎㅇ|헬로\S*|hello|hi|hey|네+|넵|넹|예|ㅇㅇ|ㅇㅋ|오케이|ok|okay|감사\S*|ㄱㅅ|고마\S*|잠시만?\S*|잠깐\S*|기다\S*|대기\S*|수고\S*|ㅂㅂ|바이|ㅋ+|ㅎ+|[ㅠㅜ]+|[.!~,?]+)$/i;
const CHATTER = /안녕|안뇽|하이|ㅎㅇ|잠시|잠깐|기다|대기|감사|고마|문의|궁금|언제|얼마|어떻게|가능|되나요|있나요|하나요|인가요|맞나요|왔어요|왔습니다|하러|하려|할게요|싶어요|주세요|해주|부탁|ㅋㅋ|ㅎㅎ/;
function isMentionOrLink(t) {
    return /<@[!&]?\d+>|<#\d+>|@everyone|@here|https?:\/\//i.test(t);
}
function isGreetingOnly(t) {
    const tokens = t.split(/\s+/).filter(Boolean);
    return tokens.length > 0 && tokens.every((w) => GREET_TOKEN.test(w));
}
const isQuestion = (t) => /[?？]\s*$/.test(t);
const stripMentions = (t) => t.replace(/<@[!&]?\d+>|<#\d+>|https?:\/\/\S+/gi, ' ');

// 구매자의 답변 처리
// 반환: 'ok' (입력됨) | 'ignored' (잡담이라 무시) | 'retry' (한 번 다시 물어봄) | 'invalid' (관리자 입력이 틀림)
// admin: 관리자 .inp 입력이면 true → 잡담 거르기 없이 바로 확인하고, 틀려도 구매자를 다시 부르지 않아요
async function handleAnswer(message, panelId, d, text = null, admin = false) {
    const key = d.asking;
    const raw = String(text ?? message.content).trim().slice(0, 200);
    if (!key || key === 'pick' || !raw) return 'ignored';
    d.retried = d.retried || {};

    // 구매자 메시지: 멘션·링크·인사만 있는 말은 무시
    if (!admin && (isMentionOrLink(raw) && !stripMentions(raw).trim() || isGreetingOnly(raw))) return 'ignored';
    const t = admin ? raw : stripMentions(raw).trim();

    if (key === 'count') {
        // 숫자가 없거나 질문이면 무시 (예: "안녕하세요", "얼마에요?")
        if (!admin && isQuestion(t)) return 'ignored';
        const v = parseCount(t);
        if (!v) return admin ? 'invalid' : 'ignored';
        d.count = fmt(v);
    } else if (key === 'roblox') {
        if (/^(x|없음|없어요|없습니다)$/i.test(t) && (admin || d.kind === 'etc')) {
            d.roblox = 'X';
        } else {
            // 영어/숫자 아이디가 없는 말(한국어 문장 등)은 무시
            const cands = robloxCandidates(t).slice(0, 3);
            if (!cands.length) return admin ? 'invalid' : 'ignored';
            let found = null, apiDown = false;
            for (const c of cands) {
                const r = deps.lookupRoblox ? await deps.lookupRoblox(c).catch(() => null) : null;
                if (r && r.status === 'ok') { found = r.name || c; break; }
                if (!r || r.status === 'error') apiDown = true;
            }
            // 로블록스 서버 오류일 때만 형식이 맞는 아이디를 그대로 저장
            if (!found && apiDown) found = cands[0];
            if (!found) {
                if (admin) return 'invalid';
                // 없는 아이디는 질문마다 딱 한 번만 다시 물어봐요 (그 뒤로는 조용히 무시)
                if (d.retried.roblox) return 'ignored';
                d.retried.roblox = true;
                await retryQuestion(message.channel, panelId, d, key, 'notfound');
                return 'retry';
            }
            d.roblox = found;
        }
    } else if (key === 'item') {
        // 상품 이름: 질문·인사·부탁 같은 말은 무시
        if (!admin && (isQuestion(t) || CHATTER.test(t) || t.length < 2)) return 'ignored';
        d.item = t;
    }

    await askNext(message.channel, d);
    await refreshPanel(message.channel, panelId, d);
    return 'ok';
}

// ---------- 관리자 대신 입력 (.inp) ----------
const noteReply = (message, content) =>
    message.reply({ ...v2Text(content), allowedMentions: { parse: [] } }).catch(() => {});

async function adminInput(message, panelId, d, text) {
    if (!text) return noteReply(message, '`.inp (입력할 내용)` 처럼 써주세요. 예: `.inp Builderman`');
    if (!d.buyerId) return noteReply(message, '아직 구매자가 없어요. [정보 수정]에서 구매자를 먼저 골라주세요.');

    // 종류 선택 중이면: .inp 로벅스 / .inp 기타
    if (d.asking === 'pick') {
        const k = detectKind(text);
        if (!k) return noteReply(message, '종류는 `.inp 로벅스` / `.inp 인게임` / `.inp 기타` 로 입력해 주세요.');
        d.kind = k;
        if (k === 'robux') d.item = '로벅스';
        else if (d.item === '로벅스') d.item = '';
        d.asking = null;
        await message.react('✅').catch(() => {});
        await message.channel.send({ ...kindPickedPayload(k), flags: FLAG_V2 });
        await askNext(message.channel, d);
        await refreshPanel(message.channel, panelId, d);
        return;
    }

    if (!d.asking) return noteReply(message, '지금 받을 질문이 없어요. 내용을 고치려면 패널의 [정보 수정]을 써주세요.');

    const res = await handleAnswer(message, panelId, d, text, true);
    if (res === 'ok') return message.react('✅').catch(() => {});
    // 틀리면 관리자에게만 알려줘요 (구매자는 다시 부르지 않음)
    const why = {
        roblox: '로블록스에 없는 아이디예요. 철자를 확인해 주세요. (없으면 `.inp X`)',
        count: '수량을 숫자로 입력해 주세요. 예: `.inp 1000`'
    }[d.asking] || '입력하지 못했어요.';
    return noteReply(message, why);
}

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

    // 구매자를 못 찾았던 티켓: 처음 말한 (판매자가 아닌) 사람을 구매자로 잡고 질문 시작
    if (!d.buyerId && !staff) {
        d.buyerId = message.author.id;
        await refreshPanel(message.channel, id, d);
        await startQuestions(message.channel, id, d);
        return;
    }

    // 관리자 대신 입력: .inp (답) → 구매자가 답한 것처럼 지금 질문에 입력돼요
    const inp = t.match(/^\.inp(?:\s+([\s\S]*))?$/i);
    if (inp && deps.isAdmin(message.member)) {
        await adminInput(message, id, d, (inp[1] || '').trim());
        return;
    }

    if (message.author.id === d.buyerId && d.asking) {
        const res = await handleAnswer(message, id, d);
        if (res !== 'ignored') return;
        // 답이 아닌 말이어도 금액("12,000원 입금했어요")은 읽어요
    }
    if (staff && scanStaffMessage(d, t)) return refreshPanel(message.channel, id, d);
    if ((staff || message.author.id === d.buyerId) && scanPrice(d, t)) return refreshPanel(message.channel, id, d);
}

// ---------- 화면 (컴포넌트 V2) ----------
const mention = (id) => (id ? `<@${id}>` : '미지정');

async function avatarUrl(client, userId) {
    try {
        const u = await client.users.fetch(userId);
        return u.displayAvatarURL({ extension: 'png', size: 256 });
    } catch (e) {
        return null;
    }
}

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

async function panelPayload(client, d) {
    const done = !!d.done;
    const lines = done
        ? ['### 구매로그 전송 완료', `구매자 ${mention(d.buyerId)} · 판매자 ${mention(d.sellerId)}`, summaryLine(d),
            `-# ${d.code ? `구매 ID ${d.code} · ` : ''}처리 ${mention(d.by)}`]
        : ['### 구매로그 설정', `구매자 ${mention(d.buyerId)} · 판매자 ${mention(d.sellerId)}`, summaryLine(d)];
    const text = { type: 10, content: lines.join('\n') };
    const avatar = d.buyerId ? await avatarUrl(client, d.buyerId) : null;
    const head = avatar ? { type: 9, components: [text], accessory: { type: 11, media: { url: avatar } } } : text;

    const buttons = done
        ? [
            { type: 2, style: 2, label: '구매로그 수정', custom_id: 'ttlog_fix' },
            { type: 2, style: 1, label: '추가 구매', custom_id: 'ttlog_more' }
        ]
        : [
            { type: 2, style: 2, label: '정보 수정', custom_id: 'ttlog_edit' },
            ...(d.kind === 'robux' ? [{ type: 2, style: 2, label: '패스 계산', custom_id: 'ttlog_pass' }] : []),
            { type: 2, style: 3, label: '지급완료', custom_id: 'ttlog_done' }
        ];

    return {
        components: [{
            type: 17,
            accent_color: done ? DONE_COLOR : PANEL_COLOR,
            components: [head, { type: 14, divider: true, spacing: 1 }, { type: 1, components: buttons }]
        }],
        allowedMentions: { parse: [] }
    };
}

// [정보 수정] 눌렀을 때 나만 보이는 화면: 판매자/구매자는 선택 메뉴로 바로, 나머지는 버튼으로
function editPayload(panelId, d) {
    const body = [
        '### 구매로그 정보 수정',
        `**종류** ${d.kind ? KIND_LABEL[d.kind] : '미정'}`,
        `**상품** ${d.item || '미입력'}`,
        `**수량** ${d.count || '미입력'}`,
        `**금액** ${d.price || '미입력'}`,
        `**로블록스 아이디** ${d.roblox || '미입력'}`,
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
                { type: 1, components: [{ type: 2, style: 1, label: '상품 · 수량 · 금액 수정', custom_id: `ttlog_info:${panelId}` }] }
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
    const msg = await channel.send({ flags: FLAG_V2, ...(await panelPayload(channel.client, d)) });
    savePanel(msg.id, d);
    return msg;
}

async function refreshPanel(channel, panelId, d) {
    savePanel(panelId, d);
    const msg = await channel.messages.fetch(panelId).catch(() => null);
    if (msg) await msg.edit(await panelPayload(channel.client, d)).catch((e) => console.error('[티켓] 패널 수정 실패:', e.message));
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

    await new Promise((r) => setTimeout(r, COLLECT_DELAY_MS));
    try {
        // 재시작 직후 등으로 이미 패널이 있으면 다시 만들지 않기
        if (Object.values(allPanels()).some((p) => p.channelId === channel.id)) return;
        const d = await gatherFromChannel(channel);
        const msg = await sendPanel(channel, d);
        if (d.buyerId) await startQuestions(channel, msg.id, d);
        // 구매자를 못 찾았으면 처음 채팅한 사람을 구매자로 잡고 그때 질문을 시작해요
    } catch (e) {
        handled.delete(channel.id);
        console.error('[티켓] 구매로그 패널 생성 실패:', e.message);
    }
}

// ---------- 이미 열려 있던 티켓에 패널 보내기 (/티켓패널복구) ----------
// 봇이 꺼져 있거나 고장 났을 때 열린 티켓 중, 아직 패널이 없는 티켓에만 패널 + 질문을 보내요.
// 건너뛰는 티켓: 이미 패널이 있음 / 이미 /지급완료 처리됨 / 닫힌·문의 티켓
const hasPanelMessage = (msgs, botId) => msgs.some((m) => m.author.id === botId &&
    JSON.stringify((m.components || []).map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c))).includes('ttlog_'));
const hasDoneMessage = (msgs, botId) => msgs.some((m) => m.author.id === botId &&
    m.embeds.some((e) => String(e.description || '').includes('정상적으로 지급')));

async function recoverPanels(guild) {
    const result = { sent: [], hasPanel: 0, done: 0, failed: 0 };
    const botId = guild.client.user.id;
    const stored = new Set(Object.values(allPanels()).map((p) => p.channelId));
    const candidates = [...guild.channels.cache.values()].filter((ch) =>
        ch.type === ChannelType.GuildText && !shouldSkip(ch) &&
        (TICKET_NAME_RE.test(ch.name) || (ch.parent && detectKind(ch.parent.name))));

    for (const ch of candidates) {
        if (stored.has(ch.id) || handled.has(ch.id)) { result.hasPanel++; continue; }
        const msgs = [...(await ch.messages.fetch({ limit: 50 }).catch(() => new Map())).values()];
        // 이름에 ticket 이 없는 채널은 티켓툴이 연 티켓일 때만 (카테고리 안의 안내 채널 등 제외)
        if (!TICKET_NAME_RE.test(ch.name) && !msgs.some((m) => TICKET_TOOL_BOT_IDS.includes(m.author.id))) continue;
        if (hasPanelMessage(msgs, botId)) { result.hasPanel++; continue; }
        if (hasDoneMessage(msgs, botId)) { result.done++; continue; }

        handled.add(ch.id);
        try {
            const d = await gatherFromChannel(ch);
            const msg = await sendPanel(ch, d);
            if (d.buyerId) await startQuestions(ch, msg.id, d);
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
            asking: null,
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

    // 구매 종류 선택 (구매자 또는 판매자/관리자)
    if (action === 'ttlog_kind') {
        if (!d || d.done || d.asking !== 'pick') {
            await interaction.update(kindPickedPayload(d && d.kind && KIND_LABEL[d.kind] ? d.kind : extra)).catch(() => {});
            return true;
        }
        if (!staff && interaction.user.id !== d.buyerId) {
            await interaction.reply(eph('이 티켓의 구매자만 선택할 수 있어요.')).catch(() => {});
            return true;
        }
        if (!KIND_LABEL[extra]) return true;
        d.kind = extra;
        if (extra === 'robux') d.item = '로벅스';
        else if (d.item === '로벅스') d.item = '';
        d.asking = null;
        await interaction.update(kindPickedPayload(extra));
        await askNext(interaction.channel, d);
        await refreshPanel(interaction.channel, panelId, d);
        return true;
    }

    // 패스 계산 (구매자도 사용 가능, 나만 보이게)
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

    if (!staff) {
        await interaction.reply(eph('판매자 또는 관리자만 사용할 수 있어요.')).catch(() => {});
        return true;
    }
    if (!d) {
        await interaction.reply(eph('패널 정보를 찾을 수 없어요. 예전 버전 패널이면 /지급완료 명령어를 사용해 주세요.')).catch(() => {});
        return true;
    }
    const channel = interaction.channel;

    // 추가 구매 (같은 티켓에서 또 구매) → 새 패널 + 처음처럼 구매 종류 · 질문을 다시 해요
    // (구매자 · 판매자 · 로블록스 아이디는 그대로라서 아이디는 다시 묻지 않아요)
    if (action === 'ttlog_more') {
        await interaction.deferUpdate();
        const nd = {
            channelId: channel.id, buyerId: d.buyerId, sellerId: d.sellerId,
            kind: d.kindFixed ? d.kind : '', kindFixed: !!d.kindFixed,
            item: d.kindFixed && d.kind === 'robux' ? '로벅스' : '', count: '', price: '', roblox: d.roblox, asked: false
        };
        const msg = await sendPanel(channel, nd);
        if (nd.buyerId) await startQuestions(channel, msg.id, nd);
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

    if (d.done) {
        await interaction.reply(eph('이미 지급완료 처리된 패널이에요. 추가 구매는 [추가 구매] 를 눌러주세요.')).catch(() => {});
        return true;
    }

    // 정보 수정 → 나만 보이는 수정 화면
    if (action === 'ttlog_edit') {
        await interaction.reply({ flags: FLAG_V2 | FLAG_EPHEMERAL, ...editPayload(panelId, d) });
        return true;
    }

    // 판매자 / 구매자 선택 → 바로 적용
    if (interaction.isUserSelectMenu()) {
        const u = interaction.users.first();
        if (!u || u.bot) {
            await interaction.reply(eph('봇은 선택할 수 없어요.'));
            return true;
        }
        const buyerChanged = action === 'ttlog_buyer' && d.buyerId !== u.id;
        if (action === 'ttlog_seller') d.sellerId = u.id;
        if (action === 'ttlog_buyer') d.buyerId = u.id;
        await interaction.update(editPayload(panelId, d));
        await refreshPanel(channel, panelId, d);
        // 구매자가 바뀌었고 아직 질문이 안 끝났으면 새 구매자에게 질문
        if (buyerChanged && !d.asked) await startQuestions(channel, panelId, d);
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
        d.roblox = v('roblox');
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
            else d[k] = v;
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
    await interaction.reply(eph('예전 버전 버튼이에요. [정보 수정] 을 사용해 주세요.')).catch(() => {});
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
        } else {
            onChatMessage(message).catch((e) => console.error('[티켓] 대화 읽기 오류:', e.message));
        }
    });
    client.on('channelDelete', (ch) => handled.delete(ch.id));
}

module.exports = { init, handleInteraction, isTicketToolChannel, recoverPanels };
