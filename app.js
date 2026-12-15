/* Email Template Studio — static, no dependencies.
 * Loads manifest.json + templates/<name>.html, lets you edit HTML + subject,
 * previews live, inserts images, and persists edits in localStorage.
 */
'use strict';

const LS_PREFIX = 'ets:v1:';          // per-template edit store
const LS_THEME = 'ets:theme';
const LS_STATUS = 'ets:status';       // {name: status} fallback when no server
const LS_TOKEN = 'ets:token';         // team access code (STUDIO_WRITE_TOKEN), if the site needs one
const $ = (sel) => document.querySelector(sel);

const state = {
  manifest: [],
  byName: {},
  current: null,        // template name
  original: null,       // { subject, html } as shipped
  previewTimer: 0,
  editMode: false,      // "Edit on page" — the preview is directly editable
  selectedImg: null,    // image being resized in edit mode
  overlay: null,        // { box, handle } resize UI in the parent page
  previewRange: null,   // last caret position inside the preview
  statuses: {},         // name -> "review" | "approved" | "rejected"
  api: false,           // is the local server API available (shared store)?
  filter: 'all',        // active status filter
  info: null,           // { dir, mcp } absolute paths from the server (for the MCP dialog)
};
const STATUS_LABEL = { review: 'For review', approved: 'Approved', rejected: 'Rejected' };

/* ---------- boot ---------- */
init().catch((err) => {
  $('#sidebar-list').innerHTML =
    `<p class="sidebar-hint">Could not load templates.<br><br>` +
    `If you opened this file directly, serve it over HTTP instead:<br>` +
    `<code>python3 serve.py</code> then open ` +
    `<code>http://localhost:8098/</code>.<br><br>${String(err)}</p>`;
});

async function init() {
  applyTheme(localStorage.getItem(LS_THEME) || 'light');
  $('#theme-toggle').addEventListener('click', toggleTheme);

  await loadAll();
  renderSidebar('');
  wireEditor();
  wireFilters();
  wireConnect();
  wireAddDelete();

  $('#search').addEventListener('input', (e) => renderSidebar(e.target.value.trim().toLowerCase()));

  // Deep link via #template-name
  const hash = decodeURIComponent(location.hash.slice(1));
  if (hash && state.byName[hash]) selectTemplate(hash);
}

//: Template list + statuses. The live site's /api/state carries the list (with
//: added/removed templates); locally serve.py rewrites manifest.json itself.
async function loadAll() {
  state.manifest = null;
  await loadStatuses();
  if (!state.manifest) {
    const res = await fetch('manifest.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('manifest.json ' + res.status);
    state.manifest = await res.json();
  }
  state.byName = {};
  state.manifest.forEach((t) => (state.byName[t.name] = t));
}

//: Write to the API, sending the team access code; on 401 ask for it once.
async function apiSend(url, method, body) {
  const headers = { 'Content-Type': 'application/json' };
  const tok = localStorage.getItem(LS_TOKEN);
  if (tok) headers['x-studio-token'] = tok;
  const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (r.status !== 401) return r;
  const t = prompt(tok ? 'That access code was not accepted. Team access code:' : 'Team access code (ask the studio owner):');
  if (!t) return r;
  localStorage.setItem(LS_TOKEN, t.trim());
  return apiSend(url, method, body);
}
async function apiError(r) {
  try { return (await r.json()).error || r.status; } catch { return r.status; }
}

/* ---------- approval status (shared via serve.py, else localStorage) ---------- */
async function loadStatuses() {
  try {
    const r = await fetch('api/state', { cache: 'no-store' });
    if (r.ok) {
      const data = await r.json();
      state.api = true;
      state.info = { dir: data.dir, mcp: data.mcp, backend: data.backend, auth: data.auth };
      if (Array.isArray(data.manifest)) state.manifest = data.manifest;
      state.statuses = {};
      for (const [name, rec] of Object.entries(data.statuses || {})) state.statuses[name] = rec.status;
      $('#save-server').hidden = false;   // server present → content can be saved to it
      $('#new-tpl').hidden = false;       // …and templates can be added / removed
      $('#delete-tpl').hidden = false;
      return;
    }
  } catch { /* no server — fall back */ }
  state.api = false;
  try { state.statuses = JSON.parse(localStorage.getItem(LS_STATUS) || '{}'); } catch { state.statuses = {}; }
}
function statusOf(name) { return state.statuses[name] || 'review'; }

async function setStatus(name, status, note) {
  state.statuses[name] = status;
  if (state.api) {
    try {
      const r = await apiSend('api/status', 'POST', { name, status, note: note || '' });
      if (!r.ok) return markSaved('Not saved: ' + (await apiError(r)));
    } catch { markSaved('Could not reach server'); }
  } else {
    localStorage.setItem(LS_STATUS, JSON.stringify(state.statuses));
  }
  renderSidebar($('#search').value.trim().toLowerCase());
  if (name === state.current) renderReviewBar(name);
  markSaved(STATUS_LABEL[status]);
}

function wireFilters() {
  document.querySelectorAll('.flt').forEach((b) =>
    b.addEventListener('click', () => {
      state.filter = b.dataset.filter;
      document.querySelectorAll('.flt').forEach((x) =>
        x.setAttribute('aria-selected', String(x === b)));
      renderSidebar($('#search').value.trim().toLowerCase());
    }));
}
function updateCounts() {
  const c = { all: state.manifest.length, review: 0, approved: 0, rejected: 0 };
  state.manifest.forEach((t) => c[statusOf(t.name)]++);
  document.querySelectorAll('.cnt').forEach((el) => (el.textContent = c[el.dataset.cnt]));
}

/* ---------- Connect Claude (MCP) dialog ---------- */
function wireConnect() {
  const dlg = $('#mcp-dialog');
  $('#connect').addEventListener('click', () => { fillMcp(); dlg.showModal(); });
  $('#mcp-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });  // click backdrop
  document.querySelectorAll('.copybtn').forEach((b) =>
    b.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText($('#' + b.dataset.copy).textContent);
        const old = b.textContent; b.textContent = 'Copied ✓';
        setTimeout(() => (b.textContent = old), 1200);
      } catch { b.textContent = 'Select & copy'; }
    }));
}
function fillMcp() {
  const live = state.api && !(state.info && state.info.dir);   // Vercel: shared store, no local dir
  const step1 = $('#mcp-step1');
  const mcpPath = (state.info && state.info.mcp) || '/ABS/PATH/email-template-studio/mcp/server.py';
  if (live) {
    // Deployed + Blob-backed: a HOSTED MCP at /api/mcp. Just a URL — no clone,
    // no Python, no path. This is the copy-paste-and-it-works path.
    const url = location.origin + '/api/mcp';
    const auth = state.info && state.info.auth;
    const code = localStorage.getItem(LS_TOKEN) || '<team access code>';
    step1.innerHTML = '<strong>Nothing to install</strong> — it’s a hosted MCP on this site. ' +
      'Paste the command below into Claude Code (or add the URL as a connector in Claude Desktop / claude.ai).' +
      (auth ? ' Changes need the <strong>team access code</strong> (it’s in the header below).' : '');
    $('#mcp-cli').textContent = `claude mcp add --transport http email-templates ${url}` +
      (auth ? ` \\\n  --header "x-studio-token: ${code}"` : '');
    const server = { type: 'http', url };
    if (auth) server.headers = { 'x-studio-token': code };
    $('#mcp-json').textContent = JSON.stringify({ mcpServers: { 'email-templates': server } }, null, 2);
    return;
  }
  step1.innerHTML = state.api
    ? '<strong>Keep this local server running</strong> (<code>python3 serve.py</code>) so the ' +
      'browser and Claude share one state.'
    : '<strong>⚠ Static copy — no backend.</strong> Approvals stay in this browser and the paths ' +
      'below are placeholders. Run <code>python3 serve.py</code> locally, or deploy with the ' +
      'Vercel Blob backend, to share state.';
  const dir = (state.info && state.info.dir) || '/ABS/PATH/email-template-studio';
  $('#mcp-cli').textContent =
    `claude mcp add email-templates \\\n  --env ETS_DIR=${dir} \\\n  -- python3 ${mcpPath}`;
  $('#mcp-json').textContent = JSON.stringify(
    { mcpServers: { 'email-templates': { command: 'python3', args: [mcpPath], env: { ETS_DIR: dir } } } },
    null, 2);
}

/* ---------- sidebar ---------- */
function renderSidebar(query) {
  updateCounts();
  const nav = $('#sidebar-list');
  const groups = {};
  for (const t of state.manifest) {
    if (state.filter !== 'all' && statusOf(t.name) !== state.filter) continue;
    if (query && !t.name.toLowerCase().includes(query) &&
        !t.subject.toLowerCase().includes(query) &&
        !t.category.toLowerCase().includes(query)) continue;
    (groups[t.category] ||= []).push(t);
  }
  const cats = Object.keys(groups).sort();
  if (!cats.length) { nav.innerHTML = `<p class="sidebar-hint">No templates in this view.</p>`; return; }

  nav.innerHTML = cats.map((cat) => {
    const items = groups[cat].map((t) => {
      const s = statusOf(t.name);
      const edited = localStorage.getItem(LS_PREFIX + t.name) ? ' <span class="edited">●</span>' : '';
      const active = t.name === state.current ? ' active' : '';
      return `<button class="tpl${active}" data-name="${t.name}">
        <div class="tname"><span class="sdot ${s}" title="${STATUS_LABEL[s]}"></span>${t.name}${edited}</div>
        <div class="tsub">${escapeHtml(t.subject)}</div>
      </button>`;
    }).join('');
    return `<div class="cat">${escapeHtml(cat)}</div>${items}`;
  }).join('');

  nav.querySelectorAll('.tpl').forEach((b) =>
    b.addEventListener('click', () => selectTemplate(b.dataset.name)));
}

/* ---------- selection ---------- */
async function selectTemplate(name) {
  const meta = state.byName[name];
  if (!meta) return;
  state.current = name;
  location.hash = encodeURIComponent(name);

  let html = null, subject = meta.subject;
  if (state.api) {                              // prefer a saved server/Blob override
    try {
      const o = await fetch('api/template?name=' + encodeURIComponent(name), { cache: 'no-store' });
      if (o.ok) { const d = await o.json(); if (typeof d.html === 'string') html = d.html; if (d.subject) subject = d.subject; }
    } catch { /* fall back to the committed file */ }
  }
  if (html == null) html = await (await fetch('templates/' + name + '.html')).text();
  state.original = { subject, html };

  const saved = loadEdit(name);
  $('#subject').value = saved ? saved.subject : subject;
  $('#code').value = saved ? saved.html : html;

  $('#tpl-name').textContent = name;
  const badges = [meta.category];
  if (meta.plan) badges.push(meta.plan);
  $('#tpl-badges').innerHTML = badges.map((b) => `<span class="pill">${escapeHtml(b)}</span>`).join('');
  renderReviewBar(name);

  $('#empty').hidden = true;
  $('#editor').hidden = false;
  renderSidebar($('#search').value.trim().toLowerCase());
  updatePreview();
  markSaved(saved ? 'Edited copy loaded' : '');
}

/* ---------- add / delete templates ---------- */
function wireAddDelete() {
  const dlg = $('#new-dialog');
  const query = () => $('#search').value.trim().toLowerCase();
  $('#new-tpl').addEventListener('click', () => {
    const cats = [...new Set(state.manifest.map((t) => t.category))].sort();
    $('#cat-list').innerHTML = cats.map((c) => `<option value="${escapeAttr(c)}">`).join('');
    $('#new-copy').disabled = !state.current;
    $('#new-copy').checked = !!state.current;
    dlg.returnValue = '';
    dlg.showModal();
  });
  dlg.addEventListener('close', async () => {
    if (dlg.returnValue !== 'create') return;
    const name = $('#new-name').value.trim();
    const body = { create: true, name, subject: $('#new-subject').value.trim(),
      category: $('#new-category').value.trim() || 'Custom' };
    if ($('#new-copy').checked && state.current) body.html = $('#code').value;
    const r = await apiSend('api/template', 'POST', body);
    if (!r.ok) { alert('Could not create template: ' + (await apiError(r))); return; }
    dlg.querySelector('form').reset();
    await loadAll();
    renderSidebar(query());
    selectTemplate(name);
  });
  $('#delete-tpl').addEventListener('click', async () => {
    const name = state.current;
    if (!name || !confirm(`Delete "${name}" for everyone? This removes it from the studio.`)) return;
    const r = await apiSend('api/template?name=' + encodeURIComponent(name), 'DELETE');
    if (!r.ok) { markSaved('Not deleted: ' + (await apiError(r))); return; }
    localStorage.removeItem(LS_PREFIX + name);
    state.current = null;
    history.replaceState(null, '', location.pathname);
    $('#editor').hidden = true;
    $('#empty').hidden = false;
    await loadAll();
    renderSidebar(query());
  });
}

/* ---------- editor wiring ---------- */
function wireEditor() {
  const code = $('#code');
  const subject = $('#subject');

  const onEdit = () => { persist(); schedulePreview(); markSaved('Saved'); };
  code.addEventListener('input', onEdit);
  subject.addEventListener('input', onEdit);

  // Tab inserts two spaces instead of leaving the textarea
  code.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      insertAtCursor(code, '  ');
      onEdit();
    }
  });

  document.querySelectorAll('.vm').forEach((b) =>
    b.addEventListener('click', () => setMode(b.dataset.mode)));
  setMode('split');

  $('#copy').addEventListener('click', copyHtml);
  $('#download').addEventListener('click', downloadHtml);
  $('#reset').addEventListener('click', resetTemplate);
  $('#insert-image').addEventListener('click', () => $('#image-dialog').showModal());
  wireImageDialog();

  const note = () => $('#review-note').value.trim();
  $('#approve').addEventListener('click', () => state.current && setStatus(state.current, 'approved', note()));
  $('#reject').addEventListener('click', () => state.current && setStatus(state.current, 'rejected', note()));
  $('#to-review').addEventListener('click', () => state.current && setStatus(state.current, 'review', note()));
  $('#save-server').addEventListener('click', saveToServer);
}

function renderReviewBar(name) {
  const s = statusOf(name);
  const chip = $('#tpl-status');
  chip.textContent = STATUS_LABEL[s];
  chip.className = 'status-chip ' + s;
  $('#review-note').value = '';
}

//: Push the current subject+HTML to the local server so the files (and the MCP)
//: pick up browser edits. Only shown when the server is running.
async function saveToServer() {
  if (!state.api || !state.current) return;
  try {
    const r = await apiSend('api/template', 'POST',
      { name: state.current, html: $('#code').value, subject: $('#subject').value });
    if (!r.ok) return markSaved('Not saved: ' + (await apiError(r)));
    state.original = { subject: $('#subject').value, html: $('#code').value };
    localStorage.removeItem(LS_PREFIX + state.current);  // saved to source → no local-only diff
    renderSidebar($('#search').value.trim().toLowerCase());
    markSaved('Saved to server');
  } catch { markSaved('Could not reach server'); }
}

function setMode(mode) {
  const panes = $('#panes');
  panes.classList.remove('mode-split', 'mode-code', 'mode-preview', 'mode-edit');
  panes.classList.add('mode-' + mode);
  state.editMode = mode === 'edit';
  document.querySelectorAll('.vm').forEach((b) =>
    b.setAttribute('aria-selected', String(b.dataset.mode === mode)));
  if (mode !== 'code') updatePreview();
}

/* ---------- preview ---------- */
function schedulePreview() {
  // In edit mode the preview IS the source of truth — don't reload it from the
  // code pane (that would wipe the cursor mid-edit).
  if (state.editMode) return;
  clearTimeout(state.previewTimer);
  state.previewTimer = setTimeout(updatePreview, 250);
}
function updatePreview() {
  deselectImage();
  const iframe = $('#preview');
  iframe.onload = onPreviewLoaded;
  iframe.srcdoc = $('#code').value;
}
function onPreviewLoaded() {
  if (!state.editMode) return;
  const doc = $('#preview').contentDocument;
  if (!doc) return;
  doc.designMode = 'on';                      // whole email becomes editable
  doc.addEventListener('input', () => { syncFromPreview(); positionOverlay(); });
  // Remember where the caret is, so "Insert image" drops it right there.
  const remember = () => {
    const sel = doc.getSelection();
    if (sel && sel.rangeCount) state.previewRange = sel.getRangeAt(0).cloneRange();
  };
  doc.addEventListener('mouseup', remember);
  doc.addEventListener('keyup', remember);
  // Block the browser's native image drag so our own move takes over.
  doc.addEventListener('dragstart', (e) => { if (e.target.tagName === 'IMG') e.preventDefault(); });
  // Press on an image → select, and drag to move it.
  doc.addEventListener('mousedown', (e) => {
    if (e.target && e.target.tagName === 'IMG') { e.preventDefault(); startImagePress(e, e.target); }
  });
  // Click empty space → deselect.
  doc.addEventListener('click', (e) => { if (!e.target || e.target.tagName !== 'IMG') deselectImage(); });
  doc.addEventListener('scroll', positionOverlay, true);
}
function syncFromPreview() {
  const doc = $('#preview').contentDocument;
  if (!doc) return;
  // Write the edited DOM back to the code pane WITHOUT re-rendering the iframe.
  $('#code').value = '<!doctype html>\n' + doc.documentElement.outerHTML;
  persist();
  markSaved('Saved');
}

/* ---------- persistence ---------- */
function persist() {
  if (!state.current) return;
  const edit = { subject: $('#subject').value, html: $('#code').value };
  const o = state.original;
  if (o && edit.subject === o.subject && edit.html === o.html) {
    localStorage.removeItem(LS_PREFIX + state.current);   // identical to original → not "edited"
  } else {
    localStorage.setItem(LS_PREFIX + state.current, JSON.stringify(edit));
  }
}
function loadEdit(name) {
  const raw = localStorage.getItem(LS_PREFIX + name);
  try { return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function markSaved(msg) {
  const el = $('#saved');
  el.textContent = msg;
  if (msg === 'Saved') { clearTimeout(markSaved._t); markSaved._t = setTimeout(() => (el.textContent = ''), 1200); }
}

/* ---------- actions ---------- */
async function copyHtml() {
  try { await navigator.clipboard.writeText($('#code').value); markSaved('Copied to clipboard'); }
  catch { markSaved('Copy failed — select the code and copy manually'); }
}
function downloadHtml() {
  const blob = new Blob([$('#code').value], { type: 'text/html;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = state.current + '.html';
  a.click();
  URL.revokeObjectURL(a.href);
}
function resetTemplate() {
  if (!state.original) return;
  if (!confirm('Discard your edits and restore the original template?')) return;
  localStorage.removeItem(LS_PREFIX + state.current);
  $('#subject').value = state.original.subject;
  $('#code').value = state.original.html;
  updatePreview();
  renderSidebar($('#search').value.trim().toLowerCase());
  markSaved('Reset to original');
}

/* ---------- image insert ---------- */
function wireImageDialog() {
  const dlg = $('#image-dialog');
  dlg.addEventListener('close', async () => {
    if (dlg.returnValue !== 'insert') { clearImageForm(); return; }
    const alt = $('#img-alt').value || '';
    const file = $('#img-file').files[0];
    const url = $('#img-url').value.trim();
    let src = url;
    if (file) src = await fileToDataUri(file);
    if (src) {
      if (state.editMode) {
        insertImageIntoPreview(src, alt);     // drop it where the caret is on the page
      } else {
        const img = `<img src="${src}" alt="${escapeAttr(alt)}" style="max-width:100%;height:auto;" />`;
        insertAtCursor($('#code'), img);
        persist(); updatePreview();
      }
      markSaved('Image inserted');
    }
    clearImageForm();
  });
}

/* ---------- images on the page (edit mode) ---------- */

//: Eight resize handles. fx/fy = where on the image box (0,.5,1); sx/sy = how a
//: drag of that handle changes width/height.
const HANDLES = [
  { dir: 'nw', fx: 0,  fy: 0,  sx: -1, sy: -1, cur: 'nwse-resize' },
  { dir: 'n',  fx: .5, fy: 0,  sx: 0,  sy: -1, cur: 'ns-resize' },
  { dir: 'ne', fx: 1,  fy: 0,  sx: 1,  sy: -1, cur: 'nesw-resize' },
  { dir: 'e',  fx: 1,  fy: .5, sx: 1,  sy: 0,  cur: 'ew-resize' },
  { dir: 'se', fx: 1,  fy: 1,  sx: 1,  sy: 1,  cur: 'nwse-resize' },
  { dir: 's',  fx: .5, fy: 1,  sx: 0,  sy: 1,  cur: 'ns-resize' },
  { dir: 'sw', fx: 0,  fy: 1,  sx: -1, sy: 1,  cur: 'nesw-resize' },
  { dir: 'w',  fx: 0,  fy: .5, sx: -1, sy: 0,  cur: 'ew-resize' },
];
const MOVE_THRESHOLD = 4;   // px before a press on an image becomes a drag-move

function insertImageIntoPreview(src, alt) {
  const doc = $('#preview').contentDocument;
  if (!doc) return;
  const img = doc.createElement('img');
  img.src = src;
  img.alt = alt || '';
  img.style.maxWidth = '100%';
  img.style.height = 'auto';
  const range = state.previewRange;
  if (range && doc.contains(range.startContainer)) {
    range.collapse(false);
    range.insertNode(img);
  } else {
    doc.body.appendChild(img);
  }
  syncFromPreview();
  selectImage(img);                           // select it so you can resize right away
}

function selectImage(img) {
  state.selectedImg = img;
  if (!state.overlay) buildOverlay();
  showOverlay(true);
  positionOverlay();
}
function deselectImage() {
  state.selectedImg = null;
  if (state.overlay) showOverlay(false);
}
function showOverlay(on) {
  const d = on ? 'block' : 'none';
  state.overlay.box.style.display = d;
  state.overlay.handles.forEach((h) => (h.el.style.display = d));
}
function buildOverlay() {
  const box = document.createElement('div');
  box.className = 'img-overlay';
  document.body.appendChild(box);
  const handles = HANDLES.map((h) => {
    const el = document.createElement('div');
    el.className = 'img-handle';
    el.style.cursor = h.cur;
    el.title = 'Drag to resize';
    el.addEventListener('mousedown', (e) => startResize(e, h));
    document.body.appendChild(el);
    return { ...h, el };
  });
  window.addEventListener('scroll', positionOverlay, true);
  window.addEventListener('resize', positionOverlay);
  state.overlay = { box, handles };
}
function imgScreenRect(img) {
  img = img || state.selectedImg;
  const iframe = $('#preview');
  if (!img || !iframe.contentWindow) return null;
  const r = img.getBoundingClientRect();            // relative to iframe viewport
  const f = iframe.getBoundingClientRect();          // iframe in page viewport
  return { left: f.left + r.left, top: f.top + r.top, width: r.width, height: r.height };
}
function positionOverlay() {
  if (!state.selectedImg || !state.overlay) return;
  const rect = imgScreenRect();
  if (!rect) return;
  const { box, handles } = state.overlay;
  Object.assign(box.style, { left: rect.left + 'px', top: rect.top + 'px',
    width: rect.width + 'px', height: rect.height + 'px' });
  handles.forEach((h) => Object.assign(h.el.style, {
    left: (rect.left + rect.width * h.fx - 6) + 'px',
    top: (rect.top + rect.height * h.fy - 6) + 'px' }));
}

//: A transparent full-page layer so mouse moves during a drag keep firing in the
//: PARENT even while the cursor is over the preview iframe (which would otherwise
//: swallow them). Added on drag start, removed on drop.
function addShield(cursor) {
  const s = document.createElement('div');
  s.className = 'drag-shield';
  s.style.cursor = cursor || 'default';
  document.body.appendChild(s);
  return s;
}

function imgOffset(img) {
  return { left: parseFloat(img.style.left) || 0, top: parseFloat(img.style.top) || 0 };
}
//: Give the image a relative offset to move/anchor by, without ripping it out of
//: the email's flow. Set once, the first time it's touched.
function ensurePositioned(img) {
  const win = $('#preview').contentWindow;
  if (win.getComputedStyle(img).position === 'static') img.style.position = 'relative';
  if (!img.style.left) img.style.left = '0px';
  if (!img.style.top) img.style.top = '0px';
  img.style.maxWidth = 'none';
  img.removeAttribute('width');
  img.removeAttribute('height');
}

function startResize(e, h) {
  e.preventDefault();
  e.stopPropagation();
  const img = state.selectedImg;
  if (!img) return;
  ensurePositioned(img);
  const r = img.getBoundingClientRect();
  const startW = r.width, startH = r.height, ratio = startH / startW || 1;
  const o = imgOffset(img);
  const startX = e.clientX, startY = e.clientY;
  const west = h.dir.includes('w'), north = h.dir.includes('n');
  const shield = addShield(h.cur);
  const onMove = (ev) => {
    // Width drives for corner/left/right handles, height drives for top/bottom.
    let w = h.sx ? startW + h.sx * (ev.clientX - startX)
                 : (startH + h.sy * (ev.clientY - startY)) / ratio;
    w = Math.max(24, Math.round(w));
    const ht = Math.round(w * ratio);
    img.style.width = w + 'px';
    img.style.height = ht + 'px';
    // Anchor the opposite side: a west handle moves the LEFT edge (right stays);
    // a north handle moves the TOP edge (bottom stays). East/south leave the
    // top-left where it is, so the dragged side is the one that moves.
    if (west) img.style.left = (o.left - (w - startW)) + 'px';
    if (north) img.style.top = (o.top - (ht - startH)) + 'px';
    positionOverlay();
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    shield.remove();
    syncFromPreview();
    markSaved('Resized');
  };
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

//: Press an image and drag to move it. The image itself follows the cursor via a
//: relative offset (smooth, no ghost). Below the threshold it's a plain click.
function startImagePress(e, img) {
  const start = pageCoords(e);
  const o0 = imgOffset(img);
  const doc = $('#preview').contentDocument;
  let moving = false, shield = null;
  const onMove = (ev) => {
    const p = pageCoords(ev);
    const dx = p.x - start.x, dy = p.y - start.y;
    if (!moving && Math.hypot(dx, dy) > MOVE_THRESHOLD) {
      moving = true;
      ensurePositioned(img);
      shield = addShield('grabbing');
    }
    if (moving) {
      img.style.left = (o0.left + dx) + 'px';
      img.style.top = (o0.top + dy) + 'px';
      positionOverlay();
    }
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('mouseup', onUp, true);
    doc.removeEventListener('mousemove', onMove, true);
    doc.removeEventListener('mouseup', onUp, true);
    if (shield) shield.remove();
    if (!moving) { selectImage(img); return; }     // a click, not a drag
    syncFromPreview();
    selectImage(img);
    markSaved('Moved');
  };
  // Listen on both docs so tracking works whether the cursor is over the page or
  // the iframe before the shield goes up.
  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('mouseup', onUp, true);
  doc.addEventListener('mousemove', onMove, true);
  doc.addEventListener('mouseup', onUp, true);
}
function pageCoords(ev) {
  if (ev.view && ev.view === $('#preview').contentWindow) {
    const f = $('#preview').getBoundingClientRect();
    return { x: ev.clientX + f.left, y: ev.clientY + f.top };
  }
  return { x: ev.clientX, y: ev.clientY };
}
function clearImageForm() {
  $('#img-url').value = ''; $('#img-file').value = ''; $('#img-alt').value = '';
}
function fileToDataUri(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

/* ---------- helpers ---------- */
function insertAtCursor(el, text) {
  const start = el.selectionStart, end = el.selectionEnd;
  el.value = el.value.slice(0, start) + text + el.value.slice(end);
  el.selectionStart = el.selectionEnd = start + text.length;
  el.focus();
}
function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function escapeAttr(s) { return escapeHtml(s).replace(/'/g, '&#39;'); }

/* ---------- theme ---------- */
function applyTheme(t) { document.documentElement.setAttribute('data-theme', t); }
function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  applyTheme(next); localStorage.setItem(LS_THEME, next);
}
