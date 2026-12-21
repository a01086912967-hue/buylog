// 양말 트리 그림 (방 안 풍경 + 트리 + 장식 + 양말 9개씩 한 페이지)
// - renderPage(list, page)       : 메인 패널 / 페이지 보기용 JPG
// - renderHangGif(list, userId)  : 양말 걸기 버튼 등장씬 GIF
// list = [{ id, name }] (참가 순서)
const path = require('path');
const fs = require('fs');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
const { GIFEncoder, quantize } = require('gifenc');

const W = 1200;
const H = 800;
const CX = 600;
const PER_PAGE = 9;
const FONT = 'SockJua';
const INK = '#5a3524';

let fontReady = false;
function ensureFont() {
  if (fontReady) return;
  const f = path.join(__dirname, 'Jua-Regular.ttf');
  if (fs.existsSync(f)) GlobalFonts.registerFromPath(f, FONT);
  fontReady = true;
}

// ---------- 이름 가리기 (soddu → so**u) ----------
// 글꼴에 없는 글자(이모지 · 특수문자 · 다른 나라 글자)는 빼요
function cleanName(name, max = 12) {
  const c = [...String(name || '').replace(/[^\p{Script=Hangul}A-Za-z0-9_.\-]/gu, '')];
  if (!c.length) return '익명';
  return c.length > max ? c.slice(0, max).join('') + '..' : c.join('');
}

function maskName(name) {
  let c = [...String(name || '').replace(/[^\p{Script=Hangul}A-Za-z0-9_.\-]/gu, '')];
  if (!c.length) c = [...'익명'];
  if (c.length <= 2) return c[0] + '*';
  if (c.length === 3) return c[0] + '*' + c[2];
  if (c.length === 4) return c[0] + c[1] + '*' + c[3];
  return c[0] + c[1] + '*'.repeat(Math.min(4, c.length - 3)) + c[c.length - 1];
}

// ---------- 도우미 ----------
function rng(seed) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}
function hash(str) {
  let h = 2166136261;
  for (const ch of String(str)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const pageCount = (n) => Math.max(1, Math.ceil(n / PER_PAGE));

// 종이 질감
let grainTile = null;
function grain() {
  if (grainTile) return grainTile;
  const size = 256;
  const c = createCanvas(size, size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const r = rng(4242);
  for (let k = 0; k < size * size; k++) {
    const v = r();
    const light = v > 0.5;
    img.data[k * 4] = light ? 255 : 60;
    img.data[k * 4 + 1] = light ? 255 : 40;
    img.data[k * 4 + 2] = light ? 255 : 25;
    img.data[k * 4 + 3] = Math.floor(Math.abs(v - 0.5) * 2 * 26);
  }
  ctx.putImageData(img, 0, 0);
  grainTile = c;
  return c;
}
function addGrain(ctx, x, y, w, h, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = ctx.createPattern(grain(), 'repeat');
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

function sparkle(ctx, x, y, r, color = '#ffffff', alpha = 1) {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.quadraticCurveTo(x, y, x, y + r);
  ctx.quadraticCurveTo(x, y, x - r, y);
  ctx.quadraticCurveTo(x, y, x, y - r);
  ctx.fill();
  ctx.globalAlpha *= 0.3;
  ctx.beginPath(); ctx.arc(x, y, r * 0.85, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function star5(ctx, x, y, R, r, fill, stroke, lw, rot = 0) {
  ctx.beginPath();
  for (let k = 0; k < 10; k++) {
    const a = -Math.PI / 2 + rot + (k * Math.PI) / 5;
    const rad = k % 2 ? r : R;
    ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) { ctx.lineJoin = 'round'; ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
}

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(v + 255 * amt)));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

// ---------- 방 ----------
function drawWall(ctx) {
  const g = ctx.createLinearGradient(0, 0, 0, 610);
  g.addColorStop(0, '#e9cf9f');
  g.addColorStop(0.22, '#f6e4c0');
  g.addColorStop(1, '#f3dcb4');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, 610);
  ctx.fillStyle = 'rgba(190,140,80,0.05)';
  for (let x = 0; x < W; x += 64) ctx.fillRect(x, 0, 30, 610);
  const s = ctx.createLinearGradient(0, 0, 0, 140);
  s.addColorStop(0, 'rgba(110,70,30,0.28)');
  s.addColorStop(1, 'rgba(110,70,30,0)');
  ctx.fillStyle = s;
  ctx.fillRect(0, 0, W, 140);
  addGrain(ctx, 0, 0, W, 610, 0.8);
}

function drawFloor(ctx) {
  const g = ctx.createLinearGradient(0, 606, 0, H);
  g.addColorStop(0, '#b4825a');
  g.addColorStop(1, '#93633f');
  ctx.fillStyle = g;
  ctx.fillRect(0, 606, W, H - 606);
  const r = rng(31);
  ctx.strokeStyle = 'rgba(70,40,20,0.22)';
  ctx.lineWidth = 2;
  let y = 606;
  for (const hgt of [34, 44, 56, 70]) {
    y += hgt;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    for (let x = r() * 200; x < W; x += 220 + r() * 160) {
      ctx.beginPath(); ctx.moveTo(x, y - hgt); ctx.lineTo(x, y); ctx.stroke();
    }
  }
  addGrain(ctx, 0, 606, W, H - 606, 1);
  ctx.fillStyle = '#e3c493';
  ctx.fillRect(0, 596, W, 14);
  ctx.fillStyle = 'rgba(90,50,20,0.25)';
  ctx.fillRect(0, 608, W, 3);
}

const WIN = { x: 880, y: 120, w: 240, h: 390 };
function drawWindow(ctx, f = 0) {
  const { x, y, w, h } = WIN;
  ctx.fillStyle = 'rgba(90,55,25,0.18)';
  ctx.beginPath(); ctx.roundRect(x + 8, y + 12, w, h, 14); ctx.fill();
  ctx.fillStyle = '#b57d4a';
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 14); ctx.fill();
  const gx = x + 18; const gy = y + 20; const gw = w - 36; const gh = h - 40;
  ctx.save();
  ctx.beginPath(); ctx.roundRect(gx, gy, gw, gh, 6); ctx.clip();
  const sky = ctx.createLinearGradient(0, gy, 0, gy + gh);
  sky.addColorStop(0, '#13265a');
  sky.addColorStop(1, '#2f539a');
  ctx.fillStyle = sky;
  ctx.fillRect(gx, gy, gw, gh);
  const r = rng(808);
  for (let k = 0; k < 16; k++) {
    const sx = gx + r() * gw; const sy = gy + r() * gh * 0.6; const rr = 3 + r() * 5;
    sparkle(ctx, sx, sy, rr, '#fff3c4', 0.45 + 0.55 * Math.abs(Math.sin(f / 5 + k)));
  }
  ctx.fillStyle = '#fff3c4';
  ctx.beginPath(); ctx.arc(gx + gw * 0.75, gy + 62, 22, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#152a5f';
  ctx.beginPath(); ctx.arc(gx + gw * 0.75 + 10, gy + 56, 20, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#d9e6f5';
  ctx.beginPath(); ctx.ellipse(gx + gw * 0.4, gy + gh + 30, gw * 0.9, 80, 0, 0, Math.PI * 2); ctx.fill();
  for (const [px, ps] of [[0.2, 1], [0.55, 1.3], [0.86, 0.9]]) farPine(ctx, gx + gw * px, gy + gh - 40, ps);
  const rs = rng(515);
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  for (let k = 0; k < 26; k++) {
    const x0 = gx + rs() * gw; const y0 = rs() * gh; const v = 2 + rs() * 2.5; const rad = 1.5 + rs() * 2.5;
    ctx.beginPath(); ctx.arc(x0 + Math.sin(f / 7 + k) * 5, gy + ((y0 + f * v) % gh), rad, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  for (let k = 0; k < 4; k++) {
    ctx.beginPath(); ctx.ellipse(gx + (gw * (k + 0.5)) / 4, gy, gw / 8, 18, 0, 0, Math.PI); ctx.fill();
  }
  ctx.restore();
  ctx.fillStyle = '#b57d4a';
  ctx.fillRect(gx + gw / 3 - 5, gy, 10, gh);
  ctx.fillRect(gx + (gw * 2) / 3 - 5, gy, 10, gh);
  ctx.fillRect(gx, gy + gh / 3 - 5, gw, 10);
  ctx.fillRect(gx, gy + (gh * 2) / 3 - 5, gw, 10);
  ctx.fillStyle = '#9c6639';
  ctx.beginPath(); ctx.roundRect(x - 14, y - 22, w + 28, 30, 8); ctx.fill();
  ctx.beginPath(); ctx.roundRect(x - 12, y + h - 8, w + 24, 18, 6); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(x - 10, y - 20, w + 20, 6);
}

function farPine(ctx, x, y, s) {
  ctx.fillStyle = '#1b2c5c';
  for (let k = 0; k < 3; k++) {
    const top = y - 70 * s + k * 20 * s;
    const half = (18 + k * 9) * s;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.quadraticCurveTo(x + half * 0.5, top + 14 * s, x + half, top + 30 * s);
    ctx.quadraticCurveTo(x, top + 38 * s, x - half, top + 30 * s);
    ctx.quadraticCurveTo(x - half * 0.5, top + 14 * s, x, top);
    ctx.fill();
  }
  ctx.fillRect(x - 3 * s, y - 12 * s, 6 * s, 14 * s);
}

const FP = { x: 110, y: 340, w: 300, h: 266 };
function archPath(ctx, x, y, w, h) {
  const r = w / 2;
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + r);
  ctx.arc(x + r, y + r, r, Math.PI, 0);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
}

function drawFireplace(ctx) {
  const { x, y, w, h } = FP;
  ctx.fillStyle = 'rgba(90,55,25,0.2)';
  ctx.beginPath(); ctx.roundRect(x + 8, y + 10, w, h, 10); ctx.fill();
  ctx.fillStyle = '#8a5434';
  ctx.beginPath(); ctx.roundRect(x, y + 24, w, h - 24, 8); ctx.fill();
  const r = rng(9);
  for (let row = 0, by = y + 36; by < y + h - 10; row++, by += 26) {
    for (let bx = x + 8 - (row % 2) * 26; bx < x + w - 8; bx += 52) {
      const l = Math.max(x + 6, bx); const rr = Math.min(x + w - 6, bx + 46);
      if (rr - l < 10) continue;
      const t = r();
      ctx.fillStyle = t > 0.6 ? '#9a6040' : t > 0.3 ? '#8f5838' : '#83502f';
      ctx.beginPath(); ctx.roundRect(l, by, rr - l, 20, 5); ctx.fill();
    }
  }
  const ox = x + 62; const ow = w - 124; const oy = y + 96;
  ctx.fillStyle = '#5a321d';
  archPath(ctx, ox - 10, oy - 10, ow + 20, y + h - oy + 10); ctx.fill();
  ctx.fillStyle = '#21130c';
  archPath(ctx, ox, oy, ow, y + h - oy); ctx.fill();
  ctx.fillStyle = '#6b3f25';
  ctx.beginPath(); ctx.roundRect(x - 22, y, w + 44, 34, 8); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.15)';
  ctx.fillRect(x - 18, y + 3, w + 36, 6);
  ctx.fillStyle = '#a99c8f';
  ctx.beginPath(); ctx.roundRect(x - 14, y + h - 6, w + 28, 16, 6); ctx.fill();
  addGrain(ctx, x - 22, y, w + 44, h + 12, 0.8);
  // 가랜드
  const gy0 = y + 48;
  ctx.strokeStyle = '#c99a3d';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(x - 6, gy0); ctx.quadraticCurveTo(x + w / 2, gy0 + 46, x + w + 6, gy0); ctx.stroke();
  const items = ['heart', 'ball', 'drop', 'star', 'ball2', 'heart2'];
  items.forEach((it, k) => {
    const t = (k + 0.7) / (items.length + 0.4);
    const gx = (1 - t) * (1 - t) * (x - 6) + 2 * (1 - t) * t * (x + w / 2) + t * t * (x + w + 6);
    const gy = (1 - t) * (1 - t) * gy0 + 2 * (1 - t) * t * (gy0 + 46) + t * t * gy0;
    garlandItem(ctx, gx, gy, it);
  });
}

function garlandItem(ctx, x, y, kind) {
  ctx.save();
  if (kind.startsWith('heart')) {
    ctx.fillStyle = kind === 'heart' ? '#e0393e' : '#f08aa8';
    ctx.beginPath();
    ctx.moveTo(x, y + 26);
    ctx.bezierCurveTo(x - 30, y + 6, x - 14, y - 12, x, y + 4);
    ctx.bezierCurveTo(x + 14, y - 12, x + 30, y + 6, x, y + 26);
    ctx.fill();
  } else if (kind.startsWith('ball')) {
    ctx.fillStyle = kind === 'ball' ? '#a9b7f0' : '#7fd1c1';
    ctx.beginPath(); ctx.arc(x, y + 14, 15, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(x - 14, y + 10); ctx.quadraticCurveTo(x, y + 4, x + 14, y + 10); ctx.stroke();
  } else if (kind === 'drop') {
    ctx.fillStyle = '#e9967a';
    ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo(x + 18, y + 18, x, y + 32); ctx.quadraticCurveTo(x - 18, y + 18, x, y); ctx.fill();
  } else {
    star5(ctx, x, y + 14, 16, 7, '#f6c445');
  }
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.beginPath(); ctx.arc(x - 5, y + 9, 3.5, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function drawFire(ctx, f = 0) {
  const { x, y, w, h } = FP;
  const cx = x + w / 2; const by = y + h - 18;
  ctx.save();
  archPath(ctx, x + 62, y + 96, w - 124, h - 96); ctx.clip();
  ctx.fillStyle = '#21130c';
  ctx.fillRect(x, y, w, h);
  const glow = ctx.createRadialGradient(cx, by - 30, 5, cx, by - 30, 120);
  glow.addColorStop(0, `rgba(255,170,60,${0.55 + 0.1 * Math.sin(f / 2)})`);
  glow.addColorStop(1, 'rgba(255,120,40,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#6a3c22';
  for (const a of [0.18, -0.18]) {
    ctx.save(); ctx.translate(cx, by + 4); ctx.rotate(a);
    ctx.beginPath(); ctx.roundRect(-52, -9, 104, 18, 9); ctx.fill(); ctx.restore();
  }
  const layers = [['#f07a2e', 1], ['#f9a83a', 0.72], ['#ffe08a', 0.42]];
  layers.forEach(([c, s], k) => {
    const hgt = 92 * s + 8 * Math.sin(f / 1.6 + k);
    const wid = 46 * s;
    const sway = 6 * Math.sin(f / 2.2 + k * 1.3);
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.moveTo(cx - wid, by);
    ctx.bezierCurveTo(cx - wid - 6, by - hgt * 0.45, cx - wid * 0.2 + sway, by - hgt * 0.6, cx + sway, by - hgt);
    ctx.bezierCurveTo(cx + wid * 0.3 + sway, by - hgt * 0.55, cx + wid + 8, by - hgt * 0.4, cx + wid, by);
    ctx.quadraticCurveTo(cx, by + 10, cx - wid, by);
    ctx.fill();
  });
  ctx.restore();
}

function gift(ctx, x, y, w, h, body, ribbon) {
  ctx.fillStyle = 'rgba(70,40,20,0.22)';
  ctx.beginPath(); ctx.ellipse(x + w / 2, y + h + 4, w * 0.6, 9, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 7); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.fillRect(x + 4, y + 4, w * 0.3, h - 8);
  ctx.fillStyle = ribbon;
  ctx.fillRect(x + w / 2 - 7, y, 14, h);
  ctx.fillRect(x, y + h * 0.35, w, 12);
  ctx.beginPath(); ctx.ellipse(x + w / 2 - 14, y - 6, 16, 10, -0.5, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.ellipse(x + w / 2 + 14, y - 6, 16, 10, 0.5, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(x + w / 2, y - 2, 7, 0, Math.PI * 2); ctx.fill();
  addGrain(ctx, x, y - 16, w, h + 16, 0.5);
}

// ---------- 트리 ----------
const TIERS = [ // 아래 → 위
  { top: 290, bottom: 556, half: 258, bumps: 6, c1: '#5fc79a', c2: '#2f9e75' },
  { top: 205, bottom: 442, half: 210, bumps: 5, c1: '#68cfa2', c2: '#36a87e' },
  { top: 130, bottom: 332, half: 163, bumps: 4, c1: '#72d6aa', c2: '#3eb087' },
  { top: 72, bottom: 224, half: 112, bumps: 3, c1: '#7cddb2', c2: '#47b98f' },
];

function tierPath(ctx, t) {
  const { top, bottom, half, bumps } = t;
  const R = CX + half; const L = CX - half;
  const bw = (R - L) / bumps;
  const midY = (top + bottom) / 2;
  ctx.beginPath();
  ctx.moveTo(CX - 18, top + 16);
  ctx.quadraticCurveTo(CX, top - 10, CX + 18, top + 16);
  ctx.quadraticCurveTo(CX + half * 0.45, top + (midY - top) * 0.7, CX + half * 0.62, midY + 8);
  ctx.quadraticCurveTo(CX + half * 0.9, midY + 30, R, bottom - 16);
  for (let k = 0; k < bumps; k++) {
    const x0 = R - bw * k; const x1 = R - bw * (k + 1);
    ctx.bezierCurveTo(x0 + 2, bottom + 40, x1 - 2, bottom + 40, x1, bottom - (k === bumps - 1 ? 16 : 10));
  }
  ctx.quadraticCurveTo(CX - half * 0.9, midY + 30, CX - half * 0.62, midY + 8);
  ctx.quadraticCurveTo(CX - half * 0.45, top + (midY - top) * 0.7, CX - 18, top + 16);
  ctx.closePath();
}

function drawTreeBody(ctx) {
  // 트리 깔개
  ctx.save();
  ctx.beginPath(); ctx.ellipse(CX, 632, 236, 44, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#f3e3c3';
  ctx.fill();
  ctx.beginPath(); ctx.ellipse(CX, 628, 222, 38, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#c9473d';
  ctx.fill();
  ctx.clip();
  ctx.strokeStyle = 'rgba(255,220,200,0.35)';
  ctx.lineWidth = 4;
  for (let k = -12; k <= 12; k++) {
    ctx.beginPath(); ctx.moveTo(CX + k * 24, 580); ctx.lineTo(CX + k * 24 + 60, 680); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(CX + k * 24, 680); ctx.lineTo(CX + k * 24 + 60, 580); ctx.stroke();
  }
  ctx.restore();
  // 줄기
  ctx.fillStyle = '#a87a52';
  ctx.beginPath(); ctx.roundRect(566, 530, 68, 100, 14); ctx.fill();
  ctx.strokeStyle = 'rgba(80,45,20,0.3)'; ctx.lineWidth = 3;
  for (const yy of [560, 585, 608]) { ctx.beginPath(); ctx.moveTo(574, yy); ctx.quadraticCurveTo(600, yy - 8, 626, yy); ctx.stroke(); }

  for (const t of TIERS) {
    ctx.save();
    ctx.translate(0, 10);
    tierPath(ctx, t);
    ctx.fillStyle = 'rgba(20,80,60,0.35)';
    ctx.fill();
    ctx.restore();
    tierPath(ctx, t);
    const g = ctx.createLinearGradient(0, t.top, 0, t.bottom + 20);
    g.addColorStop(0, t.c1);
    g.addColorStop(1, t.c2);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.save();
    ctx.clip();
    const hx = CX - t.half * 0.35; const hy = t.top + (t.bottom - t.top) * 0.35;
    const hl = ctx.createRadialGradient(hx, hy, 10, hx, hy, t.half * 0.9);
    hl.addColorStop(0, 'rgba(255,255,255,0.28)');
    hl.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = hl;
    ctx.fillRect(CX - t.half - 20, t.top - 20, t.half * 2 + 40, t.bottom - t.top + 60);
    const sh = ctx.createLinearGradient(0, t.bottom - 50, 0, t.bottom + 26);
    sh.addColorStop(0, 'rgba(40,90,170,0)');
    sh.addColorStop(1, 'rgba(40,90,170,0.3)');
    ctx.fillStyle = sh;
    ctx.fillRect(CX - t.half - 20, t.bottom - 50, t.half * 2 + 40, 80);
    addGrain(ctx, CX - t.half - 20, t.top - 20, t.half * 2 + 40, t.bottom - t.top + 60, 1);
    ctx.restore();
    tierPath(ctx, t);
    ctx.strokeStyle = 'rgba(25,110,80,0.75)';
    ctx.lineWidth = 3.5;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
}

function drawStarTop(ctx) {
  const g = ctx.createRadialGradient(CX, 66, 5, CX, 66, 90);
  g.addColorStop(0, 'rgba(255,220,120,0.55)');
  g.addColorStop(1, 'rgba(255,220,120,0)');
  ctx.fillStyle = g;
  ctx.fillRect(CX - 90, -24, 180, 180);
  star5(ctx, CX, 66, 44, 20, '#f7c537', '#d99a1c', 4);
  star5(ctx, CX - 4, 62, 26, 11, '#ffe28a');
}

// ---------- 양말 자리 (한 페이지 9개, 트리 여기저기) ----------
const SLOTS = [ // [고리 x, 고리 y, 기울기, 크기]
  [548, 214, -0.07, 94], [664, 200, 0.06, 90], [452, 318, 0.05, 96],
  [590, 302, -0.04, 98], [724, 322, 0.08, 92], [400, 430, -0.06, 94],
  [532, 412, 0.05, 98], [662, 426, -0.05, 96], [790, 440, 0.07, 92],
];
const FILL_ORDER = [3, 6, 1, 2, 7, 0, 8, 4, 5]; // 몇 개 안 될 때도 골고루

function inTree(x, y) {
  for (const t of TIERS) {
    if (y < t.top + 30 || y > t.bottom + 8) continue;
    const w = t.half * Math.min(1, 0.25 + 0.8 * (y - t.top) / (t.bottom - t.top));
    if (Math.abs(x - CX) <= w) return true;
  }
  return false;
}
function nearSlot(x, y, pad) {
  return SLOTS.some(([sx, sy, , s]) => x > sx - s * 0.36 - pad && x < sx + s * 0.6 + pad && y > sy - 8 - pad && y < sy + s + pad);
}

// 장식 (트리 전체에 골고루, 양말 자리는 피해서)
const ORNAMENTS = (() => {
  const r = rng(2026);
  const kinds = ['ball', 'cane', 'ball', 'bow', 'star', 'ball', 'bell', 'flake'];
  const colors = ['#e2463f', '#f2c14e', '#6f8ff0', '#f08ab0', '#ffffff', '#b58cf0'];
  const out = [];
  let tries = 0;
  while (out.length < 26 && tries++ < 6000) {
    const x = 350 + r() * 500; const y = 110 + r() * 455;
    if (!inTree(x, y) || nearSlot(x, y, 4)) continue;
    if (out.some((o) => Math.hypot(o.x - x, o.y - y) < 52)) continue;
    out.push({ x, y, kind: kinds[out.length % kinds.length], color: colors[Math.floor(r() * colors.length)], rot: (r() - 0.5) * 0.6 });
  }
  return out;
})();
const LIGHTS = (() => {
  const r = rng(555);
  const out = [];
  let tries = 0;
  while (out.length < 34 && tries++ < 6000) {
    const x = 350 + r() * 500; const y = 100 + r() * 465;
    if (!inTree(x, y)) continue;
    if (out.some((o) => Math.hypot(o[0] - x, o[1] - y) < 34)) continue;
    out.push([x, y, 4 + r() * 6, r() * 6]);
  }
  return out;
})();

function drawGarlands(ctx) {
  const lines = [[455, 245, 745, 265], [395, 360, 805, 385], [355, 482, 845, 500]];
  lines.forEach(([x0, y0, x1, y1], k) => {
    const cy = Math.max(y0, y1) + 34;
    ctx.strokeStyle = 'rgba(255,236,170,0.9)';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.quadraticCurveTo((x0 + x1) / 2, cy, x1, y1); ctx.stroke();
    let n = 0;
    for (let t = 0.03; t < 1; t += 0.05, n++) {
      const bx = (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * ((x0 + x1) / 2) + t * t * x1;
      const by = (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * cy + t * t * y1;
      ctx.fillStyle = (n + k) % 2 ? '#fff2c2' : '#f4b8c8';
      ctx.beginPath(); ctx.arc(bx, by, 4.5, 0, Math.PI * 2); ctx.fill();
    }
  });
}

function drawOrnament(ctx, o) {
  const { x, y, kind, color, rot } = o;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  if (kind === 'ball') {
    ctx.fillStyle = 'rgba(20,70,50,0.25)';
    ctx.beginPath(); ctx.arc(3, 5, 17, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#d8d0c0';
    ctx.beginPath(); ctx.roundRect(-6, -21, 12, 8, 2); ctx.fill();
    const g = ctx.createRadialGradient(-5, -5, 2, 0, 0, 18);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.25, color);
    g.addColorStop(1, shade(color, -0.25));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, 17, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(-15, 3); ctx.quadraticCurveTo(0, 9, 15, 3); ctx.stroke();
  } else if (kind === 'cane') {
    ctx.lineCap = 'round';
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#ffffff';
    ctx.beginPath(); ctx.moveTo(4, 26); ctx.lineTo(4, -8); ctx.arc(-6, -8, 10, 0, Math.PI, true); ctx.stroke();
    ctx.strokeStyle = '#e2463f'; ctx.lineCap = 'butt'; ctx.setLineDash([6, 7]);
    ctx.beginPath(); ctx.moveTo(4, 26); ctx.lineTo(4, -8); ctx.arc(-6, -8, 10, 0, Math.PI, true); ctx.stroke();
    ctx.setLineDash([]);
  } else if (kind === 'bow') {
    ctx.fillStyle = '#e2463f';
    ctx.beginPath(); ctx.ellipse(-12, -2, 13, 9, -0.4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(12, -2, 13, 9, 0.4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-3, 2); ctx.quadraticCurveTo(-12, 12, -12, 20); ctx.lineTo(-4, 17); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(3, 2); ctx.quadraticCurveTo(12, 12, 12, 20); ctx.lineTo(4, 17); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#b82f2a';
    ctx.beginPath(); ctx.arc(0, -1, 6, 0, Math.PI * 2); ctx.fill();
  } else if (kind === 'star') {
    star5(ctx, 0, 0, 17, 8, '#f7c537', '#e0a52a', 2);
  } else if (kind === 'bell') {
    ctx.fillStyle = '#f2c14e';
    ctx.beginPath(); ctx.moveTo(-15, 12); ctx.quadraticCurveTo(-14, -16, 0, -16); ctx.quadraticCurveTo(14, -16, 15, 12); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#d99a1c';
    ctx.beginPath(); ctx.arc(0, 14, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#e2463f';
    ctx.beginPath(); ctx.arc(0, -17, 5, 0, Math.PI * 2); ctx.fill();
  } else if (kind === 'flake') {
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3.5; ctx.lineCap = 'round';
    for (let k = 0; k < 6; k++) {
      ctx.rotate(Math.PI / 3);
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -16); ctx.moveTo(0, -9); ctx.lineTo(-5, -13); ctx.moveTo(0, -9); ctx.lineTo(5, -13); ctx.stroke();
    }
  }
  ctx.restore();
}

function drawLights(ctx, f = 0) {
  for (const [x, y, r, ph] of LIGHTS) sparkle(ctx, x, y, r, '#fffbe0', 0.45 + 0.55 * Math.abs(Math.sin(f / 4 + ph)));
}

// ---------- 양말 ----------
const SOCK_COLORS = ['#e2463f', '#4f7fd8', '#f0a43a', '#ec6fa8', '#8e5bd6', '#2fa39a'];
const sockColor = (id) => SOCK_COLORS[hash(id) % SOCK_COLORS.length];

function sockBody(ctx) {
  ctx.beginPath();
  ctx.moveTo(-0.25, 0.22);
  ctx.lineTo(-0.25, 0.7);
  ctx.quadraticCurveTo(-0.26, 0.99, 0.04, 0.99);
  ctx.lineTo(0.34, 0.99);
  ctx.quadraticCurveTo(0.58, 0.99, 0.58, 0.83);
  ctx.quadraticCurveTo(0.58, 0.67, 0.36, 0.67);
  ctx.lineTo(0.25, 0.67);
  ctx.lineTo(0.25, 0.22);
  ctx.closePath();
}
function cuffPath(ctx) {
  const cl = -0.34; const cr = 0.34; const ct = 0.05; const cb = 0.31; const n = 4;
  const span = cr - cl - 0.12;
  ctx.beginPath();
  ctx.moveTo(cl + 0.06, ct);
  for (let k = 0; k < n; k++) {
    const a = cl + 0.06 + (span * k) / n; const b = cl + 0.06 + (span * (k + 1)) / n;
    ctx.quadraticCurveTo((a + b) / 2, ct - 0.06, b, ct);
  }
  ctx.quadraticCurveTo(cr + 0.04, (ct + cb) / 2, cr - 0.06, cb);
  for (let k = 0; k < n; k++) {
    const a = cr - 0.06 - (span * k) / n; const b = cr - 0.06 - (span * (k + 1)) / n;
    ctx.quadraticCurveTo((a + b) / 2, cb + 0.06, b, cb);
  }
  ctx.quadraticCurveTo(cl - 0.04, (ct + cb) / 2, cl + 0.06, ct);
  ctx.closePath();
}

// (x, y) = 거는 고리, s = 양말 높이
function drawSock(ctx, x, y, s, id, label, angle = 0, glow = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(s, s);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const lw = 4.5 / s;
  const body = sockColor(id);

  if (glow > 0) {
    const g = ctx.createRadialGradient(0.12, 0.55, 0.1, 0.12, 0.55, 0.9);
    g.addColorStop(0, `rgba(255,230,140,${0.85 * glow})`);
    g.addColorStop(1, 'rgba(255,230,140,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0.12, 0.55, 0.9, 0, Math.PI * 2); ctx.fill();
  }
  ctx.save();
  ctx.translate(0.05, 0.05);
  sockBody(ctx);
  ctx.fillStyle = 'rgba(20,60,45,0.28)';
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = INK;
  ctx.lineWidth = lw * 0.8;
  ctx.beginPath(); ctx.ellipse(0, 0, 0.06, 0.09, 0, 0, Math.PI * 2); ctx.stroke();

  sockBody(ctx);
  const g = ctx.createLinearGradient(-0.25, 0, 0.58, 0);
  g.addColorStop(0, shade(body, 0.08));
  g.addColorStop(1, shade(body, -0.08));
  ctx.fillStyle = g;
  ctx.fill();
  ctx.save();
  sockBody(ctx);
  ctx.clip();
  ctx.fillStyle = '#fff8ec';
  ctx.beginPath(); ctx.arc(-0.25, 0.99, 0.2, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(0.6, 0.84, 0.18, 0, Math.PI * 2); ctx.fill();
  ctx.fillRect(-0.3, 0.43, 0.6, 0.07);
  ctx.fillRect(-0.3, 0.54, 0.6, 0.035);
  ctx.restore();
  sockBody(ctx);
  ctx.strokeStyle = INK;
  ctx.lineWidth = lw;
  ctx.stroke();

  cuffPath(ctx);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = lw;
  ctx.stroke();

  if (label) {
    ctx.font = `0.2px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = INK;
    ctx.fillText(label, 0, 0.19, 0.62);
  }
  ctx.restore();
}

// ---------- 레이어 (한 번만 그려 둬요) ----------
let backLayer = null; // 벽 · 바닥 · 벽난로
let treeLayer = null; // 트리 · 장식 · 별 · 선물
function back() {
  if (!backLayer) {
    ensureFont();
    const c = createCanvas(W, H);
    const ctx = c.getContext('2d');
    drawWall(ctx);
    drawFloor(ctx);
    drawFireplace(ctx);
    backLayer = c;
  }
  return backLayer;
}
function tree() {
  if (!treeLayer) {
    const c = createCanvas(W, H);
    const ctx = c.getContext('2d');
    drawTreeBody(ctx);
    drawGarlands(ctx);
    for (const o of ORNAMENTS) drawOrnament(ctx, o);
    drawStarTop(ctx);
    gift(ctx, 838, 560, 82, 70, '#c86bb0', '#f5d36a');
    gift(ctx, 770, 598, 92, 66, '#59a96a', '#e0473d');
    gift(ctx, 340, 642, 70, 52, '#4f7fd8', '#ffffff');
    treeLayer = c;
  }
  return treeLayer;
}

function vignette(ctx) {
  const g = ctx.createRadialGradient(CX, H * 0.45, H * 0.35, CX, H * 0.45, H * 0.95);
  g.addColorStop(0, 'rgba(60,30,10,0)');
  g.addColorStop(1, 'rgba(60,30,10,0.3)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function pageItems(list, page) {
  const start = page * PER_PAGE;
  return list.slice(start, start + PER_PAGE).map((p, k) => {
    const [x, y, rot, s] = SLOTS[FILL_ORDER[k]];
    return { ...p, x, y, rot, s };
  });
}

function drawPageBadge(ctx, page, pages, total) {
  // Jua 글꼴에 가운뎃점(·)이 없어서 점은 직접 그려요
  const left = `${page + 1} / ${pages}`;
  const right = `양말 ${total}개`;
  ctx.font = `30px ${FONT}`;
  const lw = ctx.measureText(left).width;
  const rw = ctx.measureText(right).width;
  const gap = 36;
  const w = lw + rw + gap + 48;
  const x0 = CX - w / 2;
  ctx.fillStyle = 'rgba(60,35,20,0.78)';
  ctx.beginPath(); ctx.roundRect(x0, H - 66, w, 46, 23); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(left, x0 + 24, H - 42);
  ctx.beginPath(); ctx.arc(x0 + 24 + lw + gap / 2, H - 43, 3.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillText(right, x0 + 24 + lw + gap, H - 42);
}

// 메인 패널 · 페이지 보기 (JPG)
function renderPage(list, page = pageCount(list.length) - 1, px = 1200) {
  ensureFont();
  const pages = pageCount(list.length);
  page = Math.max(0, Math.min(pages - 1, page));
  const c = createCanvas(px, Math.round((px * H) / W));
  const ctx = c.getContext('2d');
  ctx.scale(px / W, px / W);
  ctx.drawImage(back(), 0, 0);
  drawWindow(ctx, 0);
  drawFire(ctx, 0);
  ctx.drawImage(tree(), 0, 0);
  drawLights(ctx, 0);
  for (const it of pageItems(list, page)) drawSock(ctx, it.x, it.y, it.s, it.id, maskName(it.name), it.rot);
  vignette(ctx);
  drawPageBadge(ctx, page, pages, list.length);
  return c.toBuffer('image/jpeg', 90);
}

// ---------- 양말 걸기 GIF ----------
const easeOutBack = (t) => { const c1 = 1.70158; const c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
const easeOutBounce = (t) => {
  const n1 = 7.5625; const d1 = 2.75;
  if (t < 1 / d1) return n1 * t * t;
  if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
  if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
  return n1 * (t -= 2.625 / d1) * t + 0.984375;
};

function drawPointer(ctx, x, y) {
  const text = '내 양말';
  ctx.font = `34px ${FONT}`;
  const w = ctx.measureText(text).width + 36;
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - 64, w, 50, 25); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x - 10, y - 16); ctx.lineTo(x, y); ctx.lineTo(x + 10, y - 16); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillRect(x - 8, y - 20, 16, 7);
  ctx.fillStyle = '#e2463f';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y - 39);
}

function renderHangGif(list, userId, px = 600) {
  ensureFont();
  const idx = list.findIndex((p) => p.id === userId);
  const page = idx < 0 ? pageCount(list.length) - 1 : Math.floor(idx / PER_PAGE);
  const items = pageItems(list, page);
  const me = items.find((it) => it.id === userId) || { x: 590, y: 302, rot: 0, s: 98, id: userId, name: '' };
  // 본인한테만 보이는 GIF라서 내 이름은 가리지 않아요
  const meName = cleanName(me.name, 12);
  const meLabel = cleanName(me.name, 6);
  const sc = px / W;
  const ph = Math.round(H * sc);

  const layer = (draw) => {
    const c = createCanvas(px, ph);
    const x = c.getContext('2d');
    x.scale(sc, sc);
    draw(x);
    return c;
  };
  const backC = layer((x) => x.drawImage(back(), 0, 0));
  const treeC = layer((x) => x.drawImage(tree(), 0, 0));
  const socksC = layer((x) => { for (const it of items) if (it.id !== userId) drawSock(x, it.x, it.y, it.s, it.id, maskName(it.name), it.rot); });
  const vigC = layer(vignette);

  const canvas = createCanvas(px, ph);
  const ctx = canvas.getContext('2d');

  const IRIS = 12; const DROP = 22; const SWING = 18; const END = 22;
  const total = IRIS + DROP + SWING + END;
  const startDrop = IRIS - 2;
  const endStart = startDrop + DROP;
  // 프레임 하나 그리기
  const renderFrame = (f) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(backC, 0, 0);
    ctx.save(); ctx.scale(sc, sc); drawWindow(ctx, f); drawFire(ctx, f); ctx.restore();
    ctx.drawImage(treeC, 0, 0);
    ctx.save(); ctx.scale(sc, sc); drawLights(ctx, f); ctx.restore();
    ctx.drawImage(socksC, 0, 0);

    ctx.save();
    ctx.scale(sc, sc);
    if (f >= startDrop) {
      const dt = (f - startDrop) / DROP;
      let y = me.y; let angle = me.rot; let glow = 0; let s = me.s;
      const big = me.s * 1.3;
      if (dt < 1) {
        const e = easeOutBounce(dt);
        y = -big * 1.3 + (me.y + big * 1.3) * e;
        s = big + (me.s - big) * dt;
        angle = me.rot + 0.25 * (1 - dt) * Math.sin(dt * 10);
        for (let q = 1; q <= 4; q++) sparkle(ctx, me.x + Math.sin(q * 2.1 + f) * 22, y - q * 34, 13 - q * 2, '#fff3b0', 1 - q * 0.18);
      } else {
        const st = Math.min(1, (f - endStart) / SWING);
        angle = me.rot + 0.3 * Math.exp(-3.5 * st) * Math.cos(st * Math.PI * 5);
        glow = 0.6 + 0.3 * Math.sin(f / 2.5);
      }
      drawSock(ctx, me.x, y, s, userId, meLabel, angle, glow);
      if (dt >= 1) drawPointer(ctx, me.x + 0.12 * me.s, me.y - 16 - Math.abs(Math.sin(f / 3)) * 12);
    }
    ctx.restore();

    ctx.drawImage(vigC, 0, 0);

    ctx.save();
    ctx.scale(sc, sc);
    if (f >= endStart) {
      const t = Math.min(1, (f - endStart) / 14);
      if (t < 1) {
        for (let q = 0; q < 10; q++) {
          const a = (q / 10) * Math.PI * 2 + 0.3;
          const d = me.s * 0.55 + t * 110;
          sparkle(ctx, me.x + 0.15 * me.s + Math.cos(a) * d, me.y + 0.55 * me.s + Math.sin(a) * d, 16 * (1 - t) + 4, q % 2 ? '#ffe27a' : '#ffffff');
        }
      }
      const bt = Math.min(1, (f - endStart) / 10);
      const by = H + 10 - 108 * easeOutBack(bt);
      const text = `"${meName}" 님의 양말이 걸렸어요!`;
      ctx.font = `44px ${FONT}`;
      const w = Math.min(1000, ctx.measureText(text).width + 80);
      ctx.fillStyle = '#e2463f';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 6;
      ctx.beginPath(); ctx.roundRect(CX - w / 2, by - 6, w, 76, 38); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, CX, by + 32, w - 50);
    }
    // 시작: 동그랗게 열리는 장면
    if (f < IRIS) {
      const t = easeOutBack(f / (IRIS - 1));
      const rad = Math.max(1, t * 820);
      ctx.fillStyle = '#1a2450';
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.arc(CX, 330, rad, 0, Math.PI * 2, true);
      ctx.fill('evenodd');
      if (rad < 700) {
        for (let q = 0; q < 8; q++) {
          const a = (q / 8) * Math.PI * 2 + f / 4;
          sparkle(ctx, CX + Math.cos(a) * (rad + 30), 330 + Math.sin(a) * (rad + 30), 10, '#ffe27a');
        }
      }
    }
    ctx.restore();

    return ctx.getImageData(0, 0, px, ph).data;
  };

  // 색은 몇 장면만 보고 한 번에 정해요 (픽셀 일부만 써서 빠르게)
  const pick = [4, IRIS + 4, endStart, total - 1];
  const step = 3;
  const one = (px * ph) / step;
  const sample = new Uint8ClampedArray(Math.ceil(one) * 4 * pick.length + 16);
  let o = 0;
  for (const fi of pick) {
    const d = renderFrame(Math.min(fi, total - 1));
    for (let k = 0; k < d.length; k += 4 * step) {
      sample[o++] = d[k]; sample[o++] = d[k + 1]; sample[o++] = d[k + 2]; sample[o++] = 255;
    }
  }
  const pal = quantize(sample.subarray(0, o), 255);
  const palette = pal.slice();
  while (palette.length < 256) palette.push([0, 0, 0]);
  const TRANS = 255;

  // 색 → 팔레트 번호 (비슷한 색끼리 묶어서 기억해요)
  const cache = new Int16Array(1 << 18).fill(-1);
  const nearest = (r, g, b) => {
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    let v = cache[key];
    if (v < 0) {
      let bd = Infinity;
      for (let i = 0; i < pal.length; i++) {
        const q = pal[i];
        const dr = q[0] - r; const dg = q[1] - g; const db = q[2] - b;
        const dd = dr * dr * 3 + dg * dg * 4 + db * db * 2;
        if (dd < bd) { bd = dd; v = i; }
      }
      cache[key] = v;
    }
    return v;
  };

  // 바뀐 픽셀만 저장해요 (빠르고 용량도 작아요)
  const gif = GIFEncoder();
  const n = px * ph;
  let prev32 = null;
  for (let f = 0; f < total; f++) {
    const d = new Uint8Array(renderFrame(f)); // 복사해서 빠른 배열로
    const d32 = new Uint32Array(d.buffer, 0, n);
    const out = new Uint8Array(n);
    if (prev32) {
      for (let k = 0; k < n; k++) {
        if (d32[k] === prev32[k]) { out[k] = TRANS; continue; }
        const j = k << 2;
        out[k] = nearest(d[j], d[j + 1], d[j + 2]);
      }
    } else {
      for (let k = 0; k < n; k++) { const j = k << 2; out[k] = nearest(d[j], d[j + 1], d[j + 2]); }
    }
    prev32 = d32;
    gif.writeFrame(out, px, ph, {
      palette, first: f === 0, delay: f === total - 1 ? 5000 : 40, repeat: 0,
      transparent: f > 0, transparentIndex: TRANS, dispose: 1,
    });
  }
  gif.finish();
  return Buffer.from(gif.bytes());
}

module.exports = { renderPage, renderHangGif, maskName, cleanName, pageCount, PER_PAGE };
