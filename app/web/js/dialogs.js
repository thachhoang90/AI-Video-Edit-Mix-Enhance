// Hộp thoại: thông báo, xuất video, tự động (cắt lặng / phụ đề / hạ nhạc), mở dự án
import { h, icon, fmtTime, fmtDur, clamp, nfc } from './util.js';
import { state, P, clipEnd, timelineEnd, replaceProject, setProject, newProject, patchClips, mainTrack, clipsOn } from './store.js';
import { api, waitJob } from './api.js';
import { renderTextPNG } from './textdraw.js';
import { PRESETS } from './presets.js';
import { pause, engine } from './engine.js';

// ------------------------------------------------------------------ thông báo nhỏ
let toastRoot = null;
export function toast(msg, ms = 2600, kind = '') {
  if (!toastRoot) { toastRoot = h('div', { class: 'toasts' }); document.body.append(toastRoot); }
  const el = h('div', { class: 'toast ' + kind }, msg);
  toastRoot.append(el);
  const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 250); };
  if (ms > 0) setTimeout(close, ms);
  return { set: (m) => { el.textContent = m; }, close };
}

// ------------------------------------------------------------------ khung modal
export function modal(title, body, { width = 520, onClose, closable = true } = {}) {
  const bg = h('div', { class: 'modal-bg' });
  const close = () => { bg.remove(); onClose && onClose(); };
  const box = h('div', { class: 'modal', style: { width: width + 'px' } },
    h('div', { class: 'modal-head' }, h('b', {}, title), closable ? h('button', { class: 'icon-btn', title: 'Đóng', onclick: close }, icon('close')) : null),
    h('div', { class: 'modal-body' }, body));
  bg.append(box);
  bg.addEventListener('pointerdown', (e) => { if (e.target === bg && closable) close(); });
  document.body.append(bg);
  return { close, box, bg };
}

function progressView() {
  const bar = h('div', { class: 'pbar-fill' });
  const pct = h('b', { class: 'p-pct' }, '0%');
  const msg = h('div', { class: 'p-msg' }, 'Đang bắt đầu...');
  const eta = h('div', { class: 'muted small' }, '');
  const el = h('div', { class: 'pview' }, h('div', { class: 'p-top' }, msg, pct), h('div', { class: 'pbar' }, bar), eta);
  return {
    el,
    update(st) {
      const p = clamp(st.progress || 0, 0, 1);
      bar.style.width = (p * 100).toFixed(1) + '%';
      pct.textContent = Math.round(p * 100) + '%';
      msg.textContent = st.message || '';
      if (st.elapsed && p > 0.03 && p < 1) {
        const left = st.elapsed * (1 - p) / p;
        eta.textContent = `Đã chạy ${fmtDur(st.elapsed)} · còn khoảng ${fmtDur(left)}`;
      } else eta.textContent = st.elapsed ? `Đã chạy ${fmtDur(st.elapsed)}` : '';
    },
  };
}

// chạy một tác vụ phía máy chủ với hộp tiến độ
export async function runJob(title, url, body) {
  pause();
  const pv = progressView();
  let jobId = null;
  const cancelBtn = h('button', { class: 'btn', onclick: () => { if (jobId) api.cancel(jobId); } }, 'Hủy');
  const m = modal(title, h('div', {}, pv.el, h('div', { class: 'modal-actions' }, cancelBtn)), { closable: false, width: 480 });
  try {
    const job = await api.post(url, body);
    jobId = job.id;
    const st = await waitJob(job.id, (s) => pv.update(s));
    m.close();
    if (st.status === 'done') return st.result;
    if (st.status === 'cancelled') { toast('Đã hủy.'); return null; }
    throw new Error(st.error || 'Lỗi không rõ');
  } catch (e) {
    m.close();
    errorBox(title, e.message);
    return null;
  }
}

export function errorBox(title, msg) {
  modal(title + ' — lỗi', h('div', {}, h('pre', { class: 'err' }, msg),
    h('div', { class: 'muted small' }, 'Nếu lỗi liên quan Whisper: chạy lại file start để tự cài, hoặc kiểm tra kết nối mạng ở lần tải mô hình đầu tiên.')), { width: 620 });
}

function numField(label, value, min, max, step, unit) {
  const inp = h('input', { type: 'number', class: 'f-num wide', value, min, max, step });
  return { el: h('div', { class: 'f-row' }, h('label', {}, label), h('div', { class: 'f-ctrl' }, inp, h('span', { class: 'f-unit' }, unit || ''))), get: () => clamp(+inp.value, min, max) };
}
function modelSelect(def = 'small') {
  const sel = h('select', { class: 'f-select', id: 'sel-model' },
    h('option', { value: 'tiny' }, 'tiny — rất nhanh, kém chính xác'),
    h('option', { value: 'base' }, 'base — nhanh'),
    h('option', { value: 'small', selected: def === 'small' }, 'small — cân bằng (mặc định)'),
    h('option', { value: 'medium' }, 'medium — chính xác hơn, chậm'),
    h('option', { value: 'large-v3-turbo' }, 'large-v3-turbo — tốt nhất cho tiếng Việt, cần máy mạnh'));
  return { el: h('div', { class: 'f-row' }, h('label', {}, 'Mô hình Whisper'), h('div', { class: 'f-ctrl' }, sel)), get: () => sel.value };
}

// ------------------------------------------------------------------ Cắt khoảng lặng
export function silenceDialog() {
  if (!clipsOn(mainTrack().id).length) { toast('Track Video chính đang trống.'); return; }
  const thr = numField('Ngưỡng im lặng', -35, -60, -15, 1, 'dB');
  const minS = numField('Khoảng lặng tối thiểu', 0.5, 0.2, 3, 0.05, 'giây');
  const pad = numField('Chừa lại ở mép', 0.12, 0, 0.5, 0.01, 'giây');
  const fill = h('input', { type: 'checkbox', id: 'chk-fillers' });
  const model = modelSelect();
  const m = modal('Cắt khoảng lặng', h('div', {},
    h('p', { class: 'muted' }, 'Tự tìm và bỏ các đoạn im lặng trên track Video chính, các đoạn còn lại tự dồn sát nhau. Chữ, phụ đề và hiệu ứng âm thanh dịch theo.'),
    thr.el, minS.el, pad.el,
    h('label', { class: 'check' }, fill, ' Bỏ cả tiếng "ừm", "ờ" (dùng Whisper nhận dạng, chậm hơn)'),
    model.el,
    h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => m.close() }, 'Hủy'),
      h('button', { class: 'btn btn-accent', id: 'btn-run-silence', onclick: async () => {
        m.close();
        const res = await runJob('Cắt khoảng lặng', '/api/auto/silence', { project: P(), options: { noiseDb: thr.get(), minSilence: minS.get(), padding: pad.get(), fillers: fill.checked, model: model.get() } });
        if (res) {
          replaceProject('Cắt khoảng lặng', res.project);
          const s = res.stats;
          toast(s.ranges ? `Đã bỏ ${s.ranges} khoảng lặng (${s.seconds}s)${s.fillers ? `, gồm ${s.fillers} tiếng ừm/ờ` : ''}. Bấm Hoàn tác nếu muốn khôi phục.` : 'Không tìm thấy khoảng lặng nào.', 5000);
        }
      } }, icon('scissors'), 'Cắt ngay'))), { width: 520 });
}

// ------------------------------------------------------------------ Tạo phụ đề
export function subtitleDialog() {
  const model = modelSelect();
  const lang = h('select', { class: 'f-select' }, h('option', { value: 'vi' }, 'Tiếng Việt'), h('option', { value: 'en' }, 'Tiếng Anh'));
  const repl = h('input', { type: 'checkbox', checked: true });
  const m = modal('Tạo phụ đề tự động', h('div', {},
    h('p', { class: 'muted' }, 'Whisper chạy ngay trên máy bạn, nghe tiếng của track Video chính và Lớp phủ, chép lời thành phụ đề — mỗi câu một đoạn trên track Phụ đề. Lần đầu dùng sẽ tải mô hình (small ~ 480 MB).'),
    model.el,
    h('div', { class: 'f-row' }, h('label', {}, 'Ngôn ngữ'), h('div', { class: 'f-ctrl' }, lang)),
    h('label', { class: 'check' }, repl, ' Thay thế phụ đề cũ'),
    h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => m.close() }, 'Hủy'),
      h('button', { class: 'btn btn-accent', id: 'btn-run-subs', onclick: async () => {
        m.close();
        const existing = P().clips.find((c) => c.type === 'subtitle');
        const res = await runJob('Tạo phụ đề', '/api/auto/subtitles', { project: P(), options: { model: model.get(), language: lang.value, replace: repl.checked, style: existing ? existing.style : null } });
        if (res) {
          replaceProject('Tạo phụ đề', res.project);
          toast(`Đã tạo ${res.stats.count} câu phụ đề. Sửa chữ trực tiếp trong tab Phụ đề.`, 5000);
          document.getElementById('tab-subtitle')?.click();
        }
      } }, icon('wand'), 'Tạo phụ đề'))), { width: 540 });
}

// ------------------------------------------------------------------ Tự hạ nhạc khi nói
export function duckDialog() {
  const hasMusic = P().clips.some((c) => P().tracks.find((t) => t.id === c.track)?.type === 'music');
  const lvl = numField('Mức nhạc khi có tiếng nói', Math.round((P().duck?.level ?? 0.25) * 100), 5, 90, 1, '%');
  const m = modal('Tự hạ nhạc khi nói', h('div', {},
    h('p', { class: 'muted' }, 'Tìm các đoạn có giọng nói trên track Video chính/Lớp phủ, rồi tự giảm âm lượng track Nhạc ở những đoạn đó (lên xuống mượt). Xem trước và bản xuất đều áp dụng.'),
    !hasMusic ? h('p', { class: 'warn' }, 'Chưa có nhạc trên track Nhạc — vẫn phân tích được, nhạc thêm sau sẽ tự hạ theo.') : null,
    lvl.el,
    h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => m.close() }, 'Hủy'),
      h('button', { class: 'btn btn-accent', id: 'btn-run-duck', onclick: async () => {
        m.close();
        const res = await runJob('Tự hạ nhạc khi nói', '/api/auto/duck', { project: P(), options: { level: lvl.get() / 100 } });
        if (res) {
          replaceProject('Tự hạ nhạc', res.project);
          toast(`Đã nhận ra ${res.stats.regions} đoạn có tiếng nói (${res.stats.speech}s). Nhạc sẽ nhỏ lại ${100 - lvl.get()}% ở các đoạn này.`, 5000);
        }
      } }, icon('duck'), 'Áp dụng'))), { width: 520 });
}

// ------------------------------------------------------------------ Xuất video
export function exportDialog(onSaved) {
  pause();
  const p = P();
  const end = timelineEnd();
  if (end <= 0) { toast('Timeline đang trống.'); return; }
  let res = '1080p';
  const resBtns = h('div', { class: 'seg big' }, ...[['720p', 'HD 720p'], ['1080p', 'Full HD 1080p'], ['4k', '4K']].map(([v, l]) =>
    h('button', { class: 'seg-btn' + (v === res ? ' on' : ''), 'data-res': v, onclick: (e) => {
      res = v; for (const b of resBtns.children) b.classList.toggle('on', b.dataset.res === v); updInfo();
    } }, l)));
  const fps = h('select', { class: 'f-select' }, ...[24, 25, 30, 60].map((v) => h('option', { value: v, selected: v === (p.fps || 30) }, v + ' fps')));
  const quality = h('select', { class: 'f-select' }, h('option', { value: 'fast' }, 'Nhanh (file nhẹ)'), h('option', { value: 'standard', selected: true }, 'Tiêu chuẩn'), h('option', { value: 'high' }, 'Cao (file nặng)'));
  const name = h('input', { class: 'f-input', value: p.name || 'video' });
  const rAll = h('input', { type: 'radio', name: 'rng', checked: true });
  const rPart = h('input', { type: 'radio', name: 'rng', id: 'rng-part' });
  const from = h('input', { type: 'number', class: 'f-num', value: 0, min: 0, step: 0.1, id: 'rng-from', oninput: () => { rPart.checked = true; updInfo(); } });
  const to = h('input', { type: 'number', class: 'f-num', value: Math.round(Math.min(end, 20) * 10) / 10, min: 0, step: 0.1, id: 'rng-to', oninput: () => { rPart.checked = true; updInfo(); } });
  const info = h('div', { class: 'muted small' });
  function dims() {
    const [bw, bh] = PRESETS.aspects[p.aspect].base;
    const short = PRESETS.resolutions[res];
    const k = short / Math.min(bw, bh);
    return [Math.round(bw * k / 2) * 2, Math.round(bh * k / 2) * 2];
  }
  function updInfo() {
    const [w, hh] = dims();
    const dur = rPart.checked ? Math.max(0, Math.min(end, +to.value) - +from.value) : end;
    info.textContent = `Kích thước ${w}×${hh} · tỉ lệ ${p.aspect} · thời lượng ${fmtDur(dur)} · MP4 (H.264 + AAC)`;
  }
  updInfo();
  const pv = progressView();
  const result = h('div', { class: 'export-result' });
  const form = h('div', {},
    h('div', { class: 'f-row' }, h('label', {}, 'Tên file'), h('div', { class: 'f-ctrl' }, name)),
    h('div', { class: 'f-row' }, h('label', {}, 'Độ phân giải'), h('div', { class: 'f-ctrl' }, resBtns)),
    h('div', { class: 'f-row' }, h('label', {}, 'Khung hình/giây'), h('div', { class: 'f-ctrl' }, fps)),
    h('div', { class: 'f-row' }, h('label', {}, 'Chất lượng'), h('div', { class: 'f-ctrl' }, quality)),
    h('div', { class: 'f-row' }, h('label', {}, 'Phạm vi'), h('div', { class: 'f-ctrl col' },
      h('label', { class: 'check' }, rAll, ` Toàn bộ (${fmtTime(end)})`),
      h('label', { class: 'check' }, rPart, ' Một đoạn từ ', from, ' đến ', to, ' giây'))),
    info);
  let jobId = null;
  const btnGo = h('button', { class: 'btn btn-accent', id: 'btn-do-export' }, icon('export'), 'Xuất MP4');
  const btnCancel = h('button', { class: 'btn', onclick: () => (jobId ? api.cancel(jobId) : m.close()) }, 'Hủy');
  const actions = h('div', { class: 'modal-actions' }, btnCancel, btnGo);
  const m = modal('Xuất video', h('div', {}, form, pv.el, result, actions), { width: 560 });
  pv.el.style.display = 'none';
  btnGo.onclick = async () => {
    const [W, H] = dims();
    const range = rPart.checked ? [Math.max(0, +from.value), Math.min(end, +to.value)] : null;
    if (range && range[1] - range[0] < 0.2) { toast('Khoảng xuất quá ngắn.'); return; }
    form.style.display = 'none';
    btnGo.style.display = 'none';
    pv.el.style.display = '';
    pv.update({ progress: 0, message: 'Đang chuẩn bị chữ và phụ đề...' });
    // dựng ảnh chữ đúng độ phân giải xuất (giống hệt khung xem trước)
    const texts = {};
    const lo = range ? range[0] : 0, hi = range ? range[1] : end;
    const hidden = new Set(p.tracks.filter((t) => t.hidden).map((t) => t.id));
    for (const c of p.clips) {
      if ((c.type === 'text' || c.type === 'subtitle') && !hidden.has(c.track) && clipEnd(c) > lo && c.start < hi && String(c.text || '').trim()) {
        texts[c.id] = renderTextPNG(c, W, H);
      }
    }
    if (onSaved) await onSaved();
    try {
      const job = await api.post('/api/export', { project: P(), texts, settings: { resolution: res, fps: +fps.value, quality: quality.value, range, filename: nfc(name.value) } });
      jobId = job.id;
      const st = await waitJob(job.id, (s) => pv.update(s));
      jobId = null;
      if (st.status === 'done') {
        const r = st.result;
        pv.el.style.display = 'none';
        result.replaceChildren(
          h('div', { class: 'ok-line' }, icon('check'), h('b', {}, 'Xuất xong!'), ` ${r.width}×${r.height} · ${fmtDur(r.duration)} · ${(r.size / 1048576).toFixed(1)} MB`),
          h('video', { src: r.url, controls: true, class: 'export-video', id: 'export-video' }),
          h('div', { class: 'muted small' }, 'Đã lưu trong thư mục exports: ' + r.name));
        btnCancel.textContent = 'Đóng';
        btnCancel.onclick = () => m.close();
        actions.prepend(
          h('a', { class: 'btn', href: r.url + '?dl=1', download: r.name }, icon('download'), 'Tải về'),
          h('button', { class: 'btn', onclick: () => api.openFolder('exports') }, icon('folder'), 'Mở thư mục'));
      } else if (st.status === 'cancelled') {
        m.close(); toast('Đã hủy xuất video.');
      } else {
        m.close(); errorBox('Xuất video', st.error || 'Lỗi');
      }
    } catch (e) {
      m.close(); errorBox('Xuất video', e.message);
    }
  };
}

// ------------------------------------------------------------------ Mở / tạo dự án
export async function projectDialog(onOpen) {
  let list = [];
  try { list = (await api.projects()).projects; } catch { /* */ }
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' }, onchange: async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      m.close();
      onOpen({ project: data, file: f.name.endsWith('.timeline.json') ? f.name : null });
    } catch (err) { toast('File không hợp lệ: ' + err.message, 4000, 'error'); }
  } });
  const aspectSel = h('select', { class: 'f-select' }, ...Object.entries(PRESETS.aspects).map(([k, v]) => h('option', { value: k }, v.label)));
  const m = modal('Dự án', h('div', {},
    h('div', { class: 'lib-title' }, 'Tạo dự án mới'),
    h('div', { class: 'row gap' }, aspectSel, h('button', { class: 'btn btn-accent', onclick: () => {
      m.close();
      onOpen({ project: newProject('Dự án ' + new Date().toLocaleDateString('vi-VN') + ' ' + new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }), aspectSel.value), file: null });
    } }, icon('plus'), 'Dự án mới')),
    h('div', { class: 'lib-title' }, 'Mở dự án đã lưu (.timeline.json)'),
    list.length ? h('div', { class: 'proj-list' }, ...list.map((x) => h('div', { class: 'proj-row', onclick: async () => {
      m.close();
      const r = await api.project(x.file);
      onOpen({ project: r.project, file: r.file, stamp: r.stamp });
    } }, icon('film', 16), h('div', { class: 'grow' }, h('b', {}, x.name), h('div', { class: 'muted small' }, x.file)),
    h('div', { class: 'muted small right' }, fmtDur(x.duration), h('br'), new Date(x.mtime * 1000).toLocaleString('vi-VN'))))) : h('div', { class: 'muted' }, 'Chưa có dự án nào trong thư mục projects.'),
    h('div', { class: 'row gap', style: { marginTop: '12px' } },
      h('button', { class: 'btn', onclick: () => fileInput.click() }, icon('folder'), 'Mở file .timeline.json khác...'),
      h('button', { class: 'btn', onclick: () => api.openFolder('projects') }, 'Mở thư mục projects'), fileInput)), { width: 600 });
}

// ------------------------------------------------------------------ sửa chữ ngay trên khung hình
export function inlineTextEditor(c) {
  const cv = engine.canvas;
  const r = cv.getBoundingClientRect();
  const tr = c.transform || {};
  const x = r.left + r.width * (0.5 + (tr.x || 0));
  const y = r.top + r.height * (0.5 + (tr.y || 0));
  const ta = h('textarea', { class: 'inline-editor', value: c.text, style: { left: Math.max(8, x - 160) + 'px', top: Math.max(8, y - 30) + 'px' } });
  document.body.append(ta);
  ta.focus();
  ta.select();
  const done = () => {
    if (!ta.isConnected) return;
    const v = nfc(ta.value);
    ta.remove();
    if (v !== c.text) patchClips([c.id], { text: v }, 'Sửa chữ');
  };
  ta.addEventListener('blur', done);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { ta.value = c.text; ta.blur(); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ta.blur();
    e.stopPropagation();
  });
}
