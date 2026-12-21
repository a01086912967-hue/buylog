// 양말 걸기 GIF - 트리에 내 양말(이름표 달린)이 걸리는 애니메이션
const path = require('path');
const fs = require('fs');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
const { GIFEncoder, quantize, applyPalette } = require('gifenc');

const W = 360;
const H = 360;
const FONT = 'SockKR';
let fontReady = false;

function ensureFont() {
  if (fontReady) return;
  const file = fs.readdirSync(__dirname).find((f) => /^NotoSansKR-Bold.*\.otf$/i.test(f));
  if (file) GlobalFonts.registerFromPath(path.join(__dirname, file), FONT);
  fontReady = true;
}

// 항상 같은 눈 위치 (고정 난수)
function rng(seed) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647);
}
const rand = rng(1225);
const SNOW = Array.from({ length: 55 }, () => ({
  x: rand() * W, y: rand() * H, r: 0.8 + rand() * 2, v: 2 + rand() * 3, d: rand() * Math.PI * 2,
}));
const LIGHTS = [
  [180, 95], [160, 128], [202, 132], [146, 170], [180, 178], [218, 172],
  [130, 215], [162, 226], [200, 228], [236, 214], [120, 262], [180, 266], [244, 258],
];
const LIGHT_COLORS = ['#ffd84d', '#ff5a5a', '#6fd3ff', '#ffffff', '#ff9de2'];
const ORNAMENTS = [[170, 150, '#e74c3c'], [195, 200, '#f1c40f'], [150, 245, '#3498db'], [210, 248, '#e74c3c']];

const HOOK = { x: 238, y: 206 }; // 양말 거는 가지 끝

const ease = (t) => 1 - Math.pow(1 - t, 3);

function drawScene(ctx, f) {
  // 밤하늘
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#0b1d3a');
  g.addColorStop(1, '#23497f');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // 달
  ctx.fillStyle = '#fff6d5';
  ctx.beginPath(); ctx.arc(300, 55, 22, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#0f2346';
  ctx.beginPath(); ctx.arc(310, 48, 20, 0, Math.PI * 2); ctx.fill();

  // 눈 쌓인 땅
  ctx.fillStyle = '#eaf4ff';
  ctx.beginPath(); ctx.ellipse(W / 2, H + 20, W * 0.75, 70, 0, 0, Math.PI * 2); ctx.fill();

  // 나무 기둥
  ctx.fillStyle = '#6b3f1f';
  ctx.fillRect(170, 280, 22, 34);

  // 트리 (3단)
  const layers = [[181, 70, 70, 120], [181, 115, 92, 190], [181, 165, 112, 290]];
  layers.forEach(([cx, top, half, bottom], idx) => {
    ctx.fillStyle = idx % 2 ? '#1f7a3a' : '#22883f';
    ctx.beginPath(); ctx.moveTo(cx, top); ctx.lineTo(cx + half, bottom); ctx.lineTo(cx - half, bottom); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath(); ctx.ellipse(cx, bottom - 2, half * 0.9, 5, 0, 0, Math.PI); ctx.fill();
  });

  // 오너먼트
  for (const [x, y, c] of ORNAMENTS) {
    ctx.fillStyle = c;
    ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.beginPath(); ctx.arc(x - 2, y - 2, 2, 0, Math.PI * 2); ctx.fill();
  }

  // 반짝이는 전구
  LIGHTS.forEach(([x, y], k) => {
    const on = (k + Math.floor(f / 3)) % 3 !== 0;
    ctx.fillStyle = on ? LIGHT_COLORS[k % LIGHT_COLORS.length] : '#2d4a33';
    ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill();
  });

  // 별
  const glow = 1 + 0.15 * Math.sin(f / 2);
  drawStar(ctx, 181, 62, 15 * glow, 6.5 * glow, '#ffd84d');

  // 양말 거는 가지
  ctx.strokeStyle = '#1a6a32';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(220, 196); ctx.lineTo(HOOK.x + 4, HOOK.y - 2); ctx.stroke();
}

function drawStar(ctx, x, y, R, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let k = 0; k < 10; k++) {
    const a = -Math.PI / 2 + (k * Math.PI) / 5;
    const rad = k % 2 ? r : R;
    ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  ctx.closePath(); ctx.fill();
}

function drawSnow(ctx, f) {
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  for (const s of SNOW) {
    const y = (s.y + f * s.v) % H;
    const x = s.x + Math.sin(f / 4 + s.d) * 4;
    ctx.beginPath(); ctx.arc(x, y, s.r, 0, Math.PI * 2); ctx.fill();
  }
}

// 양말: (0,0) = 거는 고리 위치, 아래로 늘어짐
function drawSock(ctx, x, y, angle, name) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  // 끈
  ctx.strokeStyle = '#f5e6c8';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, 10); ctx.stroke();

  // 몸통 + 발
  ctx.fillStyle = '#d62f3a';
  ctx.beginPath();
  ctx.moveTo(-15, 22);
  ctx.lineTo(15, 22);
  ctx.lineTo(15, 62);
  ctx.quadraticCurveTo(15, 74, 28, 74);
  ctx.quadraticCurveTo(44, 75, 42, 87);
  ctx.quadraticCurveTo(40, 98, 22, 97);
  ctx.lineTo(-4, 97);
  ctx.quadraticCurveTo(-15, 97, -15, 84);
  ctx.closePath();
  ctx.fill();

  // 줄무늬
  ctx.fillStyle = '#2e8b57';
  ctx.fillRect(-15, 40, 30, 6);
  ctx.fillRect(-15, 54, 30, 6);

  // 발꿈치 · 발끝
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(-6, 89, 8, Math.PI * 0.5, Math.PI * 1.25); ctx.fill();
  ctx.beginPath(); ctx.arc(34, 87, 9, -Math.PI * 0.5, Math.PI * 0.5); ctx.fill();

  // 흰 털 입구
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.roundRect(-19, 8, 38, 16, 7);
  ctx.fill();

  ctx.restore();

  // 이름표 (회전 없이 양말 옆)
  if (name) drawTag(ctx, x, y, angle, name);
}

function drawTag(ctx, x, y, angle, name) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.font = `13px ${FONT}`;
  const w = Math.min(88, ctx.measureText(name).width + 16);
  ctx.strokeStyle = '#f5e6c8';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(15, 30); ctx.lineTo(26, 40); ctx.stroke();
  ctx.fillStyle = '#fff8e7';
  ctx.beginPath(); ctx.roundRect(24, 38, w, 22, 5); ctx.fill();
  ctx.fillStyle = '#b3202b';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, 32, 49.5, w - 14);
  ctx.restore();
}

function drawSparkles(ctx, t) {
  const n = 8;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    const d = 30 + t * 45;
    const x = HOOK.x + 10 + Math.cos(a) * d;
    const y = HOOK.y + 55 + Math.sin(a) * d;
    const s = 6 * (1 - t) + 1;
    drawStar(ctx, x, y, s, s / 2.4, k % 2 ? '#ffd84d' : '#ffffff');
  }
}

function drawBanner(ctx, text, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `17px ${FONT}`;
  const w = Math.min(W - 24, ctx.measureText(text).width + 30);
  const x = (W - w) / 2;
  ctx.fillStyle = 'rgba(179,32,43,0.92)';
  ctx.beginPath(); ctx.roundRect(x, H - 50, w, 34, 17); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, W / 2, H - 32.5, w - 20);
  ctx.restore();
}

function shortName(name, max = 10) {
  const chars = [...String(name || '').trim()];
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
}

// name: 이름표에 들어갈 이름, banner: 아래 문구
function renderSockGif(name, banner) {
  ensureFont();
  const label = shortName(name, 6);
  const bannerText = banner || `${shortName(name, 10)}님의 양말이 걸렸어요!`;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const gif = GIFEncoder();

  const FLY = 16;   // 날아오는 프레임
  const SWING = 14; // 흔들리는 프레임
  const END = 12;   // 반짝 + 문구
  const total = FLY + SWING + END;

  for (let f = 0; f < total; f++) {
    drawScene(ctx, f);

    let x = HOOK.x;
    let y = HOOK.y;
    let angle = 0;
    if (f < FLY) {
      const t = ease(f / (FLY - 1));
      // 오른쪽 위에서 곡선으로 날아와요
      x = 340 + (HOOK.x - 340) * t;
      y = -110 + (HOOK.y + 110) * t - Math.sin(t * Math.PI) * 30;
      angle = (1 - t) * 0.9;
    } else if (f < FLY + SWING) {
      const t = (f - FLY) / SWING;
      angle = 0.45 * Math.exp(-3.2 * t) * Math.cos(t * Math.PI * 4);
    }

    drawSock(ctx, x, y, angle, f >= FLY - 2 ? label : '');
    drawSnow(ctx, f);
    if (f >= FLY + SWING) {
      const t = (f - FLY - SWING) / (END - 1);
      if (t < 0.9) drawSparkles(ctx, t);
      drawBanner(ctx, bannerText, Math.min(1, t * 2.5));
    }

    const { data } = ctx.getImageData(0, 0, W, H);
    const palette = quantize(data, 256);
    const index = applyPalette(data, palette);
    const last = f === total - 1;
    gif.writeFrame(index, W, H, { palette, delay: last ? 4000 : 70, repeat: 0 });
  }
  gif.finish();
  return Buffer.from(gif.bytes());
}

module.exports = { renderSockGif };
