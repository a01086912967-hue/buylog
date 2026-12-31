// 새해 복주머니 열기 이벤트 (컴포넌트 V2)
// - /새해설정 (관리자) : 상품 · 마감 시간 · 등급별 횟수 · 채널을 패널 하나에서 설정
// - 메인 패널 [복주머니 열기] → 나만 보이는 GIF + 새해 운세 + 응모권 1~5장
// - 마감 시간이 되면 응모권이 많을수록 유리하게 자동 추첨 (한 사람은 한 번만 당첨)

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle, ChannelType, MessageFlags,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  StringSelectMenuBuilder, ChannelSelectMenuBuilder,
  MediaGalleryBuilder, MediaGalleryItemBuilder,
} = require('discord.js');
const { TIER_ROLES, resolveGrade } = require('./roles');
const { DATA_DIR } = require('./store'); // 다른 데이터와 같은 폴더 (Railway Volume)

const FILE = path.join(DATA_DIR, 'newyear-bag.json');
const V2 = MessageFlags.IsComponentsV2;
const EPH = MessageFlags.Ephemeral;

// ---------- 여기만 바꾸면 되는 값 ----------
// 응모권이 나올 확률 (합계 100)
const TICKET_CHANCE = [
  { n: 1, chance: 35 },
  { n: 2, chance: 30 },
  { n: 3, chance: 20 },
  { n: 4, chance: 10 },
  { n: 5, chance: 5 },
];
// 등급별 열 수 있는 횟수의 기본값 (/새해설정 → [열기 횟수] 에서 바꿀 수 있어요)
const GROUPS = [
  { key: 'member', label: '일반 회원', tiers: [], count: 1 },
  { key: 'low', label: '브론즈(구매자) ~ 실버', tiers: ['브론즈', '실버'], count: 2 },
  { key: 'mid', label: '골드 ~ 루비', tiers: ['골드', '루비'], count: 3 },
  { key: 'high', label: '에메랄드 ~ 크리스탈', tiers: ['에메랄드', '크리스탈'], count: 4 },
];
// GIF 가 다 열리고 나서 운세 글이 뜰 때까지 (밀리초)
const REVEAL_DELAY = 3400;

const DEFAULT = {
  drawAt: null,
  closed: false,
  drawing: false,
  drawn: false,
  announced: false,
  color: '#D7263D',
  guildId: null,
  panel: { channelId: null, messageId: null },
  resultChannelId: null, // 없으면 패널 채널에 발표
  limits: Object.fromEntries(GROUPS.map((g) => [g.key, g.count])),
  text: {
    title: '2027 새해 복주머니',
    description: '복주머니를 열면 새해 운세와 응모권이 나와요.\n응모권은 한 번에 1장에서 5장까지, 많이 모을수록 당첨 확률이 올라가요.',
    button: '복주머니 열기',
  },
  gifts: [],   // { id, name, desc, count }  count = 당첨 인원
  people: {},  // userId: { name, tickets, opens: [{ at, n }] }
  winners: [], // { id, tickets, gift, desc }
  excluded: [], // 재추첨으로 빠진 사람
};

// ---------- 운세 ----------
const LEVELS = {
  1: ['평온', '조용히 시작하지만 갈수록 풀리는 해예요. 서두르지 않는 사람이 이겨요.'],
  2: ['소길', '작은 행운이 자주 찾아와요. 사소한 약속을 잘 챙겨보세요.'],
  3: ['길', '하던 일에 속도가 붙는 해예요. 미뤄둔 것부터 꺼내보세요.'],
  4: ['대길', '바라던 일이 눈앞까지 와 있어요. 먼저 손을 뻗어보세요.'],
  5: ['천운', '올해 복이 여기 다 모였어요. 하고 싶던 일, 올해 하세요.'],
};
const LUCK = {
  연애운: [
    '먼저 보낸 메시지 하나가 분위기를 바꿔요.',
    '친구라고 생각했던 사람이 다르게 보이기 시작해요.',
    '밀당보다 솔직한 한마디가 훨씬 잘 통해요.',
    '봄이 오기 전에 설레는 일이 하나 생겨요.',
    '답장이 늦어도 마음이 없는 건 아니에요. 조금만 기다려보세요.',
    '취미가 같은 사람과 말이 유독 잘 통해요.',
    '지나간 인연보다 새로운 인연 쪽에 복이 있어요.',
    '웃는 얼굴이 올해 최고의 무기예요.',
    '우연히 같이 하게 된 게임이 인연의 시작이 돼요.',
    '지금은 나를 가꾸는 게 먼저예요. 인연은 여름쯤 따라와요.',
    '고백 운이 좋아요. 다만 새벽 두 시는 피하세요.',
    '곁에 있는 사람에게 고맙다고 말하면 더 가까워져요.',
  ],
  재물운: [
    '잊고 있던 돈이 뜻밖의 곳에서 나와요.',
    '장바구니에 하루만 더 넣어두면 돈이 굳어요.',
    '작게 모은 돈이 연말에 꽤 커져 있어요.',
    '올해는 뽑기 운이 평소보다 좋아요.',
    '충동구매만 넘기면 통장이 웃는 해예요.',
    '누군가 밥을 사는 일이 자주 생겨요. 맛있게 먹으면 복이 돼요.',
    '빌려준 것이 제때 돌아와요.',
    '세일 소식을 남들보다 먼저 듣게 돼요.',
    '큰 욕심보다 꾸준함에 돈이 붙어요.',
    '가을에 기분 좋은 수입이 하나 들어와요.',
    '필요한 걸 딱 맞는 가격에 만나요.',
    '친구와의 돈거래만 조심하면 새는 곳이 없어요.',
  ],
  건강운: [
    '잠을 한 시간만 늘려도 하루가 달라져요.',
    '물을 자주 마시면 컨디션이 눈에 띄게 올라와요.',
    '스트레칭이 올해의 보약이에요.',
    '겨울 감기만 잘 넘기면 일 년이 든든해요.',
    '밤샘을 줄이는 만큼 운이 쌓여요.',
    '자주 걷는 사람에게 좋은 소식이 와요.',
    '눈이 피곤한 해예요. 가끔 창밖을 봐주세요.',
    '맛있는 걸 먹고 푹 쉬는 게 최고의 처방이에요.',
    '아침을 챙겨 먹으면 하루가 술술 풀려요.',
    '몸이 가벼워지는 해예요. 새 운동을 시작하기 좋아요.',
  ],
  '공부·일운': [
    '벼락치기가 한 번은 통해요. 두 번은 안 통해요.',
    '어렵던 게 갑자기 이해되는 날이 와요.',
    '옆 사람에게 물어보면 반나절을 아껴요.',
    '시작이 반이에요. 올해는 특히 그래요.',
    '정리만 잘해도 절반은 끝나요.',
    '칭찬받을 일이 생겨요. 겸손한 척은 조금만 하세요.',
    '실수한 자리에서 더 좋은 방법을 찾아요.',
    '상반기에 뿌린 게 하반기에 돌아와요.',
    '집중이 가장 잘 되는 시간은 생각보다 이른 시간이에요.',
    '포기하려던 순간이 사실 거의 다 온 순간이에요.',
  ],
};
const COLORS = ['빨강', '주황', '노랑', '초록', '하늘색', '남색', '보라', '분홍', '하양', '금색'];
const pick = (arr) => arr[crypto.randomInt(arr.length)];

function rollTickets() {
  let r = crypto.randomInt(TICKET_CHANCE.reduce((s, t) => s + t.chance, 0));
  for (const t of TICKET_CHANCE) { if (r < t.chance) return t.n; r -= t.chance; }
  return 1;
}
function fortuneText(n) {
  const [level, line] = LEVELS[n];
  return [
    `**총운 \`${level}\`**\n${line}`,
    ...Object.entries(LUCK).map(([k, v]) => `**${k}**\n${pick(v)}`),
    `-# 행운의 숫자 ${crypto.randomInt(1, 100)} · 행운의 색 ${pick(COLORS)}`,
  ].join('\n\n');
}

// ---------- 저장 ----------
const clone = (o) => JSON.parse(JSON.stringify(o));
let data = load();

function load() {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') { // 파일이 깨졌으면 덮어쓰지 말고 따로 남겨둬요
      console.error('[복주머니] 저장 파일을 못 읽었어요:', err.message);
      try { fs.renameSync(FILE, `${FILE}.broken-${Date.now()}`); } catch {}
    }
    return clone(DEFAULT);
  }
  const base = clone(DEFAULT);
  return {
    ...base, ...raw,
    panel: { ...base.panel, ...(raw.panel || {}) },
    limits: { ...base.limits, ...(raw.limits || {}) },
    text: { ...base.text, ...(raw.text || {}) },
  };
}
function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, FILE);
}

// ---------- 시간 (한국시간) ----------
const unix = (iso) => Math.floor(new Date(iso).getTime() / 1000);
function kstInput(iso) {
  const d = new Date(new Date(iso).getTime() + 9 * 3600e3);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}
function parseKST(input) {
  const m = String(input).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const p = (n) => String(n).padStart(2, '0');
  const iso = `${m[1]}-${p(m[2])}-${p(m[3])}T${p(m[4])}:${m[5]}:00`;
  const d = new Date(`${iso}+09:00`);
  // 2월 31일처럼 없는 날짜는 거절해요
  if (isNaN(d) || kstInput(d.toISOString()) !== iso.slice(0, 16).replace('T', ' ')) return null;
  return d;
}
const isOver = () => data.drawn || data.drawing || (!!data.drawAt && Date.now() >= new Date(data.drawAt).getTime());

// ---------- 등급별 횟수 ----------
function groupOf(member) {
  const { tier } = resolveGrade(member);
  return (tier && GROUPS.find((g) => g.tiers.includes(tier.name))) || GROUPS[0];
}
const limitOf = (member) => data.limits[groupOf(member).key];
// 패널에는 서버의 실제 역할 이름으로 보여요
function groupName(g) {
  if (!g.tiers.length) return g.label;
  return g.tiers.map((n) => TIER_ROLES.find((r) => r.name === n)).filter(Boolean).map((r) => `<@&${r.id}>`).join(' ');
}

const totals = () => {
  const list = Object.values(data.people);
  return { people: list.length, tickets: list.reduce((s, p) => s + p.tickets, 0) };
};
const totalWinners = () => data.gifts.reduce((s, g) => s + g.count, 0);

// ---------- V2 도우미 ----------
const txt = (c) => new TextDisplayBuilder().setContent(c);
const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
const box = () => new ContainerBuilder().setAccentColor(parseInt(data.color.slice(1), 16));
const btn = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const NO_PING = { parse: [] };

// GIF 파일은 이 파일과 같은 폴더에 있어야 해요. 없으면 글만 보내요
const gifPath = (name) => path.join(__dirname, name);
const hasGif = (name) => fs.existsSync(gifPath(name));
const gifFile = (name) => (hasGif(name) ? [{ attachment: gifPath(name), name }] : []);
function addGif(c, name) {
  if (hasGif(name)) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${name}`)));
  return c;
}

// ---------- 메인 패널 ----------
function panelContainer(preview = false) {
  const { people, tickets } = totals();
  const c = addGif(box(), 'bag-panel.gif');
  c.addTextDisplayComponents(txt(`# ${data.text.title}\n${data.text.description}`));
  c.addSeparatorComponents(sep());
  c.addTextDisplayComponents(txt(`**열 수 있는 횟수**\n${GROUPS.map((g) => `${groupName(g)} \`${data.limits[g.key]}번\``).join('\n')}`));
  if (data.gifts.length) {
    c.addSeparatorComponents(sep());
    c.addTextDisplayComponents(txt(`**상품** \`총 ${totalWinners()}명\`\n${data.gifts.map((g) => `${g.name} \`${g.count}명\``).join('\n')}`.slice(0, 1500)));
  }
  c.addSeparatorComponents(sep());
  let when = '`아직 안 정했어요`';
  if (data.drawn) when = '`추첨 완료`';
  else if (data.drawing) when = '`추첨하는 중`';
  else if (data.drawAt) when = `<t:${unix(data.drawAt)}:f> (<t:${unix(data.drawAt)}:R>)`;
  c.addTextDisplayComponents(txt(`**추첨** ${when}\n**참여** \`${people}명\` · **나온 응모권** \`${tickets}장\`${data.closed && !data.drawn ? '\n-# 지금은 참여를 잠시 멈췄어요.' : ''}`));
  if (data.drawn && data.winners.length) {
    c.addTextDisplayComponents(txt(`**당첨자**\n${data.winners.map((w) => `<@${w.id}> ${w.gift}`).join('\n')}`.slice(0, 1200)));
  }
  c.addActionRowComponents(row(
    btn('bag:open', data.text.button, ButtonStyle.Danger).setDisabled(preview || isOver() || data.closed),
    btn('bag:mine', '내 응모권').setDisabled(preview),
  ));
  return c;
}

let updateTimer = null;
function schedulePanelUpdate(client, delay = 5000) {
  if (updateTimer) return;
  updateTimer = setTimeout(async () => { updateTimer = null; await updatePanel(client); }, delay);
}
async function updatePanel(client) {
  const { channelId, messageId } = data.panel;
  if (!channelId || !messageId) return;
  try {
    const ch = await client.channels.fetch(channelId);
    const msg = await ch.messages.fetch(messageId);
    // GIF 는 처음 올린 걸 그대로 쓰고 글자만 바꿔요
    await msg.edit({ components: [panelContainer()], flags: V2, allowedMentions: NO_PING });
  } catch (err) {
    console.error('[복주머니] 패널 수정 실패:', err.message);
  }
}
async function postPanel(client, channel) {
  const msg = await channel.send({ components: [panelContainer()], flags: V2, files: gifFile('bag-panel.gif'), allowedMentions: NO_PING });
  const old = { ...data.panel };
  data.panel = { channelId: channel.id, messageId: msg.id };
  data.guildId = channel.guild.id;
  save();
  if (old.channelId && old.messageId) { // 새로 올린 뒤에 예전 패널을 지워요
    try { await (await (await client.channels.fetch(old.channelId)).messages.fetch(old.messageId)).delete(); } catch {}
  }
}

// ---------- 복주머니 열기 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const eph = (i, content) => i.reply({ content, flags: EPH, allowedMentions: NO_PING });

async function openBag(i, client) {
  const uid = i.user.id;
  if (isOver()) return eph(i, '이벤트가 끝났어요. 다음에 또 만나요.');
  if (data.closed) return eph(i, '지금은 참여를 잠시 멈췄어요.');

  const limit = limitOf(i.member);
  const me = data.people[uid] || { name: '', tickets: 0, opens: [] };
  if (me.opens.length >= limit) {
    const idx = GROUPS.indexOf(groupOf(i.member));
    const next = GROUPS.slice(idx + 1).find((g) => data.limits[g.key] > limit);
    return eph(i, `복주머니를 다 열었어요. (\`${me.opens.length} / ${limit}번\`)\n모은 응모권은 \`${me.tickets}장\`이에요.${next ? `\n-# ${groupName(next)} 등급은 \`${data.limits[next.key]}번\` 열 수 있어요.` : ''}`);
  }

  // 결과를 먼저 저장해요 (연타하거나 봇이 재시작돼도 횟수가 안 꼬여요)
  const n = rollTickets();
  me.name = i.member?.displayName || i.user.globalName || i.user.username;
  me.tickets += n;
  me.opens.push({ at: Date.now(), n });
  data.people[uid] = me;
  save();
  schedulePanelUpdate(client);

  const total = me.tickets;
  const left = limit - me.opens.length;
  const gif = `bag-${n}.gif`;
  await i.deferReply({ flags: EPH });
  if (hasGif(gif)) {
    const c = addGif(box(), gif).addTextDisplayComponents(txt('-# 복주머니가 들썩들썩해요…'));
    const shown = await i.editReply({ components: [c], flags: V2, files: gifFile(gif) }).then(() => true, (err) => {
      console.error('[복주머니] GIF 보내기 실패:', err.message);
      return false;
    });
    if (shown) {
      await sleep(REVEAL_DELAY);
      const view = { components: [resultContainer(addGif(box(), gif), n, total, left)], flags: V2 };
      // 올린 GIF 를 그대로 두고 글만 붙여요. 안 되면 GIF 까지 다시 올려요
      return i.editReply(view).catch(() => i.editReply({ ...view, files: gifFile(gif), attachments: [] }));
    }
  }
  return i.editReply({ components: [resultContainer(box(), n, total, left)], flags: V2 });
}

function resultContainer(c, n, total, left) {
  c.addTextDisplayComponents(txt(`## 응모권 ${n}장이 나왔어요`));
  c.addSeparatorComponents(sep());
  c.addTextDisplayComponents(txt(fortuneText(n)));
  c.addSeparatorComponents(sep());
  c.addTextDisplayComponents(txt(`**내 응모권** \`${total}장\` · **남은 횟수** \`${left}번\``));
  if (left > 0) c.addActionRowComponents(row(btn('bag:open', '한 번 더 열기', ButtonStyle.Danger)));
  return c;
}

function myTickets(i) {
  const me = data.people[i.user.id];
  const limit = limitOf(i.member);
  if (!me) return eph(i, `아직 복주머니를 안 열었어요. \`${limit}번\` 열 수 있어요.`);
  const win = data.winners.find((w) => w.id === i.user.id);
  let last = `남은 횟수 \`${Math.max(0, limit - me.opens.length)}번\``;
  if (data.drawn) last = win ? `축하해요, **${win.gift}** 당첨이에요!` : '이번에는 아쉽게 당첨되지 않았어요. 새해 복 많이 받으세요.';
  return eph(i, `내 응모권 \`${me.tickets}장\` (${me.opens.map((o) => `${o.n}장`).join(' + ')})\n${last}`);
}

// ---------- 추첨 ----------
// 응모권 수만큼 확률이 올라가요. 뽑힌 사람은 빠지고 다음 사람을 뽑아요
function pickWeighted(pool) {
  let r = crypto.randomInt(pool.reduce((s, p) => s + p.tickets, 0));
  for (const p of pool) { if (r < p.tickets) return p; r -= p.tickets; }
  return pool[pool.length - 1];
}
async function isInGuild(client, uid) {
  try {
    const guild = await client.guilds.fetch(data.guildId);
    await guild.members.fetch(uid);
    return true;
  } catch (err) {
    return err.code !== 10007; // 10007 = 서버에 없는 사람. 다른 오류면 자격을 뺏지 않아요
  }
}
async function pickOne(client, pool) {
  while (pool.length) {
    const p = pickWeighted(pool);
    pool.splice(pool.indexOf(p), 1);
    if (await isInGuild(client, p.id)) return p;
  }
  return null;
}
const candidates = () => {
  const out = new Set([...data.winners.map((w) => w.id), ...data.excluded]);
  return Object.entries(data.people).filter(([id, p]) => !out.has(id) && p.tickets > 0).map(([id, p]) => ({ id, tickets: p.tickets }));
};

let busy = false;
async function draw(client) {
  if (busy || (data.drawn && data.announced)) return;
  busy = true;
  try {
    if (!data.drawn) {
      data.drawing = true;
      save();
      const slots = data.gifts.flatMap((g) => Array.from({ length: g.count }, () => g));
      const pool = candidates();
      const winners = [];
      for (const g of slots) {
        const p = await pickOne(client, pool);
        if (!p) break;
        winners.push({ id: p.id, tickets: p.tickets, gift: g.name, desc: g.desc || '' });
      }
      data.winners = winners; // 결과를 저장한 뒤에 발표해요 (중간에 꺼져도 다시 안 뽑아요)
      data.drawing = false;
      data.drawn = true;
      save();
    }
    await updatePanel(client);
    await announce(client);
    data.announced = true;
    save();
  } catch (err) {
    console.error('[복주머니] 추첨/발표 실패 (30초 뒤 다시 해요):', err.message);
  } finally {
    busy = false;
  }
}

const winnerLine = (w) => `<@${w.id}> **${w.gift}**${w.desc ? `\n${w.desc}` : ''}\n-# 응모권 ${w.tickets}장`;
async function announce(client) {
  const chId = data.resultChannelId || data.panel.channelId;
  if (!chId) return;
  const { people, tickets } = totals();
  const ch = await client.channels.fetch(chId);
  const c = box();
  c.addTextDisplayComponents(txt('# 새해 복주머니 당첨자 발표'));
  c.addSeparatorComponents(sep());
  c.addTextDisplayComponents(txt((data.winners.length ? data.winners.map(winnerLine).join('\n\n') : '참여한 사람이 없어서 당첨자를 뽑지 못했어요.').slice(0, 3000)));
  c.addSeparatorComponents(sep());
  c.addTextDisplayComponents(txt(`-# ${people}명이 응모권 ${tickets}장을 모았어요. 모두 새해 복 많이 받으세요.`));
  await ch.send({ components: [c], flags: V2, allowedMentions: { users: data.winners.map((w) => w.id).slice(0, 100) } });
}

async function reroll(client, uid) {
  if (busy) return '지금 추첨하는 중이에요. 잠시 후 다시 해주세요.';
  const idx = data.winners.findIndex((w) => w.id === uid);
  if (idx < 0) return '그 당첨자를 찾을 수 없어요.';
  busy = true;
  try {
    const old = data.winners[idx];
    const p = await pickOne(client, candidates());
    if (!p) return '다시 뽑을 수 있는 참여자가 없어요.';
    data.excluded.push(old.id);
    data.winners[idx] = { ...old, id: p.id, tickets: p.tickets };
    save();
    schedulePanelUpdate(client, 0);
    try {
      const ch = await client.channels.fetch(data.resultChannelId || data.panel.channelId);
      const c = box().addTextDisplayComponents(txt(`## 재추첨 결과\n${winnerLine(data.winners[idx])}`));
      await ch.send({ components: [c], flags: V2, allowedMentions: { users: [p.id] } });
    } catch (err) {
      console.error('[복주머니] 재추첨 발표 실패:', err.message);
      return `<@${p.id}>님으로 다시 뽑았는데 발표 글을 못 올렸어요. 채널 권한을 확인해주세요.`;
    }
    return `<@${p.id}>님으로 다시 뽑았어요.`;
  } finally {
    busy = false;
  }
}

// ---------- 설정 패널 (/새해설정) ----------
const commandData = new SlashCommandBuilder()
  .setName('새해설정')
  .setDescription('새해 복주머니 이벤트 설정 패널 열기')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setDMPermission(false);

function settingsContainer(state = {}) {
  const { people, tickets } = totals();
  const status = data.drawn ? '추첨 완료' : data.drawing ? '추첨 중' : data.closed ? '일시 정지' : data.panel.messageId ? '진행 중' : '준비 중';
  const c = box();
  c.addTextDisplayComponents(txt(`## 새해 복주머니 설정${state.note ? `\n> ${state.note}` : ''}`));
  c.addTextDisplayComponents(txt([
    `**상태** \`${status}\` · **참여** \`${people}명\` · **응모권** \`${tickets}장\``,
    `**추첨 시간** ${data.drawAt ? `\`${kstInput(data.drawAt)}\`` : '`아직 안 정함`'}`,
    `**패널 채널** ${data.panel.channelId ? `<#${data.panel.channelId}>` : '`아직 안 올림`'}`,
    `**발표 채널** ${data.resultChannelId ? `<#${data.resultChannelId}>` : '`패널 채널과 같음`'}`,
    `**열기 횟수** ${GROUPS.map((g) => `${g.label} \`${data.limits[g.key]}번\``).join(' · ')}`,
  ].join('\n')));
  const missing = ['bag-panel.gif', ...TICKET_CHANCE.map((t) => `bag-${t.n}.gif`)].filter((f) => !hasGif(f));
  if (missing.length) c.addTextDisplayComponents(txt(`-# GIF 파일이 없어요: ${missing.join(', ')} (index.js 와 같은 곳에 올려주세요)`));
  c.addSeparatorComponents(sep());
  c.addTextDisplayComponents(txt((data.gifts.length
    ? `**상품 · 총 \`${totalWinners()}명\` 당첨**\n${data.gifts.map((g, i) => `${i + 1}. ${g.name} \`${g.count}명\``).join('\n')}`
    : '**상품**\n-# 아직 없어요. [상품 추가]로 넣어주세요.').slice(0, 1500)));
  if (data.drawn) c.addTextDisplayComponents(txt(`**당첨자**\n${data.winners.map((w) => `<@${w.id}> ${w.gift}`).join('\n') || '없음'}`.slice(0, 1200)));
  c.addSeparatorComponents(sep());

  c.addActionRowComponents(row(
    btn('bag:set:giftadd', '상품 추가', ButtonStyle.Success),
    btn('bag:set:time', '추첨 시간'),
    btn('bag:set:limits', '열기 횟수'),
    btn('bag:set:text', '패널 문구'),
    btn('bag:set:preview', '미리보기', ButtonStyle.Primary),
  ));
  c.addActionRowComponents(row(
    new ChannelSelectMenuBuilder().setCustomId('bag:set:panelch').setPlaceholder('패널 올릴 채널 선택').setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
  ));
  c.addActionRowComponents(row(
    new ChannelSelectMenuBuilder().setCustomId('bag:set:resultch').setPlaceholder('당첨자 발표 채널 선택 (안 고르면 패널 채널)').setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
  ));
  if (data.gifts.length && !data.drawn) {
    c.addActionRowComponents(row(
      new StringSelectMenuBuilder().setCustomId('bag:set:gift').setPlaceholder('수정하거나 삭제할 상품 선택')
        .addOptions(data.gifts.slice(0, 25).map((g) => ({ label: g.name.slice(0, 100), description: `당첨 ${g.count}명`, value: String(g.id) }))),
    ));
  }
  if (data.drawn && data.winners.length) {
    c.addActionRowComponents(row(
      new StringSelectMenuBuilder().setCustomId('bag:set:reroll').setPlaceholder('다시 뽑을 당첨자 선택 (연락이 안 될 때)')
        .addOptions(data.winners.slice(0, 25).map((w) => ({ label: (data.people[w.id]?.name || w.id).slice(0, 100), description: w.gift.slice(0, 100), value: w.id }))),
    ));
  }

  const g = state.giftId && data.gifts.find((x) => String(x.id) === String(state.giftId));
  if (g) {
    c.addTextDisplayComponents(txt(`**선택한 상품: ${g.name}**${g.desc ? `\n${g.desc}` : ''}`));
    c.addActionRowComponents(row(
      btn(`bag:set:giftedit:${g.id}`, '수정', ButtonStyle.Primary),
      btn(`bag:set:giftdel:${g.id}`, '삭제', ButtonStyle.Danger),
      btn('bag:set:refresh', '취소'),
    ));
  } else if (state.confirm) {
    c.addTextDisplayComponents(txt({
      draw: `**지금 바로 추첨할까요?**\n참여자 \`${people}명\` 중 \`${Math.min(people, totalWinners())}명\`을 뽑아서 바로 발표해요. 되돌릴 수 없어요.`,
      reset: '**참여 기록을 초기화할까요?**\n모은 응모권과 당첨 결과가 전부 사라져요. 상품과 문구는 그대로예요.',
      reroll: `**<@${state.uid}>님을 빼고 다시 뽑을까요?**\n새 당첨자가 바로 발표돼요. 되돌릴 수 없어요.`,
    }[state.confirm]));
    c.addActionRowComponents(row(
      btn(state.confirm === 'reroll' ? `bag:set:rerollyes:${state.uid}` : `bag:set:${state.confirm}yes`, '확인', ButtonStyle.Danger),
      btn('bag:set:refresh', '취소'),
    ));
  } else {
    c.addActionRowComponents(row(
      btn('bag:set:pause', data.closed ? '다시 열기' : '잠시 멈추기').setDisabled(data.drawn),
      btn('bag:set:people', '참여자 보기'),
      btn('bag:set:drawask', '지금 추첨', ButtonStyle.Danger).setDisabled(data.drawn || data.drawing),
      btn('bag:set:resetask', '초기화', ButtonStyle.Danger).setDisabled(data.drawing),
      btn('bag:set:refresh', '새로고침'),
    ));
  }
  return c;
}
const settingsView = (state) => ({ components: [settingsContainer(state)], flags: V2, allowedMentions: NO_PING });

function input(id, label, value, style, max, required = true) {
  const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setMaxLength(max).setRequired(required);
  if (value !== undefined && value !== null && String(value) !== '') t.setValue(String(value).slice(0, max));
  return row(t);
}
const modal = (id, title, ...rows) => new ModalBuilder().setCustomId(id).setTitle(title).addComponents(...rows);
const giftModal = (id, g) => modal(id, g ? '상품 수정' : '상품 추가',
  input('name', '상품 이름 (예: 1,000 로벅스)', g?.name, TextInputStyle.Short, 80),
  input('count', '당첨 인원', g ? g.count : 1, TextInputStyle.Short, 3),
  input('desc', '받는 방법 (당첨 발표에 같이 나와요)', g?.desc, TextInputStyle.Paragraph, 300, false));

async function handleSettingsButton(i, client) {
  const [, , act, arg] = i.customId.split(':');
  const show = (state) => i.update(settingsView(state));
  switch (act) {
    case 'refresh': return show();
    case 'giftadd':
      if (data.drawn) return show({ note: '추첨이 끝났어요. 새로 하려면 먼저 초기화해주세요.' });
      if (data.gifts.length >= 25) return show({ note: '상품은 25개까지 넣을 수 있어요.' });
      return i.showModal(giftModal('bag:modal:giftadd'));
    case 'giftedit': {
      const g = data.gifts.find((x) => String(x.id) === arg);
      return g && !data.drawn ? i.showModal(giftModal(`bag:modal:giftedit:${g.id}`, g)) : show({ note: '지금은 수정할 수 없는 상품이에요.' });
    }
    case 'giftdel':
      if (data.drawn) return show({ note: '추첨이 끝나서 삭제할 수 없어요.' });
      data.gifts = data.gifts.filter((x) => String(x.id) !== arg);
      save(); schedulePanelUpdate(client, 0);
      return show({ note: '상품을 삭제했어요.' });
    case 'time': return i.showModal(modal('bag:modal:time', '추첨 시간',
      input('time', '한국시간 (예: 2027-01-03 21:00)', data.drawAt ? kstInput(data.drawAt) : '', TextInputStyle.Short, 16)));
    case 'limits': return i.showModal(modal('bag:modal:limits', '등급별 열기 횟수 (0~20)',
      ...GROUPS.map((g) => input(g.key, g.label, data.limits[g.key], TextInputStyle.Short, 2))));
    case 'text': return i.showModal(modal('bag:modal:text', '패널 문구',
      input('title', '제목', data.text.title, TextInputStyle.Short, 100),
      input('description', '설명', data.text.description, TextInputStyle.Paragraph, 1000),
      input('button', '버튼 글자', data.text.button, TextInputStyle.Short, 40)));
    case 'pause':
      data.closed = !data.closed; save(); schedulePanelUpdate(client, 0);
      return show({ note: data.closed ? '참여를 잠시 멈췄어요. 추첨 시간이 되면 추첨은 그대로 해요.' : '다시 참여할 수 있게 열었어요.' });
    case 'people': {
      const list = Object.entries(data.people).sort((a, b) => b[1].tickets - a[1].tickets);
      const c = box().addTextDisplayComponents(txt(`## 참여자 \`${list.length}명\`\n${list.slice(0, 50).map(([id, p]) => `<@${id}> \`${p.tickets}장\``).join('\n') || '-# 아직 없어요.'}${list.length > 50 ? `\n-# 외 ${list.length - 50}명` : ''}`));
      return i.reply({ components: [c], flags: V2 | EPH, allowedMentions: NO_PING });
    }
    case 'preview': {
      await i.deferReply({ flags: EPH });
      await i.editReply({ components: [panelContainer(true)], flags: V2, files: gifFile('bag-panel.gif'), allowedMentions: NO_PING });
      const n = rollTickets(); // 기록에는 안 남아요
      const c = resultContainer(addGif(box(), `bag-${n}.gif`), n, n, 0);
      return i.followUp({ components: [c], flags: V2 | EPH, files: gifFile(`bag-${n}.gif`) });
    }
    case 'drawask':
      if (!data.gifts.length) return show({ note: '상품을 먼저 넣어주세요.' });
      if (!data.panel.channelId) return show({ note: '패널을 먼저 올려주세요.' });
      return show({ confirm: 'draw' });
    case 'drawyes':
      if (data.drawn || busy || !data.gifts.length || !data.panel.channelId) return show({ note: '지금은 추첨할 수 없어요.' });
      await i.deferUpdate();
      await draw(client);
      return i.editReply(settingsView({ note: data.announced ? '추첨하고 당첨자를 발표했어요.' : '추첨은 됐는데 발표 글을 못 올렸어요. 발표 채널 권한을 확인해주세요. 30초마다 다시 시도해요.' }));
    case 'resetask': return show({ confirm: 'reset' });
    case 'resetyes':
      if (busy) return show({ note: '지금 추첨하는 중이에요. 잠시 후 다시 해주세요.' });
      Object.assign(data, { people: {}, winners: [], excluded: [], drawn: false, drawing: false, announced: false, closed: false });
      if (data.drawAt && Date.now() >= new Date(data.drawAt).getTime()) data.drawAt = null; // 지난 시간이 남아 바로 추첨되는 걸 막아요
      save(); schedulePanelUpdate(client, 0);
      return show({ note: `초기화했어요.${data.drawAt ? '' : ' 추첨 시간을 다시 정해주세요.'}` });
    case 'rerollyes': {
      await i.deferUpdate();
      return i.editReply(settingsView({ note: await reroll(client, arg) }));
    }
    default: return show();
  }
}

async function handleSettingsSelect(i, client) {
  const act = i.customId.split(':')[2];
  if (act === 'gift') return i.update(settingsView({ giftId: i.values[0] }));
  if (act === 'reroll') return i.update(settingsView({ confirm: 'reroll', uid: i.values[0] }));
  if (act === 'resultch') {
    data.resultChannelId = i.values[0]; save();
    return i.update(settingsView({ note: '발표 채널을 정했어요.' }));
  }
  if (act === 'panelch') {
    if (!data.gifts.length || !data.drawAt) return i.update(settingsView({ note: '상품과 추첨 시간을 먼저 정해주세요.' }));
    if (isOver()) return i.update(settingsView({ note: '추첨 시간이 지났어요. 추첨 시간을 다시 정하거나 초기화해주세요.' }));
    await i.deferUpdate();
    try {
      await postPanel(client, await client.channels.fetch(i.values[0]));
      return i.editReply(settingsView({ note: '패널을 올렸어요.' }));
    } catch (err) {
      console.error('[복주머니] 패널 올리기 실패:', err.message);
      return i.editReply(settingsView({ note: '패널을 못 올렸어요. 봇에게 그 채널의 메시지 보내기와 파일 첨부 권한이 있는지 확인해주세요.' }));
    }
  }
}

function readGift(i) {
  const count = Number(i.fields.getTextInputValue('count').trim());
  if (!Number.isInteger(count) || count < 1 || count > 100) return { error: '당첨 인원은 1에서 100 사이 숫자로 넣어주세요.' };
  return { name: i.fields.getTextInputValue('name').trim(), desc: i.fields.getTextInputValue('desc').trim(), count };
}
async function handleModal(i, client) {
  const [, , act, arg] = i.customId.split(':');
  const val = (k) => i.fields.getTextInputValue(k).trim();
  const done = (note) => { save(); schedulePanelUpdate(client, 0); return i.update(settingsView({ note })); };
  const fail = (note) => i.update(settingsView({ note }));

  if (act === 'giftadd' || act === 'giftedit') {
    if (data.drawn || data.drawing) return fail('추첨이 시작돼서 상품을 바꿀 수 없어요.');
    const g = readGift(i);
    if (g.error) return fail(g.error);
    if (act === 'giftadd') { data.gifts.push({ id: Date.now(), ...g }); return done(`${g.name} 상품을 추가했어요.`); }
    const target = data.gifts.find((x) => String(x.id) === arg);
    if (!target) return fail('그 상품을 찾을 수 없어요.');
    Object.assign(target, g);
    return done(`${g.name} 상품을 수정했어요.`);
  }
  if (act === 'time') {
    if (data.drawn || data.drawing) return fail('추첨이 끝났어요. 새로 하려면 먼저 초기화해주세요.');
    const d = parseKST(val('time'));
    if (!d) return fail('시간 형식이 틀렸어요. 예: 2027-01-03 21:00');
    if (d.getTime() <= Date.now()) return fail('이미 지난 시간이에요. 앞으로 올 시간으로 넣어주세요.');
    data.drawAt = d.toISOString();
    return done(`추첨 시간을 ${kstInput(data.drawAt)}로 정했어요.`);
  }
  if (act === 'limits') {
    const next = {};
    for (const g of GROUPS) {
      const n = Number(val(g.key));
      if (!val(g.key) || !Number.isInteger(n) || n < 0 || n > 20) return fail('횟수는 0에서 20 사이 숫자로 넣어주세요.');
      next[g.key] = n;
    }
    data.limits = next;
    return done('열기 횟수를 바꿨어요.');
  }
  if (act === 'text') {
    for (const k of ['title', 'description', 'button']) data.text[k] = val(k) || DEFAULT.text[k];
    return done('패널 문구를 바꿨어요.');
  }
}

// ---------- 연결 ----------
let isAdminFn = null;
let started = false;
const canManage = (i) => !!i.member && (i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) || (isAdminFn && isAdminFn(i.member)));

async function registerGuild(client, guildId) {
  if (!guildId) { console.error('[복주머니] 홈 서버를 못 찾아서 /새해설정을 등록 못 했어요 (HOME_GUILD_ID 환경변수 확인)'); return; }
  const guild = await client.guilds.fetch(guildId);
  await guild.commands.create(commandData.toJSON());
  console.log(`[복주머니] /새해설정 등록 완료 (${guild.name})`);
}

// 추첨 시간이 됐거나, 추첨·발표 중에 꺼졌으면 이어서 해요
function tick(client) {
  if (data.drawn ? !data.announced : data.drawing || (data.drawAt && data.gifts.length && data.panel.channelId && isOver())) return draw(client);
}
function init(client, opts = {}) {
  if (opts.isAdmin) isAdminFn = (m) => { try { return !!opts.isAdmin(m); } catch { return false; } };
  if (started) return;
  started = true;
  updatePanel(client);
  tick(client);
  setInterval(() => tick(client), 30 * 1000);
}

// 처리했으면 true
async function handle(i) {
  const isCmd = i.isChatInputCommand() && i.commandName === '새해설정';
  const id = i.customId || '';
  if (!isCmd && !id.startsWith('bag:')) return false;
  const client = i.client;
  try {
    if (id === 'bag:open') await openBag(i, client);
    else if (id === 'bag:mine') await myTickets(i);
    else if (!canManage(i)) await eph(i, '관리자만 쓸 수 있어요.');
    else if (isCmd) await i.reply({ ...settingsView(), flags: V2 | EPH });
    else if (i.isModalSubmit()) await handleModal(i, client);
    else if (i.isButton()) await handleSettingsButton(i, client);
    else if (i.isAnySelectMenu()) await handleSettingsSelect(i, client);
  } catch (err) {
    console.error('[복주머니] 오류:', err);
    if (i.isRepliable() && !i.replied && !i.deferred) eph(i, '오류가 났어요. 잠시 후 다시 시도해주세요.').catch(() => {});
  }
  return true;
}

module.exports = { registerGuild, init, handle };
