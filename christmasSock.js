// 크리스마스 양말 걸기 이벤트 (컴포넌트 V2)
// - /양말설정 (관리자) : 설정 패널 하나에서 패널 · 선물 · 문구 · 공개시간 · 채널 전부 설정
// - 메인 패널 [양말 걸기] → DM 안내, 공개 시간이 되면 참여자 전원에게 선물 DM

const fs = require('fs');
const path = require('path');
const {
  SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle, ChannelType, MessageFlags,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  StringSelectMenuBuilder, ChannelSelectMenuBuilder, SectionBuilder, ThumbnailBuilder, parseEmoji,
  MediaGalleryBuilder, MediaGalleryItemBuilder,
} = require('discord.js');
const { renderPage, renderHangGif, pageCount, PER_PAGE } = require('./sockTree');
const { Worker } = require('worker_threads');
const os = require('os');

// 저장 위치는 다른 데이터(store.js)와 같은 폴더 (Railway Volume)
const { DATA_DIR } = require('./store');
const FILE = path.join(DATA_DIR, 'sock.json');

const V2 = MessageFlags.IsComponentsV2;
const EPH = MessageFlags.Ephemeral;

const DEFAULT = {
  revealAt: '2026-12-25T12:00:00.000Z', // 2026-12-25 21:00 (한국시간)
  revealed: false,
  revealing: false,
  closed: false,
  guildName: '',
  panel: { channelId: null, messageId: null },
  logChannelId: null,
  color: '#C0392B',
  showGifts: true,
  thumb: { mode: 'guild', url: '', file: '' }, // 오른쪽 위 사진: none / guild(서버 아이콘) / url / file(업로드)
  guildIcon: '',
  labels: {
    left: '🎄 크리스마스까지',
    reveal: '🎁 선물 공개',
    count: '🧦 걸린 양말',
    gifts: '산타가 준비한 선물',
    buttonEmoji: '🧦',
  },
  dmTitles: {
    hung: '🧦 양말이 걸렸어요',
    win: '🎁 양말 속 선물이 도착했어요',
    lose: '🧦 산타가 다녀갔어요',
    giftEmoji: '🎁',
  },
  replies: {
    hung: '🧦 양말을 걸었어요! DM을 확인해주세요.',
    already: '이미 양말을 걸었어요.\n크리스마스까지 `{left}` 남았어요.',
    waiting: '🧦 양말이 잘 걸려 있어요.\n크리스마스까지 `{left}` 남았어요.',
    none: '아직 양말을 안 걸었어요. 🧦 버튼을 눌러 걸어주세요!',
  },
  text: {
    title: '🎄 크리스마스 양말 걸기',
    description: '트리 옆에 양말을 걸어두면 크리스마스 밤에 산타가 선물을 넣어줘요.\n아래 버튼을 눌러 양말을 걸어주세요.',
    button: '양말 걸기',
    hungDm: '{user}님의 양말이 트리에 걸렸어요.\n산타는 `{time}`에 찾아와요.\n선물을 받으려면 DM을 꼭 열어두세요.',
    revealDm: '메리 크리스마스, {user}님!\n산타가 양말에 선물을 넣어두고 갔어요.',
    soldOut: '아쉽게도 이번엔 산타가 양말을 그냥 지나갔어요.\n참여해줘서 고마워요, 메리 크리스마스!',
  },
  gifts: [],        // { id, name, desc, count }  count = 당첨 인원
  participants: {}, // userId: { at, gift, delivered, dmFailed }
};

// ---------- 저장 ----------
const OLD_SOLDOUT = '산타가 준비한 선물이 모두 나가서 이번엔 빈 양말이에요.\n내년에 다시 찾아올게요.';

let data = load();

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const d = {
      ...DEFAULT, ...raw,
      panel: { ...DEFAULT.panel, ...(raw.panel || {}) },
      text: { ...DEFAULT.text, ...(raw.text || {}) },
      thumb: { ...DEFAULT.thumb, ...(raw.thumb || {}) },
      labels: { ...DEFAULT.labels, ...(raw.labels || {}) },
      dmTitles: { ...DEFAULT.dmTitles, ...(raw.dmTitles || {}) },
      replies: { ...DEFAULT.replies, ...(raw.replies || {}) },
    };
    if (d.text.title === '크리스마스 양말 걸기') d.text.title = DEFAULT.text.title;
    if (d.text.soldOut === OLD_SOLDOUT) d.text.soldOut = DEFAULT.text.soldOut;
    // 예전 형식(확률/수량) → 당첨 인원
    for (const g of d.gifts) {
      if (!Number.isInteger(g.count)) g.count = g.stock > 0 ? g.stock : 1;
      delete g.weight; delete g.stock;
    }
    return d;
  } catch {
    return JSON.parse(JSON.stringify(DEFAULT));
  }
}

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, FILE);
}

// ---------- 시간 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const revealMs = () => new Date(data.revealAt).getTime();
const isOver = () => data.revealed || data.revealing || Date.now() >= revealMs();

function kstParts(iso) {
  const d = new Date(new Date(iso).getTime() + 9 * 3600e3);
  return {
    y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(),
    h: d.getUTCHours(), mi: String(d.getUTCMinutes()).padStart(2, '0'),
  };
}
// 12월 25일 21:00
function kst(iso) {
  const p = kstParts(iso);
  return `${p.mo}월 ${p.d}일 ${p.h}:${p.mi}`;
}
// 2026-12-25 21:00 (입력 형식)
function kstInput(iso) {
  const p = kstParts(iso);
  return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')} ${String(p.h).padStart(2, '0')}:${p.mi}`;
}
function parseKST(input) {
  const m = String(input).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const p = (n) => String(n).padStart(2, '0');
  const d = new Date(`${m[1]}-${p(m[2])}-${p(m[3])}T${p(m[4])}:${m[5]}:00+09:00`);
  return isNaN(d) ? null : d;
}
// 크리스마스 = 공개 연도의 12월 25일 00:00 (한국시간)
function christmasMs() {
  const y = kstParts(data.revealAt).y;
  return Date.UTC(y, 11, 24, 15, 0, 0); // 12/25 00:00 KST = 12/24 15:00 UTC
}
const isChristmas = () => Date.now() >= christmasMs();
const unixOf = (ms) => Math.floor(ms / 1000);

// 3일 4시간 12분 (기본: 크리스마스까지)
function leftText(target = christmasMs()) {
  const ms = target - Date.now();
  if (ms <= 0) return target === christmasMs() ? '메리 크리스마스!' : '곧 도착';
  const m = Math.ceil(ms / 60000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  const out = [];
  if (d) out.push(`${d}일`);
  if (d || h) out.push(`${h}시간`);
  out.push(`${mm}분`);
  return out.join(' ');
}

function fill(text, userId) {
  return text
    .replaceAll('{user}', `<@${userId}>`)
    .replaceAll('{time}', kst(data.revealAt))
    .replaceAll('{left}', leftText())
    .replaceAll('{live}', `<t:${unixOf(christmasMs())}:R>`);
}

// ---------- 선물 (당첨 인원만큼 참여자 중에서 추첨) ----------
const totalWinners = () => data.gifts.reduce((n, g) => n + g.count, 0);

function shuffle(arr) {
  const crypto = require('crypto');
  for (let k = arr.length - 1; k > 0; k--) {
    const j = crypto.randomInt(k + 1);
    [arr[k], arr[j]] = [arr[j], arr[k]];
  }
  return arr;
}

// 아직 결과가 없는 참여자 전원을 한 번에 추첨 (결과는 바로 저장 → 재시작돼도 그대로)
function drawAll() {
  const ids = Object.keys(data.participants);
  if (ids.every((id) => data.participants[id].gift !== null && data.participants[id].gift !== undefined)) return;
  const taken = {};
  for (const id of ids) {
    const g = data.participants[id].gift;
    if (g) taken[g.name] = (taken[g.name] || 0) + 1;
  }
  const slots = [];
  for (const g of data.gifts) {
    const left = g.count - (taken[g.name] || 0);
    for (let k = 0; k < left; k++) slots.push({ name: g.name, desc: g.desc || '' });
  }
  const todo = shuffle(ids.filter((id) => data.participants[id].gift === null || data.participants[id].gift === undefined));
  shuffle(slots);
  todo.forEach((id, idx) => { data.participants[id].gift = slots[idx] || false; }); // false = 미당첨
  save();
}

// ---------- V2 도우미 ----------
const txt = (c) => new TextDisplayBuilder().setContent(c);
const sep = (big) => new SeparatorBuilder().setDivider(true)
  .setSpacing(big ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small);
const box = () => new ContainerBuilder().setAccentColor(parseInt(data.color.slice(1), 16));
const btn = (id, label, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const row = (...c) => new ActionRowBuilder().addComponents(...c);

// 오른쪽 위 사진
function thumbUrl() {
  const t = data.thumb;
  if (t.mode === 'guild') return data.guildIcon || null;
  if (t.mode === 'url') return t.url || null;
  if (t.mode === 'file' && t.file && fs.existsSync(path.join(DATA_DIR, t.file))) return `attachment://${t.file}`;
  return null;
}
function thumbFiles() {
  const u = thumbUrl();
  if (!u || !u.startsWith('attachment://')) return [];
  return [{ attachment: path.join(DATA_DIR, data.thumb.file), name: data.thumb.file }];
}
// 사진이 있으면 글 오른쪽에 붙여요
function addHead(c, content) {
  const u = thumbUrl();
  if (u) {
    c.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(txt(content))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(u)));
  } else {
    c.addTextDisplayComponents(txt(content));
  }
}
function rememberGuild(guild) {
  if (!guild) return;
  data.guildName = guild.name;
  data.guildIcon = guild.iconURL({ extension: 'png', size: 256 }) || '';
}
function withEmoji(b, text) {
  const e = text && parseEmoji(text.trim());
  if (e && (e.id || e.name)) b.setEmoji(e.id ? { id: e.id, name: e.name, animated: e.animated } : { name: e.name });
  return b;
}

// ---------- 트리 그림 ----------
// 참가 순서대로 [{ id, name }]
function treeList(extra) {
  const list = Object.entries(data.participants)
    .sort((a, b) => (a[1].at || 0) - (b[1].at || 0))
    .map(([id, p]) => ({ id, name: p.name || '' }));
  if (extra && !data.participants[extra.id]) list.push(extra);
  return list;
}
// ---------- 그림 그리는 일꾼 (봇 본체가 멈추지 않게 따로 그려요) ----------
const POOL_SIZE = Math.max(1, Math.min(2, (os.cpus()?.length || 1) - 1));
const MAX_GIF_QUEUE = 60; // 이보다 몰리면 GIF 없이 글만 (그래도 양말은 걸려요)
const pool = [];
const jobs = [];
let jobSeq = 0;
let workerBroken = false;

function spawn(slot) {
  const w = new Worker(path.join(__dirname, 'sockWorker.js'));
  const entry = { w, job: null };
  w.on('message', (m) => {
    const job = entry.job;
    entry.job = null;
    if (job) {
      clearTimeout(job.timer);
      if (!m.ok) console.error('[양말] 그림 실패:', m.error);
      job.resolve(m.ok ? Buffer.from(m.buf) : null);
    }
    pump();
  });
  w.on('error', (err) => console.error('[양말] 일꾼 오류:', err.message));
  w.on('exit', () => {
    if (entry.job) { clearTimeout(entry.job.timer); entry.job.resolve(null); entry.job = null; }
    pool[slot] = null;
    setTimeout(() => { try { pool[slot] = spawn(slot); pump(); } catch {} }, 1000);
  });
  return entry;
}

function ensurePool() {
  if (pool.length || workerBroken) return;
  try {
    for (let k = 0; k < POOL_SIZE; k++) pool[k] = spawn(k);
  } catch (err) {
    workerBroken = true; // 일꾼을 못 만들면 그냥 여기서 그려요
    console.error('[양말] 일꾼 시작 실패, 직접 그려요:', err.message);
  }
}

function pump() {
  for (const entry of pool) {
    if (!entry || entry.job || !jobs.length) continue;
    const job = jobs.shift();
    entry.job = job;
    job.timer = setTimeout(() => { // 너무 오래 걸리면 포기
      if (entry.job === job) { entry.job = null; job.resolve(null); entry.w.terminate(); }
    }, 30000);
    entry.w.postMessage({ id: job.id, ...job.payload });
  }
}

// kind: 'gif' | 'page'
function draw(payload) {
  ensurePool();
  if (workerBroken) {
    return new Promise((resolve) => setImmediate(() => {
      try {
        resolve(payload.kind === 'gif' ? renderHangGif(payload.list, payload.userId) : renderPage(payload.list, payload.page));
      } catch (err) { console.error('[양말] 그림 실패:', err.message); resolve(null); }
    }));
  }
  if (payload.kind === 'gif' && jobs.filter((j) => j.payload.kind === 'gif').length >= MAX_GIF_QUEUE) return Promise.resolve(null);
  return new Promise((resolve) => {
    const job = { id: ++jobSeq, payload, resolve };
    if (payload.kind === 'page') jobs.unshift(job); // 페이지 그림은 빨리 끝나니까 먼저
    else jobs.push(job);
    pump();
  });
}

const listKey = (list) => list.map((p) => p.id + ':' + p.name).join('|');

// 메인 패널 그림 (최신 페이지)
let treeCache = { key: '', buf: null, pending: null };
async function treeImage() {
  const list = treeList();
  const key = listKey(list);
  if (treeCache.key === key && treeCache.buf) return treeCache;
  if (treeCache.pending && treeCache.pendingKey === key) return treeCache.pending;
  const pending = draw({ kind: 'page', list, page: pageCount(list.length) - 1 }).then((buf) => {
    if (buf) treeCache = { key, buf, pending: null };
    return buf ? treeCache : { key, buf: treeCache.buf };
  });
  treeCache.pending = pending;
  treeCache.pendingKey = key;
  return pending;
}
async function panelFiles() {
  const { buf } = await treeImage();
  return [...(buf ? [{ attachment: buf, name: 'sock-tree.jpg' }] : []), ...thumbFiles()];
}

// 페이지 보기 (누른 사람만 보여요)
const pageCache = new Map();
async function pageImage(page) {
  const list = treeList();
  const key = `${page}|${listKey(list)}`;
  if (!pageCache.has(key)) {
    if (pageCache.size > 30) pageCache.clear();
    pageCache.set(key, draw({ kind: 'page', list, page }));
  }
  const buf = await pageCache.get(key);
  if (!buf) pageCache.delete(key);
  return buf;
}
function pageNav(page, pages) {
  return row(
    btn(`sock:pg:${page - 1}`, '◀').setDisabled(page <= 0),
    btn('sock:pg:x', `${page + 1} / ${pages}`).setDisabled(true),
    btn(`sock:pg:${page + 1}`, '▶').setDisabled(page >= pages - 1),
  );
}
async function pageView(page, note) {
  const pages = pageCount(Object.keys(data.participants).length);
  page = Math.max(0, Math.min(pages - 1, page));
  const buf = await pageImage(page);
  const c = box();
  if (buf) {
    c.addMediaGalleryComponents(new MediaGalleryBuilder()
      .addItems(new MediaGalleryItemBuilder().setURL('attachment://sock-page.jpg')));
  }
  c.addTextDisplayComponents(txt(note || (buf ? `-# ${page + 1} / ${pages} 페이지` : '그림을 불러오지 못했어요. 잠시 후 다시 눌러주세요.')));
  c.addActionRowComponents(pageNav(page, pages));
  return { components: [c], flags: V2, files: buf ? [{ attachment: buf, name: 'sock-page.jpg' }] : [] };
}

// ---------- 메인 패널 ----------
function panelContainer(preview = false) {
  const count = Object.keys(data.participants).length;
  const c = box();
  addHead(c, `# ${data.text.title}\n${data.text.description}`);
  c.addMediaGalleryComponents(new MediaGalleryBuilder()
    .addItems(new MediaGalleryItemBuilder().setURL('attachment://sock-tree.jpg')));
  c.addSeparatorComponents(sep());

  let left;
  if (data.revealed) left = '`산타가 다녀갔어요`';
  else if (data.revealing) left = '`산타가 선물을 나눠주는 중`';
  else if (!isChristmas()) left = `\`${leftText()}\`\n-# <t:${unixOf(christmasMs())}:R>`; // 아래 작은 글씨는 디스코드가 실시간으로 바꿔요
  else left = `\`메리 크리스마스!\`\n-# 선물 공개 <t:${unixOf(revealMs())}:R>`;

  c.addTextDisplayComponents(txt([
    `**${data.labels.left}**\n${left}`,
    `**${data.labels.reveal}**\n\`${kst(data.revealAt)}\``,
    `**${data.labels.count}**\n\`${count}개\``,
  ].join('\n\n')));

  if (data.showGifts && data.gifts.length) {
    c.addSeparatorComponents(sep());
    c.addTextDisplayComponents(txt(
      `**${data.labels.gifts}** \`총 ${totalWinners()}명\`\n${data.gifts.map((g) => `- ${g.name} \`${g.count}명\``).join('\n')}`.slice(0, 1500)));
  }
  if (data.closed && !data.revealed) c.addTextDisplayComponents(txt('-# 양말 걸기가 마감됐어요.'));

  c.addSeparatorComponents(sep());
  const off = preview || isOver() || data.closed;
  c.addActionRowComponents(row(
    withEmoji(btn('sock:hang', data.text.button, ButtonStyle.Danger), data.labels.buttonEmoji).setDisabled(off),
    btn('sock:check', '내 양말 보기').setDisabled(preview),
  ));
  // 페이지 넘기기 (패널은 항상 최신 페이지)
  const pages = pageCount(count);
  c.addActionRowComponents(row(
    btn(`sock:pg:${pages - 2}`, '◀ 이전 양말').setDisabled(preview || pages <= 1),
    btn('sock:pg:x', `${pages} / ${pages} 페이지`).setDisabled(true),
  ));
  if (data.guildName) c.addTextDisplayComponents(txt(`-# ${data.guildName}`));
  return c;
}

let updateTimer = null;
let lastLeft = '';
function schedulePanelUpdate(client, delay = 3000) {
  if (updateTimer) return;
  updateTimer = setTimeout(async () => {
    updateTimer = null;
    await updatePanel(client);
  }, delay);
}

let uploadedKey = null;
let uploadedThumb = null;
async function updatePanel(client) {
  const { channelId, messageId } = data.panel;
  if (!channelId || !messageId) return;
  try {
    const ch = await client.channels.fetch(channelId);
    const msg = await ch.messages.fetch(messageId);
    lastLeft = leftText();
    const { key } = await treeImage();
    const thumbKey = JSON.stringify(data.thumb);
    if (key === uploadedKey && thumbKey === uploadedThumb) {
      // 그림이 그대로면 글자만 바꿔요 (사진은 다시 안 올림)
      await msg.edit({ components: [panelContainer()], flags: V2 });
    } else {
      await msg.edit({ components: [panelContainer()], flags: V2, files: await panelFiles(), attachments: [] });
      uploadedKey = key;
      uploadedThumb = thumbKey;
    }
  } catch (err) {
    console.error('[양말] 패널 수정 실패:', err.message);
  }
}

async function postPanel(client, channel) {
  // 예전 패널은 지워요
  if (data.panel.channelId && data.panel.messageId) {
    try {
      const old = await client.channels.fetch(data.panel.channelId);
      const msg = await old.messages.fetch(data.panel.messageId);
      await msg.delete();
    } catch {}
  }
  rememberGuild(channel.guild);
  const msg = await channel.send({ components: [panelContainer()], flags: V2, files: await panelFiles() });
  uploadedKey = (await treeImage()).key;
  uploadedThumb = JSON.stringify(data.thumb);
  data.panel = { channelId: channel.id, messageId: msg.id };
  save();
}

// ---------- DM 메시지 ----------
function hungDmContainer(uid) {
  const c = box();
  addHead(c, `## ${data.dmTitles.hung}\n${fill(data.text.hungDm, uid)}`);
  c.addSeparatorComponents(sep());
  c.addTextDisplayComponents(txt(
    (isChristmas()
      ? `**${data.labels.reveal}** \`${kst(data.revealAt)}\` <t:${unixOf(revealMs())}:R>`
      : `**${data.labels.left}** \`${leftText()}\` <t:${unixOf(christmasMs())}:R>\n**${data.labels.reveal}** \`${kst(data.revealAt)}\``)));
  if (data.guildName) c.addTextDisplayComponents(txt(`-# ${data.guildName}`));
  return c;
}

function resultDmContainer(uid, gift) {
  const c = box();
  if (gift) {
    addHead(c, `## ${data.dmTitles.win}\n${fill(data.text.revealDm, uid)}`);
    c.addSeparatorComponents(sep());
    c.addTextDisplayComponents(txt(`### ${data.dmTitles.giftEmoji ? data.dmTitles.giftEmoji + ' ' : ''}${gift.name}${gift.desc ? `\n${gift.desc}` : ''}`));
  } else {
    addHead(c, `## ${data.dmTitles.lose}\n${fill(data.text.soldOut, uid)}`);
  }
  if (data.guildName) c.addTextDisplayComponents(txt(`-# ${data.guildName}`));
  return c;
}

// ---------- 선물 공개 ----------
let running = false;
async function reveal(client) {
  if (running) return;
  running = true;
  try {
    data.revealing = true;
    save();
    await updatePanel(client);
    drawAll();

    const results = [];
    for (const [uid, p] of Object.entries(data.participants)) {
      if (p.delivered) { results.push([uid, p]); continue; }
      const c = resultDmContainer(uid, p.gift);
      try {
        const user = await client.users.fetch(uid);
        await user.send({ components: [c], flags: V2, files: thumbFiles() });
        p.dmFailed = false;
      } catch {
        p.dmFailed = true;
      }
      p.delivered = true;
      save();
      results.push([uid, p]);
      await sleep(1200);
    }

    data.revealed = true;
    data.revealing = false;
    save();
    await updatePanel(client);
    await sendLog(client, results);
  } finally {
    running = false;
  }
}

async function sendLog(client, results) {
  if (!data.logChannelId) return;
  try {
    const ch = await client.channels.fetch(data.logChannelId);
    const fail = (p) => (p.dmFailed ? ' `DM 실패`' : '');
    const lines = [];
    for (const g of data.gifts) {
      const win = results.filter(([, p]) => p.gift && p.gift.name === g.name);
      lines.push(`**🎁 ${g.name}** \`${win.length}명\``);
      for (const [uid, p] of win) lines.push(`<@${uid}>${fail(p)}`);
      lines.push('');
    }
    const lose = results.filter(([, p]) => !p.gift).length;
    lines.push(`미당첨 \`${lose}명\``);
    const chunks = [];
    let chunk = '';
    for (const l of lines) {
      if ((chunk + l).length > 3500) { chunks.push(chunk); chunk = ''; }
      chunk += l + '\n';
    }
    chunks.push(chunk);
    for (let i = 0; i < chunks.length; i++) {
      const c = box();
      c.addTextDisplayComponents(txt(
        `## 🎄 양말 선물 결과${chunks.length > 1 ? ` (${i + 1}/${chunks.length})` : ''}\n` +
        `참여 \`${results.length}명\` · 당첨 \`${results.filter(([, p]) => p.gift).length}명\` · DM 실패 \`${results.filter(([, p]) => p.dmFailed).length}명\``));
      c.addSeparatorComponents(sep());
      c.addTextDisplayComponents(txt(chunks[i]));
      await ch.send({ components: [c], flags: V2, allowedMentions: { parse: [] } });
    }
  } catch (err) {
    console.error('[양말] 로그 전송 실패:', err.message);
  }
}

// ---------- 설정 패널 (/양말설정) ----------
const commandData = new SlashCommandBuilder()
  .setName('양말설정')
  .setDescription('크리스마스 양말 걸기 설정 패널 열기')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setDMPermission(false)
  .addAttachmentOption((o) => o.setName('사진').setDescription('패널·DM 오른쪽 위에 넣을 사진 (선택)'));

function settingsContainer(state = {}) {
  const count = Object.keys(data.participants).length;
  const status = data.revealed ? '공개 완료' : data.revealing ? '공개 중' : data.closed ? '마감' : '진행 중';
  const c = box();

  c.addTextDisplayComponents(txt(`## 🧦 양말 걸기 설정${state.note ? `\n> ${state.note}` : ''}`));
  c.addTextDisplayComponents(txt([
    `**상태** \`${status}\` · **걸린 양말** \`${count}개\``,
    `**선물 공개** \`${kstInput(data.revealAt)}\`${data.revealed ? '' : ` · \`${leftText(revealMs())} 남음\``}`,
    `**메인 패널** ${data.panel.channelId ? `<#${data.panel.channelId}>` : '`아직 안 올림`'}`,
    `**결과 로그 채널** ${data.logChannelId ? `<#${data.logChannelId}>` : '`없음`'}`,
    `**색상** \`${data.color}\` · **패널에 선물 표시** \`${data.showGifts ? '켜짐' : '꺼짐'}\``,
    `**오른쪽 위 사진** \`${THUMB_NAMES[data.thumb.mode] || '없음'}\``,
  ].join('\n')));
  c.addSeparatorComponents(sep());

  const giftText = data.gifts.length
    ? data.gifts.map((g, i) => `**${i + 1}. ${g.name}** · 당첨 \`${g.count}명\``).join('\n')
    : '-# 아직 선물이 없어요. [선물 추가]로 넣어주세요.';
  c.addTextDisplayComponents(txt((
    `### 🎁 선물 · 총 당첨 \`${totalWinners()}명\` / 참여 \`${count}명\`\n${giftText}` +
    (data.gifts.length ? '\n-# 참여자 중에서 당첨 인원만큼 랜덤으로 뽑아요. 나머지는 미당첨 DM을 받아요.' : '')).slice(0, 1800)));
  c.addSeparatorComponents(sep());

  c.addActionRowComponents(row(
    btn('sock:set:paneltext', '패널 문구'),
    btn('sock:set:dmtext', 'DM 문구'),
    btn('sock:set:time', '공개 시간'),
    btn('sock:set:color', '색상'),
    btn('sock:set:labels', '항목·이모지'),
  ));
  c.addActionRowComponents(row(
    btn('sock:set:giftadd', '선물 추가', ButtonStyle.Success),
    btn('sock:set:showgifts', data.showGifts ? '선물 표시 끄기' : '선물 표시 켜기'),
    btn('sock:set:close', data.closed ? '다시 열기' : '마감하기'),
    btn('sock:set:people', '참여자 보기'),
    btn('sock:set:dmtitles', 'DM 제목'),
  ));
  const thumbOpts = [
    { label: '사진 없음', value: 'none' },
    { label: '서버 아이콘', value: 'guild' },
    { label: '이미지 링크 직접 입력', value: 'url', description: data.thumb.url ? data.thumb.url.slice(0, 100) : 'https:// 로 시작하는 이미지 주소' },
  ];
  if (data.thumb.file) thumbOpts.push({ label: '업로드한 사진', value: 'file', description: '/양말설정 사진: 으로 올린 사진' });
  c.addActionRowComponents(row(
    new StringSelectMenuBuilder().setCustomId('sock:set:thumb').setPlaceholder('오른쪽 위 사진 선택')
      .addOptions(thumbOpts.map((o) => ({ ...o, default: o.value === data.thumb.mode }))),
  ));
  c.addActionRowComponents(row(
    new ChannelSelectMenuBuilder().setCustomId('sock:set:panelch')
      .setPlaceholder('메인 패널 올릴 채널 선택').setChannelTypes(ChannelType.GuildText),
  ));
  c.addActionRowComponents(row(
    new ChannelSelectMenuBuilder().setCustomId('sock:set:logch')
      .setPlaceholder('결과 로그 채널 선택 (누가 뭘 받았는지)').setChannelTypes(ChannelType.GuildText),
  ));
  if (data.gifts.length) {
    c.addActionRowComponents(row(
      new StringSelectMenuBuilder().setCustomId('sock:set:gift').setPlaceholder('수정하거나 삭제할 선물 선택')
        .addOptions(data.gifts.slice(0, 25).map((g, i) => ({
          label: `${i + 1}. ${g.name}`.slice(0, 100),
          description: `당첨 ${g.count}명`,
          value: String(g.id),
        }))),
    ));
  }

  c.addActionRowComponents(row(
    btn('sock:set:preview', '패널 미리보기', ButtonStyle.Primary),
    btn('sock:set:testhung', '양말 건 DM 테스트'),
    btn('sock:set:testwin', '당첨 DM 테스트'),
    btn('sock:set:testlose', '미당첨 DM 테스트'),
    btn('sock:set:replies', '버튼 문구'),
  ));

  // 선물 선택했을 때
  const g = state.giftId && data.gifts.find((x) => String(x.id) === String(state.giftId));
  if (g) {
    c.addSeparatorComponents(sep());
    c.addTextDisplayComponents(txt(`**선택한 선물: ${g.name}**${g.desc ? `\n${g.desc}` : ''}`));
    c.addActionRowComponents(row(
      btn(`sock:set:giftedit:${g.id}`, '수정', ButtonStyle.Primary),
      btn(`sock:set:giftdel:${g.id}`, '삭제', ButtonStyle.Danger),
      btn('sock:set:refresh', '취소'),
    ));
  } else if (state.confirm) {
    c.addSeparatorComponents(sep());
    c.addTextDisplayComponents(txt(state.confirm === 'reveal'
      ? `**지금 바로 추첨하고 공개할까요?**\n참여자 \`${count}명\` 중 \`${Math.min(count, totalWinners())}명\`이 당첨되고, 전원에게 결과 DM이 가요. 되돌릴 수 없어요.`
      : '**참여자와 공개 기록을 초기화할까요?**\n걸린 양말이 전부 사라져요. 선물 설정은 그대로예요.'));
    c.addActionRowComponents(row(
      btn(state.confirm === 'reveal' ? 'sock:set:revealyes' : 'sock:set:resetyes', '확인', ButtonStyle.Danger),
      btn('sock:set:refresh', '취소'),
    ));
  } else {
    c.addActionRowComponents(row(
      btn('sock:set:revealask', '지금 공개', ButtonStyle.Danger),
      btn('sock:set:resetask', '초기화', ButtonStyle.Danger),
      btn('sock:set:refresh', '새로고침'),
    ));
  }
  return c;
}

const THUMB_NAMES = { none: '없음', guild: '서버 아이콘', url: '이미지 링크', file: '업로드한 사진' };
const settingsView = (state) => ({ components: [settingsContainer(state)], flags: V2 });

// ---------- 모달 ----------
function input(id, label, value, style, max, required = true) {
  const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style)
    .setMaxLength(max).setRequired(required);
  if (value !== undefined && value !== null && String(value) !== '') t.setValue(String(value).slice(0, max));
  return row(t);
}

function giftModal(id, g) {
  return new ModalBuilder().setCustomId(id).setTitle(g ? '선물 수정' : '선물 추가').addComponents(
    input('name', '선물 이름 (예: 1,000 로벅스)', g?.name, TextInputStyle.Short, 80),
    input('count', '당첨 인원 (이 선물을 받을 사람 수)', g ? g.count : '1', TextInputStyle.Short, 5),
    input('desc', '설명 (받는 방법 등, 당첨 DM에 같이 나와요)', g?.desc, TextInputStyle.Paragraph, 500, false),
  );
}

function readGift(i) {
  const name = i.fields.getTextInputValue('name').trim();
  const count = Number(i.fields.getTextInputValue('count').trim());
  const desc = i.fields.getTextInputValue('desc').trim();
  if (!name) return { error: '선물 이름을 넣어주세요.' };
  if (!Number.isInteger(count) || count < 1) return { error: '당첨 인원은 1 이상의 숫자로 넣어주세요.' };
  return { name, count, desc };
}

// /양말설정 사진: 으로 올린 사진을 봇 저장소에 보관 (디스코드 링크는 시간이 지나면 만료돼서)
async function saveUploadedThumb(att, client) {
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[att.contentType];
  if (!ext) return '사진은 png, jpg, gif, webp만 쓸 수 있어요.';
  if (att.size > 8 * 1024 * 1024) return '사진은 8MB 이하로 올려주세요.';
  try {
    const res = await fetch(att.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (data.thumb.file) fs.rmSync(path.join(DATA_DIR, data.thumb.file), { force: true });
    const name = `sock-thumb.${ext}`;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, name), buf);
    data.thumb.file = name;
    data.thumb.mode = 'file';
    save();
    schedulePanelUpdate(client, 0);
    return '사진을 올렸어요. 오른쪽 위 사진이 업로드한 사진으로 바뀌었어요.';
  } catch (err) {
    console.error('[양말] 사진 저장 실패:', err.message);
    return '사진을 저장하지 못했어요. 다시 올려주세요.';
  }
}

// ---------- 양말 거는 GIF ----------
// 한 번에 하나씩 만들어요 (동시에 많이 누르면 봇이 멈추지 않게)
const makeHangGif = (list, uid) => draw({ kind: 'gif', list, userId: uid });

function hangReply(uid, gif) {
  const c = box();
  if (gif) {
    c.addMediaGalleryComponents(new MediaGalleryBuilder()
      .addItems(new MediaGalleryItemBuilder().setURL('attachment://sock.gif')));
  }
  c.addTextDisplayComponents(txt(fill(data.replies.hung, uid)));
  return { components: [c], flags: V2, files: gif ? [{ attachment: gif, name: 'sock.gif' }] : [] };
}

// ---------- 처리 ----------
let isAdminFn = () => false;
const canManage = (i) => !!(i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) || isAdminFn(i.member));

async function handleSettingsButton(i, client) {
  const id = i.customId;

  if (id === 'sock:set:paneltext') {
    return i.showModal(new ModalBuilder().setCustomId('sock:modal:panel').setTitle('패널 문구').addComponents(
      input('title', '제목', data.text.title, TextInputStyle.Short, 100),
      input('description', '설명', data.text.description, TextInputStyle.Paragraph, 2000),
      input('button', '버튼 이름', data.text.button, TextInputStyle.Short, 40),
    ));
  }
  if (id === 'sock:set:dmtext') {
    return i.showModal(new ModalBuilder().setCustomId('sock:modal:dm').setTitle('DM 문구 ({user} {time} {left} {live})').addComponents(
      input('hungDm', '양말 걸었을 때 DM', data.text.hungDm, TextInputStyle.Paragraph, 2000),
      input('revealDm', '당첨됐을 때 DM', data.text.revealDm, TextInputStyle.Paragraph, 2000),
      input('soldOut', '당첨 안 됐을 때 DM', data.text.soldOut, TextInputStyle.Paragraph, 1000),
    ));
  }
  if (id === 'sock:set:time') {
    return i.showModal(new ModalBuilder().setCustomId('sock:modal:time').setTitle('선물 공개 시간 (한국시간)').addComponents(
      input('time', '예: 2026-12-25 21:00', kstInput(data.revealAt), TextInputStyle.Short, 20),
    ));
  }
  if (id === 'sock:set:color') {
    return i.showModal(new ModalBuilder().setCustomId('sock:modal:color').setTitle('색상').addComponents(
      input('color', '예: #C0392B', data.color, TextInputStyle.Short, 7),
    ));
  }
  if (id === 'sock:set:labels') {
    return i.showModal(new ModalBuilder().setCustomId('sock:modal:labels').setTitle('패널 항목 이름·이모지').addComponents(
      input('left', '남은 시간 항목', data.labels.left, TextInputStyle.Short, 60),
      input('reveal', '선물 공개 항목', data.labels.reveal, TextInputStyle.Short, 60),
      input('count', '걸린 양말 항목', data.labels.count, TextInputStyle.Short, 60),
      input('gifts', '선물 목록 항목', data.labels.gifts, TextInputStyle.Short, 60),
      input('buttonEmoji', '버튼 이모지 (비우면 없음, 서버 이모지 <:이름:ID>)', data.labels.buttonEmoji, TextInputStyle.Short, 80, false),
    ));
  }
  if (id === 'sock:set:dmtitles') {
    return i.showModal(new ModalBuilder().setCustomId('sock:modal:dmtitles').setTitle('DM 제목').addComponents(
      input('hung', '양말 걸었을 때 DM 제목', data.dmTitles.hung, TextInputStyle.Short, 100),
      input('win', '당첨 DM 제목', data.dmTitles.win, TextInputStyle.Short, 100),
      input('lose', '미당첨 DM 제목', data.dmTitles.lose, TextInputStyle.Short, 100),
      input('giftEmoji', '당첨 DM 선물 이름 앞 이모지 (비우면 없음)', data.dmTitles.giftEmoji, TextInputStyle.Short, 80, false),
    ));
  }
  if (id === 'sock:set:replies') {
    return i.showModal(new ModalBuilder().setCustomId('sock:modal:replies').setTitle('버튼 문구 ({left} {live})').addComponents(
      input('hung', '양말 걸었을 때', data.replies.hung, TextInputStyle.Paragraph, 500),
      input('already', '이미 걸었는데 또 눌렀을 때', data.replies.already, TextInputStyle.Paragraph, 500),
      input('waiting', '[내 양말 보기] - 걸어둔 상태', data.replies.waiting, TextInputStyle.Paragraph, 500),
      input('none', '[내 양말 보기] - 아직 안 건 상태', data.replies.none, TextInputStyle.Paragraph, 500),
    ));
  }
  if (id === 'sock:set:giftadd') return i.showModal(giftModal('sock:modal:giftadd'));
  if (id.startsWith('sock:set:giftedit:')) {
    const g = data.gifts.find((x) => String(x.id) === id.split(':').pop());
    if (!g) return i.update(settingsView({ note: '그 선물을 찾을 수 없어요.' }));
    return i.showModal(giftModal(`sock:modal:giftedit:${g.id}`, g));
  }
  if (id.startsWith('sock:set:giftdel:')) {
    const idx = data.gifts.findIndex((x) => String(x.id) === id.split(':').pop());
    if (idx < 0) return i.update(settingsView({ note: '그 선물을 찾을 수 없어요.' }));
    const [g] = data.gifts.splice(idx, 1);
    save();
    schedulePanelUpdate(client, 0);
    return i.update(settingsView({ note: `${g.name} 선물을 삭제했어요.` }));
  }
  if (id === 'sock:set:showgifts') {
    data.showGifts = !data.showGifts;
    save();
    schedulePanelUpdate(client, 0);
    return i.update(settingsView({ note: `패널 선물 표시를 ${data.showGifts ? '켰어요' : '껐어요'}.` }));
  }
  if (id === 'sock:set:close') {
    data.closed = !data.closed;
    save();
    schedulePanelUpdate(client, 0);
    return i.update(settingsView({ note: data.closed ? '양말 걸기를 마감했어요.' : '양말 걸기를 다시 열었어요.' }));
  }
  if (id === 'sock:set:people') {
    const ids = Object.keys(data.participants);
    const c = box();
    c.addTextDisplayComponents(txt(`## 🧦 걸린 양말 \`${ids.length}개\``));
    c.addSeparatorComponents(sep());
    c.addTextDisplayComponents(txt(ids.length
      ? ids.slice(0, 100).map((u) => `<@${u}>`).join(' ') + (ids.length > 100 ? `\n-# 외 ${ids.length - 100}명` : '')
      : '-# 아직 아무도 양말을 안 걸었어요.'));
    return i.reply({ components: [c], flags: V2 | EPH, allowedMentions: { parse: [] } });
  }
  if (id === 'sock:set:preview') {
    await i.deferReply({ flags: EPH });
    await i.editReply({ components: [panelContainer(true)], flags: V2, files: await panelFiles() });
    // 양말 걸기 버튼을 눌렀을 때 화면도 같이 보여줘요 (내 양말을 하나 더 건 것처럼)
    const name = i.member?.displayName || i.user.globalName || i.user.username;
    const gif = await makeHangGif(treeList({ id: i.user.id, name }), i.user.id);
    const r = hangReply(i.user.id, gif);
    return i.followUp({ ...r, flags: V2 | EPH });
  }
  if (id === 'sock:set:testhung' || id === 'sock:set:testwin' || id === 'sock:set:testlose') {
    let c;
    let label;
    if (id === 'sock:set:testhung') { c = hungDmContainer(i.user.id); label = '양말 건 DM'; }
    else if (id === 'sock:set:testwin') {
      const g = data.gifts[0] || { name: '테스트 선물', desc: '' };
      c = resultDmContainer(i.user.id, { name: g.name, desc: g.desc || '' });
      label = `당첨 DM (${g.name})`;
    } else { c = resultDmContainer(i.user.id, false); label = '미당첨 DM'; }
    try {
      await i.user.send({ components: [c], flags: V2, files: thumbFiles() });
      return i.update(settingsView({ note: `${i.user.username}님 DM으로 ${label} 테스트를 보냈어요.` }));
    } catch {
      return i.update(settingsView({ note: `${i.user.username}님 DM이 닫혀 있어서 테스트를 못 보냈어요.` }));
    }
  }
  if (id === 'sock:set:revealask') {
    if (data.revealed) return i.update(settingsView({ note: '이미 공개했어요. 다시 하려면 먼저 초기화하세요.' }));
    return i.update(settingsView({ confirm: 'reveal' }));
  }
  if (id === 'sock:set:revealyes') {
    if (data.revealed) return i.update(settingsView({ note: '이미 공개했어요.' }));
    await i.update(settingsView({ note: `선물 공개를 시작했어요. 참여자 ${Object.keys(data.participants).length}명에게 DM을 보내요.` }));
    reveal(client);
    return;
  }
  if (id === 'sock:set:resetask') return i.update(settingsView({ confirm: 'reset' }));
  if (id === 'sock:set:resetyes') {
    data.participants = {};
    data.revealed = false;
    data.revealing = false;
    data.closed = false;
    save();
    schedulePanelUpdate(client, 0);
    return i.update(settingsView({ note: '초기화했어요. 선물 설정은 그대로예요.' }));
  }
  if (id === 'sock:set:refresh') return i.update(settingsView());
}

async function handleSettingsSelect(i, client) {
  if (i.customId === 'sock:set:gift') return i.update(settingsView({ giftId: i.values[0] }));

  if (i.customId === 'sock:set:thumb') {
    const v = i.values[0];
    if (v === 'url') {
      return i.showModal(new ModalBuilder().setCustomId('sock:modal:thumburl').setTitle('오른쪽 위 사진 링크').addComponents(
        input('url', 'https:// 로 시작하는 이미지 주소', data.thumb.url, TextInputStyle.Short, 1000),
      ));
    }
    data.thumb.mode = v;
    rememberGuild(i.guild);
    save();
    schedulePanelUpdate(client, 0);
    return i.update(settingsView({ note: `오른쪽 위 사진을 ${THUMB_NAMES[v]}(으)로 바꿨어요.` }));
  }

  if (i.customId === 'sock:set:logch') {
    data.logChannelId = i.values[0];
    save();
    return i.update(settingsView({ note: '결과 로그 채널을 설정했어요.' }));
  }

  if (i.customId === 'sock:set:panelch') {
    await i.deferUpdate();
    try {
      const ch = await client.channels.fetch(i.values[0]);
      await postPanel(client, ch);
      return i.editReply(settingsView({ note: '메인 패널을 올렸어요.' }));
    } catch (err) {
      console.error('[양말] 패널 올리기 실패:', err.message);
      return i.editReply(settingsView({ note: '패널을 못 올렸어요. 봇이 그 채널에 메시지를 보낼 권한이 있는지 확인해주세요.' }));
    }
  }
}

async function handleModal(i, client) {
  const done = (note) => (i.isFromMessage()
    ? i.update(settingsView({ note }))
    : i.reply(settingsView({ note })));
  const id = i.customId;

  if (id === 'sock:modal:panel') {
    data.text.title = i.fields.getTextInputValue('title');
    data.text.description = i.fields.getTextInputValue('description');
    data.text.button = i.fields.getTextInputValue('button');
    save();
    schedulePanelUpdate(client, 0);
    return done('패널 문구를 저장했어요.');
  }
  if (id === 'sock:modal:dm') {
    data.text.hungDm = i.fields.getTextInputValue('hungDm');
    data.text.revealDm = i.fields.getTextInputValue('revealDm');
    data.text.soldOut = i.fields.getTextInputValue('soldOut');
    save();
    return done('DM 문구를 저장했어요.');
  }
  if (id === 'sock:modal:time') {
    const d = parseKST(i.fields.getTextInputValue('time'));
    if (!d) return done('시간 형식이 틀렸어요. 예: 2026-12-25 21:00');
    data.revealAt = d.toISOString();
    save();
    schedulePanelUpdate(client, 0);
    return done(`선물 공개 시간을 ${kstInput(data.revealAt)}로 바꿨어요.`);
  }
  if (id === 'sock:modal:color') {
    const c = i.fields.getTextInputValue('color').trim();
    if (!/^#?[0-9a-fA-F]{6}$/.test(c)) return done('색상은 #C0392B 같은 형식으로 넣어주세요.');
    data.color = (c.startsWith('#') ? c : '#' + c).toUpperCase();
    save();
    schedulePanelUpdate(client, 0);
    return done(`색상을 ${data.color}로 바꿨어요.`);
  }
  if (id === 'sock:modal:labels') {
    for (const k of ['left', 'reveal', 'count', 'gifts', 'buttonEmoji']) data.labels[k] = i.fields.getTextInputValue(k).trim();
    const e = data.labels.buttonEmoji;
    if (e && !parseEmoji(e)) data.labels.buttonEmoji = '';
    save();
    schedulePanelUpdate(client, 0);
    return done(e && !data.labels.buttonEmoji ? '항목은 저장했는데 버튼 이모지를 못 읽어서 비웠어요.' : '항목 이름과 이모지를 저장했어요.');
  }
  if (id === 'sock:modal:dmtitles') {
    for (const k of ['hung', 'win', 'lose', 'giftEmoji']) data.dmTitles[k] = i.fields.getTextInputValue(k).trim();
    save();
    return done('DM 제목을 저장했어요.');
  }
  if (id === 'sock:modal:replies') {
    for (const k of ['hung', 'already', 'waiting', 'none']) data.replies[k] = i.fields.getTextInputValue(k).trim();
    save();
    return done('버튼 문구를 저장했어요.');
  }
  if (id === 'sock:modal:thumburl') {
    const u = i.fields.getTextInputValue('url').trim();
    if (!/^https?:\/\/\S+$/i.test(u)) return done('https:// 로 시작하는 이미지 주소를 넣어주세요.');
    data.thumb.url = u;
    data.thumb.mode = 'url';
    save();
    schedulePanelUpdate(client, 0);
    return done('오른쪽 위 사진을 이미지 링크로 바꿨어요.');
  }
  if (id === 'sock:modal:giftadd') {
    const g = readGift(i);
    if (g.error) return done(g.error);
    data.gifts.push({ id: Date.now(), ...g });
    save();
    schedulePanelUpdate(client, 0);
    return done(`${g.name} 선물을 추가했어요.`);
  }
  if (id.startsWith('sock:modal:giftedit:')) {
    const target = data.gifts.find((x) => String(x.id) === id.split(':').pop());
    if (!target) return done('그 선물을 찾을 수 없어요.');
    const g = readGift(i);
    if (g.error) return done(g.error);
    Object.assign(target, g);
    save();
    schedulePanelUpdate(client, 0);
    return done(`${g.name} 선물을 수정했어요.`);
  }
}

async function handleButton(i, client) {
  const uid = i.user.id;

  if (i.customId.startsWith('sock:pg:')) {
    const page = Number(i.customId.split(':')[2]);
    if (!Number.isInteger(page)) return i.deferUpdate();
    const fromEphemeral = i.message?.flags?.has(MessageFlags.Ephemeral);
    if (fromEphemeral) {
      await i.deferUpdate();
      return i.editReply({ ...(await pageView(page)), attachments: [] });
    }
    await i.deferReply({ flags: EPH });
    return i.editReply(await pageView(page));
  }

  if (i.customId === 'sock:check') {
    const p = data.participants[uid];
    if (!p) return i.reply({ content: fill(data.replies.none, uid), flags: EPH });
    let note;
    if (data.revealed) note = p.gift ? `🎁 당첨! **${p.gift.name}**` : '이번엔 미당첨이에요. 참여해줘서 고마워요!';
    else note = fill(data.replies.waiting, uid);
    const idx = treeList().findIndex((x) => x.id === uid);
    const page = Math.floor(Math.max(0, idx) / PER_PAGE);
    await i.deferReply({ flags: EPH });
    return i.editReply(await pageView(page, note));
  }

  if (i.customId === 'sock:hang') {
    if (isOver()) return i.reply({ content: '산타가 이미 다녀갔어요.', flags: EPH });
    if (data.closed) return i.reply({ content: '양말 걸기가 마감됐어요.', flags: EPH });
    if (data.participants[uid]) {
      return i.reply({ content: fill(data.replies.already, uid), flags: EPH });
    }
    const name = i.member?.displayName || i.user.globalName || i.user.username;
    data.participants[uid] = { at: Date.now(), name, gift: null, delivered: false };
    save();
    await i.deferReply({ flags: EPH });
    schedulePanelUpdate(client, 5000);
    const gif = await makeHangGif(treeList(), uid);
    await i.editReply(hangReply(uid, gif)).catch(async (err) => {
      console.error('[양말] GIF 답장 실패:', err.message);
      await i.editReply({ content: fill(data.replies.hung, uid) }).catch(() => {});
    });

    const c = hungDmContainer(uid);
    try {
      await i.user.send({ components: [c], flags: V2, files: thumbFiles() });
    } catch {
      await i.followUp({
        content: 'DM이 닫혀 있어서 안내를 못 보냈어요.\n선물도 DM으로 오니까 **서버 프로필 → 개인정보 → 다이렉트 메시지 허용**을 켜주세요.',
        flags: EPH,
      }).catch(() => {});
    }
  }
}

// ---------- 연결 ----------
let started = false;

function commands() {
  return [commandData];
}

// SODDU SHOP 서버에만 /양말설정 등록 (서버 명령어는 바로 반영돼요)
async function registerGuild(client, guildId) {
  if (!guildId) { console.error('[양말] 홈 서버를 못 찾아서 /양말설정을 등록 못 했어요 (HOME_GUILD_ID 환경변수 확인)'); return; }
  const guild = await client.guilds.fetch(guildId);
  await guild.commands.create(commandData.toJSON());
  console.log(`[양말] /양말설정 등록 완료 (${guild.name})`);
}

function init(client, opts = {}) {
  if (opts.isAdmin) isAdminFn = (m) => { try { return !!m && opts.isAdmin(m); } catch { return false; } };
  if (started) return;
  started = true;
  updatePanel(client);
  // 30초마다: 공개 시간 확인 + 남은 시간 바뀌면 패널 갱신 (재시작돼도 이어서 처리)
  setInterval(() => {
    if (!data.revealed && Date.now() >= revealMs()) { reveal(client); return; }
    if (!data.revealed && !data.revealing && leftText() !== lastLeft) updatePanel(client);
  }, 30 * 1000);
  if (data.revealing && !data.revealed) reveal(client);
}

// 처리했으면 true
async function handle(i) {
  const client = i.client;
  try {
    if (i.isChatInputCommand() && i.commandName === '양말설정') {
      if (!canManage(i)) { await i.reply({ content: '관리자만 쓸 수 있어요.', flags: EPH }); return true; }
      rememberGuild(i.guild);
      const att = i.options.getAttachment('사진');
      if (!att) { save(); await i.reply(settingsView()); return true; }
      await i.deferReply();
      const note = await saveUploadedThumb(att, client);
      await i.editReply(settingsView({ note }));
      return true;
    }
    if (i.isModalSubmit() && i.customId.startsWith('sock:modal:')) {
      if (!canManage(i)) await i.reply({ content: '관리자만 쓸 수 있어요.', flags: EPH });
      else await handleModal(i, client);
      return true;
    }
    if ((i.isButton() || i.isAnySelectMenu()) && i.customId.startsWith('sock:set:')) {
      if (!canManage(i)) await i.reply({ content: '관리자만 쓸 수 있어요.', flags: EPH });
      else if (i.isButton()) await handleSettingsButton(i, client);
      else await handleSettingsSelect(i, client);
      return true;
    }
    if (i.isButton() && i.customId.startsWith('sock:')) { await handleButton(i, client); return true; }
  } catch (err) {
    console.error('[양말] 오류:', err);
    if (i.isRepliable() && !i.replied && !i.deferred) {
      i.reply({ content: '오류가 났어요. 잠시 후 다시 시도해주세요.', flags: EPH }).catch(() => {});
    }
    return true;
  }
  return false;
}

module.exports = { commands, registerGuild, init, handle };
