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
const { createCanvas } = require('@napi-rs/canvas');
const store = require('./store');
const { helpers } = require('./purchaseCard');
const { rr, setStroke, fit, ensureFonts } = helpers;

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

const DEFAULT_NOTE = '입금 전에 이중창(송금 확인 화면)을 캡처해서 먼저 보내 주세요.\n입금자명은 안내된 이름으로 꼭 맞춰 주세요.\n입금 후 "입금했어요"라고 알려 주시면 바로 확인해 드려요.';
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
            { type: 10, content: `## 입금 안내\n-# SODDU SHOP · 판매자 ${sellerName}${o.item ? ` · ${o.item}` : ''}` },
            { type: 14, divider: true, spacing: 1 },
            { type: 10, content: lines.join('\n') },
            { type: 14, divider: true, spacing: 1 },
            { type: 10, content: (info.note || DEFAULT_NOTE).split('\n').filter(Boolean).map((l) => `> ${l}`).join('\n') },
            { type: 10, content: '-# 예금주 이름이 다르거나, 티켓 밖에서 다른 계좌를 받았다면 입금하지 말고 운영진에게 알려 주세요.' },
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

// ---------- 이중창 예시 이미지 ----------
function maskAcc(a) {
    const d = String(a);
    return d.length > 6 ? d.slice(0, 4) + d.slice(4, -3).replace(/\d/g, '*') + d.slice(-3) : d;
}
async function renderExample(info, amount) {
    ensureFonts();
    const W = 1200, H = 760;
    const c = createCanvas(W, H);
    const ctx = c.getContext('2d');
    // 배경
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#EAF4FD');
    bg.addColorStop(1, '#D6E9FB');
    rr(ctx, 0, 0, W, H, 40);
    ctx.fillStyle = bg;
    ctx.fill();

    // 휴대폰 화면 모형
    const px = 70, py = 60, pw = 470, ph = 640;
    ctx.save();
    ctx.shadowColor = 'rgba(27,43,68,0.18)';
    ctx.shadowBlur = 40;
    ctx.shadowOffsetY = 14;
    rr(ctx, px, py, pw, ph, 46);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
    rr(ctx, px, py, pw, ph, 46);
    setStroke(ctx, '#D3E2F3', 3);
    ctx.stroke();
    rr(ctx, px + pw / 2 - 50, py + 18, 100, 10, 5);
    ctx.fillStyle = '#E3ECF6';
    ctx.fill();

    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#8AA3C2';
    ctx.font = '22px NSK';
    ctx.fillText('송금 확인', px + 40, py + 82);

    const amt = amount ? won(amount) : '19,000원';
    ctx.fillStyle = '#1B2B44';
    let f = fit(ctx, `${info.holder}님에게`, 'NSKB', 38, 24, pw - 80);
    ctx.font = `${f.size}px NSKB`;
    ctx.fillText(f.text, px + 40, py + 140);
    f = fit(ctx, `${amt}을 보낼까요?`, 'NSKB', 38, 24, pw - 80);
    ctx.font = `${f.size}px NSKB`;
    ctx.fillText(f.text, px + 40, py + 190);

    // 정보 줄
    const rows = [
        ['받는 분', info.holder, 1],
        ['받는 계좌', `${info.bank} ${maskAcc(info.account)}`, 0],
        ['보낼 금액', amt, 2],
        ['받는 분 통장 표시', '내 입금자명', 0],
    ];
    const marks = [];
    rows.forEach(([k, v, mark], i) => {
        const y = py + 262 + i * 64;
        ctx.font = '22px NSK';
        ctx.fillStyle = '#8AA3C2';
        ctx.fillText(k, px + 40, y);
        const fv = fit(ctx, v, 'NSKB', 24, 16, 230);
        ctx.font = `${fv.size}px NSKB`;
        ctx.fillStyle = '#1B2B44';
        ctx.textAlign = 'right';
        ctx.fillText(fv.text, px + pw - 40, y);
        ctx.textAlign = 'left';
        if (mark) {
            rr(ctx, px + 24, y - 36, pw - 48, 54, 16);
            setStroke(ctx, '#F25C6E', 3);
            ctx.stroke();
            marks.push([mark, px + pw - 8, y - 9]);
        }
        if (i < rows.length - 1) {
            ctx.beginPath();
            ctx.moveTo(px + 40, y + 30);
            ctx.lineTo(px + pw - 40, y + 30);
            setStroke(ctx, '#EEF3F9', 2);
            ctx.stroke();
        }
    });
    // 보내기 버튼
    rr(ctx, px + 32, py + ph - 110, pw - 64, 72, 22);
    ctx.fillStyle = '#2F7FE0';
    ctx.fill();
    ctx.font = '26px NSKB';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText('보내기', px + pw / 2, py + ph - 64);
    ctx.textAlign = 'left';
    // 캡처 표시 (점선 테두리)
    ctx.save();
    ctx.setLineDash([12, 10]);
    rr(ctx, px - 16, py - 16, pw + 32, ph - 140, 54);
    setStroke(ctx, '#2F7FE0', 3);
    ctx.stroke();
    ctx.restore();
    marks.push([3, px + pw + 8, py + 40]);

    const num = (n, x, y) => {
        ctx.beginPath();
        ctx.arc(x, y, 22, 0, Math.PI * 2);
        ctx.fillStyle = n === 3 ? '#2F7FE0' : '#F25C6E';
        ctx.fill();
        ctx.font = '24px NSKB';
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(n), x, y + 1);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
    };
    for (const [n, x, y] of marks) num(n, x, y);

    // 오른쪽 설명
    const tx = 620;
    ctx.fillStyle = '#2F7FE0';
    ctx.font = '22px NSKB';
    ctx.fillText('SODDU SHOP 입금 안내', tx, 120);
    ctx.fillStyle = '#1B2B44';
    ctx.font = '54px NSKB';
    ctx.fillText('이중창 예시', tx, 186);
    ctx.fillStyle = '#5B6B82';
    ctx.font = '23px NSK';
    ctx.fillText('보내기 버튼을 누르기 전 화면이에요.', tx, 232);

    const steps = [
        [1, '받는 분 이름 확인', `${clip(info.holder, 12)} 님이 맞는지 꼭 확인해 주세요.`],
        [2, '금액 확인', amount ? `${won(amount)}이 맞는지 확인해 주세요.` : '안내받은 금액과 같은지 확인해 주세요.'],
        [3, '이 화면 캡처해서 보내기', '보내기 전에 캡처해서 판매자에게 먼저 보내요.'],
    ];
    steps.forEach(([n, t, d], i) => {
        const y = 320 + i * 120;
        rr(ctx, tx - 10, y - 46, 520, 100, 24);
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.fill();
        num(n, tx + 34, y + 4);
        ctx.fillStyle = '#1B2B44';
        ctx.font = '26px NSKB';
        ctx.fillText(t, tx + 76, y - 2);
        const fd = fit(ctx, d, 'NSK', 20, 15, 420);
        ctx.font = `${fd.size}px NSK`;
        ctx.fillStyle = '#5B6B82';
        ctx.fillText(fd.text, tx + 76, y + 32);
    });
    ctx.fillStyle = '#8AA3C2';
    ctx.font = '18px NSK';
    ctx.fillText('은행 앱마다 화면 모양은 조금씩 달라요.', tx, 700);
    return c.toBuffer('image/png');
}

// ---------- 처리 ----------
async function handle(interaction, { canUse }) {
    // 버튼 (누구나)
    if (interaction.isButton() && interaction.customId.startsWith('dep:')) {
        const [, kind, sellerId, amt] = interaction.customId.split(':');
        const info = getInfo(sellerId);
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
            const buf = await renderExample(info, Number(amt) || 0);
            await interaction.reply({
                flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
                components: [{
                    type: 17,
                    accent_color: ACCENT,
                    components: [
                        { type: 10, content: '### 이중창 예시\n보내기 버튼을 누르기 **전** 화면을 캡처해서 판매자에게 먼저 보내 주세요.' },
                        { type: 12, items: [{ media: { url: 'attachment://example.png' } }] },
                    ],
                }],
                files: [new AttachmentBuilder(buf, { name: 'example.png' })],
            }).catch((e) => console.error('[입금안내] 예시 전송 실패:', e.message));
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
                card(db[interaction.user.id], interaction.user.globalName || interaction.user.username, { sellerId: interaction.user.id, amount: 19000, item: '미리보기' }),
            ],
        });
        return true;
    }

    if (!interaction.isChatInputCommand() || !['입금안내', '입금수정'].includes(interaction.commandName)) return false;
    const { ok } = await canUse(interaction);
    if (!ok) {
        await interaction.reply({ content: '이 명령어는 SODDU SHOP 판매자만 쓸 수 있어요.', flags: MessageFlags.Ephemeral }).catch(() => {});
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
            input('note', '추가 안내 (줄마다 한 문장)', TextInputStyle.Paragraph, (info && info.note) || DEFAULT_NOTE, null, 500, false)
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
        components: [card(info, interaction.user.globalName || interaction.user.username, { sellerId: interaction.user.id, amount, name, item })],
        allowedMentions: { parse: [] },
    });
    return true;
}

module.exports = { commands, handle, renderExample };
