// Bộ dựng khung xem trước: ghép lớp, chuyển cảnh, phát/dừng, đồng bộ video & âm thanh
import { state, subscribe, emit, P, clipEnd, mediaOf, clipsOn, mainTrack, trackById, timelineEnd, setPlayhead,
  select, beginLive, live, endLive, clipById } from './store.js';
import { PRESETS, animState, cssFilterFor, drawTransition, transitionDuration } from './presets.js';
import { drawText, textBox } from './textdraw.js';
import { mediaUrl, cachedImage } from './api.js';
import { clamp } from './util.js';

export const engine = {
  canvas: null, ctx: null, W: 1080, H: 1920, dirty: true, onDblText: null,
};
let audioCtx = null, master = null;
const pool = new Map();
const bufA = document.createElement('canvas');
const bufB = document.createElement('canvas');
const ZRANK = { overlay: 1, text: 2, subtitle: 3 };

export function ensureAudio() {
  try {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      master = audioCtx.createGain();
      master.connect(audioCtx.destination);
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) { console.warn('AudioContext', e); }
}

function markDirty() { engine.dirty = true; }

function getEl(c, audioOnly) {
  const m = mediaOf(c);
  if (!m) return null;
  const url = mediaUrl(m);
  let e = pool.get(c.id);
  if (e && e.url !== url) { destroyEl(c.id); e = null; }
  if (!e) {
    const tag = !audioOnly && m.type === 'video' ? 'video' : 'audio';
    const el = document.createElement(tag);
    el.preload = 'auto';
    el.playsInline = true;
    el.src = url;
    el.addEventListener('seeked', markDirty);
    el.addEventListener('loadeddata', markDirty);
    el.addEventListener('canplay', markDirty);
    e = { el, url, gain: null, lastUsed: 0, tag };
    ensureAudio();
    if (audioCtx && m.hasAudio) {
      try {
        const node = audioCtx.createMediaElementSource(el);
        e.gain = audioCtx.createGain();
        e.gain.gain.value = 0;
        node.connect(e.gain).connect(master);
      } catch (err) { el.volume = 0; }
    } else el.muted = !m.hasAudio;
    pool.set(c.id, e);
  }
  e.lastUsed = performance.now();
  return e;
}

function destroyEl(id) {
  const e = pool.get(id);
  if (!e) return;
  try { e.el.pause(); e.el.removeAttribute('src'); e.el.load(); } catch { /* */ }
  try { e.gain && e.gain.disconnect(); } catch { /* */ }
  pool.delete(id);
}

function setGain(e, v) {
  if (e.gain) {
    const g = e.gain.gain;
    if (Math.abs(g.value - v) > 0.001) g.setTargetAtTime(v, audioCtx.currentTime, 0.015);
  } else e.el.volume = clamp(v, 0, 1);
}

// ------------------------------------------------------------------ âm lượng (khớp render.py)
function mergedDuck(p) {
  const d = p.duck || {};
  if (!d.enabled) return [];
  const att = d.attack ?? 0.25, rel = d.release ?? 0.45;
  const regs = [...(d.regions || [])].map((r) => r.slice()).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, b] of regs) {
    if (out.length && a - att <= out[out.length - 1][1] + rel) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
    else out.push([a, b]);
  }
  return out;
}
export function duckFactor(t) {
  const p = P();
  const regs = mergedDuck(p);
  if (!regs.length) return 1;
  const d = p.duck, att = d.attack ?? 0.25, rel = d.release ?? 0.45;
  let s = 0;
  for (const [a, b] of regs) s += clamp(Math.min((t - (a - att)) / att, ((b + rel) - t) / rel), 0, 1);
  return 1 - (1 - d.level) * Math.min(1, s);
}
function clipGain(c, t, trackType) {
  let v = c.volume ?? 1;
  const local = t - c.start;
  if ((c.fadeIn || 0) > 0.01) v *= clamp(local / c.fadeIn, 0, 1);
  if ((c.fadeOut || 0) > 0.01) v *= clamp((c.duration - local) / c.fadeOut, 0, 1);
  if (trackType === 'music') v *= duckFactor(t);
  return v;
}

// ------------------------------------------------------------------ đồng bộ media
function srcTime(c, t) {
  const m = mediaOf(c);
  const st = (c.in || 0) + (t - c.start) * (c.speed || 1);
  return clamp(st, 0, Math.max(0, (m?.duration || 1e9) - 0.04));
}

function activeAt(t) {
  const p = P();
  const res = { main: [], layers: [], audio: [] };
  const fps = p.fps || 30;
  const mt = mainTrack();
  const mains = mt && !mt.hidden ? clipsOn(mt.id) : [];
  const trackIdx = new Map(p.tracks.map((x, i) => [x.id, i]));
  // track chính + chuyển cảnh
  for (let i = 0; i < mains.length; i++) {
    const c = mains[i];
    const prev = mains[i - 1], next = mains[i + 1];
    const dIn = transitionDuration(prev, c), dOut = next ? transitionDuration(c, next) : 0;
    const lo = c.start - dIn / 2, hi = clipEnd(c) + dOut / 2;
    if (t >= lo && t < hi) {
      res.main.push({ c, idx: i, tView: clamp(t, c.start, clipEnd(c) - 1 / fps) });
    }
  }
  if (!res.main.length && mains.length && Math.abs(t - clipEnd(mains[mains.length - 1])) < 1e-3) {
    const c = mains[mains.length - 1];
    res.main.push({ c, idx: mains.length - 1, tView: clipEnd(c) - 1 / fps });
  }
  for (const c of p.clips) {
    const tr = trackById(c.track);
    if (!tr) continue;
    const inRange = t >= c.start && t < clipEnd(c);
    if (tr.type in ZRANK && !tr.hidden && inRange) res.layers.push({ c, tr, z: ZRANK[tr.type], ti: trackIdx.get(tr.id) });
    if ((c.type === 'video' || c.type === 'audio') && inRange && !tr.muted && (tr.type !== 'video' || !tr.hidden)) {
      if (mediaOf(c)?.hasAudio) res.audio.push({ c, tr });
    }
  }
  res.layers.sort((a, b) => a.z - b.z || b.ti - a.ti || a.c.start - b.c.start);
  return res;
}

function syncMedia(t, playing, act) {
  const used = new Set();
  const visualIds = new Set();
  // video hiển thị
  for (const m of act.main) visualIds.add(m.c.id);
  for (const l of act.layers) if (l.c.type === 'video') visualIds.add(l.c.id);
  const audioIds = new Set(act.audio.map((a) => a.c.id));
  const handle = (c, tTarget, audible, trType, audioOnly) => {
    const e = getEl(c, audioOnly);
    if (!e) return;
    used.add(c.id);
    const target = srcTime(c, tTarget);
    const inClip = t >= c.start && t < clipEnd(c);
    const shouldPlay = playing && inClip;
    e.el.playbackRate = clamp(c.speed || 1, 0.0625, 16);
    if (shouldPlay) {
      if (e.el.paused) {
        if (Math.abs(e.el.currentTime - target) > 0.04) e.el.currentTime = target;
        const pr = e.el.play();
        if (pr && pr.catch) pr.catch(() => {});
      } else if (Math.abs(e.el.currentTime - target) > 0.3) {
        e.el.currentTime = target;
      }
    } else {
      if (!e.el.paused) e.el.pause();
      if (Math.abs(e.el.currentTime - target) > 0.02 && !e.el.seeking) e.el.currentTime = target;
    }
    setGain(e, audible && shouldPlay ? clipGain(c, t, trType) : 0);
  };
  for (const m of act.main) handle(m.c, m.tView, audioIds.has(m.c.id), 'video', false);
  for (const l of act.layers) if (l.c.type === 'video' && !used.has(l.c.id)) handle(l.c, t, audioIds.has(l.c.id), l.tr.type, false);
  for (const a of act.audio) if (!used.has(a.c.id)) handle(a.c, t, true, a.tr.type, !visualIds.has(a.c.id) && a.tr.type !== 'video' && a.tr.type !== 'overlay');
  // nạp trước các đoạn sắp tới
  const p = P();
  for (const c of p.clips) {
    if (used.has(c.id) || !(c.type === 'video' || c.type === 'audio')) continue;
    const dt = c.start - t;
    if (dt > 0 && dt < 2.5) {
      const tr = trackById(c.track);
      const e = getEl(c, tr && (tr.type === 'music' || tr.type === 'sfx'));
      if (!e) continue;
      used.add(c.id);
      if (!e.el.paused) e.el.pause();
      if (Math.abs(e.el.currentTime - (c.in || 0)) > 0.05 && !e.el.seeking) e.el.currentTime = c.in || 0;
      setGain(e, 0);
    }
  }
  const now = performance.now();
  for (const [id, e] of pool) {
    if (used.has(id)) continue;
    if (!e.el.paused) e.el.pause();
    setGain(e, 0);
    if (now - e.lastUsed > 15000 || !clipById(id)) destroyEl(id);
  }
}

// ------------------------------------------------------------------ vẽ
function mediaBox(c, W, H) {
  const m = mediaOf(c);
  const tr = c.transform || {};
  const mw = m?.width || W, mh = m?.height || H;
  const fit = Math.min(W / mw, H / mh);
  const sc = tr.scale ?? 1;
  return { cx: W / 2 + (tr.x || 0) * W, cy: H / 2 + (tr.y || 0) * H, w: mw * fit * sc, h: mh * fit * sc, rot: tr.rotation || 0 };
}

function sourceOf(c) {
  const m = mediaOf(c);
  if (!m) return null;
  if (m.type === 'image') return cachedImage(mediaUrl(m));
  const e = pool.get(c.id);
  if (!e || e.tag !== 'video' || e.el.readyState < 2) return null;
  return e.el;
}

function drawMediaLayer(ctx, c, t, W, H, isMain) {
  const src = sourceOf(c);
  const p = P();
  if (isMain && p.background?.type === 'blur' && src) {
    const sw = src.videoWidth || src.naturalWidth, sh = src.videoHeight || src.naturalHeight;
    if (sw && sh) {
      const cover = Math.max(W / sw, H / sh);
      ctx.save();
      ctx.filter = `blur(${Math.round(Math.min(W, H) / 28)}px) brightness(0.92)`;
      const bw = sw * cover * 1.08, bh = sh * cover * 1.08;
      ctx.drawImage(src, (W - bw) / 2, (H - bh) / 2, bw, bh);
      ctx.restore();
    }
  }
  if (!src) return;
  const b = mediaBox(c, W, H);
  const a = animState(c, t, W, H, c.start, clipEnd(c));
  const tr = c.transform || {};
  ctx.save();
  ctx.globalAlpha = clamp((tr.opacity ?? 1) * a.alpha, 0, 1);
  ctx.translate(b.cx + a.dx, b.cy + a.dy);
  ctx.rotate((b.rot * Math.PI) / 180);
  ctx.scale(a.scale, a.scale);
  const f = c.filter || {};
  if (f.id && f.id !== 'none') ctx.filter = cssFilterFor(f.id, f.intensity ?? 1);
  ctx.drawImage(src, -b.w / 2, -b.h / 2, b.w, b.h);
  ctx.restore();
}

function fillBg(ctx, W, H) {
  const p = P();
  ctx.fillStyle = p.background?.type === 'color' ? (p.background.color || '#000') : '#000';
  ctx.fillRect(0, 0, W, H);
}

function drawMain(ctx, act, t, W, H) {
  if (!act.main.length) return;
  if (act.main.length === 1) {
    const m = act.main[0];
    drawMediaLayer(ctx, m.c, t, W, H, true);
    return;
  }
  const [A, B] = act.main;
  const tr = B.c.transition || {};
  const prevMains = clipsOn(mainTrack().id);
  const d = transitionDuration(prevMains[B.idx - 1], B.c);
  const q = d > 0 ? (t - (B.c.start - d / 2)) / d : 1;
  for (const [buf, M] of [[bufA, A], [bufB, B]]) {
    if (buf.width !== W || buf.height !== H) { buf.width = W; buf.height = H; }
    const bctx = buf.getContext('2d');
    bctx.globalAlpha = 1; bctx.filter = 'none';
    fillBg(bctx, W, H);
    drawMediaLayer(bctx, M.c, t, W, H, true);
  }
  drawTransition(ctx, tr.type || 'fade', q, bufA, bufB, W, H);
}

export function drawFrame(ctx, t, W, H, opts = {}) {
  const act = opts.act || activeAt(t);
  ctx.save();
  ctx.globalAlpha = 1;
  fillBg(ctx, W, H);
  drawMain(ctx, act, t, W, H);
  if (!opts.mainOnly) {
    for (const l of act.layers) {
      const c = l.c;
      if (c.type === 'text' || c.type === 'subtitle') {
        drawText(ctx, c, W, H, animState(c, t, W, H, c.start, clipEnd(c)));
      } else drawMediaLayer(ctx, c, t, W, H, false);
    }
  }
  ctx.restore();
  return act;
}

// ------------------------------------------------------------------ hộp chọn trên khung hình
function boxOf(c, W, H) {
  if (c.type === 'text' || c.type === 'subtitle') return textBox(c, W, H);
  return mediaBox(c, W, H);
}
function corners(b) {
  const a = (b.rot * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
    const x = (sx * b.w) / 2, y = (sy * b.h) / 2;
    return [b.cx + x * cs - y * sn, b.cy + x * sn + y * cs];
  });
}
function toLocal(b, px, py) {
  const a = (-b.rot * Math.PI) / 180, dx = px - b.cx, dy = py - b.cy;
  return [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a)];
}
function selectedVisualAt(t) {
  for (const id of state.selection) {
    const c = clipById(id);
    if (!c || !c.transform) continue;
    if (t >= c.start && t < clipEnd(c)) return c;
  }
  return null;
}
let guides = null;
function drawSelection(ctx, t, W, H) {
  const c = selectedVisualAt(t);
  const dpr = engine.canvas.width / engine.canvas.clientWidth || 1;
  if (guides) {
    ctx.save();
    ctx.strokeStyle = '#ff3b8d'; ctx.lineWidth = 1 * dpr; ctx.setLineDash([6 * dpr, 4 * dpr]);
    if (guides.v) { ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, H); ctx.stroke(); }
    if (guides.h) { ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke(); }
    ctx.restore();
  }
  if (!c) return;
  const b = boxOf(c, W, H);
  const pts = corners(b);
  ctx.save();
  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = 1.5 * dpr;
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.stroke();
  ctx.fillStyle = '#fff';
  for (const [x, y] of pts) { ctx.beginPath(); ctx.arc(x, y, 5 * dpr, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  const top = rotHandle(b, dpr);
  ctx.beginPath(); ctx.moveTo((pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2); ctx.lineTo(top[0], top[1]); ctx.stroke();
  ctx.beginPath(); ctx.arc(top[0], top[1], 6 * dpr, 0, Math.PI * 2); ctx.fillStyle = '#22d3ee'; ctx.fill();
  ctx.restore();
}
function rotHandle(b, dpr) {
  const a = (b.rot * Math.PI) / 180;
  const d = b.h / 2 + 26 * dpr;
  return [b.cx + d * Math.sin(a), b.cy - d * Math.cos(a)];
}

function setupCanvasInteraction(cv) {
  let drag = null;
  const pt = (e) => {
    const r = cv.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * cv.width, ((e.clientY - r.top) / r.height) * cv.height];
  };
  cv.addEventListener('pointerdown', (e) => {
    const [x, y] = pt(e);
    const { W, H } = engine;
    const t = state.playhead;
    const dpr = cv.width / cv.clientWidth || 1;
    const sel = selectedVisualAt(t);
    if (sel) {
      const b = boxOf(sel, W, H);
      const rh = rotHandle(b, dpr);
      if (Math.hypot(x - rh[0], y - rh[1]) < 12 * dpr) {
        drag = { mode: 'rot', c: sel, b, a0: Math.atan2(y - b.cy, x - b.cx), rot0: sel.transform.rotation || 0 };
      } else {
        for (const [cx, cy] of corners(b)) {
          if (Math.hypot(x - cx, y - cy) < 12 * dpr) {
            drag = { mode: 'scale', c: sel, b, d0: Math.hypot(x - b.cx, y - b.cy), s0: sel.transform.scale ?? 1 };
            break;
          }
        }
      }
    }
    if (!drag) {
      // chọn lớp trên cùng tại điểm bấm
      const act = activeAt(t);
      const cands = [...act.layers.map((l) => l.c).reverse(), ...act.main.map((m) => m.c)];
      let hit = null;
      for (const c of cands) {
        const b = boxOf(c, W, H);
        const [lx, ly] = toLocal(b, x, y);
        if (Math.abs(lx) <= b.w / 2 && Math.abs(ly) <= b.h / 2) { hit = c; break; }
      }
      if (hit) {
        if (!state.selection.has(hit.id)) select([hit.id]);
        drag = { mode: 'move', c: hit, x0: x, y0: y, tx: hit.transform.x || 0, ty: hit.transform.y || 0, moved: false };
      } else if (state.selection.size) select([]);
    }
    if (drag) { cv.setPointerCapture(e.pointerId); e.preventDefault(); }
  });
  cv.addEventListener('pointermove', (e) => {
    if (!drag) {
      const [x, y] = pt(e);
      const sel = selectedVisualAt(state.playhead);
      let cur = 'default';
      if (sel) {
        const b = boxOf(sel, engine.W, engine.H);
        const dpr = cv.width / cv.clientWidth || 1;
        const rh = rotHandle(b, dpr);
        if (Math.hypot(x - rh[0], y - rh[1]) < 12 * dpr) cur = 'grab';
        else if (corners(b).some(([cx, cy]) => Math.hypot(x - cx, y - cy) < 12 * dpr)) cur = 'nwse-resize';
        else { const [lx, ly] = toLocal(b, x, y); if (Math.abs(lx) <= b.w / 2 && Math.abs(ly) <= b.h / 2) cur = 'move'; }
      }
      cv.style.cursor = cur;
      return;
    }
    const [x, y] = pt(e);
    const { W, H } = engine;
    const c = clipById(drag.c.id);
    if (!c) return;
    beginLive();
    if (drag.mode === 'move') {
      let nx = drag.tx + (x - drag.x0) / W, ny = drag.ty + (y - drag.y0) / H;
      guides = { v: false, h: false };
      if (Math.abs(nx) < 0.012) { nx = 0; guides.v = true; }
      if (Math.abs(ny) < 0.012) { ny = 0; guides.h = true; }
      c.transform.x = Math.round(nx * 10000) / 10000;
      c.transform.y = Math.round(ny * 10000) / 10000;
      drag.moved = true;
    } else if (drag.mode === 'scale') {
      const d = Math.hypot(x - drag.b.cx, y - drag.b.cy);
      c.transform.scale = clamp(Math.round(drag.s0 * (d / Math.max(1, drag.d0)) * 1000) / 1000, 0.05, 8);
    } else if (drag.mode === 'rot') {
      let r = drag.rot0 + ((Math.atan2(y - drag.b.cy, x - drag.b.cx) - drag.a0) * 180) / Math.PI;
      r = ((r + 540) % 360) - 180;
      for (const s of [-180, -90, 0, 90, 180]) if (Math.abs(r - s) < 4) r = s;
      c.transform.rotation = Math.round(r * 10) / 10;
    }
    live();
  });
  const end = () => {
    if (!drag) return;
    drag = null;
    guides = null;
    endLive();
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  cv.addEventListener('dblclick', (e) => {
    const c = selectedVisualAt(state.playhead);
    if (c && (c.type === 'text' || c.type === 'subtitle') && engine.onDblText) engine.onDblText(c, e);
  });
}

// ------------------------------------------------------------------ vòng lặp phát
let playT0 = 0, playStart = 0, lastAct = null;

export function play() {
  ensureAudio();
  const end = timelineEnd();
  if (end <= 0) return;
  if (state.playhead >= end - 0.05) setPlayhead(0);
  state.playing = true;
  playT0 = state.playhead;
  playStart = performance.now();
  emit('playing');
}
export function pause() {
  if (!state.playing) return;
  state.playing = false;
  for (const e of pool.values()) { try { e.el.pause(); } catch { /* */ } setGain(e, 0); }
  emit('playing');
  markDirty();
}
export function togglePlay() { state.playing ? pause() : play(); }
export function seek(t) {
  setPlayhead(clamp(t, 0, Math.max(timelineEnd(), 0)));
  if (state.playing) { playT0 = state.playhead; playStart = performance.now(); }
  markDirty();
}

function loop(now) {
  if (state.playing) {
    const end = timelineEnd();
    let t = playT0 + (now - playStart) / 1000;
    if (t >= end) { t = end; setPlayhead(t, 'play'); pause(); } else setPlayhead(t, 'play');
  }
  const t = state.playhead;
  if (P()) {
    const act = activeAt(t);
    syncMedia(t, state.playing, act);
    if (engine.dirty || state.playing) {
      engine.dirty = false;
      drawFrame(engine.ctx, t, engine.W, engine.H, { act });
      drawSelection(engine.ctx, t, engine.W, engine.H);
    }
    lastAct = act;
  }
  requestAnimationFrame(loop);
}

export function resizeCanvas() {
  const p = P();
  if (!p || !engine.canvas) return;
  const wrap = engine.canvas.parentElement;
  const [bw, bh] = PRESETS.aspects[p.aspect].base;
  const availW = wrap.clientWidth - 16, availH = wrap.clientHeight - 16;
  const s = Math.min(availW / bw, availH / bh);
  const dw = Math.max(40, Math.floor(bw * s)), dh = Math.max(40, Math.floor(bh * s));
  engine.canvas.style.width = dw + 'px';
  engine.canvas.style.height = dh + 'px';
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cap = 1280 / Math.max(dw * dpr, dh * dpr);
  const k = Math.min(1, cap) * dpr;
  engine.W = Math.max(2, Math.round(dw * k));
  engine.H = Math.max(2, Math.round(dh * k));
  if (engine.canvas.width !== engine.W || engine.canvas.height !== engine.H) {
    engine.canvas.width = engine.W;
    engine.canvas.height = engine.H;
  }
  markDirty();
}

// ảnh nhỏ khung hình hiện tại (cho ô xem trước bộ lọc)
export function snapshot(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  const act = lastAct || activeAt(state.playhead);
  const main = act.main[0]?.c || act.layers.find((l) => l.c.type === 'video' || l.c.type === 'image')?.c;
  ctx.fillStyle = '#222'; ctx.fillRect(0, 0, w, h);
  if (main) {
    const src = sourceOf(main);
    if (src) {
      const sw = src.videoWidth || src.naturalWidth, sh = src.videoHeight || src.naturalHeight;
      const cover = Math.max(w / sw, h / sh);
      ctx.drawImage(src, (w - sw * cover) / 2, (h - sh * cover) / 2, sw * cover, sh * cover);
    }
  }
  return c;
}

export function initEngine(canvas) {
  engine.canvas = canvas;
  engine.ctx = canvas.getContext('2d');
  setupCanvasInteraction(canvas);
  subscribe((k) => {
    if (k === 'load' || k === 'project') resizeCanvas();
    markDirty();
  });
  new ResizeObserver(() => resizeCanvas()).observe(canvas.parentElement);
  const resume = () => ensureAudio();
  window.addEventListener('pointerdown', resume, { once: true });
  window.addEventListener('keydown', resume, { once: true });
  requestAnimationFrame(loop);
}

export function mediaReadyFor(t) {
  const act = activeAt(t);
  for (const m of act.main) {
    const mm = mediaOf(m.c);
    if (mm?.type === 'video') { const e = pool.get(m.c.id); if (!e || e.el.readyState < 2 || e.el.seeking) return false; }
  }
  return true;
}
