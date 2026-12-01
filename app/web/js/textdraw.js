// Vẽ chữ / phụ đề lên canvas. Dùng chung cho khung xem trước và ảnh PNG gửi lên khi xuất,
// nên xem trước thế nào thì xuất ra đúng như vậy. Quy ước giống core/textrender.py.
import { PRESETS, fontFile } from './presets.js';
import { hexToRgba, nfc } from './util.js';

const layerCache = new Map();

export function fontString(st, size) {
  const f = fontFile(st.font || 'Be Vietnam Pro', st.weight || 700, st.italic);
  return `${f.italic ? 'italic ' : ''}${f.weight} ${Math.max(1, Math.round(size))}px "${st.font || 'Be Vietnam Pro'}"`;
}

export async function preloadFonts() {
  const jobs = [];
  for (const [fam, files] of Object.entries(PRESETS.fonts)) {
    for (const k of Object.keys(files)) {
      jobs.push(document.fonts.load(`${k.endsWith('i') ? 'italic ' : ''}${parseInt(k, 10)} 40px "${fam}"`, 'Tiếng Việt ạ'));
    }
  }
  await Promise.allSettled(jobs);
}

function wrapLines(ctx, text, maxW) {
  const out = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const w of para.split(' ')) {
      const cand = line ? line + ' ' + w : w;
      if (line && ctx.measureText(cand).width > maxW) { out.push(line); line = w; } else line = cand;
    }
    out.push(line);
  }
  return out;
}

const measureCanvas = document.createElement('canvas').getContext('2d');

// Dựng lớp chữ chưa xoay (kèm lề cho viền/bóng). Trả về {canvas, bw, bh, pad, margin}
export function textLayer(clip, W, H) {
  const st = clip.style || {};
  const tr = clip.transform || {};
  const key = JSON.stringify([clip.text, st, tr.scale, W, H]);
  if (layerCache.has(key)) {
    const v = layerCache.get(key);
    layerCache.delete(key);
    layerCache.set(key, v);
    return v;
  }
  const k = Math.min(W, H) / 1080 * (tr.scale ?? 1);
  let text = nfc(clip.text ?? '');
  if (st.uppercase) text = text.toUpperCase();
  const size = Math.max(4, Math.round((st.size ?? 72) * k));
  const font = fontString(st, size);
  const mctx = measureCanvas;
  mctx.font = font;
  const ls = (st.letterSpacing || 0) * k;
  mctx.letterSpacing = ls ? ls + 'px' : '0px';
  const lines = wrapLines(mctx, text, W * 0.9);
  const m = mctx.measureText('Hg');
  const asc = m.fontBoundingBoxAscent ?? size * 0.9, desc = m.fontBoundingBoxDescent ?? size * 0.25;
  const lh = size * (st.lineHeight ?? 1.2);
  const widths = lines.map((l) => mctx.measureText(l).width);
  const bw = Math.max(1, ...widths), bh = lh * lines.length;
  const stroke = st.stroke || {}, bg = st.bg || {}, sh = st.shadow || {};
  const sw = (stroke.width || 0) * k;
  const pad = (bg.opacity || 0) > 0 ? (bg.padding ?? 0.3) * size : 0;
  const shOn = (sh.opacity || 0) > 0;
  const sblur = shOn ? (sh.blur || 0) * k : 0;
  const sx = shOn ? (sh.x || 0) * k : 0, sy = shOn ? (sh.y || 0) * k : 0;
  const margin = Math.floor(sw + sblur * 2 + Math.max(Math.abs(sx), Math.abs(sy)) + pad + 6);
  const iw = Math.ceil(bw + 2 * margin), ih = Math.ceil(bh + 2 * margin);
  const cv = document.createElement('canvas');
  cv.width = iw; cv.height = ih;
  const ctx = cv.getContext('2d');
  const ox = margin, oy = margin;
  const align = st.align || 'center';
  const lineX = (i) => (align === 'left' ? ox : align === 'right' ? ox + bw - widths[i] : ox + (bw - widths[i]) / 2);
  const baseY = (i) => oy + i * lh + (lh - (asc + desc)) / 2 + asc;
  const setup = (c) => { c.font = font; c.letterSpacing = ls ? ls + 'px' : '0px'; c.textBaseline = 'alphabetic'; c.textAlign = 'left'; c.lineJoin = 'round'; c.miterLimit = 2; };
  setup(ctx);
  if (pad > 0) {
    const rad = (bg.radius ?? 0.2) * size;
    ctx.fillStyle = hexToRgba(bg.color || '#000', bg.opacity);
    ctx.beginPath();
    ctx.roundRect(ox - pad, oy - pad * 0.6, bw + 2 * pad, bh + pad * 1.2, rad);
    ctx.fill();
  }
  const drawGlyphs = (c, fill, strokeW, strokeCol, dx = 0, dy = 0) => {
    lines.forEach((ln, i) => {
      if (strokeW > 0.3) {
        c.lineWidth = strokeW * 2; c.strokeStyle = strokeCol;
        c.strokeText(ln, lineX(i) + dx, baseY(i) + dy);
        c.fillStyle = strokeCol; c.fillText(ln, lineX(i) + dx, baseY(i) + dy);
      }
      if (fill) { c.fillStyle = fill; c.fillText(ln, lineX(i) + dx, baseY(i) + dy); }
    });
  };
  if (shOn) {
    const sc = document.createElement('canvas');
    sc.width = iw; sc.height = ih;
    const sctx = sc.getContext('2d');
    setup(sctx);
    const col = hexToRgba(sh.color || '#000', sh.opacity ?? 0.5);
    drawGlyphs(sctx, col, sw, col, sx, sy);
    ctx.save();
    if (sblur > 0.5) ctx.filter = `blur(${sblur / 2}px)`;
    ctx.drawImage(sc, 0, 0);
    ctx.restore();
  }
  if (sw > 0.3) drawGlyphs(ctx, null, sw, stroke.color || '#000');
  let fill = st.color || '#fff';
  if (st.gradient && st.gradient.length >= 2) {
    const g = ctx.createLinearGradient(0, oy, 0, oy + bh);
    g.addColorStop(0, st.gradient[0]);
    g.addColorStop(1, st.gradient[1]);
    fill = g;
  }
  drawGlyphs(ctx, fill, 0, null);
  const res = { canvas: cv, bw, bh, pad, margin, iw, ih };
  layerCache.set(key, res);
  if (layerCache.size > 300) layerCache.delete(layerCache.keys().next().value);
  return res;
}

export function textCenter(clip, W, H) {
  const tr = clip.transform || {};
  return { cx: W / 2 + (tr.x || 0) * W, cy: H / 2 + (tr.y || 0) * H };
}

// Vẽ lên canvas xem trước với trạng thái hiệu ứng anim {alpha, dx, dy, scale}
export function drawText(ctx, clip, W, H, anim) {
  if (!String(clip.text ?? '').trim()) return;
  const L = textLayer(clip, W, H);
  const tr = clip.transform || {};
  const { cx, cy } = textCenter(clip, W, H);
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, (tr.opacity ?? 1) * anim.alpha));
  ctx.translate(cx + anim.dx, cy + anim.dy);
  ctx.rotate(((tr.rotation || 0) * Math.PI) / 180);
  ctx.scale(anim.scale, anim.scale);
  ctx.drawImage(L.canvas, -L.iw / 2, -L.ih / 2);
  ctx.restore();
}

// Khung bao (chưa tính anim) để chọn/kéo trên khung xem trước
export function textBox(clip, W, H) {
  const L = textLayer(clip, W, H);
  const { cx, cy } = textCenter(clip, W, H);
  return { cx, cy, w: L.bw + 2 * L.pad + 8, h: L.bh + L.pad * 1.2 + 8, rot: clip.transform?.rotation || 0 };
}

// Ảnh PNG đã xoay + độ mờ, đúng độ phân giải xuất
export function renderTextPNG(clip, W, H) {
  const L = textLayer(clip, W, H);
  const tr = clip.transform || {};
  const a = ((tr.rotation || 0) * Math.PI) / 180;
  const ow = Math.ceil(Math.abs(L.iw * Math.cos(a)) + Math.abs(L.ih * Math.sin(a)));
  const oh = Math.ceil(Math.abs(L.iw * Math.sin(a)) + Math.abs(L.ih * Math.cos(a)));
  const cv = document.createElement('canvas');
  cv.width = Math.max(2, ow); cv.height = Math.max(2, oh);
  const ctx = cv.getContext('2d');
  ctx.globalAlpha = Math.max(0, Math.min(1, tr.opacity ?? 1));
  ctx.translate(cv.width / 2, cv.height / 2);
  ctx.rotate(a);
  ctx.drawImage(L.canvas, -L.iw / 2, -L.ih / 2);
  const { cx, cy } = textCenter(clip, W, H);
  return { png: cv.toDataURL('image/png'), cx, cy };
}
