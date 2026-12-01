// Trạng thái dự án, lịch sử Hoàn tác/Làm lại và các thao tác chỉnh sửa timeline
import { uid, deepClone, EPS, nfc } from './util.js';
import { PRESETS, TRACK_NAMES, TRACK_ORDER } from './presets.js';

const listeners = new Set();
export const state = {
  project: null,
  file: null, // tên file .timeline.json
  selection: new Set(),
  junction: null, // id clip nhận chuyển cảnh (khi chọn mối nối)
  playhead: 0,
  playing: false,
  dirty: false,
  savedAt: null,
  snap: true,
  zoom: 60, // px / giây
  mediaStatus: {}, // path -> trạng thái thumbs/wave/proxy
};
const undoStack = [];
const redoStack = [];

export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function emit(kind = 'project') { for (const fn of listeners) fn(kind); }

// ------------------------------------------------------------------ dự án
export function defaultTrack(type, idx = 1) {
  return { id: uid('t'), type, name: TRACK_NAMES[type] + (idx > 1 ? ' ' + idx : ''), muted: false, hidden: false };
}

export function newProject(name = 'Dự án mới', aspect = '9:16') {
  const now = new Date().toISOString().slice(0, 19);
  return {
    app: 'Edit hết Ê-đít', version: 1, name, aspect, fps: 30,
    background: { type: 'color', color: '#000000' },
    media: {}, tracks: TRACK_ORDER.map((t) => defaultTrack(t)), clips: [],
    duck: { enabled: false, level: 0.25, attack: 0.25, release: 0.45, regions: [] },
    ui: { playhead: 0, zoom: 60 }, createdAt: now, updatedAt: now,
  };
}

export function setProject(p, file = null, keepHistory = false) {
  state.project = p;
  state.file = file;
  state.selection.clear();
  state.junction = null;
  state.playhead = p.ui?.playhead || 0;
  state.zoom = p.ui?.zoom || 60;
  if (!keepHistory) { undoStack.length = 0; redoStack.length = 0; }
  state.dirty = false;
  emit('load');
}

export const P = () => state.project;
export const clipEnd = (c) => c.start + c.duration;
export const trackById = (id) => P().tracks.find((t) => t.id === id);
export const trackType = (id) => trackById(id)?.type;
export const tracksOf = (type) => P().tracks.filter((t) => t.type === type);
export const mainTrack = () => tracksOf('video')[0];
export const clipsOn = (tid) => P().clips.filter((c) => c.track === tid).sort((a, b) => a.start - b.start);
export const clipById = (id) => P().clips.find((c) => c.id === id);
export const mediaOf = (c) => (c && c.media ? P().media[c.media] : null);
export const timelineEnd = () => P().clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
export const isVisual = (c) => ['video', 'image', 'text', 'subtitle'].includes(c.type);
export const hasAudio = (c) => (c.type === 'video' && mediaOf(c)?.hasAudio) || c.type === 'audio';

export function maxSourceFor(c) {
  const m = mediaOf(c);
  if (!m || m.type === 'image' || c.type === 'text' || c.type === 'subtitle') return Infinity;
  return m.duration || Infinity;
}

export function packMain() {
  const mt = mainTrack();
  if (!mt) return;
  let t = 0;
  for (const c of clipsOn(mt.id)) { c.start = Math.round(t * 1e6) / 1e6; t += c.duration; }
}

export function pickTrack(type, start, duration, preferId = null, ignoreIds = new Set()) {
  let cands = tracksOf(type);
  if (preferId) cands = cands.sort((a, b) => (a.id === preferId ? -1 : b.id === preferId ? 1 : 0));
  for (const t of cands) {
    if (type === 'video') return t.id;
    const ok = clipsOn(t.id).every((c) => ignoreIds.has(c.id) || clipEnd(c) <= start + EPS || c.start >= start + duration - EPS);
    if (ok) return t.id;
  }
  const nt = defaultTrack(type, cands.length + 1);
  const tracks = P().tracks;
  let idx = -1;
  tracks.forEach((t, i) => { if (t.type === type) idx = i; });
  tracks.splice(idx + 1, 0, nt);
  return nt.id;
}

export function cleanupTracks() {
  // bỏ track phụ rỗng (giữ lại track đầu tiên của mỗi loại)
  const p = P();
  const seen = new Set();
  p.tracks = p.tracks.filter((t) => {
    const first = !seen.has(t.type);
    seen.add(t.type);
    return first || p.clips.some((c) => c.track === t.id);
  });
}

// ------------------------------------------------------------------ lịch sử
let pendingSnapshot = null;
export function commit(label, fn) {
  const before = JSON.stringify(P());
  const res = fn(P());
  packMain();
  const after = JSON.stringify(P());
  if (before !== after) {
    undoStack.push(before);
    if (undoStack.length > 150) undoStack.shift();
    redoStack.length = 0;
    state.dirty = true;
    pruneSelection();
    emit('project');
  }
  return res;
}

// cho thao tác kéo/nhập liệu liên tục: begin -> nhiều lần live() -> end()
export function beginLive() { if (!pendingSnapshot) pendingSnapshot = JSON.stringify(P()); }
export function live() { emit('live'); }
export function endLive() {
  if (!pendingSnapshot) return;
  packMain();
  const after = JSON.stringify(P());
  if (after !== pendingSnapshot) {
    undoStack.push(pendingSnapshot);
    redoStack.length = 0;
    state.dirty = true;
  }
  pendingSnapshot = null;
  pruneSelection();
  emit('project');
}

export function canUndo() { return undoStack.length > 0; }
export function canRedo() { return redoStack.length > 0; }
export function undo() {
  if (!undoStack.length) return;
  redoStack.push(JSON.stringify(P()));
  state.project = JSON.parse(undoStack.pop());
  state.dirty = true;
  pruneSelection();
  emit('project');
}
export function redo() {
  if (!redoStack.length) return;
  undoStack.push(JSON.stringify(P()));
  state.project = JSON.parse(redoStack.pop());
  state.dirty = true;
  pruneSelection();
  emit('project');
}
export function replaceProject(label, np) {
  undoStack.push(JSON.stringify(P()));
  redoStack.length = 0;
  np.ui = P().ui;
  state.project = np;
  state.dirty = true;
  pruneSelection();
  emit('project');
}

function pruneSelection() {
  for (const id of [...state.selection]) if (!clipById(id)) state.selection.delete(id);
  if (state.junction && !clipById(state.junction)) state.junction = null;
}

export function select(ids, additive = false) {
  if (!additive) state.selection.clear();
  for (const id of ids) {
    if (additive && state.selection.has(id)) state.selection.delete(id);
    else state.selection.add(id);
  }
  state.junction = null;
  emit('selection');
}
export function selectJunction(clipId) {
  state.selection.clear();
  state.junction = clipId;
  emit('selection');
}
export const selectedClips = () => [...state.selection].map(clipById).filter(Boolean);

export function setPlayhead(t, src = 'user') {
  state.playhead = Math.max(0, t);
  if (P()) P().ui.playhead = state.playhead;
  emit(src === 'play' ? 'tick' : 'playhead');
}

// ------------------------------------------------------------------ tạo clip
export function defaultTransform(kind, ttype) {
  const t = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
  if (ttype === 'overlay') t.scale = 0.6;
  if (kind === 'subtitle') t.y = { '9:16': 0.3, '16:9': 0.37, '1:1': 0.36 }[P().aspect] ?? 0.33;
  return t;
}

export function makeMediaClip(mid, ttype, start, opts = {}) {
  const m = P().media[mid];
  const kind = m.type;
  const srcIn = opts.in || 0;
  const dur = opts.duration || (kind === 'image' ? 5 : Math.max(0.1, (m.duration || 1) - srcIn));
  const c = { id: uid('c'), type: kind, media: mid, start, duration: dur, name: m.name };
  if (kind === 'video' || kind === 'audio') Object.assign(c, { in: srcIn, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 });
  if (kind === 'video' || kind === 'image') {
    c.transform = defaultTransform(kind, ttype);
    c.animIn = { type: 'none', duration: 0.5 };
    c.animOut = { type: 'none', duration: 0.5 };
    c.filter = { id: 'none', intensity: 1 };
    c.transition = { type: 'none', duration: 0.5 };
  }
  return c;
}

export function registerMedia(info) {
  const p = P();
  for (const [mid, m] of Object.entries(p.media)) {
    if (m.path === info.path) { Object.assign(m, slimInfo(info)); return mid; }
  }
  const mid = uid('m');
  p.media[mid] = { id: mid, ...slimInfo(info) };
  return mid;
}
function slimInfo(i) {
  return {
    path: i.path, name: i.name, type: i.type, duration: i.duration || 0, width: i.width || 0, height: i.height || 0,
    fps: i.fps || 30, hasAudio: !!i.hasAudio, size: i.size || 0, asset: i.asset || undefined,
  };
}

// chèn vào track chính tại vị trí gần kim phát (sau đoạn đang chứa kim phát)
export function insertMainAt(c, t) {
  const mt = mainTrack();
  const clips = clipsOn(mt.id);
  let at = clips.length ? clipEnd(clips[clips.length - 1]) : 0;
  for (const x of clips) {
    if (t <= x.start + EPS) { at = x.start; break; }
    if (t < clipEnd(x)) { at = t - x.start < x.duration / 2 ? x.start : clipEnd(x); break; }
  }
  c.track = mt.id;
  c.start = at - 0.0005;
  P().clips.push(c);
}

export function addMediaToTimeline(mid, ttype, t) {
  return commit('Thêm media', () => {
    const m = P().media[mid];
    const tt = ttype || (m.type === 'audio' ? 'music' : 'video');
    const c = makeMediaClip(mid, tt, t);
    if (tt === 'music') {
      // nhạc nền: cắt vừa hết video chính và mờ dần ở cuối
      const mt = mainTrack();
      const mains = mt ? clipsOn(mt.id) : [];
      const mainEnd = mains.length ? clipEnd(mains[mains.length - 1]) : 0;
      if (mainEnd > t + 1 && c.duration > mainEnd - t) {
        c.duration = mainEnd - t;
        c.fadeOut = Math.min(2, c.duration / 4);
      }
    }
    if (tt === 'video') insertMainAt(c, t);
    else {
      c.track = pickTrack(tt, t, c.duration);
      P().clips.push(c);
    }
    state.selection.clear();
    state.selection.add(c.id);
    return c;
  });
}

export function makeTextClip(kind, templateId, start, duration = 3, text = null) {
  const tpl = PRESETS.textTemplates.find((x) => x.id === templateId);
  const style = deepClone(kind === 'subtitle' ? PRESETS.subtitleStyle : (tpl || PRESETS.textTemplates[0]).style);
  return {
    id: uid('c'), type: kind, start, duration, text: nfc(text ?? (tpl ? tpl.text : 'Nhập phụ đề')), style,
    template: templateId || null, transform: defaultTransform(kind, kind),
    animIn: { type: 'none', duration: 0.5 }, animOut: { type: 'none', duration: 0.5 },
  };
}

export function addTextAt(kind, templateId, t, duration = 3, text = null) {
  return commit('Thêm chữ', () => {
    const c = makeTextClip(kind, templateId, t, duration, text);
    if (kind === 'text' && templateId) c.animIn = { type: 'fade', duration: 0.4 };
    c.track = pickTrack(kind, t, duration);
    P().clips.push(c);
    state.selection.clear();
    state.selection.add(c.id);
    return c;
  });
}

// ------------------------------------------------------------------ thao tác
export function splitClipAt(c, t) {
  if (!(c.start + 0.02 < t && t < clipEnd(c) - 0.02)) return null;
  const left = t - c.start;
  const nc = deepClone(c);
  nc.id = uid('c');
  nc.start = t;
  nc.duration = c.duration - left;
  if ('in' in nc) nc.in = c.in + left * (c.speed || 1);
  if (nc.transition) nc.transition = { type: 'none', duration: 0.5 };
  if (nc.animIn) nc.animIn = { type: 'none', duration: nc.animIn.duration || 0.5 };
  if (c.animOut) c.animOut = { type: 'none', duration: c.animOut.duration || 0.5 };
  if ('fadeIn' in nc) { nc.fadeIn = 0; c.fadeOut = 0; }
  c.duration = left;
  P().clips.push(nc);
  return nc;
}

export function splitAtPlayhead() {
  const t = state.playhead;
  return commit('Tách', () => {
    let targets = selectedClips().filter((c) => c.start < t && clipEnd(c) > t);
    if (!targets.length) {
      const locked = new Set(P().tracks.filter((x) => x.hidden).map((x) => x.id));
      targets = P().clips.filter((c) => c.start < t && clipEnd(c) > t && !locked.has(c.track));
      // không chọn gì: tách mọi đoạn trên track chính + các đoạn đang được chọn
      const mt = mainTrack().id;
      targets = targets.filter((c) => c.track === mt);
      if (!targets.length) targets = P().clips.filter((c) => c.start < t && clipEnd(c) > t);
    }
    const created = [];
    for (const c of targets) {
      const nc = splitClipAt(c, t);
      if (nc) created.push(nc);
    }
    if (created.length) { state.selection.clear(); created.forEach((c) => state.selection.add(c.id)); }
    return created.length;
  });
}

export function deleteClips(ids, ripple = true) {
  return commit('Xóa', () => {
    const p = P();
    const dels = ids.map(clipById).filter(Boolean).sort((a, b) => b.start - a.start);
    for (const d of dels) {
      p.clips = p.clips.filter((c) => c.id !== d.id);
      const tt = trackType(d.track);
      if (ripple && tt !== 'video' && tt !== 'subtitle') {
        for (const c of p.clips) {
          if (c.track === d.track && c.start >= clipEnd(d) - EPS) c.start = Math.max(0, c.start - d.duration);
        }
      }
    }
    state.selection.clear();
    cleanupTracks();
  });
}

export function duplicateClips(ids) {
  return commit('Nhân bản', () => {
    const created = [];
    for (const c of ids.map(clipById).filter(Boolean)) {
      const nc = deepClone(c);
      nc.id = uid('c');
      const tt = trackType(c.track);
      if (tt === 'video') {
        nc.start = clipEnd(c) - 0.0005; // ngay sau bản gốc
        if (nc.transition) nc.transition = { type: 'none', duration: 0.5 };
        nc.track = c.track;
      } else {
        nc.start = clipEnd(c);
        nc.track = pickTrack(tt, nc.start, nc.duration, c.track);
      }
      P().clips.push(nc);
      created.push(nc);
    }
    state.selection.clear();
    created.forEach((c) => state.selection.add(c.id));
    return created;
  });
}

export function setSpeed(ids, speed) {
  return commit('Đổi tốc độ', () => {
    for (const c of ids.map(clipById).filter(Boolean)) {
      if (!('speed' in c)) continue;
      const srcLen = c.duration * (c.speed || 1);
      const maxSrc = maxSourceFor(c) - c.in;
      c.speed = speed;
      c.duration = Math.max(0.05, Math.min(srcLen, maxSrc) / speed);
    }
  });
}

function merge(target, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') merge(target[k], v);
    else target[k] = v;
  }
}
export function patchClips(ids, patch, label = 'Sửa thuộc tính') {
  return commit(label, () => {
    for (const c of ids.map(clipById).filter(Boolean)) merge(c, deepClone(patch));
  });
}
export function patchClipsLive(ids, patch) {
  beginLive();
  for (const c of ids.map(clipById).filter(Boolean)) merge(c, deepClone(patch));
  live();
}
export function patchProject(patch, label = 'Sửa dự án') {
  return commit(label, (p) => merge(p, deepClone(patch)));
}
