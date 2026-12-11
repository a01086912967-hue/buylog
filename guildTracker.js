// ==================== 봇 서버 관리 (/봇서버) ====================
// - 봇이 어떤 서버에 들어가 있는지, 누가 추가했는지 기록해요.
// - 봇이 새 서버에 추가되거나 쫓겨나면 알림 채널(없으면 봇 주인 DM)로 알려줘요.
// - 명령어는 SODDU SHOP 서버에만 등록되고, 봇 주인만 쓸 수 있어요. (다른 서버에서는 안 보여요)
//
// 명령어
//   /봇서버 목록            - 봇이 들어가 있는 서버 전체 (인원수·추가한 사람·추가일, 페이지 넘기기)
//   /봇서버 정보 서버        - 서버 한 곳 자세히 (주인, 인원, 추가한 사람, 봇 권한)
//   /봇서버 기록            - 최근 추가/퇴장 기록 (이미 나간 서버 포함)
//   /봇서버 나가기 서버      - 봇을 그 서버에서 내보내기 (확인 버튼)
//   /봇서버 차단 서버아이디   - 차단한 서버에 다시 추가되면 바로 나가요
//   /봇서버 차단해제 서버아이디
//   /봇서버 차단목록
//   /봇서버 알림채널 [채널]   - 추가/퇴장 알림 받을 채널 (비우면 봇 주인 DM)
//
// 누가 추가했는지 알려면 봇이 그 서버에서 "감사 로그 보기" 권한을 갖고 있어야 해요.
// 초대 링크 권한에 "View Audit Log" 를 넣어 두면 앞으로 추가하는 사람이 전부 기록돼요.

const fs = require('fs');
const path = require('path');
const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, AuditLogEvent } = require('discord.js');

const COLOR = 0xA9D8FF;
const RED = 0xF2A7A7;
const FLAG_V2 = 1 << 15;
const FLAG_EPHEMERAL = 1 << 6;
const PAGE_SIZE = 8;
const HISTORY_MAX = 300;

let client = null;
let FILE = null;
let ownerIds = new Set();
let data = { guilds: {}, history: [], blocked: {}, logChannelId: null };

// ---------- 저장 ----------
function load(dir) {
    FILE = path.join(dir, 'guildlog.json');
    try {
        if (fs.existsSync(FILE)) {
            const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
            data = { guilds: {}, history: [], blocked: {}, logChannelId: null, ...d };
        }
    } catch (e) {
        console.error('[봇서버] 기록 파일을 읽지 못했어요:', e.message);
    }
}
function save() {
    try {
        fs.mkdirSync(path.dirname(FILE), { recursive: true });
        const tmp = FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
        fs.renameSync(tmp, FILE);
    } catch (e) {
        console.error('[봇서버] 기록 저장 실패:', e.message);
    }
}
function pushHistory(entry) {
    data.history.unshift({ ...entry, at: Date.now() });
    if (data.history.length > HISTORY_MAX) data.history.length = HISTORY_MAX;
}

// ---------- 도우미 ----------
const ts = (ms, style = 'f') => (ms ? `<t:${Math.floor(ms / 1000)}:${style}>` : '알 수 없음');
const clean = (s) => String(s ?? '').replace(/([*_`~|>\\])/g, '\\$1');
const userLine = (id, tag) => (id ? `<@${id}> (${clean(tag || '알 수 없음')} · \`${id}\`)` : '확인 불가 (감사 로그 권한 없음)');

function isOwner(userId) {
    return ownerIds.has(userId);
}

async function loadOwners() {
    const extra = String(process.env.OWNER_IDS || process.env.OWNER_ID || '').split(/[\s,]+/).filter(Boolean);
    const set = new Set(extra);
    try {
        const app = await client.application.fetch();
        const owner = app.owner;
        if (owner) {
            if (owner.members) for (const id of owner.members.keys()) set.add(id); // 팀 소유 앱
            else set.add(owner.id);
        }
    } catch (e) {
        console.error('[봇서버] 봇 주인을 확인하지 못했어요:', e.message);
    }
    ownerIds = set;
}

// 감사 로그에서 봇을 추가한 사람 찾기
async function findAdder(guild) {
    try {
        const me = guild.members.me || await guild.members.fetchMe();
        if (!me.permissions.has(PermissionFlagsBits.ViewAuditLog)) return null;
        const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 10 });
        const entry = logs.entries.find((e) => e.target && e.target.id === client.user.id);
        if (!entry || !entry.executor) return null;
        return { id: entry.executor.id, tag: entry.executor.tag || entry.executor.username };
    } catch (e) {
        return null;
    }
}

async function ownerOf(guild) {
    try {
        const o = await guild.fetchOwner();
        return { id: o.id, tag: o.user.tag || o.user.username };
    } catch (e) {
        return { id: guild.ownerId, tag: null };
    }
}

// 서버 정보를 기록에 반영
async function record(guild, { withAdder = false } = {}) {
    const prev = data.guilds[guild.id] || {};
    const owner = await ownerOf(guild);
    const g = {
        ...prev,
        id: guild.id,
        name: guild.name,
        members: guild.memberCount,
        ownerId: owner.id,
        ownerTag: owner.tag || prev.ownerTag || null,
        joinedAt: prev.joinedAt || (guild.joinedTimestamp || Date.now()),
        leftAt: null
    };
    if (withAdder) {
        // 다시 추가된 경우 예전 추가한 사람 정보는 지우고 새로 찾아요
        g.adderId = null;
        g.adderTag = null;
    }
    if (withAdder || !g.adderId) {
        const adder = await findAdder(guild);
        if (adder) {
            g.adderId = adder.id;
            g.adderTag = adder.tag;
        }
    }
    data.guilds[guild.id] = g;
    return g;
}

// ---------- 알림 ----------
async function notify(container) {
    const payload = { flags: FLAG_V2, components: [container], allowedMentions: { parse: [] } };
    if (data.logChannelId) {
        try {
            const ch = await client.channels.fetch(data.logChannelId);
            if (ch && ch.isTextBased()) return void await ch.send(payload);
        } catch (e) {
            console.error('[봇서버] 알림 채널로 보내지 못했어요:', e.message);
        }
    }
    for (const id of ownerIds) {
        try {
            const u = await client.users.fetch(id);
            await u.send(payload);
        } catch (e) {}
    }
}

function joinCard(g, guild) {
    const icon = guild && guild.iconURL({ extension: 'png', size: 128 });
    const text =
        `### 새 서버에 추가됐어요\n` +
        `**${clean(g.name)}**  \`${g.id}\`\n` +
        `- 추가한 사람: ${userLine(g.adderId, g.adderTag)}\n` +
        `- 서버 주인: ${userLine(g.ownerId, g.ownerTag)}\n` +
        `- 인원: ${Number(g.members || 0).toLocaleString()}명\n` +
        `- 추가된 시간: ${ts(g.joinedAt)}`;
    return {
        type: 17,
        accent_color: COLOR,
        components: [
            icon
                ? { type: 9, components: [{ type: 10, content: text }], accessory: { type: 11, media: { url: icon } } }
                : { type: 10, content: text },
            { type: 14, divider: true, spacing: 1 },
            { type: 10, content: `-# 지금 ${client.guilds.cache.size}개 서버에서 사용 중` }
        ]
    };
}

function leaveCard(g, reason) {
    return {
        type: 17,
        accent_color: RED,
        components: [
            {
                type: 10,
                content:
                    `### ${reason === 'blocked' ? '차단된 서버라서 바로 나왔어요' : '서버에서 나갔어요'}\n` +
                    `**${clean(g.name || '알 수 없는 서버')}**  \`${g.id}\`\n` +
                    (g.adderId ? `- 추가했던 사람: ${userLine(g.adderId, g.adderTag)}\n` : '') +
                    `- 있었던 기간: ${ts(g.joinedAt, 'D')} ~ ${ts(Date.now(), 'D')}`
            },
            { type: 14, divider: true, spacing: 1 },
            { type: 10, content: `-# 지금 ${client.guilds.cache.size}개 서버에서 사용 중` }
        ]
    };
}

// ---------- 이벤트 ----------
async function onGuildCreate(guild) {
    if (data.blocked[guild.id]) {
        const adder = await findAdder(guild);
        const g = { id: guild.id, name: guild.name, joinedAt: Date.now(), adderId: adder && adder.id, adderTag: adder && adder.tag };
        pushHistory({ type: 'blocked', id: guild.id, name: guild.name, adderId: g.adderId, adderTag: g.adderTag });
        save();
        await guild.leave().catch(() => {});
        return notify(leaveCard(g, 'blocked'));
    }
    const g = await record(guild, { withAdder: true });
    g.joinedAt = Date.now();
    pushHistory({ type: 'join', id: guild.id, name: guild.name, adderId: g.adderId, adderTag: g.adderTag, members: g.members });
    save();
    console.log(`[봇서버] 추가됨: ${guild.name} (${guild.id}) / 추가한 사람: ${g.adderTag || '확인 불가'}`);
    return notify(joinCard(g, guild));
}

async function onGuildDelete(guild) {
    if (guild.available === false) return; // 디스코드 장애로 잠깐 안 보이는 것 (나간 게 아님)
    const g = data.guilds[guild.id] || { id: guild.id, name: guild.name };
    if (data.blocked[guild.id] && !data.guilds[guild.id]) return; // 차단으로 나간 건 이미 알림 보냄
    g.name = guild.name || g.name;
    g.leftAt = Date.now();
    data.guilds[guild.id] = g;
    pushHistory({ type: 'leave', id: guild.id, name: g.name });
    save();
    console.log(`[봇서버] 나감: ${g.name} (${guild.id})`);
    return notify(leaveCard(g));
}

// ---------- 화면 ----------
function activeList() {
    return [...client.guilds.cache.values()]
        .map((guild) => ({ guild, rec: data.guilds[guild.id] || {} }))
        .sort((a, b) => (b.guild.memberCount || 0) - (a.guild.memberCount || 0));
}

function listView(page) {
    const list = activeList();
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    page = Math.min(Math.max(0, page), pages - 1);
    const total = list.reduce((s, x) => s + (x.guild.memberCount || 0), 0);
    const lines = list.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(({ guild, rec }, i) => {
        const n = page * PAGE_SIZE + i + 1;
        const adder = rec.adderId ? `<@${rec.adderId}>` : '확인 불가';
        return `**${n}. ${clean(guild.name)}**  \`${guild.id}\`\n` +
            `-# ${Number(guild.memberCount || 0).toLocaleString()}명 · 추가: ${adder} · ${ts(rec.joinedAt || guild.joinedTimestamp, 'D')}`;
    });
    return {
        flags: FLAG_V2 | FLAG_EPHEMERAL,
        allowedMentions: { parse: [] },
        components: [{
            type: 17,
            accent_color: COLOR,
            components: [
                { type: 10, content: `### 봇이 들어가 있는 서버\n총 **${list.length}개** 서버 · 합계 **${total.toLocaleString()}명**` },
                { type: 14, divider: true, spacing: 1 },
                { type: 10, content: lines.join('\n') || '아직 들어가 있는 서버가 없어요.' },
                { type: 14, divider: true, spacing: 1 },
                {
                    type: 1,
                    components: [
                        { type: 2, style: 2, label: '이전', custom_id: `gt:page:${page - 1}`, disabled: page <= 0 },
                        { type: 2, style: 2, label: `${page + 1} / ${pages}`, custom_id: 'gt:noop', disabled: true },
                        { type: 2, style: 2, label: '다음', custom_id: `gt:page:${page + 1}`, disabled: page >= pages - 1 },
                        { type: 2, style: 1, label: '새로고침', custom_id: `gt:page:${page}` }
                    ]
                }
            ]
        }]
    };
}

async function infoView(guild) {
    const rec = await record(guild);
    save();
    const me = guild.members.me || await guild.members.fetchMe().catch(() => null);
    const has = (p) => (me && me.permissions.has(p) ? '있음' : '없음');
    const icon = guild.iconURL({ extension: 'png', size: 128 });
    const text =
        `### ${clean(guild.name)}\n` +
        `\`${guild.id}\`\n` +
        `- 서버 주인: ${userLine(rec.ownerId, rec.ownerTag)}\n` +
        `- 추가한 사람: ${userLine(rec.adderId, rec.adderTag)}\n` +
        `- 인원: ${Number(guild.memberCount || 0).toLocaleString()}명\n` +
        `- 채널 ${guild.channels.cache.size}개 · 역할 ${guild.roles.cache.size}개 · 부스트 ${guild.premiumSubscriptionCount || 0}개\n` +
        `- 서버 생성: ${ts(guild.createdTimestamp, 'D')}\n` +
        `- 봇 추가: ${ts(rec.joinedAt || guild.joinedTimestamp)}`;
    const perms =
        `**봇 권한**\n` +
        `관리자 ${has(PermissionFlagsBits.Administrator)} · 감사 로그 ${has(PermissionFlagsBits.ViewAuditLog)} · ` +
        `메시지 보내기 ${has(PermissionFlagsBits.SendMessages)} · 역할 관리 ${has(PermissionFlagsBits.ManageRoles)}`;
    return {
        flags: FLAG_V2 | FLAG_EPHEMERAL,
        allowedMentions: { parse: [] },
        components: [{
            type: 17,
            accent_color: COLOR,
            components: [
                icon
                    ? { type: 9, components: [{ type: 10, content: text }], accessory: { type: 11, media: { url: icon } } }
                    : { type: 10, content: text },
                { type: 14, divider: true, spacing: 1 },
                { type: 10, content: perms },
                { type: 1, components: [{ type: 2, style: 4, label: '이 서버에서 나가기', custom_id: `gt:leaveask:${guild.id}` }] }
            ]
        }]
    };
}

function historyView() {
    const icon = { join: '추가', leave: '퇴장', blocked: '차단 퇴장' };
    const lines = data.history.slice(0, 15).map((h) =>
        `**[${icon[h.type] || h.type}]** ${clean(h.name || '알 수 없음')} \`${h.id}\`` +
        (h.type !== 'leave' && h.adderId ? ` · <@${h.adderId}>` : '') +
        `\n-# ${ts(h.at, 'R')}`
    );
    const joins = data.history.filter((h) => h.type === 'join').length;
    const leaves = data.history.filter((h) => h.type !== 'join').length;
    return {
        flags: FLAG_V2 | FLAG_EPHEMERAL,
        allowedMentions: { parse: [] },
        components: [{
            type: 17,
            accent_color: COLOR,
            components: [
                { type: 10, content: `### 최근 추가 / 퇴장 기록\n기록된 추가 **${joins}번** · 퇴장 **${leaves}번**` },
                { type: 14, divider: true, spacing: 1 },
                { type: 10, content: lines.join('\n') || '아직 기록이 없어요. (이 기능을 넣은 뒤부터 기록돼요)' }
            ]
        }]
    };
}

function simple(text, color = COLOR) {
    return {
        flags: FLAG_V2 | FLAG_EPHEMERAL,
        allowedMentions: { parse: [] },
        components: [{ type: 17, accent_color: color, components: [{ type: 10, content: text }] }]
    };
}

// ---------- 명령어 ----------
function command() {
    const serverOpt = (o) => o.setName('서버').setDescription('서버 이름이나 ID').setRequired(true).setAutocomplete(true);
    const idOpt = (o) => o.setName('서버아이디').setDescription('서버 ID (숫자)').setRequired(true);
    return new SlashCommandBuilder()
        .setName('봇서버')
        .setDescription('봇이 들어가 있는 서버 관리 (봇 주인 전용)')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addSubcommand((s) => s.setName('목록').setDescription('봇이 들어가 있는 서버 전체 보기'))
        .addSubcommand((s) => s.setName('정보').setDescription('서버 한 곳 자세히 보기').addStringOption(serverOpt))
        .addSubcommand((s) => s.setName('기록').setDescription('최근 추가/퇴장 기록'))
        .addSubcommand((s) => s.setName('나가기').setDescription('봇을 그 서버에서 내보내기').addStringOption(serverOpt))
        .addSubcommand((s) => s.setName('차단').setDescription('이 서버에 다시 추가되면 바로 나가기').addStringOption(idOpt)
            .addStringOption((o) => o.setName('사유').setDescription('메모 (선택)').setRequired(false)))
        .addSubcommand((s) => s.setName('차단해제').setDescription('서버 차단 풀기').addStringOption(idOpt))
        .addSubcommand((s) => s.setName('차단목록').setDescription('차단한 서버 목록'))
        .addSubcommand((s) => s.setName('알림채널').setDescription('추가/퇴장 알림 받을 채널 (비우면 봇 주인 DM)')
            .addChannelOption((o) => o.setName('채널').setDescription('알림 채널').addChannelTypes(ChannelType.GuildText).setRequired(false)));
}

function findGuild(input) {
    const q = String(input || '').trim();
    if (!q) return null;
    return client.guilds.cache.get(q)
        || client.guilds.cache.find((g) => g.name === q)
        || client.guilds.cache.find((g) => g.name.toLowerCase().includes(q.toLowerCase()))
        || null;
}

async function handleCommand(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === '목록') return interaction.reply(listView(0));
    if (sub === '기록') return interaction.reply(historyView());

    if (sub === '정보' || sub === '나가기') {
        const guild = findGuild(interaction.options.getString('서버'));
        if (!guild) return interaction.reply(simple('그 서버를 찾지 못했어요. 봇이 들어가 있는 서버만 고를 수 있어요.', RED));
        if (sub === '정보') {
            await interaction.deferReply({ flags: FLAG_EPHEMERAL });
            const view = await infoView(guild);
            delete view.flags;
            return interaction.editReply({ ...view, flags: FLAG_V2 });
        }
        return interaction.reply(leaveConfirm(guild));
    }

    if (sub === '차단') {
        const id = interaction.options.getString('서버아이디').trim();
        if (!/^\d{15,25}$/.test(id)) return interaction.reply(simple('서버 ID는 숫자로 입력해 주세요.', RED));
        if (interaction.guildId === id) return interaction.reply(simple('지금 이 서버는 차단할 수 없어요.', RED));
        const guild = client.guilds.cache.get(id);
        const name = (guild && guild.name) || (data.guilds[id] && data.guilds[id].name) || null;
        data.blocked[id] = { name, reason: interaction.options.getString('사유') || null, at: Date.now(), by: interaction.user.id };
        save();
        let left = '';
        if (guild) {
            await guild.leave().catch(() => {});
            left = '\n지금 들어가 있던 서버라서 바로 나왔어요.';
        }
        return interaction.reply(simple(`**${clean(name || id)}** 서버를 차단했어요.\n다시 추가되면 자동으로 나가요.${left}`));
    }

    if (sub === '차단해제') {
        const id = interaction.options.getString('서버아이디').trim();
        if (!data.blocked[id]) return interaction.reply(simple('차단된 서버가 아니에요.', RED));
        const name = data.blocked[id].name || id;
        delete data.blocked[id];
        save();
        return interaction.reply(simple(`**${clean(name)}** 서버 차단을 풀었어요.`));
    }

    if (sub === '차단목록') {
        const lines = Object.entries(data.blocked).map(([id, b]) =>
            `**${clean(b.name || '이름 모름')}** \`${id}\`${b.reason ? ` · ${clean(b.reason)}` : ''}\n-# ${ts(b.at, 'D')}`);
        return interaction.reply(simple(`### 차단한 서버\n${lines.join('\n') || '차단한 서버가 없어요.'}`));
    }

    if (sub === '알림채널') {
        const ch = interaction.options.getChannel('채널');
        data.logChannelId = ch ? ch.id : null;
        save();
        return interaction.reply(simple(ch
            ? `이제 서버 추가/퇴장 알림을 <#${ch.id}> 채널로 보내요.`
            : '이제 서버 추가/퇴장 알림을 봇 주인 DM으로 보내요.'));
    }
}

function leaveConfirm(guild) {
    return {
        flags: FLAG_V2 | FLAG_EPHEMERAL,
        allowedMentions: { parse: [] },
        components: [{
            type: 17,
            accent_color: RED,
            components: [
                { type: 10, content: `### 정말 나갈까요?\n**${clean(guild.name)}** (${Number(guild.memberCount || 0).toLocaleString()}명) 서버에서 봇이 나가요.\n다시 들어가려면 그 서버에서 봇을 다시 추가해야 해요.` },
                {
                    type: 1,
                    components: [
                        { type: 2, style: 4, label: '나가기', custom_id: `gt:leave:${guild.id}` },
                        { type: 2, style: 2, label: '취소', custom_id: 'gt:cancel' }
                    ]
                }
            ]
        }]
    };
}

// interactionCreate 에서 맨 앞쪽에 불러 주세요. 처리했으면 true
async function handleInteraction(interaction) {
    // 서버 이름 자동완성
    if (interaction.isAutocomplete() && interaction.commandName === '봇서버') {
        if (!isOwner(interaction.user.id)) {
            await interaction.respond([]).catch(() => {});
            return true;
        }
        const q = String(interaction.options.getFocused() || '').toLowerCase();
        const choices = activeList()
            .filter(({ guild }) => !q || guild.name.toLowerCase().includes(q) || guild.id.includes(q))
            .slice(0, 25)
            .map(({ guild }) => ({ name: `${guild.name} (${guild.memberCount}명)`.slice(0, 100), value: guild.id }));
        await interaction.respond(choices).catch(() => {});
        return true;
    }

    if (interaction.isChatInputCommand() && interaction.commandName === '봇서버') {
        if (!isOwner(interaction.user.id)) {
            await interaction.reply({ content: '봇 주인만 쓸 수 있는 명령어예요.', flags: FLAG_EPHEMERAL }).catch(() => {});
            return true;
        }
        await handleCommand(interaction);
        return true;
    }

    if (interaction.isButton() && interaction.customId.startsWith('gt:')) {
        if (!isOwner(interaction.user.id)) {
            await interaction.reply({ content: '봇 주인만 누를 수 있어요.', flags: FLAG_EPHEMERAL }).catch(() => {});
            return true;
        }
        const [, action, arg] = interaction.customId.split(':');
        if (action === 'page') {
            const view = listView(Number(arg) || 0);
            delete view.flags;
            await interaction.update(view);
        } else if (action === 'leaveask') {
            const guild = client.guilds.cache.get(arg);
            await interaction.reply(guild ? leaveConfirm(guild) : simple('이미 나간 서버예요.', RED));
        } else if (action === 'leave') {
            const guild = client.guilds.cache.get(arg);
            if (!guild) {
                await interaction.update({ components: simple('이미 나간 서버예요.', RED).components });
            } else if (guild.id === interaction.guildId) {
                await interaction.update({ components: simple('지금 이 서버에서는 나갈 수 없어요.', RED).components });
            } else {
                const name = guild.name;
                await guild.leave();
                await interaction.update({ components: simple(`**${clean(name)}** 서버에서 나왔어요.`).components });
            }
        } else if (action === 'cancel') {
            await interaction.update({ components: simple('취소했어요.').components });
        }
        return true;
    }
    return false;
}

// ---------- 시작 ----------
// homeGuildId: 명령어를 등록할 서버 (SODDU SHOP)
async function init(c, { dataDir, homeGuildId }) {
    client = c;
    load(dataDir);
    await loadOwners();

    // 지금 들어가 있는 서버 정보 갱신 (추가한 사람은 감사 로그에 남아 있으면 같이 채워요)
    for (const guild of client.guilds.cache.values()) {
        await record(guild).catch(() => {});
    }
    // 봇이 꺼져 있는 동안 나간 서버 표시
    for (const id of Object.keys(data.guilds)) {
        if (!client.guilds.cache.has(id) && !data.guilds[id].leftAt) data.guilds[id].leftAt = Date.now();
    }
    save();

    client.on('guildCreate', (g) => onGuildCreate(g).catch((e) => console.error('[봇서버] 추가 처리 오류:', e)));
    client.on('guildDelete', (g) => onGuildDelete(g).catch((e) => console.error('[봇서버] 퇴장 처리 오류:', e)));

    if (homeGuildId) {
        try {
            const home = await client.guilds.fetch(homeGuildId);
            await home.commands.create(command());
        } catch (e) {
            console.error('[봇서버] /봇서버 명령어 등록 실패:', e.message);
        }
    }
    console.log(`[봇서버] ${client.guilds.cache.size}개 서버 확인 · 봇 주인 ${ownerIds.size}명`);
}

module.exports = { init, handleInteraction, command };
