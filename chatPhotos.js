// ==================== 구매로그 대화 사진 · 영상 영구 저장 ====================
// 디스코드 사진·영상 링크는 시간이 지나거나 티켓 채널이 지워지면 안 열려요.
// 그래서 지급완료로 대화를 구매 기록에 저장할 때, 파일도 봇이 직접 받아서 보관해요.
//
// - 저장 위치: (Railway Volume)/chat-photos/<구매 ID>/<파일 이름>
// - 사이트 > 구매 로그 > 대화 기록에서, 서버 관리 권한이 있는 사람만 볼 수 있어요. (web.js)
// - 용량을 아끼려고 큰 사진은 줄여서 저장해요. 움직이는 GIF와 영상(이중창 녹화 등)은 원본 그대로 저장해요.
// - 저장 공간이 부족해지면 영상 → 사진 순서로 저장을 멈춰요. (구매 데이터가 저장 안 되는 일을 막으려고)
// - 봇이 켜질 때, 아직 저장 못 한 예전 사진·영상도 디스코드에 남아 있으면 받아 둬요.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const store = require('./store');

const DIR = path.join(store.DATA_DIR, 'chat-photos');
const MAX_DOWN = 30 * 1024 * 1024; // 이보다 큰 사진은 저장 안 함
const MAX_VIDEO = 50 * 1024 * 1024; // 이보다 큰 영상은 저장 안 함 (링크로만 남아요)
const MAX_SIDE = 2200; // 긴 쪽 최대 길이 (계좌·글자가 읽히는 크기)
const MAX_PX = 50 * 1000 * 1000; // 너무 큰 사진은 줄이지 않고 원본 저장 (메모리 보호)
const QUALITY = 82;
const KEEP_FREE = 100 * 1024 * 1024; // 저장 공간을 최소 이만큼은 남겨 둬요
const KEEP_FREE_VIDEO = 300 * 1024 * 1024; // 영상은 더 일찍 멈춰서 사진 자리를 남겨 둬요
const MAX_TRY = 3; // 예전 사진은 봇이 켜질 때마다 한 번씩, 최대 3번까지 시도
const HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const MIME = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', heic: 'image/heic', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' };
const NAME_RE = /^[a-f0-9]{16}\.(webp|jpg|png|gif|heic|mp4|mov|webm)$/;
const IMG_EXT = /\.(png|jpe?g|webp|gif|heic|heif|avif|bmp)$/i;
const VID_EXT = /\.(mp4|mov|m4v|webm)$/i;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const dirOf = (purchaseId) => path.join(DIR, String(Number(purchaseId)));
const isPhoto = (f) => !!f && (f.image === true || IMG_EXT.test(f.name || ''));
const isVideo = (f) => !!f && (f.video === true || VID_EXT.test(f.name || ''));
// f.photo = 저장된 파일 이름 (사진·영상 둘 다), f.gone = 디스코드에서 지워짐, f.skip = 너무 커서 저장 안 함
const isPending = (f) => (isPhoto(f) || isVideo(f)) && !f.photo && !f.gone && !f.skip && !!f.url;
const photosFirst = (a, b) => Number(isVideo(a)) - Number(isVideo(b));

// ---------- 저장 공간 ----------
async function freeBytes() {
    try {
        const s = await fs.promises.statfs(DIR);
        return s.bavail * s.bsize;
    } catch (_) {
        return Infinity; // 확인할 수 없는 환경이면 막지 않아요
    }
}
const fullWarned = {};
async function hasRoom(video) {
    const free = await freeBytes();
    if (free > (video ? KEEP_FREE_VIDEO + MAX_VIDEO : KEEP_FREE)) return true;
    const what = video ? '영상' : '사진';
    if (Date.now() - (fullWarned[what] || 0) > 60 * 60 * 1000) {
        fullWarned[what] = Date.now();
        console.warn(`[사진] ⚠️ 저장 공간이 ${Math.round(free / 1048576)}MB밖에 안 남아서 ${what} 저장을 멈췄어요. Railway에서 Volume 용량을 늘려 주세요.`);
    }
    return false;
}

// ---------- 사진 받기 · 줄이기 ----------
// 파일 이름이 아니라 실제 내용으로 종류를 확인해요
function sniff(b) {
    if (!b || b.length < 12) return null;
    const a = (s, e) => b.toString('latin1', s, e);
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
    if (a(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
    if (a(0, 4) === 'RIFF' && a(8, 12) === 'WEBP') return 'webp';
    if (a(0, 4) === 'GIF8') return 'gif';
    if (a(4, 8) === 'ftyp' && /^(heic|heix|hevc|mif1|msf1)$/.test(a(8, 12))) return 'heic';
    return null;
}

class HttpError extends Error {
    constructor(status) {
        super(`HTTP ${status}`);
        this.status = status;
    }
}
// 다시 해 봐도 똑같이 안 되는 경우 (재시도 안 함)
class SkipError extends Error {}
async function open(url, max, ms) {
    if (!HOSTS.has(new URL(url).hostname)) throw new SkipError('디스코드 파일 주소가 아니에요');
    const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new HttpError(r.status);
    if (Number(r.headers.get('content-length')) > max) {
        if (r.body) await r.body.cancel().catch(() => {});
        throw new SkipError('파일이 너무 커요');
    }
    return r;
}
async function download(url) {
    const r = await open(url, MAX_DOWN, 30000);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_DOWN) throw new SkipError('파일이 너무 커요');
    return buf;
}
function sniffVideo(b) {
    if (!b || b.length < 12) return null;
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
    if (b.toString('latin1', 4, 8) === 'ftyp') return b.toString('latin1', 8, 12) === 'qt  ' ? 'mov' : 'mp4';
    return null;
}
// 영상은 커서 메모리에 올리지 않고 바로 파일로 받아요 → 확장자
async function downloadVideo(url, tmp) {
    const r = await open(url, MAX_VIDEO, 180000);
    let size = 0;
    const limit = new Transform({
        transform(chunk, _, done) {
            size += chunk.length;
            done(size > MAX_VIDEO ? new SkipError('파일이 너무 커요') : null, chunk);
        },
    });
    await pipeline(Readable.fromWeb(r.body), limit, fs.createWriteStream(tmp));
    const fh = await fs.promises.open(tmp, 'r');
    try {
        const head = Buffer.alloc(12);
        await fh.read(head, 0, 12, 0);
        const ext = sniffVideo(head);
        if (!ext) throw new SkipError('영상 형식을 알 수 없어요');
        return ext;
    } finally {
        await fh.close();
    }
}

async function shrink(buf, px) {
    const kind = sniff(buf);
    if (kind === 'gif' || kind === 'heic' || (px && px > MAX_PX)) return kind ? { buf, ext: kind } : null;
    try {
        const { createCanvas, loadImage } = require('@napi-rs/canvas');
        const img = await loadImage(buf);
        const sc = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * sc)), h = Math.max(1, Math.round(img.height * sc));
        const cv = createCanvas(w, h);
        cv.getContext('2d').drawImage(img, 0, 0, w, h);
        const out = await cv.encode('webp', QUALITY);
        if (out.length < buf.length || !kind) return { buf: out, ext: 'webp' };
    } catch (_) {
        /* 못 줄이면 원본을 저장해요 */
    }
    return kind ? { buf, ext: kind } : null;
}

// ---------- 파일 하나 저장 ----------
// 결과: 'ok' | 'gone'(디스코드에서 이미 지워짐) | 'full'(공간 부족) | 'skip'(너무 큼 등) | 'fail'
async function saveOne(purchaseId, f, url, fresh) {
    const video = isVideo(f);
    if (!(await hasRoom(video))) return 'full';
    const dir = dirOf(purchaseId);
    const id = crypto.randomBytes(8).toString('hex');
    const tmp = path.join(dir, `${id}.tmp`);
    try {
        await fs.promises.mkdir(dir, { recursive: true });
        let ext;
        if (video) ext = await downloadVideo(url, tmp);
        else {
            const r = await shrink(await download(url), f.px);
            if (!r) throw new SkipError('사진 형식을 알 수 없어요');
            await fs.promises.writeFile(tmp, r.buf);
            ext = r.ext;
        }
        await fs.promises.rename(tmp, path.join(dir, `${id}.${ext}`));
        f.photo = `${id}.${ext}`;
        delete f.err;
        delete f.tries;
        return 'ok';
    } catch (e) {
        await fs.promises.rm(tmp, { force: true }).catch(() => {});
        await fs.promises.rmdir(dir).catch(() => {}); // 빈 폴더면 정리
        if (fresh && (e.status === 404 || e.status === 403)) {
            f.gone = true;
            return 'gone';
        }
        if (e.code === 'ENOSPC') return 'full';
        f.err = String(e.message).slice(0, 80);
        if (e instanceof SkipError) {
            f.skip = true;
            return 'skip';
        }
        return 'fail';
    }
}

// 사진 여러 장을 한꺼번에 처리하면 메모리를 많이 써서, 한 장씩 차례로 해요
let chain = Promise.resolve();
function enqueue(job) {
    const p = chain.then(job);
    chain = p.catch(() => {});
    return p;
}

const filesOf = (p) => (p && p.chat && Array.isArray(p.chat.messages) ? p.chat.messages.flatMap((m) => m.files || []) : []);

// 방금 지급완료한 구매의 사진·영상 저장 (지급완료를 기다리게 하지 않아요)
function savePurchase(purchaseId) {
    return enqueue(async () => {
        const list = filesOf(store.getPurchase(purchaseId)).filter(isPending).sort(photosFirst);
        if (!list.length) return { ok: 0, total: 0 };
        let ok = 0;
        for (const f of list) {
            let r = await saveOne(purchaseId, f, f.url, true);
            for (let k = 0; r === 'fail' && k < 2; k++) {
                await wait(3000);
                r = await saveOne(purchaseId, f, f.url, true);
            }
            if (r === 'ok') ok++;
            if (r === 'full' && !isVideo(f)) break;
        }
        finish(purchaseId);
        const errs = [...new Set(list.map((f) => f.err).filter(Boolean))].join(', ');
        console.log(`[사진] 구매 ${store.purchaseCode(purchaseId)} 사진·영상 ${ok}/${list.length}개 저장${errs ? ` (실패: ${errs})` : ''}`);
        return { ok, total: list.length };
    });
}
// 저장하는 사이에 구매로그가 삭제됐으면 파일도 같이 지워요
function finish(purchaseId) {
    const p = store.getPurchase(purchaseId);
    if (p) store.setPurchaseExtra(purchaseId, { chat: p.chat });
    else remove(purchaseId);
}

// ---------- 예전 구매로그 사진 ----------
// 만료된 디스코드 링크를 새 링크로 바꿔요 (사진이 디스코드에 남아 있을 때만 열려요)
async function refreshUrls(client, urls) {
    const r = await client.rest.post('/attachments/refresh-urls', { body: { attachment_urls: urls } });
    return new Map(((r && r.refreshed_urls) || []).map((x) => [x.original, x.refreshed]));
}
// 파일 하나씩 줄을 서게 해서, 그 사이에 지급완료된 새 구매가 있으면 먼저 저장돼요
async function backfill(client) {
    const todo = [];
    for (const p of store.allPurchases().slice().reverse()) {
        for (const f of filesOf(p)) if (isPending(f) && (f.tries || 0) < MAX_TRY) todo.push({ id: p.id, f });
    }
    todo.sort((a, b) => photosFirst(a.f, b.f)); // 사진부터, 최근 것부터
    const sum = { ok: 0, gone: 0, skip: 0, fail: 0, full: 0, total: todo.length };
    if (!todo.length) return sum;
    console.log(`[사진] 예전 구매로그 사진·영상 ${todo.length}개를 저장해 볼게요`);
    for (let i = 0; i < todo.length; i += 50) {
        const part = todo.slice(i, i + 50);
        let fresh = new Map();
        try {
            fresh = await refreshUrls(client, [...new Set(part.map((x) => x.f.url))]);
        } catch (e) {
            console.error('[사진] 링크 새로 받기 실패:', e.message);
        }
        for (const { id, f } of part) {
            await enqueue(async () => {
                if (!store.getPurchase(id) || !isPending(f)) return;
                const url = fresh.get(f.url);
                const r = await saveOne(id, f, url || f.url, !!url);
                sum[r]++;
                if (r === 'fail') f.tries = (f.tries || 0) + 1;
                finish(id);
            });
            await wait(150);
        }
    }
    console.log(`[사진] 예전 사진·영상: 저장 ${sum.ok}개 / 이미 지워짐 ${sum.gone}개 / 너무 큼 ${sum.skip}개 / 실패 ${sum.fail}개${sum.full ? ` / 공간 부족 ${sum.full}개` : ''}`);
    return sum;
}

// ---------- 보기 · 삭제 ----------
// 사이트에서 파일 하나 열기 → { path, mime } (없으면 null)
function find(purchaseId, name) {
    const m = NAME_RE.exec(String(name || ''));
    if (!m) return null;
    const fp = path.join(dirOf(purchaseId), name);
    return fs.existsSync(fp) ? { path: fp, mime: MIME[m[1]] } : null;
}
// 구매로그를 삭제하면 사진·영상도 같이 지워요
function remove(purchaseId) {
    if (!Number(purchaseId)) return;
    try {
        fs.rmSync(dirOf(purchaseId), { recursive: true, force: true });
    } catch (e) {
        console.error('[사진] 삭제 실패:', e.message);
    }
}

// 받던 중에 봇이 꺼져서 남은 임시 파일 정리
function cleanTmp() {
    try {
        for (const d of fs.readdirSync(DIR, { withFileTypes: true })) {
            if (!d.isDirectory()) continue;
            for (const n of fs.readdirSync(path.join(DIR, d.name))) if (n.endsWith('.tmp')) fs.rmSync(path.join(DIR, d.name, n), { force: true });
        }
    } catch (e) {
        console.error('[사진] 임시 파일 정리 실패:', e.message);
    }
}

function init(client) {
    try {
        fs.mkdirSync(DIR, { recursive: true });
    } catch (e) {
        console.error('[사진] 저장 폴더를 만들 수 없어요:', e.message);
        return;
    }
    cleanTmp();
    if (!store.persistent) {
        console.warn('[사진] ⚠️ Railway Volume이 없어서 재배포하면 저장한 사진·영상이 사라져요!');
    } else {
        freeBytes().then((b) => console.log(`[사진] 영구 저장 준비 완료 - ${DIR}${b === Infinity ? '' : ` (남은 공간 ${(b / 1073741824).toFixed(1)}GB)`}`));
    }
    setTimeout(() => backfill(client).catch((e) => console.error('[사진] 예전 사진 저장 오류:', e.message)), 20000).unref();
}

module.exports = { init, savePurchase, backfill, find, remove };
