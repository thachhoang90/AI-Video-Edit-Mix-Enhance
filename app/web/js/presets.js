// Mẫu chữ, bộ lọc, chuyển cảnh, hiệu ứng vào/ra — dùng chung file data/presets.json với máy chủ
import { clamp } from './util.js';

export const PRESETS = await (await fetch('/data/presets.json')).json();

export const TRACK_NAMES = {
  video: 'Video chính', overlay: 'Lớp phủ', text: 'Chữ', subtitle: 'Phụ đề', music: 'Nhạc', sfx: 'Hiệu ứng âm thanh',
};
export const TRACK_ORDER = ['video', 'overlay', 'text', 'subtitle', 'music', 'sfx'];

// ------------------------------------------------------------------ ma trận màu (khớp core/colors.py)
const I3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
function opMatrix(op) {
  const n = op[0];
  if (n === 'saturate') {
    const s = op[1];
    return [[[0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
      [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
      [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]], [0, 0, 0]];
  }
  if (n === 'hue') {
    const a = op[1] * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return [[[0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928],
      [0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283],
      [0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072]], [0, 0, 0]];
  }
  if (n === 'sepia') {
    const k = 1 - op[1];
    return [[[0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k],
      [0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k],
      [0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k]], [0, 0, 0]];
  }
  if (n === 'grayscale') {
    const k = 1 - op[1];
    return [[[0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k],
      [0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k],
      [0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k]], [0, 0, 0]];
  }
  if (n === 'brightness') { const b = op[1]; return [[[b, 0, 0], [0, b, 0], [0, 0, b]], [0, 0, 0]]; }
  if (n === 'contrast') { const c = op[1], o = 0.5 - 0.5 * c; return [[[c, 0, 0], [0, c, 0], [0, 0, c]], [o, o, o]]; }
  if (n === 'tint') return [[[op[1], 0, 0], [0, op[2], 0], [0, 0, op[3]]], [0, 0, 0]];
  if (n === 'lift') return [I3.map((r) => r.slice()), [op[1], op[2], op[3]]];
  return [I3.map((r) => r.slice()), [0, 0, 0]];
}
const mul = (a, b) => a.map((_, i) => [0, 1, 2].map((j) => a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j]));
const mulv = (a, v) => a.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);

export function filterMatrix(id, intensity = 1) {
  const f = PRESETS.filters.find((x) => x.id === id);
  if (!f || !f.ops.length || intensity <= 0.001) return null;
  let m = I3.map((r) => r.slice()), o = [0, 0, 0];
  for (const op of f.ops) {
    const [om, oo] = opMatrix(op);
    m = mul(om, m);
    o = mulv(om, o).map((x, i) => x + oo[i]);
  }
  const k = clamp(intensity, 0, 1);
  m = m.map((r, i) => r.map((v, j) => I3[i][j] + k * (v - I3[i][j])));
  o = o.map((x) => x * k);
  return [m, o];
}

let svgRoot = null;
const filterIds = new Map();
export function cssFilterFor(id, intensity = 1) {
  const fm = filterMatrix(id, intensity);
  if (!fm) return 'none';
  const key = `${id}_${Math.round(intensity * 100)}`;
  if (filterIds.has(key)) return filterIds.get(key);
  if (!svgRoot) {
    svgRoot = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svgRoot.setAttribute('width', '0');
    svgRoot.setAttribute('height', '0');
    svgRoot.style.position = 'absolute';
    document.body.appendChild(svgRoot);
  }
  const [m, o] = fm;
  const fid = 'flt_' + key.replace(/[^a-z0-9_]/gi, '');
  const vals = [...m[0], 0, o[0], ...m[1], 0, o[1], ...m[2], 0, o[2], 0, 0, 0, 1, 0].map((v) => v.toFixed(5)).join(' ');
  const flt = document.createElementNS('http://www.w3.org/2000/svg', 'filter');
  flt.setAttribute('id', fid);
  flt.setAttribute('color-interpolation-filters', 'sRGB');
  const fe = document.createElementNS('http://www.w3.org/2000/svg', 'feColorMatrix');
  fe.setAttribute('type', 'matrix');
  fe.setAttribute('values', vals);
  flt.appendChild(fe);
  svgRoot.appendChild(flt);
  const css = `url(#${fid})`;
  filterIds.set(key, css);
  return css;
}

// ------------------------------------------------------------------ hiệu ứng vào/ra (khớp core/render.py)
const easeOut = (p) => 1 - Math.pow(1 - p, 3);
const back = (p) => 1 + 2.70158 * Math.pow(p - 1, 3) + 1.70158 * Math.pow(p - 1, 2);

export function animState(clip, t, W, H, refStart, refEnd) {
  const st = { alpha: 1, dx: 0, dy: 0, scale: 1 };
  const dur = Math.max(0.04, refEnd - refStart);
  const ai = clip.animIn || {}, ao = clip.animOut || {};
  const ti = ai.type || 'none', to = ao.type || 'none';
  let di = ti !== 'none' ? +(ai.duration ?? 0.5) : 0;
  let dO = to !== 'none' ? +(ao.duration ?? 0.5) : 0;
  if (di + dO > dur) { const k = dur / (di + dO); di *= k; dO *= k; }
  const DX = 0.25 * W, DY = 0.25 * H;
  if (di > 0.01) {
    const p = clamp((t - refStart) / di, 0, 1), e = easeOut(p);
    st.alpha *= p;
    if (ti === 'slide_left') st.dx += (1 - e) * DX;
    else if (ti === 'slide_right') st.dx -= (1 - e) * DX;
    else if (ti === 'slide_up') st.dy += (1 - e) * DY;
    else if (ti === 'slide_down') st.dy -= (1 - e) * DY;
    else if (ti === 'zoom_in') st.scale *= 0.3 + 0.7 * e;
    else if (ti === 'zoom_out') st.scale *= 1.6 - 0.6 * e;
    else if (ti === 'pop') st.scale *= back(p);
  }
  if (dO > 0.01) {
    const p = clamp((refEnd - t) / dO, 0, 1), e = easeOut(p);
    st.alpha *= p;
    if (to === 'slide_left') st.dx -= (1 - e) * DX;
    else if (to === 'slide_right') st.dx += (1 - e) * DX;
    else if (to === 'slide_up') st.dy -= (1 - e) * DY;
    else if (to === 'slide_down') st.dy += (1 - e) * DY;
    else if (to === 'zoom_in') st.scale *= 1 + 0.6 * (1 - e);
    else if (to === 'zoom_out') st.scale *= 0.3 + 0.7 * e;
    else if (to === 'pop') st.scale *= back(p);
  }
  st.scale = Math.max(0.001, st.scale);
  return st;
}

// ------------------------------------------------------------------ chuyển cảnh (công thức theo vf_xfade.c)
const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

let maskCanvas = null, tmpCanvas = null;
function getCanvas(which, w, h) {
  let c = which === 'mask' ? maskCanvas : tmpCanvas;
  if (!c) { c = document.createElement('canvas'); if (which === 'mask') maskCanvas = c; else tmpCanvas = c; }
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return c;
}

function maskBlend(ctx, A, B, W, H, fn) {
  // out = A*s + B*(1-s); s tính trên lưới nhỏ rồi phóng to mượt
  const mw = 96, mh = Math.max(8, Math.round(96 * H / W));
  const mc = getCanvas('mask', mw, mh);
  const mctx = mc.getContext('2d');
  const img = mctx.createImageData(mw, mh);
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      const s = fn((x + 0.5) * W / mw, (y + 0.5) * H / mh);
      const i = (y * mw + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = Math.round(clamp(s, 0, 1) * 255);
    }
  }
  mctx.putImageData(img, 0, 0);
  const tc = getCanvas('tmp', W, H);
  const tctx = tc.getContext('2d');
  tctx.globalCompositeOperation = 'source-over';
  tctx.clearRect(0, 0, W, H);
  tctx.drawImage(A, 0, 0);
  tctx.globalCompositeOperation = 'destination-in';
  tctx.imageSmoothingEnabled = true;
  tctx.drawImage(mc, 0, 0, W, H);
  tctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(B, 0, 0);
  ctx.drawImage(tc, 0, 0);
}

// A, B: canvas đã dựng sẵn khung hình; q: tỉ lệ đã chạy (0..1) => progress của ffmpeg P = 1 - q
export function drawTransition(ctx, type, q, A, B, W, H) {
  const P = 1 - clamp(q, 0, 1);
  ctx.save();
  switch (type) {
    case 'fadeblack':
    case 'fadewhite': {
      const bg = type === 'fadeblack' ? '#000' : '#fff';
      const s1 = smoothstep(0.8, 1, P), s2 = smoothstep(0.2, 1, P);
      // out = (A*s1 + bg*(1-s1))*P + (bg*s2 + B*(1-s2))*(1-P)
      const wA = s1 * P, wB = (1 - s2) * (1 - P);
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      // dùng 'lighter' để cộng có trọng số trên nền đen, rồi trộn nền
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = wA; ctx.drawImage(A, 0, 0);
      ctx.globalAlpha = wB; ctx.drawImage(B, 0, 0);
      const wBg = 1 - wA - wB;
      if (bg === '#fff' && wBg > 0) { ctx.globalAlpha = wBg; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); }
      break;
    }
    case 'wipeleft': {
      ctx.drawImage(A, 0, 0);
      const z = W * P;
      ctx.beginPath(); ctx.rect(z, 0, W - z, H); ctx.clip(); ctx.drawImage(B, 0, 0);
      break;
    }
    case 'wiperight': {
      ctx.drawImage(A, 0, 0);
      const z = W * (1 - P);
      ctx.beginPath(); ctx.rect(0, 0, z, H); ctx.clip(); ctx.drawImage(B, 0, 0);
      break;
    }
    case 'slideleft':
      ctx.drawImage(A, -(1 - P) * W, 0); ctx.drawImage(B, P * W, 0); break;
    case 'slideright':
      ctx.drawImage(A, (1 - P) * W, 0); ctx.drawImage(B, -P * W, 0); break;
    case 'slideup':
      ctx.drawImage(A, 0, -(1 - P) * H); ctx.drawImage(B, 0, P * H); break;
    case 'circleopen': {
      const z = Math.hypot(W / 2, H / 2), p = (P - 0.5) * 3;
      maskBlend(ctx, A, B, W, H, (x, y) => smoothstep(0, 1, Math.hypot(x - W / 2, y - H / 2) / z + p));
      break;
    }
    case 'radial': {
      const off = (P - 0.5) * Math.PI * 2.5;
      maskBlend(ctx, A, B, W, H, (x, y) => 1 - smoothstep(0, 1, Math.atan2(x - W / 2, y - H / 2) - off));
      break;
    }
    case 'zoomin': {
      const zf = smoothstep(0.5, 1, P), m = smoothstep(0, 0.5, P);
      ctx.drawImage(B, 0, 0);
      ctx.globalAlpha = m;
      if (zf > 0.02) {
        const s = 1 / zf;
        ctx.drawImage(A, W / 2 - W * s / 2, H / 2 - H * s / 2, W * s, H * s);
      } else {
        ctx.drawImage(A, W / 2 - 1, H / 2 - 1, 2, 2, 0, 0, W, H);
      }
      break;
    }
    case 'pixelize': {
      const d = Math.min(P, 1 - P), dist = Math.ceil(d * 50) / 50;
      const sq = 2 * dist * Math.min(W, H) / 20;
      const tc = getCanvas('tmp', W, H), tctx = tc.getContext('2d');
      tctx.globalCompositeOperation = 'source-over';
      tctx.globalAlpha = 1; tctx.clearRect(0, 0, W, H);
      tctx.drawImage(B, 0, 0); tctx.globalAlpha = P; tctx.drawImage(A, 0, 0); tctx.globalAlpha = 1;
      if (sq >= 2) {
        const sw = Math.max(1, Math.round(W / sq)), sh = Math.max(1, Math.round(H / sq));
        const mc = getCanvas('mask', sw, sh), mctx = mc.getContext('2d');
        mctx.imageSmoothingEnabled = false; mctx.drawImage(tc, 0, 0, sw, sh);
        ctx.imageSmoothingEnabled = false; ctx.drawImage(mc, 0, 0, W, H); ctx.imageSmoothingEnabled = true;
      } else ctx.drawImage(tc, 0, 0);
      break;
    }
    default: // fade
      ctx.drawImage(B, 0, 0); ctx.globalAlpha = P; ctx.drawImage(A, 0, 0);
  }
  ctx.restore();
}

export function transitionDuration(prev, clip) {
  const tr = clip.transition || {};
  if (!prev || !tr.type || tr.type === 'none') return 0;
  const d = Math.min(+(tr.duration ?? 0.5), prev.duration, clip.duration);
  return d >= 0.1 ? d : 0;
}

export function fontFile(family, weight, italic) {
  const fam = PRESETS.fonts[family] || PRESETS.fonts['Be Vietnam Pro'];
  const weights = [...new Set(Object.keys(fam).map((k) => parseInt(k, 10)))].sort((a, b) => a - b);
  let best = weights[0];
  for (const w of weights) if (Math.abs(w - weight) < Math.abs(best - weight) || (Math.abs(w - weight) === Math.abs(best - weight) && w > best)) best = w;
  return { weight: best, italic: !!(italic && fam[best + 'i']) };
}

export function fontFaceCSS() {
  let css = '';
  for (const [fam, files] of Object.entries(PRESETS.fonts)) {
    for (const [k, file] of Object.entries(files)) {
      const italic = k.endsWith('i');
      css += `@font-face{font-family:"${fam}";src:url("/fonts/${file}") format("truetype");font-weight:${parseInt(k, 10)};font-style:${italic ? 'italic' : 'normal'};font-display:block}\n`;
    }
  }
  return css;
}
