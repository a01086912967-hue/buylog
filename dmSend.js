// ==================== /dm보내기 ====================
// /dm보내기 유저:(@유저) → 메시지 입력창(여러 줄 가능)이 뜨고, 보내면 봇이 그 유저에게 DM 을 보내요.
// 관리자만 사용할 수 있어요.

const { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');

const COLOR = 0xA9D8FF;
const FLAG_V2 = 1 << 15;
const FLAG_EPHEMERAL = 1 << 6;

let deps = null; // { isAdmin }

function dmPayload(guild, text) {
    return {
        flags: FLAG_V2,
        components: [{
            type: 17,
            accent_color: COLOR,
            components: [
                { type: 10, content: text },
                { type: 14, divider: true, spacing: 1 },
                { type: 10, content: `-# ${guild.name} 에서 보낸 메시지` }
            ]
        }],
        allowedMentions: { parse: [] }
    };
}

// /dm보내기 → 메시지 입력창
async function handleCommand(interaction) {
    if (!deps.isAdmin(interaction.member)) {
        return interaction.reply({ content: '관리자만 사용할 수 있어요.', ephemeral: true });
    }
    const user = interaction.options.getUser('유저');
    if (user.bot) return interaction.reply({ content: '봇에게는 DM 을 보낼 수 없어요.', ephemeral: true });

    const modal = new ModalBuilder()
        .setCustomId(`dm_send:${user.id}`)
        .setTitle(`${user.username} 님에게 DM 보내기`.slice(0, 45))
        .addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId('text')
                .setLabel('보낼 메시지')
                .setStyle(TextInputStyle.Paragraph)
                .setRequired(true)
                .setMaxLength(3500)
                .setPlaceholder('줄바꿈, **굵게**, ### 제목 같은 디스코드 꾸미기도 쓸 수 있어요.')
        ));
    return interaction.showModal(modal);
}

// 입력창 제출 → DM 전송
async function handleInteraction(interaction) {
    if (!interaction.isModalSubmit() || !String(interaction.customId).startsWith('dm_send:')) return false;
    if (!deps.isAdmin(interaction.member)) {
        await interaction.reply({ content: '관리자만 사용할 수 있어요.', ephemeral: true });
        return true;
    }
    const userId = interaction.customId.split(':')[1];
    const text = interaction.fields.getTextInputValue('text').trim();

    try {
        const user = await interaction.client.users.fetch(userId);
        await user.send(dmPayload(interaction.guild, text));
        console.log(`[DM 보내기] ${interaction.user.username} → ${user.username}`);
        // 보낸 내용 미리보기와 함께 완료 안내
        await interaction.reply({
            flags: FLAG_V2 | FLAG_EPHEMERAL,
            components: [{
                type: 17,
                accent_color: 0x7BD88F,
                components: [
                    { type: 10, content: `### DM 을 보냈어요\n받는 사람 <@${user.id}>` },
                    { type: 14, divider: true, spacing: 1 },
                    { type: 10, content: text.slice(0, 3800) }
                ]
            }],
            allowedMentions: { parse: [] }
        });
    } catch (e) {
        console.error('[DM 보내기] 실패:', e.message);
        const blocked = e.code === 50007;
        await interaction.reply({
            ephemeral: true,
            content: blocked
                ? `<@${userId}> 님이 DM 을 막아둬서 보내지 못했어요.`
                : 'DM 을 보내지 못했어요. 잠시 후 다시 시도해 주세요.',
            allowedMentions: { parse: [] }
        });
    }
    return true;
}

function init(d) {
    deps = d;
}

module.exports = { init, handleCommand, handleInteraction };
