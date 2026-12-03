'use strict';
/* =====================================================================
   PDF Toolkit v1 — merge, split, rotate, delete, reorder & scan PDFs
   Vanilla HTML/CSS/JS. Everything runs on-device with pdf-lib.
   Files NEVER leave the device — no backend, no uploads.
   ===================================================================== */

const FREE_OPS_PER_MONTH = 3;
const PRO_PRODUCT_ID = 'pdftools_pro';
const PRO_PRICE_LABEL = '$4.99/month';
const LS_USAGE_KEY = 'pdftools_usage';
const LS_PRO_KEY = 'pdftools_pro';
const A4_W = 595.28, A4_H = 841.89; // points

/* ---------------- utils ---------------- */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const monthKey = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const fmtBytes = (n) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(2) + ' MB';
const fileBase = (name) => String(name || 'document').replace(/\.pdf$/i, '');

/* =====================================================================
   CORE PDF LOGIC — pure pdf-lib functions, no DOM.
   Exposed as window.PDFTools so they can be unit-tested in Node.
   ===================================================================== */
const PDFTools = (function () {
  const { PDFDocument, degrees, rgb } = PDFLib;

  async function loadCount(bytes) {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    return doc.getPageCount();
  }

  // Merge: buffers in order -> one PDF with all pages concatenated.
  async function mergePdfs(buffers) {
    if (!buffers || !buffers.length) throw new Error('No PDFs to merge.');
    const out = await PDFDocument.create();
    for (const buf of buffers) {
      const src = await PDFDocument.load(buf, { ignoreEncryption: true });
      const pages = await out.copyPages(src, src.getPageIndices());
      pages.forEach((p) => out.addPage(p));
    }
    return out.save();
  }

  // Parse "1-3, 5, 7-9" -> array of ranges, each an array of 0-based indices.
  // Throws Error with a plain message on any invalid input.
  function parseRanges(text, pageCount) {
    if (!text || !String(text).trim()) throw new Error('Enter at least one page range, e.g. 1-3, 4-6.');
    const ranges = [];
    const parts = String(text).split(',').map((p) => p.trim()).filter(Boolean);
    if (!parts.length) throw new Error('Enter at least one page range, e.g. 1-3, 4-6.');
    for (const part of parts) {
      const m = part.match(/^(\d+)\s*(?:-\s*(\d+))?$/);
      if (!m) throw new Error('Could not understand "' + part + '". Use pages like 1-3 or 1, 3, 5.');
      const a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
      if (a < 1 || b < 1) throw new Error('Page numbers start at 1.');
      if (a > b) throw new Error('Range "' + part + '" is backwards — start must be before end.');
      if (b > pageCount) throw new Error('Page ' + b + ' does not exist — this PDF has ' + pageCount + ' pages.');
      const idx = [];
      for (let i = a; i <= b; i++) idx.push(i - 1);
      ranges.push(idx);
    }
    return ranges;
  }

  // Split: returns [{name, bytes}] — one entry per range, or one entry
  // with all selected pages when mode === 'single'.
  async function splitPdf(bytes, ranges, mode, baseName) {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const out = [];
    if (mode === 'single') {
      const all = ranges.flat();
      const doc = await PDFDocument.create();
      const pages = await doc.copyPages(src, all);
      pages.forEach((p) => doc.addPage(p));
      out.push({ name: (baseName || 'split') + '-pages.pdf', bytes: await doc.save() });
    } else {
      for (let r = 0; r < ranges.length; r++) {
        const doc = await PDFDocument.create();
        const pages = await doc.copyPages(src, ranges[r]);
        pages.forEach((p) => doc.addPage(p));
        const first = ranges[r][0] + 1, last = ranges[r][ranges[r].length - 1] + 1;
        const suffix = first === last ? '-p' + first : '-p' + first + '-' + last;
        out.push({ name: (baseName || 'split') + suffix + '.pdf', bytes: await doc.save() });
      }
    }
    return out;
  }

  // Edit: keptPages = [{index, rotate}] in output order.
  // rotate is extra degrees to ADD (0, 90, 180, 270). Pages not listed are deleted.
  async function editPdf(bytes, keptPages) {
    if (!keptPages || !keptPages.length) throw new Error('Nothing left to save — at least one page must remain.');
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const doc = await PDFDocument.create();
    const indices = keptPages.map((k) => k.index);
    const pages = await doc.copyPages(src, indices);
    pages.forEach((p, i) => {
      const extra = ((keptPages[i].rotate || 0) % 360 + 360) % 360;
      if (extra) {
        const cur = p.getRotation().angle;
        p.setRotation(degrees((cur + extra) % 360));
      }
      doc.addPage(p);
    });
    return doc.save();
  }

  // Scan: images = [{bytes, mime}] -> PDF, one page per image,
  // each page fitted inside A4 bounds, aspect preserved.
  async function scanImagesToPdf(images) {
    if (!images || !images.length) throw new Error('No pages to save — capture or add at least one photo.');
    const doc = await PDFDocument.create();
    for (const img of images) {
      let embedded;
      if (img.mime === 'image/png') embedded = await doc.embedPng(img.bytes);
      else embedded = await doc.embedJpg(img.bytes); // JPEG (camera + converted uploads)
      const iw = embedded.width, ih = embedded.height;
      const scale = Math.min(1, A4_W / iw, A4_H / ih);
      const w = Math.max(1, Math.round(iw * scale * 100) / 100);
      const h = Math.max(1, Math.round(ih * scale * 100) / 100);
      const page = doc.addPage([w, h]);
      page.drawImage(embedded, { x: 0, y: 0, width: w, height: h });
    }
    return doc.save();
  }

  return { loadCount, mergePdfs, parseRanges, splitPdf, editPdf, scanImagesToPdf };
})();
if (typeof window !== 'undefined') window.PDFTools = PDFTools;

/* ---------------- free tier / Pro ---------------- */
function getUsage() {
  try {
    const raw = localStorage.getItem(LS_USAGE_KEY);
    if (raw) { const u = JSON.parse(raw); if (u && u.month === monthKey() && typeof u.count === 'number') return u; }
  } catch (e) { /* corrupted -> reset */ }
  return { month: monthKey(), count: 0 };
}
function saveUsage(u) { try { localStorage.setItem(LS_USAGE_KEY, JSON.stringify(u)); } catch (e) { /* storage unavailable */ } }
function isPro() {
  try { return localStorage.getItem(LS_PRO_KEY) === '1'; } catch (e) { return false; }
}
function opsUsed() { return getUsage().count; }
function canDoOperation() { return isPro() || opsUsed() < FREE_OPS_PER_MONTH; }
function recordOperation() {
  if (isPro()) return;
  const u = getUsage();
  u.count += 1;
  saveUsage(u);
  renderPlan();
}

/* PRO BRIDGE CONTRACT — called by the Android wrapper (Google Play
   Billing). The web version NEVER calls this itself and never
   auto-unlocks. Product: pdftools_pro ($4.99/month). */
window.setProUnlocked = function (isProUnlocked) {
  try { localStorage.setItem(LS_PRO_KEY, isProUnlocked ? '1' : '0'); } catch (e) { /* storage unavailable */ }
  updateProUI();
  toast(isProUnlocked ? '⭐ Pro unlocked — unlimited operations!' : 'Pro turned off — back to the Free plan.');
};

/* ---------------- toast / modal / confirm ---------------- */
let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}
let confirmCallback = null;
function askConfirm(title, text, onYes) {
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  confirmCallback = onYes;
  $('#confirmModal').hidden = false;
}
function closeModals() { $$('.modal').forEach((m) => { m.hidden = true; }); }

/* ---------------- download helper ---------------- */
function downloadBytes(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function readFileBytes(file) {
  return new Uint8Array(await file.arrayBuffer());
}

/* ---------------- navigation & plan UI ---------------- */
function showView(name) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === name));
  $$('.view').forEach((v) => v.classList.remove('active'));
  const el = $('#view-' + name);
  if (el) el.classList.add('active');
  window.scrollTo({ top: 0 });
  if (name === 'plan') renderPlan();
  if (name === 'scan') renderScanGrid();
}
function updateProUI() {
  const pro = isPro();
  const btn = $('#proBtn');
  btn.textContent = pro ? '⭐ Pro active' : '⭐ Go Pro · $4.99/mo';
  btn.classList.toggle('pro-active', pro);
  $('#planUpgradeBtn').style.display = pro ? 'none' : '';
  renderPlan();
}
function renderPlan() {
  const pro = isPro();
  const used = opsUsed();
  $('#planName').textContent = pro ? 'Pro plan — ' + PRO_PRICE_LABEL : 'Free plan';
  $('#planUsage').textContent = pro
    ? 'Unlimited merges, splits, edits & scans. Thanks for supporting PDF Toolkit!'
    : used + ' of ' + FREE_OPS_PER_MONTH + ' free operations used this month.' + (used >= FREE_OPS_PER_MONTH ? ' Limit reached — upgrade to keep going.' : '');
  const bar = $('#usageBar');
  bar.classList.toggle('pro', pro);
  bar.firstElementChild.style.width = pro ? '100%' : Math.min(100, (used / FREE_OPS_PER_MONTH) * 100) + '%';
}
function openProModal() {
  const used = opsUsed();
  $('#proUsageText').textContent = isPro() ? 'Pro active — unlimited operations' : used + ' of ' + FREE_OPS_PER_MONTH + ' operations';
  $('#proModal').hidden = false;
}
function onUpgradeClick() {
  // In the Android wrapper, launch the Google Play purchase flow.
  if (window.PdfToolsBilling && window.PdfToolsBilling.purchasePro) {
    window.PdfToolsBilling.purchasePro();
    return;
  }
  // Web v1 has no checkout: Pro is sold through Google Play Billing
  // in the Android app (product pdftools_pro). The wrapper calls
  // window.setProUnlocked(true) after a successful purchase.
  toast('Pro is available in the Android app — open PDF Toolkit from Google Play to upgrade for $4.99/mo.');
}

/* Gate: returns true if the operation may proceed (and shows the
   paywall when the free limit is hit). The operation is only COUNTED
   after a successful save, in recordOperation(). */
function gateOperation() {
  if (canDoOperation()) return true;
  openProModal();
  toast('Free limit reached — 3 operations per month. Go Pro for unlimited.');
  return false;
}

/* =====================================================================
   MERGE
   ===================================================================== */
const mergeState = { files: [] }; // [{name, bytes, pages}]

function renderMergeList() {
  const host = $('#mergeList');
  if (!mergeState.files.length) {
    host.innerHTML = '<div class="empty">No PDFs yet.<br>Add two or more PDFs to merge them.</div>';
  } else {
    host.innerHTML = mergeState.files.map((f, i) =>
      '<div class="file-item" draggable="true" data-idx="' + i + '">' +
        '<span class="drag-handle" aria-hidden="true">☰</span>' +
        '<div class="file-info"><div class="file-name">' + esc(f.name) + '</div>' +
        '<div class="file-meta">' + f.pages + (f.pages === 1 ? ' page' : ' pages') + ' · ' + fmtBytes(f.bytes.length) + '</div></div>' +
        '<button type="button" class="icon-btn" data-move="-1" ' + (i === 0 ? 'disabled' : '') + ' aria-label="Move up">↑</button>' +
        '<button type="button" class="icon-btn" data-move="1" ' + (i === mergeState.files.length - 1 ? 'disabled' : '') + ' aria-label="Move down">↓</button>' +
        '<button type="button" class="icon-btn danger" data-remove aria-label="Remove">✕</button>' +
      '</div>'
    ).join('');
    $$('.file-item', host).forEach((item) => {
      const idx = parseInt(item.dataset.idx, 10);
      item.querySelector('[data-remove]').onclick = () => { mergeState.files.splice(idx, 1); renderMergeList(); };
      item.querySelectorAll('[data-move]').forEach((b) => {
        b.onclick = () => {
          const j = idx + parseInt(b.dataset.move, 10);
          if (j < 0 || j >= mergeState.files.length) return;
          const tmp = mergeState.files[idx]; mergeState.files[idx] = mergeState.files[j]; mergeState.files[j] = tmp;
          renderMergeList();
        };
      });
      item.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', String(idx)); item.classList.add('dragging'); });
      item.addEventListener('dragend', () => item.classList.remove('dragging'));
      item.addEventListener('dragover', (e) => e.preventDefault());
      item.addEventListener('drop', (e) => {
        e.preventDefault();
        const from = parseInt(e.dataTransfer.getData('text/plain'), 10);
        if (isNaN(from) || from === idx) return;
        const moved = mergeState.files.splice(from, 1)[0];
        mergeState.files.splice(idx, 0, moved);
        renderMergeList();
      });
    });
  }
  $('#mergeRunBtn').disabled = mergeState.files.length < 2;
}
async function addMergeFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => /pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (!files.length) { toast('Please choose PDF files.'); return; }
  for (const f of files) {
    try {
      const bytes = await readFileBytes(f);
      const pages = await PDFTools.loadCount(bytes);
      mergeState.files.push({ name: f.name, bytes, pages });
    } catch (e) { toast('Could not read ' + f.name + ' — is it a valid PDF?'); }
  }
  renderMergeList();
}
async function runMerge() {
  if (mergeState.files.length < 2) { toast('Add at least two PDFs to merge.'); return; }
  if (!gateOperation()) return;
  const btn = $('#mergeRunBtn');
  btn.disabled = true; btn.textContent = 'Merging…';
  try {
    const out = await PDFTools.mergePdfs(mergeState.files.map((f) => f.bytes));
    const total = mergeState.files.reduce((s, f) => s + f.pages, 0);
    downloadBytes(out, 'merged-' + mergeState.files.length + '-pdfs.pdf');
    recordOperation();
    toast('Merged ' + mergeState.files.length + ' PDFs (' + total + ' pages) into one file.');
  } catch (e) {
    toast('Merge failed: ' + (e && e.message ? e.message : 'unknown error'));
  } finally {
    btn.disabled = mergeState.files.length < 2; btn.textContent = 'Merge into one PDF';
  }
}

/* =====================================================================
   SPLIT
   ===================================================================== */
const splitState = { doc: null }; // {name, bytes, pages}

function renderSplitInfo() {
  const host = $('#splitInfo');
  if (!splitState.doc) { host.innerHTML = ''; $('#splitControls').hidden = true; return; }
  host.innerHTML = '<div class="card"><strong>' + esc(splitState.doc.name) + '</strong>' +
    '<div class="muted">' + splitState.doc.pages + (splitState.doc.pages === 1 ? ' page' : ' pages') + ' · ' + fmtBytes(splitState.doc.bytes.length) + '</div></div>';
  $('#splitControls').hidden = false;
}
async function setSplitFile(file) {
  if (!file) return;
  try {
    const bytes = await readFileBytes(file);
    const pages = await PDFTools.loadCount(bytes);
    splitState.doc = { name: file.name, bytes, pages };
    $('#splitFileName').textContent = file.name;
    $('#splitRanges').placeholder = pages > 1 ? '1-' + Math.ceil(pages / 2) + ', ' + (Math.ceil(pages / 2) + 1) + '-' + pages : '1';
    renderSplitInfo();
  } catch (e) { toast('Could not read that file — is it a valid PDF?'); }
}
async function runSplit() {
  if (!splitState.doc) { toast('Choose a PDF to split first.'); return; }
  let ranges;
  try { ranges = PDFTools.parseRanges($('#splitRanges').value, splitState.doc.pages); }
  catch (e) { toast(e.message); return; }
  if (!gateOperation()) return;
  const btn = $('#splitRunBtn');
  btn.disabled = true; btn.textContent = 'Splitting…';
  try {
    const mode = $('#splitMode').value;
    const outs = await PDFTools.splitPdf(splitState.doc.bytes, ranges, mode, fileBase(splitState.doc.name));
    outs.forEach((o) => downloadBytes(o.bytes, o.name));
    recordOperation();
    toast('Split into ' + outs.length + (outs.length === 1 ? ' file.' : ' files.'));
  } catch (e) {
    toast('Split failed: ' + (e && e.message ? e.message : 'unknown error'));
  } finally {
    btn.disabled = false; btn.textContent = 'Split PDF';
  }
}

/* =====================================================================
   EDIT — delete / rotate / reorder pages of one PDF
   ===================================================================== */
const editState = { doc: null, pages: [] }; // pages: [{rotation, selected}]

function renderEditList() {
  const host = $('#editList');
  if (!editState.pages.length) { host.innerHTML = '<div class="empty">No pages left.</div>'; return; }
  host.innerHTML = editState.pages.map((p, i) =>
    '<div class="page-item' + (p.selected ? ' selected' : '') + '" draggable="true" data-idx="' + i + '">' +
      '<input type="checkbox" class="page-check" ' + (p.selected ? 'checked' : '') + ' aria-label="Select page ' + (i + 1) + '">' +
      '<span class="drag-handle" aria-hidden="true">☰</span>' +
      '<div class="page-info"><div class="page-name">Page ' + (i + 1) + (((p.base + p.rotation) % 360) ? '<span class="rot-badge">↻ ' + ((p.base + p.rotation) % 360) + '°</span>' : '') + '</div>' +
      '<div class="page-meta">' + esc(editState.doc.name) + '</div></div>' +
      '<button type="button" class="icon-btn" data-move="-1" ' + (i === 0 ? 'disabled' : '') + ' aria-label="Move up">↑</button>' +
      '<button type="button" class="icon-btn" data-move="1" ' + (i === editState.pages.length - 1 ? 'disabled' : '') + ' aria-label="Move down">↓</button>' +
      '<button type="button" class="icon-btn" data-rot aria-label="Rotate this page 90 degrees">↻</button>' +
    '</div>'
  ).join('');
  $$('.page-item', host).forEach((item) => {
    const idx = parseInt(item.dataset.idx, 10);
    item.querySelector('.page-check').addEventListener('change', (e) => {
      editState.pages[idx].selected = e.target.checked;
      item.classList.toggle('selected', e.target.checked);
      syncSelectAll();
    });
    item.querySelectorAll('[data-move]').forEach((b) => {
      b.onclick = () => {
        const j = idx + parseInt(b.dataset.move, 10);
        if (j < 0 || j >= editState.pages.length) return;
        const tmp = editState.pages[idx]; editState.pages[idx] = editState.pages[j]; editState.pages[j] = tmp;
        renderEditList();
      };
    });
    item.querySelector('[data-rot]').onclick = () => {
      editState.pages[idx].rotation = (editState.pages[idx].rotation + 90) % 360;
      renderEditList();
    };
    item.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', String(idx)); item.classList.add('dragging'); });
    item.addEventListener('dragend', () => item.classList.remove('dragging'));
    item.addEventListener('dragover', (e) => e.preventDefault());
    item.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = parseInt(e.dataTransfer.getData('text/plain'), 10);
      if (isNaN(from) || from === idx) return;
      const moved = editState.pages.splice(from, 1)[0];
      editState.pages.splice(idx, 0, moved);
      renderEditList();
    });
  });
  syncSelectAll();
}
function syncSelectAll() {
  const all = editState.pages.length > 0 && editState.pages.every((p) => p.selected);
  $('#editSelectAll').checked = all;
}
async function setEditFile(file) {
  if (!file) return;
  try {
    const bytes = await readFileBytes(file);
    const doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    const pages = [];
    for (let i = 0; i < doc.getPageCount(); i++) {
      pages.push({ index: i, base: doc.getPage(i).getRotation().angle % 360, rotation: 0, selected: false });
    }
    editState.doc = { name: file.name, bytes };
    editState.pages = pages;
    $('#editFileName').textContent = file.name + ' (' + pages.length + ' pages)';
    $('#editControls').hidden = false;
    renderEditList();
  } catch (e) { toast('Could not read that file — is it a valid PDF?'); }
}
async function runEdit() {
  if (!editState.doc || !editState.pages.length) { toast('Choose a PDF and keep at least one page.'); return; }
  if (!gateOperation()) return;
  const btn = $('#editRunBtn');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const kept = editState.pages.map((p) => ({ index: p.index, rotate: p.rotation }));
    const out = await PDFTools.editPdf(editState.doc.bytes, kept);
    downloadBytes(out, fileBase(editState.doc.name) + '-edited.pdf');
    recordOperation();
    toast('Saved edited PDF with ' + kept.length + (kept.length === 1 ? ' page.' : ' pages.'));
  } catch (e) {
    toast('Save failed: ' + (e && e.message ? e.message : 'unknown error'));
  } finally {
    btn.disabled = false; btn.textContent = 'Save edited PDF';
  }
}

/* =====================================================================
   SCAN — camera capture + photo upload -> PDF
   ===================================================================== */
const scanState = { pages: [], stream: null }; // pages: [{dataUrl, width, height}]

function renderScanGrid() {
  const host = $('#scanGrid');
  $('#scanCount').textContent = scanState.pages.length;
  $('#scanEmpty').hidden = scanState.pages.length > 0;
  $('#scanActions').hidden = scanState.pages.length === 0;
  host.innerHTML = scanState.pages.map((p, i) =>
    '<div class="scan-thumb" data-idx="' + i + '">' +
      '<img src="' + p.dataUrl + '" alt="Scanned page ' + (i + 1) + '">' +
      '<span class="thumb-num">Page ' + (i + 1) + '</span>' +
      '<button type="button" class="thumb-del" data-del aria-label="Delete page ' + (i + 1) + '">✕</button>' +
      '<span class="thumb-move">' +
        '<button type="button" data-move="-1" ' + (i === 0 ? 'disabled' : '') + ' aria-label="Move earlier">←</button>' +
        '<button type="button" data-move="1" ' + (i === scanState.pages.length - 1 ? 'disabled' : '') + ' aria-label="Move later">→</button>' +
      '</span>' +
    '</div>'
  ).join('');
  $$('.scan-thumb', host).forEach((thumb) => {
    const idx = parseInt(thumb.dataset.idx, 10);
    thumb.querySelector('[data-del]').onclick = () => { scanState.pages.splice(idx, 1); renderScanGrid(); };
    thumb.querySelectorAll('[data-move]').forEach((b) => {
      b.onclick = () => {
        const j = idx + parseInt(b.dataset.move, 10);
        if (j < 0 || j >= scanState.pages.length) return;
        const tmp = scanState.pages[idx]; scanState.pages[idx] = scanState.pages[j]; scanState.pages[j] = tmp;
        renderScanGrid();
      };
    });
  });
}
function imageDataUrlToJpegBytes(dataUrl) {
  const b64 = dataUrl.split(',')[1];
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
function downscaleToJpeg(img, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.85), width: canvas.width, height: canvas.height };
}
function addScanImageFile(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        scanState.pages.push(downscaleToJpeg(img, 1600));
        renderScanGrid();
        resolve(true);
      };
      img.onerror = () => { toast('Could not read ' + file.name + ' as an image.'); resolve(false); };
      img.src = reader.result;
    };
    reader.onerror = () => { toast('Could not read ' + file.name + '.'); resolve(false); };
    reader.readAsDataURL(file);
  });
}
async function addScanFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => f.type.startsWith('image/'));
  if (!files.length) { toast('Please choose image files (JPG or PNG).'); return; }
  for (const f of files) await addScanImageFile(f);
  toast(files.length + (files.length === 1 ? ' photo' : ' photos') + ' added.');
}
async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('This device or browser does not support camera capture — use "Add photos from device" instead.');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' },
      audio: false
    });
    scanState.stream = stream;
    const video = $('#scanVideo');
    video.srcObject = stream;
    $('#scanVideoWrap').hidden = false;
    $('#scanStartBtn').hidden = true;
    $('#scanCaptureBtn').hidden = false;
    $('#scanStopBtn').hidden = false;
  } catch (e) {
    toast('Camera unavailable (' + (e && e.name ? e.name : 'permission denied') + ') — use "Add photos from device" instead.');
  }
}
function stopCamera() {
  if (scanState.stream) {
    scanState.stream.getTracks().forEach((t) => t.stop());
    scanState.stream = null;
  }
  const video = $('#scanVideo');
  video.srcObject = null;
  $('#scanVideoWrap').hidden = true;
  $('#scanStartBtn').hidden = false;
  $('#scanCaptureBtn').hidden = true;
  $('#scanStopBtn').hidden = true;
}
function capturePage() {
  const video = $('#scanVideo');
  if (!video.videoWidth) { toast('Camera is still starting — try again in a second.'); return; }
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d').drawImage(video, 0, 0);
  // Reuse the downscale path via a temp image from the canvas data URL.
  const img = new Image();
  img.onload = () => {
    scanState.pages.push(downscaleToJpeg(img, 1600));
    renderScanGrid();
    toast('Page ' + scanState.pages.length + ' captured.');
  };
  img.src = canvas.toDataURL('image/jpeg', 0.9);
}
async function runScanSave() {
  if (!scanState.pages.length) { toast('Capture or add at least one page first.'); return; }
  if (!gateOperation()) return;
  const btn = $('#scanSaveBtn');
  btn.disabled = true; btn.textContent = 'Building PDF…';
  try {
    const images = scanState.pages.map((p) => ({ bytes: imageDataUrlToJpegBytes(p.dataUrl), mime: 'image/jpeg' }));
    const out = await PDFTools.scanImagesToPdf(images);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadBytes(out, 'scan-' + stamp + '.pdf');
    recordOperation();
    toast('Saved scan as PDF (' + images.length + (images.length === 1 ? ' page).' : ' pages).'));
  } catch (e) {
    toast('Save failed: ' + (e && e.message ? e.message : 'unknown error'));
  } finally {
    btn.disabled = false; btn.textContent = 'Save as PDF';
  }
}

/* ---------------- drop zones ---------------- */
function wireDropZone(dropEl, inputEl, onFiles) {
  dropEl.addEventListener('click', () => inputEl.click());
  dropEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputEl.click(); } });
  inputEl.addEventListener('change', () => { onFiles(inputEl.files); inputEl.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => dropEl.addEventListener(ev, (e) => { e.preventDefault(); dropEl.classList.add('drag-over'); }));
  ['dragleave', 'drop'].forEach((ev) => dropEl.addEventListener(ev, (e) => { e.preventDefault(); dropEl.classList.remove('drag-over'); }));
  dropEl.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) onFiles(e.dataTransfer.files); });
}

/* ---------------- init ---------------- */
function init() {
  $$('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));

  // Merge
  wireDropZone($('#mergeDrop'), $('#mergeFiles'), addMergeFiles);
  $('#mergeRunBtn').onclick = runMerge;

  // Split
  wireDropZone($('#splitDrop'), $('#splitFile'), (files) => setSplitFile(files[0]));
  $('#splitRunBtn').onclick = runSplit;

  // Edit
  wireDropZone($('#editDrop'), $('#editFile'), (files) => setEditFile(files[0]));
  $('#editSelectAll').addEventListener('change', (e) => {
    editState.pages.forEach((p) => { p.selected = e.target.checked; });
    renderEditList();
  });
  $('#editRotateBtn').onclick = () => {
    const sel = editState.pages.filter((p) => p.selected);
    if (!sel.length) { toast('Select at least one page first (tick the checkbox).'); return; }
    sel.forEach((p) => { p.rotation = (p.rotation + 90) % 360; });
    renderEditList();
    toast('Rotated ' + sel.length + (sel.length === 1 ? ' page' : ' pages') + ' by 90°.');
  };
  $('#editDeleteBtn').onclick = () => {
    const sel = editState.pages.filter((p) => p.selected).length;
    if (!sel) { toast('Select at least one page first (tick the checkbox).'); return; }
    if (sel >= editState.pages.length) { toast('You cannot delete every page — at least one must remain.'); return; }
    askConfirm('Delete ' + sel + (sel === 1 ? ' page?' : ' pages?'), 'The selected pages will be removed from the PDF when you save.', () => {
      editState.pages = editState.pages.filter((p) => !p.selected);
      renderEditList();
      toast(sel + (sel === 1 ? ' page' : ' pages') + ' marked for deletion.');
    });
  };
  $('#editRunBtn').onclick = runEdit;

  // Scan
  $('#scanStartBtn').onclick = startCamera;
  $('#scanStopBtn').onclick = stopCamera;
  $('#scanCaptureBtn').onclick = capturePage;
  $('#scanUploadBtn').onclick = () => $('#scanFiles').click();
  $('#scanFiles').addEventListener('change', (e) => { addScanFiles(e.target.files); e.target.value = ''; });
  $('#scanSaveBtn').onclick = runScanSave;
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopCamera(); });

  // Plan / Pro
  $('#proBtn').onclick = openProModal;
  $('#planUpgradeBtn').onclick = openProModal;
  $('#proCheckoutBtn').onclick = onUpgradeClick;
  $('#confirmYes').onclick = () => { closeModals(); if (confirmCallback) { const cb = confirmCallback; confirmCallback = null; cb(); } };
  $$('[data-close-modal]').forEach((b) => b.addEventListener('click', closeModals));
  $$('.modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) closeModals(); }));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModals(); });

  updateProUI();
  renderMergeList();
  renderScanGrid();
}
document.addEventListener('DOMContentLoaded', init);
