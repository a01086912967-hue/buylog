const {
    Client,
    GatewayIntentBits,
    EmbedBuilder,
    SlashCommandBuilder,
    PermissionFlagsBits,
    REST,
    Routes,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    TextDisplayBuilder,
    SeparatorBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    ChannelType,
    AttachmentBuilder
} = require('discord.js');
const {
    renderPurchaseCard,
    renderCalcCard,
    buildSummary,
    lookupRobloxUser,
    fetchRobloxAvatar,
    fetchBuffer
} = require('./purchaseCard');
const calcCommand = require('./calcCommand');
const deposit = require('./deposit');

// TOKEN 또는 DISCORD_TOKEN 환경변수 모두 인식
const store = require('./store');
const tickets = require('./tickets');
const community = require('./community');
const web = require('./web');
const weekly = require('./weekly');
const tickettool = require('./tickettool');
const purchaseEdit = require('./purchaseEdit');
const reviewReminder = require('./reviewReminder');
const dmSend = require('./dmSend');
const guildTracker = require('./guildTracker');
const ownerTools = require('./ownerTools');
const applyPanel = require('./applyPanel'); // /진행자패널 (진행자 모집 패널)
const seller = require('./seller'); // 진행자 신청 센터 (예전 셀러 봇)
const transcript = require('./transcript'); // /기록채널 (티켓 대화 기록 이미지)
const chatPhotos = require('./chatPhotos'); // 구매로그 대화 사진·영상 영구 저장
const christmasSock = require('./christmasSock'); // /양말설정 (크리스마스 양말 걸기)
const newyearBag = require('./newyearBag'); // /새해설정 (새해 복주머니 열기)
const { renderProfileCard, renderStatsCard, renderRankCard, renderHistoryCard, renderSellerCard, ymd } = require('./infoCards');
const { SERVER_ROLES, resolveGrade } = require('./roles');

const BOT_TOKEN = (process.env.TOKEN || process.env.DISCORD_TOKEN || '').trim();

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildInvites,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.MessageContent
    ]
});

// 처리 못 한 오류가 생겨도 봇이 꺼지지 않게 기록만 남기기
process.on('unhandledRejection', (e) => console.error('[오류] 처리 안 된 오류:', e));
process.on('uncaughtException', (e) => console.error('[오류] 예상 못한 오류:', e));
client.on('error', (e) => console.error('[디스코드] 오류:', e.message));
client.on('shardError', (e) => console.error('[디스코드] 연결 오류:', e.message));
client.rest.on('rateLimited', (info) => console.log(`[디스코드] 요청 제한: ${info.route} (${info.timeToReset}ms 대기)`));

// 기본 설정
const LOG_CHANNEL_ID = '1457384858065047663';
// 구매로그 임베드 하단에 표시할 가게 이름 (비워두면 서버 이름을 대문자로 사용)
const SHOP_NAME_OVERRIDE = 'SODDU SHOP';
const ROLE_ID = '1457383788236505299';
const CALCULATOR_ROLE_ID = '1456747541348749342';
const IMAGE_URL = 'https://i.imgur.com/jokl6LQ.gif';
const LIGHT_PINK_COLOR = 0xFFB6C1;
const SKY_COLOR = 0xA9D8FF; // 구매로그 임베드 색 (하늘색)

// 관리자 명령어를 쓸 수 있는 역할 (오너/관리자) - 서버 관리자 권한이 있어도 허용
const ADMIN_ROLE_IDS = SERVER_ROLES.slice(0, 3).map((r) => r.id);
function isAdmin(member) {
    return !!member && (
        member.permissions.has(PermissionFlagsBits.Administrator) ||
        ADMIN_ROLE_IDS.some((id) => member.roles.cache.has(id))
    );
}

// 컴포넌트 V2 / 나만 보기 플래그 (discord.js 버전과 상관없이 숫자로 직접 사용)
const FLAG_V2 = 1 << 15;
const FLAG_EPHEMERAL = 1 << 6;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// 서버 아이콘 이미지 (계산기 카드용, 실패 시 null)
async function getGuildIconBuf(guild) {
    try {
        const url = guild && guild.iconURL({ extension: 'png', size: 128 });
        return url ? await fetchBuffer(url) : null;
    } catch (e) {
        return null;
    }
}

// ==================== 지급완료 처리 (공통) ====================
// /지급완료 명령어와 티켓툴 구매로그 패널의 [지급완료] 버튼이 같이 사용해요.
// 반환: { ok: true, purchaseId, warns: [] } 또는 { ok: false, error }
// 구매로그 카드 메시지 만들기 (/지급완료, 티켓 패널, /구매로그수정 이 같이 사용)
// roblox: lookupRobloxUser 결과 ({ status: 'ok', id } 이면 로블록스 아바타 사용)
async function buildLogMessage({ guild, buyer, seller, buyerMember = null, kind, item, count, price, roblox, skipRoblox, purchaseId }) {
    const warns = [];
    const summary = buildSummary(kind, item, count);
    let cardBuffer = null;

    try {
        let sellerMember = null;
        try {
            sellerMember = await guild.members.fetch(seller.id);
        } catch (e) {}

        const avatarOpts = { extension: 'png', size: 256 };
        const buyerAvatarUrl = (buyerMember || buyer).displayAvatarURL(avatarOpts);
        const sellerAvatarUrl = (sellerMember || seller).displayAvatarURL(avatarOpts);
        const guildIconUrl = guild.iconURL({ extension: 'png', size: 128 });

        const tryBuf = (url) => (url ? fetchBuffer(url).catch(() => null) : Promise.resolve(null));
        const [buyerAvatarBuf, sellerAvatarBuf, guildIconBuf] = await Promise.all([
            tryBuf(buyerAvatarUrl),
            tryBuf(sellerAvatarUrl),
            tryBuf(guildIconUrl)
        ]);

        let robloxAvatarBuf = null;
        if (roblox.status === 'ok') {
            robloxAvatarBuf = await fetchRobloxAvatar(roblox.id);
        }
        if (!robloxAvatarBuf) {
            robloxAvatarBuf = buyerAvatarBuf; // 로블록스 서버 문제 시 디스코드 프사로 대체
            if (!skipRoblox) warns.push('⚠️ 로블록스 아바타를 불러오지 못해 디스코드 프사로 대체했어요. (로블록스 서버 응답 문제일 수 있어요)');
        }

        cardBuffer = await renderPurchaseCard({
            kind,
            buyerName: buyer.username, // 서버 닉네임이 아닌 디스코드 아이디
            buyerAvatarBuf,
            robloxAvatarBuf,
            hideBadge: skipRoblox,
            item,
            count,
            price,
            sellerName: seller.username, // 서버 닉네임이 아닌 디스코드 아이디
            sellerAvatarBuf,
            guildName: guild.name,
            guildIconBuf
        });
    } catch (error) {
        console.error('구매 카드 이미지 생성 실패:', error);
    }

    const shopName = (SHOP_NAME_OVERRIDE || guild.name).toUpperCase();
    const guildIcon = guild.iconURL({ extension: 'png', size: 64 });
    const footer = () => {
        const text = purchaseId ? `구매 ID ${store.purchaseCode(purchaseId)} · ${shopName}` : shopName;
        return guildIcon ? { text, iconURL: guildIcon } : { text };
    };

    if (cardBuffer) {
        // 디스코드 아이디에 로블록스 프로필 링크 연결 (X 입력 시 링크 없이 아이디만)
        const titleName = roblox.status === 'ok'
            ? `[${buyer.username}](https://www.roblox.com/users/${roblox.id}/profile)`
            : buyer.username;

        const cardEmbed = new EmbedBuilder()
            .setColor(SKY_COLOR)
            .setDescription(`## ${titleName}님 ${summary} 구매 감사합니다 .ᐟ.ᐟ`.slice(0, 4000))
            .setImage('attachment://purchase.png')
            .setFooter(footer())
            .setTimestamp();

        return {
            warns,
            payload: {
                content: `${buyer}`,
                embeds: [cardEmbed],
                files: [new AttachmentBuilder(cardBuffer, { name: 'purchase.png' })]
            }
        };
    } else {
        // 이미지 생성 실패 시 기존 임베드로 대체
        const logEmbed = new EmbedBuilder()
            .setColor(LIGHT_PINK_COLOR)
            .setDescription(
                `${buyer}, ${item} (${count}) 구매 감사합니다.\n\n` +
                `사용된 금액 : ${price}\n\n` +
                `해당 관리 판매자: ${seller}`
            )
            .setImage(IMAGE_URL);
        if (purchaseId) logEmbed.setFooter({ text: `구매 ID ${store.purchaseCode(purchaseId)}` });

        warns.push('⚠️ 구매 카드 이미지 생성에 실패해 기존 임베드로 전송했어요. (폰트 파일/패키지 설치를 확인해 주세요)');
        return { warns, payload: { content: `${buyer}`, embeds: [logEmbed] } };
    }
}


// 구매로그 채널에서 이 구매의 카드 메시지 찾기
// - 새 구매로그: 저장해 둔 메시지 위치
// - 예전 구매로그: 구매 시간 근처에서 "구매 ID" 가 맞는 메시지 → 없으면 같은 시간대에 구매자를 멘션한 봇 메시지
// 찾으면 위치(+ 카드에 있던 로블록스 계정)를 저장해서 다음부터는 바로 찾아요.
const snowflakeAt = (ts) => String((BigInt(Math.max(0, ts - 1420070400000)) << 22n));
async function locatePurchaseLog(guild, p) {
    if (p.logChannelId && p.logMessageId) {
        const ch = guild.channels.cache.get(p.logChannelId) || await guild.channels.fetch(p.logChannelId).catch(() => null);
        const msg = ch && await ch.messages.fetch(p.logMessageId).catch(() => null);
        if (msg) return msg;
    }
    const ch = guild.channels.cache.get(LOG_CHANNEL_ID) || await guild.channels.fetch(LOG_CHANNEL_ID).catch(() => null);
    if (!ch) return null;
    const code = store.purchaseCode(p.id);
    const mine = (m) => m.author && m.author.id === client.user.id;
    const footerOf = (m) => (m.embeds[0] && m.embeds[0].footer && m.embeds[0].footer.text) || '';
    let found = null;
    // 구매 시간 앞뒤로 최대 300개 메시지 확인
    let around = snowflakeAt(p.ts);
    const seen = new Map();
    for (let i = 0; i < 3 && !found; i++) {
        const batch = await ch.messages.fetch(i === 0 ? { around, limit: 100 } : { before: around, limit: 100 }).catch(() => null);
        if (!batch || !batch.size) break;
        for (const m of batch.values()) seen.set(m.id, m);
        found = [...batch.values()].find((m) => mine(m) && (footerOf(m).match(/구매 ID (\d+)/) || [])[1] === code) || null;
        around = [...batch.keys()].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))[0];
    }
    if (!found) {
        // 구매 ID 가 없던 예전 카드: 구매 시간 ±10분 안에 구매자를 멘션한 봇 메시지 중 가장 가까운 것
        const near = [...seen.values()]
            .filter((m) => mine(m) && m.embeds.length && String(m.content || '').includes(p.buyerId) && Math.abs(m.createdTimestamp - p.ts) < 10 * 60 * 1000)
            .sort((a, b) => Math.abs(a.createdTimestamp - p.ts) - Math.abs(b.createdTimestamp - p.ts));
        found = near[0] || null;
    }
    if (!found) return null;
    const extra = { logChannelId: ch.id, logMessageId: found.id };
    const link = ((found.embeds[0] && found.embeds[0].description) || '').match(/roblox\.com\/users\/(\d+)/);
    if (link && !p.robloxUserId) extra.robloxUserId = link[1];
    store.setPurchaseExtra(p.id, extra);
    Object.assign(p, extra);
    console.log(`[구매로그 수정] 예전 구매로그 카드 찾음: ${code} → ${found.id}`);
    return found;
}

// 수정된 구매 기록으로 구매로그 채널의 카드 다시 그리기
// 반환: 'edited' (메시지 수정함) | 'nomsg' (카드를 찾지 못함)
async function rebuildPurchaseLog(guild, p) {
    const msg = await locatePurchaseLog(guild, p);
    if (!msg) return 'nomsg';
    const buyer = await client.users.fetch(p.buyerId);
    const seller = p.sellerId ? await client.users.fetch(p.sellerId).catch(() => buyer) : buyer;
    const rbx = String(p.roblox || '').trim();
    let roblox = { status: 'skip' };
    if (rbx && rbx.toLowerCase() !== 'x') {
        roblox = await lookupRobloxUser(rbx);
        if (roblox.status === 'ok') store.setPurchaseExtra(p.id, { robloxUserId: String(roblox.id) });
        else roblox = p.robloxUserId ? { status: 'ok', id: p.robloxUserId } : { status: 'skip' };
    } else if (!rbx && p.robloxUserId) {
        // 로블록스 아이디 기록이 없는 예전 구매로그: 카드에 있던 로블록스 계정 그대로 사용
        roblox = { status: 'ok', id: p.robloxUserId };
    }
    const built = await buildLogMessage({
        guild, buyer, seller, kind: p.kind, item: p.item, count: p.qty,
        price: p.price || `${(p.spent || 0).toLocaleString('ko-KR')}원`,
        roblox, skipRoblox: roblox.status !== 'ok', purchaseId: p.id
    });
    await msg.edit({ ...built.payload, attachments: [] });
    return 'edited';
}

// 구매로그 삭제 시 구매로그 채널 메시지도 지우기
async function deletePurchaseLogMessage(guild, p) {
    const msg = await locatePurchaseLog(guild, p);
    if (!msg) return false;
    await msg.delete().catch(() => {});
    return true;
}

// fallbackDiscord: true 면 로블록스 아이디를 못 찾았을 때 멈추지 않고 디스코드 프로필로 전송 (티켓툴 패널용)
async function completePurchase({ guild, channel, buyer, kind, item, count, price, robloxInput, seller, fallbackDiscord = false }) {
    const warns = [];
    robloxInput = tickettool.firstNick(robloxInput); // 두 개 적었으면 앞 아이디로

    // 1) 로블록스 아이디 확인 (/지급완료 는 없는 아이디면 아무것도 처리하지 않음)
    let skipRoblox = !robloxInput || robloxInput.toLowerCase() === 'x'; // X 입력 시 로블록스 없이 디스코드 프사만
    let roblox = skipRoblox ? { status: 'skip' } : await lookupRobloxUser(robloxInput);
    if (roblox.status === 'notfound') {
        if (!fallbackDiscord) {
            return { ok: false, error: `❌ 로블록스 아이디 \`${robloxInput}\` 을(를) 찾을 수 없어요. 철자를 확인하고 다시 입력해 주세요. (아무것도 처리되지 않았어요)` };
        }
        skipRoblox = true;
        roblox = { status: 'skip' };
        warns.push(`로블록스 아이디 \`${robloxInput}\` 을(를) 찾지 못해 디스코드 프로필로 전송했어요.`);
    }

    const logChannel = guild.channels.cache.get(LOG_CHANNEL_ID);
    if (!logChannel) return { ok: false, error: '로그 채널을 찾을 수 없습니다.' };

    // 2) 역할 부여 (기존 동작 그대로)
    let buyerMember = null;
    try {
        buyerMember = await guild.members.fetch(buyer.id);
        if (buyerMember && !buyerMember.roles.cache.has(ROLE_ID)) {
            await buyerMember.roles.add(ROLE_ID);
        }
    } catch (error) {
        console.error('역할 부여 중 오류 발생:', error);
    }

    // 3) 구매 정보 저장
    // 구매 정보 저장 ($정보 / $통계 / $랭킹에 사용)
    let purchaseId = null;
    try {
        const rec = store.recordPurchase({ buyerId: buyer.id, kind, qty: count, price, sellerId: seller.id, item, guildId: guild.id });
        purchaseId = rec.id;
        // 티켓 채널에서 실행했다면 그 안의 대화 내용을 구매 기록에 같이 저장 (웹 대시보드 구매 로그에서 볼 수 있어요)
        try {
            // 릴리웨이 티켓 + 티켓툴(TicketTool) 등 다른 봇이 만든 티켓 채널(이름에 ticket/티켓/closed 포함)도 저장
            const tk = store.findTicket(channel.id);
            const chName = String(channel.name || '');
            if (tk || /ticket|티켓|closed/i.test(chName) || tickettool.isTicketToolChannel(channel.id)) {
                const messages = await tickets.collectChat(channel);
                const num = tk ? tk.number : parseInt((chName.match(/\d+/) || [])[0], 10) || null;
                const saved = store.attachChat(rec.id, { channelName: chName, ticketNumber: num, messages });
                console.log(`[구매기록] ${store.purchaseCode(rec.id)} 대화 ${messages.length}줄 저장 (${chName}) ${saved ? '' : '실패'}`);
                // 티켓이 지워져도 사진·영상이 남게 파일로 저장 (지급완료는 기다리지 않아요)
                if (saved) chatPhotos.savePurchase(rec.id).catch((e) => console.error('[사진] 저장 오류:', e.message));
            } else {
                console.log(`[구매기록] ${store.purchaseCode(rec.id)} 티켓 채널이 아니라 대화를 저장하지 않았어요 (${chName})`);
            }
        } catch (e) {
            console.error('티켓 대화 저장 실패:', e.message);
        }
        if (rec.spent === 0 || (kind === 'robux' && rec.robux === 0)) {
            warns.push('⚠️ 금액/수량을 숫자로 읽지 못해 통계에 0으로 기록됐어요. /정보설정 으로 직접 고쳐주세요.');
        }
    } catch (e) {
        console.error('구매 기록 저장 실패:', e);
        warns.push('⚠️ 구매 기록을 저장하지 못했어요. (통계에 반영되지 않았어요)');
    }

    // 4) 구매 로그 전송 (메시지 위치를 저장해 두면 /구매로그수정 때 카드도 다시 그려요)
    const built = await buildLogMessage({ guild, buyer, seller, buyerMember, kind, item, count, price, roblox, skipRoblox, purchaseId });
    warns.push(...built.warns);
    const logMsg = await logChannel.send(built.payload);
    if (purchaseId) {
        store.setPurchaseExtra(purchaseId, {
            roblox: skipRoblox ? 'X' : robloxInput,
            robloxUserId: roblox.status === 'ok' ? String(roblox.id) : null,
            logChannelId: logChannel.id,
            logMessageId: logMsg.id
        });
    }

    const shopName = (SHOP_NAME_OVERRIDE || guild.name).toUpperCase();
    const guildIcon = guild.iconURL({ extension: 'png', size: 64 });
    const footer = () => {
        const text = purchaseId ? `구매 ID ${store.purchaseCode(purchaseId)} · ${shopName}` : shopName;
        return guildIcon ? { text, iconURL: guildIcon } : { text };
    };

    // 5) 티켓(현재) 채널에 지급 완료 안내
    const replyEmbed = new EmbedBuilder()
        .setColor(LIGHT_PINK_COLOR)
        .setDescription(
            `아이템이 정상적으로 지급되었습니다.\n` +
            `https://discord.com/channels/1456729030459134115/1457384179535712473 작성은 필수입니다.`
        )
        .setFooter(footer());

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('notice_btn').setLabel('주의사항').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setLabel('후기작성').setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${guild.id}/1457384179535712473`)
    );

    await channel.send({ content: `${buyer}`, embeds: [replyEmbed], components: [row] });

    // 20분 안에 후기 채널에 후기를 안 쓰면 "후기 미작성" 역할 + DM 안내
    try {
        reviewReminder.schedule({ guildId: guild.id, buyerId: buyer.id, purchaseId, summary: buildSummary(kind, item, count), ticketOpenTs: channel && channel.createdTimestamp });
    } catch (e) {
        console.error('[후기 알림] 예약 실패:', e.message);
    }

    return { ok: true, purchaseId, warns };
}

// ==================== 초대 추적 ====================
// 서버 초대 링크 사용 횟수를 비교해서 누가 초대했는지 기록해요. (봇에 "서버 관리" 권한 필요)
const inviteCache = new Map(); // guildId -> Map(code -> { uses, inviterId })

async function snapshotInvites(guild) {
    const invs = await guild.invites.fetch();
    return new Map(invs.map((i) => [i.code, { uses: i.uses || 0, inviterId: i.inviter ? i.inviter.id : null }]));
}

async function refreshInvites(guild) {
    try {
        inviteCache.set(guild.id, await snapshotInvites(guild));
    } catch (e) {
        console.error('[초대] 초대 목록을 불러오지 못했어요 (봇에 "서버 관리" 권한이 필요해요):', e.message);
    }
}

client.on('inviteCreate', (invite) => {
    const guild = invite.guild && client.guilds.cache.get(invite.guild.id);
    if (guild) refreshInvites(guild);
});

client.on('guildMemberAdd', async (member) => {
    if (member.user.bot) return;
    let inviterId = null;
    try {
        const before = inviteCache.get(member.guild.id) || new Map();
        const now = await snapshotInvites(member.guild);
        let usedCode = null;
        for (const [code, v] of now) {
            if (v.uses > (before.has(code) ? before.get(code).uses : 0)) {
                usedCode = code;
                inviterId = v.inviterId;
                break;
            }
        }
        // 사용 횟수 제한이 있는 초대 링크는 마지막 사용 후 사라지므로, 사라진 링크를 사용한 것으로 판단
        if (!usedCode) {
            for (const [code, v] of before) {
                if (!now.has(code)) {
                    inviterId = v.inviterId;
                    break;
                }
            }
        }
        inviteCache.set(member.guild.id, now);
    } catch (e) {
        console.error('[초대] 초대한 사람을 확인하지 못했어요:', e.message);
    }
    if (inviterId === member.id) inviterId = null;
    store.recordJoin(member.id, inviterId);
    // 환영 메시지 / 자동 역할 (대시보드에서 설정)
    community.onJoin(member, inviterId).catch((e) => console.error('[환영] 처리 실패:', e.message));
});

client.once('ready', async () => {
    console.log(`[릴리웨이] 봇이 성공적으로 실행되었습니다: ${client.user.tag}`);
    for (const g of client.guilds.cache.values()) await refreshInvites(g);

    // (예전엔 여기서 명령어를 전부 지우고 하나씩 다시 만들었는데, 재배포가 잦으면
    //  디스코드 하루 생성 한도(200개)에 걸려서 봇 시작이 중간에 멈췄어요. 이제 아래에서 한 번에 덮어써요.)

    // (예전엔 여기서 서버 전용 명령어를 매번 지웠는데, 그러면 재배포할 때마다 다시 만들어져서
    //  하루 생성 한도를 써 버려요. 지금은 이미 정리돼 있어서 지우지 않아요.)

    const logCommand = new SlashCommandBuilder()
        .setName('지급완료')
        .setDescription('구매 완료 로그를 전송합니다.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addUserOption(option => option.setName('구매자').setDescription('구매한 유저').setRequired(true))
        .addStringOption(option =>
            option.setName('종류')
                .setDescription('구매 종류')
                .setRequired(true)
                .addChoices(
                    { name: '로벅스 구매', value: 'robux' },
                    { name: '인게임 상품 구매', value: 'ingame' },
                    { name: '기타 구매', value: 'etc' }
                )
        )
        .addStringOption(option => option.setName('상품').setDescription('구매한 상품명 (로벅스는 "로벅스"라고 입력)').setRequired(true))
        .addStringOption(option => option.setName('수량').setDescription('구매한 수량 (로벅스는 로벅스 수량)').setRequired(true))
        .addStringOption(option => option.setName('금액').setDescription('사용된 금액').setRequired(true))
        .addStringOption(option => option.setName('로블아이디').setDescription('구매자의 로블록스 아이디 (없으면 X 입력 → 디스코드 프사만 표시)').setRequired(true))
        .addUserOption(option => option.setName('판매자').setDescription('해당 관리 판매자').setRequired(false));

    const editLogCommand = new SlashCommandBuilder()
        .setName('구매로그수정')
        .setDescription('구매로그를 수정/삭제합니다. (통계·정보·랭킹에 바로 반영)')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addStringOption(option => option.setName('구매아이디').setDescription('구매로그 아래에 적힌 구매 ID').setRequired(false))
        .addUserOption(option => option.setName('유저').setDescription('이 유저의 최근 구매 목록에서 고르기').setRequired(false));

    const recoverCommand = new SlashCommandBuilder()
        .setName('티켓패널복구')
        .setDescription('이미 열려 있는데 구매로그 패널이 없는 티켓에 패널을 보냅니다.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

    const dmCommand = new SlashCommandBuilder()
        .setName('dm보내기')
        .setDescription('봇이 유저에게 DM 을 보냅니다. (메시지는 직접 입력)')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addUserOption(option => option.setName('유저').setDescription('DM 을 받을 유저').setRequired(true));

    const panelCommand = new SlashCommandBuilder()
        .setName('패널')
        .setDescription('안내 패널을 생성합니다.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

    const infoSetCommand = new SlashCommandBuilder()
        .setName('정보설정')
        .setDescription('유저의 구매 정보를 직접 설정합니다. (입력한 항목만 변경, 아무것도 안 넣으면 현재 값 확인)')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addUserOption(option => option.setName('유저').setDescription('설정할 유저').setRequired(true))
        .addIntegerOption(option => option.setName('로벅스').setDescription('구매한 로벅스 총 수량').setMinValue(0).setRequired(false))
        .addIntegerOption(option => option.setName('금액').setDescription('총 구매 금액(원) - 인게임/기타/로벅스 합계').setMinValue(0).setRequired(false))
        .addIntegerOption(option => option.setName('거래횟수').setDescription('총 거래 횟수').setMinValue(0).setRequired(false))
        .addIntegerOption(option => option.setName('초대수').setDescription('초대한 사람 수').setMinValue(0).setRequired(false));

    const backupCommand = new SlashCommandBuilder()
        .setName('데이터백업')
        .setDescription('저장된 구매/통계 데이터 파일(data.json)을 받아옵니다.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

    const removeReactionCommand = new SlashCommandBuilder()
        .setName('반응제거')
        .setDescription('여러 메시지에서 특정 반응을 한 번에 제거합니다.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addStringOption(option => option.setName('이모지').setDescription('제거할 이모지 (예: 😂 / 커스텀 이모지 / "전체" = 모든 반응)').setRequired(true))
        .addIntegerOption(option => option.setName('개수').setDescription('채널마다 최근 메시지 몇 개를 검사할지 (0 = 처음 메시지까지 전부, 기본 0)').setMinValue(0).setRequired(false))
        .addUserOption(option => option.setName('유저').setDescription('이 유저가 단 반응만 제거 (비우면 그 이모지 전체 제거)').setRequired(false))
        .addChannelOption(option => option.setName('채널').setDescription('대상 채널 (비우면 서버의 모든 채널·스레드)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice, ChannelType.GuildForum, ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread).setRequired(false));

    // 명령어 등록 - 한 번에 덮어쓰기. 기다리지 않아요!
    // 명령어가 바뀌었을 때만 디스코드에 다시 보내요 (재시작할 때마다 보내면 요청 제한에 걸려서 명령어가 늦게 생겨요)
    {
        const globalCommands = [
            logCommand, editLogCommand, dmCommand, recoverCommand, infoSetCommand, backupCommand, panelCommand, removeReactionCommand,
            ...calcCommand.commands(), ...deposit.commands(), ...reviewReminder.commands(), ...applyPanel.commands(), ...seller.commands(), ...transcript.commands(),
        ];
        const cmdHash = require('crypto').createHash('sha1')
            .update(JSON.stringify(globalCommands.map((c) => (c.toJSON ? c.toJSON() : c))))
            .digest('hex');
        if (store.getMeta('globalCommandsHash') === cmdHash) {
            console.log('슬래시 명령어 변경 없음 - 등록 건너뜀');
        } else {
            client.application.commands
                .set(globalCommands)
                .then(() => {
                    store.setMeta('globalCommandsHash', cmdHash);
                    console.log('슬래시 명령어 등록 완료');
                })
                .catch((error) => console.error('슬래시 명령어 등록 실패 (봇은 계속 동작해요):', error.message));
        }
    }

    // 티켓 / 퇴장 메시지 + 웹 대시보드 시작
    tickets.init(client);
    community.init(client, { isAdmin: (member) => !!member && isAdmin(member) }); // 관리자 명령어 권한 확인
    web.start(client);
    weekly.start(client);
    // 티켓툴 티켓이 열리면 구매로그 설정 패널 자동 생성 (판매자 역할 / 관리자만 사용)
    reviewReminder.init(client, { isAdmin: (member) => !!member && isAdmin(member) }); // 후기 미작성 (역할 + DM + 멘션 채널 + 채널 숨김)
    dmSend.init({ isAdmin: (member) => !!member && isAdmin(member) }); // /dm보내기
    applyPanel.init(client, { isAdmin: (member) => !!member && isAdmin(member) }); // /진행자패널
    seller.init(client, { isAdmin: (member) => !!member && isAdmin(member) }); // 진행자 신청 센터 · 라이센스 · 토비
    transcript.init(client, { isAdmin: (member) => !!member && isAdmin(member) }); // /기록채널
    chatPhotos.init(client); // 구매로그 대화 사진·영상 영구 저장
    christmasSock.init(client, { isAdmin: (member) => !!member && isAdmin(member) }); // /양말설정
    newyearBag.init(client, { isAdmin: (member) => !!member && isAdmin(member) }); // /새해설정

    // 구매로그 수정 (/구매로그수정, 티켓 패널 [구매로그 수정] 버튼)
    purchaseEdit.init({
        canUse: (member) => isAdmin(member) || !!(member && member.roles.cache.has(CALCULATOR_ROLE_ID)),
        rebuild: rebuildPurchaseLog,
        deleteMsg: deletePurchaseLogMessage
    });
    tickettool.init(client, {
        openPurchaseEditor: (interaction, code) => purchaseEdit.openById(interaction, code),
        completePurchase,
        purchaseCode: (id) => store.purchaseCode(id),
        lookupRoblox: lookupRobloxUser, // 대화에서 로블록스 닉네임 확인용
        sellerRoleId: CALCULATOR_ROLE_ID, // "판매자" 역할 (티켓 이름으로 판매자 자동 지정에 사용)
        canUse: (member) => isAdmin(member) || !!(member && member.roles.cache.has(CALCULATOR_ROLE_ID))
    });

    // /봇서버 - 봇이 들어가 있는 서버 / 추가한 사람 확인 (SODDU SHOP 서버에만 등록, 봇 주인 전용)
    try {
        const logChannel = await client.channels.fetch(LOG_CHANNEL_ID).catch(() => null);
        const homeGuildId = process.env.HOME_GUILD_ID || (logChannel && logChannel.guildId) || null;
        // /전용명령어 · /판매자설정 (봇 주인 전용)
        // 명령어 등록 때문에 오래 기다릴 수 있어서 서로 막지 않게 따로 돌려요
        ownerTools.init(client, { homeGuildId }).catch((e) => console.error('[주인] 시작 실패:', e.message));
        guildTracker.init(client, { dataDir: store.DATA_DIR, homeGuildId }).catch((e) => console.error('[봇서버] 시작 실패:', e.message));
        // /양말설정 - SODDU SHOP 서버 전용 (서버 명령어라 바로 생겨요)
        christmasSock.registerGuild(client, homeGuildId).catch((e) => console.error('[양말] 명령어 등록 실패:', e.message));
        newyearBag.registerGuild(client, homeGuildId).catch((e) => console.error('[복주머니] 명령어 등록 실패:', e.message)); // /새해설정
    } catch (e) {
        console.error('[봇서버] 시작 실패:', e);
    }
});

client.on('interactionCreate', async interaction => {

    // 봇 주인 전용으로 잠긴 명령어 막기 + /전용명령어 · /판매자설정
    if (await ownerTools.handleInteraction(interaction).catch((e) => { console.error('[주인] 오류:', e); return true; })) return;

    // /가격 · /로벅스 계산기 (DM·그룹 DM에서도 동작 - 맨 먼저 처리해요)
    if (await calcCommand.handle(interaction, { roleId: CALCULATOR_ROLE_ID, isAdmin, getGuildIconBuf, color: LIGHT_PINK_COLOR }).catch((e) => { console.error('[계산기] 오류:', e); return true; })) return;
    // /입금안내 · /입금수정 + [이중창 예시] 버튼 (DM에서도 동작)
    if (await deposit.handle(interaction, { canUse: (i) => calcCommand.canUse(i, CALCULATOR_ROLE_ID, isAdmin) }).catch((e) => { console.error('[입금안내] 오류:', e); return true; })) return;
    // /봇서버 (목록 / 정보 / 기록 / 나가기 / 차단 / 알림채널)
    if (await guildTracker.handleInteraction(interaction).catch((e) => { console.error('[봇서버] 오류:', e); return true; })) return;

    // 크리스마스 양말 걸기 (/양말설정 + 패널 버튼)
    if (await christmasSock.handle(interaction)) return;

    // 새해 복주머니 열기 (/새해설정 + 패널 버튼)
    if (await newyearBag.handle(interaction)) return;

    // /기록채널
    if (await transcript.handle(interaction).catch((e) => { console.error('[기록] 오류:', e); return true; })) return;

    // 진행자 신청 센터 (메인 패널 · 신청 티켓 · 관리자 패널 · 라이센스)
    if (await seller.handle(interaction).catch((e) => { console.error('[셀러] 오류:', e); return true; })) return;

    // /진행자패널 + 패널 버튼 (자세히 / 내 신청 현황)
    if (await applyPanel.handle(interaction).catch((e) => { console.error('[진행자 패널] 오류:', e); return true; })) return;

    // /후기관리 (점검 / 멘션 / 잠금적용 / 설정 / 상태)
    if (await reviewReminder.handleInteraction(interaction).catch((e) => { console.error('[후기관리] 오류:', e); return true; })) return;

    // 티켓 (패널 버튼·선택기 / 양식 / 닫기 / 다시 열기 / 삭제) - 대시보드에서 설정한 대로 동작
    if (await tickets.handleInteraction(interaction)) return;

    // /dm보내기 메시지 입력창
    if (await dmSend.handleInteraction(interaction).catch((e) => { console.error('[DM 보내기] 오류:', e); return true; })) return;

    // 구매로그 수정 화면 (구매자/판매자 변경, 상품·수량·금액 수정, 삭제)
    if (await purchaseEdit.handleInteraction(interaction).catch((e) => { console.error('[구매로그 수정] 오류:', e); return true; })) return;

    // 티켓툴 구매로그 설정 패널 (판매자 선택 / 정보 수정 / 지급완료)
    if (await tickettool.handleInteraction(interaction).catch((e) => { console.error('[티켓툴] 패널 오류:', e); return true; })) return;

    if (interaction.isButton()) {

        // $랭킹 [이전][다음]: 명령어를 친 사람 또는 관리자만
        // [내 순위]: 랭킹 메시지의 이미지를 누른 사람의 순위로 바꿔요 (누구나 누를 수 있어요)
        if (interaction.customId.startsWith('rankme:')) {
            const [, modeStr, uid = interaction.user.id] = interaction.customId.split(':');
            const mode = modeStr === 'week' ? 'week' : 'all';
            await interaction.deferUpdate().catch(() => {});
            try {
                const file = await buildMyRankFile(interaction.guild, mode, interaction.user.id);
                await interaction.editReply({
                    flags: FLAG_V2,
                    components: [myRankCard(file.name, mode, uid)],
                    files: [file],
                    attachments: [],
                    allowedMentions: { parse: [] }
                });
            } catch (e) {
                console.error('내 순위 이미지 실패:', e);
                await interaction.followUp({ content: '내 순위를 불러오는 중 오류가 났어요.', flags: FLAG_EPHEMERAL }).catch(() => {});
            }
            return;
        }

        if (interaction.customId.startsWith('rank:')) {
            const [, pageStr, uid, modeStr, anyone] = interaction.customId.split(':');
            const mode = modeStr === 'week' ? 'week' : 'all';
            // [◀ 전체 랭킹] (내 순위 화면에서 돌아가기)는 누구나 / [이전][다음]은 명령어를 친 사람 또는 관리자만
            if (anyone !== 'any' && interaction.user.id !== uid && !isAdmin(interaction.member)) {
                return interaction.reply({ content: '명령어를 사용한 사람 또는 관리자만 누를 수 있어요.', flags: FLAG_EPHEMERAL }).catch(() => {});
            }
            await interaction.deferUpdate().catch(() => {});
            try {
                const r = await buildRankFile(interaction.guild, parseInt(pageStr, 10) || 0, mode);
                await interaction.editReply({
                    flags: FLAG_V2,
                    components: [rankCard(r.page, r.pages, uid, r.file.name, mode)],
                    files: [r.file],
                    attachments: [],
                    allowedMentions: { parse: [] }
                });
            } catch (e) {
                console.error('랭킹 페이지 전환 실패:', e);
                await interaction.followUp({ content: '랭킹을 불러오는 중 오류가 났어요.', flags: FLAG_EPHEMERAL }).catch(() => {});
            }
            return;
        }

        // $통계 [웹 대시보드]: 관리자만 / 누른 사람에게만 보이는 임베드로 기능 소개 + 링크
        if (interaction.customId === 'stat:web') {
            if (!isAdmin(interaction.member)) {
                return interaction.reply({ content: '관리자만 누를 수 있어요.', flags: FLAG_EPHEMERAL }).catch(() => {});
            }
            const url = `${siteBase()}/#/g/${interaction.guildId}`;
            const embed = new EmbedBuilder()
                .setColor(SKY_COLOR)
                .setTitle('웹 대시보드')
                .setDescription(
                    `디스코드 명령어 없이, 웹에서 서버를 한눈에 보고 설정할 수 있어요.\n\n` +
                    `**서버 통계**\n-# 기간별 판매량·판매 금액·거래 횟수·가입·초대 현황\n\n` +
                    `**구매 로그**\n-# 구매 ID로 검색, 티켓 안 대화 기록까지 확인\n\n` +
                    `**유저 정보**\n-# 유저별 구매·초대·등급 조회와 수정\n\n` +
                    `**티켓 설정**\n-# 패널·선택기(항목별 질문/카테고리)·양식·권한·닫기/삭제 문구\n\n` +
                    `**환영 / 퇴장 메시지 · 자동응답**\n-# 환영·퇴장 임베드, 자동 역할, 명령어 + 글 자동응답\n\n` +
                    `[웹 대시보드 열기](${url})`
                );
            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setLabel('웹 대시보드 열기').setStyle(ButtonStyle.Link).setURL(url)
            );
            return interaction.reply({ embeds: [embed], components: [row], flags: FLAG_EPHEMERAL }).catch((e) => console.error('웹 대시보드 안내 실패:', e.message));
        }

        // $통계 [새로고침]: 관리자만
        if (interaction.customId === 'stat:refresh') {
            if (!isAdmin(interaction.member)) {
                return interaction.reply({ content: '관리자만 누를 수 있어요.', flags: FLAG_EPHEMERAL }).catch(() => {});
            }
            await interaction.deferUpdate().catch(() => {});
            try {
                const file = await buildStatsFile(interaction.guild);
                await interaction.editReply({
                    flags: FLAG_V2,
                    components: [statsCard(interaction.guild, file.name)],
                    files: [file],
                    attachments: [],
                    allowedMentions: { parse: [] }
                });
            } catch (e) {
                console.error('통계 새로고침 실패:', e);
                await interaction.followUp({ content: '통계를 불러오는 중 오류가 났어요.', flags: FLAG_EPHEMERAL }).catch(() => {});
            }
            return;
        }

        // $정보 아래 버튼: "내 거래 조회"(hist:) / "판매 정보"(sell:, 판매자만) <-> "정보로 돌아가기"(prof:)
        // 같은 메시지의 사진이 바뀌어요. 프로필 주인 본인 또는 관리자만 누를 수 있어요.
        if (interaction.customId.startsWith('hist:') || interaction.customId.startsWith('prof:') || interaction.customId.startsWith('sell:')) {
            const mode = interaction.customId.startsWith('hist:') ? 'history' : interaction.customId.startsWith('sell:') ? 'seller' : 'profile';
            const ownerId = interaction.customId.slice(5);
            if (interaction.user.id !== ownerId && !isAdmin(interaction.member)) {
                return interaction.reply({ content: '본인 또는 관리자만 누를 수 있어요.', flags: FLAG_EPHEMERAL }).catch(() => {});
            }
            await interaction.deferUpdate().catch(() => {});
            try {
                const file = mode === 'history'
                    ? await buildHistoryFileFor(interaction.guild, ownerId)
                    : mode === 'seller'
                        ? await buildSellerFileFor(interaction.guild, ownerId)
                        : await buildProfileFileFor(interaction.guild, await client.users.fetch(ownerId));
                const seller = mode === 'profile' ? await isSellerId(interaction.guild, ownerId) : false;
                await interaction.editReply({
                    flags: FLAG_V2,
                    components: [v2Card(ownerId, file.name, mode, seller)],
                    files: [file],
                    attachments: [],
                    allowedMentions: { parse: [] }
                });
            } catch (e) {
                console.error('정보/거래 내역 전환 실패:', e);
                await interaction.followUp({ content: '이미지를 바꾸는 중 오류가 났어요. 잠시 후 다시 시도해 주세요.', flags: FLAG_EPHEMERAL }).catch(() => {});
            }
            return;
        }

        if (interaction.customId === 'notice_btn') {
            await interaction.reply({
                content:
                    `### <#1457384179535712473> 미작성 시 주의사항\n` +
                    `-# - 2일 내 작성하지 않으면 <@&1550129139086794852> 지급돼요.\n` +
                    `-# - 해당 역할 보유 시 다음 번 구매가 어려울 수 있어요.`,
                ephemeral: true
            });
            return;
        }

        if (interaction.customId === 'panel_inquiry') {
            await interaction.reply({ content: '문의사항이 있다면 관리자에게 문의해주세요.', ephemeral: true });
            return;
        }

        if (interaction.customId === 'panel_apply') {
            await interaction.reply({ content: '신청을 진행하려면 안내사항을 먼저 확인해주세요.', ephemeral: true });
            return;
        }

        if (interaction.customId === 'panel_rules') {
            await interaction.reply({ content: '서버 이용 규정을 확인해주세요.', ephemeral: true });
            return;
        }

        if (interaction.customId === 'panel_help') {
            await interaction.reply({ content: '도움이 필요한 경우 관리자에게 문의해주세요.', ephemeral: true });
            return;
        }

        return;
    }

    if (!interaction.isChatInputCommand()) return;

    // /패널
    if (interaction.commandName === '패널') {

        const title = new TextDisplayBuilder().setContent('## 서버 이용 안내');
        const description = new TextDisplayBuilder().setContent(
            '필요한 메뉴를 아래에서 선택해주세요.\n' +
            '각 버튼을 눌러 관련 안내를 확인할 수 있습니다.'
        );

        const panelButtons = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('panel_inquiry').setLabel('문의').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId('panel_apply').setLabel('신청').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId('panel_rules').setLabel('규정').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('panel_help').setLabel('도움말').setStyle(ButtonStyle.Secondary)
        );

        const panel = new ContainerBuilder()
            .setAccentColor(LIGHT_PINK_COLOR)
            .addTextDisplayComponents(title)
            .addTextDisplayComponents(description)
            .addActionRowComponents(panelButtons);

        await interaction.channel.send({
            components: [panel],
            flags: MessageFlags.IsComponentsV2
        });

        await interaction.reply({ content: '패널을 생성했습니다.', ephemeral: true });

        return;
    }

    // /정보설정
    if (interaction.commandName === '정보설정') {
        if (!isAdmin(interaction.member)) {
            return interaction.reply({ content: '이 명령어를 사용할 권한이 없습니다.', ephemeral: true });
        }
        const target = interaction.options.getUser('유저');
        const patch = {};
        for (const [opt, key] of [['로벅스', 'robux'], ['금액', 'spent'], ['거래횟수', 'count'], ['초대수', 'invites']]) {
            const v = interaction.options.getInteger(opt);
            if (v !== null) patch[key] = v;
        }
        const changed = Object.keys(patch).length > 0;
        const u = changed ? store.setUser(target.id, patch) : store.getUser(target.id);
        return interaction.reply({
            ephemeral: true,
            content:
                `${changed ? '✅ 저장했어요.' : 'ℹ️ 현재 값이에요.'} ${target} 님\n` +
                `• 구매한 로벅스: ${u.robux.toLocaleString()} R$\n` +
                `• 총 구매 금액: ${u.spent.toLocaleString()}원\n` +
                `• 총 거래 횟수: ${u.count.toLocaleString()}회\n` +
                `• 초대한 사람 수: ${u.invites.toLocaleString()}명`,
            allowedMentions: { parse: [] }
        });
    }

    // /데이터백업
    if (interaction.commandName === '데이터백업') {
        if (!isAdmin(interaction.member)) {
            return interaction.reply({ content: '이 명령어를 사용할 권한이 없습니다.', ephemeral: true });
        }
        const fs = require('fs');
        if (!fs.existsSync(store.FILE)) {
            return interaction.reply({ content: '아직 저장된 데이터가 없어요.', ephemeral: true });
        }
        return interaction.reply({
            ephemeral: true,
            content:
                `저장 위치: \`${store.FILE}\`\n` +
                (store.persistent ? '' : '⚠️ Railway Volume이 연결되지 않아 재배포하면 데이터가 사라져요. (Volume 연결 필요)'),
            files: [new AttachmentBuilder((store.flush(), store.FILE), { name: 'data.json' })]
        });
    }

    // /반응제거 - 여러 메시지에서 특정 반응 한 번에 제거 (반응 도배 정리용)
    if (interaction.commandName === '반응제거') {
        if (!isAdmin(interaction.member) && !interaction.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
            return interaction.reply({ content: '이 명령어를 사용할 권한이 없습니다.', ephemeral: true });
        }
        await interaction.deferReply({ ephemeral: true });

        const input = interaction.options.getString('이모지').trim();
        const all = ['전체', 'all', '*'].includes(input.toLowerCase()); // 모든 반응
        const limitOpt = interaction.options.getInteger('개수') ?? 0;
        const limit = limitOpt === 0 ? Infinity : limitOpt;             // 0 = 처음 메시지까지 전부
        const target = interaction.options.getUser('유저');
        const picked = interaction.options.getChannel('채널');           // 비우면 서버 전체
        const guild = interaction.guild;
        const me = guild.members.me || await guild.members.fetchMe();

        // 커스텀 이모지(<:이름:ID> / ID만)와 일반 이모지 모두 지원
        const customId = (input.match(/:(\d{15,25})>$/) || [])[1] || (/^\d{15,25}$/.test(input) ? input : null);
        const norm = (s) => (s || '').replace(/\uFE0F/g, '');
        const isMatch = (r) => all || (customId ? r.emoji.id === customId : norm(r.emoji.name) === norm(input));
        const label = all ? '모든' : input;

        const startedAt = Date.now();
        let lastUpdate = 0;
        let scanned = 0;
        let removed = 0;
        let failed = 0;
        let doneChannels = 0;
        const noPerm = [];

        // 진행 상황 표시 (상호작용 응답은 15분까지만 수정 가능)
        const overTime = () => Date.now() - startedAt > 14 * 60 * 1000;
        const progress = (text) => overTime()
            ? Promise.resolve()
            : interaction.editReply({ content: text, allowedMentions: { parse: [] } }).catch(() => {});

        // ---- 검사할 채널 목록 만들기 ----
        await progress('⏳ 검사할 채널을 모으는 중...');
        const targets = new Map();
        const addThreadsOf = async (parent) => {
            if (!parent.threads) return;
            try {
                const active = await parent.threads.fetchActive();
                active.threads.forEach((t) => targets.set(t.id, t));
            } catch (e) { /* 무시 */ }
            try {
                let before;
                while (true) {
                    const res = await parent.threads.fetchArchived({ type: 'public', limit: 100, before });
                    res.threads.forEach((t) => targets.set(t.id, t));
                    if (!res.hasMore || !res.threads.size) break;
                    before = res.threads.last();
                }
            } catch (e) { /* 권한 없으면 건너뜀 */ }
        };

        if (picked) {
            if (picked.isTextBased()) targets.set(picked.id, picked);
            await addThreadsOf(picked);
        } else {
            const chans = await guild.channels.fetch();
            for (const c of chans.values()) {
                if (!c) continue;
                if (c.isTextBased() && !c.isThread()) targets.set(c.id, c);
                if ([ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum].includes(c.type)) {
                    await addThreadsOf(c);
                }
            }
        }

        // ---- 채널 하나 검사 ----
        const scanChannel = async (channel) => {
            const perms = channel.permissionsFor(me);
            if (!perms || !perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) {
                noPerm.push(channel.id);
                return;
            }
            let before;
            let count = 0;
            while (count < limit) {
                const batch = await channel.messages.fetch({ limit: Math.min(100, limit - count), before, cache: false });
                if (!batch.size) break;

                for (const msg of batch.values()) {
                    const reactions = msg.reactions.cache.filter(isMatch);
                    if (!reactions.size) continue;
                    try {
                        if (!target && all) {
                            await msg.reactions.removeAll();                     // 메시지의 반응 전부
                        } else {
                            for (const reaction of reactions.values()) {
                                if (target) await reaction.users.remove(target.id); // 그 유저 반응만
                                else await reaction.remove();                       // 그 이모지 전체
                            }
                        }
                        removed++;
                    } catch (e) {
                        failed++;
                        console.error('[반응제거] 실패:', channel.id, msg.id, e.message);
                    }
                }

                count += batch.size;
                scanned += batch.size;
                before = batch.last().id;

                if (Date.now() - lastUpdate > 5000) {
                    lastUpdate = Date.now();
                    await progress(
                        `⏳ 진행 중... 채널 ${doneChannels}/${targets.size} · 지금 <#${channel.id}>\n` +
                        `-# 메시지 ${scanned.toLocaleString()}개 검사 / ${removed.toLocaleString()}개 정리`
                    );
                }
            }
        };

        for (const channel of targets.values()) {
            try {
                await scanChannel(channel);
            } catch (e) {
                console.error('[반응제거] 채널 검사 실패:', channel.id, e.message);
                noPerm.push(channel.id);
            }
            doneChannels++;
        }

        const result =
            `✅ ${picked ? `<#${picked.id}>` : '서버 전체'} 채널·스레드 ${targets.size}개, 메시지 ${scanned.toLocaleString()}개 검사 → ` +
            `**${removed.toLocaleString()}개** 메시지에서 ${label} 반응을 제거했어요.` +
            (target ? ` (${target} 반응만)` : '') +
            (failed ? `\n⚠️ ${failed}개 실패 (봇에게 **메시지 관리** 권한이 필요해요)` : '') +
            (noPerm.length
                ? `\n⚠️ 권한이 없어 못 본 채널 ${noPerm.length}개: ${noPerm.slice(0, 15).map((id) => `<#${id}>`).join(' ')}${noPerm.length > 15 ? ' ...' : ''}\n-# 봇 역할에 **채널 보기 + 메시지 기록 보기 + 메시지 관리** 권한을 주세요.`
                : '');

        // 15분이 넘게 걸렸으면 응답 수정이 안 되니 명령어 쓴 사람에게 DM으로 결과 전송
        if (overTime()) {
            return interaction.user.send(result).catch(() => {});
        }
        return interaction.editReply({
            content: result,
            allowedMentions: { parse: [] }
        });
    }

    // /티켓패널복구
    if (interaction.commandName === '티켓패널복구') {
        if (!isAdmin(interaction.member)) return interaction.reply({ content: '관리자만 사용할 수 있어요.', ephemeral: true });
        await interaction.deferReply({ ephemeral: true });
        try {
            const r = await tickettool.recoverPanels(interaction.guild);
            const list = r.sent.length ? r.sent.map((id) => `<#${id}>`).join(' ') : '없음';
            const text = `**티켓 패널 복구 완료**\n패널 보냄 ${r.sent.length}개: ${list}\n빈 칸 채움 ${r.filled.length}개${r.filled.length ? `: ${r.filled.map((id) => `<#${id}>`).join(' ')}` : ''}\n` +
                `-# 건너뜀: 이미 패널 있음 ${r.hasPanel}개 · 이미 지급완료 ${r.done}개${r.failed ? ` · 실패 ${r.failed}개` : ''}`;
            return interaction.editReply({ content: text.length > 1900 ? `${text.slice(0, 1880)}…` : text });
        } catch (e) {
            console.error('[티켓] 패널 복구 오류:', e);
            return interaction.editReply({ content: '복구 중 오류가 났어요. 잠시 후 다시 시도해 주세요.' });
        }
    }

    // /dm보내기
    if (interaction.commandName === 'dm보내기') {
        return dmSend.handleCommand(interaction).catch((e) => {
            console.error('[DM 보내기] 오류:', e);
            return interaction.reply({ content: '오류가 났어요. 잠시 후 다시 시도해 주세요.', ephemeral: true }).catch(() => {});
        });
    }

    // /구매로그수정
    if (interaction.commandName === '구매로그수정') {
        return purchaseEdit.handleCommand(interaction).catch((e) => {
            console.error('[구매로그 수정] 오류:', e);
            return interaction.reply({ content: '오류가 났어요. 잠시 후 다시 시도해 주세요.', ephemeral: true }).catch(() => {});
        });
    }

    // /지급완료
    if (interaction.commandName === '지급완료') {

        await interaction.reply({ content: '지급완료를 처리 중입니다.', ephemeral: true });

        const res = await completePurchase({
            guild: interaction.guild,
            channel: interaction.channel,
            buyer: interaction.options.getUser('구매자'),
            kind: interaction.options.getString('종류'),
            item: interaction.options.getString('상품'),
            count: interaction.options.getString('수량'),
            price: interaction.options.getString('금액'),
            robloxInput: interaction.options.getString('로블아이디'),
            seller: interaction.options.getUser('판매자') || interaction.user
        });

        if (!res.ok) return interaction.editReply({ content: res.error });
        for (const w of res.warns) interaction.followUp({ content: w, ephemeral: true }).catch(() => {});
        await interaction.editReply({ content: '✅ 지급완료 처리가 완료되었습니다.' }).catch(() => {});
        return;
    }

});

// ==================== $정보 / $통계 / $랭킹 ====================
const infoCooldown = new Map();
function infoCooldownOk(userId) {
    const now = Date.now();
    if (now - (infoCooldown.get(userId) || 0) < 4000) return false;
    infoCooldown.set(userId, now);
    return true;
}

const shopNameOf = (guild) => SHOP_NAME_OVERRIDE || guild.name;

async function avatarBufOf(memberOrUser) {
    if (!memberOrUser) return null;
    try {
        return await fetchBuffer(memberOrUser.displayAvatarURL({ extension: 'png', size: 256 }));
    } catch (e) {
        return null;
    }
}

async function usernameOf(id) {
    if (!id) return '';
    try {
        return (await client.users.fetch(id)).username;
    } catch (e) {
        return '알 수 없음';
    }
}

// 판매자 역할 (roles.js의 '판매자')
const SELLER_ROLE_ID = (SERVER_ROLES.find((r) => r.name === '판매자') || {}).id;
async function isSellerId(guild, userId) {
    if (!guild || !SELLER_ROLE_ID) return false;
    const member = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
    return !!(member && member.roles.cache.has(SELLER_ROLE_ID));
}

// 컴포넌트 V2 카드: 컨테이너 안에 사진 + 구분선 + 버튼
// mode: profile(정보) / history(거래 내역) / seller(판매 정보). seller=true면 정보 화면에 "판매 정보" 버튼 추가
function v2Card(ownerId, fileName, mode, seller = false) {
    const buttons = mode === 'profile'
        ? [
            { type: 2, style: 1, label: '내 거래 조회', custom_id: `hist:${ownerId}` },
            ...(seller ? [{ type: 2, style: 3, label: '판매 정보', custom_id: `sell:${ownerId}` }] : [])
        ]
        : [{ type: 2, style: 2, label: '정보로 돌아가기', custom_id: `prof:${ownerId}` }];
    return {
        type: 17,
        accent_color: 0x7cc4ff,
        components: [
            { type: 12, items: [{ media: { url: `attachment://${fileName}` } }] },
            { type: 14, divider: true, spacing: 2 },
            { type: 1, components: buttons }
        ]
    };
}

// 만들어 둔 이미지를 1분 동안 재사용 (버튼을 왔다 갔다 해도 빠르게)
const imgCache = new Map();
async function cached(key, sig, make) {
    const hit = imgCache.get(key);
    if (hit && hit.sig === sig && Date.now() - hit.at < 60000) return hit.buf;
    const buf = await make();
    imgCache.set(key, { sig, buf, at: Date.now() });
    if (imgCache.size > 200) imgCache.delete(imgCache.keys().next().value);
    return buf;
}

async function buildProfileFileFor(guild, target) {
    const member = await guild.members.fetch(target.id).catch(() => null);
    const u = store.getUser(target.id);
    const { rank, total } = store.rankOf(target.id);
    const sig = `${u.robux}:${u.spent}:${u.count}:${u.invites}:${rank}:${total}`;
    const buf = await cached(`p${target.id}`, sig, async () =>
        renderProfileCard({
            name: target.username, // 서버 닉네임이 아닌 디스코드 아이디
            avatarBuf: await avatarBufOf(member || target),
            guildName: shopNameOf(guild),
            grade: resolveGrade(member),
            robux: u.robux,
            spent: u.spent,
            count: u.count,
            rank,
            rankTotal: total,
            joinedTs: member ? member.joinedTimestamp : null,
            invites: u.invites
        })
    );
    return new AttachmentBuilder(buf, { name: 'profile.png' });
}

async function buildProfileFile(message, args) {
    let target = message.mentions.users.first() || null;
    if (!target && args[1] && /^\d{15,25}$/.test(args[1])) {
        target = await client.users.fetch(args[1]).catch(() => null);
    }
    if (!target) target = message.author;
    return buildProfileFileFor(message.guild, target);
}

// 거래 내역 사진 (최근 15건)
async function buildHistoryFileFor(guild, ownerId) {
    const user = await client.users.fetch(ownerId);
    const u = store.getUser(ownerId);
    const { list } = store.purchasesOf(ownerId, 15);
    const sig = `${u.count}:${u.spent}:${u.robux}:${list.length ? list[0].id : 0}`;
    const buf = await cached(`h${ownerId}`, sig, async () => {
        const member = guild.members.cache.get(ownerId) || null;
        const avatarBuf = await fetchBuffer((member || user).displayAvatarURL({ extension: 'png', size: 128 }), 3000).catch(() => null);
        return renderHistoryCard({
            name: user.username,
            avatarBuf,
            guildName: guild ? shopNameOf(guild) : '',
            totals: { count: u.count, spent: u.spent, robux: u.robux },
            rows: list.map((p) => ({ ts: p.ts, kind: p.kind, item: p.item, qty: p.qty, robux: p.robux, spent: p.spent, id: p.id }))
        });
    });
    return new AttachmentBuilder(buf, { name: 'history.png' });
}

// 판매 정보 사진 (판매자 전용)
async function buildSellerFileFor(guild, ownerId) {
    const user = await client.users.fetch(ownerId);
    const s = store.sellerStats(ownerId, 5);
    const sig = `${s.count}:${s.spent}:${s.rank}:${s.rankTotal}:${s.recent.length ? s.recent[0].id : 0}:${new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)}`;
    const buf = await cached(`s${ownerId}`, sig, async () => {
        const member = guild.members.cache.get(ownerId) || await guild.members.fetch(ownerId).catch(() => null);
        return renderSellerCard({
            name: user.username,
            avatarBuf: await avatarBufOf(member || user),
            guildName: shopNameOf(guild),
            grade: resolveGrade(member),
            s,
            topBuyerName: s.topBuyer ? await usernameOf(s.topBuyer.id) : ''
        });
    });
    return new AttachmentBuilder(buf, { name: 'seller.png' });
}

async function buildStatsFile(guild) {
    const now = Date.now();
    // 이번 주 = 한국 시간 월요일 00:00부터 (주간 TOP 역할과 같은 기준)
    const week = store.periodStats(weekly.weekStart(now), guild.id);
    const all = store.periodStats(store.STATS_START_TS);
    const periods = [];
    for (const [label, stats] of [['이번 주 (월~일)', week], ['10월 28일 이후', all]]) {
        periods.push({
            label,
            sub: `${ymd(stats.from)} ~ 현재`,
            stats,
            topBuyerName: await usernameOf(stats.topBuyer && stats.topBuyer.id),
            topInviterName: await usernameOf(stats.topInviter && stats.topInviter.id)
        });
    }
    const buf = await renderStatsCard({ guildName: shopNameOf(guild), periods });
    return new AttachmentBuilder(buf, { name: 'stats.png' });
}

// 랭킹: 페이지당 10명 (page는 0부터)
// mode: 'all' = 전체 랭킹 ($랭킹) / 'week' = 이번 주 랭킹 ($주간랭킹, 한국 시간 월요일 00:00부터)
const RANK_PAGE = 10;
const MODE_TITLE = { all: '구매 랭킹', week: '주간 랭킹' };

function rankList(guild, mode) {
    if (mode === 'week') {
        const now = Date.now();
        return store.weeklyTop(guild.id, weekly.weekStart(now), now + 1);
    }
    return store.ranking();
}

function weekRangeText() {
    const from = weekly.weekStart(Date.now());
    const md = (ts) => {
        const d = new Date(ts + 9 * 60 * 60 * 1000);
        return `${String(d.getUTCMonth() + 1).padStart(2, '0')}.${String(d.getUTCDate()).padStart(2, '0')}`;
    };
    return `${md(from)} ~ ${md(from + 6 * 24 * 60 * 60 * 1000)}`;
}

async function rankEntries(guild, list, offset, highlightId) {
    return Promise.all(list.map(async (u, i) => {
        // 캐시에 있으면 디스코드에 다시 묻지 않기 (요청 제한 방지)
        const member = guild.members.cache.get(u.id) || await guild.members.fetch(u.id).catch(() => null);
        const user = member ? member.user : await client.users.fetch(u.id).catch(() => null);
        return {
            rank: offset + i + 1,
            name: user ? user.username : '알 수 없음',
            avatarBuf: await avatarBufOf(member || user),
            grade: resolveGrade(member),
            spent: u.spent,
            robux: u.robux,
            highlight: u.id === highlightId
        };
    }));
}

async function buildRankFile(guild, page = 0, mode = 'all') {
    const all = rankList(guild, mode);
    const pages = Math.max(1, Math.ceil(all.length / RANK_PAGE));
    page = Math.min(Math.max(0, page), pages - 1);
    const offset = page * RANK_PAGE;
    const list = all.slice(offset, offset + RANK_PAGE);
    const entries = await rankEntries(guild, list, offset, null);
    const gn = String(shopNameOf(guild) || '').toUpperCase();
    const head = mode === 'week' ? `이번 주 (${weekRangeText()})` : (gn || '');
    const sub = `${head ? head + '  ·  ' : ''}구매 금액 기준  ·  ${page + 1} / ${pages} 페이지${list.length ? ` (${offset + 1}~${offset + list.length}위)` : ''}`;
    const buf = await renderRankCard({
        guildName: shopNameOf(guild), entries, sub, title: MODE_TITLE[mode],
        emptyText: mode === 'week' ? '이번 주 구매 기록이 아직 없어요' : '아직 구매 기록이 없어요'
    });
    return { file: new AttachmentBuilder(buf, { name: 'rank.png' }), page, pages };
}

// 내 순위 (또는 검색한 유저 순위): 그 사람 앞뒤 2명씩 + 강조
async function buildMyRankFile(guild, mode, userId, self = true) {
    const all = rankList(guild, mode);
    const idx = all.findIndex((u) => u.id === userId);
    const target = await client.users.fetch(userId).catch(() => null);
    const tname = target ? target.username : '알 수 없음';
    const period = mode === 'week' ? `이번 주 (${weekRangeText()})  ·  ` : '';
    let entries = [];
    let sub;
    if (idx === -1) {
        sub = `${period}${tname} 님은 아직 순위가 없어요`;
    } else {
        const start = Math.max(0, Math.min(idx - 2, all.length - 5));
        const list = all.slice(start, start + 5);
        entries = await rankEntries(guild, list, start, userId);
        const me = all[idx];
        const gap = idx > 0 ? `  ·  ${idx}위와 ${(all[idx - 1].spent - me.spent).toLocaleString('ko-KR')}원 차이` : '';
        sub = `${period}${tname} 님 ${idx + 1}위 / ${all.length}명${gap}`;
    }
    const buf = await renderRankCard({
        guildName: shopNameOf(guild), entries, sub,
        title: `${MODE_TITLE[mode]} · ${self ? '내 순위' : '순위 검색'}`,
        emptyText: mode === 'week' ? '이번 주 구매 기록이 없어요' : '구매 기록이 없어요'
    });
    return new AttachmentBuilder(buf, { name: 'myrank.png' });
}

// 랭킹 카드: 사진 + 구분선 + [이전][다음][내 순위] 버튼
function rankCard(page, pages, uid, fileName, mode = 'all') {
    return {
        type: 17,
        accent_color: 0x7cc4ff,
        components: [
            { type: 12, items: [{ media: { url: `attachment://${fileName}` } }] },
            { type: 14, divider: true, spacing: 2 },
            {
                type: 1,
                components: [
                    { type: 2, style: 2, label: '◀ 이전', custom_id: `rank:${page - 1}:${uid}:${mode}`, disabled: page <= 0 },
                    { type: 2, style: 1, label: '다음 ▶', custom_id: `rank:${page + 1}:${uid}:${mode}`, disabled: page >= pages - 1 },
                    { type: 2, style: 2, label: '내 순위', custom_id: `rankme:${mode}:${uid}` }
                ]
            }
        ]
    };
}

// 내 순위 / 검색 결과 카드: 사진 + [전체 랭킹][내 순위] (누구나 누를 수 있어요)
const myRankCard = (fileName, mode = 'all', uid = '0') => ({
    type: 17,
    accent_color: 0x7cc4ff,
    components: [
        { type: 12, items: [{ media: { url: `attachment://${fileName}` } }] },
        { type: 14, divider: true, spacing: 2 },
        {
            type: 1,
            components: [
                { type: 2, style: 2, label: '◀ 전체 랭킹', custom_id: `rank:0:${uid}:${mode}:any` },
                { type: 2, style: 1, label: '내 순위', custom_id: `rankme:${mode}:${uid}` }
            ]
        }
    ]
});

// 웹 대시보드 주소 (PUBLIC_URL > Railway 도메인 > 기본 주소)
function siteBase() {
    const b = process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : 'https://www.sodx.shop');
    return b.replace(/\/+$/, '');
}

// 서버 통계 카드: 사진 + 구분선 + [새로고침] [웹 대시보드] (둘 다 관리자만 누를 수 있어요)
function statsCard(guild, fileName) {
    const buttons = [
        { type: 2, style: 1, label: '새로고침', custom_id: 'stat:refresh' },
        { type: 2, style: 2, label: '웹 대시보드', custom_id: 'stat:web' }
    ];
    return {
        type: 17,
        accent_color: 0x7cc4ff,
        components: [
            { type: 12, items: [{ media: { url: `attachment://${fileName}` } }] },
            { type: 14, divider: true, spacing: 2 },
            { type: 1, components: buttons }
        ]
    };
}

// $가격 / $로벅스
client.on('messageCreate', async message => {

    if (message.author.bot) return;

    // $기록채널
    if (await transcript.handleMessage(message).catch((e) => { console.error('[기록] 메시지 오류:', e); return false; })) return;

    // 진행자 신청 티켓 (동의 / 인증 자료 / 이중창) + '토비야'
    if (await seller.handleMessage(message).catch((e) => { console.error('[셀러] 메시지 오류:', e); return false; })) return;

    // 티켓 채널의 !close / !open / !delete, 그리고 대시보드에서 만든 자동응답
    if (await tickets.handleMessage(message).catch((e) => { console.error('[티켓] 명령어 오류:', e); return false; })) return;
    if (await community.handleMessage(message).catch((e) => { console.error('[자동응답] 오류:', e); return false; })) return;

    const args = message.content.trim().split(/\s+/);
    const command = args[0];

    // 봇 주인 전용으로 잠긴 $명령어
    if (command && command.startsWith('$') && !ownerTools.canRun(command, message.author.id)) {
        return message.reply({ content: '봇 주인만 쓸 수 있는 명령어예요.', allowedMentions: { repliedUser: false } }).catch(() => {});
    }

    switch (command) {

        case '$정보':
        case '$통계':
        case '$랭킹':
        case '$주간랭킹': {
            if (!message.guild) return;
            // $통계는 관리자만 사용할 수 있어요
            if (command === '$통계' && !isAdmin(message.member)) {
                return message.reply({ content: '해당 명령어를 사용할 권한이 없습니다.', allowedMentions: { repliedUser: false } });
            }
            if (!infoCooldownOk(message.author.id)) return;
            message.channel.sendTyping().catch(() => {});
            try {
                const payload = { flags: FLAG_V2, allowedMentions: { repliedUser: false } };
                if (command === '$정보') {
                    // 컴포넌트 V2: 컨테이너 안에 프로필 사진 + 구분선 + "내 거래 조회" 버튼
                    const file = await buildProfileFile(message, args);
                    const t = message.mentions.users.first() || (args[1] && /^\d{15,25}$/.test(args[1]) ? { id: args[1] } : message.author);
                    payload.files = [file];
                    payload.components = [v2Card(t.id, file.name, 'profile', await isSellerId(message.guild, t.id))];
                } else if (command === '$통계') {
                    const file = await buildStatsFile(message.guild);
                    payload.files = [file];
                    payload.components = [statsCard(message.guild, file.name)];
                } else {
                    const mode = command === '$주간랭킹' ? 'week' : 'all';
                    // 순위 검색: $랭킹 나 / $랭킹 @유저 / $랭킹 (유저ID)  (주간랭킹도 똑같이)
                    const who = message.mentions.users.first()
                        || (args[1] && /^\d{15,25}$/.test(args[1]) ? { id: args[1] } : null)
                        || (args[1] && /^(나|내순위|내|me)$/i.test(args[1]) ? message.author : null);
                    if (who) {
                        const file = await buildMyRankFile(message.guild, mode, who.id, who.id === message.author.id);
                        payload.files = [file];
                        payload.components = [myRankCard(file.name, mode, message.author.id)];
                    } else {
                        const r = await buildRankFile(message.guild, 0, mode);
                        payload.files = [r.file];
                        payload.components = [rankCard(r.page, r.pages, message.author.id, r.file.name, mode)];
                    }
                }
                return message.reply(payload);
            } catch (e) {
                console.error(`${command} 이미지 생성 실패:`, e);
                return message.reply('이미지를 만드는 중 오류가 났어요. 잠시 후 다시 시도해 주세요.');
            }
        }

        case '$순위초기화': {
            if (!message.guild || !isAdmin(message.member)) return;
            try {
                const summary = await weekly.resetGuild(message.guild);
                return message.reply({ content: `**TOP 역할 초기화 완료**\n${summary}`, allowedMentions: { parse: [] } });
            } catch (e) {
                console.error('[TOP] 수동 초기화 실패:', e);
                return message.reply('TOP 역할을 초기화하지 못했어요. 봇의 "역할 관리" 권한과 역할 순서를 확인해 주세요.');
            }
        }

        case '$주간갱신': {
            if (!message.guild || !isAdmin(message.member)) return;
            try {
                const summary = await weekly.runGuild(message.guild, { fullFetch: true });
                return message.reply({ content: `**TOP 역할 갱신 완료**\n${summary}`, allowedMentions: { parse: [] } });
            } catch (e) {
                console.error('[주간] 수동 갱신 실패:', e);
                return message.reply('주간 역할을 갱신하지 못했어요. 봇의 "역할 관리" 권한과 역할 순서를 확인해 주세요.');
            }
        }

        case '$가격':
        case '$로벅스': {

            if (!message.member || !message.member.roles.cache.has(CALCULATOR_ROLE_ID)) {
                return message.reply('해당 명령어를 사용할 권한이 없습니다.');
            }

            const tempMsg = await message.reply('계산을 진행 중입니다.');

            try {
                if (message.deletable) await message.delete();
            } catch (err) {
                console.error('유저 메시지 삭제 오류:', err);
            }

            await sleep(2000);

            try {
                if (tempMsg.deletable) await tempMsg.delete();
            } catch (err) {
                console.error('안내 메시지 삭제 오류:', err);
            }

            if (command === '$가격') {
                const rate = parseFloat(args[1]);
                const robux = parseFloat(args[2]);

                if (isNaN(rate) || isNaN(robux) || rate <= 0 || robux <= 0) {
                    return message.channel.send(
                        '사용법: `$가격 (만 원당 로벅스량) (구매할 로벅스 수)`\n' +
                        '예시: `$가격 1300 240`'
                    );
                }

                const rawPrice = (robux / rate) * 10000;
                const finalPrice = Math.ceil(rawPrice / 100) * 100;

                try {
                    const cardBuf = await renderCalcCard({
                        mode: 'price',
                        rate,
                        amountIn: robux,
                        result: finalPrice,
                        guildName: message.guild ? message.guild.name : '',
                        guildIconBuf: await getGuildIconBuf(message.guild)
                    });
                    return message.channel.send({ files: [new AttachmentBuilder(cardBuf, { name: 'calc.png' })] });
                } catch (e) {
                    console.error('계산기 카드 생성 실패, 임베드로 대체:', e);
                }

                const embed = new EmbedBuilder()
                    .setColor(LIGHT_PINK_COLOR)
                    .setDescription(
                        `## 로벅스 가격 결과\n` +
                        `**만 원당 로벅스 가격 : \`${rate.toLocaleString()}\`\n` +
                        `구매할 로벅스 수량 : \`${robux.toLocaleString()}\`**\n\n` +
                        `**계산된 로벅스 가격 = \`${finalPrice.toLocaleString()}\`원**`
                    );

                return message.channel.send({ embeds: [embed] });
            }

            if (command === '$로벅스') {
                const rate = parseFloat(args[1]);
                const money = parseFloat(args[2]);

                if (isNaN(rate) || isNaN(money) || rate <= 0 || money <= 0) {
                    return message.channel.send(
                        '사용법: `$로벅스 (만 원당 로벅스량) (보낼 돈)`\n' +
                        '예시: `$로벅스 1300 1900`'
                    );
                }

                const totalRobux = Math.floor((money / 10000) * rate);

                try {
                    const cardBuf = await renderCalcCard({
                        mode: 'robux',
                        rate,
                        amountIn: money,
                        result: totalRobux,
                        guildName: message.guild ? message.guild.name : '',
                        guildIconBuf: await getGuildIconBuf(message.guild)
                    });
                    return message.channel.send({ files: [new AttachmentBuilder(cardBuf, { name: 'calc.png' })] });
                } catch (e) {
                    console.error('계산기 카드 생성 실패, 임베드로 대체:', e);
                }

                const embed = new EmbedBuilder()
                    .setColor(LIGHT_PINK_COLOR)
                    .setDescription(
                        `## 지급 로벅스 결과\n` +
                        `**만 원당 로벅스 가격 : \`${rate.toLocaleString()}\`\n` +
                        `보낼 금액 : \`${money.toLocaleString()}\`원**\n\n` +
                        `**계산된 로벅스 수량 = \`${totalRobux.toLocaleString()}\` R$**`
                    );

                return message.channel.send({ embeds: [embed] });
            }

            break;
        }
    }

});

// 로그인
if (!BOT_TOKEN) {
    const similar = Object.keys(process.env).filter(k => /token/i.test(k));
    console.error("오류: TOKEN이 설정되어 있지 않습니다. .env 파일이나 환경 변수를 확인해주세요.");
    console.error(`감지된 토큰 관련 변수 이름: ${similar.length ? similar.map(k => `"${k}"`).join(', ') : '(없음)'}`);
    console.error('Railway → 이 서비스의 Variables 탭에 TOKEN (또는 DISCORD_TOKEN) 이 있는지, 추가 후 Deploy 했는지 확인하세요.');
} else {
    client.login(BOT_TOKEN);
}
