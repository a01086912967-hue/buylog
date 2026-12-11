// ==================== 봇 주인 전용 도구 ====================
// 1) 봇 주인 확인 (개발자 포털의 앱 주인 + OWNER_IDS 환경변수)
// 2) /전용명령어  - 원하는 명령어를 "봇 주인만" 쓸 수 있게 잠그기 / 풀기 ($명령어도 가능)
// 3) /판매자설정  - 티켓 카테고리 이름 → 판매자 연결 (라프 카테고리 → 라프)
// 두 명령어는 SODDU SHOP 서버에만 등록되고, 봇 주인만 쓸 수 있어요.

const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const store = require('./store');

const COLOR = 0xA9D8FF;
const RED = 0xF2A7A7;
const FLAG_V2 = 1 << 15;
const FLAG_EPHEMERAL = 1 << 6;

// 항상 봇 주인 전용 (풀 수 없음)
const ALWAYS_LOCKED = ['봇서버', '전용명령어', '판매자설정'];
// 처음 기본으로 잠가 둘 명령어 (/전용명령어 로 바꿀 수 있어요)
const DEFAULT_LOCKED = ['데이터백업', '$순위초기화', '$주간갱신'];
// $명령어 목록 (자동완성용)
const TEXT_COMMANDS = ['$정보', '$통계', '$랭킹', '$주간랭킹', '$순위초기화', '$주간갱신', '$가격', '$로벅스'];

// 판매자 기본값 (카테고리 이름에 이 이름이 있으면 그 사람이 판매자)
const DEFAULT_SELLERS = {
    '라프': '1212792334606012511',
    '쥬스': '1472952091872989195',
    '여제': '1075033993898119299',
    '예지': '1431697768182714400',
    '소뚜': '892022190105563147',
    '파댕': '934012479648964708'
};

let client = null;
let ownerIds = new Set();

// ---------- 봇 주인 ----------
async function loadOwners() {
    const set = new Set(String(process.env.OWNER_IDS || process.env.OWNER_ID || '').split(/[\s,]+/).filter(Boolean));
    try {
        const app = await client.application.fetch();
        const owner = app.owner;
        if (owner) {
            if (owner.members) for (const id of owner.members.keys()) set.add(id); // 팀 소유 앱
            else set.add(owner.id);
        }
    } catch (e) {
        console.error('[주인] 봇 주인을 확인하지 못했어요:', e.message);
    }
    ownerIds = set;
}
const isOwner = (userId) => ownerIds.has(userId);

// ---------- 잠금 목록 ----------
function lockedList() {
    const saved = store.getMeta('ownerOnly');
    return Array.isArray(saved) ? saved : [...DEFAULT_LOCKED];
}
function isLocked(name) {
    return ALWAYS_LOCKED.includes(name) || lockedList().includes(name);
}
// 슬래시/$ 명령어 실행 전에 확인: 잠긴 명령어를 주인이 아닌 사람이 쓰면 false
function canRun(name, userId) {
    return !isLocked(name) || isOwner(userId);
}

// ---------- 판매자 연결 ----------
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_.·|]/g, '');
function sellerMap() {
    const saved = store.getMeta('sellerMap');
    return saved && typeof saved === 'object' ? saved : { ...DEFAULT_SELLERS };
}
function saveSellerMap(map) {
    store.setMeta('sellerMap', map);
}
// 글자(카테고리 이름 등)에 들어 있는 판매자 찾기 - 가장 긴 이름 우선
function findSeller(text) {
    const t = norm(text);
    if (!t) return null;
    let best = null, len = 0;
    for (const [name, id] of Object.entries(sellerMap())) {
        const k = norm(name);
        if (k && t.includes(k) && k.length > len) { best = id; len = k.length; }
    }
    return best;
}

// ---------- 화면 ----------
function box(text, color = COLOR) {
    return {
        flags: FLAG_V2 | FLAG_EPHEMERAL,
        allowedMentions: { parse: [] },
        components: [{ type: 17, accent_color: color, components: [{ type: 10, content: text }] }]
    };
}

function sellerListText() {
    const lines = Object.entries(sellerMap()).map(([name, id]) => `**${name}** → <@${id}> \`${id}\``);
    return `### 판매자 연결\n카테고리(또는 티켓) 이름에 아래 이름이 있으면 그 사람이 판매자로 잡혀요.\n\n${lines.join('\n') || '연결된 판매자가 없어요.'}\n\n-# 티켓 안 [정보 수정]에서 판매자를 직접 바꿀 수도 있어요.`;
}

function lockListText() {
    const list = lockedList();
    return `### 봇 주인 전용 명령어\n` +
        `**항상 잠김:** ${ALWAYS_LOCKED.map((n) => `\`/${n}\``).join(' ')}\n` +
        `**잠근 명령어:** ${list.length ? list.map((n) => `\`${n.startsWith('$') ? n : '/' + n}\``).join(' ') : '없음'}\n\n` +
        `-# 잠긴 명령어는 관리자여도 봇 주인이 아니면 못 써요.`;
}

// ---------- 명령어 ----------
function commands() {
    return [
        new SlashCommandBuilder()
            .setName('판매자설정')
            .setDescription('티켓 카테고리 이름으로 판매자 자동 지정 (봇 주인 전용)')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addSubcommand((s) => s.setName('목록').setDescription('연결된 판매자 보기'))
            .addSubcommand((s) => s.setName('추가').setDescription('판매자 추가 / 변경')
                .addStringOption((o) => o.setName('이름').setDescription('카테고리에 들어가는 이름 (예: 라프)').setRequired(true))
                .addUserOption((o) => o.setName('유저').setDescription('판매자').setRequired(true)))
            .addSubcommand((s) => s.setName('삭제').setDescription('판매자 연결 지우기')
                .addStringOption((o) => o.setName('이름').setDescription('지울 이름').setRequired(true).setAutocomplete(true)))
            .addSubcommand((s) => s.setName('초기화').setDescription('처음 기본 목록으로 되돌리기')),
        new SlashCommandBuilder()
            .setName('전용명령어')
            .setDescription('명령어를 봇 주인만 쓰게 잠그기 / 풀기 (봇 주인 전용)')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addSubcommand((s) => s.setName('목록').setDescription('잠긴 명령어 보기'))
            .addSubcommand((s) => s.setName('잠금').setDescription('봇 주인만 쓰게 잠그기')
                .addStringOption((o) => o.setName('명령어').setDescription('명령어 이름 (예: 지급완료, $통계)').setRequired(true).setAutocomplete(true)))
            .addSubcommand((s) => s.setName('해제').setDescription('잠금 풀기')
                .addStringOption((o) => o.setName('명령어').setDescription('풀 명령어').setRequired(true).setAutocomplete(true)))
    ];
}

let commandNamesCache = [];
async function refreshCommandNames(home) {
    const names = new Set(TEXT_COMMANDS);
    try { for (const c of (await client.application.commands.fetch()).values()) names.add(c.name); } catch (e) {}
    try { if (home) for (const c of (await home.commands.fetch()).values()) names.add(c.name); } catch (e) {}
    commandNamesCache = [...names];
}

async function handleAutocomplete(interaction) {
    if (!isOwner(interaction.user.id)) return interaction.respond([]).catch(() => {});
    const q = String(interaction.options.getFocused() || '').replace(/^\//, '').toLowerCase();
    const sub = interaction.options.getSubcommand();
    let names;
    if (interaction.commandName === '판매자설정') names = Object.keys(sellerMap());
    else if (sub === '해제') names = lockedList();
    else names = commandNamesCache.filter((n) => !ALWAYS_LOCKED.includes(n) && !lockedList().includes(n));
    const choices = names.filter((n) => n.toLowerCase().includes(q)).slice(0, 25)
        .map((n) => ({ name: n.startsWith('$') ? n : `/${n}`, value: n }));
    return interaction.respond(choices).catch(() => {});
}

async function handleCommand(interaction) {
    const sub = interaction.options.getSubcommand();

    if (interaction.commandName === '판매자설정') {
        const map = sellerMap();
        if (sub === '추가') {
            const name = interaction.options.getString('이름').trim();
            const user = interaction.options.getUser('유저');
            if (norm(name).length < 1) return interaction.reply(box('이름을 입력해 주세요.', RED));
            map[name] = user.id;
            saveSellerMap(map);
            return interaction.reply(box(`**${name}** → <@${user.id}> 연결했어요.\n\n${sellerListText()}`));
        }
        if (sub === '삭제') {
            const name = interaction.options.getString('이름').trim();
            if (!(name in map)) return interaction.reply(box('그 이름은 목록에 없어요.', RED));
            delete map[name];
            saveSellerMap(map);
            return interaction.reply(box(`**${name}** 연결을 지웠어요.\n\n${sellerListText()}`));
        }
        if (sub === '초기화') {
            saveSellerMap({ ...DEFAULT_SELLERS });
            return interaction.reply(box(`기본 목록으로 되돌렸어요.\n\n${sellerListText()}`));
        }
        return interaction.reply(box(sellerListText()));
    }

    // /전용명령어
    const list = lockedList();
    if (sub === '잠금' || sub === '해제') {
        let name = interaction.options.getString('명령어').trim().replace(/^\//, '');
        if (ALWAYS_LOCKED.includes(name)) return interaction.reply(box(`\`/${name}\`은(는) 항상 봇 주인 전용이에요.`, RED));
        if (sub === '잠금') {
            if (list.includes(name)) return interaction.reply(box('이미 잠긴 명령어예요.', RED));
            list.push(name);
        } else {
            if (!list.includes(name)) return interaction.reply(box('잠긴 명령어가 아니에요.', RED));
            list.splice(list.indexOf(name), 1);
        }
        store.setMeta('ownerOnly', list);
        return interaction.reply(box(`${sub === '잠금' ? '잠갔어요' : '잠금을 풀었어요'}: \`${name.startsWith('$') ? name : '/' + name}\`\n\n${lockListText()}`));
    }
    return interaction.reply(box(lockListText()));
}

// interactionCreate 맨 앞에서 불러 주세요. 처리(또는 막음)했으면 true
async function handleInteraction(interaction) {
    const mine = ['판매자설정', '전용명령어'];
    if (interaction.isAutocomplete() && mine.includes(interaction.commandName)) {
        await handleAutocomplete(interaction);
        return true;
    }
    if (!interaction.isChatInputCommand()) return false;

    // 잠긴 명령어 막기 (모든 슬래시 명령어 공통)
    if (!canRun(interaction.commandName, interaction.user.id)) {
        await interaction.reply({ content: '봇 주인만 쓸 수 있는 명령어예요.', flags: FLAG_EPHEMERAL }).catch(() => {});
        return true;
    }
    if (mine.includes(interaction.commandName)) {
        await handleCommand(interaction);
        return true;
    }
    return false;
}

// ---------- 시작 ----------
async function init(c, { homeGuildId } = {}) {
    client = c;
    await loadOwners();
    let home = null;
    if (homeGuildId) {
        try {
            home = await client.guilds.fetch(homeGuildId);
            for (const cmd of commands()) await home.commands.create(cmd);
        } catch (e) {
            console.error('[주인] 명령어 등록 실패:', e.message);
        }
    }
    await refreshCommandNames(home);
    console.log(`[주인] 봇 주인 ${ownerIds.size}명 · 잠긴 명령어 ${lockedList().length + ALWAYS_LOCKED.length}개`);
}

module.exports = { init, isOwner, isLocked, canRun, findSeller, handleInteraction, commands };
