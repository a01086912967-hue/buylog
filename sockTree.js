// 양말 트리 그림
// - renderTreePng(list)        : 메인 패널용 트리 (참가자 양말 전부, 이름은 가려서)
// - renderHangGif(list, userId): 양말 걸기 버튼 등장씬 (트리가 뜨고 → 내 양말이 떨어져서 걸림)
// list = [{ id, name }] (참가 순서)
const path = require('path');
const fs = require('fs');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
const { GIFEncoder, quantize, applyPalette } = require('gifenc');

const D = 1000; // 설계 크기 (그릴 때 원하는 크기로 줄여요)
const FONT = 'SockJua';
const INK = '#4a2a1c';
const GREEN = '#21a557';
const GREEN_DARK = '#178a46';
const BG = '#fffaf2';

let fontReady = false;
function ensureFont() {
  if (fontReady) return;
  const f = path.join(__dirname, 'Jua-Regular.ttf');
  if (fs.existsSync(f)) GlobalFonts.registerFromPath(f, FONT);
  fontReady = true;
}

// ---------- 이름 가리기 (soddu → so**u) ----------
function maskName(name) {
  const c = [...String(name || '').replace(/\s+/g, '')];
  if (!c.length) return '***';
  if (c.length <= 2) return c[0] + '*';
  if (c.length === 3) return c[0] + '*' + c[2];
  if (c.length === 4) return c[0] + c[1] + '*' + c[3];
  const stars = Math.min(4, c.length - 3);
  return c[0] + c[1] + '*'.repeat(stars) + c[c.length - 1];
}

// ---------- 고정 난수 ----------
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

// ---------- 트리 ----------
const CX = 500;
const TIERS = [ // 아래 → 위 순서로 그려요
  { top: 455, bottom: 815, half: 400, bumps: 7 },
  { top: 330, bottom: 650, half: 335, bumps: 6 },
  { top: 215, bottom: 495, half: 268, bumps: 5 },
  { top: 120, bottom: 345, half: 195, bumps: 4 },
];

function tierPath(ctx, t) {
  const { top, bottom, half, bumps } = t;
  const L = CX - half;
  const R = CX + half;
  const bw = (R - L) / bumps;
  const midY = (top + bottom) / 2;
  ctx.beginPath();
  ctx.moveTo(CX - 26, top + 22);
  ctx.quadraticCurveTo(CX, top - 14, CX + 26, top + 22);
  ctx.quadraticCurveTo(CX + half * 0.42, top + (midY - top) * 0.75, CX + half * 0.55, midY);
  ctx.quadraticCurveTo(CX + half * 0.88, midY + 10, R, bottom - 24);
  // 아래 뭉게뭉게 (오른쪽 → 왼쪽)
  for (let k = 0; k < bumps; k++) {
    const x0 = R - bw * k;
    const x1 = R - bw * (k + 1);
    ctx.quadraticCurveTo(x0 + (k === 0 ? 8 : 0), bottom + 30, (x0 + x1) / 2, bottom + 26);
    ctx.quadraticCurveTo(x1 - (k === bumps - 1 ? 8 : 0), bottom + 30, x1, bottom - 4 - (k === bumps - 1 ? 20 : 0));
  }
  ctx.quadraticCurveTo(CX - half * 0.88, midY + 10, CX - half * 0.55, midY);
  ctx.quadraticCurveTo(CX - half * 0.42, top + (midY - top) * 0.75, CX - 26, top + 22);
  ctx.closePath();
}

const LIGHTS = (() => {
  const r = rng(77);
  const out = [];
  const colors = ['#ef4444', '#facc15', '#ffffff'];
  for (const t of TIERS) {
    for (let k = 0; k < 6; k++) {
      const y = t.top + 70 + r() * (t.bottom - t.top - 100);
      const w = t.half * ((y - t.top) / (t.bottom - t.top)) * 0.8;
      out.push([CX - w + r() * 2 * w, y, colors[out.length % 3]]);
    }
  }
  return out;
})();

function drawStar(ctx, x, y, R, r, fill, stroke, lw) {
  ctx.beginPath();
  for (let k = 0; k < 10; k++) {
    const a = -Math.PI / 2 + (k * Math.PI) / 5;
    const rad = k % 2 ? r : R;
    ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) { ctx.lineJoin = 'round'; ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
}

function ornament(ctx, x, y, r, fill, stripe) {
  ctx.strokeStyle = INK;
  ctx.lineWidth = 9;
  ctx.beginPath(); ctx.moveTo(x, y - r - 24); ctx.lineTo(x, y - r); ctx.stroke();
  ctx.fillStyle = '#f2f2f2';
  ctx.beginPath(); ctx.roundRect(x - 11, y - r - 10, 22, 14, 4); ctx.fill(); ctx.stroke();
  ctx.fillStyle = fill;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  if (stripe) {
    ctx.save(); ctx.clip();
    ctx.strokeStyle = stripe; ctx.lineWidth = 9;
    for (let k = -2; k <= 2; k++) { ctx.beginPath(); ctx.moveTo(x - r + k * 18, y + r); ctx.lineTo(x + r + k * 18, y - r); ctx.stroke(); }
    ctx.restore();
  }
  ctx.strokeStyle = INK; ctx.lineWidth = 9;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath(); ctx.ellipse(x - r * 0.35, y - r * 0.35, r * 0.2, r * 0.13, -0.7, 0, Math.PI * 2); ctx.fill();
}

function drawTree(ctx) {
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // 기둥
  ctx.fillStyle = '#b5713e';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 13;
  ctx.beginPath(); ctx.roundRect(440, 790, 120, 105, 18); ctx.fill(); ctx.stroke();

  for (const t of TIERS) {
    tierPath(ctx, t);
    ctx.fillStyle = GREEN;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = GREEN_DARK;
    ctx.fillRect(0, t.bottom - 10, D, 80);
    ctx.restore();
    tierPath(ctx, t);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 13;
    ctx.stroke();
  }

  for (const [x, y, c] of LIGHTS) {
    ctx.fillStyle = c;
    ctx.beginPath(); ctx.ellipse(x, y, 9, 11, 0.3, 0, Math.PI * 2); ctx.fill();
  }

  ornament(ctx, 240, 560, 30, '#e5483f');
  ornament(ctx, 805, 790, 30, '#ffffff', '#e5483f');
  drawStar(ctx, CX, 100, 62, 27, '#ffd43b', INK, 12);
}

// ---------- 양말 ----------
const SOCK_COLORS = ['#e8403b', '#3b7de8', '#f2a93b', '#ec6fa8', '#8e5bd6', '#21a2a0'];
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
  const cl = -0.33; const cr = 0.33; const ct = 0.06; const cb = 0.29; const n = 4;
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

// (x, y) = 거는 고리 위치, s = 양말 높이
function drawSock(ctx, x, y, s, id, label, angle = 0, glow = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(s, s);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const lw = Math.max(0.05, 6.5 / s);

  if (glow > 0) {
    ctx.fillStyle = `rgba(255,214,59,${0.5 * glow})`;
    ctx.beginPath(); ctx.ellipse(0.12, 0.55, 0.78, 0.78, 0, 0, Math.PI * 2); ctx.fill();
  }

  ctx.strokeStyle = INK;
  ctx.lineWidth = lw * 0.8;
  ctx.beginPath(); ctx.ellipse(0, 0.02, 0.07, 0.1, 0, 0, Math.PI * 2); ctx.stroke();

  sockBody(ctx);
  ctx.fillStyle = sockColor(id);
  ctx.fill();
  ctx.save();
  sockBody(ctx);
  ctx.clip();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(-0.25, 0.99, 0.2, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(0.6, 0.84, 0.18, 0, Math.PI * 2); ctx.fill();
  ctx.fillRect(-0.3, 0.42, 0.6, 0.07);
  ctx.fillRect(-0.3, 0.53, 0.6, 0.035);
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

// ---------- 양말 자리 ----------
function inTree(x, y, margin) {
  for (const t of TIERS) {
    if (y < t.top + 55 || y > t.bottom - 5) continue;
    const w = t.half * Math.min(1, 0.3 + 0.78 * (y - t.top) / (t.bottom - t.top)) - margin;
    if (Math.abs(x - CX) <= w) return true;
  }
  return false;
}

const SIZES = [150, 130, 112, 98, 86, 76, 66, 58, 50, 44];
const gridCache = new Map();
function grid(s) {
  if (gridCache.has(s)) return gridCache.get(s);
  const pts = [];
  const dx = s * 0.92;
  const dy = s * 1.0;
  let rowI = 0;
  for (let y = 200; y + s < 840; y += dy, rowI++) {
    const off = rowI % 2 ? dx / 2 : 0;
    for (let x = 100 + off; x < 900; x += dx) {
      if (inTree(x, y, s * 0.3) && inTree(x + s * 0.5, y + s * 0.7, 0) && inTree(x - s * 0.3, y + s * 0.6, 0)) {
        pts.push([x, y]);
      }
    }
  }
  const r = rng(1225 + s); // 골고루 섞기 (먼저 건 양말이 한쪽에 몰리지 않게)
  for (let k = pts.length - 1; k > 0; k--) {
    const j = Math.floor(r() * (k + 1));
    [pts[k], pts[j]] = [pts[j], pts[k]];
  }
  gridCache.set(s, pts);
  return pts;
}

// 너무 많으면 최근 양말 위주로 보여줘요
function layout(list) {
  let size = SIZES[SIZES.length - 1];
  for (const s of SIZES) if (grid(s).length >= list.length) { size = s; break; }
  const pts = grid(size);
  const shown = list.length > pts.length ? list.slice(list.length - pts.length) : list;
  const items = shown.map((p, k) => ({ ...p, x: pts[k][0], y: pts[k][1], s: size }));
  items.sort((a, b) => a.y - b.y || a.x - b.x);
  return { items, hidden: list.length - shown.length, size };
}

function drawSnow(ctx, f) {
  const r = rng(99);
  ctx.fillStyle = 'rgba(150,185,225,0.55)';
  for (let k = 0; k < 40; k++) {
    const x0 = r() * D; const y0 = r() * D; const v = 4 + r() * 4; const rad = 3 + r() * 5; const ph = r() * 6;
    const y = (y0 + f * v) % D;
    const x = x0 + Math.sin(f / 9 + ph) * 10;
    ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
  }
}

function drawCountBadge(ctx, total, hidden) {
  const text = hidden > 0 ? `양말 ${total}개 · 최근 ${total - hidden}개` : `걸린 양말 ${total}개`;
  ctx.font = `42px ${FONT}`;
  const w = ctx.measureText(text).width + 60;
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 8;
  ctx.beginPath(); ctx.roundRect(CX - w / 2, 912, w, 66, 33); ctx.fill(); ctx.stroke();
  ctx.fillStyle = INK;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, CX, 947);
}

function drawTreeWithSocks(ctx, lay, skipId) {
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, D, D);
  drawTree(ctx);
  const showNames = lay.size >= 58;
  for (const it of lay.items) {
    if (it.id === skipId) continue;
    drawSock(ctx, it.x, it.y, it.s, it.id, showNames ? maskName(it.name) : '');
  }
}

// ---------- 메인 패널 PNG ----------
function renderTreePng(list, px = 1000) {
  ensureFont();
  const c = createCanvas(px, px);
  const ctx = c.getContext('2d');
  ctx.scale(px / D, px / D);
  const lay = layout(list);
  drawTreeWithSocks(ctx, lay);
  drawCountBadge(ctx, list.length, lay.hidden);
  return c.toBuffer('image/png');
}

// "내 양말" 말풍선
function drawPointer(ctx, x, y) {
  const text = '내 양말';
  ctx.font = `40px ${FONT}`;
  const w = ctx.measureText(text).width + 40;
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 7;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - 76, w, 58, 29);
  ctx.moveTo(x - 12, y - 19); ctx.lineTo(x, y); ctx.lineTo(x + 12, y - 19);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x - 10, y - 24, 20, 8);
  ctx.fillStyle = '#e5483f';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y - 46);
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

function renderHangGif(list, userId, px = 480) {
  ensureFont();
  const lay = layout(list);
  const me = lay.items.find((it) => it.id === userId);
  const meName = maskName((list.find((p) => p.id === userId) || {}).name);
  const sc = px / D;

  // 트리 + 다른 양말은 한 번만 그려 둬요
  const base = createCanvas(px, px);
  const bctx = base.getContext('2d');
  bctx.scale(sc, sc);
  drawTreeWithSocks(bctx, lay, userId);

  const canvas = createCanvas(px, px);
  const ctx = canvas.getContext('2d');

  const POP = 14; const DROP = 22; const SWING = 18; const END = 20;
  const total = POP + DROP + SWING + END;
  const tx = me ? me.x : CX; const ty = me ? me.y : 520;
  const finalS = me ? me.s : 120;
  const big = Math.max(finalS, 120);

  const frames = [];
  for (let f = 0; f < total; f++) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, px, px);

    // 1) 트리 등장
    const pt = Math.min(1, f / (POP - 1));
    const k = f < POP ? Math.max(0.02, easeOutBack(pt)) : 1;
    ctx.save();
    ctx.globalAlpha = Math.min(1, pt * 1.8 + 0.05);
    ctx.translate(px / 2, px * 0.9);
    ctx.scale(k, k);
    ctx.translate(-px / 2, -px * 0.9);
    ctx.drawImage(base, 0, 0);
    ctx.restore();

    ctx.save();
    ctx.scale(sc, sc);
    drawSnow(ctx, f);

    // 2) 내 양말이 위에서 떨어져서 걸려요 (크게 → 제자리 크기로)
    const startF = POP - 4;
    if (f >= startF) {
      const dt = (f - startF) / DROP;
      let y = ty; let angle = 0; let s = finalS; let glow = 0;
      if (dt < 1) {
        const e = easeOutBounce(dt);
        y = -big * 1.2 + (ty + big * 1.2) * e;
        s = big + (finalS - big) * dt;
        angle = 0.25 * (1 - dt) * Math.sin(dt * 10);
        for (let q = 1; q <= 4; q++) {
          drawStar(ctx, tx + Math.sin(q * 2.1 + f) * 26, y - q * 38, 15 - q * 2.5, 6.5 - q, q % 2 ? '#ffd43b' : '#ffffff', INK, 3);
        }
      } else {
        const st = Math.min(1, (f - startF - DROP) / SWING);
        angle = 0.3 * Math.exp(-3.5 * st) * Math.cos(st * Math.PI * 5);
        glow = 0.75 + 0.25 * Math.sin(f / 2.5);
      }
      drawSock(ctx, tx, y, s, userId, s >= 58 ? meName : '', angle, glow);
      if (dt >= 1) drawPointer(ctx, tx + 0.1 * finalS, ty - 24 - Math.abs(Math.sin(f / 3)) * 16);
    }

    // 3) 반짝 + 문구
    const endStart = startF + DROP;
    if (f >= endStart) {
      const t = Math.min(1, (f - endStart) / 14);
      if (t < 1) {
        for (let q = 0; q < 10; q++) {
          const a = (q / 10) * Math.PI * 2 + 0.3;
          const d = finalS * 0.6 + t * 120;
          const ss = 22 * (1 - t) + 4;
          drawStar(ctx, tx + 0.15 * finalS + Math.cos(a) * d, ty + 0.55 * finalS + Math.sin(a) * d, ss, ss * 0.45, q % 2 ? '#ffd43b' : '#ff8fb1', null, 0);
        }
      }
      const bt = Math.min(1, (f - endStart) / 10);
      const by = 1010 - 125 * easeOutBack(bt);
      const text = `${meName}님의 양말이 걸렸어요!`;
      ctx.font = `52px ${FONT}`;
      const w = Math.min(940, ctx.measureText(text).width + 84);
      ctx.fillStyle = '#e5483f';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 9;
      ctx.beginPath(); ctx.roundRect(CX - w / 2, by - 6, w, 86, 43); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, CX, by + 38, w - 50);
    }
    ctx.restore();

    frames.push(ctx.getImageData(0, 0, px, px).data);
  }

  // 색은 한 번만 정해요 (깜빡임 없고 용량도 작아요)
  const len = frames[0].length;
  const pick = [POP - 1, POP + 8, POP + DROP, total - 1];
  const sample = new Uint8ClampedArray(len * pick.length);
  pick.forEach((fi, n) => sample.set(frames[Math.min(fi, total - 1)], len * n));
  const palette = quantize(sample, 256);
  const gif = GIFEncoder();
  frames.forEach((data, f) => {
    gif.writeFrame(applyPalette(data, palette), px, px, {
      palette, first: f === 0, delay: f === total - 1 ? 5000 : 40, repeat: 0,
    });
  });
  gif.finish();
  return Buffer.from(gif.bytes());
}

module.exports = { renderTreePng, renderHangGif, maskName };
