// 진행자 모집 패널 (디스코드)
// - /진행자패널            : 지금 채널에 패널을 새로 올려요
// - /진행자패널 메시지아이디 : 이미 있는 봇 메시지를 이 패널로 바꿔요
// - 모집 기간(대시보드 > 진행자 신청 관리)이 바뀌거나 시작·마감 시각이 되면 패널이 알아서 갱신돼요.
//
// 사이트 주소: PUBLIC_URL (없으면 Railway 기본 주소)

const fs = require('fs');
const path = require('path');
const {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ContainerBuilder,
    TextDisplayBuilder,
    SeparatorBuilder,
    SectionBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags,
    ChannelType,
} = require('discord.js');
const store = require('./store');
const apply = require('./apply');

const FILE = path.join(store.DATA_DIR, 'apply-panels.json');
const PINK = 0xffb6c1;

let client = null;
let isAdmin = () => false;
let panels = []; // [{ channelId, messageId }]

function siteUrl() {
    if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
    if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
    return null;
}

function load() {
    try {
        if (fs.existsSync(FILE)) panels = JSON.parse(fs.readFileSync(FILE, 'utf8')).panels || [];
    } catch (e) {
        console.error('[진행자 패널] 목록을 못 읽었어요:', e.message);
    }
}
function save() {
    try {
        fs.writeFileSync(`${FILE}.tmp`, JSON.stringify({ panels }));
        fs.renameSync(`${FILE}.tmp`, FILE);
    } catch (e) {
        console.error('[진행자 패널] 저장 실패:', e.message);
    }
}

const ts = (ms) => Math.floor(ms / 1000);
function statusLine() {
    const r = apply.recruitInfo();
    if (r.state === 'open') return r.end ? `**모집 중** · <t:${ts(r.end)}:f> 마감 (<t:${ts(r.end)}:R>)` : '**모집 중**';
    if (r.state === 'soon') return `**모집 예정** · <t:${ts(r.start)}:f> 시작 (<t:${ts(r.start)}:R>)`;
    return '**지금은 모집 기간이 아니에요**\n-# 다음 모집이 열리면 이 메시지에 바로 표시돼요';
}

// 예전 디자인 (지금은 안 써요)
function buildPanelOld() {
    const open = apply.isOpen();
    const url = siteUrl();
    const sep = () => new SeparatorBuilder();
    const text = (t) => new TextDisplayBuilder().setContent(t);

    let applyBtn;
    if (url) {
        applyBtn = new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setURL(`${url}/#/apply`)
            .setLabel(open ? '접수하기' : '접수 마감')
            .setDisabled(!open);
    } else {
        applyBtn = new ButtonBuilder().setStyle(ButtonStyle.Secondary).setCustomId('apppanel_noweb').setLabel('접수하기').setDisabled(!open);
    }

    return new ContainerBuilder()
        .setAccentColor(PINK)
        .addTextDisplayComponents(text('## 진행자 모집\n-# SODDU SHOP에서 함께 판매할 진행자를 찾고 있어요'))
        .addSeparatorComponents(sep())
        .addTextDisplayComponents(text(statusLine()))
        .addSeparatorComponents(sep())
        .addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(text('**웹에서 접수하기**\n-# 신청서와 본인 확인 자료를 한 번에 제출해요 · PC, 모바일 모두 가능'))
                .setButtonAccessory(applyBtn),
            new SectionBuilder()
                .addTextDisplayComponents(text('**준비할 자료**\n-# 전화번호·계좌 확인 자료, 가족관계증명서, 납세증명서'))
                .setButtonAccessory(new ButtonBuilder().setStyle(ButtonStyle.Secondary).setCustomId('apppanel_info').setLabel('자세히')),
            new SectionBuilder()
                .addTextDisplayComponents(text('**내 신청 현황**\n-# 검토 중인지, 승인됐는지 바로 확인해요'))
                .setButtonAccessory(new ButtonBuilder().setStyle(ButtonStyle.Secondary).setCustomId('apppanel_status').setLabel('확인'))
        )
        .addSeparatorComponents(sep())
        .addTextDisplayComponents(text('-# 제출한 자료는 암호화해서 보관하고, 진행자 기간이 끝나면 자동으로 파기돼요'));
}

// /진행자패널도 '진행자 신청 센터' 패널(seller.js)과 똑같은 디자인을 써요
const buildPanel = () => require('./seller').mainPanel();
const panelPayload = () => ({ components: [buildPanel()], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });

// ---------- 갱신 ----------
let refreshT = null;
function scheduleRefresh() {
    if (refreshT) clearTimeout(refreshT);
    refreshT = setTimeout(() => {
        refreshT = null;
        refreshAll().catch((e) => console.error('[진행자 패널] 갱신 오류:', e.message));
    }, 1500);
}
async function refreshAll() {
    if (!client) return;
    let changed = false;
    for (const p of [...panels]) {
        try {
            const ch = await client.channels.fetch(p.channelId);
            const msg = await ch.messages.fetch(p.messageId);
            await msg.edit({ components: [buildPanel()], allowedMentions: { parse: [] } });
        } catch (e) {
            // 메시지나 채널이 지워졌으면 목록에서 빼요
            if (e.code === 10008 || e.code === 10003) {
                panels = panels.filter((x) => x !== p);
                changed = true;
            } else console.error('[진행자 패널] 수정 실패:', e.message);
        }
    }
    if (changed) save();
}

// ---------- 명령어 ----------
function commands() {
    return [
        new SlashCommandBuilder()
            .setName('진행자패널')
            .setDescription('진행자 모집 패널을 올리거나, 이미 있는 봇 메시지를 패널로 바꿔요')
            .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
            .addStringOption((o) => o.setName('메시지아이디').setDescription('바꿀 기존 메시지 ID 또는 링크 (비우면 새로 올려요)').setRequired(false))
            .addChannelOption((o) =>
                o.setName('채널').setDescription('메시지가 있는(올릴) 채널 (비우면 지금 채널)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(false)
            ),
    ];
}

const STATUS_TEXT = { pending: '검토 중이에요. 결과는 디스코드 DM으로 알려드려요.', approved: '승인됐어요.', rejected: '이번에는 함께하기 어려워요.' };

async function handle(interaction) {
    if (interaction.isChatInputCommand() && interaction.commandName === '진행자패널') {
        if (!isAdmin(interaction.member)) {
            await interaction.reply({ content: '관리자만 쓸 수 있어요.', flags: MessageFlags.Ephemeral });
            return true;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const channel = interaction.options.getChannel('채널') || interaction.channel;
        const raw = (interaction.options.getString('메시지아이디') || '').trim();
        try {
            let msg;
            if (raw) {
                const id = (raw.match(/(\d{15,25})\/?$/) || [])[1];
                if (!id) { await interaction.editReply('메시지 ID를 읽지 못했어요. 메시지 우클릭 > ID 복사로 넣어 주세요.'); return true; }
                msg = await channel.messages.fetch(id).catch(() => null);
                if (!msg) { await interaction.editReply(`${channel} 채널에서 그 메시지를 못 찾았어요. 채널도 같이 골라 주세요.`); return true; }
                if (msg.author.id !== client.user.id) { await interaction.editReply('봇이 보낸 메시지만 바꿀 수 있어요.'); return true; }
                await msg.edit({ content: null, embeds: [], attachments: [], ...panelPayload() });
            } else {
                msg = await channel.send(panelPayload());
            }
            if (!panels.some((p) => p.messageId === msg.id)) {
                panels.push({ channelId: msg.channelId, messageId: msg.id });
                save();
            }
            const note = siteUrl() ? '' : '\n사이트 주소(PUBLIC_URL)가 없어서 접수하기 버튼이 링크로 연결되지 않아요.';
            await interaction.editReply(`${raw ? '패널로 바꿨어요' : '패널을 올렸어요'}: ${msg.url}\n모집 기간이 바뀌면 자동으로 갱신돼요.${note}`);
        } catch (e) {
            console.error('[진행자 패널] 실패:', e);
            await interaction.editReply(`패널을 만들지 못했어요: ${e.message}`).catch(() => {});
        }
        return true;
    }

    if (!interaction.isButton() || !interaction.customId.startsWith('apppanel_')) return false;

    if (interaction.customId === 'apppanel_info') {
        const url = siteUrl();
        await interaction.reply({
            flags: MessageFlags.Ephemeral,
            content:
                '### 준비할 자료\n' +
                '**전화번호 확인** · 본인 명의 번호가 보이는 설정 화면 녹화본 또는 사진\n' +
                '**계좌 확인** · 예금주·은행·계좌번호가 보이는 은행 앱 화면 녹화본 또는 사진\n' +
                '**가족관계증명서** · 정부24 또는 대법원 전자가족관계등록시스템에서 일반 증명서로 발급\n' +
                '**납세증명서** · 홈택스(국세) 또는 정부24·위택스(지방세)에서 발급\n\n' +
                '-# 두 증명서는 주민등록번호 뒷자리를 비공개로 발급해 주세요. 사진 또는 PDF, 발급일 7일 이내.\n' +
                '-# 서류는 진행자 기간 동안만 보관하고, 거절되거나 기간이 끝나면 바로 파기해요.' +
                (url ? `\n\n[개인정보처리방침](${url}/#/privacy) · [진행자 운영정책](${url}/#/seller-policy)` : ''),
        });
        return true;
    }

    if (interaction.customId === 'apppanel_status') {
        const s = apply.statusByDiscord(interaction.user.id);
        let content;
        if (!s) content = apply.isOpen() ? '아직 신청한 내역이 없어요. 패널의 접수하기 버튼으로 신청해 주세요.' : '아직 신청한 내역이 없어요.';
        else {
            content = `**${STATUS_TEXT[s.status] || s.status}**\n-# <t:${ts(s.ts)}:f> 신청`;
            if (s.status === 'approved' && s.sellerUntil) content += `\n진행자 기간: <t:${ts(s.sellerUntil)}:D>까지`;
        }
        await interaction.reply({ content, flags: MessageFlags.Ephemeral });
        return true;
    }

    if (interaction.customId === 'apppanel_noweb') {
        await interaction.reply({ content: '사이트 주소가 아직 설정되지 않았어요. 관리자에게 알려 주세요.', flags: MessageFlags.Ephemeral });
        return true;
    }
    return false;
}

function init(c, opts = {}) {
    client = c;
    if (opts.isAdmin) isAdmin = opts.isAdmin;
    load();
    apply.setClient(c);
    apply.onChange(scheduleRefresh);
    scheduleRefresh(); // 재시작하면 한 번 새로 그려요
}

module.exports = { init, commands, handle, buildPanel };
