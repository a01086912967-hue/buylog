// 새해 복주머니 이벤트 (컴포넌트 V2)
// - /새해설정 (관리자) : 상품 · 패널에 보일 것 · 참여 규칙 · 운세 · DM · 추첨 · 문구 · 참여자를 전부 여기서 설정
// - [복주머니 열기] → 나만 보이는 그림 + 운세 + 응모권
// - [응모권 사용] → "응모권을 사용하시겠습니까?" 확인 → DM 이 가야만 사용 처리
//   · 바로 당첨 방식: 그 자리에서 결과 GIF (상품 이름 / 꽝) 가 나와요
//   · 마감 때 추첨 방식: 사용한 응모권만큼 추첨에 들어가요

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const {
  SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle, ChannelType, MessageFlags,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  StringSelectMenuBuilder, ChannelSelectMenuBuilder, RoleSelectMenuBuilder, UserSelectMenuBuilder,
  MediaGalleryBuilder, MediaGalleryItemBuilder, EmbedBuilder, escapeMarkdown,
} = require('discord.js');
const { TIER_ROLES, resolveGrade } = require('./roles');
const { DATA_DIR } = require('./store'); // 다른 데이터와 같은 폴더 (Railway Volume)
const bagArt = require('./bagArt'); // 결과 GIF 그리기

const FILE = path.join(DATA_DIR, 'newyear-bag.json');
const V2 = MessageFlags.IsComponentsV2;
const EPH = MessageFlags.Ephemeral;

// 등급별 기본값: count = 열 수 있는 횟수, give = 한 번 열 때 나오는 응모권 (설정 → 참여 규칙에서 바꿀 수 있어요)
const GROUPS = [
  { key: 'member', label: '일반 회원', tiers: [], count: 1, give: 1 },
  { key: 'low', label: '브론즈(구매자) ~ 실버', tiers: ['브론즈', '실버'], count: 1, give: 2 },
  { key: 'mid', label: '골드 ~ 루비', tiers: ['골드', '루비'], count: 1, give: 3 },
  { key: 'high', label: '에메랄드 ~ 크리스탈', tiers: ['에메랄드', '크리스탈'], count: 1, give: 4 },
];
// 그림에서 응모권이 다 나온 뒤에 글이 뜰 때까지 (밀리초)
const REVEAL_DELAY = 3000;
const DEFAULT_RATE = 1; // 새 상품의 바로 당첨 확률 (응모권 1장당 %)

// 당첨 방식마다 다른 기본 문구 (직접 고친 문구는 안 건드려요)
const MODE_TEXT = {
  now: {
    description: '복주머니에서 나온 응모권을 사용하면 바로 결과가 나와요.',
    confirmDesc: '사용하면 바로 결과가 나오고 되돌릴 수 없어요.',
    dmUse: '{user}님, 응모권 {count}장을 사용했어요.\n지금까지 총 {total}장을 사용했어요.',
  },
  draw: {
    description: '복주머니를 열고 나온 응모권을 사용하면 추첨에 참여돼요.',
    confirmDesc: '사용한 응모권은 추첨에 들어가고 되돌릴 수 없어요.',
    dmUse: '{user}님, 응모권 {count}장이 추첨에 들어갔어요.\n지금까지 총 {total}장을 사용했어요.\n추첨은 {time}에 진행돼요.',
  },
};

// 바로 당첨은 끝났고 마감 때 추첨할 상품만 남았을 때 쓰는 문구 (기본 문구를 쓰고 있을 때만)
const LATE_TEXT = {
  description: '복주머니에서 나온 응모권을 사용하면 마감 때 추첨에 들어가요.',
  confirmDesc: '사용한 응모권은 마감 때 추첨에 들어가고 되돌릴 수 없어요.',
};

const DEFAULT = {
  mode: 'now', // now: 응모권을 쓰면 바로 당첨 / draw: 마감 때 추첨
  drawAt: null, // 추첨(마감) 시간. 바로 당첨 방식에서는 없어도 돼요
  closed: false,
  drawing: false,
  drawn: false,
  announced: false,
  notified: false, // 결과 DM 을 다 보냈는지
  reminded: false,
  color: '#E2483D',
  guildId: null,
  guildName: '',
  panel: { channelId: null, messageId: null, banner: '' },
  resultChannelId: null, // 없으면 패널 채널에 발표
  logChannelId: null,
  // 패널에 보일 것
  show: { banner: 'gif', gifts: true, count: true, stock: true, rate: false, sold: false, time: true, limits: false, people: false, used: false, winners: true },
  // 복주머니를 열었을 때
  open: { image: 'default', fortune: true, love: true, money: true, health: true, work: false, extra: false },
  // 참여 규칙
  limits: Object.fromEntries(GROUPS.map((g) => [g.key, g.count])),
  give: Object.fromEntries(GROUPS.map((g) => [g.key, [g.give, g.give]])), // 역할별 응모권 [최소, 최대]
  chance: [35, 30, 20, 10, 5], // 역할별을 끄면 쓰는 확률: 응모권 1~5장 (합계 100)
  rules: { byRole: true, fun: true, choose: false, autoUse: false, multi: false, leftover: false, minAgeDays: 0, needRoleId: null, blockRoleId: null },
  dm: { win: true, lose: false, remind: false }, // 사용 DM 은 항상 보내요
  announce: { mention: true, tickets: false, live: true, many: false, gif: true },
  files: { banner: '', open: '' }, // 직접 올린 그림
  text: {
    title: '새해 복주머니',
    description: MODE_TEXT.now.description,
    button: '복주머니 열기',
    useButton: '응모권 사용',
    confirm: '응모권을 사용하시겠습니까?',
    confirmDesc: MODE_TEXT.now.confirmDesc,
    dmUseTitle: '응모권을 사용했어요',
    dmUse: MODE_TEXT.now.dmUse,
    dmWinTitle: '새해 복주머니에 당첨됐어요',
    dmWin: '{user}님, 축하해요! {gift}에 당첨됐어요.',
    dmLoseTitle: '새해 복주머니 추첨이 끝났어요',
    dmLose: '{user}님, 이번에는 아쉽게 당첨되지 않았어요.\n참여해줘서 고마워요. 새해 복 많이 받으세요.',
    dmRemind: '{user}님, 아직 사용하지 않은 응모권이 {count}장 있어요.\n{time} 전에 사용해주세요.',
    resultTitle: '새해 복주머니 당첨자',
    resultFoot: '참여해주신 모든 분들 새해 복 많이 받으세요.',
  },
  gifts: [],    // { id, name, desc, count, hidden, rate }  count = 당첨 인원, rate = 응모권 1장당 바로 당첨 확률(%)
                // unlimited = 안 떨어지는 상품 (한 사람이 한 번씩), roleId = 당첨되면 자동으로 달아줄 역할
  people: {},   // userId: { name, tickets(받은 것), used(사용한 것), bonus(추가 횟수), opens: [{ at, n }] }
  winners: [],  // { id, tickets, gift, desc, giftId, told }  told = 당첨 DM 과 발표를 했는지
  excluded: [], // 재추첨으로 빠진 사람
};
const OLD_TEXT = { // 예전 기본 문구는 새 문구로 바꿔줘요 (직접 고친 문구는 그대로)
  title: '2027 새해 복주머니',
  description: '복주머니를 열면 새해 운세와 응모권이 나와요.\n응모권은 한 번에 1장에서 5장까지, 많이 모을수록 당첨 확률이 올라가요.',
};

// ---------- 운세 ----------
const LEVELS = {
  1: ['평온', '조용히 시작하지만 갈수록 풀리는 해예요. 서두르지 않는 사람이 이겨요.'],
  2: ['소길', '작은 행운이 자주 찾아와요. 사소한 약속을 잘 챙겨보세요.'],
  3: ['길', '하던 일에 속도가 붙는 해예요. 미뤄둔 것부터 꺼내보세요.'],
  4: ['대길', '바라던 일이 눈앞까지 와 있어요. 먼저 손을 뻗어보세요.'],
  5: ['천운', '올해 복이 여기 다 모였어요. 하고 싶던 일, 올해 하세요.'],
};
const LUCK = { // 키 이름은 설정의 켜기/끄기와 이어져 있어요
  love: [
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
  money: [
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
  health: [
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
  work: [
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
const LUCK_NAMES = { love: '연애운', money: '재물운', health: '건강운', work: '공부·일운' };
const COLORS = ['빨강', '주황', '노랑', '초록', '하늘색', '남색', '보라', '분홍', '하양', '금색'];
const pick = (arr) => arr[crypto.randomInt(arr.length)];

function rollTickets(member) {
  if (data.rules.byRole) {
    const [min, max] = data.give[groupOf(member).key];
    return crypto.randomInt(min, max + 1);
  }
  const total = data.chance.reduce((s, c) => s + c, 0);
  let r = crypto.randomInt(total);
  for (let k = 0; k < data.chance.length; k++) { if (r < data.chance[k]) return k + 1; r -= data.chance[k]; }
  return 1;
}
function fortuneText() {
  const [level, line] = LEVELS[pick([1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 5])]; // 운세는 응모권 수와 상관없이 나와요
  const out = [`**총운 ${level}** ${line}`];
  for (const k of Object.keys(LUCK)) if (data.open[k]) out.push(`**${LUCK_NAMES[k]}** ${pick(LUCK[k])}`);
  if (data.open.extra) out.push(`**행운의 숫자** ${crypto.randomInt(1, 100)}  **행운의 색** ${pick(COLORS)}`);
  return out.join('\n');
}

// ---------- 저장 ----------
const clone = (o) => JSON.parse(JSON.stringify(o));
const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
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
  const d = clone(DEFAULT);
  for (const [k, v] of Object.entries(raw)) {
    if (k !== 'people' && isObj(d[k]) && isObj(v)) Object.assign(d[k], v);
    else d[k] = v;
  }
  for (const [k, v] of Object.entries(OLD_TEXT)) if (d.text[k] === v) d.text[k] = DEFAULT.text[k];
  for (const p of Object.values(d.people)) { p.used = p.used || 0; p.bonus = p.bonus || 0; }
  if (!raw.give) d.limits = clone(DEFAULT.limits); // 여는 횟수는 모두 한 번, 응모권 수만 역할별로
  for (const g of d.gifts) if (typeof g.rate !== 'number') g.rate = DEFAULT_RATE;
  // 바로 당첨이 생기기 전에 쓴 응모권은 결과를 못 받았으니 돌려줘요
  if (!raw.mode && !d.drawn && !d.drawing) for (const p of Object.values(d.people)) p.used = 0;
  matchText(d);
  return d;
}
// 다른 방식의 기본 문구가 들어 있으면 지금 방식의 기본 문구로 맞춰요
function matchText(d) {
  const other = MODE_TEXT[d.mode === 'now' ? 'draw' : 'now'];
  for (const [k, v] of Object.entries(MODE_TEXT[d.mode])) if (d.text[k] === other[k]) d.text[k] = v;
}
const defaultText = () => ({ ...clone(DEFAULT.text), ...MODE_TEXT[data.mode] });
function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, FILE);
}

// ---------- 시간 (한국시간) ----------
const pad = (n) => String(n).padStart(2, '0');
const unix = (iso) => Math.floor(new Date(iso).getTime() / 1000);
function kstInput(iso) {
  const d = new Date(new Date(iso).getTime() + 9 * 3600e3);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
// 1월 3일 (일) 오후 9:00
function kstText(iso) {
  const d = new Date(new Date(iso).getTime() + 9 * 3600e3);
  const h = d.getUTCHours();
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${'일월화수목금토'[d.getUTCDay()]}) ${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${pad(d.getUTCMinutes())}`;
}
// 편하게 적어도 읽어요: 2027-01-03 21:00 / 1월 3일 21시 / 1/3 오후 9시 30분 / 내일 21:00 / 오후 9시
// 반환: { date } 또는 { error }
function parseWhen(input) {
  let t = String(input).trim().replace(/\s+/g, ' ');
  const BAD = { error: '시간을 못 읽었어요. 예: 1월 3일 21:00 또는 내일 오후 9시' };
  const now = new Date(Date.now() + 9 * 3600e3); // 한국시간
  let y = null; let mo = null; let d = null; let day = 0; let m;
  if ((m = t.match(/^(?:(\d{4}|\d{2})\s*[-./년]\s*)?(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*(?:일|\.)?(?=\s|$|오전|오후|\()/))) {
    y = m[1] ? Number(m[1].length === 2 ? `20${m[1]}` : m[1]) : null; mo = Number(m[2]); d = Number(m[3]);
    t = t.slice(m[0].length).trim();
  } else if ((m = t.match(/^(오늘|내일|모레)/))) { day = { 오늘: 0, 내일: 1, 모레: 2 }[m[1]]; t = t.slice(m[0].length).trim(); } else day = null; // 날짜 없이 시간만
  t = t.replace(/^\([일월화수목금토]\)\s*/, '').replace(/^[일월화수목금토]요일\s*/, '');
  if (!t) return { error: '날짜만 있어요. 몇 시인지도 넣어주세요. 예: 1월 3일 21:00' };
  m = t.match(/^(오전|오후|낮|밤|저녁|새벽|아침)?\s*(\d{1,2})\s*(?::\s*(\d{2})|시(?:\s*(?:(\d{1,2})\s*분|(반)))?)\s*(?:까지|에)?$/);
  if (!m && (m = t.match(/^(정오|자정)$/))) m = [t, null, t === '정오' ? '12' : '24'];
  if (!m) return BAD;
  let h = Number(m[2]); const mi = m[5] ? 30 : Number(m[3] || m[4] || 0);
  if (h > 24 || mi > 59) return BAD;
  if (m[1] === '밤') h = h === 12 ? 24 : h < 6 ? h + 24 : h < 12 ? h + 12 : h; // 밤 12시 = 그날 자정, 밤 2시 = 다음 날 새벽
  else if (m[1]) {
    if (h > 12 && !['오후', '저녁', '낮'].includes(m[1])) return BAD;
    if (['오후', '저녁'].includes(m[1]) || (m[1] === '낮' && h < 6)) { if (h < 12) h += 12; } else if (h === 12 && m[1] !== '낮') h = 0;
  }
  const at = (yy, mm, dd) => Date.UTC(yy, mm - 1, dd, h, mi) - 9 * 3600e3;
  let ms;
  if (mo !== null) {
    const real = (yy) => { const q = new Date(Date.UTC(yy, mo - 1, d)); return q.getUTCMonth() === mo - 1 && q.getUTCDate() === d; };
    const yy = y || now.getUTCFullYear();
    if (!real(yy)) return { error: '없는 날짜예요. 다시 확인해주세요.' };
    ms = at(yy, mo, d);
    // 연도를 안 적었는데 한참 지난 날짜면 내년으로 봐요 (12월에 "1월 3일")
    if (!y && Date.now() - ms > 90 * 86400e3 && real(yy + 1)) ms = at(yy + 1, mo, d);
  } else {
    ms = at(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate() + (day || 0));
    if (day === null && ms <= Date.now()) ms += 86400e3; // 시간만 적었는데 지났으면 내일
  }
  return { date: new Date(ms) };
}
const drawMs = () => new Date(data.drawAt).getTime();
const isNow = () => data.mode === 'now';
const wonCount = (g) => data.winners.filter((w) => w.giftId === g.id).length;
const stockOf = (g) => (g.unlimited ? Infinity : Math.max(0, g.count - wonCount(g))); // 남은 상품 수
const hasLeftoverDraw = () => data.rules.leftover && !!data.drawAt; // 마감 때 남은 상품을 추첨하는지
// 지금 응모권을 쓰면 받을 가능성이 있는 상품인지 (확률이 0이어도 마감 때 추첨하면 가능성이 있어요)
const alive = (g) => stockOf(g) > 0 && (g.rate > 0 || (!g.unlimited && hasLeftoverDraw()));
const soldOut = () => isNow() && data.gifts.length > 0 && !data.gifts.some(alive);
const noStock = () => !data.gifts.some((g) => stockOf(g) > 0); // 확률만 0이라 못 받는 경우와 구별해요
const wonLimited = (uid) => data.winners.some((w) => w.id === uid && !w.unlimited);
// 지금 바로 당첨될 수 있는지 / 마감 때 추첨에 들어갈 수 있는지
const canInstant = (uid) => data.gifts.some((g) => stockOf(g) > 0 && g.rate > 0 && (g.unlimited
  ? !data.winners.some((w) => w.id === uid && w.giftId === g.id)
  : data.rules.multi || !wonLimited(uid)));
const lateStock = () => isNow() && hasLeftoverDraw() && data.gifts.some((g) => !g.unlimited && stockOf(g) > 0);
const canLate = (uid) => lateStock() && !wonLimited(uid) && !data.excluded.includes(uid);
// 더 받을 수 있는 게 없으면 응모권을 못 쓰게 해서 헛되이 쓰지 않게 해요
const canWin = (uid) => !isNow() || canInstant(uid) || canLate(uid);
const lateOnly = () => lateStock() && !data.gifts.some((g) => stockOf(g) > 0 && g.rate > 0); // 마감 추첨만 남은 상태
const textOf = (k) => (lateOnly() && data.text[k] === MODE_TEXT.now[k] ? LATE_TEXT[k] : data.text[k]);
const timeUp = () => !!data.drawAt && Date.now() >= drawMs();
// 상품이 다 나가도 계속 뽑기: 이때는 꽝만 나오니까 응모권을 쓰기 전 확인창에서 꼭 알려줘요
const forFun = () => data.rules.fun && soldOut();
const canPlay = (uid) => forFun() || canWin(uid);
const isOver = () => data.drawn || data.drawing || timeUp() || (soldOut() && !data.rules.fun);

// ---------- 참여자 ----------
function groupOf(member) {
  const { tier } = resolveGrade(member);
  return (tier && GROUPS.find((g) => g.tiers.includes(tier.name))) || GROUPS[0];
}
const limitOf = (member, p) => data.limits[groupOf(member).key] + ((p && p.bonus) || 0);
const heldOf = (p) => (p ? Math.max(0, p.tickets - p.used) : 0);        // 아직 안 쓴 응모권
const entryOf = (p) => (data.rules.autoUse ? p.tickets : p.used);        // 추첨에 들어가는 응모권
// 패널에는 서버의 실제 역할 이름으로 보여요
function groupName(g) {
  if (!g.tiers.length) return g.label;
  return g.tiers.map((n) => TIER_ROLES.find((r) => r.name === n)).filter(Boolean).map((r) => `<@&${r.id}>`).join(' ');
}
// 참여할 수 없으면 이유를 돌려줘요
function blockedReason(i) {
  const has = (id) => !!i.member?.roles?.cache?.has(id);
  const { needRoleId, blockRoleId, minAgeDays } = data.rules;
  if (needRoleId && !has(needRoleId)) return `<@&${needRoleId}> 역할이 있어야 참여할 수 있어요.`;
  if (blockRoleId && has(blockRoleId)) return `<@&${blockRoleId}> 역할은 참여할 수 없어요.`;
  if (minAgeDays && Date.now() - i.user.createdTimestamp < minAgeDays * 86400e3) return `디스코드 계정을 만든 지 ${minAgeDays}일이 지나야 참여할 수 있어요.`;
  return null;
}
// 알림 없이 멘션만 넣으면 "알 수 없는 유저"로 보일 수 있어서, 저장해둔 닉네임을 글자로 보여줘요
function nameOf(uid) {
  const name = String(data.people[uid]?.name || '').replace(/[<>]/g, '').trim().slice(0, 40);
  return name ? escapeMarkdown(name) : `<@${uid}>`;
}
const displayName = (i) => i.member?.displayName || i.user.globalName || i.user.username;
const totals = () => {
  const list = Object.values(data.people);
  return { people: list.length, tickets: list.reduce((s, p) => s + p.tickets, 0), used: list.reduce((s, p) => s + p.used, 0) };
};
const totalWinners = () => data.gifts.reduce((s, g) => s + (g.unlimited ? 0 : g.count), 0);
const amount = (g) => (g.unlimited ? '무제한' : isNow() ? `${g.count}개 중 ${stockOf(g)}개 남음` : `${g.count}명`);

function fill(text, v = {}) {
  const time = data.drawAt ? `<t:${unix(data.drawAt)}:f>` : '곧';
  return text
    .replaceAll('{user}', v.uid ? `<@${v.uid}>` : '')
    .replaceAll('{count}', String(v.count ?? ''))
    .replaceAll('{total}', String(v.total ?? ''))
    .replaceAll('{gift}', v.gift || '')
    .replaceAll('{time}', time)
    .replaceAll('{server}', data.guildName || '');
}

// ---------- V2 도우미 ----------
const txt = (c) => new TextDisplayBuilder().setContent(c || '\u200b');
const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
const box = () => new ContainerBuilder().setAccentColor(parseInt(data.color.slice(1), 16));
const btn = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const NO_PING = { parse: [] };
const { Danger, Primary, Success } = ButtonStyle;

// ---------- 그림 ----------
// 기본 그림은 이 파일과 같은 폴더, 직접 올린 그림은 데이터 폴더에 있어요. 없으면 글만 보내요
const asset = (dir, name) => (name && fs.existsSync(path.join(dir, name)) ? { attachment: path.join(dir, name), name } : null);
function bannerFile() {
  if (data.show.banner === 'none') return null;
  if (data.show.banner === 'custom') return asset(DATA_DIR, data.files.banner);
  return asset(__dirname, data.show.banner === 'png' ? 'bag-panel.png' : 'bag-panel.gif');
}
function openFile(n) {
  if (data.open.image === 'none') return null;
  if (data.open.image === 'custom') return asset(DATA_DIR, data.files.open);
  return asset(__dirname, `bag-${n}.gif`);
}
function addImage(c, f) {
  if (f) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${f.name}`)));
  return c;
}
const filesOf = (f) => (f ? [f] : []);
const imageKey = (f) => (f ? crypto.createHash('sha1').update(fs.readFileSync(f.attachment)).digest('hex') : 'none');

// ---------- 결과 GIF ----------
// 사용한 장수만큼 하나씩 까지는 GIF 를 한 번만 만들어서 데이터 폴더에 저장해둬요
// opt: { names: 당첨된 상품 이름들 (비면 전부 꽝), count: 사용한 장수 }
const resultName = (opt) => `newyear-result-${crypto.createHash('sha1').update(JSON.stringify([bagArt.VERSION, opt.names, Math.min(opt.count, bagArt.MAX_SHOWN), !!opt.entry])).digest('hex').slice(0, 16)}.gif`;
const making = new Map();
function makeGif(opt) {
  const file = resultName(opt);
  const ready = asset(DATA_DIR, file);
  if (ready) return Promise.resolve(ready);
  if (making.has(file)) return making.get(file);
  const job = new Promise((resolve) => {
    let w;
    const done = (m) => {
      clearTimeout(timer);
      if (m && m.ok) {
        try {
          fs.mkdirSync(DATA_DIR, { recursive: true });
          fs.writeFileSync(path.join(DATA_DIR, `${file}.tmp`), Buffer.from(m.buf));
          fs.renameSync(path.join(DATA_DIR, `${file}.tmp`), path.join(DATA_DIR, file));
        } catch (err) { console.error('[복주머니] 결과 GIF 저장 실패:', err.message); }
      } else console.error('[복주머니] 결과 GIF 만들기 실패:', m ? m.error : '시간 초과');
      if (w) w.terminate();
      making.delete(file);
      resolve(asset(DATA_DIR, file));
    };
    const timer = setTimeout(() => done(null), 20000);
    try {
      w = new Worker(path.join(__dirname, 'bagArt.js'), { workerData: { bagArt: opt } });
      w.once('message', done);
      w.once('error', (err) => done({ ok: false, error: err.message }));
    } catch (err) { done({ ok: false, error: err.message }); }
  });
  making.set(file, job);
  return job;
}
async function resultGif(opt) {
  if (!data.announce.gif) return null;
  if (!opt.names.length && opt.count === 1 && !opt.entry) return asset(__dirname, 'bag-lose.gif') || makeGif(opt);
  return makeGif(opt);
}
// 자주 나올 GIF 를 미리 만들어두고, 이제 안 쓰는 GIF 는 지워요
let warming = null;
function warmUp() {
  if (!isNow() || !data.announce.gif) return;
  const counts = new Set(data.rules.byRole ? Object.values(data.give).flatMap(([min, max]) => Array.from({ length: max - min + 1 }, (_, k) => min + k)) : [1, 2, 3, 4, 5]);
  const list = [...counts].flatMap((count) => [{ names: [], count }, ...(lateStock() ? [{ names: [], count, entry: true }] : []), ...data.gifts.slice(0, 5).map((g) => ({ names: [g.name], count }))]);
  const job = Symbol('warm');
  warming = job;
  (async () => {
    try {
      const keep = new Set(list.map(resultName));
      for (const f of fs.existsSync(DATA_DIR) ? fs.readdirSync(DATA_DIR) : []) {
        if (/^newyear-(win|result)-[0-9a-f]+\.gif$/.test(f) && !keep.has(f) && !making.has(f)) fs.rmSync(path.join(DATA_DIR, f), { force: true });
      }
    } catch (err) { console.error('[복주머니] 예전 GIF 정리 실패:', err.message); }
    for (const opt of list) { if (warming !== job) return; await resultGif(opt); } // 설정이 또 바뀌면 새로 시작해요
  })();
}

const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
async function saveUpload(att, kind) {
  const ext = IMAGE_TYPES[(att.contentType || '').split(';')[0]];
  if (!ext) return 'png, jpg, gif, webp 파일만 쓸 수 있어요.';
  if (att.size > 8 * 1024 * 1024) return '그림은 8MB까지 올릴 수 있어요.';
  const res = await fetch(att.url);
  if (!res.ok) return '그림을 내려받지 못했어요. 다시 올려주세요.';
  const name = `newyear-${kind}.${ext}`;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, name), Buffer.from(await res.arrayBuffer()));
  data.files[kind] = name;
  if (kind === 'banner') data.show.banner = 'custom'; else data.open.image = 'custom';
  save();
  return kind === 'banner' ? '패널 그림을 바꿨어요.' : '열 때 나오는 그림을 바꿨어요.';
}

// ---------- 메인 패널 ----------
// 당첨자 / 보상. 무제한 상품은 사람이 많으니 몇 명인지로 묶어요
function winnerList(max) {
  const main = data.winners.filter((w) => !w.unlimited);
  const many = new Map();
  for (const w of data.winners) if (w.unlimited) many.set(w.gift, (many.get(w.gift) || 0) + 1);
  return `**당첨자 / 보상**\n${[
    ...main.slice(0, max).map((w) => `${nameOf(w.id)} / ${w.gift}`),
    ...(main.length > max ? [`외 ${main.length - max}명`] : []),
    ...[...many].map(([gift, n]) => `${n}명 / ${gift}`),
  ].join('\n') || '없음'}`;
}
function panelContainer(preview = false) {
  const s = data.show;
  const c = addImage(box(), bannerFile());
  c.addTextDisplayComponents(txt(`## ${data.text.title}\n${textOf('description')}`));

  const lines = [];
  const gifts = data.gifts.map((g) => {
    const extra = g.unlimited ? '' : isNow() && s.stock ? ` ${g.count}개 중 ${stockOf(g)}개 남음` : s.count ? ` ${g.count}명` : '';
    return `${g.hidden ? '비밀 상품' : g.name}${extra}${isNow() && s.rate ? ` (1장당 ${g.rate}%)` : ''}`;
  });
  if (s.gifts && gifts.length) lines.push(`**상품** ${gifts.length > 3 ? '\n' + gifts.join('\n') : gifts.join(', ')}`);
  if (data.drawn) lines.push(isNow() ? '**이벤트가 끝났어요**' : '**추첨이 끝났어요**');
  else if (data.drawing) lines.push('**추첨하는 중이에요**');
  else if (soldOut() && (s.sold || !forFun())) lines.push(noStock() ? '**상품이 모두 나갔어요**' : '**지금은 당첨될 수 있는 상품이 없어요**');
  else if (s.time && data.drawAt) lines.push(`**${isNow() && !lateOnly() ? '마감' : '추첨'}** <t:${unix(data.drawAt)}:f>`);
  const same = GROUPS.every((g) => data.limits[g.key] === data.limits.member);
  if (s.limits) lines.push(same ? `**열기 횟수** 한 사람당 ${data.limits.member}번` : `**열기 횟수** ${GROUPS.map((g) => `${groupName(g)} ${data.limits[g.key]}번`).join(', ')}`);
  const t = totals();
  const nums = [s.people && `참여 ${t.people}명`, s.used && `사용된 응모권 ${data.rules.autoUse ? t.tickets : t.used}장`].filter(Boolean);
  if (nums.length) lines.push(nums.join(' · '));
  if ((data.drawn || isNow()) && s.winners && data.winners.length) lines.push(winnerList(20));
  if (data.closed && !data.drawn) lines.push('-# 지금은 참여를 잠시 멈췄어요.');
  if (lines.length) c.addTextDisplayComponents(txt(lines.join('\n').slice(0, 2200)));

  const off = preview || isOver() || data.closed;
  c.addActionRowComponents(row(
    btn('bag:open', data.text.button, Danger).setDisabled(off),
    btn('bag:use', data.text.useButton).setDisabled(preview),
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
    const f = bannerFile();
    const key = imageKey(f);
    const body = { components: [panelContainer()], flags: V2, allowedMentions: NO_PING };
    if (key !== data.panel.banner) { // 그림이 바뀌었을 때만 다시 올려요
      await msg.edit({ ...body, files: filesOf(f), attachments: [] });
      data.panel.banner = key;
      save();
    } else {
      await msg.edit(body);
    }
  } catch (err) {
    console.error('[복주머니] 패널 수정 실패:', err.message);
  }
}
async function postPanel(client, channel) {
  const f = bannerFile();
  const msg = await channel.send({ components: [panelContainer()], flags: V2, files: filesOf(f), allowedMentions: NO_PING });
  const old = { ...data.panel };
  data.panel = { channelId: channel.id, messageId: msg.id, banner: imageKey(f) };
  data.guildId = channel.guild.id;
  data.guildName = channel.guild.name || data.guildName;
  save();
  if (old.channelId && old.messageId) { // 새로 올린 뒤에 예전 패널을 지워요
    try { await (await (await client.channels.fetch(old.channelId)).messages.fetch(old.messageId)).delete(); } catch {}
  }
}

// 기록 채널 (설정했을 때만). 임베드에 닉네임 · 아이디 · 프로필 사진을 직접 넣어요
async function log(client, uid, title, lines = [], color = data.color) {
  if (!data.logChannelId) return;
  try {
    const target = await client.channels.fetch(data.logChannelId);
    const user = uid ? await client.users.fetch(uid).catch(() => null) : null;
    const e = new EmbedBuilder().setColor(parseInt(color.slice(1), 16)).setTitle(title).setTimestamp();
    if (lines.length) e.setDescription(lines.join('\n').slice(0, 4000));
    if (uid) {
      const nick = data.people[uid]?.name || user?.globalName || user?.username || '알 수 없음';
      e.setAuthor({ name: `${nick}${user?.username ? ` (@${user.username})` : ''}`.slice(0, 256), iconURL: user?.displayAvatarURL?.({ size: 128 }) || undefined });
      e.setFooter({ text: `유저 ID ${uid}` });
    }
    await target.send({ embeds: [e], allowedMentions: NO_PING });
  } catch (err) {
    console.error('[복주머니] 기록 실패:', err.message);
  }
}
const LOG_USE = '#4F8FDC'; const LOG_WIN = '#2FA36B'; const LOG_LOSE = '#8A97AB';

// ---------- 복주머니 열기 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const note = (text) => ({ components: [box().addTextDisplayComponents(txt(text))], flags: V2 | EPH, allowedMentions: NO_PING });
const eph = (i, text) => i.reply(note(text));

async function openBag(i, client) {
  const uid = i.user.id;
  if (isOver()) return eph(i, !soldOut() ? '이벤트가 끝났어요.' : noStock() ? '상품이 모두 나가서 이벤트가 끝났어요.' : '지금은 당첨될 수 있는 상품이 없어요.');
  if (data.closed) return eph(i, '지금은 참여를 잠시 멈췄어요.');
  const why = blockedReason(i);
  if (why) return eph(i, why);

  const me = data.people[uid] || { name: '', tickets: 0, used: 0, bonus: 0, opens: [] };
  const limit = limitOf(i.member, me);
  if (me.opens.length >= limit) {
    const g = groupOf(i.member);
    const next = GROUPS.slice(GROUPS.indexOf(g) + 1).find((x) => data.limits[x.key] > data.limits[g.key]);
    const c = box().addTextDisplayComponents(txt(`${limit === 1 ? '복주머니는 한 번만 열 수 있어요.' : `복주머니 ${limit}번을 다 열었어요.`}\n남은 응모권은 ${heldOf(me)}장이에요.${next ? `\n-# ${groupName(next)} 등급은 ${data.limits[next.key]}번까지 열 수 있어요.` : ''}`));
    if (heldOf(me)) c.addActionRowComponents(row(btn('bag:use', data.text.useButton, Primary)));
    return i.reply({ components: [c], flags: V2 | EPH, allowedMentions: NO_PING });
  }

  // 결과를 먼저 저장해요 (연타하거나 봇이 재시작돼도 횟수가 안 꼬여요)
  const n = rollTickets(i.member);
  me.name = displayName(i);
  me.tickets += n;
  me.opens.push({ at: Date.now(), n });
  data.people[uid] = me;
  save();
  schedulePanelUpdate(client);
  log(client, uid, '복주머니 열기', [`나온 응모권 **${n}장**`, `${limit > 1 ? `열기 ${me.opens.length} / ${limit}번 · ` : ''}가진 응모권 ${heldOf(me)}장`]);

  const view = { n, held: heldOf(me), left: limit - me.opens.length };
  await i.deferReply({ flags: EPH });
  const f = openFile(n);
  if (f) {
    const shown = await i.editReply({ components: [addImage(box(), f)], flags: V2, files: [f] }).then(() => true, (err) => {
      console.error('[복주머니] 그림 보내기 실패:', err.message);
      return false;
    });
    if (shown) {
      await sleep(REVEAL_DELAY);
      const body = { components: [resultContainer(f, view)], flags: V2 };
      // 올린 그림을 그대로 두고 글만 붙여요. 안 되면 그림까지 다시 올려요
      return i.editReply(body).catch(() => i.editReply({ ...body, files: [f], attachments: [] }));
    }
  }
  return i.editReply({ components: [resultContainer(null, view)], flags: V2 });
}

function resultContainer(f, { n, held, left }, preview = false) {
  const c = addImage(box(), f);
  c.addTextDisplayComponents(txt(`## 응모권 ${n}장이 나왔어요${data.open.fortune ? `\n${fortuneText()}` : ''}`));
  c.addTextDisplayComponents(txt(`-# 가진 응모권 ${held}장${left > 0 ? ` · 남은 열기 ${left}번` : ''}`));
  const b = [btn('bag:use', data.text.useButton, Primary).setDisabled(preview)];
  if (left > 0) b.push(btn('bag:open', '한 번 더 열기').setDisabled(preview));
  c.addActionRowComponents(row(...b));
  return c;
}

// ---------- 응모권 사용 ----------
const using = new Set(); // DM 을 보내는 중인 사람 (두 번 눌러도 한 번만 처리)

function useContainer(p, count, preview = false) {
  const held = heldOf(p);
  const fun = forFun();
  const c = box().addTextDisplayComponents(txt(`## ${data.text.confirm}\n${fun ? '**지금은 남은 상품이 없어서 재미로만 뽑을 수 있어요.** 사용한 응모권은 돌아오지 않아요.' : textOf('confirmDesc')}`));
  c.addTextDisplayComponents(txt(`사용할 응모권 **${count}장** · 가진 응모권 ${held}장${p.used ? ` · 이미 사용한 응모권 ${p.used}장` : ''}\n-# 사용하면 확인 DM이 가요. DM이 막혀 있으면 사용할 수 없어요.`));
  if (data.rules.choose && held > 1) {
    const max = Math.min(held, 25);
    const opts = Array.from({ length: max }, (_, k) => k + 1);
    if (held > 25) opts[24] = held; // 25개까지만 고를 수 있어서 마지막은 전부 사용
    c.addActionRowComponents(row(new StringSelectMenuBuilder().setCustomId('bag:usepick').setPlaceholder('몇 장을 사용할지 고르기').setDisabled(preview)
      .addOptions(opts.map((n) => ({ label: n === held ? `${n}장 (전부)` : `${n}장`, value: String(n), default: n === count })))));
  }
  c.addActionRowComponents(row(btn(`bag:useyes:${count}${fun ? ':fun' : ''}`, fun ? '재미로 뽑기' : '사용하기', Danger).setDisabled(preview), btn('bag:useno', '취소').setDisabled(preview)));
  return c;
}
function statusText(uid) {
  const p = data.people[uid];
  const mine = data.winners.filter((x) => x.id === uid).map((x) => `**${x.gift}**`).join(', ');
  if (data.drawn || (soldOut() && !data.rules.fun)) {
    if (mine) return `축하해요! ${mine}에 당첨됐어요.`;
    if (soldOut() && !noStock() && !data.drawn) return '지금은 당첨될 수 있는 상품이 없어요. 응모권은 그대로 있어요.';
    return isNow() ? `${soldOut() ? '상품이 모두 나가서 ' : ''}이벤트가 끝났어요.` : '추첨이 끝났어요. 이번에는 당첨되지 않았어요.';
  }
  if (isOver() || busy) return '시간이 끝나서 응모권을 사용할 수 없어요.';
  if (mine && !canPlay(uid)) return `이미 ${mine}에 당첨됐어요. ${!data.rules.multi && wonLimited(uid) ? '한 사람은 한 번만 당첨될 수 있어요.' : '지금은 더 받을 수 있는 상품이 없어요.'}${heldOf(p) ? `\n-# 남은 응모권 ${heldOf(p)}장은 그대로 있어요.` : ''}`;
  if (!p) return '아직 응모권이 없어요. 복주머니를 먼저 열어주세요.';
  return `사용할 응모권이 없어요.\n지금까지 응모권 ${p.used}장을 사용했어요.`;
}
async function askUse(i) {
  const p = data.people[i.user.id];
  if (isOver() || busy || !heldOf(p) || !canPlay(i.user.id)) return eph(i, statusText(i.user.id));
  if (data.closed) return eph(i, '지금은 참여를 잠시 멈췄어요.');
  return i.reply({ components: [useContainer(p, heldOf(p))], flags: V2 | EPH });
}
function pickUse(i) {
  const p = data.people[i.user.id];
  if (isOver() || !heldOf(p)) return i.update({ components: note(statusText(i.user.id)).components, flags: V2 });
  return i.update({ components: [useContainer(p, Math.min(heldOf(p), Number(i.values[0]) || 1))], flags: V2 });
}

const dmBox = (title, body) => ({ components: [box().addTextDisplayComponents(txt(`## ${title}\n${body}`))], flags: V2 });
const useDm = (uid, count, total, result) => dmBox(data.text.dmUseTitle, fill(data.text.dmUse, { uid, count, total }) + (result ? `\n\n**결과** ${result}` : ''));
const winDm = (uid, w) => dmBox(data.text.dmWinTitle, fill(data.text.dmWin, { uid, gift: w.gift }) + (w.desc ? `\n${w.desc}` : ''));
const loseDm = (uid) => dmBox(data.text.dmLoseTitle, fill(data.text.dmLose, { uid }));

async function useTickets(i, client, count, knowsFun) {
  const uid = i.user.id;
  const show = (text, ...buttons) => {
    const c = box().addTextDisplayComponents(txt(text));
    if (buttons.length) c.addActionRowComponents(row(...buttons));
    return { components: [c], flags: V2 };
  };
  if (using.has(uid)) return i.deferUpdate();
  if (isOver() || busy || !canPlay(uid)) return i.update(show(statusText(uid)));
  if (data.closed) return i.update(show('지금은 참여를 잠시 멈췄어요.'));
  const why = blockedReason(i);
  if (why) return i.update({ ...show(why), allowedMentions: NO_PING });
  const p = data.people[uid];
  if (!heldOf(p)) return i.update(show(statusText(uid)));
  if (!Number.isInteger(count) || count < 1 || count > heldOf(p)) return i.update({ components: [useContainer(p, heldOf(p))], flags: V2 });

  // 확인창을 띄운 뒤에 상품이 다 나갔으면, 남은 상품이 없다고 다시 물어봐요
  if (forFun() && !knowsFun) return i.update({ components: [useContainer(p, count)], flags: V2 });

  using.add(uid);
  try {
    await i.deferUpdate();
    let dm;
    try { // DM 이 먼저 가야 사용 처리해요
      dm = await i.user.send(useDm(uid, count, p.used + count));
    } catch (err) {
      console.error('[복주머니] 사용 DM 실패:', err.message);
      return i.editReply(show(
        '## DM을 보낼 수 없어서 사용하지 못했어요\n응모권은 그대로 있어요.\n서버 이름을 누르고 **개인정보 보호 설정 → 다이렉트 메시지**를 켠 뒤 다시 눌러주세요.',
        btn(`bag:useyes:${count}${knowsFun ? ':fun' : ''}`, '다시 시도', Primary), btn('bag:useno', '취소')));
    }
    const now = data.people[uid];
    if (data.drawing || data.drawn || !canPlay(uid) || (forFun() && !knowsFun) || heldOf(now) < count) { // DM 을 보내는 사이에 상황이 바뀐 경우
      await dm.delete().catch(() => {});
      return i.editReply(show('그 사이에 상품이 다 나갔거나 이벤트가 끝났어요. 응모권은 사용되지 않았어요.'));
    }
    now.used += count;
    now.name = displayName(i);
    if (isNow()) {
      const chance = canInstant(uid); // 바로 당첨될 기회가 있었는지
      return await playNow(i, client, dm, count, rollWins(uid, count), chance);
    }
    save();
    schedulePanelUpdate(client);
    log(client, uid, '응모권 사용', [`사용한 응모권 **${count}장**`, `총 사용 ${now.used}장 · 남은 응모권 ${heldOf(now)}장`], LOG_USE);
    return i.editReply(show(`## 응모권 ${count}장을 사용했어요\n확인 DM을 보냈어요.${data.drawAt ? ` 추첨은 <t:${unix(data.drawAt)}:f>에 해요.` : ''}${heldOf(now) ? `\n-# 남은 응모권 ${heldOf(now)}장` : ''}`));
  } finally {
    using.delete(uid);
  }
}

// ---------- 바로 당첨 ----------
// 응모권 1장마다 한 번씩 뽑아요. 남은 상품 안에서만 나와서 정해둔 수보다 많이 나갈 수 없어요
function rollWins(uid, count) {
  const wins = [];
  for (let k = 0; k < count; k++) {
    let r = crypto.randomInt(100000); // 0.001% 단위
    for (const g of data.gifts) {
      const w = Math.round(g.rate * 1000);
      if (r >= w) { r -= w; continue; }
      // 무제한 상품은 같은 걸 두 번 안 주고, 개수가 있는 상품은 한 사람이 한 번만 (여러 번 당첨을 켜면 계속)
      const ok = g.unlimited ? !data.winners.some((x) => x.id === uid && x.giftId === g.id) : stockOf(g) > 0 && (data.rules.multi || !wonLimited(uid));
      if (ok) {
        const win = { id: uid, tickets: data.people[uid].used, gift: g.name, desc: g.desc || '', giftId: g.id, unlimited: !!g.unlimited, told: false, at: Date.now() };
        data.winners.push(win);
        wins.push(win);
      }
      break;
    }
  }
  save(); // 결과를 먼저 저장하고 보여줘요
  return wins;
}

async function playNow(i, client, dm, count, wins, chance) {
  const uid = i.user.id;
  const late = !wins.length && canLate(uid); // 마감 때 추첨에 들어가는지
  const entry = late && !chance;
  const when = data.drawAt ? `<t:${unix(data.drawAt)}:f>` : '마감 때';
  const me = data.people[uid];
  const names = wins.map((w) => w.gift).join(', ').slice(0, 500);
  log(client, uid, wins.length ? '응모권 사용 · 당첨' : entry ? '응모권 사용 · 마감 추첨 응모' : '응모권 사용 · 꽝', [...(wins.length ? [`당첨 상품 **${names}**`] : []), `사용한 응모권 **${count}장**`, `총 사용 ${me.used}장 · 남은 응모권 ${heldOf(me)}장`], wins.length ? LOG_WIN : entry ? LOG_USE : LOG_LOSE);
  try {
    const c = (f) => addImage(box(), f);
    const opt = { names: [...new Set(wins.map((w) => w.gift))], count, ...(entry ? { entry: true } : {}) };
    while (opt.names.length < wins.length && opt.names.length) opt.names.push(opt.names[0]); // 같은 상품이 여러 개 나온 경우
    const f = await resultGif(opt);
    let shown = false;
    if (f) {
      shown = await i.editReply({ components: [c(f)], flags: V2, files: [f], attachments: [] }).then(() => true, (err) => {
        console.error('[복주머니] 결과 그림 보내기 실패:', err.message);
        return false;
      });
      if (shown) await sleep(bagArt.revealMs(opt) + 600);
    }
    const end = (img) => {
      const out = c(img).addTextDisplayComponents(txt(wins.length
        ? `## 축하해요! ${names} 당첨\n${[...new Set(wins.map((w) => w.desc))].filter(Boolean).join('\n').slice(0, 2000) || '당첨 내용은 DM으로 보내드려요.'}`
        : entry ? `## 마감 추첨에 들어갔어요\n응모권 ${count}장을 사용했어요. 추첨은 ${when}에 하고, 당첨되면 DM으로 알려드려요.`
          : `## 꽝\n응모권 ${count}장을 사용했어요.${late ? `\n${when}에 하는 마감 추첨에는 들어가 있어요.` : ''}`));
      out.addTextDisplayComponents(txt(`-# 남은 응모권 ${heldOf(me)}장`));
      const b = [];
      if (heldOf(me) && !isOver() && canPlay(uid)) b.push(btn('bag:use', data.text.useButton, Primary));
      if (!isOver() && me.opens.length < limitOf(i.member, me)) b.push(btn('bag:open', data.text.button));
      if (b.length) out.addActionRowComponents(row(...b));
      return { components: [out], flags: V2 };
    };
    if (shown) await i.editReply(end(f)).catch(() => i.editReply({ ...end(f), files: [f], attachments: [] }));
    else await i.editReply({ ...end(null), attachments: [] });
  } catch (err) {
    console.error('[복주머니] 결과 보여주기 실패:', err.message); // 결과는 이미 저장됐고 DM 으로도 가요
  }
  schedulePanelUpdate(client, 0);
  await dm.edit(useDm(uid, count, me.used, wins.length ? `${names} 당첨` : entry ? `마감 추첨에 들어갔어요. ${when}에 추첨해요.` : `꽝${late ? ` (${when} 마감 추첨에는 들어가 있어요)` : ''}`)).catch(() => {});
  for (const w of wins) await tellWinner(client, w);
}

// 역할 상품이면 역할을 달아줘요
async function giveRole(client, w) {
  const g = data.gifts.find((x) => x.id === w.giftId);
  if (!g || !g.roleId) return;
  try {
    const guild = await client.guilds.fetch(data.guildId);
    await (await guild.members.fetch(w.id)).roles.add(g.roleId, '새해 복주머니 당첨');
    w.roleId = g.roleId;
    save();
  } catch (err) {
    console.error('[복주머니] 역할 지급 실패:', err.message);
    await log(client, w.id, '역할을 못 달았어요', [`당첨 상품 **${w.gift}**`, '봇 역할이 줄 역할보다 위에 있는지 확인하고, 이 분께는 직접 달아주세요.']);
  }
}
const RISKY = ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageMessages', 'ManageWebhooks', 'KickMembers', 'BanMembers', 'ModerateMembers', 'MentionEveryone', 'ViewAuditLog'];
// 상품으로 줄 수 없는 역할이면 이유를 돌려줘요
function roleProblem(guild, role) {
  if (!role || role.id === guild.id) return '그 역할은 고를 수 없어요.';
  if (role.managed) return '봇이나 부스터 역할은 봇이 달아줄 수 없어요.';
  if (RISKY.some((k) => role.permissions.has(PermissionFlagsBits[k]))) return '관리 권한이 있는 역할은 상품으로 줄 수 없어요. 권한이 없는 역할을 골라주세요.';
  const me = guild.members.me;
  if (!me || !me.permissions.has(PermissionFlagsBits.ManageRoles)) return '봇에게 역할 관리 권한이 없어요. 봇 역할에 권한을 켜주세요.';
  if (role.comparePositionTo(me.roles.highest) >= 0) return '봇 역할이 이 역할보다 아래에 있어서 달아줄 수 없어요. 서버 설정의 역할에서 봇 역할을 위로 올려주세요.';
  return null;
}

// 당첨 DM + 발표 (한 번만)
async function tellWinner(client, w) {
  if (w.told) return;
  w.told = true;
  if (data.people[w.id]) data.people[w.id].resultDm = true;
  save();
  await giveRole(client, w);
  if (data.dm.win && !(await sendDm(client, w.id, winDm(w.id, w)))) await log(client, w.id, '당첨 DM을 못 보냈어요', [`당첨 상품 **${w.gift}**`, 'DM이 막혀 있어요. 직접 연락해주세요.']);
  if (!data.announce.live || (w.unlimited && !data.announce.many)) return;
  try {
    const target = await client.channels.fetch(data.resultChannelId || data.panel.channelId);
    await target.send({ components: [resultMessage([w])], flags: V2, allowedMentions: pingWinners([w.id]) });
  } catch (err) {
    console.error('[복주머니] 당첨 발표 실패:', err.message);
    await log(client, w.id, '당첨 발표 글을 못 올렸어요', [`당첨 상품 **${w.gift}**`, '발표 채널 권한을 확인해주세요.']);
  }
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
  const out = new Set([...data.winners.filter((w) => !w.unlimited).map((w) => w.id), ...data.excluded]);
  return Object.entries(data.people).filter(([id, p]) => !out.has(id) && entryOf(p) > 0).map(([id, p]) => ({ id, tickets: entryOf(p) }));
};

let busy = false;
async function draw(client) {
  if (busy) return;
  busy = true;
  try {
    if (!data.drawn) {
      for (let k = 0; k < 20 && using.size; k++) await sleep(500); // 지금 사용 중인 응모권은 끝까지 처리하고 뽑아요
      data.drawing = true;
      save();
      const pool = candidates();
      const winners = isNow() ? data.winners : [];
      // 바로 당첨 방식은 설정을 켰을 때만 남은 상품을 추첨해요
      const slots = isNow() && !data.rules.leftover ? [] : data.gifts.filter((x) => !x.unlimited).flatMap((x) => Array.from({ length: isNow() ? stockOf(x) : x.count }, () => x));
      for (const g of slots) {
        const p = await pickOne(client, pool);
        if (!p) break;
        winners.push({ id: p.id, tickets: p.tickets, gift: g.name, desc: g.desc || '', giftId: g.id, late: true });
      }
      data.winners = winners; // 결과를 저장한 뒤에 발표해요 (중간에 꺼져도 다시 안 뽑아요)
      data.drawing = false;
      data.drawn = true;
      save();
    }
    if (!data.announced) {
      await updatePanel(client);
      await announce(client);
      data.announced = true;
      save();
    }
  } catch (err) {
    console.error('[복주머니] 추첨/발표 실패 (30초 뒤 다시 해요):', err.message);
  } finally {
    busy = false;
  }
  if (data.announced && !data.notified) sendResults(client); // DM 은 뒤에서 천천히 보내요
}

const winnerLine = (w) => `${nameOf(w.id)}${data.announce.mention && data.people[w.id]?.name ? ` (<@${w.id}>)` : ''} · **${w.gift}**${data.announce.tickets ? ` · 응모권 ${w.tickets}장` : ''}${w.desc ? `\n-# ${w.desc.replaceAll('\n', ' ')}` : ''}`;
const pingWinners = (ids) => (data.announce.mention ? { users: ids.slice(0, 100) } : NO_PING);
function resultMessage(winners) {
  const c = box();
  c.addTextDisplayComponents(txt(`## ${data.text.resultTitle}\n${(winners.length ? winners.map(winnerLine).join('\n') : '응모권을 사용한 사람이 없어서 당첨자를 뽑지 못했어요.').slice(0, 3300)}`));
  c.addTextDisplayComponents(txt(`-# ${data.text.resultFoot}`));
  return c;
}
async function announce(client) {
  const chId = data.resultChannelId || data.panel.channelId;
  if (!chId) return;
  // 바로 당첨 방식에서 이미 하나씩 발표한 당첨자는 다시 발표하지 않아요
  const list = isNow() && data.announce.live ? data.winners.filter((w) => w.late) : data.winners.filter((w) => !w.unlimited || data.announce.many);
  if (isNow() && !list.length) return;
  const target = await client.channels.fetch(chId);
  await target.send({ components: [resultMessage(list)], flags: V2, allowedMentions: pingWinners(list.map((w) => w.id)) });
}

let sending = false;
async function sendResults(client) {
  if (sending) return;
  sending = true;
  try {
    const failed = [];
    for (const [uid, p] of Object.entries(data.people)) {
      if (!data.drawn) return; // 보내는 중에 초기화된 경우
      const w = data.winners.find((x) => x.id === uid && !x.told);
      if (!w && (p.resultDm || !entryOf(p))) continue;
      if (w) { w.told = true; save(); await giveRole(client, w); }
      if (!(w ? data.dm.win : data.dm.lose && (!isNow() || data.rules.leftover))) continue; // 바로 당첨 방식의 꽝은 이미 알려줬어요
      const ok = await sendDm(client, uid, w ? winDm(uid, w) : loseDm(uid));
      if (!ok && w) failed.push(uid);
      p.resultDm = true;
      save();
      await sleep(1000);
    }
    data.notified = true;
    save();
    if (failed.length) await log(client, null, '당첨 DM을 못 받은 사람', failed.map((id) => `${nameOf(id)} (${id})`));
  } finally {
    sending = false;
  }
}
async function sendDm(client, uid, message) {
  try { await (await client.users.fetch(uid)).send(message); return true; } catch { return false; }
}
async function remind(client) {
  data.reminded = true;
  save();
  for (const [uid, p] of Object.entries(data.people)) {
    if (isOver()) return;
    if (!heldOf(p)) continue;
    await sendDm(client, uid, dmBox(data.text.title, fill(data.text.dmRemind, { uid, count: heldOf(p) })));
    await sleep(1000);
  }
}

// 한 사람이 상품을 여러 개 받을 수 있어서 유저와 상품으로 찾아요
const winKey = (w) => `${w.id}-${w.giftId || 0}`;
const findWin = (key) => data.winners.findIndex((w) => winKey(w) === key || w.id === key);

async function reroll(client, key) {
  if (busy) return '지금 추첨하는 중이에요. 잠시 후 다시 해주세요.';
  const idx = findWin(key);
  if (idx < 0) return '그 당첨자를 찾을 수 없어요.';
  busy = true;
  try {
    const old = data.winners[idx];
    if (old.unlimited) return '무제한 상품은 다시 뽑을 필요가 없어요. 필요하면 당첨 취소를 눌러주세요.';
    const p = await pickOne(client, candidates());
    if (!p) return '다시 뽑을 수 있는 참여자가 없어요.';
    data.excluded.push(old.id);
    const w = { ...old, id: p.id, tickets: p.tickets, told: true };
    delete w.roleId;
    data.winners[idx] = w;
    data.people[p.id].resultDm = true;
    save();
    schedulePanelUpdate(client, 0);
    await giveRole(client, w);
    if (data.dm.win) await sendDm(client, p.id, winDm(p.id, w));
    try {
      const ch = await client.channels.fetch(data.resultChannelId || data.panel.channelId);
      await ch.send({ components: [box().addTextDisplayComponents(txt(`## 재추첨 결과\n${winnerLine(w)}`))], flags: V2, allowedMentions: pingWinners([p.id]) });
    } catch (err) {
      console.error('[복주머니] 재추첨 발표 실패:', err.message);
      return `${nameOf(p.id)}님으로 다시 뽑았는데 발표 글을 못 올렸어요. 채널 권한을 확인해주세요.`;
    }
    return `${nameOf(p.id)}님으로 다시 뽑았어요.`;
  } finally {
    busy = false;
  }
}

function cancelWin(key) {
  const idx = findWin(key);
  if (idx < 0) return '그 당첨자를 찾을 수 없어요.';
  const [w] = data.winners.splice(idx, 1);
  if (!isNow()) data.excluded.push(w.id);
  return `${nameOf(w.id)}님의 ${w.gift} 당첨을 취소했어요.${isNow() && !data.drawn ? ' 상품은 다시 나올 수 있어요.' : ''}${w.roleId ? ' 달아준 역할은 직접 빼주세요.' : ''}`;
}

// ---------- 설정 패널 (/새해설정) ----------
const commandData = new SlashCommandBuilder()
  .setName('새해설정')
  .setDescription('새해 복주머니 이벤트 설정 패널 열기')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setDMPermission(false)
  .addAttachmentOption((o) => o.setName('패널그림').setDescription('메인 패널에 넣을 그림 (선택)'))
  .addAttachmentOption((o) => o.setName('열기그림').setDescription('복주머니를 열 때 나올 그림 (선택)'));

const PAGES = {
  home: ['홈', '상태 확인, 패널 올리기, 추첨'],
  gifts: ['상품', '추가, 수정, 숨기기'],
  panel: ['패널 표시', '패널에 보일 것과 그림, 색'],
  rules: ['참여 규칙', '열기 횟수, 응모권 확률, 참여 조건'],
  fortune: ['운세', '열었을 때 나오는 운세와 그림'],
  dm: ['DM', '사용, 당첨, 미당첨, 알림 DM'],
  draw: ['당첨과 발표', '당첨 방식, 시간, 발표 채널, 당첨자 관리'],
  text: ['문구', '제목, 버튼, 확인창, DM 문구'],
  people: ['참여자', '참여자 보기와 응모권 수정'],
};
// 켜기/끄기 버튼: 키 → [이름, 있는 페이지]
const TOGGLES = {
  'show.gifts': ['상품', 'panel'], 'show.count': ['당첨 인원', 'panel'], 'show.stock': ['남은 상품 수', 'panel'], 'show.rate': ['당첨 확률', 'panel'], 'show.sold': ['상품 소진 안내', 'panel'], 'show.time': ['마감 시간', 'panel'], 'show.limits': ['열기 횟수', 'panel'],
  'show.people': ['참여 인원', 'panel'], 'show.used': ['사용된 응모권', 'panel'], 'show.winners': ['당첨자', 'panel'],
  'open.fortune': ['운세', 'fortune'], 'open.love': ['연애운', 'fortune'], 'open.money': ['재물운', 'fortune'], 'open.health': ['건강운', 'fortune'],
  'open.work': ['공부·일운', 'fortune'], 'open.extra': ['행운의 숫자·색', 'fortune'],
  'rules.byRole': ['역할별 응모권', 'rules'], 'rules.fun': ['상품이 다 나가도 계속', 'rules'], 'rules.choose': ['사용할 장수 고르기', 'rules'], 'rules.multi': ['여러 번 당첨', 'rules'], 'rules.autoUse': ['안 쓴 응모권도 추첨', 'rules'],
  'dm.win': ['당첨 DM', 'dm'], 'dm.lose': ['미당첨 DM', 'dm'], 'dm.remind': ['1시간 전 알림 DM', 'dm'],
  'announce.gif': ['결과 GIF', 'draw'], 'announce.live': ['당첨되면 바로 발표', 'draw'], 'announce.many': ['무제한 상품도 발표', 'draw'], 'announce.mention': ['당첨자 멘션', 'draw'], 'announce.tickets': ['응모권 수 표시', 'draw'], 'rules.leftover': ['마감 때 남은 상품 추첨', 'draw'],
};
const getKey = (k) => { const [a, b] = k.split('.'); return data[a][b]; };
const toggle = (k) => btn(`bag:set:toggle:${k}`, `${TOGGLES[k][0]} ${getKey(k) ? '켜짐' : '꺼짐'}`, getKey(k) ? Success : ButtonStyle.Secondary);
const toggles = (page) => Object.keys(TOGGLES).filter((k) => TOGGLES[k][1] === page).map(toggle);
function addRows(c, list) { for (let k = 0; k < list.length; k += 5) c.addActionRowComponents(row(...list.slice(k, k + 5))); }
const ch = (id, none) => (id ? `<#${id}>` : none);
const giveText = (k) => [...new Set(data.give[k])].join('~');
const TEXT_CHANNELS = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const channelMenu = (id, label) => row(new ChannelSelectMenuBuilder().setCustomId(id).setPlaceholder(label).setChannelTypes(...TEXT_CHANNELS));

const VIEWS = {
  home(c) {
    const t = totals();
    const status = data.drawn ? (isNow() ? '끝남' : '추첨 완료') : data.drawing ? '추첨 중' : soldOut() ? (noStock() ? '상품이 모두 나감' : '당첨 확률이 0%') : data.closed ? '일시 정지' : data.panel.messageId ? '진행 중' : '준비 중';
    c.addTextDisplayComponents(txt([
      `**상태** ${status}`,
      `**당첨 방식** ${isNow() ? '응모권을 쓰면 바로 당첨' : '마감 때 추첨'}`,
      `**상품** ${data.gifts.length ? data.gifts.slice(0, 5).map((g) => `${g.name} ${amount(g)}`).join(', ') + (data.gifts.length > 5 ? ` 외 ${data.gifts.length - 5}개` : '') : '아직 없음'}`,
      `**${isNow() ? '마감 시간' : '추첨 시간'}** ${data.drawAt ? kstText(data.drawAt) : isNow() ? '없음' : '아직 안 정함'}`,
      `**패널 채널** ${ch(data.panel.channelId, '아직 안 올림')}`,
      `**참여** ${t.people}명 · 나온 응모권 ${t.tickets}장 · 사용된 응모권 ${t.used}장`,
    ].join('\n')));
    c.addActionRowComponents(channelMenu('bag:set:panelch', data.panel.messageId ? '패널을 다른 채널에 다시 올리기' : '패널 올릴 채널 선택'));
    c.addActionRowComponents(row(
      btn('bag:set:preview', '미리보기', Primary),
      btn('bag:set:pause', data.closed ? '다시 열기' : '잠시 멈추기').setDisabled(data.drawn),
      btn('bag:set:drawask', isNow() ? '지금 끝내기' : '지금 추첨', Danger).setDisabled(data.drawn || data.drawing),
      btn('bag:set:resetask', '참여 기록 초기화', Danger).setDisabled(data.drawing),
      btn('bag:set:page:home', '새로고침'),
    ));
  },
  gifts(c, state) {
    c.addTextDisplayComponents(txt((data.gifts.length
      ? data.gifts.map((g, k) => `${k + 1}. **${g.name}** ${amount(g)}${isNow() ? (!g.rate && !g.unlimited && hasLeftoverDraw() ? ' · 마감 때 추첨' : ` · 응모권 1장당 ${g.rate}%`) : ''}${g.roleId ? ` · <@&${g.roleId}> 자동 지급` : ''}${g.hidden ? ' · 숨김' : ''}`).join('\n')
      : '아직 상품이 없어요.').slice(0, 2400)));
    const rate = data.gifts.reduce((n, g) => n + (!g.unlimited && stockOf(g) ? g.rate : 0), 0);
    const left = data.gifts.reduce((n, g) => n + (!g.unlimited && g.rate ? stockOf(g) : 0), 0);
    if (isNow() && rate > 0 && left) c.addTextDisplayComponents(txt(`지금 확률이면 응모권이 앞으로 **${Math.round((left / rate) * 100).toLocaleString('ko-KR')}장쯤** 사용됐을 때 개수가 정해진 상품 ${left}개가 다 나가요. (지금까지 사용 ${totals().used}장)`));
    c.addTextDisplayComponents(txt('-# 상품이 다 나가도 마감 시간까지 계속 뽑을 수 있어요. 그때는 응모권을 쓰기 전에 남은 상품이 없다고 알려줘요. (참여 규칙에서 끌 수 있어요)\n-# 숨긴 상품은 패널에 "비밀 상품"으로 나오고, 당첨자를 발표할 때 공개돼요.\n-# 상품 칸을 통째로 안 보이게 하려면 패널 표시에서 상품을 끄세요.'));
    if (data.gifts.length) {
      c.addActionRowComponents(row(new StringSelectMenuBuilder().setCustomId('bag:set:gift').setPlaceholder('바꿀 상품 선택')
        .addOptions(data.gifts.slice(0, 25).map((g) => ({ label: g.name.slice(0, 100), description: `${amount(g)}${g.hidden ? ', 숨김' : ''}`, value: String(g.id), default: String(g.id) === String(state.giftId) })))));
    }
    const g = data.gifts.find((x) => String(x.id) === String(state.giftId));
    if (g) {
      if (g.desc) c.addTextDisplayComponents(txt(`**${g.name} 받는 방법**\n${g.desc}`));
      c.addActionRowComponents(row(
        btn(`bag:set:giftedit:${g.id}`, '수정', Primary),
        btn(`bag:set:gifthide:${g.id}`, g.hidden ? '이름 보이기' : '이름 숨기기'),
        btn(`bag:set:giftup:${g.id}`, '위로 올리기').setDisabled(data.gifts[0] === g),
        btn(`bag:set:giftdel:${g.id}`, '삭제', Danger),
        btn(`bag:set:giftgif:${g.id}`, '당첨 GIF 보기'),
      ));
      c.addActionRowComponents(row(new RoleSelectMenuBuilder().setCustomId(`bag:set:giftrole:${g.id}`).setPlaceholder('당첨되면 자동으로 달아줄 역할 (비우면 없음)').setMinValues(0).setMaxValues(1)));
    }
    c.addActionRowComponents(row(btn('bag:set:giftadd', '상품 추가', Success)));
  },
  panel(c) {
    c.addTextDisplayComponents(txt('패널에 보일 것을 눌러서 켜고 끄세요. 초록색이 켜진 거예요.'));
    addRows(c, toggles('panel'));
    const opts = [['gif', '움직이는 그림'], ['png', '멈춘 그림'], ['none', '그림 없음']];
    if (data.files.banner) opts.push(['custom', '직접 올린 그림']);
    c.addActionRowComponents(row(new StringSelectMenuBuilder().setCustomId('bag:set:banner').setPlaceholder('패널 그림')
      .addOptions(opts.map(([value, label]) => ({ label: `패널 그림: ${label}`, value, default: data.show.banner === value })))));
    c.addActionRowComponents(row(btn('bag:set:color', `색 ${data.color}`), btn('bag:set:text:panel', '제목과 설명'), btn('bag:set:preview', '미리보기', Primary)));
    c.addTextDisplayComponents(txt('-# 다른 그림을 쓰려면 /새해설정 명령어의 패널그림 칸에 파일을 넣으세요.'));
  },
  rules(c) {
    const r = data.rules;
    c.addTextDisplayComponents(txt([
      `**열기 횟수** ${GROUPS.every((g) => data.limits[g.key] === data.limits.member) ? `모두 ${data.limits.member}번` : GROUPS.map((g) => `${g.label} ${data.limits[g.key]}번`).join(', ')}`,
      r.byRole
        ? `**한 번 열 때 나오는 응모권** ${GROUPS.map((g) => `${g.label} ${giveText(g.key)}장`).join(', ')}${GROUPS.some((g) => data.limits[g.key] > 1) ? `\n**다 열면 모이는 응모권** ${GROUPS.map((g) => `${g.label} ${data.give[g.key].map((n) => n * data.limits[g.key]).filter((n, k, a) => a.indexOf(n) === k).join('~')}장`).join(', ')}` : ''}`
        : `**응모권 확률** ${data.chance.map((p, k) => `${k + 1}장 ${p}%`).join(', ')}`,
      `**계정 나이 제한** ${r.minAgeDays ? `만든 지 ${r.minAgeDays}일 이상` : '없음'}`,
      `**참여할 수 있는 역할** ${r.needRoleId ? `<@&${r.needRoleId}>` : '모두'}`,
      `**참여할 수 없는 역할** ${r.blockRoleId ? `<@&${r.blockRoleId}>` : '없음'}`,
    ].join('\n')));
    c.addActionRowComponents(row(btn('bag:set:limits', '열기 횟수'), r.byRole ? btn('bag:set:give', '역할별 응모권 수') : btn('bag:set:chance', '응모권 확률'), btn('bag:set:age', '계정 나이 제한')));
    addRows(c, toggles('rules'));
    c.addActionRowComponents(row(new RoleSelectMenuBuilder().setCustomId('bag:set:needrole').setPlaceholder('이 역할만 참여 (비우면 모두)').setMinValues(0).setMaxValues(1)));
    c.addActionRowComponents(row(new RoleSelectMenuBuilder().setCustomId('bag:set:blockrole').setPlaceholder('이 역할은 참여 못 하게 (비우면 없음)').setMinValues(0).setMaxValues(1)));
  },
  fortune(c) {
    c.addTextDisplayComponents(txt('복주머니를 열었을 때 나오는 내용이에요. 운세를 끄면 응모권만 나와요.'));
    addRows(c, toggles('fortune'));
    const opts = [['default', '기본 그림'], ['none', '그림 없음']];
    if (data.files.open) opts.push(['custom', '직접 올린 그림']);
    c.addActionRowComponents(row(new StringSelectMenuBuilder().setCustomId('bag:set:openimage').setPlaceholder('열 때 나오는 그림')
      .addOptions(opts.map(([value, label]) => ({ label: `열 때 나오는 그림: ${label}`, value, default: data.open.image === value })))));
    c.addActionRowComponents(row(btn('bag:set:preview', '미리보기', Primary)));
    c.addTextDisplayComponents(txt('-# 다른 그림을 쓰려면 /새해설정 명령어의 열기그림 칸에 파일을 넣으세요.'));
  },
  dm(c) {
    c.addTextDisplayComponents(txt('**사용 DM** 항상 보내요. DM이 막혀 있으면 응모권을 사용할 수 없어요.\n**미당첨 DM** 마감 때 추첨하는 방식에서만 보내요. 바로 당첨 방식은 사용 DM에 결과가 같이 적혀요.\n**1시간 전 알림 DM** 마감 1시간 전에 응모권을 안 쓴 사람에게 한 번 보내요.'));
    c.addActionRowComponents(row(...toggles('dm')));
    c.addActionRowComponents(row(btn('bag:set:testdm:use', '사용 DM 받아보기', Primary), btn('bag:set:testdm:win', '당첨 DM 받아보기', Primary), btn('bag:set:testdm:lose', '미당첨 DM 받아보기', Primary)));
    c.addActionRowComponents(row(btn('bag:set:text:dmuse', '사용 DM 문구'), btn('bag:set:text:dmresult', '결과 DM 문구')));
  },
  draw(c, state) {
    c.addTextDisplayComponents(txt([
      `**${isNow() ? '마감 시간' : '추첨 시간'}** ${data.drawAt ? kstInput(data.drawAt) : isNow() ? '없음 (상품이 다 나가면 끝나요)' : '아직 안 정함'}`,
      `**발표 채널** ${ch(data.resultChannelId, '패널 채널과 같음')}`,
      `**기록 채널** ${ch(data.logChannelId, '없음')} (열기와 사용 기록)`,
      ...(data.drawn || data.winners.length ? [winnerList(40)] : []),
    ].join('\n').slice(0, 2400)));
    c.addActionRowComponents(row(new StringSelectMenuBuilder().setCustomId('bag:set:mode').setPlaceholder('당첨 방식').setDisabled(data.drawn || data.drawing).addOptions(
      { label: '당첨 방식: 응모권을 쓰면 바로 당첨', description: '상품 이름이나 꽝이 GIF로 바로 나와요', value: 'now', default: isNow() },
      { label: '당첨 방식: 마감 때 추첨', description: '정한 시간에 사용한 응모권으로 추첨해요', value: 'draw', default: !isNow() })));
    addRows(c, [btn('bag:set:time', isNow() ? '마감 시간' : '추첨 시간', Primary), ...toggles('draw').filter((_, k) => isNow() || ![0, 1, 2, 5].includes(k)), btn('bag:set:text:result', '발표 문구'), ...(isNow() ? [btn('bag:set:lateadd', '마감 추첨 상품 넣기', Success)] : [])]);
    c.addActionRowComponents(channelMenu('bag:set:resultch', '발표 채널 선택'));
    c.addActionRowComponents(channelMenu('bag:set:logch', '기록 채널 선택'));
    c.addActionRowComponents(row(
      btn('bag:set:resultoff', '패널 채널에 발표').setDisabled(!data.resultChannelId),
      btn('bag:set:logoff', '기록 끄기').setDisabled(!data.logChannelId),
      btn('bag:set:drawask', isNow() ? '지금 끝내기' : '지금 추첨', Danger).setDisabled(data.drawn || data.drawing),
    ));
    if (state.winner && findWin(state.winner) >= 0) {
      const w = data.winners[findWin(state.winner)];
      c.addTextDisplayComponents(txt(`${nameOf(w.id)} / ${w.gift}\n이 당첨을 어떻게 할까요?`));
      c.addActionRowComponents(row(btn(`bag:set:rerollask:${state.winner}`, '다른 사람으로 다시 뽑기', Danger).setDisabled(!!w.unlimited), btn(`bag:set:cancelask:${state.winner}`, '당첨 취소', Danger), btn('bag:set:page:draw', '닫기')));
    } else if (data.winners.length) {
      const list = [...data.winners].sort((x, y) => !!x.unlimited - !!y.unlimited).filter((w, k, arr) => arr.findIndex((x) => winKey(x) === winKey(w)) === k);
      c.addActionRowComponents(row(new StringSelectMenuBuilder().setCustomId('bag:set:winner').setPlaceholder('다시 뽑거나 취소할 당첨자 선택')
        .addOptions(list.slice(0, 25).map((w) => ({ label: (data.people[w.id]?.name || w.id).slice(0, 100), description: w.gift.slice(0, 100), value: winKey(w) })))));
    }
  },
  text(c) {
    c.addTextDisplayComponents(txt('바꿀 문구를 고르세요.\n-# 쓸 수 있는 칸: {user} 유저, {count} 장수, {total} 총 사용 장수, {gift} 상품, {time} 추첨 시간, {server} 서버 이름'));
    addRows(c, Object.keys(TEXT_FORMS).map((k) => btn(`bag:set:text:${k}`, TEXT_FORMS[k].title)));
    c.addActionRowComponents(row(btn('bag:set:textreset', '기본 문구로 되돌리기', Danger)));
  },
  people(c, state) {
    const list = Object.entries(data.people).sort((a, b) => b[1].tickets - a[1].tickets);
    c.addTextDisplayComponents(txt(list.length
      ? `**참여자 ${list.length}명**\n${list.slice(0, 30).map(([id, p]) => `${nameOf(id)} · 받음 ${p.tickets}장, 사용 ${p.used}장`).join('\n')}${list.length > 30 ? `\n-# 외 ${list.length - 30}명` : ''}`
      : '아직 참여자가 없어요.'));
    c.addActionRowComponents(row(btn('bag:set:giveall', '모두에게 응모권 더 주기', Success).setDisabled(!list.length || data.drawn || data.drawing)));
    c.addActionRowComponents(row(new UserSelectMenuBuilder().setCustomId('bag:set:user').setPlaceholder('응모권을 확인하거나 바꿀 유저 선택')));
    if (state.uid) {
      const p = data.people[state.uid] || { tickets: 0, used: 0, bonus: 0, opens: [] };
      c.addTextDisplayComponents(txt(`**${nameOf(state.uid)}**\n받은 응모권 ${p.tickets}장 · 사용 ${p.used}장 · 남음 ${heldOf(p)}장\n연 횟수 ${p.opens.length}번 · 추가 횟수 ${p.bonus}번`));
      c.addActionRowComponents(row(
        btn(`bag:set:useredit:${state.uid}`, '응모권 수정', Primary).setDisabled(data.drawn || data.drawing),
        btn(`bag:set:userdel:${state.uid}`, '참여 기록 삭제', Danger).setDisabled(data.drawn || data.drawing || !data.people[state.uid]),
      ));
    }
  },
};
const CONFIRMS = {
  draw: () => {
    if (isNow() && !data.rules.leftover) return '**이벤트를 지금 끝낼까요?**\n더 이상 복주머니를 열거나 응모권을 사용할 수 없어요. 남은 상품은 추첨하지 않아요.';
    const n = candidates().length;
    if (isNow()) return `**이벤트를 지금 끝낼까요?**\n남은 상품을 응모권을 사용한 ${n}명 중에서 추첨해 바로 발표해요. 되돌릴 수 없어요.`; return `**지금 바로 추첨할까요?**\n응모권을 사용한 ${n}명 중에서 ${Math.min(n, totalWinners())}명을 뽑아 바로 발표해요. 되돌릴 수 없어요.`;
  },
  reset: () => '**참여 기록을 초기화할까요?**\n모은 응모권과 당첨 결과가 전부 사라져요. 상품과 설정은 그대로예요.',
  textreset: () => '**모든 문구를 기본으로 되돌릴까요?**',
  reroll: (key) => `**${nameOf(key.split('-')[0])}님을 빼고 다시 뽑을까요?**\n새 당첨자가 바로 발표돼요. 되돌릴 수 없어요.`,
  cancel: (key) => `**${nameOf(key.split('-')[0])}님의 ${data.winners[findWin(key)]?.gift || ''} 당첨을 취소할까요?**\n${isNow() && !data.drawn ? '상품은 다시 나올 수 있게 돌아가요.' : '당첨자 목록에서 빠져요.'}`,
  mode: () => '**마감 때 추첨하는 방식으로 바꿀까요?**\n이미 사용한 응모권도 추첨에 들어가요.',
  userdel: (uid) => `**${nameOf(uid)}님의 참여 기록을 삭제할까요?**\n응모권이 사라지고 처음부터 다시 열 수 있어요.`,
};

function settingsView(page = 'home', state = {}) {
  const c = box();
  c.addTextDisplayComponents(txt(`## 새해 복주머니 설정 · ${PAGES[page][0]}${state.note ? `\n> ${state.note}` : ''}`));
  c.addActionRowComponents(row(new StringSelectMenuBuilder().setCustomId('bag:set:nav').setPlaceholder('설정 항목')
    .addOptions(Object.entries(PAGES).map(([value, [label, description]]) => ({ label, description, value, default: value === page })))));
  c.addSeparatorComponents(sep());
  if (state.confirm) {
    c.addTextDisplayComponents(txt(CONFIRMS[state.confirm](state.uid)));
    c.addActionRowComponents(row(btn(`bag:set:${state.confirm}yes${state.uid ? `:${state.uid}` : ''}`, '확인', Danger), btn(`bag:set:page:${page}`, '취소')));
  } else {
    VIEWS[page](c, state);
  }
  return { components: [c], flags: V2, allowedMentions: NO_PING };
}

// ---------- 입력창 ----------
function input(id, label, value, long, max, required = true) {
  const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(long ? TextInputStyle.Paragraph : TextInputStyle.Short).setMaxLength(max).setRequired(required);
  if (value !== undefined && value !== null && String(value) !== '') t.setValue(String(value).slice(0, max));
  return row(t);
}
const modal = (id, title, ...rows) => new ModalBuilder().setCustomId(id).setTitle(title).addComponents(...rows);
const giftModal = (id, g) => modal(id, g ? '상품 수정' : '상품 추가',
  input('name', '상품 이름 (예: 1,000 로벅스)', g?.name, false, 80),
  input('count', '상품 개수 (0 또는 무제한 = 안 떨어지는 상품)', g ? (g.unlimited ? '무제한' : g.count) : 1, false, 3),
  input('rate', '바로 당첨 확률 (응모권 1장당 %, 예: 1 또는 0.5)', g ? g.rate : DEFAULT_RATE, false, 6),
  input('desc', '받는 방법 (당첨 발표와 DM에 같이 나와요)', g?.desc, true, 300, false));
// 문구 입력창: 키 → [이름, 여러 줄, 최대 글자, 돌아갈 페이지]
const TEXT_FORMS = {
  panel: { title: '제목과 설명', page: 'text', fields: [['title', '제목', false, 100], ['description', '설명', true, 800]] },
  buttons: { title: '버튼 글자', page: 'text', fields: [['button', '열기 버튼', false, 40], ['useButton', '사용 버튼', false, 40]] },
  confirm: { title: '사용 확인창', page: 'text', fields: [['confirm', '질문', false, 100], ['confirmDesc', '설명', true, 300]] },
  dmuse: { title: '사용 DM', page: 'dm', fields: [['dmUseTitle', '제목', false, 100], ['dmUse', '내용', true, 1000], ['dmRemind', '1시간 전 알림 내용', true, 1000]] },
  dmresult: { title: '결과 DM', page: 'dm', fields: [['dmWinTitle', '당첨 제목', false, 100], ['dmWin', '당첨 내용', true, 1000], ['dmLoseTitle', '미당첨 제목', false, 100], ['dmLose', '미당첨 내용', true, 1000]] },
  result: { title: '발표 문구', page: 'draw', fields: [['resultTitle', '제목', false, 100], ['resultFoot', '맨 아래 작은 글씨', false, 200]] },
};

async function handleSettingsButton(i, client) {
  const [, , act, arg] = i.customId.split(':');
  const show = (page, state) => i.update(settingsView(page, state));
  const done = (page, text, state = {}) => { save(); schedulePanelUpdate(client, 0); return show(page, { ...state, note: text }); };
  const gift = data.gifts.find((x) => String(x.id) === arg);
  const locked = data.drawn || data.drawing;

  switch (act) {
    case 'page': return show(PAGES[arg] ? arg : 'home');
    case 'toggle': {
      if (!TOGGLES[arg]) return show('home');
      const [name, page] = TOGGLES[arg];
      const [a, b] = arg.split('.');
      data[a][b] = !data[a][b];
      return done(page, `${name}: ${data[a][b] ? '켰어요' : '껐어요'}`);
    }
    case 'giftadd':
      if (locked) return show('gifts', { note: '이벤트가 끝났어요. 새로 하려면 먼저 참여 기록을 초기화해주세요.' });
      if (data.gifts.length >= 25) return show('gifts', { note: '상품은 25개까지 넣을 수 있어요.' });
      return i.showModal(giftModal('bag:modal:giftadd'));
    case 'giftedit':
      if (!gift || locked) return show('gifts', { note: '지금은 바꿀 수 없는 상품이에요.' });
      return i.showModal(giftModal(`bag:modal:giftedit:${gift.id}`, gift));
    case 'gifthide':
      if (!gift) return show('gifts');
      gift.hidden = !gift.hidden;
      return done('gifts', `${gift.name}: ${gift.hidden ? '이름을 숨겼어요' : '이름을 보이게 했어요'}`, { giftId: gift.id });
    case 'giftgif': {
      if (!gift) return show('gifts');
      await i.deferReply({ flags: EPH });
      const f = await makeGif({ names: [gift.name], count: Math.max(...Object.values(data.give).map(([, max]) => max)) });
      return i.editReply({ components: [f ? addImage(box(), f) : box().addTextDisplayComponents(txt('GIF를 만들지 못했어요. 잠시 후 다시 눌러주세요.'))], flags: V2, files: filesOf(f) });
    }
    case 'giftup': {
      const k = data.gifts.indexOf(gift);
      if (k < 1) return show('gifts');
      [data.gifts[k - 1], data.gifts[k]] = [data.gifts[k], data.gifts[k - 1]];
      return done('gifts', '순서를 바꿨어요.', { giftId: gift.id });
    }
    case 'giftdel':
      if (!gift || locked) return show('gifts', { note: '지금은 삭제할 수 없는 상품이에요.' });
      data.gifts = data.gifts.filter((x) => x !== gift);
      return done('gifts', `${gift.name} 상품을 삭제했어요.`);
    case 'time': return i.showModal(modal('bag:modal:time', isNow() ? '마감 시간' : '추첨 시간', input('time', `예: 1월 3일 21:00, 내일 오후 9시${isNow() ? ' (비우면 없음)' : ''}`, data.drawAt ? kstInput(data.drawAt) : '', false, 40, !isNow())));
    case 'limits': return i.showModal(modal('bag:modal:limits', '등급별 열기 횟수 (0~20)', ...GROUPS.map((g) => input(g.key, g.label, data.limits[g.key], false, 2))));
    case 'give': return i.showModal(modal('bag:modal:give', '한 번 열 때 나오는 응모권 (1~5장)', ...GROUPS.map((g) => input(g.key, `${g.label} (예: 3 또는 2~3)`, giveText(g.key), false, 5))));
    case 'chance': return i.showModal(modal('bag:modal:chance', '응모권 확률 (합계 100)', ...data.chance.map((p, k) => input(`c${k}`, `${k + 1}장이 나올 확률 (%)`, p, false, 3))));
    case 'age': return i.showModal(modal('bag:modal:age', '계정 나이 제한', input('days', '디스코드 계정을 만든 지 며칠 이상 (0이면 제한 없음)', data.rules.minAgeDays, false, 4)));
    case 'color': return i.showModal(modal('bag:modal:color', '패널 색', input('color', '색 코드 (예: #E2483D)', data.color, false, 7)));
    case 'text': {
      const f = TEXT_FORMS[arg];
      if (!f) return show('text');
      return i.showModal(modal(`bag:modal:text:${arg}`, f.title, ...f.fields.map(([k, label, long, max]) => input(k, label, data.text[k], long, max))));
    }
    case 'textreset': return show('text', { confirm: 'textreset' });
    case 'textresetyes': data.text = defaultText(); return done('text', '기본 문구로 되돌렸어요.');
    case 'pause':
      data.closed = !data.closed;
      return done('home', data.closed ? `참여를 잠시 멈췄어요.${data.drawAt ? ' 정해둔 시간이 되면 그대로 끝나요.' : ''}` : '다시 참여할 수 있게 열었어요.');
    case 'preview': {
      await i.deferReply({ flags: EPH });
      const f = bannerFile();
      await i.editReply({ components: [panelContainer(true)], flags: V2, files: filesOf(f), allowedMentions: NO_PING });
      const n = rollTickets(i.member); // 기록에는 안 남아요
      const o = openFile(n);
      await i.followUp({ components: [resultContainer(o, { n, held: n, left: 0 }, true)], flags: V2 | EPH, files: filesOf(o) });
      await i.followUp({ components: [useContainer({ tickets: n, used: 0 }, n, true)], flags: V2 | EPH });
      if (!isNow()) return;
      const shows = lateOnly() ? [{ names: [], entry: true }] : [{ names: [data.gifts[0]?.name || '상품 이름'] }, { names: [] }]; // 응모 완료 또는 당첨 / 꽝
      for (const o of shows) {
        const r = await resultGif({ ...o, count: n });
        if (r) await i.followUp({ components: [addImage(box(), r)], flags: V2 | EPH, files: [r] });
      }
      return;
    }
    case 'testdm': {
      const g = data.gifts[0] || { name: '상품 이름', desc: '' };
      const m = { use: () => useDm(i.user.id, 3, 5, isNow() ? '꽝' : ''), win: () => winDm(i.user.id, { gift: g.name, desc: g.desc }), lose: () => loseDm(i.user.id) }[arg];
      if (!m) return show('dm');
      const ok = await i.user.send(m()).then(() => true, () => false);
      return show('dm', { note: ok ? 'DM을 보냈어요. 확인해보세요.' : 'DM이 막혀 있어서 못 보냈어요.' });
    }
    case 'resultoff': data.resultChannelId = null; return done('draw', '패널 채널에 발표해요.');
    case 'logoff': data.logChannelId = null; return done('draw', '기록을 껐어요.');
    case 'drawask':
      if (!data.gifts.length) return show('gifts', { note: '상품을 먼저 넣어주세요.' });
      if (!data.panel.channelId) return show('home', { note: '패널을 먼저 올려주세요.' });
      return show('draw', { confirm: 'draw' });
    case 'drawyes':
      if (locked || busy || !data.gifts.length || !data.panel.channelId) return show('draw', { note: '지금은 추첨할 수 없어요.' });
      await i.deferUpdate();
      await draw(client);
      return i.editReply(settingsView('draw', { note: data.announced ? (isNow() ? '이벤트를 끝냈어요.' : '추첨하고 당첨자를 발표했어요.') : '추첨은 됐는데 발표 글을 못 올렸어요. 발표 채널 권한을 확인해주세요. 30초마다 다시 시도해요.' }));
    case 'resetask': return show('home', { confirm: 'reset' });
    case 'resetyes': // 진행 중인 결과 화면은 그대로 두고 기록만 지워요
      if (busy) return show('home', { note: '지금 추첨하는 중이에요. 잠시 후 다시 해주세요.' });
      Object.assign(data, { people: {}, winners: [], excluded: [], drawn: false, drawing: false, announced: false, notified: false, reminded: false, closed: false });
      if (data.drawAt && Date.now() >= drawMs()) data.drawAt = null; // 지난 시간이 남아 바로 추첨되는 걸 막아요
      return done('home', `초기화했어요.${data.drawAt || isNow() ? '' : ' 추첨 시간을 다시 정해주세요.'}`);
    case 'rerollask': return show('draw', { confirm: 'reroll', uid: arg });
    case 'cancelask': return show('draw', { confirm: 'cancel', uid: arg });
    case 'cancelyes': return done('draw', cancelWin(arg));
    case 'modeyes': return setMode('draw', done, show);
    case 'rerollyes': {
      await i.deferUpdate();
      return i.editReply(settingsView('draw', { note: await reroll(client, arg) }));
    }
    case 'lateadd': return i.showModal(modal('bag:modal:lateadd', '마감 추첨 상품 넣기',
      input('name', '상품 이름 (예: 100 로벅스)', '', false, 80), input('count', '몇 명 뽑을지', 1, false, 3),
      input('time', '추첨 시간 (예: 1월 3일 23:59)', data.drawAt && !timeUp() ? kstInput(data.drawAt) : '', false, 40), input('desc', '받는 방법 (당첨 발표와 DM에 같이 나와요)', '', true, 300, false)));
    case 'giveall': return i.showModal(modal('bag:modal:giveall', '모두에게 응모권 더 주기', input('n', `참여자 ${Object.keys(data.people).length}명에게 한 사람당 몇 장 (1~5)`, 1, false, 1)));
    case 'useredit': {
      const p = data.people[arg] || { tickets: 0, used: 0, bonus: 0 };
      return i.showModal(modal(`bag:modal:user:${arg}`, '응모권 수정', input('tickets', '받은 응모권 (전체)', p.tickets, false, 4), input('used', '그중 사용한 응모권', p.used, false, 4), input('bonus', '추가로 열 수 있는 횟수', p.bonus, false, 2)));
    }
    case 'userdel': return show('people', { confirm: 'userdel', uid: arg });
    case 'userdelyes':
      if (locked) return show('people', { note: '추첨이 끝나서 삭제할 수 없어요.' });
      delete data.people[arg];
      return done('people', '참여 기록을 삭제했어요.');
    default: return show('home');
  }
}

function setMode(mode, done, show) {
  if (data.drawn || data.drawing) return show('draw', { note: '이벤트가 끝나서 바꿀 수 없어요. 먼저 참여 기록을 초기화해주세요.' });
  if (mode === 'draw' && data.winners.length) return show('draw', { note: '이미 바로 당첨된 사람이 있어서 바꿀 수 없어요. 먼저 참여 기록을 초기화해주세요.' });
  if (mode === 'now') for (const p of Object.values(data.people)) p.used = 0; // 결과를 못 받은 응모권은 돌려줘요
  data.mode = mode;
  matchText(data);
  warmUp();
  return done('draw', mode === 'now' ? '응모권을 쓰면 바로 당첨되는 방식으로 바꿨어요. 이미 사용한 응모권은 돌려줬어요.' : `마감 때 추첨하는 방식으로 바꿨어요.${data.drawAt ? '' : ' 추첨 시간을 꼭 정해주세요.'}`);
}

async function handleSettingsSelect(i, client) {
  const act = i.customId.split(':')[2];
  const v = i.values[0];
  const show = (page, state) => i.update(settingsView(page, state));
  const done = (page, text) => { save(); schedulePanelUpdate(client, 0); return show(page, { note: text }); };
  switch (act) {
    case 'nav': return show(PAGES[v] ? v : 'home');
    case 'gift': return show('gifts', { giftId: v });
    case 'user': return show('people', { uid: v });
    case 'giftrole': {
      const g = data.gifts.find((x) => String(x.id) === i.customId.split(':')[3]);
      if (!g) return show('gifts');
      if (v) {
        const bad = roleProblem(i.guild, i.guild.roles.cache.get(v));
        if (bad) return show('gifts', { giftId: g.id, note: bad });
      }
      g.roleId = v || null;
      save();
      return show('gifts', { giftId: g.id, note: v ? `${g.name}에 당첨되면 <@&${v}> 역할을 자동으로 달아줘요.` : '자동 역할을 없앴어요.' });
    }
    case 'winner': return show('draw', { winner: v });
    case 'mode':
      if (v === data.mode) return show('draw');
      return v === 'draw' && totals().used && !data.winners.length ? show('draw', { confirm: 'mode' }) : setMode(v, done, show);
    case 'banner': data.show.banner = v; return done('panel', '패널 그림을 바꿨어요.');
    case 'openimage': data.open.image = v; return done('fortune', '열 때 나오는 그림을 바꿨어요.');
    case 'needrole': data.rules.needRoleId = v || null; return done('rules', v ? '이 역할만 참여할 수 있어요.' : '역할 상관없이 모두 참여할 수 있어요.');
    case 'blockrole': data.rules.blockRoleId = v || null; return done('rules', v ? '이 역할은 참여할 수 없어요.' : '참여 못 하는 역할을 없앴어요.');
    case 'resultch': data.resultChannelId = v; return done('draw', '발표 채널을 정했어요.');
    case 'logch': data.logChannelId = v; return done('draw', '기록 채널을 정했어요.');
    case 'panelch': {
      if (!data.gifts.length) return show('gifts', { note: '패널을 올리기 전에 상품을 먼저 넣어주세요.' });
      if (!isNow() && !data.drawAt) return show('draw', { note: '패널을 올리기 전에 추첨 시간을 먼저 정해주세요.' });
      if (isOver()) return show('home', { note: soldOut() ? (noStock() ? '남은 상품이 없어요. 상품을 추가하거나 참여 기록을 초기화해주세요.' : '상품의 당첨 확률이 모두 0%라 아무도 당첨될 수 없어요. 상품에서 확률을 올려주세요.') : '이벤트가 끝난 상태예요. 시간을 다시 정하거나 참여 기록을 초기화해주세요.' });
      await i.deferUpdate();
      try {
        await postPanel(client, await client.channels.fetch(v));
        return i.editReply(settingsView('home', { note: '패널을 올렸어요.' }));
      } catch (err) {
        console.error('[복주머니] 패널 올리기 실패:', err.message);
        return i.editReply(settingsView('home', { note: '패널을 못 올렸어요. 봇에게 그 채널의 메시지 보내기와 파일 첨부 권한이 있는지 확인해주세요.' }));
      }
    }
    default: return show('home');
  }
}

async function handleModal(i, client) {
  const [, , act, arg] = i.customId.split(':');
  const val = (k) => i.fields.getTextInputValue(k).trim();
  const num = (k, max) => { const t = val(k); const n = Number(t); return t !== '' && Number.isInteger(n) && n >= 0 && n <= max ? n : null; };
  const done = (page, text, state = {}) => { save(); schedulePanelUpdate(client, 0); return i.update(settingsView(page, { ...state, note: text })); };
  const fail = (page, text, state = {}) => i.update(settingsView(page, { ...state, note: text }));
  const locked = data.drawn || data.drawing;

  if (act === 'giftadd' || act === 'giftedit') {
    if (locked) return fail('gifts', '추첨이 시작돼서 상품을 바꿀 수 없어요.');
    const unlimited = ['0', '무제한'].includes(val('count'));
    const count = unlimited ? 0 : num('count', 100);
    if (count === null) return fail('gifts', '상품 개수는 1에서 100 사이 숫자나 무제한으로 넣어주세요.');
    const rateText = val('rate').replace(/%$/, '').trim();
    const rate = Number(rateText);
    if (!/^\d+(\.\d{1,3})?$/.test(rateText) || rate > 100) return fail('gifts', '당첨 확률은 0에서 100 사이 숫자로 넣어주세요. 소수점은 셋째 자리까지 돼요.');
    const others = data.gifts.filter((x) => String(x.id) !== arg).reduce((n, x) => n + x.rate, 0);
    if (rate + others > 100) return fail('gifts', `상품들의 확률을 다 더해서 100%를 넘을 수 없어요. 지금 다른 상품이 ${Number(others.toFixed(3))}%예요.`);
    if (unlimited && !rate) return fail('gifts', '무제한 상품은 당첨 확률이 0보다 커야 해요.');
    const g = { name: val('name'), desc: val('desc'), count, rate, unlimited };
    if (act === 'giftadd') { const id = Date.now(); data.gifts.push({ id, ...g, hidden: false }); warmUp(); return done('gifts', `${g.name} 상품을 추가했어요.`, { giftId: id }); }
    const target = data.gifts.find((x) => String(x.id) === arg);
    if (!target) return fail('gifts', '그 상품을 찾을 수 없어요.');
    if (!unlimited && count < wonCount(target)) return fail('gifts', `이미 ${wonCount(target)}명이 당첨돼서 그보다 적게 할 수 없어요.`, { giftId: target.id });
    Object.assign(target, g);
    warmUp();
    return done('gifts', `${g.name} 상품을 수정했어요.`, { giftId: target.id });
  }
  if (act === 'time') {
    if (data.drawing || busy) return fail('draw', '지금 추첨하는 중이에요. 잠시 후 다시 해주세요.');
    if (data.drawn && !isNow()) return fail('draw', '이미 추첨이 끝나서 시간을 바꿀 수 없어요. 새로 하려면 홈에서 참여 기록을 초기화해주세요.');
    if (data.drawn && val('time') === kstInput(data.drawAt || 0)) return fail('draw', '이벤트가 이미 끝났어요. 앞으로 올 시간으로 바꾸면 다시 열려요.');
    let when = null;
    if (val('time') || !isNow()) {
      const w = parseWhen(val('time'));
      if (w.error) return fail('draw', `${w.error}\n> 입력한 내용: ${val('time').replace(/[<>`*_~|]/g, '')}`);
      if (w.date.getTime() <= Date.now()) return fail('draw', `${kstText(w.date)}은 이미 지난 시간이에요. 앞으로 올 시간으로 넣어주세요.`);
      when = w.date.toISOString();
    }
    const again = data.drawn;
    if (again) { // 끝난 바로 당첨 이벤트를 다시 열어요 (참여 기록과 당첨자는 그대로)
      Object.assign(data, { drawn: false, announced: false, notified: false });
      for (const w of data.winners) delete w.late;
    }
    data.drawAt = when;
    data.reminded = false;
    const text = when ? `${isNow() ? '마감' : '추첨'} 시간을 정했어요. **${kstText(when)}**` : '마감 시간을 없앴어요. 상품이 다 나가면 끝나요.';
    return done('draw', `${text}${again ? ` 이벤트를 다시 열었어요.${soldOut() ? ' 남은 상품이 없으니 상품 개수도 늘려주세요.' : ''}` : ''}`);
  }
  if (act === 'limits') {
    const next = Object.fromEntries(GROUPS.map((g) => [g.key, num(g.key, 20)]));
    if (Object.values(next).includes(null)) return fail('rules', '횟수는 0에서 20 사이 숫자로 넣어주세요.');
    data.limits = next;
    return done('rules', '열기 횟수를 바꿨어요.');
  }
  if (act === 'give') {
    const next = {};
    for (const g of GROUPS) {
      const m = val(g.key).match(/^([1-5])(?:\s*[~-]\s*([1-5]))?$/);
      if (!m || (m[2] && Number(m[2]) < Number(m[1]))) return fail('rules', '응모권 수는 1에서 5 사이로 넣어주세요. 예: 3 또는 2~3');
      next[g.key] = [Number(m[1]), Number(m[2] || m[1])];
    }
    data.give = next;
    warmUp();
    return done('rules', '역할별 응모권 수를 바꿨어요.');
  }
  if (act === 'chance') {
    const next = data.chance.map((_, k) => num(`c${k}`, 100));
    if (next.includes(null)) return fail('rules', '확률은 0에서 100 사이 숫자로 넣어주세요.');
    const sum = next.reduce((s, p) => s + p, 0);
    if (sum !== 100) return fail('rules', `확률을 다 더해서 100이 되어야 해요. 지금은 ${sum}이에요.`);
    data.chance = next;
    return done('rules', '응모권 확률을 바꿨어요.');
  }
  if (act === 'age') {
    const n = num('days', 3650);
    if (n === null) return fail('rules', '날짜 수는 0에서 3650 사이 숫자로 넣어주세요.');
    data.rules.minAgeDays = n;
    return done('rules', n ? `만든 지 ${n}일이 지난 계정만 참여할 수 있어요.` : '계정 나이 제한을 없앴어요.');
  }
  if (act === 'color') {
    const c = val('color').replace(/^#?/, '#').toUpperCase();
    if (!/^#[0-9A-F]{6}$/.test(c)) return fail('panel', '색은 #E2483D 같은 형식으로 넣어주세요.');
    data.color = c;
    return done('panel', `색을 ${c}로 바꿨어요.`);
  }
  if (act === 'text') {
    const f = TEXT_FORMS[arg];
    if (!f) return fail('text', '그 문구를 찾을 수 없어요.');
    const base = defaultText();
    for (const [k] of f.fields) data.text[k] = val(k) || base[k];
    return done(f.page, `${f.title} 문구를 바꿨어요.`);
  }
  if (act === 'lateadd') { // 마감 때 추첨할 상품 + 시간 + 설정을 한 번에
    if (!isNow()) return fail('draw', '바로 당첨 방식에서만 쓰는 기능이에요.');
    if (data.drawing || busy) return fail('draw', '지금 추첨하는 중이에요. 잠시 후 다시 해주세요.');
    if (data.gifts.length >= 25) return fail('gifts', '상품은 25개까지 넣을 수 있어요.');
    const count = num('count', 100);
    if (!count) return fail('draw', '몇 명 뽑을지 1에서 100 사이 숫자로 넣어주세요.');
    const w = parseWhen(val('time'));
    if (w.error) return fail('draw', w.error);
    if (w.date.getTime() <= Date.now()) return fail('draw', `${kstText(w.date)}은 이미 지난 시간이에요. 앞으로 올 시간으로 넣어주세요.`);
    if (data.drawn) { Object.assign(data, { drawn: false, announced: false, notified: false }); for (const x of data.winners) delete x.late; }
    data.gifts.push({ id: Date.now(), name: val('name'), desc: val('desc'), count, rate: 0, unlimited: false, hidden: false });
    data.rules.leftover = true;
    data.drawAt = w.date.toISOString();
    data.reminded = false;
    warmUp();
    return done('draw', `**${kstText(data.drawAt)}**에 ${val('name')} ${count}명을 추첨해요. 이미 응모권을 사용한 사람도 추첨에 들어가요.`);
  }
  if (act === 'giveall') {
    if (locked) return fail('people', '이벤트가 끝나서 줄 수 없어요.');
    const n = num('n', 5);
    if (!n) return fail('people', '1에서 5 사이 숫자로 넣어주세요.');
    const list = Object.values(data.people);
    for (const p of list) p.tickets += n;
    log(client, i.user.id, '모두에게 응모권 추가', [`참여자 ${list.length}명에게 **${n}장씩**`]);
    return done('people', `참여자 ${list.length}명에게 응모권을 ${n}장씩 줬어요.`);
  }
  if (act === 'user') {
    if (locked) return fail('people', '추첨이 끝나서 바꿀 수 없어요.');
    const [tickets, used, bonus] = [num('tickets', 9999), num('used', 9999), num('bonus', 99)];
    if (tickets === null || used === null || bonus === null) return fail('people', '숫자로 넣어주세요.', { uid: arg });
    if (used > tickets) return fail('people', '사용한 응모권이 받은 응모권보다 많을 수 없어요.', { uid: arg });
    const p = data.people[arg] || { name: (await client.users.fetch(arg).catch(() => null))?.username || '', opens: [] };
    data.people[arg] = Object.assign(p, { tickets, used, bonus });
    return done('people', '응모권을 수정했어요.', { uid: arg });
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

// 추첨 시간이 됐거나, 추첨·발표·DM 중에 꺼졌으면 이어서 해요
function tick(client) {
  if (data.drawn) return data.announced && data.notified ? null : draw(client);
  if (data.drawing || (data.gifts.length && data.panel.channelId && timeUp())) return draw(client);
  // 당첨된 직후에 봇이 꺼졌으면 DM 과 발표를 이어서 해요
  if (isNow()) for (const w of data.winners) if (w.told === false && Date.now() - w.at > 60000) tellWinner(client, w);
  if (data.dm.remind && !data.reminded && data.drawAt && data.panel.channelId && drawMs() - Date.now() <= 3600e3) return remind(client);
}
function init(client, opts = {}) {
  if (opts.isAdmin) isAdminFn = (m) => { try { return !!opts.isAdmin(m); } catch { return false; } };
  if (started) return;
  started = true;
  warmUp();
  updatePanel(client);
  tick(client);
  setInterval(() => tick(client), 30 * 1000);
}

async function openSettings(i, client) {
  if (i.guild?.name) data.guildName = i.guild.name;
  const banner = i.options?.getAttachment('패널그림');
  const open = i.options?.getAttachment('열기그림');
  if (!banner && !open) return i.reply(settingsView());
  await i.deferReply();
  const notes = [];
  if (banner) notes.push(await saveUpload(banner, 'banner'));
  if (open) notes.push(await saveUpload(open, 'open'));
  schedulePanelUpdate(client, 0);
  return i.editReply(settingsView(banner ? 'panel' : 'fortune', { note: notes.join(' ') }));
}

// 처리했으면 true
async function handle(i) {
  const isCmd = i.isChatInputCommand() && i.commandName === '새해설정';
  const id = i.customId || '';
  if (!isCmd && !id.startsWith('bag:')) return false;
  const client = i.client;
  try {
    if (id === 'bag:open') await openBag(i, client);
    else if (id === 'bag:use' || id === 'bag:mine') await askUse(i);
    else if (id === 'bag:usepick') await pickUse(i);
    else if (id.startsWith('bag:useyes:')) await useTickets(i, client, Number(id.split(':')[2]), id.endsWith(':fun'));
    else if (id === 'bag:useno') await i.update({ components: note('취소했어요. 응모권은 그대로 있어요.').components, flags: V2 });
    else if (!canManage(i)) await eph(i, '관리자만 쓸 수 있어요.');
    else if (isCmd) await openSettings(i, client);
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
