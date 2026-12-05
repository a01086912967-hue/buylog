// 진행자(판매자) 신청
// - 로그인 + 디스코드 연결된 계정만 신청할 수 있어요.
// - 전화번호·계좌번호는 글자로 받지 않고, "화면 녹화본(영상) 또는 사진"으로만 받아요.
// - 올린 파일은 서버 디스크에 AES-256 으로 암호화해서 저장하고, 관리자만 열어볼 수 있어요.
// - 신청할 때 접속 IP·기기 정보·동의 시각을 함께 기록해요.
// - 거절된 신청은 30일 뒤 자동 파기, 신청자가 철회하면 즉시 파기돼요.
//
// 환경변수 (Railway > Variables)
//   APPLY_KEY        : (권장) 파일 암호화 키. 아무 긴 랜덤 문자열. ★ 첫 신청이 들어오기 전에 정하고 절대 바꾸지 마세요.
//                      없으면 데이터 폴더에 키 파일을 자동으로 만들어 써요.
//   APPLY_CHANNEL_ID : (선택) 새 신청이 들어오면 알림을 보낼 디스코드 채널 ID (개인정보는 안 보내요)

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const notify = require('./notify');

const DIR = path.join(store.DATA_DIR, 'applications');
const FILES = path.join(DIR, 'files');
const TMP = path.join(DIR, 'tmp');
const INDEX = path.join(DIR, 'apps.json');
const MAX_FILE = 80 * 1024 * 1024; // 파일 하나 최대 80MB
const REJECT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const KINDS = { phone: '전화번호 인증', bank: '계좌 인증' };
const CATS = { robux: '로벅스', ingame: '인게임 상품', etc: '기타' };
const EXP = { new: '처음이에요', lt6m: '6개월 미만', '6m1y': '6개월 ~ 1년', gt1y: '1년 이상' };
const STATUS = ['pending', 'approved', 'rejected'];

let apps = [];
let KEY = null;
const uploads = new Map(); // token -> { accountId, kind, tmpPath, iv, mime, ext, size, name, exp }

// ---------- 저장 ----------
function init() {
    for (const d of [DIR, FILES, TMP]) fs.mkdirSync(d, { recursive: true });
    // 서버가 재시작되면 반쯤 올린 파일은 지워요
    for (const f of fs.readdirSync(TMP)) fs.rmSync(path.join(TMP, f), { force: true });
    if (fs.existsSync(INDEX)) {
        try {
            const j = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
            apps = Array.isArray(j.apps) ? j.apps : [];
        } catch (e) {
            fs.copyFileSync(INDEX, `${INDEX}.corrupt-${Date.now()}`);
            console.error('[진행자 신청] 목록 파일이 손상돼서 새로 시작해요:', e.message);
        }
    }
    if (process.env.APPLY_KEY) {
        KEY = crypto.createHash('sha256').update(process.env.APPLY_KEY).digest();
    } else {
        const kf = path.join(DIR, '.key');
        if (!fs.existsSync(kf)) fs.writeFileSync(kf, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
        KEY = Buffer.from(fs.readFileSync(kf, 'utf8').trim(), 'hex');
        console.warn('[진행자 신청] APPLY_KEY 가 없어서 데이터 폴더의 키 파일로 암호화해요. (Railway Variables에 APPLY_KEY 를 넣는 걸 권장해요)');
    }
    console.log(`[진행자 신청] 불러오기 완료 (${apps.length}건)`);
}

let saveT = null;
function writeNow() {
    try {
        fs.writeFileSync(`${INDEX}.tmp`, JSON.stringify({ apps }));
        fs.renameSync(`${INDEX}.tmp`, INDEX);
    } catch (e) {
        console.error('[진행자 신청] 저장 실패:', e.message);
    }
}
function save() {
    if (saveT) return;
    saveT = setTimeout(() => {
        saveT = null;
        writeNow();
    }, 300);
}
process.on('exit', () => {
    if (saveT) {
        clearTimeout(saveT);
        writeNow();
    }
});

const filePath = (app, kind) => path.join(FILES, `${app.id}-${kind}.enc`);
function removeApp(app) {
    for (const k of Object.keys(KINDS)) fs.rmSync(filePath(app, k), { force: true });
    apps = apps.filter((a) => a !== app);
    save();
}

// ---------- 파일 종류 확인 (파일 앞부분으로 진짜 사진/영상인지 봐요) ----------
function sniff(b) {
    if (!b || b.length < 12) return null;
    const a = (s, e) => b.toString('latin1', s, e);
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ['image/jpeg', 'jpg'];
    if (a(0, 8) === '\x89PNG\r\n\x1a\n') return ['image/png', 'png'];
    if (a(0, 4) === 'RIFF' && a(8, 12) === 'WEBP') return ['image/webp', 'webp'];
    if (a(0, 4) === 'GIF8') return ['image/gif', 'gif'];
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return ['video/webm', 'webm'];
    if (a(4, 8) === 'ftyp') {
        const brand = a(8, 12);
        if (/^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(brand)) return ['image/heic', 'heic'];
        if (brand === 'qt  ') return ['video/quicktime', 'mov'];
        return ['video/mp4', 'mp4'];
    }
    return null;
}

// AES-256-CTR: 영상 중간부터 재생(Range)할 수 있게 위치를 바로 계산할 수 있는 방식이에요
function ivAt(ivHex, offset) {
    const iv = Buffer.from(ivHex, 'hex');
    let carry = BigInt(Math.floor(offset / 16));
    for (let i = 15; i >= 0 && carry > 0n; i--) {
        const sum = BigInt(iv[i]) + (carry & 0xffn);
        iv[i] = Number(sum & 0xffn);
        carry = (carry >> 8n) + (sum >> 8n);
    }
    return iv;
}

// ---------- 도구 ----------
function readJson(req, limit = 30 * 1024) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (c) => {
            size += c.length;
            if (size > limit) {
                reject(new Error('too large'));
                req.destroy();
                return;
            }
            chunks.push(c);
        });
        req.on('end', () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
            } catch (e) {
                reject(new Error('bad json'));
            }
        });
        req.on('error', reject);
    });
}
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const cleanMulti = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max);

function ageOf(birth) {
    const [y, m, d] = birth.split('-').map(Number);
    const now = new Date(Date.now() + 9 * 3600e3); // 한국 날짜
    let age = now.getUTCFullYear() - y;
    if (now.getUTCMonth() + 1 < m || (now.getUTCMonth() + 1 === m && now.getUTCDate() < d)) age--;
    return age;
}

const activeOf = (accountId) => apps.find((a) => a.accountId === accountId && (a.status === 'pending' || a.status === 'approved'));
const latestOf = (accountId) => apps.filter((a) => a.accountId === accountId).sort((a, b) => b.ts - a.ts)[0] || null;

function selfView(a) {
    if (!a) return null;
    return {
        id: a.id,
        ts: a.ts,
        status: a.status,
        realName: a.realName,
        birth: a.birth,
        categories: a.categories,
        experience: a.experience,
        hours: a.hours,
        reviewNote: a.status === 'pending' ? '' : a.reviewNote || '',
        reviewedTs: a.reviewedTs || null,
        purgeTs: a.status === 'rejected' && a.reviewedTs ? a.reviewedTs + REJECT_KEEP_MS : null,
        files: Object.fromEntries(Object.keys(KINDS).map((k) => [k, a.files[k] ? { mime: a.files[k].mime, size: a.files[k].size } : null])),
    };
}
function adminView(a, full) {
    const base = {
        id: a.id,
        ts: a.ts,
        status: a.status,
        realName: a.realName,
        discordId: a.discordId,
        discordName: a.discordName,
        avatar: a.avatar || null,
        username: a.username,
        categories: a.categories,
        reviewedTs: a.reviewedTs || null,
    };
    if (!full) return base;
    return {
        ...base,
        birth: a.birth,
        age: ageOf(a.birth),
        experience: a.experience,
        hours: a.hours,
        intro: a.intro,
        ip: a.ip,
        ua: a.ua,
        consents: a.consents,
        reviewNote: a.reviewNote || '',
        reviewedBy: a.reviewedBy || null,
        purgeTs: a.status === 'rejected' && a.reviewedTs ? a.reviewedTs + REJECT_KEEP_MS : null,
        files: Object.fromEntries(Object.keys(KINDS).map((k) => [k, a.files[k] ? { mime: a.files[k].mime, size: a.files[k].size, name: a.files[k].name } : null])),
    };
}

// ---------- 파일 올리기 (요청 본문 = 파일 그대로) ----------
function handleUpload(req, res, account, kind, ctx) {
    return new Promise((resolve) => {
        const { send } = ctx;
        const declared = parseInt(req.headers['content-length'], 10) || 0;
        if (declared > MAX_FILE) {
            res.on('finish', () => req.destroy());
            send(res, 413, { error: '파일이 너무 커요. 80MB 이하로 올려 주세요. (영상은 10~20초 정도면 충분해요)' }, { Connection: 'close' });
            return resolve();
        }
        // 같은 계정이 같은 칸에 올린 예전 임시 파일은 지워요
        for (const [t, u] of uploads) {
            if (u.accountId === account.id && u.kind === kind) {
                fs.rm(u.tmpPath, { force: true }, () => {});
                uploads.delete(t);
            }
        }
        const token = crypto.randomBytes(18).toString('hex');
        const tmpPath = path.join(TMP, token);
        const ivHex = crypto.randomBytes(16).toString('hex');
        const cipher = crypto.createCipheriv('aes-256-ctr', KEY, Buffer.from(ivHex, 'hex'));
        const out = fs.createWriteStream(tmpPath, { mode: 0o600 });
        cipher.pipe(out);
        let head = [];
        let headLen = 0;
        let type = null;
        let size = 0;
        let done = false;
        const fail = (code, msg) => {
            if (done) return;
            done = true;
            cipher.destroy();
            out.destroy();
            fs.rm(tmpPath, { force: true }, () => {});
            res.on('finish', () => req.destroy());
            send(res, code, { error: msg }, { Connection: 'close' });
            resolve();
        };
        const badType = '사진(JPG·PNG·WEBP·HEIC) 또는 영상(MP4·MOV·WEBM)만 올릴 수 있어요.';
        req.on('data', (c) => {
            if (done) return;
            size += c.length;
            if (size > MAX_FILE) return fail(413, '파일이 너무 커요. 80MB 이하로 올려 주세요.');
            if (!type) {
                head.push(c);
                headLen += c.length;
                if (headLen < 16) return;
                const buf = Buffer.concat(head);
                head = null;
                type = sniff(buf);
                if (!type) return fail(400, badType);
                cipher.write(buf);
                return;
            }
            cipher.write(c);
        });
        req.on('error', () => fail(400, '업로드가 중간에 끊겼어요. 다시 올려 주세요.'));
        req.on('end', () => {
            if (done) return;
            if (!type) {
                const buf = head ? Buffer.concat(head) : Buffer.alloc(0);
                type = sniff(buf);
                if (!type) return fail(400, size ? badType : '빈 파일이에요.');
                cipher.write(buf);
            }
            out.on('finish', () => {
                if (done) return;
                done = true;
                const name = clean(decodeURIComponent(String(req.headers['x-file-name'] || '')).replace(/[\\/]/g, '_'), 80) || `${kind}.${type[1]}`;
                uploads.set(token, { token, accountId: account.id, kind, tmpPath, iv: ivHex, mime: type[0], ext: type[1], size, name, exp: Date.now() + 2 * 60 * 60 * 1000 });
                send(res, 200, { token, size, mime: type[0], name });
                resolve();
            });
            out.on('error', () => fail(500, '파일을 저장하지 못했어요.'));
            cipher.end();
        });
    });
}

// ---------- 신청자 API (/api/apply...) ----------
async function handleUser(req, res, p, account, ctx) {
    const { send, getIp, logEvent, client } = ctx;

    if (req.method === 'GET' && p === '/api/apply/me') {
        return send(res, 200, {
            application: selfView(activeOf(account.id) || latestOf(account.id)),
            ip: getIp(req),
            discord: account.discordId ? { id: account.discordId, name: account.discordName || account.name, avatar: account.avatar || null } : null,
            maxFileMb: Math.round(MAX_FILE / 1024 / 1024),
        });
    }

    if (req.method === 'POST' && p === '/api/apply/upload') {
        const kind = new URL(req.url, 'http://x').searchParams.get('kind');
        if (!KINDS[kind]) return send(res, 400, { error: '잘못된 요청이에요.' });
        if (!account.discordId) return send(res, 403, { error: '디스코드 계정을 먼저 연결해 주세요.' });
        if (activeOf(account.id)) return send(res, 409, { error: '이미 신청한 내역이 있어요.' });
        const recent = [...uploads.values()].filter((u) => u.accountId === account.id).length;
        if (recent > 6) return send(res, 429, { error: '잠시 후 다시 시도해 주세요.' });
        return handleUpload(req, res, account, kind, ctx);
    }

    if (req.method === 'POST' && p === '/api/apply') {
        if (!account.discordId) return send(res, 403, { error: '디스코드 계정을 먼저 연결해 주세요.' });
        if (activeOf(account.id)) return send(res, 409, { error: '이미 신청한 내역이 있어요.' });
        const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
        if (apps.filter((a) => a.accountId === account.id && a.ts > dayAgo).length >= 3) {
            return send(res, 429, { error: '하루에 3번까지만 신청할 수 있어요.' });
        }
        let b;
        try {
            b = await readJson(req);
        } catch (e) {
            return send(res, 400, { error: '요청 형식이 올바르지 않아요.' });
        }
        const realName = clean(b.realName, 30);
        const birth = clean(b.birth, 10);
        const categories = Array.isArray(b.categories) ? [...new Set(b.categories.filter((c) => CATS[c]))] : [];
        const experience = EXP[b.experience] ? b.experience : '';
        const hours = clean(b.hours, 100);
        const intro = cleanMulti(b.intro, 1000);
        const ag = b.agree || {};

        if (!/^[가-힣a-zA-Z][가-힣a-zA-Z ]{1,29}$/.test(realName)) return send(res, 400, { error: '본명은 한글 또는 영문으로 2자 이상 입력해 주세요.', field: 'realName' });
        if (!/^\d{4}-\d{2}-\d{2}$/.test(birth) || isNaN(Date.parse(birth))) return send(res, 400, { error: '생년월일을 입력해 주세요.', field: 'birth' });
        const age = ageOf(birth);
        if (age < 14) return send(res, 400, { error: '만 14세 미만은 진행자로 신청할 수 없어요.', field: 'birth' });
        if (age > 100) return send(res, 400, { error: '생년월일을 다시 확인해 주세요.', field: 'birth' });
        if (!categories.length) return send(res, 400, { error: '판매 희망 분야를 하나 이상 골라 주세요.', field: 'categories' });
        if (!experience) return send(res, 400, { error: '판매 경력을 골라 주세요.', field: 'experience' });
        if (!hours) return send(res, 400, { error: '활동 가능 시간을 적어 주세요.', field: 'hours' });
        if (!(ag.privacy === true && ag.terms === true && ag.age === true && ag.truth === true)) {
            return send(res, 400, { error: '필수 항목에 모두 동의해야 신청할 수 있어요.', field: 'agree' });
        }
        const files = {};
        for (const k of Object.keys(KINDS)) {
            const u = uploads.get(String((b.files || {})[k] || ''));
            if (!u || u.accountId !== account.id || u.kind !== k || u.exp < Date.now()) {
                return send(res, 400, { error: `${KINDS[k]} 자료(녹화본 또는 사진)를 올려 주세요.`, field: k });
            }
            files[k] = u;
        }

        const now = Date.now();
        const app = {
            id: crypto.randomBytes(8).toString('hex'),
            ts: now,
            status: 'pending',
            accountId: account.id,
            username: account.username || null,
            discordId: account.discordId,
            discordName: account.discordName || account.name || '',
            avatar: account.avatar || null,
            realName,
            birth,
            categories,
            experience,
            hours,
            intro,
            ip: getIp(req),
            ua: String(req.headers['user-agent'] || '').slice(0, 200),
            consents: { privacy: now, terms: now, age: now, truth: now, version: '2026-12-05' },
            files: {},
        };
        for (const [k, u] of Object.entries(files)) {
            fs.renameSync(u.tmpPath, filePath(app, k));
            app.files[k] = { iv: u.iv, mime: u.mime, ext: u.ext, size: u.size, name: u.name };
            uploads.delete(u.token);
        }
        apps.push(app);
        save();
        logEvent(req, 'action', account, { detail: '진행자 신청 제출' });

        const chId = process.env.APPLY_CHANNEL_ID;
        if (chId && client) {
            client.channels
                .fetch(chId)
                .then((ch) =>
                    ch.send({
                        content: `**새 진행자 신청이 들어왔어요**\n신청자: <@${app.discordId}>\n희망 분야: ${categories.map((c) => CATS[c]).join(', ')}\n대시보드 > 관리자 전용 > 진행자 신청 관리에서 확인해 주세요.`,
                        allowedMentions: { parse: [] },
                    })
                )
                .catch((e) => console.error('[진행자 신청] 알림 실패:', e.message));
        }
        return send(res, 200, { application: selfView(app) });
    }

    if (req.method === 'DELETE' && p === '/api/apply/me') {
        const a = activeOf(account.id) || latestOf(account.id);
        if (!a) return send(res, 404, { error: '신청 내역이 없어요.' });
        removeApp(a);
        logEvent(req, 'action', account, { detail: '진행자 신청 철회 (개인정보 즉시 파기)' });
        return send(res, 200, { ok: true });
    }

    return send(res, 404, { error: 'not found' });
}

// ---------- 관리자 API (/api/admin/applications...) ----------
async function handleAdmin(req, res, sub, account, ctx) {
    const { send, logEvent, client } = ctx;

    if (req.method === 'GET' && sub === 'applications') {
        const list = [...apps].sort((a, b) => b.ts - a.ts).map((a) => adminView(a, false));
        const counts = { pending: 0, approved: 0, rejected: 0 };
        for (const a of apps) counts[a.status]++;
        return send(res, 200, { applications: list, counts, cats: CATS, exp: EXP });
    }

    const m = sub.match(/^applications\/([a-f0-9]{16})(?:\/file\/(phone|bank))?$/);
    if (!m) return send(res, 404, { error: 'not found' });
    const app = apps.find((a) => a.id === m[1]);
    if (!app) return send(res, 404, { error: '신청을 찾을 수 없어요. (이미 파기됐을 수 있어요)' });

    // 파일 보기 (영상 재생을 위해 Range 지원)
    if (m[2]) {
        if (req.method !== 'GET') return send(res, 405, { error: 'method' });
        const f = app.files[m[2]];
        const fp = filePath(app, m[2]);
        if (!f || !fs.existsSync(fp)) return send(res, 404, { error: '파일이 없어요.' });
        const total = f.size;
        let start = 0;
        let end = total - 1;
        let code = 200;
        const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
        if (range && (range[1] || range[2])) {
            if (range[1]) {
                start = parseInt(range[1], 10);
                if (range[2]) end = Math.min(end, parseInt(range[2], 10));
            } else {
                start = Math.max(0, total - parseInt(range[2], 10));
            }
            if (start > end || start >= total) {
                res.writeHead(416, { 'Content-Range': `bytes */${total}` });
                return res.end();
            }
            code = 206;
        }
        if (!req.headers.range) logEvent(req, 'action', account, { detail: `진행자 신청 자료 열람: ${app.realName} (${KINDS[m[2]]})` });
        const headers = {
            'Content-Type': f.mime,
            'Content-Length': end - start + 1,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'Content-Disposition': `inline; filename="${m[2]}.${f.ext}"`,
        };
        if (code === 206) headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
        res.writeHead(code, headers);
        const blockStart = start - (start % 16);
        const decipher = crypto.createDecipheriv('aes-256-ctr', KEY, ivAt(f.iv, blockStart));
        let skip = start - blockStart;
        const rs = fs.createReadStream(fp, { start: blockStart, end });
        rs.on('error', () => res.destroy());
        rs.pipe(decipher);
        decipher.on('data', (c) => {
            if (skip) {
                if (c.length <= skip) {
                    skip -= c.length;
                    return;
                }
                c = c.subarray(skip);
                skip = 0;
            }
            if (!res.write(c)) {
                decipher.pause();
                res.once('drain', () => decipher.resume());
            }
        });
        decipher.on('end', () => res.end());
        res.on('close', () => rs.destroy());
        return;
    }

    if (req.method === 'GET') return send(res, 200, { application: adminView(app, true), cats: CATS, exp: EXP });

    if (req.method === 'PUT') {
        let b;
        try {
            b = await readJson(req, 10 * 1024);
        } catch (e) {
            return send(res, 400, { error: '요청 형식이 올바르지 않아요.' });
        }
        if (!STATUS.includes(b.status)) return send(res, 400, { error: '상태가 올바르지 않아요.' });
        const before = app.status;
        app.status = b.status;
        app.reviewNote = cleanMulti(b.note, 500);
        app.reviewedTs = b.status === 'pending' ? null : Date.now();
        app.reviewedBy = account.discordName || account.username || account.id;
        save();
        logEvent(req, 'action', account, { detail: `진행자 신청 ${app.realName}: ${before} → ${b.status}` });
        if (before !== b.status && b.status !== 'pending') {
            notify.push(app.accountId, {
                type: 'apply',
                title: b.status === 'approved' ? '진행자 신청이 승인됐어요' : '진행자 신청 결과가 나왔어요',
                body: b.status === 'approved' ? '함께하게 되어 반가워요! 운영진이 곧 안내해 드릴게요.' : app.reviewNote || '아쉽지만 이번에는 함께하기 어려워요.',
                link: '#/apply',
            });
        }
        if (b.notify !== false && b.status !== 'pending' && before !== b.status && client) {
            const msg =
                b.status === 'approved'
                    ? `**[SODDU SHOP] 진행자 신청이 승인됐어요.**\n함께하게 되어 반가워요! 운영진이 곧 안내해 드릴게요.${app.reviewNote ? `\n\n운영진 메모: ${app.reviewNote}` : ''}`
                    : `**[SODDU SHOP] 진행자 신청 결과를 알려드려요.**\n아쉽지만 이번에는 함께하기 어려워요.${app.reviewNote ? `\n사유: ${app.reviewNote}` : ''}\n제출하신 개인정보는 30일 뒤 자동으로 파기돼요.`;
            client.users
                .fetch(app.discordId)
                .then((u) => u.send(msg))
                .catch(() => {});
        }
        return send(res, 200, { application: adminView(app, true) });
    }

    if (req.method === 'DELETE') {
        removeApp(app);
        logEvent(req, 'action', account, { detail: `진행자 신청 파기: ${app.realName}` });
        return send(res, 200, { ok: true });
    }
    return send(res, 405, { error: 'method' });
}

// ---------- 자동 정리 ----------
function cleanup() {
    const now = Date.now();
    for (const [t, u] of uploads) {
        if (u.exp < now) {
            fs.rm(u.tmpPath, { force: true }, () => {});
            uploads.delete(t);
        }
    }
    for (const a of [...apps]) {
        if (a.status === 'rejected' && a.reviewedTs && a.reviewedTs + REJECT_KEEP_MS < now) {
            removeApp(a);
            console.log(`[진행자 신청] 보관 기간이 지나 파기했어요: ${a.id}`);
        }
    }
}

init();
setInterval(cleanup, 30 * 60 * 1000).unref();

module.exports = { handleUser, handleAdmin, CATS, EXP, statusOf: (accountId) => { const a = activeOf(accountId) || latestOf(accountId); return a ? { status: a.status, ts: a.ts, reviewedTs: a.reviewedTs || null } : null; }, __test: { sniff, ivAt } };
