// Gọi máy chủ localhost
import { state, emit } from './store.js';

async function j(url, opts = {}) {
  const r = await fetch(url, opts);
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  if (!r.ok) throw new Error((data && data.error) || `Lỗi máy chủ (${r.status})`);
  return data;
}

export const api = {
  info: () => j('/api/info'),
  files: () => j('/api/files'),
  media: (path) => j('/api/media?path=' + encodeURIComponent(path)),
  mediaStatus: (path) => j('/api/media/status?path=' + encodeURIComponent(path)),
  assets: () => j('/api/assets'),
  projects: () => j('/api/projects'),
  project: (name) => j('/api/project?name=' + encodeURIComponent(name)),
  exports: () => j('/api/exports'),
  save: async (project, file, base, force = false) => {
    const r = await fetch('/api/project/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, file, base, force }) });
    const data = await r.json().catch(() => ({}));
    if (r.status === 409) return { conflict: true, ...data };
    if (!r.ok) throw new Error(data.error || 'Lỗi lưu');
    return data;
  },
  stat: (name) => j('/api/project/stat?name=' + encodeURIComponent(name)),
  post: (url, body) => j(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  job: (id) => j('/api/job?id=' + id),
  cancel: (id) => j('/api/job/cancel?id=' + id, { method: 'POST' }),
  openFolder: (which) => j('/api/open-folder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ which }) }),
};

export function upload(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload?name=' + encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error((data && data.error) || 'Tải lên thất bại'));
    };
    xhr.onerror = () => reject(new Error('Mất kết nối máy chủ'));
    xhr.send(file);
  });
}

export async function waitJob(id, onUpdate) {
  for (;;) {
    const st = await api.job(id);
    onUpdate && onUpdate(st);
    if (st.status !== 'running') return st;
    await new Promise((r) => setTimeout(r, 400));
  }
}

// URL phát trong trình duyệt (dùng bản proxy nếu file gốc không phát được)
export function mediaUrl(m) {
  if (!m) return '';
  if (m.asset) return '/assets/' + m.asset;
  const st = state.mediaStatus[m.path];
  if (st && st.proxy) return st.proxy;
  return '/media?path=' + encodeURIComponent(m.path);
}

const polling = new Set();
export async function trackMedia(path) {
  if (polling.has(path)) return;
  polling.add(path);
  try {
    for (let i = 0; i < 900; i++) {
      const st = await api.mediaStatus(path);
      const prev = state.mediaStatus[path];
      state.mediaStatus[path] = st;
      if (!prev || JSON.stringify(prev) !== JSON.stringify(st)) emit('media');
      if (st.ready) break;
      await new Promise((r) => setTimeout(r, 800));
    }
  } catch (e) {
    state.mediaStatus[path] = { error: String(e), ready: true };
  } finally {
    polling.delete(path);
  }
}

const imgCache = new Map();
export function cachedImage(url) {
  if (!url) return null;
  let im = imgCache.get(url);
  if (!im) {
    im = new Image();
    im.decoding = 'async';
    im.onload = () => emit('media');
    im.src = url;
    imgCache.set(url, im);
  }
  return im.complete && im.naturalWidth ? im : null;
}
