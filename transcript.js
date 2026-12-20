// ==================== 티켓 대화 기록 이미지 ====================
// 티켓이 닫히거나 삭제될 때 대화를 디스코드 화면처럼 이미지로 그려서
// 정해 둔 채널에 올려요. (검색용 HTML 파일도 같이 올려요)
//
//   /기록채널 종류:구매 티켓|진행자 신청 티켓 채널:#채널   → 올릴 채널 정하기
//   /기록채널 종류:...                                    → (채널 비우면) 지금 설정 보기 / 끄기는 '끄기:예'
//   $기록채널 구매 #채널  /  $기록채널 진행자 #채널  /  $기록채널 구매 끄기

const fs = require('fs');
const path = require('path');
const {
    SlashCommandBuilder, PermissionFlagsBits, ChannelType, AttachmentBuilder, MessageFlags,
    ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, FileBuilder,
    ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const store = require('./store');

const FILE = path.join(store.DATA_DIR, 'transcript.json');
const KIND_LABEL = { purchase: '구매 티켓', seller: '진행자 신청 티켓' };
let cfg = { purchase: null, seller: null };
let client = null;
let isAdmin = () => false;

try {
    if (fs.existsSync(FILE)) cfg = { ...cfg, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
} catch (e) {
    console.error('[기록] 설정을 못 읽었어요:', e.message);
}
function saveCfg() {
    try {
        fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(cfg));
        fs.renameSync(`${FILE}.tmp`, FILE);
    } catch (e) {
        console.error('[기록] 설정 저장 실패:', e.message);
    }
}
const channelOf = (kind) => cfg[kind] || null;

// ---------- 폰트 ----------
let fontsOk = null;
function fonts() {
    if (fontsOk !== null) return fontsOk;
    try {
        const { GlobalFonts } = require('@napi-rs/canvas');
        const files = fs.readdirSync(__dirname).filter((f) => /\.(otf|ttf)$/i.test(f));
        const bold = files.find((f) => /bold/i.test(f));
        const reg = files.find((f) => /regular/i.test(f)) || bold;
        fontsOk = !!(bold && GlobalFonts.registerFromPath(path.join(__dirname, bold), 'TRB') && GlobalFonts.registerFromPath(path.join(__dirname, reg), 'TR'));
    } catch (_) {
        fontsOk = false;
    }
    return fontsOk;
}
const F = (size, bold = false) => `${size}px ${bold ? 'TRB' : 'TR'}, sans-serif`;
// 폰트에 없는 이모지·특수문자는 빼요 (네모로 깨지지 않게)
const clean = (t) =>
    String(t || '')
        .replace(/<a?:(\w+):\d+>/g, ':$1:')
        .normalize('NFKC')
        .replace(/[\u{10000}-\u{10FFFF}\u2600-\u27BF\uFE00-\uFE0F\u200B-\u200F\u2060]/gu, '');

// ---------- 메시지 모으기 ----------
const IMG_EXT = /\.(png|jpe?g|webp|gif)$/i;
async function collect(channel, max = 1000) {
    const all = [];
    let before;
    for (let i = 0; i < Math.ceil(max / 100); i++) {
        const batch = await channel.messages.fetch({ limit: 100, before }).catch(() => null);
        if (!batch || !batch.size) break;
        all.push(...batch.values());
        before = batch.last().id;
    }
    all.reverse();
    return all.map((m) => {
        const embeds = [];
        for (const e of m.embeds || []) {
            const t = [e.title, e.description].filter(Boolean).join('\n');
            const fields = (e.fields || []).map((f) => `${f.name}: ${f.value}`).join('\n');
            const body = [t, fields].filter(Boolean).join('\n');
            if (body) embeds.push({ color: e.color, text: body });
        }
        // 컴포넌트 V2 패널 글자
        const walk = (c, out) => {
            if (!c) return;
            const d = c.data || c;
            if (typeof d.content === 'string') out.push(d.content);
            for (const ch of c.components || d.components || []) walk(ch, out);
            if (c.accessory) walk(c.accessory, out);
        };
        const v2 = [];
        for (const c of m.components || []) walk(c, v2);
        if (v2.length) embeds.push({ color: 0xffb6c1, text: v2.join('\n') });
        return {
            ts: m.createdTimestamp,
            authorId: m.author.id,
            name: (m.member && m.member.displayName) || m.author.globalName || m.author.username,
            bot: !!m.author.bot,
            avatar: m.author.displayAvatarURL({ extension: 'png', size: 64 }),
            text: m.cleanContent || m.content || '',
            embeds,
            files: [...m.attachments.values()].map((a) => ({ name: a.name || 'file', url: a.url, size: a.size || 0, image: (a.contentType || '').startsWith('image/') || IMG_EXT.test(a.name || '') })),
        };
    }).filter((x) => x.text || x.embeds.length || x.files.length);
}

async function fetchImage(url, maxBytes = 8 * 1024 * 1024) {
    try {
        const { loadImage } = require('@napi-rs/canvas');
        const r = await fetch(url);
        if (!r.ok) return null;
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > maxBytes) return null;
        return await loadImage(buf);
    } catch (_) {
        return null;
    }
}

// ---------- 그리기 ----------
const W = 1000, PAD = 36, AV = 44, GAPX = 16;
const TX = PAD + AV + GAPX; // 글 시작 x
const TW = W - TX - PAD; // 글 폭
const PAGE_MAX = 5200; // 한 장 최대 높이

function wrapper() {
    const { createCanvas } = require('@napi-rs/canvas');
    const m = createCanvas(10, 10).getContext('2d');
    return (text, font, width) => {
        m.font = font;
        const out = [];
        for (const para of String(text).split('\n')) {
            let line = '';
            for (const ch of para) {
                if (m.measureText(line + ch).width > width && line) {
                    const sp = line.lastIndexOf(' ');
                    if (sp > 0 && sp > line.length - 20) {
                        out.push(line.slice(0, sp));
                        line = line.slice(sp + 1) + ch;
                    } else {
                        out.push(line);
                        line = ch;
                    }
                } else line += ch;
            }
            out.push(line);
        }
        return out;
    };
}

// 메시지 하나의 레이아웃 (높이 계산)
function layoutMsg(m, wrap, showHead, opts) {
    const L = { m, showHead, parts: [] };
    let h = showHead ? 30 : 4;
    if (m.text) {
        const lines = wrap(clean(m.text), F(20), TW).slice(0, 80);
        L.parts.push({ type: 'text', lines, y: h });
        h += lines.length * 29;
    }
    for (const e of m.embeds) {
        const lines = wrap(clean(e.text), F(17), TW - 34).slice(0, 40);
        const eh = 20 + lines.length * 25;
        L.parts.push({ type: 'embed', lines, color: e.color, y: h + 6, h: eh });
        h += eh + 12;
    }
    for (const f of m.files) {
        if (f.image && f.img && opts.images) {
            const sc = Math.min(1, 360 / f.img.width, 260 / f.img.height);
            const iw = Math.round(f.img.width * sc), ih = Math.round(f.img.height * sc);
            L.parts.push({ type: 'img', img: f.img, y: h + 8, w: iw, h: ih });
            h += ih + 12;
        } else {
            L.parts.push({ type: 'file', name: f.name, size: f.size, y: h + 8 });
            h += 52;
        }
    }
    L.h = h + (showHead ? 14 : 6);
    return L;
}

const two = (n) => String(n).padStart(2, '0');
const kst = (ms) => {
    const d = new Date(ms + 9 * 3600e3);
    return `${d.getUTCFullYear()}.${two(d.getUTCMonth() + 1)}.${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
};
const sizeTxt = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(b / 1024))}KB`);
const hex = (c) => (c ? `#${c.toString(16).padStart(6, '0')}` : '#ffb6c1');

/**
 * @param messages collect() 결과
 * @param header { title, lines: [[이름, 값], ...] }
 * @param opts { images: 사진 첨부를 그림으로 넣을지 }
 * @returns PNG Buffer 배열
 */
async function render(messages, header, opts = { images: true }) {
    const { createCanvas } = require('@napi-rs/canvas');
    fonts();
    const wrap = wrapper();
    // 프로필 · 첨부 사진 미리 받기
    const avatars = new Map();
    for (const m of messages) if (!avatars.has(m.authorId)) avatars.set(m.authorId, fetchImage(m.avatar, 1024 * 1024));
    for (const [k, p] of avatars) avatars.set(k, await p);
    if (opts.images) {
        let n = 0;
        for (const m of messages) for (const f of m.files) if (f.image && n < 40) {
            f.img = await fetchImage(f.url);
            n++;
        }
    }

    // 레이아웃
    const items = [];
    let prev = null;
    for (const m of messages) {
        const showHead = !prev || prev.authorId !== m.authorId || m.ts - prev.ts > 5 * 60 * 1000;
        items.push(layoutMsg(m, wrap, showHead, opts));
        prev = m;
    }
    const headLines = header.lines || [];
    const HEAD_H = 80 + headLines.length * 30 + 26;

    // 페이지 나누기
    const pages = [];
    let cur = [], hh = HEAD_H;
    for (const it of items) {
        if (cur.length && hh + it.h > PAGE_MAX) {
            pages.push(cur);
            cur = [];
            hh = 90;
        }
        cur.push(it);
        hh += it.h;
    }
    pages.push(cur);

    const out = [];
    pages.forEach((page, pi) => {
        const first = pi === 0;
        const top = first ? HEAD_H : 90;
        const H = top + page.reduce((n, it) => n + it.h, 0) + 70;
        const cv = createCanvas(W, H);
        const g = cv.getContext('2d');
        g.fillStyle = '#313338';
        g.fillRect(0, 0, W, H);
        const txt = (t, x, y, font, color, align = 'left') => {
            g.font = font;
            g.fillStyle = color;
            g.textAlign = align;
            g.textBaseline = 'top';
            g.fillText(t, x, y);
            g.textAlign = 'left';
        };
        const rr = (x, y, w, h, r, c) => {
            g.fillStyle = c;
            g.beginPath();
            g.roundRect(x, y, w, h, r);
            g.fill();
        };

        // 헤더
        if (first) {
            rr(PAD - 12, 20, W - PAD * 2 + 24, HEAD_H - 34, 18, '#2b2d31');
            txt(clean(header.title || '티켓 기록'), PAD + 8, 40, F(30, true), '#f2f3f5');
            headLines.forEach(([k, v], i) => {
                txt(k, PAD + 8, 90 + i * 30, F(18, true), '#b5bac1');
                txt(clean(v).slice(0, 80), PAD + 130, 90 + i * 30, F(18), '#dbdee1');
            });
        } else {
            txt(`${clean(header.title || '티켓 기록')} (이어서 ${pi + 1}/${pages.length})`, PAD, 36, F(22, true), '#b5bac1');
        }

        let y = top;
        for (const it of page) {
            const m = it.m;
            if (it.showHead) {
                const av = avatars.get(m.authorId);
                g.save();
                g.beginPath();
                g.arc(PAD + AV / 2, y + 6 + AV / 2, AV / 2, 0, Math.PI * 2);
                g.clip();
                if (av) g.drawImage(av, PAD, y + 6, AV, AV);
                else {
                    g.fillStyle = '#5865f2';
                    g.fillRect(PAD, y + 6, AV, AV);
                }
                g.restore();
                const name = clean(m.name).slice(0, 30) || '(알 수 없음)';
                txt(name, TX, y + 4, F(20, true), m.bot ? '#a5b4ff' : '#f2f3f5');
                g.font = F(20, true);
                let nx = TX + g.measureText(name).width + 10;
                if (m.bot) {
                    rr(nx, y + 7, 40, 20, 5, '#5865f2');
                    txt('봇', nx + 20, y + 8, F(14, true), '#fff', 'center');
                    nx += 50;
                }
                txt(kst(m.ts), nx, y + 8, F(15), '#949ba4');
            }
            const base = y + (it.showHead ? 0 : 0);
            for (const p of it.parts) {
                if (p.type === 'text') p.lines.forEach((ln, k) => txt(ln, TX, base + p.y + k * 29, F(20), '#dbdee1'));
                else if (p.type === 'embed') {
                    rr(TX, base + p.y, TW, p.h, 8, '#2b2d31');
                    rr(TX, base + p.y, 5, p.h, 3, hex(p.color));
                    p.lines.forEach((ln, k) => txt(ln, TX + 20, base + p.y + 10 + k * 25, F(17), '#dbdee1'));
                } else if (p.type === 'img') {
                    g.save();
                    g.beginPath();
                    g.roundRect(TX, base + p.y, p.w, p.h, 8);
                    g.clip();
                    g.drawImage(p.img, TX, base + p.y, p.w, p.h);
                    g.restore();
                } else {
                    rr(TX, base + p.y, Math.min(TW, 460), 42, 8, '#2b2d31');
                    txt(`첨부 · ${clean(p.name).slice(0, 40)}`, TX + 14, base + p.y + 10, F(17, true), '#00a8fc');
                    if (p.size) txt(sizeTxt(p.size), TX + Math.min(TW, 460) - 14, base + p.y + 12, F(15), '#949ba4', 'right');
                }
            }
            y += it.h;
        }
        txt(`메시지 ${messages.length}개 · ${kst(Date.now())} 기록 · ${pi + 1}/${pages.length}`, W / 2, H - 46, F(15), '#949ba4', 'center');
        out.push(cv.toBuffer('image/png'));
    });
    return out;
}

// 검색용 HTML
function html(messages, header) {
    const e = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const rows = messages.map((m) => `<div class="m"><b>${e(m.name)}</b>${m.bot ? ' <i>봇</i>' : ''} <span>${kst(m.ts)}</span><div>${e(m.text).replace(/\n/g, '<br>')}</div>${m.embeds.map((x) => `<blockquote>${e(x.text).replace(/\n/g, '<br>')}</blockquote>`).join('')}${m.files.map((f) => `<div class="f">첨부: <a href="${e(f.url)}">${e(f.name)}</a></div>`).join('')}</div>`).join('');
    return `<!doctype html><meta charset="utf-8"><title>${e(header.title)}</title><style>body{font-family:sans-serif;background:#313338;color:#dbdee1;max-width:900px;margin:auto;padding:20px}.m{padding:8px 0;border-bottom:1px solid #3f4147}span{color:#949ba4;font-size:12px}i{background:#5865f2;color:#fff;font-style:normal;font-size:11px;padding:1px 5px;border-radius:4px}blockquote{border-left:4px solid #ffb6c1;background:#2b2d31;margin:6px 0;padding:8px 12px}a{color:#00a8fc}</style><h1>${e(header.title)}</h1>${(header.lines || []).map(([k, v]) => `<div>${e(k)}: ${e(v)}</div>`).join('')}<hr>${rows}`;
}

// ---------- V2 기록 패널 (이전 / 다음 페이지) ----------
const PAGES_FILE = path.join(store.DATA_DIR, 'transcript-pages.json');
let pagesMeta = {};
try {
    if (fs.existsSync(PAGES_FILE)) pagesMeta = JSON.parse(fs.readFileSync(PAGES_FILE, 'utf8'));
} catch (_) {}
function savePages() {
    const keys = Object.keys(pagesMeta);
    if (keys.length > 800) for (const k of keys.slice(0, keys.length - 800)) delete pagesMeta[k];
    try {
        fs.writeFileSync(`${PAGES_FILE}.tmp`, JSON.stringify(pagesMeta));
        fs.renameSync(`${PAGES_FILE}.tmp`, PAGES_FILE);
    } catch (_) {}
}
const MAX_PAGES = 9; // 이미지 9장 + HTML 1개 (디스코드 첨부 최대 10개)

function recordPanel(meta, page) {
    const total = meta.total;
    const text = (t) => new TextDisplayBuilder().setContent(t);
    const head = (meta.lines || []).map(([k, v]) => `**${k}** · ${String(v).slice(0, 80)}`).join('\n');
    const c = new ContainerBuilder()
        .setAccentColor(0xffb6c1)
        .addTextDisplayComponents(text(`## ${clean(meta.title).slice(0, 80)}\n${head}`))
        .addSeparatorComponents(new SeparatorBuilder())
        .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${meta.name}-${page}.png`)))
        .addTextDisplayComponents(text(`-# ${page} / ${total} 페이지 · 메시지 ${meta.count}개${meta.cut ? ` · 너무 길어서 앞 ${total}페이지만 담았어요 (전체는 HTML 파일)` : ''}`));
    if (total > 1) {
        c.addActionRowComponents(
            new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`tr_pg:${page - 1}`).setLabel('이전 페이지').setStyle(ButtonStyle.Secondary).setDisabled(page <= 1),
                new ButtonBuilder().setCustomId('tr_pg:count').setLabel(`${page} / ${total}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
                new ButtonBuilder().setCustomId(`tr_pg:${page + 1}`).setLabel('다음 페이지 확인하기').setStyle(ButtonStyle.Primary).setDisabled(page >= total)
            )
        );
    }
    c.addSeparatorComponents(new SeparatorBuilder()).addFileComponents(new FileBuilder().setURL(`attachment://${meta.name}.html`));
    return c;
}

/**
 * 티켓 기록을 정해 둔 채널에 올려요 (V2 패널 · 페이지 넘기기). 채널이 안 정해져 있으면 아무것도 안 해요.
 * 메시지는 미리 모아서 넘겨 주세요 (채널이 곧 지워질 수 있어서).
 * @returns { channelId, ids }
 */
async function post(guild, kind, messages, header, opts = {}) {
    const chId = channelOf(kind);
    if (!chId || !messages || !messages.length) return { channelId: null, ids: [] };
    const ch = guild.channels.cache.get(chId) || (await guild.channels.fetch(chId).catch(() => null));
    if (!ch || !ch.isTextBased()) return { channelId: null, ids: [] };
    try {
        let pngs = await render(messages, header, { images: opts.images !== false });
        const cut = pngs.length > MAX_PAGES;
        if (cut) pngs = pngs.slice(0, MAX_PAGES);
        const name = (String(header.file || 'ticket').replace(/[^\w-]/g, '') || 'ticket').slice(0, 40);
        const meta = { title: header.title || '티켓 기록', lines: header.lines || [], total: pngs.length, count: messages.length, name, cut };
        const files = pngs.map((b, k) => new AttachmentBuilder(b, { name: `${name}-${k + 1}.png` }));
        files.push(new AttachmentBuilder(Buffer.from(html(messages, header), 'utf8'), { name: `${name}.html` }));
        const msg = await ch.send({ components: [recordPanel(meta, 1)], files, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
        pagesMeta[msg.id] = meta;
        savePages();
        return { channelId: chId, ids: [msg.id] };
    } catch (e) {
        console.error('[기록] 기록 패널 실패:', e);
        return { channelId: null, ids: [] };
    }
}

async function onPage(i) {
    const meta = pagesMeta[i.message.id];
    const page = parseInt(i.customId.split(':')[1], 10);
    if (!meta || isNaN(page)) return i.reply({ content: '이 기록의 페이지 정보를 찾을 수 없어요. HTML 파일로 확인해 주세요.', flags: MessageFlags.Ephemeral });
    return i.update({ components: [recordPanel(meta, Math.max(1, Math.min(meta.total, page)))] });
}

// ---------- 티켓툴 봇 티켓 (closed-번호 채널이 지워지면 기록) ----------
// 티켓툴은 닫을 때 이름을 closed-번호 로 바꾸고, 지울 때 채널을 통째로 없애요.
// 지워진 뒤엔 대화를 못 읽어서, 닫혀 있는 동안 대화를 미리 저장해 둬요.
const CLOSED_RE = /^closed-\d+/i;
const CACHE_DIR = path.join(store.DATA_DIR, 'tt-transcripts');
try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
} catch (_) {}
const cachePath = (id) => path.join(CACHE_DIR, `${id}.json`);
const cacheT = new Map();
// 구매로그 봇이 직접 만든 티켓은 닫을 때 따로 기록하니까 빼요
const isOwnTicket = (id) => typeof store.findTicket === 'function' && !!store.findTicket(id);
function scheduleCache(channel, delay = 1500) {
    if (!channel || !CLOSED_RE.test(channel.name || '') || isOwnTicket(channel.id)) return;
    clearTimeout(cacheT.get(channel.id));
    cacheT.set(channel.id, setTimeout(() => cacheChannel(channel).catch((e) => console.error('[기록] 저장 실패:', e.message)), delay));
}
async function cacheChannel(channel) {
    cacheT.delete(channel.id);
    const msgs = await collect(channel);
    if (!msgs.length || !channel.guild.channels.cache.has(channel.id)) return;
    fs.writeFileSync(cachePath(channel.id), JSON.stringify({ name: channel.name, guildId: channel.guild.id, created: channel.createdTimestamp, msgs }));
}
async function onChannelDelete(channel) {
    const file = cachePath(channel.id);
    if (!fs.existsSync(file)) return;
    let data;
    try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
        return;
    }
    fs.rmSync(file, { force: true });
    const guild = client.guilds.cache.get(data.guildId);
    if (!guild || !channelOf('purchase')) return;
    const people = [...new Set(data.msgs.filter((m) => !m.bot).map((m) => m.name))].slice(0, 6).join(', ');
    const num = (data.name.match(/\d+/) || [''])[0];
    await post(guild, 'purchase', data.msgs, {
        title: `티켓 기록 · ${data.name}`,
        file: `closed-${num}`,
        lines: [
            ['채널', data.name],
            ['열린 시간', kst(data.created || data.msgs[0].ts)],
            ['삭제된 시간', kst(Date.now())],
            ['참여자', people || '-'],
        ],
    });
}
async function scanClosed() {
    for (const g of client.guilds.cache.values()) {
        for (const ch of g.channels.cache.values()) {
            if (ch.isTextBased && ch.isTextBased() && CLOSED_RE.test(ch.name || '') && !fs.existsSync(cachePath(ch.id))) {
                await cacheChannel(ch).catch(() => {});
            }
        }
    }
}

// ---------- 명령어 ----------
function commands() {
    return [
        new SlashCommandBuilder()
            .setName('기록채널')
            .setDescription('[관리자] 티켓이 닫힐 때 대화 기록 이미지를 올릴 채널을 정해요')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addStringOption((o) => o.setName('종류').setDescription('어떤 티켓의 기록인지').setRequired(true).addChoices({ name: '구매 티켓', value: 'purchase' }, { name: '진행자 신청 티켓', value: 'seller' }))
            .addChannelOption((o) => o.setName('채널').setDescription('기록을 올릴 채널 (비우면 지금 설정을 보여줘요)').addChannelTypes(ChannelType.GuildText).setRequired(false))
            .addBooleanOption((o) => o.setName('끄기').setDescription('예: 이 종류의 기록 이미지를 꺼요').setRequired(false)),
    ];
}
function setKind(kind, chId) {
    cfg[kind] = chId || null;
    saveCfg();
}
const statusText = () => Object.entries(KIND_LABEL).map(([k, t]) => `• ${t}: ${cfg[k] ? `<#${cfg[k]}>` : '꺼짐'}`).join('\n');

async function handle(i) {
    if (i.isButton() && i.customId.startsWith('tr_pg:')) {
        await onPage(i);
        return true;
    }
    if (!i.isChatInputCommand() || i.commandName !== '기록채널') return false;
    if (!isAdmin(i.member)) {
        await i.reply({ content: '관리자만 쓸 수 있어요.', flags: MessageFlags.Ephemeral });
        return true;
    }
    const kind = i.options.getString('종류');
    const ch = i.options.getChannel('채널');
    const off = i.options.getBoolean('끄기');
    if (off) setKind(kind, null);
    else if (ch) setKind(kind, ch.id);
    const head = off ? `${KIND_LABEL[kind]} 기록 이미지를 껐어요.` : ch ? `${KIND_LABEL[kind]} 기록을 ${ch} 에 올릴게요.` : '지금 설정이에요.';
    await i.reply({ content: `${head}\n${statusText()}\n-# 진행자 신청 티켓 기록은 개인정보가 있어서 사진 첨부는 그림 대신 파일 이름만 넣고, 진행자 기간이 끝나면 자동으로 지워요.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    return true;
}

// $기록채널 구매 #채널 / $기록채널 진행자 끄기
async function handleMessage(message) {
    if (!message.content.startsWith('$기록채널') || !message.guild) return false;
    const r = (t) => message.reply({ content: t, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
    if (!isAdmin(message.member)) {
        await r('관리자만 쓸 수 있어요.');
        return true;
    }
    const [, kindWord, target] = message.content.trim().split(/\s+/);
    const kind = { 구매: 'purchase', 구매티켓: 'purchase', 진행자: 'seller', 진행자신청: 'seller', 셀러: 'seller' }[kindWord];
    if (!kind) {
        await r(`사용법: \`$기록채널 구매 #채널\` · \`$기록채널 진행자 #채널\` · \`$기록채널 구매 끄기\`\n${statusText()}`);
        return true;
    }
    if (target === '끄기') {
        setKind(kind, null);
        await r(`${KIND_LABEL[kind]} 기록 이미지를 껐어요.\n${statusText()}`);
        return true;
    }
    const ch = message.mentions.channels.first() || (target && message.guild.channels.cache.get(target.replace(/\D/g, '')));
    if (!ch) {
        await r(`채널을 멘션해 주세요. 예: \`$기록채널 ${kindWord} #기록\`\n${statusText()}`);
        return true;
    }
    setKind(kind, ch.id);
    await r(`${KIND_LABEL[kind]} 기록을 ${ch} 에 올릴게요.\n${statusText()}`);
    return true;
}

function init(c, opts = {}) {
    client = c;
    if (opts.isAdmin) isAdmin = opts.isAdmin;
    // 티켓툴 티켓: 닫히면(이름이 closed-번호) 대화 저장 → 지워지면 기록 올리기
    c.on('channelUpdate', (oldCh, ch) => {
        if (CLOSED_RE.test(ch.name || '') && !CLOSED_RE.test(oldCh.name || '')) scheduleCache(ch, 3000);
    });
    c.on('messageCreate', (m) => {
        if (m.channel && CLOSED_RE.test(m.channel.name || '')) scheduleCache(m.channel);
    });
    c.on('channelDelete', (ch) => {
        clearTimeout(cacheT.get(ch.id));
        onChannelDelete(ch).catch((e) => console.error('[기록] 삭제 기록 실패:', e.message));
    });
    setTimeout(() => scanClosed().catch((e) => console.error('[기록] 닫힌 티켓 저장 실패:', e.message)), 15000);
}

module.exports = { init, commands, handle, handleMessage, collect, render, post, channelOf, __test: { html } };
