// Thư viện bên trái + bảng thuộc tính bên phải
import { state, subscribe, P, clipEnd, mainTrack, clipsOn, trackType, mediaOf, timelineEnd, select, clipById,
  selectedClips, patchClips, patchClipsLive, endLive, commit, addMediaToTimeline, addTextAt, registerMedia,
  pickTrack, makeMediaClip, patchProject, setSpeed, selectJunction } from './store.js';
import { PRESETS } from './presets.js';
import { h, icon, fmtTime, fmtDur, clamp, nfc, deepClone } from './util.js';
import { api, upload, trackMedia, cachedImage } from './api.js';
import { seek, snapshot, engine } from './engine.js';
import { textLayer } from './textdraw.js';
import { toast } from './dialogs.js';

const TABS = [
  { id: 'import', label: 'Nhập', icon: 'import' },
  { id: 'text', label: 'Chữ', icon: 'text' },
  { id: 'subtitle', label: 'Phụ đề', icon: 'subtitle' },
  { id: 'music', label: 'Nhạc', icon: 'music' },
  { id: 'sfx', label: 'Âm thanh', icon: 'sfx' },
  { id: 'transition', label: 'Chuyển cảnh', icon: 'transition' },
  { id: 'filter', label: 'Bộ lọc', icon: 'filter' },
];
let tabsEl, panelEl, inspEl, current = 'import';
let assets = { music: [], sfx: [] };
let wsFiles = [];
let actions = {};
const previewAudio = new Audio();

export function initPanels(tabsRoot, panelRoot, inspRoot, acts) {
  tabsEl = tabsRoot; panelEl = panelRoot; inspEl = inspRoot; actions = acts;
  tabsEl.replaceChildren(...TABS.map((t) => h('button', { class: 'lib-tab', 'data-tab': t.id, id: 'tab-' + t.id,
    onclick: () => showTab(t.id) }, icon(t.icon, 20), h('span', {}, t.label))));
  api.assets().then((a) => { assets = a; if (current === 'music' || current === 'sfx') renderPanel(); }).catch(() => {});
  refreshFiles();
  subscribe((k) => {
    if (k === 'live' || k === 'tick' || k === 'playhead') {
      if (k === 'playhead' && current === 'subtitle') highlightSubtitle();
      return;
    }
    if (k === 'media' && current !== 'import') return;
    if (!(k === 'selection' && current === 'subtitle' && panelEl.contains(document.activeElement))) renderPanel();
    renderInspector();
  });
  showTab('import');
}

export function refreshFiles() {
  api.files().then((r) => { wsFiles = r.files; if (current === 'import') renderPanel(); }).catch(() => {});
}

export function showTab(id) {
  current = id;
  for (const b of tabsEl.children) b.classList.toggle('active', b.dataset.tab === id);
  renderPanel();
}

function section(title, ...kids) {
  return h('div', { class: 'lib-section' }, title ? h('div', { class: 'lib-title' }, title) : null, ...kids);
}

function renderPanel() {
  if (!P()) return;
  const fn = { import: panelImport, text: panelText, subtitle: panelSubtitle, music: () => panelAudio('music'),
    sfx: () => panelAudio('sfx'), transition: panelTransition, filter: panelFilter }[current];
  const scroll = panelEl.scrollTop;
  panelEl.replaceChildren(fn());
  panelEl.scrollTop = scroll;
}

// ------------------------------------------------------------------ Nhập
export async function importFiles(files, at = null, trackHint = null) {
  const added = [];
  for (const f of files) {
    const tid = toast(`Đang tải lên ${f.name}...`, 0);
    try {
      const info = await upload(f, (x) => tid.set(`Đang tải lên ${f.name}... ${Math.round(x * 100)}%`));
      tid.close();
      added.push(await addInfo(info, at, trackHint));
      if (at !== null) at = clipEnd(clipById(added[added.length - 1]) || { start: at, duration: 0 });
    } catch (e) {
      tid.close();
      toast('Lỗi: ' + e.message, 5000, 'error');
    }
  }
  refreshFiles();
  return added;
}

export async function addInfo(info, at = null, trackHint = null) {
  let mid;
  commit('Nhập media', () => { mid = registerMedia(info); });
  trackMedia(info.path);
  if (at === null) at = state.playhead;
  const tt = trackHint && compatible(info.type, trackHint.type) ? trackHint.type : (info.type === 'audio' ? 'music' : 'video');
  const c = addMediaToTimeline(mid, tt, at);
  return c.id;
}

function compatible(kind, tt) {
  if (kind === 'audio') return tt === 'music' || tt === 'sfx';
  return tt === 'video' || tt === 'overlay';
}

export async function addPath(path, at = null, trackHint = null) {
  const info = await api.media(path);
  return addInfo(info, at, trackHint);
}

function mediaThumb(path, type) {
  if (type === 'image') return h('img', { src: '/media?path=' + encodeURIComponent(path), loading: 'lazy' });
  const st = state.mediaStatus[path];
  if (type === 'video' && st?.thumbs) {
    const t = st.thumbs;
    return h('div', { class: 'thumb-sprite', style: { backgroundImage: `url(${t.url})`, backgroundSize: `${t.count * 100}% 100%`,
      backgroundPosition: `${t.count > 1 ? (Math.min(1, t.count - 1) / (t.count - 1)) * 100 : 0}% 0` } });
  }
  return h('div', { class: 'thumb-icon' }, icon(type === 'audio' ? 'music' : 'film', 26));
}

function panelImport() {
  const input = h('input', { type: 'file', multiple: true, accept: 'video/*,audio/*,image/*', style: { display: 'none' },
    onchange: (e) => { importFiles([...e.target.files]); e.target.value = ''; } });
  const drop = h('div', { class: 'drop-zone', id: 'btn-import', onclick: () => input.click() },
    icon('import', 28), h('b', {}, 'Nhập file'), h('span', {}, 'Video, ảnh, nhạc — bấm để chọn hoặc kéo thả vào đây'), input);
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); importFiles([...e.dataTransfer.files]); });
  const used = Object.values(P().media).filter((m) => !m.path.includes('app/assets/'));
  for (const m of used) if (!state.mediaStatus[m.path]) trackMedia(m.path);
  const projGrid = h('div', { class: 'media-grid' }, ...used.map((m) => mediaCard(m.path, m.name, m.type, m.duration, () => {
    addMediaToTimeline(m.id, m.type === 'audio' ? 'music' : 'video', state.playhead);
  })));
  const fileGrid = h('div', { class: 'media-grid' }, ...wsFiles.map((f) => mediaCard(f.path, f.name, f.type, null, () => addPath(f.path))));
  return h('div', {}, section(null, drop),
    used.length ? section('Đã dùng trong dự án', projGrid) : null,
    section(h('span', {}, 'File trong thư mục ', h('button', { class: 'link-btn', onclick: refreshFiles }, 'Làm mới')),
      wsFiles.length ? fileGrid : h('div', { class: 'muted' }, 'Chưa có file media nào trong thư mục làm việc.')));
}

function mediaCard(path, name, type, dur, onAdd) {
  const card = h('div', { class: 'media-card', draggable: true, title: name + ' — bấm + để thêm vào timeline' },
    h('div', { class: 'media-thumb' }, mediaThumb(path, type), dur ? h('span', { class: 'media-dur' }, fmtDur(dur)) : null),
    h('div', { class: 'media-name' }, name),
    h('button', { class: 'add-btn', title: 'Thêm vào timeline tại kim phát', onclick: (e) => { e.stopPropagation(); onAdd(); } }, icon('plus', 16)));
  card.addEventListener('dragstart', (e) => e.dataTransfer.setData('application/x-edit', JSON.stringify({ kind: 'path', path })));
  card.addEventListener('dblclick', onAdd);
  return card;
}

// ------------------------------------------------------------------ Chữ
function templatePreview(tpl) {
  const cv = h('canvas', { width: 240, height: 120, class: 'tpl-cv' });
  const ctx = cv.getContext('2d');
  const clip = { text: tpl.text, style: tpl.style, transform: { scale: 1 } };
  const L = textLayer(clip, 540, 540);
  const s = Math.min(220 / L.iw, 100 / L.ih, 1.2);
  ctx.drawImage(L.canvas, 120 - (L.iw * s) / 2, 60 - (L.ih * s) / 2, L.iw * s, L.ih * s);
  return cv;
}

function panelText() {
  const grid = h('div', { class: 'tpl-grid' }, ...PRESETS.textTemplates.map((tpl) => {
    const card = h('div', { class: 'tpl-card', draggable: true, title: 'Bấm để thêm "' + tpl.name + '" tại kim phát',
      onclick: () => addTextAt('text', tpl.id, state.playhead, 3) },
    templatePreview(tpl), h('div', { class: 'tpl-name' }, tpl.name));
    card.addEventListener('dragstart', (e) => e.dataTransfer.setData('application/x-edit', JSON.stringify({ kind: 'text', template: tpl.id })));
    return card;
  }));
  return h('div', {}, section(null, h('button', { class: 'btn btn-wide', id: 'btn-add-text', onclick: () => addTextAt('text', 'co-ban', state.playhead, 3, 'Nhập chữ của bạn') },
    icon('plus'), 'Thêm chữ mặc định')), section('10 mẫu chữ có sẵn', grid));
}

// ------------------------------------------------------------------ Phụ đề
function subtitleClips() {
  return P().clips.filter((c) => c.type === 'subtitle').sort((a, b) => a.start - b.start);
}
function highlightSubtitle() {
  const t = state.playhead;
  for (const row of panelEl.querySelectorAll('.sub-row')) {
    const c = clipById(row.dataset.id);
    row.classList.toggle('active', !!c && t >= c.start && t < clipEnd(c));
  }
}
function panelSubtitle() {
  const subs = subtitleClips();
  const list = h('div', { class: 'sub-list' }, ...subs.map((c) => {
    const ta = h('textarea', { class: 'sub-text', rows: 2, value: c.text,
      oninput: (e) => patchClipsLive([c.id], { text: nfc(e.target.value) }),
      onchange: () => endLive(),
      onfocus: () => { seek(c.start + 0.01); select([c.id]); } });
    return h('div', { class: 'sub-row' + (state.selection.has(c.id) ? ' sel' : ''), 'data-id': c.id },
      h('div', { class: 'sub-time', onclick: () => { seek(c.start + 0.01); select([c.id]); } }, fmtTime(c.start), h('br'), fmtTime(clipEnd(c))), ta,
      h('button', { class: 'icon-btn', title: 'Xóa câu này', onclick: () => commit('Xóa phụ đề', (p) => { p.clips = p.clips.filter((x) => x.id !== c.id); }) }, icon('trash', 14)));
  }));
  const res = h('div', {},
    section(null,
      h('button', { class: 'btn btn-accent btn-wide', id: 'btn-auto-sub', onclick: () => actions.subtitles() }, icon('wand'), 'Tạo phụ đề tự động (Whisper)'),
      h('div', { class: 'row gap' },
        h('button', { class: 'btn', onclick: () => addTextAt('subtitle', null, state.playhead, 2.5, 'Phụ đề mới') }, icon('plus'), 'Thêm thủ công'),
        h('button', { class: 'btn', onclick: () => actions.exportSrt() }, icon('download'), 'Xuất .srt'))),
    section(`Danh sách phụ đề (${subs.length}) — sửa chữ trực tiếp`, subs.length ? list : h('div', { class: 'muted' }, 'Chưa có phụ đề. Bấm "Tạo phụ đề tự động" để Whisper chép lời tiếng Việt, mỗi câu thành một đoạn.')));
  setTimeout(highlightSubtitle, 0);
  return res;
}

// ------------------------------------------------------------------ Nhạc / Hiệu ứng âm thanh
function panelAudio(kind) {
  const items = assets[kind] || [];
  const list = h('div', { class: 'audio-list' }, ...items.map((a) => {
    const playBtn = h('button', { class: 'icon-btn play-btn', title: 'Nghe thử', onclick: () => {
      if (previewAudio.dataset.id === a.id && !previewAudio.paused) { previewAudio.pause(); playBtn.replaceChildren(icon('play', 14)); return; }
      previewAudio.src = a.url; previewAudio.dataset.id = a.id; previewAudio.currentTime = 0; previewAudio.play();
      panelEl.querySelectorAll('.play-btn').forEach((b) => b.replaceChildren(icon('play', 14)));
      playBtn.replaceChildren(icon('pause', 14));
    } }, icon('play', 14));
    const row = h('div', { class: 'audio-row', draggable: true },
      playBtn,
      h('div', { class: 'audio-meta' }, h('div', { class: 'audio-name' }, a.name), h('div', { class: 'muted small' }, fmtDur(a.duration) + (a.bpm ? ` · ${a.bpm} BPM` : ''))),
      h('button', { class: 'add-btn', title: 'Thêm vào timeline tại kim phát', 'data-asset': a.id, onclick: () => addAsset(a, kind, state.playhead) }, icon('plus', 16)));
    row.addEventListener('dragstart', (e) => e.dataTransfer.setData('application/x-edit', JSON.stringify({ kind: 'asset', group: kind, id: a.id })));
    return row;
  }));
  const own = Object.values(P().media).filter((m) => m.type === 'audio' && !m.path.includes('app/assets/'));
  return h('div', {},
    section(kind === 'music' ? 'Nhạc nền miễn phí bản quyền (tự tổng hợp)' : 'Hiệu ứng âm thanh', list),
    kind === 'music' && own.length ? section('Nhạc bạn đã nhập', h('div', { class: 'audio-list' }, ...own.map((m) => h('div', { class: 'audio-row' },
      icon('music', 16), h('div', { class: 'audio-meta' }, h('div', { class: 'audio-name' }, m.name), h('div', { class: 'muted small' }, fmtDur(m.duration))),
      h('button', { class: 'add-btn', onclick: () => addMediaToTimeline(m.id, 'music', state.playhead) }, icon('plus', 16)))))) : null,
    section(null, h('div', { class: 'muted small' }, kind === 'music' ? 'Các bản nhạc do chính ứng dụng tự tổng hợp bằng thuật toán nên dùng thoải mái, không lo bản quyền. Muốn dùng nhạc riêng: vào tab Nhập.' : 'Bấm + để chèn vào track Hiệu ứng âm thanh tại kim phát.')));
}

export function addAsset(a, kind, at) {
  let mid;
  commit('Thêm âm thanh', () => {
    mid = registerMedia({ path: a.path, name: a.name, type: 'audio', duration: a.duration, hasAudio: true, size: a.size });
  });
  trackMedia(a.path);
  return addMediaToTimeline(mid, kind, at);
}

export function findAsset(group, id) {
  return (assets[group] || []).find((x) => x.id === id);
}

// ------------------------------------------------------------------ Chuyển cảnh
function targetJunction() {
  if (state.junction) return state.junction;
  const mains = clipsOn(mainTrack().id);
  if (mains.length < 2) return null;
  let best = null, bd = 1e9;
  for (let i = 1; i < mains.length; i++) {
    const d = Math.abs(mains[i].start - state.playhead);
    if (d < bd) { bd = d; best = mains[i].id; }
  }
  return best;
}
function panelTransition() {
  const jid = targetJunction();
  const cur = jid ? clipById(jid)?.transition : null;
  const dur = cur?.duration || 0.6;
  const grid = h('div', { class: 'fx-grid' }, ...PRESETS.transitions.map((t) => h('div', {
    class: 'fx-card tr-card' + (cur && cur.type === t.id ? ' active' : ''), 'data-tr': t.id, title: t.name,
    onclick: () => {
      const id = targetJunction();
      if (!id) { toast('Cần ít nhất 2 đoạn trên track Video chính để thêm chuyển cảnh.', 3500); return; }
      patchClips([id], { transition: { type: t.id, duration: clipById(id).transition?.duration || 0.6 } }, 'Chuyển cảnh');
      selectJunction(id);
      seek(Math.max(0, clipById(id).start - 0.8));
    } }, h('div', { class: 'tr-anim tr-' + t.id }, h('i'), h('b')), h('div', { class: 'fx-name' }, t.name))));
  return h('div', {},
    section(null, h('div', { class: 'muted small' }, jid ? 'Áp dụng cho mối nối đang chọn (ô nhỏ giữa 2 đoạn trên track Video chính). Bấm vào ô đó để chọn mối nối khác.' : 'Cần ít nhất 2 đoạn trên track Video chính. Dùng phím S để tách video thành nhiều đoạn.')),
    section('Hiệu ứng chuyển cảnh', grid),
    section(null, h('button', { class: 'btn btn-wide', onclick: () => {
      const mains = clipsOn(mainTrack().id);
      const ref = jid ? clipById(jid).transition : { type: 'fade', duration: 0.6 };
      if (!ref || ref.type === 'none') { toast('Hãy chọn một hiệu ứng trước.'); return; }
      commit('Chuyển cảnh cho tất cả', () => { mains.slice(1).forEach((c) => { c.transition = deepClone(ref); }); });
    } }, 'Áp dụng cho tất cả mối nối')));
}

// ------------------------------------------------------------------ Bộ lọc
function panelFilter() {
  const snap = snapshot(160, 90);
  const targets = filterTargets();
  const curId = targets[0]?.filter?.id || 'none';
  const grid = h('div', { class: 'fx-grid' }, ...PRESETS.filters.map((f) => {
    const cv = h('canvas', { width: 160, height: 90 });
    const ctx = cv.getContext('2d');
    ctx.filter = f.id === 'none' ? 'none' : cssFilterSafe(f.id);
    ctx.drawImage(snap, 0, 0);
    return h('div', { class: 'fx-card' + (curId === f.id ? ' active' : ''), 'data-filter': f.id, title: f.name, onclick: () => {
      const ts = filterTargets();
      if (!ts.length) { toast('Chưa có đoạn video/ảnh nào tại kim phát.', 3000); return; }
      patchClips(ts.map((c) => c.id), { filter: { id: f.id, intensity: ts[0].filter?.intensity ?? 1 } }, 'Bộ lọc');
    } }, cv, h('div', { class: 'fx-name' }, f.name));
  }));
  return h('div', {},
    section(null, h('div', { class: 'muted small' }, targets.length ? `Áp dụng cho ${targets.length} đoạn đang chọn. Chỉnh cường độ ở bảng Thuộc tính bên phải.` : 'Chọn một đoạn video/ảnh (hoặc để kim phát trên đoạn đó) rồi bấm bộ lọc.')),
    section('Bộ lọc màu', grid),
    section(null, h('button', { class: 'btn btn-wide', onclick: () => {
      const f = targets[0]?.filter;
      if (!f) return;
      const ids = P().clips.filter((c) => c.type === 'video' || c.type === 'image').map((c) => c.id);
      patchClips(ids, { filter: deepClone(f) }, 'Bộ lọc cho tất cả');
    } }, 'Áp dụng cho tất cả đoạn video/ảnh')));
}
import { cssFilterFor } from './presets.js';
function cssFilterSafe(id) { try { return cssFilterFor(id, 1); } catch { return 'none'; } }
function filterTargets() {
  const sel = selectedClips().filter((c) => c.type === 'video' || c.type === 'image');
  if (sel.length) return sel;
  const t = state.playhead;
  const m = clipsOn(mainTrack().id).find((c) => t >= c.start && t < clipEnd(c));
  return m ? [m] : [];
}

// ================================================================== BẢNG THUỘC TÍNH
function field(label, ...ctrl) {
  return h('div', { class: 'f-row' }, h('label', {}, label), h('div', { class: 'f-ctrl' }, ...ctrl));
}
function group(title, ...rows) {
  return h('div', { class: 'insp-group' }, h('div', { class: 'insp-title' }, title), ...rows);
}

// thanh trượt + ô số. get/set thông qua patch builder
function slider({ label, value, min, max, step = 0.01, unit = '', scale = 1, ids, build, id }) {
  const disp = (v) => Math.round(v * scale * 100) / 100;
  const num = h('input', { type: 'number', class: 'f-num', value: disp(value), step: step * scale, min: min * scale, max: max * scale });
  const rng = h('input', { type: 'range', class: 'f-range', min, max, step, value, id });
  rng.addEventListener('input', () => { num.value = disp(+rng.value); patchClipsLive(ids(), build(+rng.value)); });
  rng.addEventListener('change', () => endLive());
  num.addEventListener('change', () => {
    const v = clamp(+num.value / scale, min, max);
    rng.value = v;
    patchClips(ids(), build(v));
  });
  return field(label, rng, num, unit ? h('span', { class: 'f-unit' }, unit) : null);
}
function selectCtl({ label, value, options, onChange, id }) {
  const s = h('select', { class: 'f-select', id, onchange: (e) => onChange(e.target.value) },
    ...options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l)));
  return field(label, s);
}
function colorCtl(label, value, ids, build) {
  const inp = h('input', { type: 'color', class: 'f-color', value: value || '#ffffff' });
  inp.addEventListener('input', () => patchClipsLive(ids(), build(inp.value)));
  inp.addEventListener('change', () => endLive());
  return inp;
}

function renderInspector() {
  if (!P() || !inspEl) return;
  if (inspEl.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA') return;
  const sel = selectedClips();
  let body;
  if (state.junction) body = inspJunction(clipById(state.junction));
  else if (!sel.length) body = inspProject();
  else body = inspClip(sel[0], sel);
  const scroll = inspEl.scrollTop;
  inspEl.replaceChildren(body);
  inspEl.scrollTop = scroll;
}

function inspProject() {
  const p = P();
  const end = timelineEnd();
  return h('div', {},
    h('div', { class: 'insp-head' }, icon('info', 16), h('span', {}, 'Dự án')),
    group('Khung hình',
      selectCtl({ label: 'Tỉ lệ', value: p.aspect, id: 'insp-aspect', options: Object.entries(PRESETS.aspects).map(([k, v]) => [k, v.label]),
        onChange: (v) => patchProject({ aspect: v }, 'Đổi tỉ lệ') }),
      selectCtl({ label: 'Nền', value: p.background?.type === 'blur' ? 'blur' : (p.background?.color || '#000000'),
        options: [['#000000', 'Đen'], ['#ffffff', 'Trắng'], ['#1f2937', 'Xám đậm'], ['blur', 'Làm mờ video (đẹp cho 9:16)']],
        onChange: (v) => patchProject({ background: v === 'blur' ? { type: 'blur', color: '#000000' } : { type: 'color', color: v } }, 'Đổi nền') }),
      selectCtl({ label: 'Khung/giây', value: p.fps, options: [[24, '24'], [25, '25'], [30, '30'], [60, '60']],
        onChange: (v) => patchProject({ fps: +v }, 'Đổi FPS') })),
    group('Tự hạ nhạc khi nói',
      field('Bật', h('input', { type: 'checkbox', checked: !!p.duck?.enabled, onchange: (e) => patchProject({ duck: { enabled: e.target.checked } }, 'Tự hạ nhạc') }),
        h('span', { class: 'muted small' }, `${(p.duck?.regions || []).length} đoạn có tiếng nói`)),
      sliderProject('Mức nhạc khi nói', p.duck?.level ?? 0.25, 0.05, 1, (v) => ({ duck: { level: v } }), 100, '%'),
      h('button', { class: 'btn btn-wide', onclick: () => actions.duck() }, icon('duck'), 'Phân tích lại giọng nói')),
    group('Thông tin',
      h('div', { class: 'kv' }, h('span', {}, 'Thời lượng'), h('b', {}, fmtTime(end))),
      h('div', { class: 'kv' }, h('span', {}, 'Số đoạn'), h('b', {}, String(p.clips.length))),
      h('div', { class: 'kv' }, h('span', {}, 'File dự án'), h('b', { class: 'ellipsis' }, state.file || '(chưa lưu)'))),
    h('div', { class: 'muted small pad' }, 'Mẹo: bấm vào một đoạn trên timeline để chỉnh vị trí, kích thước, tốc độ, âm lượng, font, màu, hiệu ứng... Kéo trực tiếp trên khung xem trước để di chuyển, kéo góc để phóng to, kéo chấm xanh để xoay.'));
}
function sliderProject(label, value, min, max, build, scale = 1, unit = '') {
  const num = h('input', { type: 'number', class: 'f-num', value: Math.round(value * scale), step: 1 });
  const rng = h('input', { type: 'range', class: 'f-range', min, max, step: 0.01, value });
  rng.addEventListener('input', () => { num.value = Math.round(+rng.value * scale); });
  rng.addEventListener('change', () => patchProject(build(+rng.value)));
  num.addEventListener('change', () => patchProject(build(clamp(+num.value / scale, min, max))));
  return field(label, rng, num, h('span', { class: 'f-unit' }, unit));
}

function inspJunction(c) {
  if (!c) return inspProject();
  const tr = c.transition || { type: 'none', duration: 0.6 };
  const ids = () => [c.id];
  return h('div', {},
    h('div', { class: 'insp-head' }, icon('transition', 16), h('span', {}, 'Chuyển cảnh')),
    group('Mối nối',
      selectCtl({ label: 'Hiệu ứng', value: tr.type, id: 'insp-transition', options: PRESETS.transitions.map((t) => [t.id, t.name]),
        onChange: (v) => patchClips([c.id], { transition: { type: v, duration: tr.duration || 0.6 } }, 'Chuyển cảnh') }),
      slider({ label: 'Thời lượng', value: tr.duration || 0.6, min: 0.1, max: 3, step: 0.05, unit: 's', ids, build: (v) => ({ transition: { duration: v } }) })),
    h('div', { class: 'muted small pad' }, 'Chuyển cảnh nằm giữa hai đoạn trên track Video chính, không làm thay đổi độ dài video.'));
}

function inspClip(c, sel) {
  const tt = trackType(c.track);
  const same = sel.filter((x) => x.type === c.type);
  let ids = () => same.map((x) => x.id);
  const m = mediaOf(c);
  const title = { video: 'Video', image: 'Ảnh', audio: 'Âm thanh', text: 'Chữ', subtitle: 'Phụ đề' }[c.type] || 'Đoạn';
  const parts = [h('div', { class: 'insp-head' }, icon(c.type === 'audio' ? 'music' : c.type === 'text' ? 'text' : c.type === 'subtitle' ? 'subtitle' : 'film', 16),
    h('span', {}, title + (same.length > 1 ? ` (${same.length} đoạn)` : '')), h('span', { class: 'muted small ellipsis' }, m ? m.name : ''))];
  parts.push(group('Thời gian',
    h('div', { class: 'kv' }, h('span', {}, 'Bắt đầu'), h('b', {}, fmtTime(c.start))),
    h('div', { class: 'kv' }, h('span', {}, 'Độ dài'), h('b', {}, fmtDur(c.duration))),
    (c.type === 'text' || c.type === 'subtitle' || c.type === 'image') ? slider({ label: 'Độ dài', value: c.duration, min: 0.2, max: 60, step: 0.1, unit: 's', ids,
      build: (v) => ({ duration: v }) }) : null));
  if (c.type === 'text' || c.type === 'subtitle') parts.push(...textGroups(c, same));
  if (c.transform) parts.push(transformGroup(c, c.type === 'subtitle' && subAll() ? allSubIds : ids));
  if ('speed' in c) {
    const num = h('input', { type: 'number', class: 'f-num', value: c.speed || 1, step: 0.05, min: 0.25, max: 4 });
    const rng = h('input', { type: 'range', class: 'f-range', min: 0.25, max: 4, step: 0.05, value: c.speed || 1, id: 'insp-speed' });
    rng.addEventListener('input', () => { num.value = Math.round(+rng.value * 100) / 100; });
    rng.addEventListener('change', () => setSpeed(ids(), +rng.value));
    num.addEventListener('change', () => setSpeed(ids(), clamp(+num.value, 0.25, 4)));
    parts.push(group('Tốc độ',
      field('Tốc độ', rng, num, h('span', { class: 'f-unit' }, 'x')),
      h('div', { class: 'chips' }, ...[0.5, 1, 1.5, 2, 3].map((v) => h('button', { class: 'chip' + (Math.abs((c.speed || 1) - v) < 1e-3 ? ' on' : ''),
        onclick: () => setSpeed(ids(), v) }, v + 'x')))));
  }
  if ((c.type === 'video' && m?.hasAudio) || c.type === 'audio') {
    parts.push(group('Âm thanh',
      slider({ label: 'Âm lượng', value: c.volume ?? 1, min: 0, max: 2, step: 0.01, scale: 100, unit: '%', ids, id: 'insp-volume', build: (v) => ({ volume: v }) }),
      slider({ label: 'Mờ dần vào', value: c.fadeIn || 0, min: 0, max: Math.min(10, c.duration / 2), step: 0.1, unit: 's', ids, id: 'insp-fadein', build: (v) => ({ fadeIn: v }) }),
      slider({ label: 'Mờ dần ra', value: c.fadeOut || 0, min: 0, max: Math.min(10, c.duration / 2), step: 0.1, unit: 's', ids, id: 'insp-fadeout', build: (v) => ({ fadeOut: v }) }),
      tt === 'music' ? h('div', { class: 'muted small' }, P().duck?.enabled ? 'Nhạc đang tự hạ khi có tiếng nói (vạch cam trên đoạn nhạc).' : 'Dùng nút "Tự hạ nhạc khi nói" để nhạc nhỏ lại lúc có giọng nói.') : null));
  }
  if (c.type === 'video' || c.type === 'image') {
    const f = c.filter || { id: 'none', intensity: 1 };
    parts.push(group('Bộ lọc màu',
      selectCtl({ label: 'Bộ lọc', value: f.id, id: 'insp-filter', options: PRESETS.filters.map((x) => [x.id, x.name]),
        onChange: (v) => patchClips(ids(), { filter: { id: v, intensity: f.intensity ?? 1 } }, 'Bộ lọc') }),
      slider({ label: 'Cường độ', value: f.intensity ?? 1, min: 0, max: 1, step: 0.01, scale: 100, unit: '%', ids, build: (v) => ({ filter: { intensity: v } }) })));
  }
  if (c.transform) parts.push(animGroup(c, c.type === 'subtitle' && subAll() ? allSubIds : ids));
  if (tt === 'video' && (c.type === 'video' || c.type === 'image')) {
    const mains = clipsOn(c.track);
    const idx = mains.findIndex((x) => x.id === c.id);
    if (idx > 0) {
      const tr = c.transition || { type: 'none', duration: 0.6 };
      parts.push(group('Chuyển cảnh vào đoạn này',
        selectCtl({ label: 'Hiệu ứng', value: tr.type, options: PRESETS.transitions.map((t) => [t.id, t.name]),
          onChange: (v) => patchClips([c.id], { transition: { type: v, duration: tr.duration || 0.6 } }, 'Chuyển cảnh') }),
        slider({ label: 'Thời lượng', value: tr.duration || 0.6, min: 0.1, max: 3, step: 0.05, unit: 's', ids: () => [c.id], build: (v) => ({ transition: { duration: v } }) })));
    }
  }
  parts.push(h('div', { class: 'row gap pad' },
    h('button', { class: 'btn', onclick: () => actions.split() }, icon('split'), 'Tách (S)'),
    h('button', { class: 'btn', onclick: () => actions.duplicate() }, icon('copy'), 'Nhân bản'),
    h('button', { class: 'btn btn-danger', onclick: () => actions.remove() }, icon('trash'), 'Xóa')));
  return h('div', {}, ...parts);
}

let subApplyAll = true;
const subAll = () => subApplyAll;
const allSubIds = () => P().clips.filter((x) => x.type === 'subtitle').map((x) => x.id);

function transformGroup(c, ids) {
  const tr = c.transform;
  return group('Vị trí & kích thước',
    slider({ label: 'Vị trí X', value: tr.x || 0, min: -1, max: 1, step: 0.005, scale: 100, unit: '%', ids, id: 'insp-x', build: (v) => ({ transform: { x: v } }) }),
    slider({ label: 'Vị trí Y', value: tr.y || 0, min: -1, max: 1, step: 0.005, scale: 100, unit: '%', ids, id: 'insp-y', build: (v) => ({ transform: { y: v } }) }),
    slider({ label: 'Kích thước', value: tr.scale ?? 1, min: 0.05, max: 4, step: 0.01, scale: 100, unit: '%', ids, id: 'insp-scale', build: (v) => ({ transform: { scale: v } }) }),
    slider({ label: 'Xoay', value: tr.rotation || 0, min: -180, max: 180, step: 1, unit: '°', ids, id: 'insp-rotation', build: (v) => ({ transform: { rotation: v } }) }),
    slider({ label: 'Độ mờ', value: tr.opacity ?? 1, min: 0, max: 1, step: 0.01, scale: 100, unit: '%', ids, id: 'insp-opacity', build: (v) => ({ transform: { opacity: v } }) }),
    h('button', { class: 'link-btn', onclick: () => patchClips(ids(), { transform: { x: 0, y: c.type === 'subtitle' ? tr.y : 0, scale: trackType(c.track) === 'overlay' ? 0.6 : 1, rotation: 0, opacity: 1 } }, 'Đặt lại') }, 'Đặt lại vị trí'));
}

function animGroup(c, ids) {
  const ai = c.animIn || { type: 'none', duration: 0.5 }, ao = c.animOut || { type: 'none', duration: 0.5 };
  const opts = PRESETS.anims.map((a) => [a.id, a.name]);
  return group('Hiệu ứng vào & ra',
    selectCtl({ label: 'Hiệu ứng vào', value: ai.type, options: opts, id: 'insp-anim-in', onChange: (v) => patchClips(ids(), { animIn: { type: v, duration: ai.duration || 0.5 } }, 'Hiệu ứng vào') }),
    slider({ label: 'Thời lượng vào', value: ai.duration || 0.5, min: 0.1, max: 3, step: 0.05, unit: 's', ids, build: (v) => ({ animIn: { duration: v } }) }),
    selectCtl({ label: 'Hiệu ứng ra', value: ao.type, options: opts, id: 'insp-anim-out', onChange: (v) => patchClips(ids(), { animOut: { type: v, duration: ao.duration || 0.5 } }, 'Hiệu ứng ra') }),
    slider({ label: 'Thời lượng ra', value: ao.duration || 0.5, min: 0.1, max: 3, step: 0.05, unit: 's', ids, build: (v) => ({ animOut: { duration: v } }) }));
}

function textGroups(c, same) {
  const st = c.style;
  const isSub = c.type === 'subtitle';
  const sids = () => (isSub && subApplyAll ? allSubIds() : same.map((x) => x.id));
  const fam = PRESETS.fonts[st.font] || PRESETS.fonts['Be Vietnam Pro'];
  const weights = [...new Set(Object.keys(fam).map((k) => parseInt(k, 10)))];
  const wname = { 400: 'Thường', 500: 'Vừa', 600: 'Hơi đậm', 700: 'Đậm', 800: 'Rất đậm', 900: 'Đậm nhất' };
  const ta = h('textarea', { class: 'f-textarea', id: 'insp-text', rows: 3, value: c.text,
    oninput: (e) => patchClipsLive([c.id], { text: nfc(e.target.value) }), onchange: () => endLive() });
  const groups = [group('Nội dung', ta,
    isSub ? field('Kiểu cho tất cả phụ đề', h('input', { type: 'checkbox', checked: subApplyAll, onchange: (e) => { subApplyAll = e.target.checked; } })) : null,
    !isSub ? h('div', { class: 'chips' }, ...PRESETS.textTemplates.map((tp) => h('button', { class: 'chip' + (c.template === tp.id ? ' on' : ''), title: 'Áp mẫu ' + tp.name,
      onclick: () => patchClips(same.map((x) => x.id), { template: tp.id, style: deepClone(tp.style) }, 'Đổi mẫu chữ') }, tp.name))) : null)];
  groups.push(group('Phông chữ',
    selectCtl({ label: 'Font', value: st.font, id: 'insp-font', options: Object.keys(PRESETS.fonts).map((f) => [f, f]),
      onChange: (v) => patchClips(sids(), { style: { font: v } }, 'Đổi font') }),
    selectCtl({ label: 'Độ đậm', value: st.weight, options: weights.map((w) => [w, wname[w] || w]),
      onChange: (v) => patchClips(sids(), { style: { weight: +v } }, 'Độ đậm') }),
    slider({ label: 'Cỡ chữ', value: st.size, min: 12, max: 260, step: 1, ids: sids, id: 'insp-size', build: (v) => ({ style: { size: v } }) }),
    field('Kiểu', h('div', { class: 'seg' },
      segBtn('N', 'Nghiêng', st.italic, () => patchClips(sids(), { style: { italic: !st.italic } }, 'Nghiêng'), 'i'),
      segBtn('AA', 'IN HOA', st.uppercase, () => patchClips(sids(), { style: { uppercase: !st.uppercase } }, 'In hoa')),
      ...[['left', 'Trái'], ['center', 'Giữa'], ['right', 'Phải']].map(([v, l]) => segBtn(l, 'Căn ' + l.toLowerCase(), st.align === v, () => patchClips(sids(), { style: { align: v } }, 'Căn lề')))))));
  groups.push(group('Màu sắc',
    field('Màu chữ', colorCtl('Màu', st.color, sids, (v) => ({ style: { color: v, gradient: null } })),
      st.gradient ? h('span', { class: 'muted small' }, 'đang dùng gradient') : null),
    field('Viền', colorCtl('Viền', st.stroke?.color, sids, (v) => ({ style: { stroke: { color: v } } }))),
    slider({ label: 'Độ dày viền', value: st.stroke?.width || 0, min: 0, max: 24, step: 0.5, ids: sids, id: 'insp-stroke', build: (v) => ({ style: { stroke: { width: v } } }) }),
    field('Nền chữ', colorCtl('Nền', st.bg?.color, sids, (v) => ({ style: { bg: { color: v } } }))),
    slider({ label: 'Độ đậm nền', value: st.bg?.opacity || 0, min: 0, max: 1, step: 0.01, scale: 100, unit: '%', ids: sids, build: (v) => ({ style: { bg: { opacity: v } } }) }),
    field('Bóng đổ', colorCtl('Bóng', st.shadow?.color, sids, (v) => ({ style: { shadow: { color: v } } }))),
    slider({ label: 'Độ đậm bóng', value: st.shadow?.opacity || 0, min: 0, max: 1, step: 0.01, scale: 100, unit: '%', ids: sids, build: (v) => ({ style: { shadow: { opacity: v } } }) }),
    slider({ label: 'Độ nhòe bóng', value: st.shadow?.blur || 0, min: 0, max: 40, step: 1, ids: sids, build: (v) => ({ style: { shadow: { blur: v } } }) })));
  return groups;
}
function segBtn(label, title, on, fn, cls = '') {
  return h('button', { class: 'seg-btn ' + cls + (on ? ' on' : ''), title, onclick: fn }, label);
}

export function focusTextEditor(c) {
  select([c.id]);
  setTimeout(() => { const ta = document.getElementById('insp-text'); if (ta) { ta.focus(); ta.select(); } }, 30);
}
