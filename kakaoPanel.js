// 카카오봇 패널로 넘어가기 (대시보드 "카카오봇 패널" 버튼 → /kakao)
// - 이 사이트에 로그인 + 디스코드 연결된 계정이면, 60초짜리 서명된 입장권을 만들어서
//   카카오봇 사이트(/sso)로 보내요. 카카오봇 사이트는 그 디스코드 계정으로 자동 로그인해요.
// - 카카오봇 사이트가 아직 준비 전이면(환경변수 없음) "준비 중" 화면을 보여줘요.
//
// 환경변수 (Railway > Variables)
//   KAKAO_PANEL_URL : 카카오봇 사이트 주소 (예: https://bot.sodx.shop)
//   SSO_SECRET      : 카카오봇 서버 .env 의 SSO_SECRET 과 똑같은 긴 랜덤 값

const crypto = require('crypto');

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function makeTicket(account, secret) {
    const body = Buffer.from(
        JSON.stringify({
            id: String(account.discordId),
            name: account.discordName || account.name || account.username || '',
            exp: Math.floor(Date.now() / 1000) + 60, // 60초 안에만
            nonce: crypto.randomBytes(12).toString('hex'), // 한 번만
        })
    );
    const sig = crypto.createHmac('sha256', secret).update(body).digest();
    return `${b64url(body)}.${b64url(sig)}`;
}

const page = (title, msg, btn) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#EAF4FD;font-family:-apple-system,'Pretendard','Noto Sans KR',sans-serif;color:#1B2B44;padding:20px;box-sizing:border-box}
.c{background:#fff;border-radius:28px;padding:34px 28px;max-width:420px;width:100%;text-align:center;animation:r .6s cubic-bezier(.22,1,.36,1) both}
.cl{width:84px;height:54px;margin:0 auto 16px;animation:f 4s ease-in-out infinite}
h1{font-size:22px;margin:0 0 8px}p{color:#5B6B82;line-height:1.6;margin:0 0 22px;font-size:15px}
a{display:inline-flex;gap:8px;align-items:center;justify-content:center;text-decoration:none;font-weight:700;border-radius:16px;padding:13px 20px;margin:4px;transition:transform .45s cubic-bezier(.34,1.56,.64,1)}
a:hover{transform:translateY(-2px)}a:active{transform:scale(.95);transition-duration:.12s}
.p{background:#2F7FE0;color:#fff;box-shadow:0 8px 20px rgba(47,127,224,.25)}.s{background:#EAF4FD;color:#1E63B8}
@keyframes r{from{opacity:0;transform:translateY(14px) scale(.98)}to{opacity:1;transform:none}}@keyframes f{50%{transform:translateY(-6px)}}
</style></head><body><div class="c">
<svg class="cl" viewBox="0 0 84 54" aria-hidden="true"><path d="M18 50h48a14 14 0 0 0 0-28 20 20 0 0 0-38-6 15 15 0 0 0-10 34z" fill="#DCEAFB"/></svg>
<h1>${title}</h1><p>${msg}</p>${btn || ''}<a class="s" href="/">대시보드로 돌아가기</a></div></body></html>`;

// web.js 라우터에서 호출: 처리했으면 true
function handle(req, res, { sessionAccount, send, discordLogin }) {
    const acc = sessionAccount(req);
    if (!acc) return send(res, 302, '', { Location: '/#/' });

    const panel = String(process.env.KAKAO_PANEL_URL || '').replace(/\/+$/, '');
    const secret = process.env.SSO_SECRET || '';
    if (!panel || !secret) {
        return send(res, 200, page('카카오봇 패널 준비 중', '카카오톡 오픈채팅 봇 패널을 열심히 만들고 있어요.<br>조금만 기다려 주세요!'));
    }
    if (!acc.discordId) {
        return send(
            res,
            200,
            page(
                '디스코드 연결이 필요해요',
                '카카오봇 패널은 디스코드 계정으로 들어가요.<br>먼저 내 계정에 디스코드를 연결해 주세요.',
                discordLogin ? '<a class="p" href="/link/discord">디스코드 연결하기</a>' : ''
            )
        );
    }
    return send(res, 302, '', { Location: `${panel}/sso?t=${makeTicket(acc, secret)}` });
}

module.exports = { handle, makeTicket };
