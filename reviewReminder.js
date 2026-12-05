// ==================== 후기 미작성 알림 ====================
// 지급완료 후 일정 시간(기본 20분) 안에 구매자가 후기 채널에 직접 후기를 안 쓰면
//  1) "후기 미작성" 역할을 주고
//  2) DM 으로 후기 채널에 직접 후기를 써달라고 안내해요.
// 구매자가 후기 채널에 글을 쓰면 역할은 자동으로 빠져요.
// 확인할 목록은 data.json 에 저장되므로 Railway 재배포 후에도 그대로 이어져요.

const store = require('./store');

// ---------- 설정 ----------
const REVIEW_CHANNEL_ID = '1457384179535712473';   // 후기 채널 (사람이 직접 쓰는 곳)
const NO_REVIEW_ROLE_ID = '1550129139086794852';   // 후기 안 쓴 사람에게 주는 역할
const WAIT_MS = 20 * 60 * 1000;                    // 지급완료 후 이 시간 안에 후기가 없으면 알림 (20분)
const CHECK_EVERY_MS = 60 * 1000;                  // 1분마다 확인
const SHOP_NAME = 'SODDU SHOP';
const COLOR = 0xA9D8FF;
const FLAG_V2 = 1 << 15;
const META_CHECKS = 'reviewChecks';  // 확인 대기 목록
const META_WROTE = 'reviewWrote';    // 유저별 마지막 후기 작성 시간

let client = null;

const getMap = (k) => {
    const v = store.getMeta(k);
    return v && typeof v === 'object' ? v : {};
};

// 지급완료 때 호출
function schedule({ guildId, buyerId, purchaseId, summary }) {
    if (!buyerId || !guildId) return;
    const checks = getMap(META_CHECKS);
    checks[purchaseId || `${buyerId}-${Date.now()}`] = { guildId, buyerId, summary: summary || '', ts: Date.now(), due: Date.now() + WAIT_MS };
    store.setMeta(META_CHECKS, checks);
}

// 후기 채널에 글을 썼는지 (봇이 본 기록 + 채널 최근 100개 메시지)
async function wroteSince(guild, userId, since) {
    const wrote = getMap(META_WROTE);
    if ((wrote[userId] || 0) >= since) return true;
    const ch = guild.channels.cache.get(REVIEW_CHANNEL_ID) || await guild.channels.fetch(REVIEW_CHANNEL_ID).catch(() => null);
    if (!ch) return true; // 채널을 못 찾으면 괜히 역할 주지 않기
    const msgs = await ch.messages.fetch({ limit: 100 }).catch(() => null);
    return !!(msgs && msgs.some((m) => m.author.id === userId && m.createdTimestamp >= since));
}

function dmPayload(guild, r) {
    const url = `https://discord.com/channels/${guild.id}/${REVIEW_CHANNEL_ID}`;
    return {
        flags: FLAG_V2,
        components: [{
            type: 17,
            accent_color: COLOR,
            components: [
                { type: 10, content: `### 구매 후기를 남겨주세요\n${SHOP_NAME}에서 구매해 주셔서 감사합니다.${r.summary ? ` (${r.summary})` : ''}\n아직 후기가 작성되지 않았어요. 후기 채널에 **직접** 후기를 남겨주세요.\n-# 후기를 작성하면 후기 미작성 역할은 자동으로 사라져요.` },
                { type: 14, divider: true, spacing: 1 },
                { type: 1, components: [{ type: 2, style: 5, label: '후기 쓰러 가기', url }] }
            ]
        }]
    };
}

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
            if (await wroteSince(guild, r.buyerId, r.ts)) continue;
            const member = await guild.members.fetch(r.buyerId).catch(() => null);
            if (!member) continue;
            if (!member.roles.cache.has(NO_REVIEW_ROLE_ID)) await member.roles.add(NO_REVIEW_ROLE_ID).catch((e) => console.error('[후기 알림] 역할 지급 실패:', e.message));
            await member.send(dmPayload(guild, r)).catch(() => console.log(`[후기 알림] ${member.user.username} DM 막힘 (역할만 지급)`));
            console.log(`[후기 알림] ${member.user.username} 후기 미작성 → 역할 지급 + DM`);
        } catch (e) {
            console.error('[후기 알림] 오류:', e.message);
        }
    }
    if (changed) store.setMeta(META_CHECKS, checks);
}

// 후기 채널에 사람이 글을 쓰면: 작성 시간 기록 + 후기 미작성 역할 제거
async function onMessage(message) {
    if (!message.guild || message.author.bot || message.channel.id !== REVIEW_CHANNEL_ID) return;
    const wrote = getMap(META_WROTE);
    wrote[message.author.id] = Date.now();
    store.setMeta(META_WROTE, wrote);
    const member = message.member || await message.guild.members.fetch(message.author.id).catch(() => null);
    if (member && member.roles.cache.has(NO_REVIEW_ROLE_ID)) {
        await member.roles.remove(NO_REVIEW_ROLE_ID).catch((e) => console.error('[후기 알림] 역할 제거 실패:', e.message));
        console.log(`[후기 알림] ${message.author.username} 후기 작성 → 역할 제거`);
    }
}

function init(c) {
    client = c;
    client.on('messageCreate', (m) => onMessage(m).catch(() => {}));
    checkDue().catch(() => {});
    setInterval(() => checkDue().catch((e) => console.error('[후기 알림] 오류:', e.message)), CHECK_EVERY_MS);
}

module.exports = { init, schedule, dmPayload, checkDue, REVIEW_CHANNEL_ID };
