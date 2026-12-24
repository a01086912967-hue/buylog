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
// 이중창 인증 = 송금을 마친 뒤 앱 전환 화면에서 [디스코드 대화]와 [은행 앱 송금 완료]가 함께 보이게 캡처한 사진
// 목적: 다른 사람이 입금하는 3자 입금(대리 입금)을 막아요.
async function renderExample(info, amount) {
    ensureFonts();
    const W = 1200, H = 760;
    const c = createCanvas(W, H);
    const ctx = c.getContext('2d');
    const amt = amount ? won(amount) : '19,000원';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';

    // 전체 배경
    let g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#F3F8FE');
    g.addColorStop(1, '#E3EFFC');
    rr(ctx, 0, 0, W, H, 40);
    ctx.fillStyle = g;
    ctx.fill();

    // ----- 휴대폰 (일반적인 폰 비율 약 9:19.5) - 실제 앱 전환 화면 느낌 -----
    const px = 70, py = 24, pw = 330, ph = 712;
    ctx.save();
    ctx.shadowColor = 'rgba(27,43,68,0.28)'; ctx.shadowBlur = 44; ctx.shadowOffsetY = 16;
    rr(ctx, px - 11, py - 11, pw + 22, ph + 22, 60);
    ctx.fillStyle = '#20242C';
    ctx.fill();
    ctx.restore();
    rr(ctx, px - 11, py - 11, pw + 22, ph + 22, 60);
    setStroke(ctx, '#3A404B', 2);
    ctx.stroke();

    ctx.save();
    rr(ctx, px, py, pw, ph, 50);
    ctx.clip();
    // 배경화면: 흐린 하늘 + 빛 번짐 (앱 전환 화면은 배경이 흐려져 보여요)
    g = ctx.createLinearGradient(px, py, px, py + ph);
    g.addColorStop(0, '#8FB7E6');
    g.addColorStop(0.45, '#6F9BD3');
    g.addColorStop(1, '#3E5F95');
    ctx.fillStyle = g;
    ctx.fillRect(px, py, pw, ph);
    const blob = (x, y, r, col) => { const rg = ctx.createRadialGradient(x, y, 0, x, y, r); rg.addColorStop(0, col); rg.addColorStop(1, 'rgba(255,255,255,0)'); ctx.fillStyle = rg; ctx.fillRect(x - r, y - r, r * 2, r * 2); };
    blob(px + 40, py + 90, 230, 'rgba(255,255,255,0.5)');
    blob(px + pw - 20, py + 330, 180, 'rgba(190,220,255,0.35)');
    blob(px + 80, py + ph - 40, 220, 'rgba(120,170,235,0.45)');
    ctx.fillStyle = 'rgba(10,20,40,0.12)';
    ctx.fillRect(px, py, pw, ph);

    // 상태 표시줄 (시간 · 신호 · 와이파이 · 배터리)
    ctx.fillStyle = '#ffffff';
    ctx.font = '17px NSKB';
    ctx.fillText('9:41', px + 34, py + 38);
    for (let i = 0; i < 4; i++) { rr(ctx, px + pw - 102 + i * 6, py + 33 - (i + 1) * 3, 4, (i + 1) * 3, 1); ctx.fill(); }
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.2; ctx.lineCap = 'round';
    for (const r of [10, 6]) { ctx.beginPath(); ctx.arc(px + pw - 64, py + 34, r, Math.PI * 1.25, Math.PI * 1.75); ctx.stroke(); }
    ctx.beginPath(); ctx.arc(px + pw - 64, py + 33, 1.8, 0, 7); ctx.fill();
    rr(ctx, px + pw - 50, py + 24, 26, 13, 4); setStroke(ctx, 'rgba(255,255,255,0.9)', 1.5); ctx.stroke();
    rr(ctx, px + pw - 48, py + 26, 17, 9, 2.5); ctx.fillStyle = '#fff'; ctx.fill();
    // 다이내믹 아일랜드
    rr(ctx, px + pw / 2 - 52, py + 14, 104, 31, 16);
    ctx.fillStyle = '#05070B';
    ctx.fill();

    // 앱 아이콘 (실제 앱 로고 대신 깔끔한 기본 아이콘)
    const appIcon = (x, y, kind) => {
        const s = 34;
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.18)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
        rr(ctx, x, y, s, s, 9);
        const ig = ctx.createLinearGradient(x, y, x, y + s);
        if (kind === 'chat') { ig.addColorStop(0, '#6C7BF5'); ig.addColorStop(1, '#4F5DDD'); }
        else { ig.addColorStop(0, '#3D95F5'); ig.addColorStop(1, '#1F6FD8'); }
        ctx.fillStyle = ig;
        ctx.fill();
        ctx.restore();
        ctx.fillStyle = '#ffffff';
        if (kind === 'chat') {
            // 말풍선 + 점 세 개
            rr(ctx, x + 7, y + 8.5, 20, 14.5, 7); ctx.fill();
            ctx.beginPath(); ctx.moveTo(x + 11, y + 21); ctx.lineTo(x + 9.5, y + 26.5); ctx.lineTo(x + 16, y + 22.5); ctx.closePath(); ctx.fill();
            ctx.fillStyle = '#5463E6';
            for (const dx of [12.3, 17, 21.7]) { ctx.beginPath(); ctx.arc(x + dx, y + 15.8, 1.7, 0, 7); ctx.fill(); }
        } else {
            // 은행 건물 (지붕 + 기둥 3개 + 바닥)
            ctx.beginPath(); ctx.moveTo(x + 7, y + 13.5); ctx.lineTo(x + 17, y + 7); ctx.lineTo(x + 27, y + 13.5); ctx.closePath(); ctx.fill();
            for (const dx of [9.5, 15.5, 21.5]) { rr(ctx, x + dx, y + 15.5, 3, 9, 1); ctx.fill(); }
            rr(ctx, x + 7, y + 26, 20, 3, 1.5); ctx.fill();
        }
    };
    const label = (x, y, t) => {
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.25)'; ctx.shadowBlur = 4;
        ctx.font = '16px NSKB'; ctx.fillStyle = '#ffffff'; ctx.fillText(t, x + 42, y + 23);
        ctx.restore();
    };
    const avatar = (x, y, r, c1, c2, initial) => {
        const ag = ctx.createLinearGradient(x - r, y - r, x + r, y + r);
        ag.addColorStop(0, c1); ag.addColorStop(1, c2);
        ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = ag; ctx.fill();
        ctx.fillStyle = '#fff'; ctx.font = `${Math.round(r)}px NSKB`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(initial, x, y + 1); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    };

    // 뒤쪽 카드: 디스코드 대화 (밝은 테마)
    const ax = px + 16, ay = py + 176, aw = 196, ah = 452;
    appIcon(ax, ay - 46, 'chat');
    label(ax, ay - 46, '디스코드');
    ctx.save();
    ctx.shadowColor = 'rgba(10,25,55,0.3)'; ctx.shadowBlur = 26; ctx.shadowOffsetY = 8;
    rr(ctx, ax, ay, aw, ah, 30);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.restore();
    ctx.save();
    rr(ctx, ax, ay, aw, ah, 30);
    ctx.clip();
    // 상단 바
    ctx.fillStyle = '#F7F7F9'; ctx.fillRect(ax, ay, aw, 52);
    ctx.strokeStyle = '#4B5262'; ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(ax + 22, ay + 20); ctx.lineTo(ax + 16, ay + 27); ctx.lineTo(ax + 22, ay + 34); ctx.stroke();
    ctx.font = '15px NSKB'; ctx.fillStyle = '#80848E'; ctx.fillText('#', ax + 32, ay + 32);
    ctx.fillStyle = '#2E3338'; ctx.fillText('구매-티켓', ax + 45, ay + 32);
    ctx.fillStyle = '#E3E5E8'; ctx.fillRect(ax, ay + 52, aw, 1);
    // 메시지
    const msg = (y, name, color, av, lines, time) => {
        avatar(ax + 26, y + 12, 13, av[0], av[1], name.slice(0, 1));
        ctx.font = '13px NSKB'; ctx.fillStyle = color; ctx.fillText(name, ax + 46, y + 9);
        const nw = ctx.measureText(name).width;
        ctx.font = '10px NSK'; ctx.fillStyle = '#9A9FA8'; ctx.fillText(time, ax + 50 + nw, y + 9);
        lines.forEach((l, i) => { ctx.font = '14px NSK'; ctx.fillStyle = '#2E3338'; ctx.fillText(l, ax + 46, y + 31 + i * 21); });
    };
    msg(ay + 74, '판매자', '#C0478A', ['#F7A6C9', '#D9669B'], ['입금 후', '이중창 인증', '부탁해요'], '오후 2:41');
    msg(ay + 178, '구매자', '#4F5DD8', ['#A9B6FF', '#6C7BF5'], ['입금했어요', '이중창 인증', '보내요'], '오후 2:43');
    // 입력창
    ctx.fillStyle = '#F2F3F5';
    rr(ctx, ax + 12, ay + ah - 54, aw - 24, 38, 19); ctx.fill();
    ctx.beginPath(); ctx.arc(ax + 31, ay + ah - 35, 11, 0, 7); ctx.fillStyle = '#E3E5E8'; ctx.fill();
    ctx.strokeStyle = '#6D7380'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(ax + 31, ay + ah - 41); ctx.lineTo(ax + 31, ay + ah - 29); ctx.moveTo(ax + 25, ay + ah - 35); ctx.lineTo(ax + 37, ay + ah - 35); ctx.stroke();
    ctx.font = '12px NSK'; ctx.fillStyle = '#9A9FA8'; ctx.fillText('#구매-티켓에 메시지', ax + 48, ay + ah - 31);
    ctx.restore();

    // 앞쪽 카드: 은행 앱 송금 완료 (오른쪽이 화면 밖으로 살짝 나가요)
    const bx = px + 148, by = py + 150, bw = 214, bh = 504;
    appIcon(bx, by - 46, 'bank');
    label(bx, by - 46, '은행 앱');
    ctx.save();
    ctx.shadowColor = 'rgba(10,25,55,0.34)'; ctx.shadowBlur = 32; ctx.shadowOffsetY = 10;
    rr(ctx, bx, by, bw, bh, 30);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = '#4B5262'; ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(bx + 24, by + 22); ctx.lineTo(bx + 18, by + 29); ctx.lineTo(bx + 24, by + 36); ctx.stroke();
    const cx = bx + 92;
    const cg = ctx.createLinearGradient(cx, by + 118, cx, by + 182);
    cg.addColorStop(0, '#4A9BF7'); cg.addColorStop(1, '#2672E0');
    ctx.beginPath(); ctx.arc(cx, by + 150, 31, 0, 7); ctx.fillStyle = cg; ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 6.5;
    ctx.beginPath(); ctx.moveTo(cx - 13, by + 151); ctx.lineTo(cx - 3, by + 161); ctx.lineTo(cx + 15, by + 140); ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#191F28';
    const f1 = fit(ctx, `${clip(info.holder, 10)}님에게`, 'NSKB', 19, 13, 150);
    ctx.font = `${f1.size}px NSKB`; ctx.fillText(f1.text, cx, by + 226);
    const f2 = fit(ctx, `${amt}을`, 'NSKB', 19, 13, 150);
    ctx.font = `${f2.size}px NSKB`; ctx.fillText(f2.text, cx, by + 253);
    ctx.font = '19px NSKB'; ctx.fillText('보냈어요', cx, by + 280);
    rr(ctx, cx - 44, by + 298, 88, 28, 9); ctx.fillStyle = '#F2F4F6'; ctx.fill();
    ctx.font = '12.5px NSK'; ctx.fillStyle = '#6B7684'; ctx.fillText('메모 남기기', cx, by + 317);
    rr(ctx, bx + 14, by + bh - 82, 156, 46, 13); ctx.fillStyle = '#3182F6'; ctx.fill();
    ctx.font = '15px NSKB'; ctx.fillStyle = '#fff'; ctx.fillText('확인', cx, by + bh - 53);
    ctx.font = '11px NSK'; ctx.fillStyle = '#8B95A1'; ctx.fillText('수수료 0원', cx, by + bh - 18);
    ctx.textAlign = 'left';

    // 홈 인디케이터
    rr(ctx, px + pw / 2 - 66, py + ph - 14, 132, 5, 3);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fill();
    ctx.restore(); // 폰 화면 clip 끝

    const num = (n, x, y, r = 17) => {
        ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = '#2F7FE0'; ctx.fill();
        ctx.font = `${Math.round(r * 1.05)}px NSKB`; ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(n), x, y + 1); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    };

    // ----- 오른쪽 설명 -----
    const tx = 480;
    ctx.fillStyle = '#1B2B44'; ctx.font = '56px NSKB';
    ctx.fillText('이중창 인증', tx, 140);
    ctx.fillStyle = '#5B6B82'; ctx.font = '23px NSK';
    ctx.fillText('송금을 마친 뒤 앱 전환 화면에서', tx, 190);
    ctx.fillText('디스코드와 은행 앱을 함께 캡처해 주세요.', tx, 222);

    const steps = [
        [1, '앱 아이콘 두 개가 보이게', '디스코드와 은행 앱 아이콘이 모두 보여야 해요.'],
        [2, '대화 내용이 보이게', '판매자와 나눈 디스코드 대화가 보여야 해요.'],
        [3, '송금 내용이 보이게', '받는 분 이름과 금액이 보이는 완료 화면이에요.'],
    ];
    steps.forEach(([n, t, d], i) => {
        const y = 300 + i * 112;
        rr(ctx, tx - 8, y - 46, 660, 96, 24);
        ctx.fillStyle = 'rgba(255,255,255,0.88)'; ctx.fill();
        num(n, tx + 34, y + 2, 21);
        ctx.fillStyle = '#1B2B44'; ctx.font = '26px NSKB'; ctx.fillText(t, tx + 74, y - 3);
        ctx.font = '19px NSK'; ctx.fillStyle = '#5B6B82'; ctx.fillText(d, tx + 74, y + 30);
    });
    rr(ctx, tx - 8, 640, 660, 64, 20);
    ctx.fillStyle = 'rgba(47,127,224,0.1)'; ctx.fill();
    ctx.font = '20px NSKB'; ctx.fillStyle = '#1E63B8';
    ctx.fillText('대리 입금(3자 입금)을 막기 위한 확인이에요.', tx + 18, 680);
    return c.toBuffer('image/png');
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
                        { type: 10, content: '### 이중창 인증 예시\n송금을 마친 뒤 화면 아래에서 위로 쓸어 올려 **앱 전환 화면**을 열고, 디스코드와 은행 앱이 함께 보이게 캡처해 주세요.\n-# 앱 아이콘 두 개 · 디스코드 대화 · 송금 완료 내용이 모두 보여야 해요.' },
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

module.exports = { commands, handle, renderExample };
