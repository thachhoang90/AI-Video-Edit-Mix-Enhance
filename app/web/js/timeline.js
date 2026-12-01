// Timeline nhiều track: thước, kim phát, kéo thả, cắt mép, hút dính, phóng to/thu nhỏ, thumbnail, sóng âm
import { state, subscribe, P, clipEnd, clipsOn, mainTrack, trackById, trackType, mediaOf, timelineEnd, select,
  selectJunction, beginLive, live, endLive, packMain, maxSourceFor, pickTrack, commit, clipById, cleanupTracks,
  splitAtPlayhead, deleteClips, duplicateClips, setSpeed, selectedClips, patchProject } from './store.js';
import { h, icon, clamp, fmtTime, fmtDur, EPS } from './util.js';
import { seek, pause } from './engine.js';
import { cachedImage } from './api.js';
import { PRESETS, transitionDuration } from './presets.js';

const TRACK_H = { video: 60, overlay: 46, text: 32, subtitle: 32, music: 44, sfx: 36 };
const TRACK_ICON = { video: 'film', overlay: 'image', text: 'text', subtitle: 'subtitle', music: 'music', sfx: 'sfx' };
const HEAD_W = 156;
const RULER_H = 28;
const SNAP_PX = 8;

let root, scroller, content, rulerCv, tracksEl, headsEl, playheadEl, snapLine, zoomInput;
let actions = {};
let redrawQueued = false;

const zoomToSlider = (z) => Math.log(z / 4) / Math.log(400 / 4) * 1000;
const sliderToZoom = (v) => 4 * Math.pow(400 / 4, v / 1000);

export function initTimeline(el, acts) {
  root = el;
  actions = acts;
  const tb = h('div', { class: 'tl-toolbar' },
    tbtn('split', 'Tách tại kim phát (S)', () => splitAtPlayhead()),
    tbtn('trash', 'Xóa và dồn khoảng trống (Delete)', () => deleteClips([...state.selection])),
    tbtn('copy', 'Nhân bản (Ctrl+D)', () => duplicateClips([...state.selection])),
    speedMenu(),
    h('span', { class: 'tb-sep' }),
    abtn('scissors', 'Cắt khoảng lặng', () => actions.silence(), 'btn-silence'),
    abtn('wand', 'Tạo phụ đề', () => actions.subtitles(), 'btn-subtitles'),
    abtn('duck', 'Tự hạ nhạc khi nói', () => actions.duck(), 'btn-duck'),
    h('span', { class: 'tb-flex' }),
    h('button', { class: 'tb-btn tb-toggle' + (state.snap ? ' on' : ''), title: 'Hút dính vào mép đoạn khác', id: 'btn-snap',
      onclick: (e) => { state.snap = !state.snap; e.currentTarget.classList.toggle('on', state.snap); } }, icon('magnet'), h('span', {}, 'Hút dính')),
    tbtn('zoomout', 'Thu nhỏ timeline', () => setZoom(state.zoom / 1.4)),
    (zoomInput = h('input', { type: 'range', min: 0, max: 1000, class: 'tl-zoom', title: 'Phóng to / thu nhỏ timeline',
      oninput: (e) => setZoom(sliderToZoom(+e.target.value), true) })),
    tbtn('zoomin', 'Phóng to timeline', () => setZoom(state.zoom * 1.4)),
    tbtn('fit', 'Vừa khung', () => fitZoom()),
  );
  headsEl = h('div', { class: 'tl-heads' });
  rulerCv = h('canvas', { class: 'tl-ruler' });
  tracksEl = h('div', { class: 'tl-tracks' });
  playheadEl = h('div', { class: 'tl-playhead' }, h('div', { class: 'tl-ph-knob' }));
  snapLine = h('div', { class: 'tl-snapline' });
  content = h('div', { class: 'tl-content' }, tracksEl, playheadEl, snapLine);
  scroller = h('div', { class: 'tl-scroll' }, rulerCv, content);
  root.append(tb, h('div', { class: 'tl-body' }, headsEl, scroller));

  scroller.addEventListener('scroll', () => {
    headsEl.scrollTop = scroller.scrollTop;
    queueRedraw();
  });
  headsEl.addEventListener('wheel', (e) => { scroller.scrollTop += e.deltaY; }, { passive: true });
  scroller.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const r = scroller.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const tAt = (scroller.scrollLeft + mx) / state.zoom;
      setZoom(state.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
      scroller.scrollLeft = tAt * state.zoom - mx;
    } else if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && tracksTotalHeight() <= scroller.clientHeight) {
      scroller.scrollLeft += e.deltaY;
    }
  }, { passive: false });

  // thước + kim phát: bấm/kéo để tua
  const scrub = (e) => {
    const r = scroller.getBoundingClientRect();
    const x = e.clientX - r.left + scroller.scrollLeft;
    seek(Math.max(0, x / state.zoom));
  };
  const startScrub = (e) => {
    pause();
    scrub(e);
    const mv = (ev) => scrub(ev);
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
    e.preventDefault();
  };
  rulerCv.addEventListener('pointerdown', startScrub);
  playheadEl.addEventListener('pointerdown', startScrub);
  tracksEl.addEventListener('pointerdown', (e) => {
    if (e.target === tracksEl || e.target.classList.contains('tl-track')) {
      select([]);
      startScrub(e);
    }
  });
  setupDrop();
  subscribe((k) => {
    if (k === 'tick') { updatePlayhead(true); return; }
    if (k === 'playhead') { updatePlayhead(false); return; }
    if (k === 'live') { render(); return; }
    if (k === 'media' || k === 'selection' || k === 'project' || k === 'load') render();
  });
  new ResizeObserver(() => queueRedraw()).observe(scroller);
}

function tbtn(ic, title, fn, id) {
  return h('button', { class: 'tb-btn', title, id, onclick: fn }, icon(ic));
}
function abtn(ic, label, fn, id) {
  return h('button', { class: 'tb-btn tb-auto', id, title: label, onclick: fn }, icon(ic), h('span', {}, label));
}
function speedMenu() {
  const sel = h('select', { class: 'tb-select', title: 'Đổi tốc độ đoạn đang chọn', id: 'sel-speed',
    onchange: (e) => {
      const v = parseFloat(e.target.value);
      e.target.value = '';
      const ids = selectedClips().filter((c) => 'speed' in c).map((c) => c.id);
      if (ids.length && v) setSpeed(ids, v);
    } },
  h('option', { value: '' }, 'Tốc độ'),
  ...[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((v) => h('option', { value: v }, v + 'x')));
  return sel;
}

function tracksTotalHeight() {
  return P() ? P().tracks.reduce((s, t) => s + TRACK_H[t.type] + 4, 0) : 0;
}

export function setZoom(z, fromSlider = false) {
  state.zoom = clamp(z, 4, 400);
  if (P()) P().ui.zoom = state.zoom;
  if (!fromSlider && zoomInput) zoomInput.value = zoomToSlider(state.zoom);
  render();
}
export function fitZoom() {
  const end = Math.max(5, timelineEnd());
  setZoom((scroller.clientWidth - 60) / end);
  scroller.scrollLeft = 0;
}

function queueRedraw() {
  if (redrawQueued) return;
  redrawQueued = true;
  requestAnimationFrame(() => { redrawQueued = false; if (!P()) return; drawRuler(); drawClipCanvases(); });
}

// ------------------------------------------------------------------ dựng DOM
function render() {
  const p = P();
  if (!p || !root) return;
  if (zoomInput && document.activeElement !== zoomInput) zoomInput.value = zoomToSlider(state.zoom);
  const end = timelineEnd();
  const width = Math.max(scroller.clientWidth, (end + 30) * state.zoom);
  content.style.width = width + 'px';
  // track headers
  headsEl.replaceChildren(h('div', { class: 'tl-head-spacer', style: { height: RULER_H + 'px' } }),
    ...p.tracks.map((t) => trackHead(t)));
  tracksEl.replaceChildren();
  let y = 0;
  for (const t of p.tracks) {
    const th = TRACK_H[t.type];
    const row = h('div', { class: `tl-track tt-${t.type}` + (t.hidden ? ' is-hidden' : '') + (t.muted ? ' is-muted' : ''),
      style: { top: y + 'px', height: th + 'px' }, 'data-track': t.id });
    tracksEl.append(row);
    const clips = clipsOn(t.id);
    clips.forEach((c, i) => row.append(clipEl(c, t, th, clips[i - 1])));
    if (t.type === 'video') {
      for (let i = 1; i < clips.length; i++) {
        const tight = Math.min(clips[i - 1].duration, clips[i].duration) * state.zoom < 22;
        if (!tight || transitionDuration(clips[i - 1], clips[i]) > 0 || state.junction === clips[i].id) row.append(junctionEl(clips[i - 1], clips[i], th));
      }
    }
    y += th + 4;
  }
  tracksEl.style.height = y + 'px';
  content.style.height = (y + 8) + 'px';
  playheadEl.style.height = (y + RULER_H + 8) + 'px';
  updatePlayhead(false);
  queueRedraw();
}

function trackHead(t) {
  const visual = ['video', 'overlay', 'text', 'subtitle'].includes(t.type);
  const audio = ['video', 'overlay', 'music', 'sfx'].includes(t.type);
  return h('div', { class: `tl-head tt-${t.type}`, style: { height: TRACK_H[t.type] + 'px' } },
    icon(TRACK_ICON[t.type], 15),
    h('span', { class: 'tl-head-name', title: t.name }, t.name),
    visual ? h('button', { class: 'tl-head-btn' + (t.hidden ? ' off' : ''), title: t.hidden ? 'Hiện track' : 'Ẩn track',
      onclick: () => commit('Ẩn/hiện track', () => { t.hidden = !t.hidden; }) }, icon(t.hidden ? 'eyeoff' : 'eye', 14)) : null,
    audio ? h('button', { class: 'tl-head-btn' + (t.muted ? ' off' : ''), title: t.muted ? 'Bật tiếng' : 'Tắt tiếng',
      onclick: () => commit('Tắt/bật tiếng track', () => { t.muted = !t.muted; }) }, icon(t.muted ? 'mute' : 'volume', 14)) : null,
  );
}

function clipLabel(c) {
  if (c.type === 'text' || c.type === 'subtitle') return c.text || '';
  const m = mediaOf(c);
  return m ? m.name : 'Thiếu file';
}

function clipEl(c, t, th, prev) {
  const sel = state.selection.has(c.id);
  const el = h('div', {
    class: `tl-clip ct-${t.type}` + (sel ? ' selected' : '') + (!mediaOf(c) && c.media ? ' missing' : ''),
    style: { left: c.start * state.zoom + 'px', width: Math.max(2, c.duration * state.zoom) + 'px', height: th + 'px' },
    'data-id': c.id, title: `${clipLabel(c)} · ${fmtDur(c.duration)}`,
  });
  if (['video', 'overlay', 'music', 'sfx'].includes(t.type)) el.append(h('canvas', { class: 'clip-cv' }));
  const badges = [];
  if (c.speed && Math.abs(c.speed - 1) > 1e-3) badges.push(h('span', { class: 'clip-badge' }, c.speed + 'x'));
  if (c.filter && c.filter.id !== 'none') badges.push(h('span', { class: 'clip-badge' }, PRESETS.filters.find((f) => f.id === c.filter.id)?.name || ''));
  if ((c.animIn?.type || 'none') !== 'none' || (c.animOut?.type || 'none') !== 'none') badges.push(h('span', { class: 'clip-badge' }, '✦'));
  el.append(h('div', { class: 'clip-label' }, h('span', { class: 'clip-name' }, clipLabel(c)), ...badges,
    h('span', { class: 'clip-dur' }, fmtDur(c.duration))));
  el.append(h('div', { class: 'trim trim-l' }), h('div', { class: 'trim trim-r' }));
  el.addEventListener('pointerdown', (e) => onClipDown(e, c, el));
  el.addEventListener('dblclick', () => actions.focusText && actions.focusText(c));
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); contextMenu(e, c); });
  return el;
}

function junctionEl(a, b, th) {
  const d = transitionDuration(a, b);
  const sel = state.junction === b.id;
  const x = b.start * state.zoom;
  const el = h('div', { class: 'tl-junction' + (d > 0 ? ' has' : '') + (sel ? ' selected' : ''),
    style: { left: x + 'px', top: (th / 2 - 9) + 'px' }, title: d > 0 ? 'Chuyển cảnh: ' + (PRESETS.transitions.find((x) => x.id === b.transition.type)?.name || '') : 'Thêm chuyển cảnh',
    onpointerdown: (e) => { e.stopPropagation(); selectJunction(b.id); actions.showTransitions && actions.showTransitions(); } },
  icon('transition', 12));
  if (d > 0) {
    const zone = h('div', { class: 'tl-trzone', style: { left: (b.start - d / 2) * state.zoom + 'px', width: d * state.zoom + 'px' } });
    const frag = document.createDocumentFragment();
    frag.append(zone, el);
    return frag;
  }
  return el;
}

// ------------------------------------------------------------------ canvas trong clip (thumbnail / sóng âm)
function drawClipCanvases() {
  if (!P()) return;
  const vl = scroller.scrollLeft, vr = vl + scroller.clientWidth;
  for (const el of tracksEl.querySelectorAll('.tl-clip')) {
    const cv = el.querySelector('.clip-cv');
    if (!cv) continue;
    const c = clipById(el.dataset.id);
    if (!c) continue;
    const left = c.start * state.zoom, w = c.duration * state.zoom;
    const a = Math.max(0, vl - left - 200), b = Math.min(w, vr - left + 200);
    if (b <= a) { cv.style.display = 'none'; continue; }
    cv.style.display = '';
    const hgt = el.clientHeight;
    const cw = Math.ceil(b - a);
    cv.style.left = a + 'px';
    cv.style.width = cw + 'px';
    cv.style.height = hgt + 'px';
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.ceil(cw * dpr) || cv.height !== Math.ceil(hgt * dpr)) { cv.width = Math.ceil(cw * dpr); cv.height = Math.ceil(hgt * dpr); }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, hgt);
    const tt = trackType(c.track);
    const m = mediaOf(c);
    if (!m) continue;
    const st = state.mediaStatus[m.path] || {};
    if ((tt === 'video' || tt === 'overlay') && m.type === 'video' && st.thumbs) drawThumbs(ctx, c, st.thumbs, a, cw, hgt);
    else if ((tt === 'video' || tt === 'overlay') && m.type === 'image') drawImageThumbs(ctx, m, a, cw, hgt);
    if (st.wave && (tt === 'music' || tt === 'sfx' || ((tt === 'video' || tt === 'overlay') && m.hasAudio))) {
      const audioTrack = tt === 'music' || tt === 'sfx';
      drawWave(ctx, c, st.wave, a, cw, hgt, audioTrack);
    }
    if (tt === 'music' && P().duck?.enabled) drawDuck(ctx, c, a, cw, hgt);
    drawFades(ctx, c, a, cw, hgt);
  }
}

function drawThumbs(ctx, c, meta, a, cw, hgt) {
  const img = cachedImage(meta.url);
  if (!img) return;
  const th = hgt, tw = th * (meta.tw / meta.th);
  const start = Math.floor(a / tw) * tw;
  for (let x = start; x < a + cw; x += tw) {
    const srcT = (c.in || 0) + ((x + tw / 2) / state.zoom) * (c.speed || 1);
    const idx = clamp(Math.floor(srcT / meta.step), 0, meta.count - 1);
    ctx.drawImage(img, idx * meta.tw, 0, meta.tw, meta.th, x - a, 0, tw, th);
  }
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(0, 0, cw, hgt);
}

function drawImageThumbs(ctx, m, a, cw, hgt) {
  const img = cachedImage('/media?path=' + encodeURIComponent(m.path));
  if (!img) return;
  const tw = hgt * (img.naturalWidth / img.naturalHeight);
  for (let x = Math.floor(a / tw) * tw; x < a + cw; x += tw) ctx.drawImage(img, x - a, 0, tw, hgt);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(0, 0, cw, hgt);
}

function drawWave(ctx, c, wave, a, cw, hgt, full) {
  const peaks = wave.peaks, rate = wave.rate;
  const vol = Math.min(1.6, c.volume ?? 1);
  const top = full ? 2 : hgt * 0.62, bh = full ? hgt - 4 : hgt * 0.36;
  const mid = full ? top + bh / 2 : top + bh;
  ctx.fillStyle = full ? 'rgba(160,255,230,0.75)' : 'rgba(170,240,255,0.55)';
  const sp = c.speed || 1;
  for (let x = 0; x < cw; x += 2) {
    const t0 = (c.in || 0) + ((a + x) / state.zoom) * sp;
    const t1 = (c.in || 0) + ((a + x + 2) / state.zoom) * sp;
    let i0 = Math.floor(t0 * rate), i1 = Math.max(i0 + 1, Math.ceil(t1 * rate));
    let mx = 0;
    for (let i = i0; i < i1 && i < peaks.length; i++) if (peaks[i] > mx) mx = peaks[i];
    const v = (mx / 255) * Math.min(1, vol);
    const hh = Math.max(1, v * (full ? bh / 2 : bh));
    if (full) ctx.fillRect(x, mid - hh, 1.4, hh * 2);
    else ctx.fillRect(x, mid - hh, 1.4, hh);
  }
}

function drawDuck(ctx, c, a, cw, hgt) {
  const d = P().duck;
  ctx.fillStyle = 'rgba(255,170,0,0.22)';
  for (const [s, e] of d.regions || []) {
    const x0 = (s - c.start) * state.zoom - a, x1 = (e - c.start) * state.zoom - a;
    if (x1 < 0 || x0 > cw) continue;
    ctx.fillRect(x0, 0, x1 - x0, 5);
    ctx.fillRect(x0, hgt - 5, x1 - x0, 5);
  }
}

function drawFades(ctx, c, a, cw, hgt) {
  if (!('fadeIn' in c)) return;
  ctx.fillStyle = 'rgba(0,0,0,0.38)';
  if (c.fadeIn > 0.01) {
    const w = c.fadeIn * state.zoom;
    ctx.beginPath(); ctx.moveTo(-a, 0); ctx.lineTo(w - a, 0); ctx.lineTo(-a, hgt); ctx.closePath(); ctx.fill();
  }
  if (c.fadeOut > 0.01) {
    const end = c.duration * state.zoom, w = c.fadeOut * state.zoom;
    ctx.beginPath(); ctx.moveTo(end - a, 0); ctx.lineTo(end - w - a, 0); ctx.lineTo(end - a, hgt); ctx.closePath(); ctx.fill();
  }
}

// ------------------------------------------------------------------ thước thời gian
function drawRuler() {
  if (!rulerCv) return;
  const w = scroller.clientWidth, hh = RULER_H;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  rulerCv.style.width = w + 'px';
  if (rulerCv.width !== Math.round(w * dpr)) { rulerCv.width = Math.round(w * dpr); rulerCv.height = Math.round(hh * dpr); }
  const ctx = rulerCv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, hh);
  ctx.fillStyle = '#17171b';
  ctx.fillRect(0, 0, w, hh);
  const z = state.zoom;
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const major = steps.find((s) => s * z >= 90) || 600;
  const minor = major / (major >= 1 && [2, 10, 30, 60, 120].includes(major) ? 4 : 5);
  const sl = scroller.scrollLeft;
  const t0 = Math.floor(sl / z / minor) * minor;
  ctx.strokeStyle = '#4a4a52';
  ctx.fillStyle = '#9a9aa5';
  ctx.font = '10px "Be Vietnam Pro"';
  ctx.beginPath();
  for (let t = t0; t * z - sl < w; t += minor) {
    const x = Math.round(t * z - sl) + 0.5;
    const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
    ctx.moveTo(x, hh);
    ctx.lineTo(x, isMajor ? hh - 12 : hh - 5);
    if (isMajor) {
      const lbl = major < 1 ? fmtTime(t) : `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.round(t % 60)).padStart(2, '0')}`;
      ctx.fillText(lbl, x + 3, 11);
    }
  }
  ctx.stroke();
  const end = timelineEnd();
  ctx.fillStyle = 'rgba(34,211,238,0.35)';
  ctx.fillRect(-sl, hh - 2, end * z, 2);
}

// ------------------------------------------------------------------ kim phát
function updatePlayhead(follow) {
  if (!playheadEl) return;
  const x = state.playhead * state.zoom;
  playheadEl.style.transform = `translateX(${x}px)`;
  if (follow) {
    const vl = scroller.scrollLeft, vw = scroller.clientWidth;
    if (x > vl + vw - 40 || x < vl) scroller.scrollLeft = Math.max(0, x - 60);
  }
}

// ------------------------------------------------------------------ hút dính
function snapPoints(excludeIds) {
  const pts = [0, state.playhead];
  for (const c of P().clips) {
    if (excludeIds.has(c.id)) continue;
    pts.push(c.start, clipEnd(c));
  }
  return pts;
}
function snapTime(t, pts, alsoEnd = null) {
  if (!state.snap) return { t, snapped: null };
  const thr = SNAP_PX / state.zoom;
  let best = null;
  for (const p of pts) {
    const d = Math.abs(p - t);
    if (d < thr && (!best || d < best.d)) best = { d, delta: p - t, at: p };
    if (alsoEnd !== null) {
      const d2 = Math.abs(p - (t + alsoEnd));
      if (d2 < thr && (!best || d2 < best.d)) best = { d: d2, delta: p - (t + alsoEnd), at: p };
    }
  }
  return best ? { t: t + best.delta, snapped: best.at } : { t, snapped: null };
}
function showSnap(at) {
  if (at === null || at === undefined) { snapLine.style.display = 'none'; return; }
  snapLine.style.display = 'block';
  snapLine.style.transform = `translateX(${at * state.zoom}px)`;
}

// ------------------------------------------------------------------ kéo thả / cắt mép
function family(tt) {
  if (tt === 'video' || tt === 'overlay') return 'visual';
  if (tt === 'music' || tt === 'sfx') return 'audio';
  return tt;
}

function trackAtY(clientY) {
  const r = tracksEl.getBoundingClientRect();
  const y = clientY - r.top;
  let acc = 0;
  for (const t of P().tracks) {
    const th = TRACK_H[t.type] + 4;
    if (y >= acc && y < acc + th) return t;
    acc += th;
  }
  return null;
}

function onClipDown(e, c, el) {
  if (e.button !== 0) return;
  e.stopPropagation();
  const additive = e.shiftKey || e.ctrlKey || e.metaKey;
  if (!state.selection.has(c.id) || additive) select([c.id], additive);
  const isTrimL = e.target.classList.contains('trim-l');
  const isTrimR = e.target.classList.contains('trim-r');
  const x0 = e.clientX;
  const orig = JSON.parse(JSON.stringify(c));
  const tt = trackType(c.track);
  const exclude = new Set([c.id]);
  const pts = snapPoints(exclude);
  let moved = false;
  const ghost = { el: null };
  const mv = (ev) => {
    const dx = ev.clientX - x0;
    if (!moved && Math.abs(dx) < 3 && Math.abs(ev.clientY - e.clientY) < 3) return;
    moved = true;
    const cur = clipById(c.id);
    if (!cur) return;
    beginLive();
    const dt = dx / state.zoom;
    if (isTrimL) {
      const sp = orig.speed || 1;
      let ns = orig.start + dt;
      const snapped = snapTime(ns, pts);
      ns = snapped.t;
      let d = ns - orig.start;
      d = Math.min(d, orig.duration - 0.05);
      if ('in' in orig) d = Math.max(d, -orig.in / sp);
      else if (tt === 'video') d = Math.max(d, -1e9);
      if (tt !== 'video') d = Math.max(d, -orig.start);
      cur.start = orig.start + d;
      cur.duration = orig.duration - d;
      if ('in' in cur) cur.in = orig.in + d * sp;
      if (tt === 'video') { cur.start = orig.start; packMain(); }
      showSnap(snapped.snapped);
    } else if (isTrimR) {
      const sp = orig.speed || 1;
      const snapped = snapTime(orig.start + orig.duration + dt, pts);
      let nd = snapped.t - orig.start;
      const maxD = (maxSourceFor(orig) - (orig.in || 0)) / sp;
      nd = clamp(nd, 0.05, maxD);
      cur.duration = nd;
      if (tt === 'video') packMain();
      showSnap(snapped.snapped);
    } else {
      // di chuyển
      const ns0 = Math.max(0, orig.start + dt);
      const snapped = snapTime(ns0, pts, orig.duration);
      cur.start = Math.max(0, snapped.t);
      showSnap(snapped.snapped);
      const over = trackAtY(ev.clientY);
      if (over && family(over.type) === family(tt) && over.id !== cur.track) {
        if (over.type === 'video' || trackType(cur.track) === 'video') {
          cur.track = over.id;
        } else cur.track = over.id;
      }
      if (trackType(cur.track) === 'video') {
        // track chính: đổi thứ tự theo vị trí thả
        cur.start = ns0 + 1e-4;
      }
    }
    live();
    el.classList.add('dragging');
  };
  const up = () => {
    window.removeEventListener('pointermove', mv);
    window.removeEventListener('pointerup', up);
    showSnap(null);
    if (!moved) return;
    const cur = clipById(c.id);
    if (cur && !isTrimL && !isTrimR) {
      const ntt = trackType(cur.track);
      if (ntt === 'video') {
        // thứ tự mới theo tâm đoạn
        const mains = clipsOn(cur.track).filter((x) => x.id !== cur.id);
        const center = cur.start + cur.duration / 2;
        let idx = mains.findIndex((x) => center < x.start + x.duration / 2);
        if (idx < 0) idx = mains.length;
        cur.start = idx < mains.length ? mains[idx].start - 0.0005 : (mains.length ? clipEnd(mains[mains.length - 1]) + 0.0005 : 0);
        if (tt !== 'video') { cur.transform && (cur.transform.scale = 1, cur.transform.x = 0, cur.transform.y = 0); }
      } else {
        if (tt === 'video' && cur.transform) cur.transform.scale = 0.6;
        // tránh chồng lấn trong cùng track
        const clash = clipsOn(cur.track).some((x) => x.id !== cur.id && x.start < clipEnd(cur) - EPS && clipEnd(x) > cur.start + EPS);
        if (clash) cur.track = pickTrack(ntt, cur.start, cur.duration, cur.track, new Set([cur.id]));
      }
      cleanupTracks();
    }
    endLive();
  };
  window.addEventListener('pointermove', mv);
  window.addEventListener('pointerup', up);
}

function contextMenu(e, c) {
  document.querySelectorAll('.ctx-menu').forEach((x) => x.remove());
  select([c.id]);
  const item = (label, fn) => h('div', { class: 'ctx-item', onclick: () => { menu.remove(); fn(); } }, label);
  const menu = h('div', { class: 'ctx-menu', style: { left: e.clientX + 'px', top: e.clientY + 'px' } },
    item('Tách tại kim phát (S)', () => splitAtPlayhead()),
    item('Nhân bản (Ctrl+D)', () => duplicateClips([c.id])),
    'speed' in c ? item('Tốc độ 0.5x', () => setSpeed([c.id], 0.5)) : null,
    'speed' in c ? item('Tốc độ 1x', () => setSpeed([c.id], 1)) : null,
    'speed' in c ? item('Tốc độ 2x', () => setSpeed([c.id], 2)) : null,
    item('Xóa (Delete)', () => deleteClips([c.id])),
  );
  document.body.append(menu);
  const close = (ev) => { if (!menu.contains(ev.target)) { menu.remove(); window.removeEventListener('pointerdown', close, true); } };
  setTimeout(() => window.addEventListener('pointerdown', close, true), 0);
}

// ------------------------------------------------------------------ thả từ thư viện / từ máy
function setupDrop() {
  scroller.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const r = scroller.getBoundingClientRect();
    const t = (e.clientX - r.left + scroller.scrollLeft) / state.zoom;
    showSnap(t);
  });
  scroller.addEventListener('dragleave', () => showSnap(null));
  scroller.addEventListener('drop', (e) => {
    e.preventDefault();
    showSnap(null);
    const r = scroller.getBoundingClientRect();
    const t = Math.max(0, (e.clientX - r.left + scroller.scrollLeft) / state.zoom);
    const tr = trackAtY(e.clientY);
    const raw = e.dataTransfer.getData('application/x-edit');
    if (raw) { actions.dropItem && actions.dropItem(JSON.parse(raw), t, tr); return; }
    if (e.dataTransfer.files?.length) actions.dropFiles && actions.dropFiles([...e.dataTransfer.files], t, tr);
  });
}

export function scrollToTime(t) {
  if (!scroller) return;
  const x = t * state.zoom;
  if (x < scroller.scrollLeft || x > scroller.scrollLeft + scroller.clientWidth - 40) scroller.scrollLeft = Math.max(0, x - 80);
}
