// 알림함
// - 개인 알림: 상담 답변, 진행자 신청 결과 등 (계정마다 최근 100개)
// - 공지 알림: 관리자가 대시보드에서 보내면 모든 계정 알림함에 떠요
// - 실시간: 상담과 같은 연결(SSE)로 바로 보내요 (inquiry.js 가 setPusher 로 연결해줘요)

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

const FILE = path.join(store.DATA_DIR, 'notifications.json');
let db = { personal: {}, notices: [], readAll: {} }; // readAll: accountId -> 공지를 마지막으로 다 읽은 시각
try {
    db = { ...db, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
} catch (e) {
    /* 처음이면 새로 시작 */
}
let saveT = null;
function writeNow() {
    try {
        fs.mkdirSync(path.dirname(FILE), { recursive: true });
        fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(db));
        fs.renameSync(`${FILE}.tmp`, FILE);
    } catch (e) {
        console.error('[알림] 저장 실패:', e.message);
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

let pusher = () => {};
const setPusher = (fn) => (pusher = fn);
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, n);

// 개인 알림 보내기. type: support | apply | notice | system
function push(accountId, { type = 'system', title, body = '', link = '' }) {
    if (!accountId || !title) return;
    const n = { id: crypto.randomBytes(6).toString('hex'), type, title: clip(title, 80), body: clip(body, 300), link: clip(link, 200), ts: Date.now(), read: false };
    const list = (db.personal[accountId] = db.personal[accountId] || []);
    list.unshift(n);
    if (list.length > 100) list.length = 100;
    save();
    pusher(accountId, 'noti', n);
}

function listFor(accountId) {
    const readAll = db.readAll[accountId] || 0;
    const mine = (db.personal[accountId] || []).map((n) => ({ ...n }));
    const notices = db.notices.map((n) => ({ ...n, type: 'notice', read: n.ts <= readAll || (n.readBy || []).includes(accountId), readBy: undefined }));
    const items = [...mine, ...notices].sort((a, b) => b.ts - a.ts).slice(0, 100);
    return { items, unread: items.filter((n) => !n.read).length };
}

function markRead(accountId, ids) {
    const all = ids === 'all';
    for (const n of db.personal[accountId] || []) if (all || ids.includes(n.id)) n.read = true;
    if (all) db.readAll[accountId] = Date.now();
    else for (const n of db.notices) if (ids.includes(n.id) && !(n.readBy || []).includes(accountId)) (n.readBy = n.readBy || []).push(accountId);
    save();
}

// ----- API -----
function readJson(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (c) => {
            size += c.length;
            if (size > 20000) return reject(new Error('too large'));
            chunks.push(c);
        });
        req.on('end', () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
            } catch (e) {
                reject(e);
            }
        });
        req.on('error', reject);
    });
}

async function handle(req, res, p, account, { send, isAdmin, logEvent, broadcast }) {
    if (p === '/api/notifications' && req.method === 'GET') return send(res, 200, listFor(account.id));
    if (p === '/api/notifications/read' && req.method === 'POST') {
        let b = {};
        try {
            b = await readJson(req);
        } catch (e) {}
        markRead(account.id, b.all ? 'all' : Array.isArray(b.ids) ? b.ids.map(String).slice(0, 100) : []);
        return send(res, 200, listFor(account.id));
    }
    if (p === '/api/admin/notices' && req.method === 'POST') {
        if (!isAdmin(account)) return send(res, 403, { error: '관리자만 보낼 수 있어요.' });
        let b;
        try {
            b = await readJson(req);
        } catch (e) {
            return send(res, 400, { error: '요청 형식이 올바르지 않아요.' });
        }
        const title = clip(b.title, 80);
        if (!title) return send(res, 400, { error: '제목을 적어 주세요.' });
        const n = { id: crypto.randomBytes(6).toString('hex'), title, body: clip(b.body, 300), link: clip(b.link, 200), ts: Date.now(), by: account.discordName || account.username || '', readBy: [] };
        db.notices.unshift(n);
        if (db.notices.length > 50) db.notices.length = 50;
        save();
        logEvent(req, 'action', account, { detail: `공지 알림 보냄: ${title}` });
        broadcast('noti', { ...n, type: 'notice', read: false, readBy: undefined });
        return send(res, 200, { ok: true });
    }
    const m = p.match(/^\/api\/admin\/notices\/([a-f0-9]{12})$/);
    if (m && req.method === 'DELETE') {
        if (!isAdmin(account)) return send(res, 403, { error: '관리자만 지울 수 있어요.' });
        db.notices = db.notices.filter((n) => n.id !== m[1]);
        save();
        return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'not found' });
}

module.exports = { push, listFor, markRead, handle, setPusher };
