// 1:1 문의 (실시간 채팅)
// - 로그인한 계정이면 누구나 문의를 남길 수 있어요. 관리자는 "문의 관리"에서 답변해요.
// - 실시간: Server-Sent Events(SSE). 추가 패키지 없이 메시지·입력 중·읽음 표시가 바로 반영돼요.
// - 사진 첨부(8MB 이하 JPG/PNG/WEBP/GIF)도 돼요.
// - 답변이 왔는데 사용자가 사이트를 안 보고 있으면 디스코드 DM으로 알려줘요(디스코드 연결된 계정만).
//
// 환경변수 (선택)
//   SUPPORT_CHANNEL_ID : 새 문의가 들어오면 알림을 보낼 디스코드 채널 ID

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const notify = require('./notify');

const DIR = path.join(store.DATA_DIR, 'inquiries');
const FILES = path.join(DIR, 'files');
const INDEX = path.join(DIR, 'inquiries.json');
const MAX_IMG = 8 * 1024 * 1024;
const MAX_MSGS = 500;
const CATS = { buy: '구매 문의', pay: '결제·환불', seller: '진행자 신청', account: '계정·로그인', bug: '오류 신고', etc: '기타' };
const STATUS = ['open', 'answered', 'closed'];

let list = [];
const clients = new Set(); // { res, accountId, admin }
const dmSent = new Map(); // inquiryId -> ts (DM 너무 자주 안 가게)

// ---------- 저장 ----------
function init() {
    fs.mkdirSync(FILES, { recursive: true });
    if (fs.existsSync(INDEX)) {
        try {
            const j = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
            list = Array.isArray(j.inquiries) ? j.inquiries : [];
        } catch (e) {
            fs.copyFileSync(INDEX, `${INDEX}.corrupt-${Date.now()}`);
            console.error('[문의] 파일이 손상돼서 새로 시작해요:', e.message);
        }
    }
    console.log(`[문의] 불러오기 완료 (${list.length}건)`);
}
let saveT = null;
function writeNow() {
    try {
        fs.writeFileSync(`${INDEX}.tmp`, JSON.stringify({ inquiries: list }));
        fs.renameSync(`${INDEX}.tmp`, INDEX);
    } catch (e) {
        console.error('[문의] 저장 실패:', e.message);
    }
}
function save() {
    if (saveT) return;
    saveT = setTimeout(() => {
        saveT = null;
        writeNow();
    }, 400);
}
process.on('exit', () => {
    if (saveT) {
        clearTimeout(saveT);
        writeNow();
    }
});

// ---------- 도구 ----------
const newId = () => crypto.randomBytes(8).toString('hex');
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max);
function readBody(req, limit) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (c) => {
            size += c.length;
            if (size > limit) {
                reject(new Error('too large'));
                req.resume();
                return;
            }
            chunks.push(c);
        });
        req.on('end', () => (size > limit ? null : resolve(Buffer.concat(chunks))));
        req.on('error', reject);
    });
}
async function readJson(req, limit = 20 * 1024) {
    const b = await readBody(req, limit);
    return JSON.parse(b.toString('utf8') || '{}');
}
function sniffImg(b) {
    if (!b || b.length < 12) return null;
    const a = (s, e) => b.toString('latin1', s, e);
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ['image/jpeg', 'jpg'];
    if (a(0, 8) === '\x89PNG\r\n\x1a\n') return ['image/png', 'png'];
    if (a(0, 4) === 'RIFF' && a(8, 12) === 'WEBP') return ['image/webp', 'webp'];
    if (a(0, 4) === 'GIF8') return ['image/gif', 'gif'];
    return null;
}
// 너무 빨리 보내는 것 막기
const rate = new Map();
function limited(key, max, ms) {
    const now = Date.now();
    const arr = (rate.get(key) || []).filter((t) => t > now - ms);
    if (arr.length >= max) return true;
    arr.push(now);
    rate.set(key, arr);
    return false;
}

const lastMsg = (q) => q.messages[q.messages.length - 1] || null;
const unreadFor = (q, admin) => q.messages.filter((m) => (admin ? m.from === 'user' && m.ts > (q.readAdminTs || 0) : m.from === 'admin' && m.ts > (q.readUserTs || 0))).length;
function summary(q, admin) {
    const l = lastMsg(q);
    return {
        id: q.id,
        title: q.title,
        category: q.category,
        status: q.status,
        ts: q.ts,
        updatedTs: q.updatedTs,
        name: q.name,
        avatar: q.avatar,
        last: l ? { from: l.from, text: l.image ? '(사진)' : l.text.slice(0, 80), ts: l.ts } : null,
        agent: q.agent || null,
        unread: unreadFor(q, admin),
        count: q.messages.length,
    };
}
const pub = (m) => ({ id: m.id, from: m.from, name: m.name, avatar: m.avatar || null, text: m.text, image: m.image ? { id: m.image.id } : null, ts: m.ts });
function full(q, admin) {
    const out = {
        ...summary(q, admin),
        readUserTs: q.readUserTs || 0,
        readAdminTs: q.readAdminTs || 0,
        messages: q.messages.map(pub),
    };
    if (admin) Object.assign(out, { accountId: q.accountId, username: q.username, discordId: q.discordId, ip: q.ip, online: isOnline(q.accountId) });
    return out;
}

// ---------- 실시간 (SSE) ----------
function isOnline(accountId) {
    for (const c of clients) if (!c.admin && c.accountId === accountId) return true;
    return false;
}
function emit(q, event, payload, { toUser = true, toAdmin = true } = {}) {
    for (const c of clients) {
        const forAdmin = c.admin;
        const forOwner = c.accountId === q.accountId;
        if (!((forAdmin && toAdmin) || (forOwner && toUser))) continue;
        const data = typeof payload === 'function' ? payload(forAdmin) : payload;
        try {
            c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        } catch (e) {
            /* 끊긴 연결은 close 에서 정리돼요 */
        }
    }
}
// 알림함 실시간 전달 (계정 하나 / 전체)
function pushTo(accountId, event, data) {
    for (const c of clients) {
        if (c.accountId !== accountId) continue;
        try { c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch (e) {}
    }
}
function broadcastAll(event, data) {
    for (const c of clients) {
        try { c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch (e) {}
    }
}
notify.setPusher(pushTo);
const emitUpdate = (q) => emit(q, 'inq', (admin) => summary(q, admin));
function openStream(req, res, account, admin) {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    const c = { res, accountId: account.id, admin };
    clients.add(c);
    const unread = list.filter((q) => admin || q.accountId === account.id).reduce((n, q) => n + unreadFor(q, admin && q.accountId !== account.id), 0);
    res.write(`event: hello\ndata: ${JSON.stringify({ unread })}\n\n`);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
        clearInterval(ping);
        clients.delete(c);
    });
}

// ---------- 메시지 추가 ----------
function addMessage(q, msg, ctx, req) {
    q.messages.push(msg);
    if (q.messages.length > MAX_MSGS) q.messages.splice(0, q.messages.length - MAX_MSGS);
    q.updatedTs = msg.ts;
    if (msg.from === 'admin') {
        q.status = 'answered';
        q.readAdminTs = msg.ts;
    } else {
        if (q.status !== 'closed') q.status = 'open';
        q.readUserTs = msg.ts;
    }
    save();
    if (msg.from === 'admin') q.agent = { name: msg.name, avatar: msg.avatar || null };
    emit(q, 'msg', { id: q.id, message: pub(msg) });
    emitUpdate(q);

    // 알림함에도 넣어요 (답변이 왔어요)
    if (msg.from === 'admin') notify.push(q.accountId, { type: 'support', title: `${msg.name} 매니저가 답변했어요`, body: msg.image ? '(사진)' : msg.text.slice(0, 120), link: `support:${q.id}` });

    // 사용자가 사이트를 안 보고 있으면 디스코드 DM으로 알려줘요 (문의당 10분에 한 번)
    if (msg.from === 'admin' && q.discordId && ctx.client && !isOnline(q.accountId) && (dmSent.get(q.id) || 0) < Date.now() - 10 * 60 * 1000) {
        dmSent.set(q.id, Date.now());
        const url = `${ctx.baseUrl(req)}/#/support/${q.id}`;
        ctx.client.users
            .fetch(q.discordId)
            .then((u) => u.send(`**[SODDU SHOP] ${msg.name} 매니저가 답변했어요**\n「${q.title}」\n${url}`))
            .catch(() => {});
    }
}

// ---------- API ----------
// p: /api/inquiry... (사용자·관리자 공용) | /api/admin/inquiries (관리자 목록)
async function handle(req, res, p, account, ctx) {
    const { send, getIp, logEvent, isAdmin } = ctx;
    const admin = isAdmin(account);

    if (p === '/api/inquiry/stream' && req.method === 'GET') return openStream(req, res, account, admin);

    if (p === '/api/admin/inquiries' && req.method === 'GET') {
        if (!admin) return send(res, 403, { error: '관리자만 볼 수 있어요.' });
        const counts = { open: 0, answered: 0, closed: 0 };
        for (const q of list) counts[q.status]++;
        const items = [...list].sort((a, b) => b.updatedTs - a.updatedTs).map((q) => summary(q, true));
        return send(res, 200, { inquiries: items, counts, cats: CATS });
    }

    if (p === '/api/inquiry' && req.method === 'GET') {
        const mine = list.filter((q) => q.accountId === account.id).sort((a, b) => b.updatedTs - a.updatedTs);
        return send(res, 200, { inquiries: mine.map((q) => summary(q, false)), cats: CATS });
    }

    if (p === '/api/inquiry' && req.method === 'POST') {
        let b;
        try {
            b = await readJson(req);
        } catch (e) {
            return send(res, 400, { error: '요청 형식이 올바르지 않아요.' });
        }
        const category = CATS[b.category] ? b.category : 'etc';
        const text = clean(b.text, 2000);
        const title = clean(b.title, 60) || clean(text.replace(/\s+/g, ' '), 40);
        if (!text) return send(res, 400, { error: '내용을 적어 주세요.' });
        if (list.filter((q) => q.accountId === account.id && q.status !== 'closed').length >= 3) {
            return send(res, 429, { error: '진행 중인 상담이 3개 있어요. 기존 상담에서 이어서 물어봐 주세요.' });
        }
        if (limited(`new:${account.id}`, 5, 60 * 60 * 1000)) return send(res, 429, { error: '문의를 너무 많이 만들었어요. 잠시 후 다시 해 주세요.' });
        const now = Date.now();
        const q = {
            id: newId(),
            accountId: account.id,
            username: account.username || null,
            discordId: account.discordId || null,
            name: account.discordName || account.name || account.username || '사용자',
            avatar: account.avatar || null,
            ip: getIp(req),
            category,
            title,
            status: 'open',
            ts: now,
            updatedTs: now,
            readUserTs: now,
            readAdminTs: 0,
            messages: [],
        };
        list.push(q);
        addMessage(q, { id: newId(), from: 'user', name: q.name, text, ts: now }, ctx, req);
        logEvent(req, 'action', account, { detail: `문의 작성: ${title}` });
        const ch = process.env.SUPPORT_CHANNEL_ID;
        if (ch && ctx.client) {
            ctx.client.channels
                .fetch(ch)
                .then((c) => c.send({ content: `**새 문의가 들어왔어요** · ${CATS[category]}\n「${title}」 - ${q.discordId ? `<@${q.discordId}>` : q.name}\n${ctx.baseUrl(req)}/#/admin/support/${q.id}`, allowedMentions: { parse: [] } }))
                .catch((e) => console.error('[문의] 알림 실패:', e.message));
        }
        return send(res, 200, { inquiry: full(q, false) });
    }

    const m = p.match(/^\/api\/inquiry\/([a-f0-9]{16})(?:\/(messages|image|typing|read|status|file\/([a-f0-9]{16})))?$/);
    if (!m) return send(res, 404, { error: 'not found' });
    const q = list.find((x) => x.id === m[1]);
    const mine = q && q.accountId === account.id;
    if (!q || !(mine || admin)) return send(res, 404, { error: '문의를 찾을 수 없어요.' });
    // 관리자가 자기 문의를 볼 때는 사용자 입장으로 봐요
    const asAdmin = admin && !mine;
    const sub = m[2] || '';
    const from = asAdmin ? 'admin' : 'user';
    const myName = asAdmin ? account.discordName || account.name || account.username || '운영진' : q.name;
    const myAvatar = asAdmin ? account.avatar || null : q.avatar || null;

    if (sub === '' && req.method === 'GET') {
        const now = Date.now();
        if (asAdmin) q.readAdminTs = now;
        else q.readUserTs = now;
        save();
        emit(q, 'read', { id: q.id, by: from, ts: now }, asAdmin ? { toAdmin: false } : { toUser: false });
        emitUpdate(q);
        return send(res, 200, { inquiry: full(q, asAdmin) });
    }

    if (sub === '' && req.method === 'DELETE') {
        if (!admin) return send(res, 403, { error: '관리자만 삭제할 수 있어요.' });
        for (const msg of q.messages) if (msg.image) fs.rmSync(path.join(FILES, `${msg.image.id}.${msg.image.ext}`), { force: true });
        list = list.filter((x) => x !== q);
        save();
        emit(q, 'gone', { id: q.id });
        logEvent(req, 'action', account, { detail: `문의 삭제: ${q.title}` });
        return send(res, 200, { ok: true });
    }

    if (sub === 'messages' && req.method === 'POST') {
        if (q.status === 'closed' && !asAdmin) return send(res, 400, { error: '종료된 문의예요. 새 문의를 남겨 주세요.' });
        if (limited(`msg:${account.id}`, 20, 60 * 1000)) return send(res, 429, { error: '너무 빨리 보내고 있어요. 잠시만요.' });
        let b;
        try {
            b = await readJson(req);
        } catch (e) {
            return send(res, 400, { error: '요청 형식이 올바르지 않아요.' });
        }
        const text = clean(b.text, 2000);
        if (!text) return send(res, 400, { error: '내용을 적어 주세요.' });
        if (q.status === 'closed') q.status = 'open';
        const msg = { id: newId(), from, name: myName, avatar: myAvatar, text, ts: Date.now() };
        if (asAdmin) msg.by = account.id;
        addMessage(q, msg, ctx, req);
        return send(res, 200, { message: pub(msg) });
    }

    if (sub === 'image' && req.method === 'POST') {
        if (q.status === 'closed' && !asAdmin) return send(res, 400, { error: '종료된 문의예요. 새 문의를 남겨 주세요.' });
        if ((parseInt(req.headers['content-length'], 10) || 0) > MAX_IMG) return send(res, 413, { error: '사진은 8MB 이하만 올릴 수 있어요.' }, { Connection: 'close' });
        if (limited(`img:${account.id}`, 10, 60 * 1000)) return send(res, 429, { error: '잠시 후 다시 올려 주세요.' });
        let buf;
        try {
            buf = await readBody(req, MAX_IMG);
        } catch (e) {
            return send(res, 413, { error: '사진은 8MB 이하만 올릴 수 있어요.' }, { Connection: 'close' });
        }
        const t = sniffImg(buf);
        if (!t) return send(res, 400, { error: 'JPG·PNG·WEBP·GIF 사진만 올릴 수 있어요.' });
        const imgId = newId();
        fs.writeFileSync(path.join(FILES, `${imgId}.${t[1]}`), buf);
        if (q.status === 'closed') q.status = 'open';
        const msg = { id: newId(), from, name: myName, avatar: myAvatar, text: '', image: { id: imgId, mime: t[0], ext: t[1], size: buf.length }, ts: Date.now() };
        addMessage(q, msg, ctx, req);
        return send(res, 200, { message: pub(msg) });
    }

    if (m[3] && req.method === 'GET') {
        const msg = q.messages.find((x) => x.image && x.image.id === m[3]);
        const fp = msg && path.join(FILES, `${msg.image.id}.${msg.image.ext}`);
        if (!msg || !fs.existsSync(fp)) return send(res, 404, { error: '사진이 없어요.' });
        res.writeHead(200, {
            'Content-Type': msg.image.mime,
            'Cache-Control': 'private, max-age=86400',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
        });
        return fs.createReadStream(fp).pipe(res);
    }

    if (sub === 'typing' && req.method === 'POST') {
        if (!limited(`typ:${account.id}`, 30, 60 * 1000)) emit(q, 'typing', { id: q.id, from }, asAdmin ? { toAdmin: false } : { toUser: false });
        return send(res, 200, { ok: true });
    }

    if (sub === 'read' && req.method === 'POST') {
        const now = Date.now();
        if (asAdmin) q.readAdminTs = now;
        else q.readUserTs = now;
        save();
        emit(q, 'read', { id: q.id, by: from, ts: now }, asAdmin ? { toAdmin: false } : { toUser: false });
        emitUpdate(q);
        return send(res, 200, { ok: true });
    }

    if (sub === 'status' && req.method === 'POST') {
        let b;
        try {
            b = await readJson(req);
        } catch (e) {
            return send(res, 400, { error: '요청 형식이 올바르지 않아요.' });
        }
        if (!STATUS.includes(b.status)) return send(res, 400, { error: '상태가 올바르지 않아요.' });
        if (!asAdmin && b.status !== 'closed') return send(res, 403, { error: '사용자는 문의 종료만 할 수 있어요.' });
        q.status = b.status;
        q.updatedTs = Date.now();
        save();
        emitUpdate(q);
        logEvent(req, 'action', account, { detail: `문의 상태 변경: ${q.title} → ${b.status}` });
        return send(res, 200, { inquiry: full(q, asAdmin) });
    }

    return send(res, 405, { error: 'method' });
}

init();
module.exports = { handle, CATS, broadcastAll, mineOf: (accountId) => list.filter((q) => q.accountId === accountId).sort((a, b) => b.updatedTs - a.updatedTs).map((q) => summary(q, false)) };
