/**
 * 구매로그 사이트(buylog, Express) → 카카오봇 패널로 한 번에 넘어가기
 *
 * 흐름: 버튼 클릭(/kakao) → 디스코드 로그인(처음 한 번 "승인") → 카카오봇 패널에 자동 로그인
 * 구매로그 사이트에 로그인 기능이 없어도 혼자 동작해요. (디스코드 OAuth를 이 파일이 직접 처리)
 *
 * index.js 에 두 줄 추가:
 *   const kakaoSso = require('./kakao-sso');
 *   kakaoSso(app);            // app = express()
 *
 * Railway Variables 에 추가:
 *   SSO_SECRET            카카오봇 서버 .env 의 SSO_SECRET 과 똑같은 값 (긴 랜덤 문자)
 *   KAKAO_PANEL_URL       https://bot.sodx.shop
 *   DISCORD_CLIENT_ID     디스코드 개발자 포털 → 내 봇 → OAuth2 → Client ID
 *   DISCORD_CLIENT_SECRET 같은 곳의 Client Secret
 *   PUBLIC_URL            구매로그 사이트 주소 (예: https://sodx.shop)
 * 디스코드 개발자 포털 → OAuth2 → Redirects 에 추가:
 *   https://sodx.shop/kakao/callback
 */
const crypto = require('crypto');

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function makeTicket(user, secret) {
  const body = Buffer.from(JSON.stringify({
    id: String(user.id),
    name: user.global_name || user.username || '',
    exp: Math.floor(Date.now() / 1000) + 60,          // 60초 안에만 쓸 수 있는 표
    nonce: crypto.randomBytes(12).toString('hex'),    // 한 번만 쓸 수 있게
  }));
  const sig = crypto.createHmac('sha256', secret).update(body).digest();
  return `${b64url(body)}.${b64url(sig)}`;
}

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  const hit = raw.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + '='));
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : '';
}

module.exports = function kakaoSso(app) {
  const {
    SSO_SECRET, KAKAO_PANEL_URL, DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, PUBLIC_URL,
  } = process.env;
  const redirectUri = `${(PUBLIC_URL || '').replace(/\/$/, '')}/kakao/callback`;

  if (!SSO_SECRET || !KAKAO_PANEL_URL || !DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET || !PUBLIC_URL) {
    console.warn('[kakao-sso] 환경변수가 빠져 있어서 /kakao 버튼이 동작하지 않아요');
  }

  // 1) 버튼이 여기로 연결됨
  app.get('/kakao', (req, res) => {
    const state = crypto.randomBytes(16).toString('hex');
    res.setHeader('Set-Cookie', `kakao_state=${state}; Max-Age=600; Path=/kakao; HttpOnly; Secure; SameSite=Lax`);
    const url = new URL('https://discord.com/oauth2/authorize');
    url.searchParams.set('client_id', DISCORD_CLIENT_ID);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', 'identify');
    url.searchParams.set('state', state);
    url.searchParams.set('prompt', 'none');           // 한 번 승인했으면 다음부턴 바로 통과
    res.redirect(url.toString());
  });

  // 2) 디스코드 로그인 끝나고 돌아오는 곳
  app.get('/kakao/callback', async (req, res) => {
    try {
      const { code, state } = req.query;
      if (!code || !state || state !== readCookie(req, 'kakao_state')) {
        return res.status(400).send('접속이 만료됐어요. 구매로그 사이트에서 버튼을 다시 눌러 주세요.');
      }
      const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: DISCORD_CLIENT_ID,
          client_secret: DISCORD_CLIENT_SECRET,
          grant_type: 'authorization_code',
          code: String(code),
          redirect_uri: redirectUri,
        }),
      });
      const token = await tokenRes.json();
      if (!token.access_token) throw new Error('디스코드 토큰 실패');
      const meRes = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${token.access_token}` } });
      const user = await meRes.json();
      if (!user.id) throw new Error('디스코드 유저 정보 실패');

      const ticket = makeTicket(user, SSO_SECRET);
      res.setHeader('Set-Cookie', 'kakao_state=; Max-Age=0; Path=/kakao');
      res.redirect(`${KAKAO_PANEL_URL.replace(/\/$/, '')}/sso?t=${ticket}`);
    } catch (e) {
      console.error('[kakao-sso]', e);
      res.status(500).send('카카오봇 패널로 넘어가지 못했어요. 잠시 뒤 다시 눌러 주세요.');
    }
  });
};

module.exports.makeTicket = makeTicket;
