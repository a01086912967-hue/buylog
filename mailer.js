// 이메일 보내기 (회원가입 인증번호 / 비밀번호 찾기)
// - Resend(https://resend.com) API를 HTTPS로 써요. Railway는 일반 메일 포트(SMTP)를 막는 경우가 많아서 이 방식이 안전해요.
// 환경변수 (Railway > Variables)
//   RESEND_API_KEY : Resend 에서 발급한 API 키 (re_로 시작)
//   MAIL_FROM      : 보내는 사람. 예) SODDU SHOP <no-reply@sodx.shop>  (Resend에서 sodx.shop 도메인 인증 필요)
// 키가 없으면 메일 대신 Railway 로그(Deploy Logs)에 인증번호를 찍어줘요. (테스트용)

const crypto = require('crypto');

const codes = new Map(); // `${purpose}:${email}` -> { hash, exp, tries, sentTs }
const tokens = new Map(); // token -> { email, purpose, exp }

const normEmail = (e) => String(e || '').trim().toLowerCase();
const validEmail = (e) => /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i.test(e) && e.length <= 254;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function template(title, lead, code, foot) {
    return `<!doctype html><html><body style="margin:0;background:#EAF4FD;font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;padding:32px 12px">
<table role="presentation" width="100%" style="max-width:460px;margin:0 auto;background:#fff;border-radius:24px;padding:32px 28px"><tr><td>
<div style="font-weight:800;font-size:18px;color:#1B2B44">SODDU SHOP</div>
<h1 style="font-size:22px;color:#1B2B44;margin:22px 0 8px">${title}</h1>
<p style="color:#5B6B82;font-size:15px;line-height:1.7;margin:0 0 22px">${lead}</p>
<div style="background:#EAF4FD;border-radius:18px;padding:20px;text-align:center;font-size:34px;font-weight:800;letter-spacing:10px;color:#1E63B8">${code}</div>
<p style="color:#8AA3C2;font-size:13px;line-height:1.7;margin:22px 0 0">${foot}</p>
</td></tr></table></body></html>`;
}

async function sendMail(to, subject, html, textFallback) {
    const key = process.env.RESEND_API_KEY;
    if (!key) {
        console.log(`[메일] RESEND_API_KEY 가 없어서 로그로 대신 보여줘요 → ${to}: ${textFallback}`);
        return;
    }
    const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: process.env.MAIL_FROM || 'SODDU SHOP <onboarding@resend.dev>', to: [to], subject, html }),
    });
    if (!r.ok) {
        const t = await r.text().catch(() => '');
        console.error('[메일] 보내기 실패:', r.status, t.slice(0, 300));
        throw new Error('메일을 보내지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
}

// 인증번호 보내기 (같은 이메일은 60초에 한 번)
async function sendCode(email, purpose) {
    const k = `${purpose}:${email}`;
    const old = codes.get(k);
    if (old && old.sentTs > Date.now() - 60 * 1000) {
        const left = Math.ceil((old.sentTs + 60 * 1000 - Date.now()) / 1000);
        const e = new Error(`${left}초 뒤에 다시 보낼 수 있어요.`);
        e.code = 429;
        throw e;
    }
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    codes.set(k, { hash: sha(`${k}:${code}`), exp: Date.now() + 5 * 60 * 1000, tries: 0, sentTs: Date.now() });
    const signup = purpose === 'signup';
    await sendMail(
        email,
        `[SODDU SHOP] ${signup ? '회원가입' : '비밀번호 찾기'} 인증번호 ${code}`,
        template(
            signup ? '이메일 인증번호예요' : '비밀번호 찾기 인증번호예요',
            signup ? 'SODDU SHOP 회원가입 화면에 아래 인증번호 6자리를 입력해 주세요.' : '비밀번호를 다시 정하려면 아래 인증번호 6자리를 입력해 주세요.',
            code,
            '인증번호는 5분 동안만 쓸 수 있어요.<br>직접 요청하지 않았다면 이 메일은 무시해 주세요.'
        ),
        `인증번호 ${code}`
    );
}

// 인증번호 확인 → 30분짜리 확인 토큰
function verifyCode(email, purpose, code) {
    const k = `${purpose}:${email}`;
    const c = codes.get(k);
    if (!c || c.exp < Date.now()) return { error: '인증번호가 만료됐어요. 다시 받아 주세요.' };
    if (c.tries >= 5) return { error: '5번 틀려서 인증번호가 막혔어요. 다시 받아 주세요.' };
    if (!crypto.timingSafeEqual(Buffer.from(c.hash), Buffer.from(sha(`${k}:${String(code).trim()}`)))) {
        c.tries++;
        return { error: `인증번호가 맞지 않아요. (${5 - c.tries}번 남음)` };
    }
    codes.delete(k);
    const token = crypto.randomBytes(24).toString('hex');
    tokens.set(token, { email, purpose, exp: Date.now() + 30 * 60 * 1000 });
    return { token };
}
function useToken(token, purpose, consume = true) {
    const t = tokens.get(String(token || ''));
    if (!t || t.purpose !== purpose || t.exp < Date.now()) return null;
    if (consume) tokens.delete(String(token));
    return t.email;
}
setInterval(() => {
    const now = Date.now();
    for (const [k, v] of codes) if (v.exp < now - 60 * 1000) codes.delete(k);
    for (const [k, v] of tokens) if (v.exp < now) tokens.delete(k);
}, 10 * 60 * 1000).unref();

module.exports = { normEmail, validEmail, sendCode, verifyCode, useToken };
