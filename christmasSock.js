// 크리스마스 양말 걸기 이벤트
// - /양말설정 (관리자) : 패널 · 선물 · 문구 · 공개시간 설정
// - 패널 버튼 [양말 걸기] → DM 안내, 공개 시간이 되면 참여자 전원에게 선물 DM

const fs = require('fs');
const path = require('path');
const {
  SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
  ChannelType, MessageFlags,
} = require('discord.js');

// 저장 위치는 다른 데이터(store.js)와 같은 폴더 (Railway Volume)
const { DATA_DIR } = require('./store');
const FILE = path.join(DATA_DIR, 'sock.json');

const DEFAULT = {
  revealAt: '2026-12-25T21:00:00+09:00',
  revealed: false,
  revealing: false,
  closed: false,
  guildName: '',
  panel: { channelId: null, messageId: null },
  logChannelId: null,
  color: '#C0392B',
  showGifts: true,
  text: {
    title: '크리스마스 양말 걸기',
    description: '트리 옆에 양말을 걸어두면 크리스마스 밤에 산타가 선물을 넣어줘요.\n아래 버튼을 눌러 양말을 걸어주세요.',
    button: '양말 걸기',
    hungDm: '{user}님의 양말이 트리에 걸렸어요.\n산타는 {time}에 찾아와요.\n선물을 받으려면 DM을 꼭 열어두세요.',
    revealDm: '메리 크리스마스, {user}님!\n산타가 양말에 선물을 넣어두고 갔어요.',
    soldOut: '산타가 준비한 선물이 모두 나가서 이번엔 빈 양말이에요.\n내년에 다시 찾아올게요.',
  },
  gifts: [],        // { id, name, desc, weight, stock }  stock: -1 = 무제한
  participants: {}, // userId: { at, gift, delivered, dmFailed }
};

// ---------- 저장 ----------
let data = load();

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return {
      ...DEFAULT, ...raw,
      panel: { ...DEFAULT.panel, ...(raw.panel || {}) },
      text: { ...DEFAULT.text, ...(raw.text || {}) },
    };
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

// ---------- 도우미 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unix = () => Math.floor(new Date(data.revealAt).getTime() / 1000);
const isOver = () => data.revealed || data.revealing || Date.now() >= new Date(data.revealAt).getTime();

function fill(text, userId) {
  return text
    .replaceAll('{user}', `<@${userId}>`)
    .replaceAll('{time}', `<t:${unix()}:F>`)
    .replaceAll('{left}', `<t:${unix()}:R>`);
}

function parseKST(input) {
  const m = input.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const p = (n) => String(n).padStart(2, '0');
  const d = new Date(`${m[1]}-${p(m[2])}-${p(m[3])}T${p(m[4])}:${m[5]}:00+09:00`);
  return isNaN(d) ? null : d;
}

function giftLines(withAdmin) {
  const pool = data.gifts.filter((g) => g.weight > 0);
  const total = pool.reduce((s, g) => s + g.weight, 0);
  return data.gifts.map((g, i) => {
    if (!withAdmin) return `· ${g.name}`;
    const pct = total && g.weight > 0 ? ((g.weight / total) * 100).toFixed(1) : '0';
    const stock = g.stock === -1 ? '무제한' : `${g.stock}개 남음`;
    return `${i + 1}. **${g.name}** · 확률 ${pct}% · ${stock}${g.desc ? `\n   ${g.desc}` : ''}`;
  });
}

function pickGift() {
  const pool = data.gifts.filter((g) => g.weight > 0 && g.stock !== 0);
  const total = pool.reduce((s, g) => s + g.weight, 0);
  if (!total) return null;
  let r = Math.random() * total;
  for (const g of pool) {
    r -= g.weight;
    if (r < 0) {
      if (g.stock > 0) g.stock -= 1;
      return { name: g.name, desc: g.desc || '' };
    }
  }
  return null;
}

// ---------- 메인 패널 ----------
function panelEmbed() {
  const count = Object.keys(data.participants).length;
  const t = unix();
  const e = new EmbedBuilder()
    .setColor(data.color)
    .setTitle(`🎄 ${data.text.title}`)
    .setDescription(data.text.description)
    .addFields(
      {
        name: '🎅 산타 도착까지',
        value: data.revealed
          ? '산타가 다녀갔어요. DM을 확인해주세요!'
          : data.revealing
            ? '산타가 선물을 나눠주는 중이에요...'
            : `<t:${t}:R>\n<t:${t}:F>`,
        inline: true,
      },
      { name: '🧦 걸린 양말', value: `${count}개`, inline: true },
    );
  if (data.showGifts && data.gifts.length) {
    e.addFields({ name: '🎁 산타가 준비한 선물', value: giftLines(false).join('\n').slice(0, 1024) });
  }
  if (data.closed && !data.revealed) e.addFields({ name: '안내', value: '양말 걸기가 마감됐어요.' });
  if (data.guildName) e.setFooter({ text: data.guildName });
  return e;
}

function panelRow() {
  const off = isOver() || data.closed;
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('sock:hang').setLabel(data.text.button).setEmoji('🧦')
      .setStyle(ButtonStyle.Danger).setDisabled(off),
    new ButtonBuilder().setCustomId('sock:check').setLabel('내 양말 보기')
      .setStyle(ButtonStyle.Secondary),
  );
}

let updateTimer = null;
function schedulePanelUpdate(client, delay = 3000) {
  if (updateTimer) return;
  updateTimer = setTimeout(async () => {
    updateTimer = null;
    await updatePanel(client);
  }, delay);
}

async function updatePanel(client) {
  const { channelId, messageId } = data.panel;
  if (!channelId || !messageId) return;
  try {
    const ch = await client.channels.fetch(channelId);
    const msg = await ch.messages.fetch(messageId);
    await msg.edit({ embeds: [panelEmbed()], components: [panelRow()] });
  } catch (err) {
    console.error('[양말] 패널 수정 실패:', err.message);
  }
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

    const results = [];
    for (const [uid, p] of Object.entries(data.participants)) {
      if (p.delivered) { results.push([uid, p]); continue; }
      if (p.gift === null || p.gift === undefined) {
        p.gift = pickGift() || false; // false = 선물 없음
        save();
      }
      const e = new EmbedBuilder().setColor(data.color).setTitle('🎁 양말 속 선물이 도착했어요');
      let desc = fill(data.text.revealDm, uid) + '\n\n';
      desc += p.gift ? `**🎁 ${p.gift.name}**${p.gift.desc ? `\n${p.gift.desc}` : ''}` : fill(data.text.soldOut, uid);
      e.setDescription(desc);
      if (data.guildName) e.setFooter({ text: data.guildName });
      try {
        const user = await client.users.fetch(uid);
        await user.send({ embeds: [e] });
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
    const lines = results.map(([uid, p]) =>
      `<@${uid}> → ${p.gift ? p.gift.name : '선물 없음'}${p.dmFailed ? ' (DM 실패)' : ''}`);
    if (!lines.length) lines.push('참여자가 없었어요.');
    let chunk = '';
    const chunks = [];
    for (const l of lines) {
      if ((chunk + l).length > 3900) { chunks.push(chunk); chunk = ''; }
      chunk += l + '\n';
    }
    chunks.push(chunk);
    for (let i = 0; i < chunks.length; i++) {
      await ch.send({
        embeds: [new EmbedBuilder().setColor(data.color)
          .setTitle(`🎄 양말 선물 결과 ${chunks.length > 1 ? `(${i + 1}/${chunks.length})` : ''}`)
          .setDescription(chunks[i])],
        allowedMentions: { parse: [] },
      });
    }
  } catch (err) {
    console.error('[양말] 로그 전송 실패:', err.message);
  }
}

// ---------- 슬래시 명령어 ----------
const commandData = new SlashCommandBuilder()
  .setName('양말설정')
  .setDescription('크리스마스 양말 걸기 설정')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setDMPermission(false)
  .addSubcommand((s) => s.setName('패널').setDescription('양말 걸기 메인 패널 올리기')
    .addChannelOption((o) => o.setName('채널').setDescription('패널을 올릴 채널 (비우면 지금 채널)')
      .addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('패널문구').setDescription('패널 제목/설명/버튼 이름 수정'))
  .addSubcommand((s) => s.setName('dm문구').setDescription('양말 건 DM / 선물 공개 DM 문구 수정'))
  .addSubcommand((s) => s.setName('공개시간').setDescription('산타 도착(선물 공개) 시간 설정')
    .addStringOption((o) => o.setName('시간').setDescription('한국시간, 예: 2026-12-25 21:00').setRequired(true)))
  .addSubcommand((s) => s.setName('선물추가').setDescription('선물 추가')
    .addStringOption((o) => o.setName('이름').setDescription('선물 이름').setRequired(true))
    .addIntegerOption((o) => o.setName('확률').setDescription('뽑힐 비중 (숫자가 클수록 잘 나옴)').setRequired(true).setMinValue(1))
    .addIntegerOption((o) => o.setName('수량').setDescription('준비 수량 (비우면 무제한)').setMinValue(1))
    .addStringOption((o) => o.setName('설명').setDescription('DM에 같이 나올 설명 (받는 방법 등)')))
  .addSubcommand((s) => s.setName('선물수정').setDescription('선물 수정')
    .addIntegerOption((o) => o.setName('번호').setDescription('선물목록 번호').setRequired(true).setMinValue(1))
    .addStringOption((o) => o.setName('이름').setDescription('새 이름'))
    .addIntegerOption((o) => o.setName('확률').setDescription('새 비중 (0이면 안 나옴)').setMinValue(0))
    .addIntegerOption((o) => o.setName('수량').setDescription('새 수량 (-1이면 무제한)').setMinValue(-1))
    .addStringOption((o) => o.setName('설명').setDescription('새 설명')))
  .addSubcommand((s) => s.setName('선물삭제').setDescription('선물 삭제')
    .addIntegerOption((o) => o.setName('번호').setDescription('선물목록 번호').setRequired(true).setMinValue(1)))
  .addSubcommand((s) => s.setName('선물목록').setDescription('선물 목록과 확률 보기'))
  .addSubcommand((s) => s.setName('선물표시').setDescription('패널에 선물 이름 보여줄지 설정')
    .addBooleanOption((o) => o.setName('켜기').setDescription('보여주기').setRequired(true)))
  .addSubcommand((s) => s.setName('로그채널').setDescription('누가 뭘 받았는지 결과가 올라갈 관리자 채널')
    .addChannelOption((o) => o.setName('채널').setDescription('로그 채널').setRequired(true)
      .addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('색상').setDescription('패널/DM 색상')
    .addStringOption((o) => o.setName('색').setDescription('예: #C0392B').setRequired(true)))
  .addSubcommand((s) => s.setName('마감').setDescription('양말 걸기 마감/다시 열기')
    .addBooleanOption((o) => o.setName('마감').setDescription('true = 마감, false = 다시 열기').setRequired(true)))
  .addSubcommand((s) => s.setName('참여자').setDescription('양말 건 사람 보기'))
  .addSubcommand((s) => s.setName('지금공개').setDescription('시간 상관없이 지금 바로 선물 공개'))
  .addSubcommand((s) => s.setName('초기화').setDescription('참여자와 공개 기록 초기화 (선물 설정은 유지)'));

// ---------- 처리 ----------
const eph = { flags: MessageFlags.Ephemeral };

async function handleCommand(i, client) {
  if (!(i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) || isAdminFn(i.member))) {
    return i.reply({ content: '관리자만 쓸 수 있어요.', ...eph });
  }
  const sub = i.options.getSubcommand();

  if (sub === '패널') {
    const ch = i.options.getChannel('채널') || i.channel;
    data.guildName = i.guild.name;
    const msg = await ch.send({ embeds: [panelEmbed()], components: [panelRow()] });
    data.panel = { channelId: ch.id, messageId: msg.id };
    save();
    return i.reply({ content: `${ch}에 양말 걸기 패널을 올렸어요.`, ...eph });
  }

  if (sub === '패널문구') {
    const modal = new ModalBuilder().setCustomId('sock:modal:panel').setTitle('패널 문구 수정').addComponents(
      row(input('title', '제목', data.text.title, TextInputStyle.Short, 100)),
      row(input('description', '설명', data.text.description, TextInputStyle.Paragraph, 2000)),
      row(input('button', '버튼 이름', data.text.button, TextInputStyle.Short, 40)),
    );
    return i.showModal(modal);
  }

  if (sub === 'dm문구') {
    const modal = new ModalBuilder().setCustomId('sock:modal:dm').setTitle('DM 문구 ({user} {time} {left} 사용 가능)').addComponents(
      row(input('hungDm', '양말 걸었을 때 DM', data.text.hungDm, TextInputStyle.Paragraph, 2000)),
      row(input('revealDm', '선물 공개 DM', data.text.revealDm, TextInputStyle.Paragraph, 2000)),
      row(input('soldOut', '선물이 다 떨어졌을 때 DM', data.text.soldOut, TextInputStyle.Paragraph, 1000)),
    );
    return i.showModal(modal);
  }

  if (sub === '공개시간') {
    const d = parseKST(i.options.getString('시간'));
    if (!d) return i.reply({ content: '형식이 틀렸어요. 예: `2026-12-25 21:00`', ...eph });
    data.revealAt = d.toISOString();
    save();
    schedulePanelUpdate(client, 0);
    return i.reply({ content: `산타 도착 시간을 <t:${unix()}:F> (<t:${unix()}:R>)로 바꿨어요.`, ...eph });
  }

  if (sub === '선물추가') {
    data.gifts.push({
      id: Date.now(),
      name: i.options.getString('이름'),
      weight: i.options.getInteger('확률'),
      stock: i.options.getInteger('수량') ?? -1,
      desc: i.options.getString('설명') || '',
    });
    save();
    schedulePanelUpdate(client, 0);
    return i.reply({ content: `선물을 추가했어요.\n\n${giftLines(true).join('\n')}`, ...eph });
  }

  if (sub === '선물수정') {
    const g = data.gifts[i.options.getInteger('번호') - 1];
    if (!g) return i.reply({ content: '그 번호의 선물이 없어요.', ...eph });
    const name = i.options.getString('이름');
    const weight = i.options.getInteger('확률');
    const stock = i.options.getInteger('수량');
    const desc = i.options.getString('설명');
    if (name !== null) g.name = name;
    if (weight !== null) g.weight = weight;
    if (stock !== null) g.stock = stock;
    if (desc !== null) g.desc = desc;
    save();
    schedulePanelUpdate(client, 0);
    return i.reply({ content: `수정했어요.\n\n${giftLines(true).join('\n')}`, ...eph });
  }

  if (sub === '선물삭제') {
    const idx = i.options.getInteger('번호') - 1;
    if (!data.gifts[idx]) return i.reply({ content: '그 번호의 선물이 없어요.', ...eph });
    const [g] = data.gifts.splice(idx, 1);
    save();
    schedulePanelUpdate(client, 0);
    return i.reply({ content: `**${g.name}**을(를) 삭제했어요.`, ...eph });
  }

  if (sub === '선물목록') {
    const lines = giftLines(true);
    return i.reply({ content: lines.length ? lines.join('\n').slice(0, 1900) : '아직 선물이 없어요. `/양말설정 선물추가`로 추가해주세요.', ...eph });
  }

  if (sub === '선물표시') {
    data.showGifts = i.options.getBoolean('켜기');
    save();
    schedulePanelUpdate(client, 0);
    return i.reply({ content: `패널 선물 표시: ${data.showGifts ? '켜짐' : '꺼짐'}`, ...eph });
  }

  if (sub === '로그채널') {
    data.logChannelId = i.options.getChannel('채널').id;
    save();
    return i.reply({ content: `결과 로그 채널을 <#${data.logChannelId}>로 설정했어요.`, ...eph });
  }

  if (sub === '색상') {
    const c = i.options.getString('색').trim();
    if (!/^#?[0-9a-fA-F]{6}$/.test(c)) return i.reply({ content: '예: `#C0392B` 형식으로 입력해주세요.', ...eph });
    data.color = c.startsWith('#') ? c : '#' + c;
    save();
    schedulePanelUpdate(client, 0);
    return i.reply({ content: `색상을 ${data.color}로 바꿨어요.`, ...eph });
  }

  if (sub === '마감') {
    data.closed = i.options.getBoolean('마감');
    save();
    schedulePanelUpdate(client, 0);
    return i.reply({ content: data.closed ? '양말 걸기를 마감했어요.' : '양말 걸기를 다시 열었어요.', ...eph });
  }

  if (sub === '참여자') {
    const ids = Object.keys(data.participants);
    const list = ids.slice(0, 80).map((id) => `<@${id}>`).join(' ');
    return i.reply({
      content: `🧦 걸린 양말: **${ids.length}개**\n${list}${ids.length > 80 ? ` 외 ${ids.length - 80}명` : ''}`,
      allowedMentions: { parse: [] },
      ...eph,
    });
  }

  if (sub === '지금공개') {
    if (data.revealed) return i.reply({ content: '이미 공개했어요. 다시 하려면 `/양말설정 초기화` 후에 하세요.', ...eph });
    await i.reply({ content: `지금 공개를 시작해요. 참여자 ${Object.keys(data.participants).length}명에게 DM을 보내요.`, ...eph });
    reveal(client);
    return;
  }

  if (sub === '초기화') {
    data.participants = {};
    data.revealed = false;
    data.revealing = false;
    data.closed = false;
    save();
    schedulePanelUpdate(client, 0);
    return i.reply({ content: '참여자와 공개 기록을 초기화했어요. (선물 수량은 그대로라서 필요하면 선물수정으로 바꿔주세요)', ...eph });
  }
}

function input(id, label, value, style, max) {
  return new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style)
    .setMaxLength(max).setRequired(true).setValue(String(value).slice(0, max));
}
function row(c) { return new ActionRowBuilder().addComponents(c); }

async function handleModal(i, client) {
  if (i.customId === 'sock:modal:panel') {
    data.text.title = i.fields.getTextInputValue('title');
    data.text.description = i.fields.getTextInputValue('description');
    data.text.button = i.fields.getTextInputValue('button');
  } else if (i.customId === 'sock:modal:dm') {
    data.text.hungDm = i.fields.getTextInputValue('hungDm');
    data.text.revealDm = i.fields.getTextInputValue('revealDm');
    data.text.soldOut = i.fields.getTextInputValue('soldOut');
  }
  save();
  schedulePanelUpdate(client, 0);
  return i.reply({ content: '저장했어요.', ...eph });
}

async function handleButton(i, client) {
  const uid = i.user.id;

  if (i.customId === 'sock:check') {
    const p = data.participants[uid];
    if (!p) return i.reply({ content: '아직 양말을 안 걸었어요. 🧦 버튼을 눌러 걸어주세요!', ...eph });
    if (data.revealed) {
      const g = p.gift ? `**🎁 ${p.gift.name}**` : '빈 양말이었어요';
      return i.reply({ content: `산타가 다녀갔어요!\n${g}`, ...eph });
    }
    return i.reply({ content: `🧦 양말이 잘 걸려 있어요.\n산타는 <t:${unix()}:R>에 찾아와요.`, ...eph });
  }

  if (i.customId === 'sock:hang') {
    if (isOver()) return i.reply({ content: '산타가 이미 다녀갔어요.', ...eph });
    if (data.closed) return i.reply({ content: '양말 걸기가 마감됐어요.', ...eph });
    if (data.participants[uid]) {
      return i.reply({ content: `이미 양말을 걸었어요.\n산타는 <t:${unix()}:R>에 찾아와요.`, ...eph });
    }
    data.participants[uid] = { at: Date.now(), gift: null, delivered: false };
    save();
    await i.reply({ content: '🧦 양말을 걸었어요! DM을 확인해주세요.', ...eph });
    schedulePanelUpdate(client);

    try {
      await i.user.send({
        embeds: [new EmbedBuilder().setColor(data.color).setTitle('🧦 양말이 걸렸어요')
          .setDescription(fill(data.text.hungDm, uid))
          .setFooter(data.guildName ? { text: data.guildName } : null)],
      });
    } catch {
      await i.followUp({
        content: 'DM이 닫혀 있어서 안내를 못 보냈어요.\n선물도 DM으로 오니까 **서버 설정 → 개인정보 → 다이렉트 메시지 허용**을 켜주세요.',
        ...eph,
      }).catch(() => {});
    }
  }
}

// ---------- 연결 ----------
let isAdminFn = () => false;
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
  // 30초마다 공개 시간 확인 (재시작돼도 이어서 처리)
  setInterval(() => {
    if (!data.revealed && Date.now() >= new Date(data.revealAt).getTime()) reveal(client);
  }, 30 * 1000);
  if (data.revealing && !data.revealed) reveal(client);
}

// 처리했으면 true
async function handle(i) {
  const client = i.client;
  try {
    if (i.isChatInputCommand() && i.commandName === '양말설정') { await handleCommand(i, client); return true; }
    if (i.isModalSubmit() && i.customId.startsWith('sock:modal:')) { await handleModal(i, client); return true; }
    if (i.isButton() && i.customId.startsWith('sock:')) { await handleButton(i, client); return true; }
  } catch (err) {
    console.error('[양말] 오류:', err);
    if (i.isRepliable() && !i.replied && !i.deferred) {
      i.reply({ content: '오류가 났어요. 잠시 후 다시 시도해주세요.', ...eph }).catch(() => {});
    }
    return true;
  }
  return false;
}

module.exports = { commands, registerGuild, init, handle };
