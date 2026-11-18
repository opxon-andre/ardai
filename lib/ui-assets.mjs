// Client-side assets of the status page / web UI (plain ES5, no build step).
import { USAGE_SCRIPT } from './usage-ui.mjs';

// Shared by file reports and the live UI. Only reorder DOM rows, never scheduler state.
export const TASK_SORT_SCRIPT = `
  function bindTaskSort() {
    var table = document.querySelector('#sec-tasks table');
    if (!table) return;
    var key = 'ardai-task-sort', choice = null;
    try { choice = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) {}
    if (!choice || ['ticket', 'epic', 'agent', 'status'].indexOf(choice.field) < 0 || ['asc', 'desc'].indexOf(choice.direction) < 0) choice = null;
    var body = table.querySelector('tbody');
    var rows = Array.prototype.map.call(body.rows, function (row, index) { return { row: row, index: index }; });
    var buttons = table.querySelectorAll('[data-task-sort]');
    function apply() {
      rows.slice().sort(function (a, b) {
        if (!choice) return a.index - b.index;
        var x = a.row.getAttribute('data-sort-' + choice.field) || '';
        var y = b.row.getAttribute('data-sort-' + choice.field) || '';
        var order;
        if (choice.field === 'status') {
          var ranks = { ready: 0, running: 1, done: 3 };
          var sx = a.row.getAttribute('data-task-status'), sy = b.row.getAttribute('data-task-status');
          var rx = Object.prototype.hasOwnProperty.call(ranks, sx) ? ranks[sx] : 2;
          var ry = Object.prototype.hasOwnProperty.call(ranks, sy) ? ranks[sy] : 2;
          order = rx - ry || x.localeCompare(y, 'de', { numeric: true, sensitivity: 'base' });
        } else {
          if (!x || !y) return x ? -1 : y ? 1 : a.index - b.index;
          order = x.localeCompare(y, 'de', { numeric: true, sensitivity: 'base' });
        }
        return (choice.direction === 'asc' ? order : -order) || a.index - b.index;
      }).forEach(function (entry) { body.appendChild(entry.row); });
      Array.prototype.forEach.call(buttons, function (button) {
        var selected = choice && choice.field === button.getAttribute('data-task-sort');
        button.parentNode.setAttribute('aria-sort', selected ? (choice.direction === 'asc' ? 'ascending' : 'descending') : 'none');
        button.querySelector('.sort-mark').textContent = selected ? (choice.direction === 'asc' ? ' ↑' : ' ↓') : ' ↕';
      });
    }
    Array.prototype.forEach.call(buttons, function (button) {
      button.addEventListener('click', function () {
        var field = button.getAttribute('data-task-sort');
        if (field === 'status') choice = { field: field, direction: choice && choice.field === field && choice.direction === 'asc' ? 'desc' : 'asc' };
        else choice = choice && choice.field === field ? (choice.direction === 'asc' ? { field: field, direction: 'desc' } : null) : { field: field, direction: 'asc' };
        try { localStorage.setItem(key, JSON.stringify(choice)); } catch (e) {}
        apply();
      });
    });
    apply();
  }
`;


export const TASK_DETAIL_SCRIPT = `
  function bindTaskDetails() {
    Array.prototype.forEach.call(document.querySelectorAll('.task-row'), function (row) {
      var opener = row.querySelector('.task-open');
      if (!opener) return;
      function show() {
        var old = document.getElementById('task-detail-modal');
        if (old) old.remove();
        var dialog = document.createElement('dialog');
        dialog.id = 'task-detail-modal';
        dialog.className = 'task-detail-modal';
        dialog.setAttribute('aria-labelledby', 'task-detail-title');
        dialog.innerHTML = '<div class="task-detail-shell"><header><button type="button" id="task-detail-title" class="task-detail-title" aria-expanded="false"></button></header><div class="task-detail-body"></div><footer><div class="task-detail-actions"></div><button type="button" class="btn task-detail-close">Ansicht schliessen</button></footer></div>';
        var title = dialog.querySelector('.task-detail-title');
        title.textContent = opener.textContent;
        function toggle(button) {
          var expanded = button.getAttribute('aria-expanded') !== 'true';
          button.setAttribute('aria-expanded', String(expanded));
        }
        title.addEventListener('click', function () { toggle(title); });
        var body = dialog.querySelector('.task-detail-body');
        var headers = row.closest('table').querySelectorAll('thead th');
        Array.prototype.forEach.call(row.cells, function (cell, index) {
          if (cell.classList.contains('task-title') || cell.querySelector('input')) return;
          if (cell.classList.contains('actions')) {
            Array.prototype.forEach.call(cell.children, function (button) {
              dialog.querySelector('.task-detail-actions').appendChild(button.cloneNode(true));
            });
            return;
          }
          var section = document.createElement('section');
          var label = document.createElement('h3');
          label.textContent = headers[index].textContent.replace(/[↕↑↓]/g, '').trim();
          section.appendChild(label);
          if (cell.classList.contains('task-note')) {
            var note = document.createElement('button');
            note.type = 'button'; note.className = 'task-detail-note';
            note.setAttribute('aria-expanded', 'false');
            note.textContent = cell.textContent || '–';
            note.addEventListener('click', function () { toggle(note); });
            section.appendChild(note);
          } else {
            var value = document.createElement('div');
            value.innerHTML = cell.innerHTML;
            section.appendChild(value);
            if (cell.title) {
              var extra = document.createElement('div'); extra.className = 'muted';
              extra.textContent = cell.title; section.appendChild(extra);
            }
          }
          body.appendChild(section);
        });
        document.body.appendChild(dialog);
        dialog.querySelector('.task-detail-close').addEventListener('click', function () { dialog.close(); });
        dialog.addEventListener('close', function () { dialog.remove(); opener.focus(); });
        dialog.showModal();
      }
      opener.addEventListener('click', show);
      row.addEventListener('click', function (event) {
        if (window.matchMedia('(max-width:760px)').matches && !event.target.closest('button, a, input')) show();
      });
    });
  }
`;

// Static report file: reload periodically, keep expanded logs and scroll position.
export const STATIC_SCRIPT = `
(function () {
  ${TASK_SORT_SCRIPT}
  ${TASK_DETAIL_SCRIPT}
  bindTaskSort();
  bindTaskDetails();
  var KEY = 'orchestrator-open';
  var open = [];
  try { open = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) {}
  document.querySelectorAll('details[id]').forEach(function (d) {
    if (open.indexOf(d.id) >= 0) d.open = true;
    d.addEventListener('toggle', function () {
      var ids = Array.prototype.map.call(document.querySelectorAll('details[id][open]'), function (x) { return x.id; });
      try { localStorage.setItem(KEY, JSON.stringify(ids)); } catch (e) {}
    });
  });
  try { var y = sessionStorage.getItem('orchestrator-scroll'); if (y) window.scrollTo(0, Number(y)); } catch (e) {}
  setTimeout(function () {
    try { sessionStorage.setItem('orchestrator-scroll', String(window.scrollY)); } catch (e) {}
    var detail = document.getElementById('task-detail-modal');
    if (detail && detail.open) return;
    location.reload();
  }, __REFRESH__ * 1000);
})();`;

// Web UI served by orchestrator: actions via POST /api/<action>, content refresh via
// GET /fragment. Refresh pauses while the user is typing so input is never lost.
export const UI_SCRIPT = `
(function () {
  ${TASK_SORT_SCRIPT}
  ${TASK_DETAIL_SCRIPT}
  var K = window.ORCHESTRATOR, OPEN_KEY = 'orchestrator-open';
  var openIds = [], archiveSelection = [], reloadPending = false, projectOpening = false;
  var mobileTab = 'overview';
  var centralFilter = '';
  try { centralFilter = sessionStorage.getItem('ardai-central-filter') || ''; } catch (e) {}
  var mobileControlsOpen = false;
  try { mobileTab = localStorage.getItem('ardai-mobile-tab') || mobileTab; } catch (e) {}
  if (['overview', 'tasks', 'questions', 'tests', 'activity'].indexOf(mobileTab) < 0) mobileTab = 'overview';
  try { openIds = JSON.parse(localStorage.getItem(OPEN_KEY) || '[]'); } catch (e) {}

  function fill(s, v) { return s.replace(/\\{(\\w+)\\}/g, function (_, k) { return v[k] != null ? v[k] : ''; }); }
  function toast(msg, bad) {
    var el = document.getElementById('toast');
    el.textContent = msg; el.className = 'show' + (bad ? ' bad' : '');
    clearTimeout(el._t); el._t = setTimeout(function () { el.className = ''; }, 7000);
  }
  function post(action, body, onSuccess) {
    return fetch('api/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Orchestrator-Token': K.token }, body: JSON.stringify(body || {}) })
      .then(function (r) { if (r.status === 401) { location.assign('login'); throw new Error('login'); } return r.json(); })
      .then(function (j) { toast(j.message || (j.ok ? 'OK' : K.texts.error), !j.ok); if (action === 'reload' && !j.ok) reloadPending = false; if (j.ok && onSuccess) onSuccess(); refresh(true); })
      .catch(function (e) { toast(K.texts.error + ': ' + e, true); });
  }
  function archiveBoxes() { return Array.prototype.slice.call(document.querySelectorAll('input[data-archive-task]')).filter(function (cb) { var row = cb.closest('tr'); return !centralFilter || (row && row.getAttribute('data-instance') === centralFilter); }); }
  function eligibleSelection(action) {
    return archiveBoxes().filter(function (cb) {
      var allowed = cb.getAttribute('data-bulk-actions');
      return archiveSelection.indexOf(cb.getAttribute('data-archive-task')) >= 0 && (allowed === null || allowed.split(' ').indexOf(action) >= 0);
    }).map(function (cb) { return cb.getAttribute('data-archive-task'); });
  }
  function updateArchiveSelection() {
    var boxes = archiveBoxes(), count = archiveSelection.length;
    boxes.forEach(function (cb) { cb.checked = archiveSelection.indexOf(cb.getAttribute('data-archive-task')) >= 0; });
    var all = document.querySelector('input[data-archive-all]');
    if (all) { all.checked = count > 0 && count === boxes.length; all.indeterminate = count > 0 && count < boxes.length; }
    var button = document.querySelector('button[data-action="archive-selected"]');
    if (button) button.disabled = eligibleSelection('archive').length === 0;
    ['stop', 'retry', 'clean'].forEach(function (action) {
      var b = document.querySelector('button[data-action="' + action + '-selected"]');
      if (b) b.disabled = eligibleSelection(action).length === 0;
    });
    var label = document.querySelector('[data-archive-count]');
    if (label) label.textContent = count;
  }
  function applyCentralFilter() {
    Array.prototype.forEach.call(document.querySelectorAll('tr[data-instance]'), function (row) {
      row.hidden = Boolean(centralFilter && row.getAttribute('data-instance') !== centralFilter);
    });
  }
  function bind() {
    var filter = document.querySelector('[data-central-filter]');
    if (filter) {
      if (!Array.prototype.some.call(filter.options, function (option) { return option.value === centralFilter; })) centralFilter = '';
      filter.value = centralFilter;
      filter.addEventListener('change', function () {
        centralFilter = filter.value; archiveSelection = [];
        try { sessionStorage.setItem('ardai-central-filter', centralFilter); } catch (e) {}
        applyCentralFilter(); updateArchiveSelection();
      });
      applyCentralFilter();
    }
    bindTaskSort();
  bindTaskDetails();
    var projectSelect = document.querySelector('[data-project-select]');
    if (projectSelect) projectSelect.addEventListener('change', function () {
      projectOpening = true;
      projectSelect.disabled = true;
      fetch('api/project-open', { method:'POST', headers: { 'Content-Type':'application/json', 'X-Orchestrator-Token':K.token }, body:JSON.stringify({ id:projectSelect.value }) })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (!j.ok || !j.url) throw new Error(j.message || K.texts.error);
          var target = new URL(j.url); target.hostname = window.location.hostname;
          window.location.assign(target.href);
        })
        .catch(function (error) { toast(error.message, true); projectSelect.disabled = false; projectOpening = false; });
    });
    var tabs = Array.prototype.slice.call(document.querySelectorAll('[data-mobile-tab]'));
    var panels = document.querySelectorAll('[data-mobile-panel]');
    function showTab(name) {
      mobileTab = name;
      tabs.forEach(function (tab) {
        var selected = tab.getAttribute('data-mobile-tab') === name;
        tab.setAttribute('aria-selected', selected ? 'true' : 'false');
        tab.setAttribute('tabindex', selected ? '0' : '-1');
      });
      Array.prototype.forEach.call(panels, function (panel) {
        panel.setAttribute('data-mobile-active', panel.getAttribute('data-mobile-panel') === name ? 'true' : 'false');
      });
      try { localStorage.setItem('ardai-mobile-tab', name); } catch (e) {}
    }
    if (tabs.length) showTab(mobileTab);
    tabs.forEach(function (tab, index) {
      tab.addEventListener('click', function () {
        showTab(tab.getAttribute('data-mobile-tab'));
        var nav = document.getElementById('mobile-tabs');
        if (nav && nav.scrollIntoView) nav.scrollIntoView({ block: 'start' });
      });
      tab.addEventListener('keydown', function (ev) {
        var next = ev.key === 'ArrowRight' ? (index + 1) % tabs.length : ev.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : ev.key === 'Home' ? 0 : ev.key === 'End' ? tabs.length - 1 : -1;
        if (next < 0) return;
        ev.preventDefault(); showTab(tabs[next].getAttribute('data-mobile-tab')); tabs[next].focus();
      });
    });
    var mobileControls = document.querySelector('.controls');
    var mobileControlsButton = document.querySelector('[data-mobile-controls]');
    if (mobileControls && mobileControlsButton) {
      mobileControls.setAttribute('data-mobile-expanded', mobileControlsOpen ? 'true' : 'false');
      mobileControlsButton.setAttribute('aria-expanded', mobileControlsOpen ? 'true' : 'false');
      mobileControlsButton.addEventListener('click', function () {
        mobileControlsOpen = !mobileControlsOpen;
        mobileControls.setAttribute('data-mobile-expanded', mobileControlsOpen ? 'true' : 'false');
        mobileControlsButton.setAttribute('aria-expanded', mobileControlsOpen ? 'true' : 'false');
      });
    }
    document.querySelectorAll('details[id]').forEach(function (d) {
      if (openIds.indexOf(d.id) >= 0) d.open = true;
      d.addEventListener('toggle', function () {
        openIds = Array.prototype.map.call(document.querySelectorAll('details[id][open]'), function (x) { return x.id; });
        try { localStorage.setItem(OPEN_KEY, JSON.stringify(openIds)); } catch (e) {}
      });
    });
    var boxes = archiveBoxes();
    var ids = boxes.map(function (cb) { return cb.getAttribute('data-archive-task'); });
    archiveSelection = archiveSelection.filter(function (id) { return ids.indexOf(id) >= 0; });
    boxes.forEach(function (cb) {
      cb.addEventListener('change', function () {
        var id = cb.getAttribute('data-archive-task');
        archiveSelection = archiveSelection.filter(function (x) { return x !== id; });
        if (cb.checked) archiveSelection.push(id);
        updateArchiveSelection();
      });
    });
    var all = document.querySelector('input[data-archive-all]');
    if (all) all.addEventListener('change', function () { archiveSelection = all.checked ? ids.slice() : []; updateArchiveSelection(); });
    updateArchiveSelection();
    var f = document.getElementById('newjob');
    if (f) {
      Array.prototype.forEach.call(f.querySelectorAll('input[name=mode]'), function (r) {
        r.addEventListener('change', function () { var q = f.elements.q; q.placeholder = f.elements.mode.value === 'jql' ? q.getAttribute('data-ph-jql') : q.getAttribute('data-ph-keys'); });
      });
      f.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var q = f.elements.q.value.trim(); if (!q) return;
        var body = f.elements.mode.value === 'jql' ? { jql: q } : { keys: q.split(/[\\s,;]+/).filter(Boolean) };
        f.reset(); post('work', body);
      });
    }
    Array.prototype.forEach.call(document.querySelectorAll('input[data-agent-enabled]'), function (cb) {
      cb.addEventListener('change', function () { post('agent-enabled', { agent: cb.getAttribute('data-agent-enabled'), enabled: cb.checked }); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('input[data-weekly-limit]'), function (range) {
      var family = range.getAttribute('data-weekly-limit');
      var label = document.querySelector('[data-weekly-limit-value="' + family + '"]');
      range.addEventListener('input', function () {
        range.style.setProperty('--v', range.value + '%');
        if (label) label.textContent = Number(range.value) >= 100 ? 'aus' : range.value + ' %';
      });
      range.addEventListener('change', function () { post('weekly-limit', { family: family, percent: Number(range.value) }); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('input[data-overage]'), function (cb) {
      cb.addEventListener('change', function () { post('overage', { agent: cb.getAttribute('data-overage'), enabled: cb.checked }); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('form[data-answer]'), function (fm) {
      fm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var text = fm.elements.text.value.trim(); if (!text) return;
        var id = fm.getAttribute('data-answer'); fm.reset(); post('answer', { id: id, text: text });
      });
    });
  }
  document.addEventListener('click', function (ev) {
    var b = ev.target.closest && ev.target.closest('button[data-action]'); if (!b) return;
    var confirmText = b.getAttribute('data-confirm'); if (confirmText && !confirm(confirmText)) return;
    var detailModal = document.getElementById('task-detail-modal');
    if (detailModal && detailModal.open && detailModal.contains(b)) detailModal.close();
    var a = b.getAttribute('data-action'), task = b.getAttribute('data-task'), displayedTask = b.getAttribute('data-display-task') || task, v = { task: displayedTask + (b.getAttribute('data-instance-name') ? ' @ ' + b.getAttribute('data-instance-name') : ''), branch: b.getAttribute('data-branch') };
    if (a === 'reload') { reloadPending = true; b.disabled = true; post('reload', {}); return; }
    if (a === 'archive-selected') {
      var selected = eligibleSelection('archive');
      if (selected.length) post('archive', { tasks: selected }, function () {
        archiveSelection = archiveSelection.filter(function (id) { return selected.indexOf(id) < 0; });
      });
      return;
    }
    if (['stop-selected', 'retry-selected', 'clean-selected'].indexOf(a) >= 0) {
      var action = a.split('-')[0], ids = eligibleSelection(action);
      if (!ids.length) return;
      var labels = ids.map(function (id) { var box = archiveBoxes().filter(function (cb) { return cb.getAttribute('data-archive-task') === id; })[0]; return box && box.getAttribute('data-task-label') || id; });
      var body = { tasks: ids };
      if (action === 'clean') {
        if (prompt('Aufgaben verwerfen und Task-Branches lokal und remote löschen: ' + labels.join(', ') + '. Zum Bestätigen CLEAN eingeben.') !== 'CLEAN') return;
        body.confirm = 'CLEAN';
      } else if (!confirm('Aktion für ' + labels.join(', ') + ' ausführen?')) return;
      post(action, body);
      return;
    }
    if (a === 'stop-all') { if (confirm(K.texts.stopAllConfirm)) post('stop', {}); return; }
    if (a === 'stop') { if (confirm(fill(K.texts.stopConfirm, v))) post('stop', { task: task }); return; }
    if (a === 'clean') { var cleanVars = { task: displayedTask, branch: v.branch }; var typed = prompt(fill(K.texts.cleanPrompt, cleanVars)); if (typed !== null && typed.trim() === displayedTask) post('clean', { task: task, confirm: task }); return; }
    post(a, { task: task });
  });
  function userBusy() {
    if (projectOpening) return true;
    var taskDialog = document.getElementById('task-detail-modal');
    if (taskDialog && taskDialog.open) return true;
    var usageDialog = document.getElementById('usage-modal');
    if (usageDialog && usageDialog.open) return true;
    var el = document.activeElement;
    if (el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && (el.type === 'text' || el.type === 'range')))) return true;
    return Array.prototype.some.call(document.querySelectorAll('#app input[type=text], #app textarea'), function (i) { return i.value.trim() !== ''; });
  }
  function refresh(force) {
    if (!force && !reloadPending && userBusy()) return;
    fetch('fragment', { headers: { 'X-Orchestrator-Token': K.token } })
      .then(function (r) { if (r.status === 401) { location.assign('login'); throw new Error('login'); } if (!r.ok) throw new Error(r.status); return r.text(); })
      .then(function (html) {
        var instance = html.match(/data-ui-instance="([^"]+)"/);
        if (K.instance && instance && instance[1] !== K.instance) { location.reload(); return; }
        var y = window.scrollY; document.getElementById('app').innerHTML = html; bind(); window.scrollTo(0, y);
      })
      .catch(function () {});
  }
  bind();
  if (K.lazy) refresh(false);
  setInterval(function () { refresh(false); }, 4000);
})();
${USAGE_SCRIPT}`;

export const UI_CSS = `
.mobile-tabs { display:none; }
.mobile-controls-toggle { display:none; }
.controls { display:flex; flex-wrap:wrap; gap:12px; align-items:center; margin:16px 0; padding:12px 16px; background:var(--card); border:1px solid var(--line); border-radius:8px; }
.newjob { display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; flex:1; min-width:280px; }
.newjob label { font-size:13px; white-space:nowrap; }
.newjob input[type=text] { flex:1; min-width:180px; }
input[type=text], textarea { font:inherit; font-size:14px; padding:6px 8px; border:1px solid var(--line); border-radius:6px; background:var(--bg); color:var(--fg); }
textarea { width:100%; min-width:180px; resize:vertical; }
.btn { font:inherit; font-size:13px; padding:5px 12px; border-radius:6px; border:1px solid var(--line); background:var(--card); color:var(--fg); cursor:pointer; white-space:nowrap; }
.bulk-actions { margin-bottom:10px; }
.notice { margin:12px 0; padding:10px 14px; border:1px solid var(--warn); background:var(--warnbg); color:var(--fg); border-radius:8px; }
.notice ul { margin:6px 0 8px; padding-left:20px; }
.notice .bad { color:var(--bad); margin-top:6px; }
.btn:disabled { opacity:.5; cursor:default; }
.btn:hover { border-color:var(--muted); }
.btn:focus-visible, input:focus-visible, textarea:focus-visible { outline:2px solid var(--m-norm); outline-offset:1px; }
.btn.primary { background:var(--m-norm); border-color:var(--m-norm); color:#fff; }
.btn[data-danger] { color:var(--bad); border-color:color-mix(in srgb, var(--bad) 45%, var(--line)); }
td.actions { white-space:nowrap; }
td.actions .btn { margin:2px 0; }
td.answer form { display:flex; flex-direction:column; gap:6px; align-items:flex-start; }
.runner { font-size:13px; white-space:nowrap; }
.runner.on { color:var(--ok); font-weight:600; } .runner.off { color:var(--muted); }
#toast { position:fixed; left:50%; bottom:20px; transform:translate(-50%, 20px); opacity:0; transition:opacity .2s, transform .2s; background:var(--fg); color:var(--bg); padding:10px 16px; border-radius:8px; max-width:min(90vw, 640px); pointer-events:none; z-index:10; font-size:14px; }
#toast.show { opacity:1; transform:translate(-50%, 0); }
#toast.bad { background:var(--bad); color:#fff; }

body:has(.task-detail-modal[open]) { overflow:hidden; }
.central-instances { display:flex; flex-wrap:wrap; gap:8px; margin:12px 0; }
.central-status label { display:inline-flex; gap:8px; margin:8px; }
.task-list .task-row[hidden] { display:none; }
.task-open { display:none; }
.task-detail-modal { padding:0; width:min(620px, calc(100vw - 16px)); max-width:calc(100vw - 16px); height:min(90dvh, 900px); max-height:calc(100dvh - 16px); border:1px solid var(--line); border-radius:12px; background:var(--card); color:var(--fg); overflow:hidden; box-sizing:border-box; }
.task-detail-modal::backdrop { background:rgba(0,0,0,.65); }
.task-detail-shell { height:100%; min-height:0; display:flex; flex-direction:column; }
.task-detail-modal header, .task-detail-modal footer { flex:none; padding:10px 12px; background:var(--card); }
.task-detail-modal header { border-bottom:1px solid var(--line); max-height:40%; overflow-y:auto; }
.task-detail-title, .task-detail-note { display:-webkit-box; -webkit-box-orient:vertical; overflow:hidden; text-align:left; color:inherit; background:none; border:0; padding:0; width:100%; font:inherit; cursor:pointer; overflow-wrap:anywhere; white-space:pre-wrap; }
.task-detail-title { -webkit-line-clamp:2; font-size:18px; font-weight:600; }
.task-detail-note { -webkit-line-clamp:7; line-height:1.5; }
.task-detail-title[aria-expanded=true], .task-detail-note[aria-expanded=true] { display:block; }
.task-detail-body { flex:1; min-height:0; overflow-y:auto; overflow-x:hidden; padding:4px 12px 12px; overflow-wrap:anywhere; white-space:normal; }
.task-detail-body section { min-width:0; margin:12px 0; }
.task-detail-body h3 { font-size:12px; color:var(--muted); margin:0 0 4px; }
.task-detail-body pre, .task-detail-body .muted { white-space:pre-wrap; overflow-wrap:anywhere; }
.task-detail-modal footer { border-top:1px solid var(--line); padding-bottom:max(10px, env(safe-area-inset-bottom)); }
.task-detail-actions { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px; }
.task-detail-modal .btn { min-height:34px; padding:6px 10px; margin:0; }
.task-detail-close { width:100%; }

@media (max-width:760px) {

  .task-list { overflow:visible; }
  .task-list table, .task-list tbody { display:block; width:100%; }
  .task-list thead { display:none; }
  .task-list .task-row { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:6px 10px; padding:12px 0; border-bottom:1px solid var(--line); cursor:pointer; }
  .task-list .task-row > td { display:none; min-width:0; padding:0; border:0; white-space:normal; overflow-wrap:anywhere; }
  .task-list .task-row > .task-ticket, .task-list .task-row > .task-status, .task-list .task-row > .task-title { display:block; }
  .task-list .task-title { grid-column:1 / -1; grid-row:2; }
  .desktop-task-title { display:none; }
  .task-open { display:block; width:100%; text-align:left; border:0; padding:0; background:none; color:inherit; font:inherit; line-height:1.5; white-space:normal; overflow-wrap:anywhere; cursor:pointer; }

  body { padding:12px; }
  h1 { font-size:20px; }
  .mobile-tabs { display:flex; position:sticky; top:0; z-index:5; gap:4px; overflow-x:auto; padding:8px 0; background:var(--bg); border-bottom:1px solid var(--line); }
  .mobile-tabs button { flex:1 0 auto; min-height:44px; padding:8px 12px; font:inherit; font-size:13px; color:var(--muted); background:var(--card); border:1px solid var(--line); border-radius:6px; cursor:pointer; }
  .mobile-tabs button[aria-selected=true] { color:var(--m-norm-text); border-color:var(--m-norm); font-weight:600; }
  .mobile-panel[data-mobile-active=false] { display:none; }
  .agents { grid-template-columns:minmax(0,1fr); }
  .summary { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
  .tile { min-width:0; padding:8px 12px; }
  .controls { gap:8px; margin:12px 0; padding:10px; }
  .newjob { min-width:0; flex-basis:100%; }
  .mobile-controls-toggle { display:inline-block; }
  .controls[data-mobile-expanded=false] .newjob { display:none; }
  .newjob input[type=text] { min-width:0; width:100%; flex-basis:100%; }
  .btn { min-height:44px; }
  .scroll { -webkit-overflow-scrolling:touch; }
  .answer textarea { min-width:140px; }
  details.sec > summary { padding:12px; }
}
`;
