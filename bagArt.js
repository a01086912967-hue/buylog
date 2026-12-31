// 응모권을 사용했을 때 나오는 결과 GIF 를 그려요 (응모권이 찢어지고 상품 이름이 나와요)
// - renderResult({ names: ['1,000 로벅스'], count: 4 }) → 4장을 하나씩 까는 GIF 버퍼 (names 가 비면 전부 꽝, entry 면 응모 완료)
const fs = require('fs');
const path = require('path');
const { createCanvas, GlobalFonts, Path2D } = require('@napi-rs/canvas');
const { GIFEncoder, quantize } = require('gifenc');

const VERSION = 3;          // 그림을 바꾸면 올려요 (저장해둔 GIF 를 새로 만들어요)
const SIZE = 480;
const STEP = 0.05;          // 한 장면 0.05초
const HOLD = 3200;          // 마지막 장면을 멈춰두는 시간 (밀리초)
const FONT = 'BagJua, BagNoto';
const INK = '#4a2a22';
const FU = new Path2D('M-50.0 24.4 -25.4 -14.4 -47.2 -12.0 -48.4 -23.1 -25.4 -25.4 -40.8 -40.0 -33.2 -48.0 -17.1 -32.7 -23.8 -25.7 -15.2 -26.6 -10.0 -18.0 -19.5 -3.0H-19.0L-19.4 0.8L-8.8 4.2L-12.4 14.7L-20.2 12.2L-22.6 45.3L-33.7 44.5L-31.6 16.0L-40.7 30.3ZM-11.0 -42.3 47.2 -47.2 48.3 -36.4 -10.0 -31.3ZM-2.5 -5.9 -4.1 -24.9 1.2 -30.9 36.5 -32.0 42.1 -26.5V-9.3L37.2 -3.8L3.4 -0.9ZM8.1 -12.3 31.0 -14.4V-20.8L7.4 -20.1ZM-10.9 21.7 -6.0 21.0 -8.1 7.7 -2.9 1.3 44.3 -0.9 50.0 5.4 45.6 37.0 41.2 41.9 4.0 48.0 -2.4 43.6 -4.2 31.8 -9.1 32.7ZM23.3 27.4 22.5 33.8 35.3 31.6 38.2 10.5 25.3 11.2 24.7 16.0 34.2 14.5 35.9 25.3ZM4.9 19.3 13.4 17.9 14.3 11.7 3.9 12.2ZM7.6 36.3 11.2 35.7 12.0 29.3 6.7 30.1Z'); // 福

let ready = false;
function fonts() {
  if (ready) return;
  ready = true;
  const reg = (file, name) => { const f = path.join(__dirname, file); if (fs.existsSync(f)) GlobalFonts.registerFromPath(f, name); };
  reg('Jua-Regular.ttf', 'BagJua');
  const noto = fs.readdirSync(__dirname).find((f) => /^NotoSansKR-Bold.*\.otf$/i.test(f)); // Jua 에 없는 글자용
  if (noto) reg(noto, 'BagNoto');
}

const lerp = (a, b, t) => a + (b - a) * t;
const cl = (t, a = 0, b = 1) => Math.min(b, Math.max(a, t));
const ease = (t) => { t = cl(t); return t * t * (3 - 2 * t); };
const back = (t, k = 1.7) => { t = cl(t) - 1; return 1 + (k + 1) * t ** 3 + k * t * t; };

let g;
function shape(f, fill, ink = 5) {
  g.beginPath(); f(g);
  if (fill) { g.fillStyle = fill; g.fill(); }
  if (ink) { g.lineWidth = ink; g.strokeStyle = INK; g.lineJoin = g.lineCap = 'round'; g.stroke(); }
}
function text(s, x, y, size, color, stroke = 0) {
  g.font = `${size}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  if (stroke) { g.lineJoin = 'round'; g.lineWidth = stroke; g.strokeStyle = INK; g.strokeText(s, x, y); }
  g.fillStyle = color; g.fillText(s, x, y);
}
function fu(x, y, size, color) { g.save(); g.translate(x, y); g.scale(size / 100, size / 100); g.fillStyle = color; g.fill(FU); g.restore(); }
function flower(x, y, r, color) {
  g.fillStyle = color;
  for (let i = 0; i < 5; i++) { const a = i * 1.2566 - 1.57; g.beginPath(); g.arc(x + Math.cos(a) * r * 0.62, y + Math.sin(a) * r * 0.62, r * 0.46, 0, 7); g.fill(); }
}
function coin(x, y, r, rot, sq) {
  g.save(); g.translate(x, y); g.rotate(rot); g.scale(1, Math.max(0.12, Math.abs(sq)));
  shape((k) => k.arc(0, 0, r, 0, 7), '#ffc845', 4);
  g.lineWidth = 2.5; g.strokeStyle = '#d9962b'; g.beginPath(); g.arc(0, 0, r * 0.74, 0, 7); g.stroke();
  shape((k) => k.rect(-r * 0.27, -r * 0.27, r * 0.54, r * 0.54), '#e9a838', 3);
  g.restore();
}

// ---------- 응모권 (위쪽 / 아래쪽 조각) ----------
const W = 104; const TOP = -168; const CUT = 42; const BOT = 168; const R = 16; const N = 15;
const topPath = (k) => { k.moveTo(-W + R, TOP); k.lineTo(W - R, TOP); k.quadraticCurveTo(W, TOP, W, TOP + R); k.lineTo(W, CUT - N); k.arc(W, CUT, N, -Math.PI / 2, -Math.PI, true); k.lineTo(-W + N, CUT); k.arc(-W, CUT, N, 0, -Math.PI / 2, true); k.lineTo(-W, TOP + R); k.quadraticCurveTo(-W, TOP, -W + R, TOP); k.closePath(); };
const botPath = (k) => { k.moveTo(-W + N, CUT); k.lineTo(W - N, CUT); k.arc(W, CUT, N, Math.PI, Math.PI / 2, true); k.lineTo(W, BOT - R); k.quadraticCurveTo(W, BOT, W - R, BOT); k.lineTo(-W + R, BOT); k.quadraticCurveTo(-W, BOT, -W, BOT - R); k.lineTo(-W, CUT + N); k.arc(-W, CUT, N, Math.PI / 2, 0, true); k.closePath(); };
function clipped(p, draw) { g.save(); g.beginPath(); p(g); g.clip(); draw(); g.restore(); }
function ticketTop(ink = 6) {
  shape(topPath, '#e9574a', 0);
  clipped(topPath, () => { g.fillStyle = 'rgba(120,30,25,.13)'; g.fillRect(W - 24, TOP, 24, 400); [[-72, -136, 15], [74, -20, 15], [-76, 6, 13], [70, -140, 12]].forEach((f) => flower(...f, '#e26d60')); });
  shape((k) => k.arc(0, -66, 59, 0, 7), '#fff3d9', 5.5);
  g.save(); g.setLineDash([7, 9]); g.lineWidth = 3; g.strokeStyle = '#e6a52e'; g.beginPath(); g.arc(0, -66, 49, 0, 7); g.stroke(); g.restore();
  fu(0, -66, 62, '#d23a33');
  shape(topPath, null, ink);
}
function ticketBottom(ink = 6) {
  shape(botPath, '#fff6e0', 0);
  clipped(botPath, () => { g.fillStyle = 'rgba(150,110,60,.14)'; g.fillRect(W - 24, CUT, 24, 200); });
  text('응모권', 0, 108, 58, INK);
  shape(botPath, null, ink);
}

// ---------- 결과 카드 ----------
function lines(name, maxW) { // 상품 이름을 칸에 맞게 나누고 글자 크기를 정해요
  const clean = String(name).replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, '').replace(/\s+/g, ' ').trim() || '상품';
  const fits = (s, size) => { g.font = `${size}px ${FONT}`; return g.measureText(s).width <= maxW; };
  for (const [size, max] of [[62, 1], [54, 1], [50, 1], [46, 1], [48, 2], [40, 2], [34, 3], [28, 4]]) {
    const out = []; let cur = ''; let ok = true;
    for (const word of clean.split(' ')) {
      const next = cur ? `${cur} ${word}` : word;
      if (fits(next, size)) { cur = next; continue; }
      if (cur) out.push(cur);
      cur = word;
      if (!fits(word, size)) { ok = false; break; }
    }
    if (ok) { out.push(cur); if (out.length <= max) return { size, out }; }
  }
  const out = []; let cur = ''; // 띄어쓰기 없이 아주 긴 이름은 글자 단위로 잘라요
  for (const ch of clean) { if (fits(cur + ch, 28)) cur += ch; else { out.push(cur); cur = ch; } }
  out.push(cur);
  if (out.length > 4) { out.length = 4; out[3] = `${out[3].slice(0, -1)}…`; }
  return { size: 28, out };
}
const CW = 166; const CH = 128;
const card = (k) => { const r = 24; k.moveTo(-CW + r, -CH); k.lineTo(CW - r, -CH); k.quadraticCurveTo(CW, -CH, CW, -CH + r); k.lineTo(CW, CH - r); k.quadraticCurveTo(CW, CH, CW - r, CH); k.lineTo(-CW + r, CH); k.quadraticCurveTo(-CW, CH, -CW, CH - r); k.lineTo(-CW, -CH + r); k.quadraticCurveTo(-CW, -CH, -CW + r, -CH); k.closePath(); };
function ribbon(c, d, label) {
  const y = -CH; const w = 122;
  for (const s of [-1, 1]) shape((k) => { k.moveTo(s * (w - 26), y - 14); k.lineTo(s * (w + 34), y - 14); k.lineTo(s * (w + 16), y + 14); k.lineTo(s * (w + 34), y + 42); k.lineTo(s * (w - 26), y + 42); k.closePath(); }, d, 6);
  shape((k) => { k.moveTo(-w, y - 32); k.quadraticCurveTo(0, y - 42, w, y - 32); k.lineTo(w, y + 28); k.quadraticCurveTo(0, y + 18, -w, y + 28); k.closePath(); }, c, 6);
  text(label, 0, y - 5, 46, '#fff6e0');
}
function resultCard(win, L, entry) {
  if (entry) { entryCard(); return; }
  shape(card, win ? '#fff6e0' : '#f1f3f6', 0);
  clipped(card, () => { g.fillStyle = win ? 'rgba(150,110,60,.12)' : 'rgba(70,85,110,.10)'; g.fillRect(CW - 22, -CH, 22, 2 * CH); g.fillRect(-CW, CH - 16, 2 * CW, 16); });
  g.save(); g.setLineDash([9, 10]); g.lineWidth = 3.5; g.strokeStyle = win ? '#e6a52e' : '#b9c2d0'; g.strokeRect(-CW + 20, -CH + 20, 2 * CW - 46, 2 * CH - 46); g.restore();
  shape(card, null, 6.5);
  if (win) {
    ribbon('#e2483d', '#b9332c', '당첨!');
    const lh = L.size * 1.18; const y0 = 14 - ((L.out.length - 1) * lh) / 2;
    L.out.forEach((s, k) => text(s, 0, y0 + k * lh, L.size, '#d23a33'));
  } else {
    ribbon('#8a97ab', '#6f7c91', '아쉬워요');
    text('꽝', 0, 4, 104, '#5d6a80');
    text('다음 기회에', 0, 78, 27, '#8a97ab');
  }
}

function check(x, y, size) { g.save(); g.translate(x, y); g.scale(size / 100, size / 100); g.lineCap = g.lineJoin = 'round'; for (const [c, w] of [[INK, 34], ['#fff6e0', 18]]) { g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.moveTo(-38, 4); g.lineTo(-10, 32); g.lineTo(40, -30); g.stroke(); } g.restore(); }
function entryCard() { // 마감 때 추첨에 들어갔을 때
  shape(card, '#eaf6ef', 0);
  clipped(card, () => { g.fillStyle = 'rgba(40,110,80,.10)'; g.fillRect(CW - 22, -CH, 22, 2 * CH); g.fillRect(-CW, CH - 16, 2 * CW, 16); });
  g.save(); g.setLineDash([9, 10]); g.lineWidth = 3.5; g.strokeStyle = '#9dcfb6'; g.strokeRect(-CW + 20, -CH + 20, 2 * CW - 46, 2 * CH - 46); g.restore();
  shape(card, null, 6.5);
  ribbon('#58b08a', '#40926f', '응모 완료');
  shape((k) => k.arc(0, 6, 40, 0, 7), '#58b08a', 5.5); check(0, 6, 50);
  text('마감 때 추첨해요', 0, 80, 30, '#358562');
}

// ---------- 장면 ----------
const rand = ((s) => () => (s = (s * 16807) % 2147483647) / 2147483647)(4242);
const CONF = Array.from({ length: 34 }, (_, i) => ({
  a: -Math.PI / 2 + (rand() - 0.5) * 2.5, v: 430 + rand() * 520, r: rand() * 6, w: (rand() - 0.5) * 16, s: 7 + rand() * 6,
  c: ['#e2483d', '#ffcb4d', '#4f8fdc', '#58b08a', '#ff9fb0'][i % 5], kind: i % 3,
}));
const COINS = Array.from({ length: 7 }, (_, i) => ({ x: (i % 2 ? 1 : -1) * (70 + rand() * 150), v: 560 + rand() * 260, r: 17 + rand() * 5, sp: 9 + rand() * 6, ph: rand() * 6, w: (rand() - 0.5) * 3 }));
const T_RIP = 1.1; const T_FLIP = 1.42;

function party(u, half) { // 색종이와 엽전 (half: 0 카드 뒤, 1 카드 앞)
  const fade = cl((1.22 - u) / 0.25); if (!fade) return; // 멈춘 장면에는 안 남게 해요
  CONF.forEach((c, i) => {
    if (i % 2 === half) return;
    const x = Math.cos(c.a) * c.v * u * 0.62; const y = 10 + Math.sin(c.a) * c.v * u + 520 * u * u; if (y > 260) return;
    g.save(); g.translate(x, y); g.scale(fade, fade); g.rotate(c.r + c.w * u); g.scale(1, Math.cos(c.r + u * 9) * 0.7 + 0.3 || 0.1);
    g.fillStyle = c.c;
    if (c.kind === 0) { g.beginPath(); g.arc(0, 0, c.s * 0.62, 0, 7); g.fill(); } else if (c.kind === 1) g.fillRect(-c.s, -c.s * 0.45, c.s * 2, c.s * 0.9); else flower(0, 0, c.s, c.c);
    g.restore();
  });
  COINS.forEach((c, i) => {
    if (i % 2 === half) return;
    const y = 20 - c.v * u + 820 * u * u; if (y > 270) return;
    coin(c.x * Math.min(1.25, 0.35 + u * 1.1), y, c.r, c.w * u, Math.cos(c.sp * u + c.ph));
  });
}

function scene(t, win, L, entry) {
  g.fillStyle = '#dcecfb'; g.fillRect(0, 0, SIZE, SIZE);
  g.save(); g.translate(SIZE / 2, SIZE / 2 + 8);
  const pop = back(t / 0.34, 1.5);
  const shake = t > 0.4 && t < T_RIP ? ease((t - 0.4) / 0.6) : 0;
  const sx = Math.sin(t * 58) * 5 * shake; const rot = Math.sin(t * 47) * 0.035 * shake;
  // 그림자
  const sh = t < T_FLIP ? cl(pop) : 1;
  g.fillStyle = 'rgba(60,80,120,.15)'; g.beginPath(); g.ellipse(0, 206, (t < T_FLIP ? 92 : 150) * sh, 11 * sh, 0, 0, 7); g.fill();

  const rip = t - T_RIP;
  const flip = (t - T_FLIP) / 0.3;
  if (flip < 0.5) {
    g.save(); g.translate(sx, 0); g.rotate(rot);
    const s = lerp(0.5, 1, pop); const lift = rip > 0 ? -16 * ease(rip / 0.2) : 0;
    g.scale(s * (flip > 0 ? Math.max(0.04, Math.cos(flip * Math.PI)) : 1), s);
    if (rip < 0) { // 찢어지기 전: 점선이 조금씩 벌어져요
      ticketBottom(); ticketTop();
      g.save(); g.setLineDash([11, 12]); g.lineWidth = 5; g.strokeStyle = INK; g.beginPath(); g.moveTo(-W + N + 9, CUT); g.lineTo(W - N - 4, CUT); g.stroke(); g.restore();
    } else { g.translate(0, lift); ticketTop(); }
    g.restore();
  }
  if (rip >= 0 && rip < 0.75) { // 아래 조각이 뜯겨서 떨어져요
    g.save(); g.translate(70 * rip, 40 * rip * -1.2 + 620 * rip * rip); g.translate(W, CUT); g.rotate(1.5 * ease(rip / 0.6)); g.translate(-W, -CUT); ticketBottom(); g.restore();
  }
  if (rip >= 0 && rip < 0.26) { // 찢어질 때 선
    const k = rip / 0.26; g.lineCap = 'round'; g.strokeStyle = INK; g.lineWidth = 6 * (1 - k) + 1;
    for (const [x, d] of [[-1, -0.45], [-1, 0], [-1, 0.45], [1, -0.45], [1, 0], [1, 0.45]]) {
      const r0 = lerp(118, 158, ease(k)); const r1 = r0 + 30 * (1 - k);
      g.beginPath(); g.moveTo(x * r0 * Math.cos(d), CUT + r0 * Math.sin(d)); g.lineTo(x * r1 * Math.cos(d), CUT + r1 * Math.sin(d)); g.stroke();
    }
  }
  const u = t - T_FLIP - 0.15;
  if (u >= 0) {
    if (win) party(u, 0);
    g.save();
    const wob = Math.exp(-5 * u) * Math.sin(u * 17);
    const open = Math.max(0.04, Math.sin(cl(u / 0.15) * Math.PI / 2));
    const s = win ? lerp(0.62, 1, back(u / 0.32, 2.1)) : lerp(0.62, 1, back(u / 0.3, 1.2));
    g.translate(0, win || entry ? 14 : 14 + 9 * ease((u - 0.25) / 0.25)); g.rotate(win || entry ? wob * 0.05 : -0.045 * ease((u - 0.3) / 0.25)); g.scale(s * open, s);
    resultCard(win, L, entry); g.restore();
    if (win) party(u, 1);
  }
  g.restore();
}

// ---------- 여러 장을 한 번에 사용했을 때 (한 장씩 차례로 까요) ----------
const MAX_SHOWN = 10; // 이보다 많으면 10장까지만 보여줘요
function layout(n) { // 각 응모권의 자리와 크기
  const [per, scale, gx, gy] = n <= 2 ? [2, 0.88, 26, 0] : n === 3 ? [3, 0.62, 18, 0] : n === 4 ? [2, 0.58, 40, 20] : n <= 6 ? [3, 0.56, 20, 20] : n <= 8 ? [4, 0.48, 13, 24] : [5, 0.4, 10, 28];
  const rows = Math.ceil(n / per); const w = 2 * W * scale + gx; const h = (BOT - TOP) * scale + gy;
  return Array.from({ length: n }, (_, k) => {
    const rw = Math.floor(k / per); const inRow = rw === rows - 1 ? n - per * rw : per;
    return { x: ((k % per) - (inRow - 1) / 2) * w, y: (rw - (rows - 1) / 2) * h, s: scale };
  });
}
function timing(n) { // 까는 시간표
  const gap = n <= 5 ? 0.55 : 2.6 / n;
  const open = Array.from({ length: n }, (_, k) => 0.75 + k * gap + (k === n - 1 ? 0.4 : 0)); // 마지막 장은 조금 뜸을 들여요
  return { gap, open, zoom: open[n - 1] + 0.95 };
}
const mini = (k) => { const h = 150; const r = 20; k.moveTo(-W + r, -h); k.lineTo(W - r, -h); k.quadraticCurveTo(W, -h, W, -h + r); k.lineTo(W, h - r); k.quadraticCurveTo(W, h, W - r, h); k.lineTo(-W + r, h); k.quadraticCurveTo(-W, h, -W, h - r); k.lineTo(-W, -h + r); k.quadraticCurveTo(-W, -h, -W + r, -h); k.closePath(); };
function miniCard(win, ink, entry) {
  shape(mini, entry ? '#8fd0af' : win ? '#ffd35e' : '#f1f3f6', 0);
  clipped(mini, () => {
    if (win) { g.fillStyle = '#ffe493'; for (let i = 0; i < 12; i += 1) { const q = (i * Math.PI) / 6; g.beginPath(); g.moveTo(0, 0); g.lineTo(Math.cos(q) * 260, Math.sin(q) * 260); g.lineTo(Math.cos(q + 0.26) * 260, Math.sin(q + 0.26) * 260); g.fill(); } }
    g.fillStyle = win ? 'rgba(150,90,20,.14)' : 'rgba(70,85,110,.10)'; g.fillRect(W - 20, -150, 20, 300); g.fillRect(-W, 136, 2 * W, 14);
  });
  if (entry) { check(0, -34, 92); text('응모', 0, 66, 66, '#fff6e0', 14); } else if (win) text('당첨!', 0, 0, 74, '#fff6e0', 15); else text('꽝', 0, 2, 104, '#5d6a80');
  shape(mini, null, ink);
}
function sceneMany(t, count, wins, L, entry) {
  const n = Math.min(count, MAX_SHOWN); const cells = layout(n); const T = timing(n); const lucky = Math.min(wins, n);
  g.fillStyle = '#dcecfb'; g.fillRect(0, 0, SIZE, SIZE);
  g.save(); g.translate(SIZE / 2, SIZE / 2);
  const z = lucky ? t - T.zoom : -1;
  const ink = 3.4 / cells[0].s; // 작아져도 테두리 두께는 비슷하게
  g.save(); if (z > 0) g.globalAlpha = 1 - 0.55 * ease(z / 0.3);
  cells.forEach((c, k) => { // 그림자
    const pop = cl(back((t - k * 0.05) / 0.3, 1.4)); g.fillStyle = 'rgba(60,80,120,.13)'; g.beginPath(); g.ellipse(c.x, c.y + 176 * c.s, 88 * c.s * pop, 9 * c.s * pop, 0, 0, 7); g.fill();
  });
  cells.forEach((c, k) => { // 응모권 → 뒤집혀서 결과
    const pop = back((t - k * 0.05) / 0.3, 1.4); if (t < k * 0.05) return;
    const v = t - T.open[k]; const win = k >= n - lucky; // 당첨은 마지막에 까져요
    const from = k ? T.open[k - 1] + 0.3 : 0.4; const sh = v < 0 ? ease((t - from) / Math.max(0.15, T.open[k] - from)) : 0;
    g.save(); g.translate(c.x + Math.sin(t * 58 + k) * 5 * sh * c.s, c.y); g.rotate(Math.sin(t * 47 + k) * 0.045 * sh);
    const s = c.s * lerp(0.5, 1, pop) * (1 + 0.06 * sh); g.scale(s, s);
    const f = (v - 0.16) / 0.26;
    if (f < 0.5) {
      if (f > 0) g.scale(Math.max(0.04, Math.cos(f * Math.PI)), 1);
      if (v < 0) ticketBottom(ink); else g.translate(0, -14 * ease(v / 0.14));
      ticketTop(ink);
    } else {
      const u = v - 0.29; const wob = Math.exp(-7 * u) * Math.sin(u * 22);
      g.rotate(win || entry ? wob * 0.06 : -0.05 * ease((u - 0.1) / 0.2) * (k % 2 ? -1 : 1));
      g.scale(Math.max(0.04, Math.sin(cl((f - 0.5) * 2) * Math.PI / 2)), 1); if (win || entry) g.scale(1 + 0.1 * wob, 1 + 0.1 * wob);
      miniCard(win, ink, entry);
    }
    g.restore();
  });
  cells.forEach((c, k) => { // 뜯겨서 떨어지는 조각과 선
    const v = t - T.open[k];
    if (v >= 0 && v < 0.42) {
      g.save(); g.globalAlpha *= 1 - ease((v - 0.22) / 0.2); g.translate(c.x, c.y); g.scale(c.s, c.s); g.translate(60 * v, 900 * v * v); g.translate(W, CUT); g.rotate(1.7 * ease(v / 0.42)); g.translate(-W, -CUT); ticketBottom(ink); g.restore();
    }
    if (v >= 0 && v < 0.22) {
      const q = v / 0.22; g.save(); g.translate(c.x, c.y); g.scale(c.s, c.s); g.lineCap = 'round'; g.strokeStyle = INK; g.lineWidth = (5 * (1 - q) + 1) / c.s * 0.8;
      for (const [x, d] of [[-1, -0.4], [-1, 0.4], [1, -0.4], [1, 0.4]]) { const r0 = lerp(112, 138, ease(q)); const r1 = r0 + 30 * (1 - q); g.beginPath(); g.moveTo(x * r0 * Math.cos(d), CUT + r0 * Math.sin(d)); g.lineTo(x * r1 * Math.cos(d), CUT + r1 * Math.sin(d)); g.stroke(); }
      g.restore();
    }
  });
  g.restore();
  if (z > 0) { // 당첨된 응모권이 커지면서 상품 이름이 나와요
    const c = cells[n - 1]; const k = back(z / 0.36, 1.5); const m = ease(z / 0.3);
    g.save(); g.translate(0, 8); party(z, 0); g.restore();
    g.save(); g.translate(lerp(c.x, 0, m), lerp(c.y, 20, m)); g.rotate(Math.exp(-5 * z) * Math.sin(z * 17) * 0.05); g.scale(lerp(c.s * 0.7, 1, k), lerp(c.s * 0.7, 1, k)); resultCard(true, L); g.restore();
    g.save(); g.translate(0, 8); party(z, 1); g.restore();
  }
  g.restore();
}

// ---------- GIF 만들기 ----------
function plan({ names = [], count = 1 }) {
  fonts();
  const n = Math.max(1, Math.min(count, MAX_SHOWN)); const win = names.length > 0;
  const end = n === 1 ? 2.9 : win ? timing(n).zoom + 1.3 : timing(n).open[n - 1] + 1.0;
  return { n, win, frames: Math.round(end / STEP) };
}
function painter(opt) {
  const p = plan(opt); const c = createCanvas(SIZE, SIZE); g = c.getContext('2d'); const ctx = g;
  const L = lines([...new Set(opt.names || [])].join(', '), 2 * CW - 88);
  return { ...p, canvas: c, draw(f) { g = ctx; g.setTransform(1, 0, 0, 1, 0, 0); if (p.n === 1) scene(f * STEP, p.win, L, opt.entry); else sceneMany(f * STEP, opt.count, (opt.names || []).length, L, opt.entry); return g; } };
}
function frame(f, opt) { const p = painter(opt); p.draw(Math.min(f, p.frames - 1)); return p.canvas; }
// 결과가 다 보일 때까지 걸리는 시간 (밀리초)
function revealMs(opt) { const p = plan(opt); return Math.round((p.n === 1 ? T_FLIP + 0.9 : p.win ? timing(p.n).zoom + 0.5 : timing(p.n).open[p.n - 1] + 0.6) * 1000); }

function renderResult(opt) {
  const p = painter(opt); const FRAMES = p.frames;
  const n = SIZE * SIZE;
  const draw = (f) => p.draw(f).getImageData(0, 0, SIZE, SIZE).data;
  // 색은 몇 장면만 보고 한 번에 정해요
  const picks = [8, Math.round(FRAMES * 0.45), FRAMES - 20, FRAMES - 14, FRAMES - 1]; const step = 3;
  const sample = new Uint8ClampedArray(Math.ceil(n / step) * 4 * picks.length); let o = 0;
  for (const f of picks) { const d = draw(f); for (let k = 0; k < d.length; k += 4 * step) { sample[o++] = d[k]; sample[o++] = d[k + 1]; sample[o++] = d[k + 2]; sample[o++] = 255; } }
  const pal = quantize(sample.subarray(0, o), 255);
  const palette = pal.slice(); while (palette.length < 256) palette.push([0, 0, 0]);
  const cache = new Int16Array(1 << 18).fill(-1);
  const near = (r, gg, b) => {
    const key = ((r >> 2) << 12) | ((gg >> 2) << 6) | (b >> 2); let v = cache[key];
    if (v < 0) { let bd = Infinity; pal.forEach((q, i) => { const e = (q[0] - r) ** 2 * 3 + (q[1] - gg) ** 2 * 4 + (q[2] - b) ** 2 * 2; if (e < bd) { bd = e; v = i; } }); cache[key] = v; }
    return v;
  };
  // 바뀐 픽셀만 저장해요 (용량이 작아져요)
  const gif = GIFEncoder(); let prev = null;
  for (let f = 0; f < FRAMES; f++) {
    const d = new Uint8Array(draw(f)); const d32 = new Uint32Array(d.buffer, 0, n); const out = new Uint8Array(n);
    for (let k = 0; k < n; k++) { if (prev && d32[k] === prev[k]) out[k] = 255; else { const j = k << 2; out[k] = near(d[j], d[j + 1], d[j + 2]); } }
    prev = d32;
    gif.writeFrame(out, SIZE, SIZE, { palette, first: f === 0, delay: f === FRAMES - 1 ? HOLD : STEP * 1000, repeat: 0, transparent: f > 0, transparentIndex: 255, dispose: 1 });
  }
  gif.finish();
  return Buffer.from(gif.bytes());
}

// 봇 본체가 멈추지 않게 따로 불러서 그릴 때 (Worker)
const { parentPort, isMainThread, workerData } = require('worker_threads');
if (!isMainThread && workerData && workerData.bagArt) {
  try { parentPort.postMessage({ ok: true, buf: renderResult(workerData.bagArt) }); } catch (err) { parentPort.postMessage({ ok: false, error: err.message }); }
}

module.exports = { renderResult, frame, plan, revealMs, VERSION, MAX_SHOWN };
