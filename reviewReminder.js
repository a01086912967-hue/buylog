// ==================== 후기 미작성 관리 ====================
// 지급완료 후 일정 시간(기본 20분) 안에 구매자가 후기 채널에 직접 후기를 안 쓰면
//  1) "후기 미작성" 역할을 주고
//  2) DM + "후기-미작성" 채널에서 멘션으로 안내해요.
// 후기 확인 기준은 "티켓이 열린 시간"부터예요.
//  → 지급완료(/지급완료) 전에 미리 후기를 쓴 사람도 후기 쓴 걸로 인정돼요.
//  → 구매로그를 늦게(하루 뒤 등) 띄워도 그 티켓 안에서 쓴 후기는 인정돼요.
// 구매자가 후기 채널에 글을 쓰면 역할은 자동으로 빠져요.
// "후기 미작성" 역할이 있는 사람은 서버 규칙 / 후기 / 서버소식 / 후기-미작성 채널만 보여요.
//  → 서버 회원 역할이 있으면 다 보이기 때문에, 미작성인 동안 서버 회원 역할을 빼두고 후기 쓰면 돌려줘요.
//
// 명령어 (관리자)
//  /후기관리 점검   - 이미 후기를 썼는데 역할을 받은 사람 찾아서 역할 빼기
//  /후기관리 멘션   - 후기-미작성 채널에서 역할 전체 멘션
//  /후기관리 잠금적용 - 채널 숨김 권한 다시 적용 (채널을 새로 만들었거나 꼬였을 때)
//  /후기관리 설정   - 규칙 / 서버소식 채널 지정 (안 하면 이름에 "규칙", "서버소식" 들어간 채널 자동 사용)
//  /후기관리 상태   - 현재 설정 / 역할 인원 보기

const { SlashCommandBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');
const store = require('./store');

// ---------- 설정 ----------
const REVIEW_CHANNEL_ID = '1457384179535712473';   // 후기 채널 (사람이 직접 쓰는 곳)
const NO_REVIEW_ROLE_ID = '1550129139086794852';   // 후기 안 쓴 사람에게 주는 역할
// 후기 미작성인 동안 잠깐 빼둘 역할 (이 역할이 있으면 채널이 다 보여서) - 후기 쓰면 다시 돌려줘요
const TAKE_ROLE_IDS = ['1456735270119411734'];     // 서버 회원 (인증 역할)
const WAIT_MS = 20 * 60 * 1000;                    // 지급완료 후 이 시간 안에 후기가 없으면 알림 (20분)
const CHECK_EVERY_MS = 60 * 1000;                  // 1분마다 확인
const FALLBACK_LOOKBACK_MS = 48 * 60 * 60 * 1000;  // 티켓 연 시간을 모를 때: 구매로그 48시간 전부터 쓴 후기 인정
const MAX_TICKET_AGE_MS = 14 * 24 * 60 * 60 * 1000; // 이보다 오래된 채널에서 /지급완료 하면 티켓 채널이 아니라고 보고 위 기준 사용
const HISTORY_SCAN_LIMIT = 10000;                  // 시작할 때 후기 채널에서 읽어올 최대 메시지 수
const REMINDER_CHANNEL_NAME = '후기-미작성';
const SHOP_NAME = 'SODDU SHOP';
const COLOR = 0xA9D8FF;
const FLAG_V2 = 1 << 15;
const FLAG_EPHEMERAL = 1 << 6;
const META_CHECKS = 'reviewChecks';  // 확인 대기 목록
const META_WROTE = 'reviewWrote';    // 유저별 마지막 후기 작성 시간 (예전 데이터 호환용)
const META_TAKEN = 'reviewTaken';    // userId -> 빼둔 역할 ID 목록 (돌려주기용)
const META_CFG = 'reviewCfg';        // { rulesChannelId, noticeChannelId, reminderChannelId, retroDone }

let client = null;
let opts = { isAdmin: (m) => !!m && m.permissions.has(PermissionFlagsBits.Administrator) };

// 후기 채널 작성 기록 (userId -> [작성 시간...])  시작할 때 채널 기록을 읽어서 채워요
const reviewTimes = new Map();
let historyReady = false;

const getMap = (k) => {
    const v = store.getMeta(k);
    return v && typeof v === 'object' ? v : {};
};
const getCfg = () => getMap(META_CFG);
const setCfg = (patch) => store.setMeta(META_CFG, { ...getCfg(), ...patch });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function addReviewTime(userId, ts) {
    const arr = reviewTimes.get(userId) || [];
    arr.push(ts);
    reviewTimes.set(userId, arr);
}

// ---------- 후기 채널 기록 읽기 ----------
async function loadHistory(guild) {
    const ch = await fetchChannel(guild, REVIEW_CHANNEL_ID);
    if (!ch || !ch.messages) { historyReady = true; return; }
    let before;
    let n = 0;
    while (n < HISTORY_SCAN_LIMIT) {
        const batch = await ch.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
        if (!batch || batch.size === 0) break;
        for (const m of batch.values()) if (!m.author.bot) addReviewTime(m.author.id, m.createdTimestamp);
        n += batch.size;
        before = batch.last().id;
        if (batch.size < 100) break;
    }
    historyReady = true;
    console.log(`[후기] 후기 채널 기록 ${n}개 읽음 (작성자 ${reviewTimes.size}명)`);
}

// since 이후에 후기 채널에 글을 썼는지
async function wroteSince(guild, userId, since) {
    const wrote = getMap(META_WROTE);
    if ((wrote[userId] || 0) >= since) return true;
    if ((reviewTimes.get(userId) || []).some((t) => t >= since)) return true;
    if (historyReady) return false;
    // 아직 기록을 다 못 읽었으면 최근 100개라도 직접 확인
    const ch = await fetchChannel(guild, REVIEW_CHANNEL_ID);
    if (!ch) return true; // 채널을 못 찾으면 괜히 역할 주지 않기
    const msgs = await ch.messages.fetch({ limit: 100 }).catch(() => null);
    return !!(msgs && msgs.some((m) => m.author.id === userId && m.createdTimestamp >= since));
}

// 구매 1건에 대해 "이 시간 이후 후기면 인정" 기준 시간
function sinceForPurchase(p) {
    if (!p) return null;
    if (p.ticketOpenTs) return p.ticketOpenTs;
    const chatTs = p.chat && Array.isArray(p.chat.messages) ? p.chat.messages.map((m) => m.ts).filter(Boolean) : [];
    if (chatTs.length) return Math.min(...chatTs) - 60 * 1000;
    // 티켓 정보가 없으면: 48시간 전 ~ 단, 바로 전 구매 이후부터
    const mine = store.purchasesOf(p.buyerId, 1000).list.filter((x) => x.ts < p.ts);
    const prevTs = mine.length ? Math.max(...mine.map((x) => x.ts)) : 0;
    return Math.max(p.ts - FALLBACK_LOOKBACK_MS, prevTs + 1);
}

async function fetchChannel(guild, id) {
    if (!id) return null;
    return guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(() => null);
}

// ---------- 지급완료 때 호출 ----------
// ticketOpenTs: 티켓 채널이 만들어진 시간 (이 시간 이후 후기는 전부 인정)
function schedule({ guildId, buyerId, purchaseId, summary, ticketOpenTs }) {
    if (!buyerId || !guildId) return;
    const now = Date.now();
    let since = Number(ticketOpenTs) || 0;
    if (!since || since > now || now - since > MAX_TICKET_AGE_MS) {
        since = 0; // 티켓 채널이 아닌 곳에서 쓴 것 같으면 기본 기준 사용
    }
    if (since && purchaseId) store.setPurchaseExtra(purchaseId, { ticketOpenTs: since });
    if (!since) {
        const p = purchaseId ? store.getPurchase(purchaseId) : null;
        since = p ? sinceForPurchase(p) : now - FALLBACK_LOOKBACK_MS;
    }
    const checks = getMap(META_CHECKS);
    checks[purchaseId || `${buyerId}-${now}`] = { guildId, buyerId, summary: summary || '', ts: now, since, due: now + WAIT_MS };
    store.setMeta(META_CHECKS, checks);
}

// ---------- 메시지 ----------
function reviewButton(guildId) {
    return { type: 1, components: [{ type: 2, style: 5, label: '후기 쓰러 가기', url: `https://discord.com/channels/${guildId}/${REVIEW_CHANNEL_ID}` }] };
}

function dmPayload(guild, r) {
    return {
        flags: FLAG_V2,
        components: [{
            type: 17,
            accent_color: COLOR,
            components: [
                { type: 10, content: `### 구매 후기를 남겨주세요\n${SHOP_NAME}에서 구매해 주셔서 감사합니다.${r.summary ? ` (${r.summary})` : ''}\n아직 후기가 작성되지 않았어요. 후기 채널에 **직접** 후기를 남겨주세요.\n-# 후기를 작성하면 후기 미작성 역할은 자동으로 사라지고, 서버 채널도 다시 보여요.` },
                { type: 14, divider: true, spacing: 1 },
                reviewButton(guild.id)
            ]
        }]
    };
}

function pingPayload(guild, mention, extra) {
    return {
        flags: FLAG_V2,
        allowedMentions: { parse: [], roles: mention.role ? [NO_REVIEW_ROLE_ID] : [], users: mention.user ? [mention.user] : [] },
        components: [{
            type: 17,
            accent_color: COLOR,
            components: [
                { type: 10, content: `${mention.role ? `<@&${NO_REVIEW_ROLE_ID}>` : `<@${mention.user}>`}\n### 후기 작성해 주세요.\n아직 구매 후기가 작성되지 않았어요. <#${REVIEW_CHANNEL_ID}> 에 **직접** 후기를 남겨주세요.${extra ? `\n${extra}` : ''}\n-# 후기를 작성하면 역할이 자동으로 사라지고, 서버 채널이 다시 보여요.` },
                { type: 14, divider: true, spacing: 1 },
                reviewButton(guild.id)
            ]
        }]
    };
}

// ---------- 서버 회원 역할 잠깐 빼기 / 돌려주기 ----------
// 후기 미작성 역할이 있는 동안 서버 회원 역할을 빼둬요 (인증을 다시 해서 받아도 또 빼요)
async function stripRoles(member) {
    if (!member || !member.roles.cache.has(NO_REVIEW_ROLE_ID)) return;
    const has = TAKE_ROLE_IDS.filter((id) => member.roles.cache.has(id));
    if (!has.length) return;
    const taken = getMap(META_TAKEN);
    taken[member.id] = [...new Set([...(taken[member.id] || []), ...has])];
    store.setMeta(META_TAKEN, taken);
    await member.roles.remove(has, '후기 미작성 - 채널 숨김 (후기 쓰면 돌려줌)').catch((e) => console.error('[후기] 회원 역할 빼기 실패:', e.message));
}

// 후기 미작성 역할이 없어졌으면 빼둔 역할 돌려주기
async function restoreRoles(member) {
    if (!member || member.roles.cache.has(NO_REVIEW_ROLE_ID)) return;
    const taken = getMap(META_TAKEN);
    const ids = (taken[member.id] || []).filter((id) => member.guild.roles.cache.has(id) && !member.roles.cache.has(id));
    if (taken[member.id]) { delete taken[member.id]; store.setMeta(META_TAKEN, taken); }
    if (ids.length) {
        await member.roles.add(ids, '후기 작성 - 역할 돌려줌').catch((e) => console.error('[후기] 회원 역할 돌려주기 실패:', e.message));
        console.log(`[후기] ${member.user.username} 회원 역할 돌려줌`);
    }
}

// 역할이 바뀔 때마다: 미작성 역할 생기면 회원 역할 빼고, 없어지면 돌려주기 (관리자가 직접 줘도/빼도 동작)
async function onMemberUpdate(oldM, newM) {
    if (!newM.guild.roles.cache.has(NO_REVIEW_ROLE_ID)) return;
    const hasNow = newM.roles.cache.has(NO_REVIEW_ROLE_ID);
    if (hasNow) {
        if (TAKE_ROLE_IDS.some((id) => newM.roles.cache.has(id))) await stripRoles(newM);
        if (oldM && !oldM.partial && !oldM.roles.cache.has(NO_REVIEW_ROLE_ID)) await pingOne(newM.guild, newM.id).catch(() => {});
    } else if (getMap(META_TAKEN)[newM.id]) {
        await restoreRoles(newM);
    }
}

// ---------- 후기-미작성 채널 ----------
async function ensureReminderChannel(guild) {
    const cfg = getCfg();
    let ch = await fetchChannel(guild, cfg.reminderChannelId);
    if (ch) return { ch, created: false };
    ch = guild.channels.cache.find((c) => c.type === ChannelType.GuildText && c.name === REMINDER_CHANNEL_NAME) || null;
    let created = false;
    if (!ch) {
        const P = PermissionFlagsBits;
        ch = await guild.channels.create({
            name: REMINDER_CHANNEL_NAME,
            type: ChannelType.GuildText,
            topic: '후기를 아직 안 쓴 분들만 보이는 채널이에요. 후기를 쓰면 자동으로 사라져요.',
            position: 0,
            permissionOverwrites: [
                { id: guild.roles.everyone.id, deny: [P.ViewChannel] },
                { id: NO_REVIEW_ROLE_ID, allow: [P.ViewChannel, P.ReadMessageHistory], deny: [P.SendMessages, P.AddReactions, P.CreatePublicThreads, P.CreatePrivateThreads] },
                { id: client.user.id, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.ManageChannels, P.MentionEveryone, P.EmbedLinks] }
            ],
            reason: '후기 미작성 안내 채널'
        }).catch((e) => { console.error('[후기] 후기-미작성 채널 생성 실패:', e.message); return null; });
        if (!ch) return { ch: null, created: false };
        created = true;
        console.log('[후기] 후기-미작성 채널 생성');
    }
    setCfg({ reminderChannelId: ch.id });
    return { ch, created };
}

async function pingAll(guild) {
    const { ch } = await ensureReminderChannel(guild);
    if (!ch) return false;
    await guild.members.fetch().catch(() => null);
    const role = guild.roles.cache.get(NO_REVIEW_ROLE_ID);
    const n = role ? role.members.size : 0;
    if (!n) return 0;
    await ch.send(pingPayload(guild, { role: true }, `-# 현재 후기 미작성 ${n}명`));
    return n;
}

async function pingOne(guild, userId) {
    const { ch } = await ensureReminderChannel(guild);
    if (ch) await ch.send(pingPayload(guild, { user: userId })).catch((e) => console.error('[후기] 멘션 실패:', e.message));
}

// ---------- 채널 숨김 (규칙 / 후기 / 공지 / 후기-미작성만 보이게) ----------
// 이름에 이 단어가 들어간 채널/카테고리는 절대 보이게 안 해요 (판매자·관리자 채널)
const NEVER_SHOW_WORDS = ['관리', '셀러', '판매자', '스태프', '운영', 'staff', 'admin', 'seller'];
const clean = (s) => String(s || '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
function isPrivateLike(ch) {
    const names = [ch.name, ch.parent && ch.parent.name].map(clean);
    return NEVER_SHOW_WORDS.some((w) => names.some((n) => n.includes(clean(w))));
}
function findByName(guild, word) {
    const w = clean(word);
    return guild.channels.cache
        .filter((c) => (c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement) && clean(c.name).includes(w) && !isPrivateLike(c))
        .sort((a, b) => a.position - b.position)
        .first() || null;
}

function allowedChannels(guild) {
    const cfg = getCfg();
    const rules = (cfg.rulesChannelId && guild.channels.cache.get(cfg.rulesChannelId)) || guild.rulesChannel || findByName(guild, '규칙');
    const notice = (cfg.noticeChannelId && guild.channels.cache.get(cfg.noticeChannelId)) || findByName(guild, '서버소식');
    return {
        rules, notice,
        ids: new Set([REVIEW_CHANNEL_ID, cfg.reminderChannelId, rules && rules.id, notice && notice.id].filter(Boolean))
    };
}

// 채널 1개에 권한 적용 (바꿀 게 있을 때만 수정)
async function applyLockTo(channel, allowedIds) {
    if (!channel || channel.isThread() || !channel.permissionOverwrites) return false;
    const ow = channel.permissionOverwrites.cache.get(NO_REVIEW_ROLE_ID);
    const V = PermissionFlagsBits.ViewChannel;
    // 판매자·관리자 채널은 설정과 상관없이 무조건 숨김
    const allowed = allowedIds.has(channel.id) && (channel.id === REVIEW_CHANNEL_ID || channel.id === getCfg().reminderChannelId || !isPrivateLike(channel));
    // 보이게 할 채널이 카테고리 안에 있으면 카테고리는 보여야 해요
    const isParentOfAllowed = channel.type === ChannelType.GuildCategory &&
        !isPrivateLike(channel) && channel.guild.channels.cache.some((c) => c.parentId === channel.id && allowedIds.has(c.id));
    if (allowed || isParentOfAllowed) {
        const patch = { ViewChannel: true, ReadMessageHistory: true };
        if (channel.id === REVIEW_CHANNEL_ID) Object.assign(patch, { SendMessages: true, AttachFiles: true });
        if (channel.id === getCfg().reminderChannelId) Object.assign(patch, { SendMessages: false });
        if (ow && ow.allow.has(V) && !(channel.id === REVIEW_CHANNEL_ID && !ow.allow.has(PermissionFlagsBits.SendMessages))) return false;
        await channel.permissionOverwrites.edit(NO_REVIEW_ROLE_ID, patch, { reason: '후기 미작성 - 보이는 채널' });
        return true;
    }
    if (ow && ow.deny.has(V) && ow.allow.bitfield === 0n) return false;
    // 예전에 잘못 보이게 했던 채널이면 허용했던 것도 같이 지워요
    await channel.permissionOverwrites.edit(NO_REVIEW_ROLE_ID, { ViewChannel: false, ReadMessageHistory: null, SendMessages: null, AttachFiles: null }, { reason: '후기 미작성 - 채널 숨김' });
    return true;
}

async function applyLock(guild) {
    await ensureReminderChannel(guild);
    await guild.channels.fetch().catch(() => null);
    const { ids, rules, notice } = allowedChannels(guild);
    let changed = 0, failed = 0;
    for (const ch of guild.channels.cache.values()) {
        try {
            if (await applyLockTo(ch, ids)) { changed++; await sleep(300); }
        } catch (e) {
            failed++;
            console.error(`[후기] #${ch.name} 권한 적용 실패:`, e.message);
        }
    }
    console.log(`[후기] 채널 숨김 적용: ${changed}개 수정, ${failed}개 실패 (규칙: ${rules ? '#' + rules.name : '없음'}, 서버소식: ${notice ? '#' + notice.name : '없음'})`);
    return { changed, failed, rules, notice };
}

// ---------- 이미 후기 썼는데 역할 받은 사람 찾기 ----------
async function retroCheck(guild) {
    await guild.members.fetch().catch(() => null);
    const role = guild.roles.cache.get(NO_REVIEW_ROLE_ID);
    const result = { fixed: [], still: [], noRecord: [] };
    if (!role) return result;
    for (const member of role.members.values()) {
        const mine = store.purchasesOf(member.id, 1000).list.filter((p) => !p.guildId || p.guildId === guild.id);
        const last = mine[0]; // 최신 구매
        if (!last) { result.noRecord.push(member); await stripRoles(member); continue; }
        const since = sinceForPurchase(last);
        if (await wroteSince(guild, member.id, since)) {
            await member.roles.remove(NO_REVIEW_ROLE_ID, '이미 후기 작성함 (점검)').catch((e) => console.error('[후기] 역할 제거 실패:', e.message));
            await restoreRoles(member);
            result.fixed.push(member);
        } else {
            result.still.push(member);
            await stripRoles(member);
        }
    }
    // 대기 중인 확인 목록도 이미 후기를 썼으면 정리
    console.log(`[후기] 점검: 역할 제거 ${result.fixed.length}명 / 여전히 미작성 ${result.still.length}명 / 구매기록 없음 ${result.noRecord.length}명`);
    return result;
}

// ---------- 20분 지난 것 확인 ----------
async function checkDue() {
    const checks = getMap(META_CHECKS);
    const now = Date.now();
    let changed = false;
    for (const [id, r] of Object.entries(checks)) {
        if (r.due > now) continue;
        delete checks[id];
        changed = true;
        const guild = client.guilds.cache.get(r.guildId);
        if (!guild) continue;
        try {
            const since = r.since || (r.ts - FALLBACK_LOOKBACK_MS); // 예전 예약은 since 가 없어서 48시간 전부터
            if (await wroteSince(guild, r.buyerId, since)) continue;
            const member = await guild.members.fetch(r.buyerId).catch(() => null);
            if (!member) continue;
            const already = member.roles.cache.has(NO_REVIEW_ROLE_ID);
            if (!already) await member.roles.add(NO_REVIEW_ROLE_ID, '후기 미작성').catch((e) => console.error('[후기 알림] 역할 지급 실패:', e.message));
            await member.send(dmPayload(guild, r)).catch(() => console.log(`[후기 알림] ${member.user.username} DM 막힘`));
            // 회원 역할 빼기 + 새로 생긴 미작성자 멘션은 역할 변경 감지(onMemberUpdate)에서 처리해요
            console.log(`[후기 알림] ${member.user.username} 후기 미작성 → 역할 지급 + DM + 멘션`);
        } catch (e) {
            console.error('[후기 알림] 오류:', e.message);
        }
    }
    if (changed) store.setMeta(META_CHECKS, checks);
}

// 후기 채널에 사람이 글을 쓰면: 작성 시간 기록 + 후기 미작성 역할 제거
const isReviewChannel = (ch) => !!ch && (ch.id === REVIEW_CHANNEL_ID || ch.parentId === REVIEW_CHANNEL_ID); // 후기 채널 + 그 안의 스레드/포럼 글

async function onMessage(message) {
    if (!message.guild || message.author.bot || !isReviewChannel(message.channel)) return;
    addReviewTime(message.author.id, message.createdTimestamp);
    const wrote = getMap(META_WROTE);
    wrote[message.author.id] = Date.now();
    store.setMeta(META_WROTE, wrote);
    // 역할 정보가 오래됐을 수 있어서 서버에서 새로 받아와요
    const member = await message.guild.members.fetch({ user: message.author.id, force: true }).catch(() => message.member || null);
    if (member && member.roles.cache.has(NO_REVIEW_ROLE_ID)) {
        await member.roles.remove(NO_REVIEW_ROLE_ID, '후기 작성').catch((e) => console.error('[후기 알림] 역할 제거 실패 (봇 역할이 후기 미작성 역할보다 위에 있는지 확인):', e.message));
        console.log(`[후기 알림] ${message.author.username} 후기 작성 → 역할 제거`);
    }
    if (member) await restoreRoles(member);
}

// 새 채널이 생기면 후기 미작성 역할에게 숨기기
async function onChannelCreate(channel) {
    if (!channel.guild || channel.isThread()) return;
    if (!channel.guild.roles.cache.has(NO_REVIEW_ROLE_ID)) return;
    await sleep(1500); // 티켓툴 등이 권한을 먼저 설정하도록 잠깐 기다림
    const { ids } = allowedChannels(channel.guild);
    await applyLockTo(channel, ids).catch((e) => console.error(`[후기] 새 채널 #${channel.name} 숨김 실패:`, e.message));
}

// ---------- 슬래시 명령어 ----------
function commands() {
    return [
        new SlashCommandBuilder()
            .setName('후기관리')
            .setDescription('후기 미작성 역할 / 채널 관리')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addSubcommand((s) => s.setName('점검').setDescription('이미 후기를 썼는데 후기 미작성 역할을 받은 사람을 찾아 역할을 빼요'))
            .addSubcommand((s) => s.setName('멘션').setDescription('후기-미작성 채널에서 후기 미작성 역할 전체 멘션'))
            .addSubcommand((s) => s.setName('잠금적용').setDescription('후기 미작성 역할에게 규칙/후기/서버소식 채널만 보이게 권한을 다시 적용'))
            .addSubcommand((s) => s.setName('상태').setDescription('현재 설정과 후기 미작성 인원 보기'))
            .addSubcommand((s) => s.setName('설정').setDescription('규칙 / 서버소식 채널 지정 (안 하면 이름으로 자동 찾기)')
                .addChannelOption((o) => o.setName('규칙채널').setDescription('서버 규칙 채널').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(false))
                .addChannelOption((o) => o.setName('서버소식채널').setDescription('서버소식 채널').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(false)))
    ];
}

const names = (list, max = 30) => list.length
    ? list.slice(0, max).map((m) => `<@${m.id}>`).join(' ') + (list.length > max ? ` 외 ${list.length - max}명` : '')
    : '없음';

function v2(text) {
    return { flags: FLAG_V2 | FLAG_EPHEMERAL, allowedMentions: { parse: [] }, components: [{ type: 17, accent_color: COLOR, components: [{ type: 10, content: text }] }] };
}

async function handleInteraction(interaction) {
    if (!interaction.isChatInputCommand() || interaction.commandName !== '후기관리') return false;
    if (!interaction.guild || !opts.isAdmin(interaction.member)) {
        await interaction.reply({ content: '관리자만 사용할 수 있어요.', flags: FLAG_EPHEMERAL }).catch(() => {});
        return true;
    }
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand();
    await interaction.deferReply({ flags: FLAG_EPHEMERAL });

    if (sub === '점검') {
        if (!historyReady) await loadHistory(guild);
        const r = await retroCheck(guild);
        await interaction.editReply(v2(
            `### 후기 점검 결과\n` +
            `**이미 후기를 써서 역할 제거 (${r.fixed.length}명)**\n${names(r.fixed)}\n\n` +
            `**여전히 미작성 (${r.still.length}명)**\n${names(r.still)}\n\n` +
            `**구매 기록이 없어 판단 못 함 (${r.noRecord.length}명)**\n${names(r.noRecord)}\n` +
            `-# 기준: 마지막 구매의 티켓이 열린 시간 이후 후기 채널에 쓴 글 (티켓 정보가 없으면 구매로그 48시간 전부터)`
        ));
        return true;
    }
    if (sub === '멘션') {
        const n = await pingAll(guild);
        await interaction.editReply(v2(n === false ? '후기-미작성 채널을 만들 수 없어요. 봇에 채널 관리 권한이 있는지 확인해 주세요.' : n ? `후기 미작성 ${n}명에게 멘션했어요.` : '후기 미작성 역할을 가진 사람이 없어요.'));
        return true;
    }
    if (sub === '잠금적용') {
        const r = await applyLock(guild);
        await interaction.editReply(v2(
            `### 채널 숨김 적용 완료\n수정한 채널 ${r.changed}개${r.failed ? ` / 실패 ${r.failed}개 (봇 역할 위치·권한 확인)` : ''}\n` +
            `보이는 채널: <#${REVIEW_CHANNEL_ID}> · ${r.rules ? `<#${r.rules.id}>` : '규칙 채널 못 찾음'} · ${r.notice ? `<#${r.notice.id}>` : '서버소식 채널 못 찾음'} · ${getCfg().reminderChannelId ? `<#${getCfg().reminderChannelId}>` : ''}`
        ));
        return true;
    }
    if (sub === '설정') {
        const rules = interaction.options.getChannel('규칙채널');
        const notice = interaction.options.getChannel('서버소식채널');
        const patch = {};
        if (rules) patch.rulesChannelId = rules.id;
        if (notice) patch.noticeChannelId = notice.id;
        setCfg(patch);
        const r = await applyLock(guild);
        await interaction.editReply(v2(`설정을 저장하고 권한을 다시 적용했어요.\n규칙: ${r.rules ? `<#${r.rules.id}>` : '없음'} · 서버소식: ${r.notice ? `<#${r.notice.id}>` : '없음'}`));
        return true;
    }
    if (sub === '상태') {
        await guild.members.fetch().catch(() => null);
        const role = guild.roles.cache.get(NO_REVIEW_ROLE_ID);
        const { rules, notice } = allowedChannels(guild);
        const waiting = Object.values(getMap(META_CHECKS)).filter((r) => r.guildId === guild.id).length;
        await interaction.editReply(v2(
            `### 후기 관리 상태\n` +
            `후기 미작성: **${role ? role.members.size : 0}명**\n확인 대기 중(20분 안 지남): **${waiting}건**\n` +
            `보이는 채널: <#${REVIEW_CHANNEL_ID}> · ${rules ? `<#${rules.id}>` : '규칙 없음'} · ${notice ? `<#${notice.id}>` : '서버소식 없음'} · ${getCfg().reminderChannelId ? `<#${getCfg().reminderChannelId}>` : '후기-미작성 채널 없음'}`
        ));
        return true;
    }
    return true;
}

// ---------- 시작 ----------
async function startGuild(guild) {
    if (!guild.roles.cache.has(NO_REVIEW_ROLE_ID)) return; // 이 역할이 있는 서버(SODDU SHOP)에서만
    const { created } = await ensureReminderChannel(guild);
    await applyLock(guild).catch((e) => console.error('[후기] 권한 적용 오류:', e.message));
    await loadHistory(guild);
    // 처음 한 번: 이미 후기 썼는데 역할 받은 사람 자동 정리
    if (!getCfg().retroDone) {
        await retroCheck(guild).catch((e) => console.error('[후기] 점검 오류:', e.message));
        setCfg({ retroDone: true });
    }
    // 지금 후기 미작성 역할이 있는 사람은 회원 역할 빼두기 / 역할 없는데 빼둔 게 남은 사람은 돌려주기
    await guild.members.fetch().catch(() => null);
    for (const m of guild.members.cache.values()) {
        if (m.roles.cache.has(NO_REVIEW_ROLE_ID)) await stripRoles(m);
        else if (getMap(META_TAKEN)[m.id]) await restoreRoles(m);
    }
    // 채널을 새로 만들었으면 남은 미작성자 전체 멘션
    if (created) await pingAll(guild).catch((e) => console.error('[후기] 전체 멘션 실패:', e.message));
}

function init(c, o = {}) {
    client = c;
    opts = { ...opts, ...o };
    client.on('messageCreate', (m) => onMessage(m).catch(() => {}));
    client.on('channelCreate', (ch) => onChannelCreate(ch).catch(() => {}));
    client.on('guildMemberUpdate', (o, n) => onMemberUpdate(o, n).catch((e) => console.error('[후기] 역할 변경 처리 오류:', e.message)));
    (async () => {
        for (const guild of client.guilds.cache.values()) {
            await startGuild(guild).catch((e) => console.error('[후기] 시작 오류:', e.message));
        }
        historyReady = true;
        await checkDue();
    })().catch(() => {});
    setInterval(() => checkDue().catch((e) => console.error('[후기 알림] 오류:', e.message)), CHECK_EVERY_MS);
}

module.exports = { init, schedule, dmPayload, checkDue, commands, handleInteraction, REVIEW_CHANNEL_ID, NO_REVIEW_ROLE_ID };
