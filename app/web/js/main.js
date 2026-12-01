// Khởi động phòng dựng "Edit hết Ê-đít"
import { $, h, icon, fmtTime, isTyping, nfc } from './util.js';
import { fontFaceCSS, PRESETS } from './presets.js';
import { preloadFonts } from './textdraw.js';
import * as S from './store.js';
import { state, subscribe, P } from './store.js';
import { api, trackMedia } from './api.js';
import { initEngine, togglePlay, seek, pause, engine } from './engine.js';
import { initTimeline, setZoom, fitZoom, scrollToTime } from './timeline.js';
import { initPanels, importFiles, addPath, addAsset, findAsset, focusTextEditor, showTab, refreshFiles } from './panels.js';
import { toast, modal, exportDialog, silenceDialog, subtitleDialog, duckDialog, projectDialog, inlineTextEditor } from './dialogs.js';

document.head.append(h('style', {}, fontFaceCSS()));
await preloadFonts();

// ------------------------------------------------------------------ lưu
let saving = false;
async function save(silent = false) {
  if (!P() || saving) return;
  saving = true;
  setSaveStatus('Đang lưu...');
  try {
    P().ui = { playhead: state.playhead, zoom: state.zoom };
    const r = await api.save(P(), state.file, state.stamp ?? null);
    if (r.conflict) { saving = false; conflictBox(r.file); setSaveStatus('Chưa lưu — file đã đổi bên ngoài'); return; }
    state.file = r.file;
    state.stamp = r.stamp;
    state.dirty = false;
    state.savedAt = new Date();
    try { localStorage.setItem('edit_last_project', r.file); } catch { /* */ }
    setSaveStatus('Đã lưu ' + state.savedAt.toLocaleTimeString('vi-VN'));
    if (!silent) toast('Đã lưu dự án vào projects/' + r.file);
  } catch (e) {
    setSaveStatus('Lưu lỗi!');
    toast('Không lưu được: ' + e.message, 5000, 'error');
  } finally { saving = false; }
}
function setSaveStatus(t) { const el = $('#save-status'); if (el) el.textContent = t; }
setInterval(() => { if (state.dirty && !conflictOpen) save(true); }, 30000);

// Phát hiện file .timeline.json bị sửa từ bên ngoài (vd Claude sửa bằng prompt) -> tự tải bản mới
let conflictOpen = false;
function conflictBox(file) {
  if (conflictOpen) return;
  conflictOpen = true;
  const m = modal('File dự án vừa được sửa bên ngoài', h('div', {},
    h('p', {}, `File projects/${file} vừa được thay đổi từ nơi khác (ví dụ Claude sửa theo prompt của bạn), trong khi phòng dựng cũng có thay đổi chưa lưu.`),
    h('div', { class: 'modal-actions' },
      h('button', { class: 'btn', onclick: async () => { m.close(); await reloadFromDisk(true); } }, 'Tải bản mới (bỏ thay đổi ở đây)'),
      h('button', { class: 'btn btn-accent', onclick: async () => {
        m.close();
        const r = await api.save(P(), state.file, null, true);
        state.stamp = r.stamp; state.dirty = false; setSaveStatus('Đã ghi đè ' + new Date().toLocaleTimeString('vi-VN'));
      } }, 'Giữ bản đang mở (ghi đè)'))), { width: 560, onClose: () => { conflictOpen = false; } });
  const _c = m.close; m.close = () => { conflictOpen = false; _c(); };
}
async function reloadFromDisk(force = false) {
  const keep = { playhead: state.playhead, zoom: state.zoom };
  const r = await api.project(state.file);
  r.project.ui = { ...(r.project.ui || {}), ...keep };
  await openProject({ project: r.project, file: r.file, stamp: r.stamp });
  toast(force ? 'Đã tải bản mới từ file.' : 'Dự án vừa được cập nhật từ bên ngoài — đã tải bản mới.', 4000);
}
setInterval(async () => {
  if (!state.file || saving || conflictOpen || document.hidden) return;
  try {
    const st = await api.stat(state.file);
    if (!st.exists || st.stamp === state.stamp || state.stamp == null) return;
    if (state.dirty) conflictBox(state.file);
    else await reloadFromDisk(false);
  } catch { /* */ }
}, 3000);
window.addEventListener('beforeunload', () => {
  if (state.dirty && P()) {
    try { fetch('/api/project/save', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: P(), file: state.file, base: state.stamp ?? null }) }); } catch { /* */ }
  }
});

// ------------------------------------------------------------------ hành động dùng chung
const actions = {
  split: () => S.splitAtPlayhead(),
  remove: () => S.deleteClips([...state.selection]),
  duplicate: () => S.duplicateClips([...state.selection]),
  silence: () => silenceDialog(),
  subtitles: () => subtitleDialog(),
  duck: () => duckDialog(),
  focusText: (c) => { if (c.type === 'text' || c.type === 'subtitle') focusTextEditor(c); },
  showTransitions: () => showTab('transition'),
  exportSrt: async () => {
    const r = await fetch('/api/srt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: P() }) });
    const blob = await r.blob();
    const a = h('a', { href: URL.createObjectURL(blob), download: (P().name || 'phu-de') + '.srt' });
    document.body.append(a); a.click(); a.remove();
  },
  dropItem: async (it, t, tr) => {
    if (it.kind === 'path') await addPath(it.path, t, tr);
    else if (it.kind === 'text') S.addTextAt('text', it.template, t, 3);
    else if (it.kind === 'asset') { const a = findAsset(it.group, it.id); if (a) addAsset(a, tr && (tr.type === 'music' || tr.type === 'sfx') ? tr.type : it.group, t); }
  },
  dropFiles: (files, t, tr) => importFiles(files, t, tr),
};

// ------------------------------------------------------------------ giao diện
function buildTopbar() {
  const nameInput = h('input', { class: 'proj-name', id: 'proj-name', title: 'Tên dự án (bấm để đổi)', spellcheck: false,
    onchange: (e) => S.commit('Đổi tên', (p) => { p.name = nfc(e.target.value.trim()) || 'Dự án'; }) });
  const bar = $('#topbar');
  bar.replaceChildren(
    h('div', { class: 'brand' }, h('span', { class: 'brand-logo' }, icon('logo', 22)), h('span', { class: 'brand-name' }, 'Edit hết Ê-đít')),
    h('button', { class: 'tb-btn', title: 'Dự án mới / Mở dự án', id: 'btn-projects', onclick: () => projectDialog(openProject) }, icon('menu'), h('span', {}, 'Dự án')),
    nameInput,
    h('span', { class: 'save-status muted', id: 'save-status' }, ''),
    h('span', { class: 'tb-flex' }),
    h('button', { class: 'tb-btn', id: 'btn-undo', title: 'Hoàn tác (Ctrl+Z)', onclick: () => S.undo() }, icon('undo'), h('span', {}, 'Hoàn tác')),
    h('button', { class: 'tb-btn', id: 'btn-redo', title: 'Làm lại (Ctrl+Y)', onclick: () => S.redo() }, icon('redo'), h('span', {}, 'Làm lại')),
    h('button', { class: 'tb-btn', id: 'btn-save', title: 'Lưu dự án .timeline.json (Ctrl+S)', onclick: () => save() }, icon('save'), h('span', {}, 'Lưu')),
    h('button', { class: 'btn btn-accent', id: 'btn-export', title: 'Xuất video MP4', onclick: () => exportDialog(() => save(true)) }, icon('export'), 'Xuất video'),
  );
}

function buildPreview() {
  const seg = $('#aspect-seg');
  seg.replaceChildren(...Object.keys(PRESETS.aspects).map((k) => h('button', { class: 'seg-btn', 'data-aspect': k, title: 'Tỉ lệ ' + k,
    onclick: () => S.patchProject({ aspect: k }, 'Đổi tỉ lệ') }, k)));
  const ctrl = $('#pv-ctrl');
  const fps = () => P()?.fps || 30;
  ctrl.replaceChildren(
    h('span', { class: 'pv-time', id: 'pv-time' }, '00:00.0'),
    h('span', { class: 'tb-flex' }),
    h('button', { class: 'icon-btn', title: 'Về đầu (Home)', onclick: () => seek(0) }, icon('start')),
    h('button', { class: 'icon-btn', title: 'Lùi 1 khung (←)', onclick: () => seek(state.playhead - 1 / fps()) }, icon('back')),
    h('button', { class: 'play-btn-big', id: 'btn-play', title: 'Phát / Dừng (phím cách)', onclick: () => togglePlay() }, icon('play', 22)),
    h('button', { class: 'icon-btn', title: 'Tới 1 khung (→)', onclick: () => seek(state.playhead + 1 / fps()) }, icon('fwd')),
    h('button', { class: 'icon-btn', title: 'Về cuối (End)', onclick: () => seek(S.timelineEnd()) }, icon('end')),
    h('span', { class: 'tb-flex' }),
    h('span', { class: 'pv-total muted', id: 'pv-total' }, '00:00.0'),
  );
}

function refreshChrome(kind) {
  const p = P();
  if (!p) return;
  if (kind !== 'tick') {
    const ni = $('#proj-name');
    if (ni && document.activeElement !== ni) ni.value = p.name || '';
    document.title = `${p.name || 'Dự án'} — Edit hết Ê-đít`;
    for (const b of $('#aspect-seg').children) b.classList.toggle('on', b.dataset.aspect === p.aspect);
    $('#btn-undo').disabled = !S.canUndo();
    $('#btn-redo').disabled = !S.canRedo();
    $('#pv-total').textContent = fmtTime(S.timelineEnd());
    if (state.dirty) setSaveStatus('Chưa lưu thay đổi');
  }
  $('#pv-time').textContent = fmtTime(state.playhead);
  $('#btn-play').replaceChildren(icon(state.playing ? 'pause' : 'play', 22));
}

function setupResizer() {
  const rz = $('#tl-resizer');
  rz.addEventListener('pointerdown', (e) => {
    const app = $('#app');
    const startY = e.clientY;
    const start = $('#timeline').getBoundingClientRect().height || 330;
    const mv = (ev) => {
      const v = Math.max(170, Math.min(window.innerHeight - 260, start - (ev.clientY - startY)));
      app.style.setProperty('--tl-h', v + 'px');
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  });
}

function setupKeys() {
  window.addEventListener('keydown', (e) => {
    const k = e.key;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (k === 's' || k === 'S')) { e.preventDefault(); save(); return; }
    if (isTyping(e)) return;
    if (k === ' ') { e.preventDefault(); togglePlay(); }
    else if (mod && (k === 'z' || k === 'Z') && !e.shiftKey) { e.preventDefault(); S.undo(); }
    else if (mod && (k === 'y' || k === 'Y' || ((k === 'z' || k === 'Z') && e.shiftKey))) { e.preventDefault(); S.redo(); }
    else if (mod && (k === 'd' || k === 'D')) { e.preventDefault(); actions.duplicate(); }
    else if (!mod && (k === 's' || k === 'S')) { e.preventDefault(); actions.split(); }
    else if (k === 'Delete' || k === 'Backspace') { if (state.selection.size) { e.preventDefault(); actions.remove(); } }
    else if (k === 'ArrowLeft') { e.preventDefault(); seek(state.playhead - (e.shiftKey ? 1 : 1 / (P().fps || 30))); scrollToTime(state.playhead); }
    else if (k === 'ArrowRight') { e.preventDefault(); seek(state.playhead + (e.shiftKey ? 1 : 1 / (P().fps || 30))); scrollToTime(state.playhead); }
    else if (k === 'Home') { seek(0); scrollToTime(0); }
    else if (k === 'End') { seek(S.timelineEnd()); scrollToTime(state.playhead); }
    else if (k === '+' || k === '=') setZoom(state.zoom * 1.3);
    else if (k === '-' || k === '_') setZoom(state.zoom / 1.3);
    else if (k === 'Escape') S.select([]);
  });
}

// ------------------------------------------------------------------ mở dự án
async function openProject({ project, file, stamp = null }) {
  pause();
  if (!project.tracks) project = S.newProject(project.name || 'Dự án', project.aspect || '9:16');
  S.setProject(project, file);
  state.stamp = stamp;
  for (const m of Object.values(project.media || {})) trackMedia(m.path);
  setZoom(state.zoom);
  if (file) { try { localStorage.setItem('edit_last_project', file); } catch { /* */ } }
  state.savedAt = null;
  setSaveStatus(file ? 'Đã mở ' + file : 'Dự án mới (chưa lưu)');
}

async function boot() {
  buildTopbar();
  buildPreview();
  initEngine($('#pv-canvas'));
  engine.onDblText = (c) => inlineTextEditor(c);
  initTimeline($('#timeline'), actions);
  initPanels($('#lib-tabs'), $('#lib-panel'), $('#inspector'), actions);
  setupResizer();
  setupKeys();
  subscribe(refreshChrome);
  const q = new URLSearchParams(location.search);
  let opened = false;
  try {
    if (q.get('project')) {
      const r = await api.project(q.get('project'));
      await openProject({ project: r.project, file: r.file, stamp: r.stamp });
      opened = true;
    }
  } catch (e) { toast('Không mở được dự án: ' + e.message, 5000, 'error'); }
  if (!opened && q.get('video')) {
    const vp = q.get('video');
    const base = vp.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
    const info = await api.media(vp).catch(() => null);
    const aspect = info && info.width && info.height ? (info.width > info.height * 1.2 ? '16:9' : info.height > info.width * 1.2 ? '9:16' : '1:1') : '9:16';
    await openProject({ project: S.newProject(base, aspect), file: null });
    if (info) {
      await addPath(vp, 0);
      S.select([]);
      fitZoom();
      toast('Đã nạp sẵn video ' + info.name, 3500);
      await save(true);
    } else toast('Không tìm thấy video: ' + vp, 5000, 'error');
    opened = true;
    history.replaceState(null, '', location.pathname + (state.file ? '?project=' + encodeURIComponent(state.file) : ''));
  }
  if (!opened) {
    let last = null;
    try { last = localStorage.getItem('edit_last_project'); } catch { /* */ }
    const list = (await api.projects().catch(() => ({ projects: [] }))).projects;
    const pick = list.find((x) => x.file === last) || list[0];
    if (pick) {
      const r = await api.project(pick.file);
      await openProject({ project: r.project, file: r.file, stamp: r.stamp });
    } else await openProject({ project: S.newProject('Dự án đầu tiên', '9:16'), file: null });
  }
  refreshChrome('project');
  if (S.timelineEnd() > 0) fitZoom();
  api.info().then((i) => { window.__info = i; if (!i.whisper) toast('Chưa cài Whisper — nút "Tạo phụ đề" sẽ báo lỗi. Hãy chạy lại file start để tự cài.', 7000, 'warn'); }).catch(() => {});
}

window.app = { S, state, actions, save, openProject, seek, togglePlay, engine, refreshFiles };
boot();
