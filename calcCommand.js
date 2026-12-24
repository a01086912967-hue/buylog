// /가격 · /로벅스 계산기 (슬래시 명령어)
// - "내 앱(사용자 설치)"으로 추가하면 DM, 그룹 DM, 봇이 없는 서버에서도 쓸 수 있어요.
// - 판매자 역할(CALCULATOR_ROLE_ID)이 있는 사람만 쓸 수 있어요. DM에서는 봇이 들어가 있는 서버(SODDU SHOP)에서 역할을 확인해요.
// - 계산 방식은 기존 $가격 / $로벅스 와 똑같아요.

const { SlashCommandBuilder, ApplicationIntegrationType, InteractionContextType, AttachmentBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const { renderCalcCard } = require('./purchaseCard');

const NAMES = ['가격', '로벅스'];
const everywhere = (b) =>
    b
        .setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall)
        .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel);

function commands() {
    const priv = (o) => o.setName('나만보기').setDescription('켜면 결과가 나한테만 보여요 (기본: 모두에게 보임)').setRequired(false);
    return [
        everywhere(
            new SlashCommandBuilder()
                .setName('가격')
                .setDescription('로벅스 수량으로 가격을 계산해요.')
                .addNumberOption((o) => o.setName('만원당').setDescription('만 원당 로벅스량 (예: 1300)').setMinValue(1).setMaxValue(1000000).setRequired(true))
                .addNumberOption((o) => o.setName('로벅스').setDescription('구매할 로벅스 수 (예: 240)').setMinValue(1).setMaxValue(100000000).setRequired(true))
                .addBooleanOption(priv)
        ),
        everywhere(
            new SlashCommandBuilder()
                .setName('로벅스')
                .setDescription('보낼 금액으로 받을 로벅스를 계산해요.')
                .addNumberOption((o) => o.setName('만원당').setDescription('만 원당 로벅스량 (예: 1300)').setMinValue(1).setMaxValue(1000000).setRequired(true))
                .addNumberOption((o) => o.setName('금액').setDescription('보낼 금액(원) (예: 19000)').setMinValue(1).setMaxValue(1000000000).setRequired(true))
                .addBooleanOption(priv)
        ),
    ];
}

// 판매자 역할이 있는 서버(SODDU SHOP)를 찾아서 그 서버 기준으로 권한을 확인해요
function homeGuild(client, roleId) {
    for (const g of client.guilds.cache.values()) if (g.roles.cache.has(roleId)) return g;
    return null;
}
async function canUse(interaction, roleId, isAdmin) {
    const home = homeGuild(interaction.client, roleId);
    if (!home) return { ok: false, home: null };
    const m = await home.members.fetch(interaction.user.id).catch(() => null);
    return { ok: !!(m && (m.roles.cache.has(roleId) || isAdmin(m))), home };
}

// true를 돌려주면 처리한 거예요
async function handle(interaction, { roleId, isAdmin, getGuildIconBuf, color }) {
    if (!interaction.isChatInputCommand() || !NAMES.includes(interaction.commandName)) return false;
    const { ok, home } = await canUse(interaction, roleId, isAdmin);
    if (!ok) {
        await interaction.reply({ content: '이 명령어는 SODDU SHOP 판매자만 쓸 수 있어요.', flags: MessageFlags.Ephemeral }).catch(() => {});
        return true;
    }
    const isPrice = interaction.commandName === '가격';
    const rate = interaction.options.getNumber('만원당', true);
    const amountIn = interaction.options.getNumber(isPrice ? '로벅스' : '금액', true);
    const priv = interaction.options.getBoolean('나만보기') === true;
    const result = isPrice ? Math.ceil(((amountIn / rate) * 10000) / 100) * 100 : Math.floor((amountIn / 10000) * rate);
    // [입금 안내하기] : 계산한 금액 · 로벅스로 내 입금 안내 카드를 바로 보내요 (deposit.js 에서 처리)
    const won = isPrice ? result : amountIn;
    const robux = isPrice ? amountIn : result;
    const depositRow = { type: 1, components: [{ type: 2, style: 1, label: '입금 안내하기', custom_id: `dep:send:${interaction.user.id}:${Math.round(won)}:${Math.round(robux)}` }] };

    // 보통 1초 안에 끝나서 "생각 중..." 없이 바로 카드가 떠요. 혹시 2초 넘게 걸리면 그때만 기다림 표시를 해요.
    let deferP = null;
    const slow = setTimeout(() => {
        deferP = interaction.deferReply(priv ? { flags: MessageFlags.Ephemeral } : {}).catch(() => {});
    }, 2000);
    const send = async (payload) => {
        clearTimeout(slow);
        if (deferP) {
            await deferP;
            return interaction.editReply(payload);
        }
        return interaction.reply({ ...payload, flags: (payload.flags || 0) | (priv ? MessageFlags.Ephemeral : 0) });
    };

    try {
        const buf = await renderCalcCard({
            mode: isPrice ? 'price' : 'robux',
            rate,
            amountIn,
            result,
            guildName: home ? home.name : 'SODDU SHOP',
            guildIconBuf: await iconOf(home, getGuildIconBuf),
            brand: true,
        });
        // 서버의 다른 카드들과 같은 컴포넌트 V2 이미지 카드
        await send({
            flags: MessageFlags.IsComponentsV2,
            components: [{ type: 17, accent_color: 0x7cc4ff, components: [{ type: 12, items: [{ media: { url: 'attachment://calc.png' } }] }, depositRow] }],
            files: [new AttachmentBuilder(buf, { name: 'calc.png' })],
            allowedMentions: { parse: [] },
        });
        return true;
    } catch (e) {
        console.error('[계산기] 카드 생성 실패, 임베드로 대체:', e.message);
    }
    const embed = new EmbedBuilder()
        .setColor(color)
        .setDescription(
            isPrice
                ? `## 로벅스 가격 결과\n**만 원당 로벅스 가격 : \`${rate.toLocaleString()}\`\n구매할 로벅스 수량 : \`${amountIn.toLocaleString()}\`**\n\n**계산된 로벅스 가격 = \`${result.toLocaleString()}\`원**`
                : `## 지급 로벅스 결과\n**만 원당 로벅스 가격 : \`${rate.toLocaleString()}\`\n보낼 금액 : \`${amountIn.toLocaleString()}\`원**\n\n**계산된 로벅스 수량 = \`${result.toLocaleString()}\` R$**`
        );
    await send({ embeds: [embed], components: [depositRow] }).catch(() => {});
    return true;
}

// 서버 아이콘은 30분 동안 기억해 둬요 (매번 받아오면 느려져요)
const iconCache = new Map();
async function iconOf(guild, getGuildIconBuf) {
    if (!guild) return null;
    const c = iconCache.get(guild.id);
    if (c && c.exp > Date.now() && c.hash === guild.icon) return c.buf;
    const buf = await getGuildIconBuf(guild);
    iconCache.set(guild.id, { buf, hash: guild.icon, exp: Date.now() + 30 * 60 * 1000 });
    return buf;
}

module.exports = { commands, handle, canUse };
