// /입금안내 · /입금수정 (판매자 전용, DM·그룹 DM에서도 동작)
// - 판매자마다 자기 계좌 정보를 /입금수정 으로 저장해 두고, /입금안내 로 V2 안내 카드를 띄워요.
// - 안내 카드 아래 [이중창 예시 확인하기] 버튼을 누르면 누르는 사람에게만 예시 이미지가 떠요.
// - 저장 위치: 데이터 폴더의 deposit.json

const fs = require('fs');
const path = require('path');
const {
    SlashCommandBuilder, ApplicationIntegrationType, InteractionContextType, AttachmentBuilder, MessageFlags,
    ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder,
} = require('discord.js');
const store = require('./store');

const FILE = path.join(store.DATA_DIR, 'deposit.json');
let db = {};
try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { db = {}; }
function save() {
    try {
        fs.mkdirSync(path.dirname(FILE), { recursive: true });
        fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(db));
        fs.renameSync(`${FILE}.tmp`, FILE);
    } catch (e) {
        console.error('[입금안내] 저장 실패:', e.message);
    }
}

const DEFAULT_NOTE = '입금 후 이중창 인증을 보내 주세요. (디스코드 대화와 송금 완료 화면을 앱 전환 화면에서 함께 캡처)\n대리 입금(3자 입금)은 받지 않아요. 본인 명의 계좌로만 입금해 주세요.\n입금자명은 안내된 이름으로 맞춰 주세요.';
const PREV_NOTE = '입금 후 이중창 인증을 보내 주세요. (디스코드 대화와 송금 완료 화면을 앱 전환 화면에서 함께 캡처)\n대신 입금(3자 입금)은 받지 않아요. 본인 명의 계좌로만 입금해 주세요.\n입금자명은 안내된 이름으로 맞춰 주세요.';
// 예전 기본 문구로 저장된 경우 새 문구로 바꿔서 보여줘요
const OLD_NOTE = '입금 전에 이중창(송금 확인 화면)을 캡처해서 먼저 보내 주세요.\n입금자명은 안내된 이름으로 꼭 맞춰 주세요.\n입금 후 "입금했어요"라고 알려 주시면 바로 확인해 드려요.';
const noteOf = (info) => (!info.note || [OLD_NOTE, PREV_NOTE].includes(info.note.trim()) ? DEFAULT_NOTE : info.note.replace(/대신 입금/g, '대리 입금'));
const ACCENT = 0x7cc4ff;
const getInfo = (uid) => db[uid] || null;
const won = (n) => `${Math.round(n).toLocaleString('ko-KR')}원`;
const clip = (v, n) => String(v || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

const everywhere = (b) =>
    b
        .setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall)
        .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel);

function commands() {
    return [
        everywhere(
            new SlashCommandBuilder()
                .setName('입금안내')
                .setDescription('내 계좌로 입금 안내 카드를 보내요.')
                .addIntegerOption((o) => o.setName('금액').setDescription('받을 금액(원) (예: 19000)').setMinValue(1).setMaxValue(100000000).setRequired(false))
                .addStringOption((o) => o.setName('입금자명').setDescription('구매자가 입금할 때 쓸 이름 (예: 디스코드 닉네임)').setMaxLength(20).setRequired(false))
                .addStringOption((o) => o.setName('상품').setDescription('구매 상품 (예: 5,000 로벅스)').setMaxLength(40).setRequired(false))
        ),
        everywhere(new SlashCommandBuilder().setName('입금수정').setDescription('입금 안내에 나갈 내 계좌 정보를 저장/수정해요.')),
    ];
}

// ---------- 안내 카드 (V2) ----------
function card(info, sellerName, o) {
    const lines = [
        `**은행**　${info.bank}`,
        `**계좌번호**　\`${info.account}\``,
        `**예금주**　${info.holder}`,
    ];
    if (o.amount) lines.push(`**입금 금액**　**${won(o.amount)}**`);
    const nameLine = o.name || info.nameRule;
    if (nameLine) lines.push(`**입금자명**　${nameLine}`);
    const btnData = `${o.sellerId}:${o.amount || 0}`;
    return {
        type: 17,
        accent_color: ACCENT,
        components: [
            { type: 10, content: `## 입금 안내\n\`${sellerName}\` 님의 저장된 입금 안내 정보예요.${o.item ? `\n-# ${o.item}` : ''}` },
            { type: 14, divider: true, spacing: 1 },
            { type: 10, content: lines.join('\n') },
            { type: 14, divider: true, spacing: 1 },
            { type: 10, content: noteOf(info).split('\n').filter(Boolean).map((l) => `> ${l}`).join('\n') },
            { type: 10, content: '-# 본인 명의 계좌로만 입금해 주세요.' },
            {
                type: 1,
                components: [
                    { type: 2, style: 1, label: '이중창 예시 확인하기', custom_id: `dep:ex:${btnData}` },
                    { type: 2, style: 2, label: '계좌번호 복사하기', custom_id: `dep:copy:${o.sellerId}` },
                ],
            },
        ],
    };
}

// ---------- 이중창 인증 예시 이미지 ----------
// 이중창 인증 = 송금을 마친 뒤 최근 앱 화면에서 [디스코드 대화]와 [은행 앱 이체 완료]가 함께 보이게 캡처한 사진
// 목적: 다른 사람이 입금하는 3자 입금(대리 입금)을 막아요. 사진을 바꾸려면 double-window.png 만 바꾸면 돼요.
const EXAMPLE_FILE = path.join(__dirname, 'double-window.png');

// 이중창 예시 보내기
async function sendExample(sendFn, flags) {
    try {
        await sendFn({
            flags,
            components: [{
                type: 17,
                accent_color: ACCENT,
                components: [
                    { type: 10, content: '### 이중창 인증 예시\n송금을 마친 뒤 **최근 앱 화면**을 열고, 디스코드와 은행 앱이 함께 보이게 캡처해 주세요.\n-# 화면 녹화(3~5초)로도 인증할 수 있어요.' },
                    { type: 12, items: [{ media: { url: 'attachment://example.png' } }] },
                ],
            }],
            files: [new AttachmentBuilder(EXAMPLE_FILE, { name: 'example.png' })],
        });
    } catch (e) {
        console.error('[입금안내] 예시 전송 실패:', e.message);
    }
}

// ---------- 처리 ----------
async function handle(interaction, { canUse }) {
    // 버튼 (누구나)
    if (interaction.isButton() && interaction.customId.startsWith('dep:')) {
        const [, kind, sellerId, amt, rbx] = interaction.customId.split(':');
        const info = getInfo(sellerId);
        // /가격 · /로벅스 카드의 [입금 안내하기] → 계산한 판매자만, 입금 안내 카드를 모두에게 보내요
        if (kind === 'send') {
            if (interaction.user.id !== sellerId) {
                await interaction.reply({ content: '계산한 판매자만 누를 수 있어요.', flags: MessageFlags.Ephemeral }).catch(() => {});
                return true;
            }
            if (!info) {
                await interaction.reply({ content: '먼저 `/입금수정` 으로 내 계좌 정보를 저장해 주세요.', flags: MessageFlags.Ephemeral }).catch(() => {});
                return true;
            }
            const robux = Number(rbx) || 0;
            const payload = {
                flags: MessageFlags.IsComponentsV2,
                components: [card(info, interaction.user.username, { sellerId, amount: Number(amt) || 0, item: robux ? `${robux.toLocaleString('ko-KR')} 로벅스` : '' })],
                allowedMentions: { parse: [] },
            };
            // 계산 카드를 그 자리에서 입금 안내로 바꿔요
            // (나만보기로 계산한 카드는 바꿔도 나만 보이니까, 그때는 모두에게 보이게 새로 보내요)
            const ephemeral = interaction.message?.flags?.has(MessageFlags.Ephemeral);
            if (ephemeral) {
                await interaction.reply(payload).catch((e) => console.error('[입금안내] 버튼 전송 실패:', e.message));
            } else {
                await interaction.update({ ...payload, embeds: [], attachments: [] }).catch(async (e) => {
                    console.error('[입금안내] 카드 바꾸기 실패, 새로 보내요:', e.message);
                    if (!interaction.replied && !interaction.deferred) await interaction.reply(payload).catch(() => {});
                });
            }
            return true;
        }
        // 관리자 명령어(.soddu 등) 아래 [이중창 방법 보기] 버튼 - 누른 사람에게만 보여요
        if (kind === 'guide') {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
            await sendExample((p) => interaction.editReply(p), MessageFlags.IsComponentsV2);
            return true;
        }
        if (!info) {
            await interaction.reply({ content: '판매자의 입금 정보가 없어요. 판매자에게 다시 안내를 요청해 주세요.', flags: MessageFlags.Ephemeral }).catch(() => {});
            return true;
        }
        if (kind === 'copy') {
            // 모바일에서 길게 눌러 복사하기 쉽게 숫자만 따로 보내요
            await interaction.reply({ content: `${info.account}`, flags: MessageFlags.Ephemeral }).catch(() => {});
            return true;
        }
        if (kind === 'ex') {
            await sendExample((p) => interaction.reply(p), MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral);
            return true;
        }
        return false;
    }

    // /입금수정 입력창 제출
    if (interaction.isModalSubmit() && interaction.customId === 'dep:edit') {
        const v = (id) => clip(interaction.fields.getTextInputValue(id), id === 'note' ? 500 : 40);
        const account = v('account').replace(/[^\d-]/g, '');
        if (!account || account.replace(/-/g, '').length < 8) {
            await interaction.reply({ content: '계좌번호를 다시 확인해 주세요. (숫자와 - 만)', flags: MessageFlags.Ephemeral });
            return true;
        }
        db[interaction.user.id] = { bank: v('bank'), account, holder: v('holder'), nameRule: v('nameRule'), note: clip(interaction.fields.getTextInputValue('note'), 500), updatedTs: Date.now() };
        save();
        await interaction.reply({
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
            components: [
                { type: 10, content: '저장했어요. 이제 `/입금안내` 를 쓰면 아래처럼 나가요.' },
                card(db[interaction.user.id], interaction.user.username, { sellerId: interaction.user.id, amount: 19000, item: '미리보기' }),
            ],
        });
        return true;
    }

    if (!interaction.isChatInputCommand() || !['입금안내', '입금수정'].includes(interaction.commandName)) return false;
    const { ok } = await canUse(interaction);
    if (!ok) {
        await interaction.reply({ content: '이 명령어는 판매자만 쓸 수 있어요.', flags: MessageFlags.Ephemeral }).catch(() => {});
        return true;
    }
    const info = getInfo(interaction.user.id);

    if (interaction.commandName === '입금수정') {
        const input = (id, label, style, value, ph, max, req = true) => {
            const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(req).setMaxLength(max);
            if (ph) t.setPlaceholder(ph);
            if (value) t.setValue(value);
            return new ActionRowBuilder().addComponents(t);
        };
        const modal = new ModalBuilder().setCustomId('dep:edit').setTitle('입금 정보 저장').addComponents(
            input('bank', '은행', TextInputStyle.Short, info && info.bank, '예) 카카오뱅크', 20),
            input('account', '계좌번호', TextInputStyle.Short, info && info.account, '예) 3333-01-2345678', 30),
            input('holder', '예금주', TextInputStyle.Short, info && info.holder, '예) 홍길동', 20),
            input('nameRule', '입금자명 안내 (선택)', TextInputStyle.Short, info && info.nameRule, '예) 디스코드 닉네임으로 입금해 주세요', 40, false),
            input('note', '추가 안내 (줄마다 한 문장)', TextInputStyle.Paragraph, info ? noteOf(info) : DEFAULT_NOTE, null, 500, false)
        );
        await interaction.showModal(modal);
        return true;
    }

    // /입금안내
    if (!info) {
        await interaction.reply({ content: '먼저 `/입금수정` 으로 내 계좌 정보를 저장해 주세요.', flags: MessageFlags.Ephemeral });
        return true;
    }
    const amount = interaction.options.getInteger('금액') || 0;
    const name = clip(interaction.options.getString('입금자명'), 20);
    const item = clip(interaction.options.getString('상품'), 40);
    await interaction.reply({
        flags: MessageFlags.IsComponentsV2,
        components: [card(info, interaction.user.username, { sellerId: interaction.user.id, amount, name, item })],
        allowedMentions: { parse: [] },
    });
    return true;
}

module.exports = { commands, handle };
