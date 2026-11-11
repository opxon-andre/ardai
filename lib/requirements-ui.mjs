// Eigene Seite für die Anforderungserfassung (GET /requirements): Chat mit dem Refinement-Agenten,
// Ticket-Entwurf, Freigabe und Übergabe. Bewusst nicht Teil des alle paar Sekunden ersetzten
// Dashboard-Fragments, damit Eingaben und Gesprächsverlauf nicht überschrieben werden.
// Alle dynamischen Inhalte (auch Agententexte) werden ausschließlich per textContent eingesetzt.
import { PAGE_HEADER_CSS, renderPageHeader } from './navigation.mjs';

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export const CSS = `
:root { --bg:#f7f7f5; --fg:#1d1d1b; --muted:#6b6b66; --card:#fff; --line:#e3e3df; --ok:#1e7d3a; --okbg:#e3f4e8; --bad:#b42318; --badbg:#fde8e6; --warn:#9a6700; --warnbg:#fff4d6; --m-norm:#2a6fdb; --m-norm-text:#1f56ad; }
@media (prefers-color-scheme: dark) { :root { --bg:#141413; --fg:#ecece8; --muted:#a3a39c; --card:#1e1e1c; --line:#33332f; --ok:#6fd38d; --okbg:#17331f; --bad:#ff8a7d; --badbg:#3a1714; --warn:#f0c454; --warnbg:#3a2e0e; --m-norm:#5b95f0; --m-norm-text:#8fb6f5; } }
* { box-sizing:border-box; }
body { margin:0; padding:16px 20px; font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif; background:var(--bg); color:var(--fg); }
a { color:var(--m-norm-text); }
header { display:flex; align-items:baseline; gap:16px; flex-wrap:wrap; margin-bottom:12px; }
h1 { font-size:22px; margin:0; } h2 { font-size:18px; margin:0; } h3 { font-size:13px; margin:14px 0 6px; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; }
.muted { color:var(--muted); }
.layout { display:grid; grid-template-columns:280px minmax(0,1fr); gap:16px; align-items:start; }
.card { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:12px 14px; }
.list { display:flex; flex-direction:column; gap:6px; margin-top:10px; }
.item { display:block; width:100%; text-align:left; font:inherit; color:inherit; background:var(--card); border:1px solid var(--line); border-radius:8px; padding:8px 10px; cursor:pointer; }
.item[aria-current=true] { border-color:var(--m-norm); box-shadow:0 0 0 1px var(--m-norm); }
.item .t { font-weight:600; overflow-wrap:anywhere; }
.badge { display:inline-block; font-size:11px; padding:1px 7px; border-radius:10px; border:1px solid var(--line); margin-right:4px; white-space:nowrap; }
.badge.ok { background:var(--okbg); color:var(--ok); border-color:transparent; }
.badge.bad { background:var(--badbg); color:var(--bad); border-color:transparent; }
.badge.warn { background:var(--warnbg); color:var(--warn); border-color:transparent; }
.badge.info { color:var(--m-norm-text); border-color:var(--m-norm); }
.btn { font:inherit; font-size:13px; padding:6px 12px; border-radius:6px; border:1px solid var(--line); background:var(--card); color:var(--fg); cursor:pointer; }
.btn:hover { border-color:var(--muted); } .btn:disabled { opacity:.5; cursor:default; }
.btn.primary { background:var(--m-norm); border-color:var(--m-norm); color:#fff; }
.btn.danger { color:var(--bad); }
.btn:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, .item:focus-visible { outline:2px solid var(--m-norm); outline-offset:1px; }
input[type=text], textarea, select { font:inherit; padding:6px 8px; border:1px solid var(--line); border-radius:6px; background:var(--bg); color:var(--fg); }
textarea { width:100%; resize:vertical; }
.row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
.cols { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:16px; margin-top:12px; align-items:start; }
.chat { display:flex; flex-direction:column; height:min(62vh,640px); }
.msgs { flex:1; overflow:auto; display:flex; flex-direction:column; gap:8px; padding:4px 2px; }
.msg { max-width:92%; padding:8px 11px; border-radius:10px; white-space:pre-wrap; overflow-wrap:anywhere; border:1px solid var(--line); }
.msg.user { align-self:flex-end; background:color-mix(in srgb, var(--m-norm) 14%, var(--card)); }
.msg.assistant { align-self:flex-start; background:var(--card); }
.msg.system { align-self:center; font-size:12px; color:var(--muted); background:transparent; border-style:dashed; }
.compose { margin-top:8px; display:flex; flex-direction:column; gap:6px; }
.busy { font-size:12px; color:var(--m-norm-text); }
.gaps { background:var(--warnbg); color:var(--warn); border-radius:6px; padding:6px 10px; margin:8px 0; }
.gaps ul { margin:4px 0 0; padding-left:18px; }
ul.plain, ol.plain { margin:4px 0; padding-left:20px; }
.ac { margin:4px 0; } .story { white-space:pre-wrap; }
.actions { margin-top:14px; display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
#toast { position:fixed; left:50%; bottom:20px; transform:translate(-50%,20px); opacity:0; transition:opacity .2s, transform .2s; background:var(--fg); color:var(--bg); padding:10px 16px; border-radius:8px; max-width:min(90vw,640px); pointer-events:none; z-index:10; }
#toast.show { opacity:1; transform:translate(-50%,0); } #toast.bad { background:var(--bad); color:#fff; }
@media (max-width:900px) { body { padding:12px; } .layout, .cols { grid-template-columns:minmax(0,1fr); } .chat { height:55vh; } .btn { min-height:44px; } }
`;

const SCRIPT = `
(function () {
  var K = window.REQ, drafts = [], selected = null, lastJson = '', toastTimer;
  var $ = function (id) { return document.getElementById(id); };
  var STATUS = { discussing:['Diskussion','info'], drafted:['Entwurf','info'], refined:['Verfeinert','info'], rework:['Überarbeitung','warn'], blocked:['Blockiert','bad'], reviewed:['Geprüft','ok'], ready:['Freigegeben','ok'], queued:['Übergeben','ok'], discarded:['Verworfen',''] };
  var MODE = { plan:'Plan', adhoc:'Ad-hoc' };
  try { selected = (location.hash || '').slice(1) || localStorage.getItem('ardai-req-selected'); } catch (e) {}

  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'class') el.className = attrs[k];
      else if (k === 'text') el.textContent = attrs[k];
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== false && attrs[k] != null) el.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c != null) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }
  function badge(text, kind) { return h('span', { class: 'badge ' + (kind || ''), text: text }); }
  function toast(msg, bad) { var el = $('toast'); el.textContent = msg; el.className = 'show' + (bad ? ' bad' : ''); clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.className = ''; }, 7000); }

  function api(url, opts) {
    opts = opts || {}; opts.headers = Object.assign({ 'X-Orchestrator-Token': K.token, 'Content-Type': 'application/json' }, opts.headers);
    return fetch(url, opts).then(function (r) { if (r.status === 401) { location.assign('login'); throw new Error('login'); } return r.json(); });
  }
  function draft(args, quiet) {
    return api('api/draft', { method: 'POST', body: JSON.stringify({ args: args }) }).then(function (j) {
      if (!quiet || !j.ok) toast(j.message || (j.ok ? 'OK' : 'Fehler'), !j.ok);
      load(); return j;
    }).catch(function (e) { toast('Fehler: ' + e, true); return { ok: false }; });
  }
  function load() {
    return api('api/drafts').then(function (list) {
      if (!Array.isArray(list)) return;
      var json = JSON.stringify(list);
      drafts = list;
      if (json === lastJson) return;
      lastJson = json; render();
    }).catch(function () {});
  }
  function current() { return drafts.filter(function (d) { return d.id === selected; })[0] || null; }
  function select(id) { selected = id; try { localStorage.setItem('ardai-req-selected', id); location.hash = id; } catch (e) {} lastJson = ''; load(); }
  function jobOn(d) { return Boolean(d.jobActive); }

  // ---- Liste
  function renderList() {
    var box = $('list'); box.textContent = '';
    var shown = drafts.filter(function (d) { return d.status !== 'discarded'; });
    if (!shown.length) box.appendChild(h('div', { class: 'muted', text: 'Noch keine Entwürfe.' }));
    shown.forEach(function (d) {
      var st = STATUS[d.status] || [d.status, ''];
      box.appendChild(h('button', { type: 'button', class: 'item', 'aria-current': d.id === selected ? 'true' : 'false', onclick: function () { select(d.id); } }, [
        h('div', { class: 't', text: d.title || '(ohne Titel)' }),
        h('div', null, [badge(d.id), badge(MODE[d.mode], 'info'), badge(st[0], st[1]), d.estimate.size ? badge('Größe ' + d.estimate.size) : null, jobOn(d) ? badge('Agent arbeitet …', 'warn') : null, d.epic ? badge(d.epic) : null])
      ]));
    });
    var bundles = {};
    drafts.forEach(function (d) { if (d.status === 'ready' && d.release === 'bundle' && d.epic) (bundles[d.epic] = bundles[d.epic] || []).push(d.id); });
    var bb = $('bundles'); bb.textContent = '';
    Object.keys(bundles).forEach(function (epic) {
      bb.appendChild(h('button', { type: 'button', class: 'btn primary', onclick: function () { handover(bundles[epic]); } }, ['Bündel ' + epic + ' übergeben (' + bundles[epic].length + ')']));
    });
  }

  function handover(ids, local) {
    var args = ['handover'].concat(ids); if (local) args.push('--local');
    draft(args).then(function (j) {
      if (!j.ok && /Kein Jira-Zugang/.test(j.message || '') && !local && confirm('Kein Jira-Zugang. Nur lokal übergeben (ohne Jira-Ticket)?')) handover(ids, true);
    });
  }

  // ---- Detail
  function propSelect(d, field, options, label) {
    var sel = h('select', { 'aria-label': label, onchange: function () { draft(['set', d.id, '--' + field, sel.value || '-'], true); } },
      [h('option', { value: '', text: label + ': ?' })].concat(options.map(function (o) { return h('option', { value: o, text: label + ': ' + o, selected: d.estimate[field] === o }); })));
    return sel;
  }
  function renderProps(d) {
    var box = $('props'); box.textContent = '';
    var locked = d.status === 'queued' || d.status === 'discarded' || jobOn(d);
    var mode = h('select', { 'aria-label': 'Modus', disabled: locked, onchange: function () { draft(['set', d.id, '--mode', mode.value], true); } },
      [h('option', { value: 'plan', text: 'Modus: Plan', selected: d.mode === 'plan' }), h('option', { value: 'adhoc', text: 'Modus: Ad-hoc', selected: d.mode === 'adhoc' })]);
    var epic = h('input', { type: 'text', placeholder: 'Epic (Jira-Key oder Name)', value: d.epic || '', disabled: locked, 'aria-label': 'Epic', onchange: function () { draft(['set', d.id, '--epic', epic.value.trim() || '-'], true); } });
    var dom = h('input', { type: 'text', placeholder: 'Domäne: pfad/, anderer/pfad/', value: d.domain.join(', '), disabled: locked, 'aria-label': 'Domäne', size: 30, onchange: function () {
      var next = dom.value.split(',').map(function (s) { return s.trim(); }).filter(Boolean), args = ['set', d.id];
      d.domain.forEach(function (x) { if (next.indexOf(x) < 0) args.push('--domain', '-' + x); });
      next.forEach(function (x) { if (d.domain.indexOf(x) < 0) args.push('--domain', '+' + x); });
      if (args.length > 2) draft(args, true);
    } });
    var parts = [mode, propSelect(d, 'size', ['S', 'M', 'L'], 'Größe'), propSelect(d, 'complexity', ['low', 'medium', 'high'], 'Komplexität'), propSelect(d, 'agent', ['claude', 'codex'], 'Agent'), epic, dom];
    if (locked) parts.forEach(function (p) { if (p.tagName === 'SELECT') p.disabled = true; });
    parts.forEach(function (p) { if (p === dom) box.appendChild(h('span', { class: 'muted', text: 'Domäne:' })); box.appendChild(p); });
  }
  // Laufzeit des Agenten sichtbar halten: ein Auftrag, der nur "arbeitet", lässt sich nicht von einem hängenden unterscheiden.
  function updateBusy(d) {
    var el = $('busy'); if (!el) return;
    if (!d || !jobOn(d)) { el.textContent = ''; return; }
    var seconds = Math.max(0, Math.round((Date.now() - Date.parse(d.job.startedAt)) / 1000));
    var step = { chat:'Antwort', draft:'Entwurf', refine:'Verfeinerung', review:'Review (Codex)', pipeline:'Pipeline' }[d.job.step] || d.job.step;
    el.textContent = 'Agent arbeitet (' + step + ') … ' + Math.floor(seconds / 60) + ':' + ('0' + (seconds % 60)).slice(-2) + (seconds > 180 ? ' – das dauert länger als üblich; die Seite zeigt es, sobald der Agent fertig ist oder abbricht.' : '');
  }
  function renderChat(d) {
    var box = $('msgs'); var atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.textContent = '';
    if (!(d.chat || []).length) box.appendChild(h('div', { class: 'msg system', text: 'Beschreibe die Anforderung. Der Agent liest den Code und kennt die laufenden Aufgaben und Branches.' }));
    (d.chat || []).forEach(function (m) { box.appendChild(h('div', { class: 'msg ' + m.role, text: m.text })); });
    if (atEnd) box.scrollTop = box.scrollHeight;
    updateBusy(d);
    var off = jobOn(d) || d.status === 'queued' || d.status === 'discarded';
    $('send').disabled = off; $('text').disabled = off;
  }
  function renderTicket(d) {
    var box = $('ticket'); box.textContent = '';
    box.appendChild(h('h3', { text: 'User Story' }));
    box.appendChild(h('div', { class: 'story' + (d.story ? '' : ' muted'), text: d.story || 'Noch keine User Story.' }));
    box.appendChild(h('h3', { text: 'Technische Subtasks' }));
    box.appendChild(d.subtasks.length ? h('ol', { class: 'plain' }, d.subtasks.map(function (s) { return h('li', null, [s.title + (s.text ? ' – ' + s.text : '')]); })) : h('div', { class: 'muted', text: 'Noch keine.' }));
    box.appendChild(h('h3', { text: 'Akzeptanzkriterien und Testabdeckung' }));
    box.appendChild(d.acceptance.length ? h('div', null, d.acceptance.map(function (a) {
      var c = a.coverage;
      return h('div', { class: 'ac' }, [h('strong', { text: a.id + ' ' }), a.text + ' ', c ? (c.kind === 'existing' ? badge('Test vorhanden: ' + c.refs.join(', '), 'ok') : badge('Neuer Test: ' + c.newTest, 'info')) : badge('Testabdeckung offen', 'warn')]);
    })) : h('div', { class: 'muted', text: 'Noch keine.' }));
    if (d.gaps && d.gaps.length && ['discussing', 'drafted', 'rework', 'blocked'].indexOf(d.status) >= 0) box.appendChild(h('div', { class: 'gaps' }, ['Für die Verfeinerung fehlt noch:', h('ul', null, d.gaps.map(function (g) { return h('li', { text: g }); }))]));
    if (d.review.findings.length) { box.appendChild(h('h3', { text: 'Review (Runde ' + d.review.rounds + ')' })); box.appendChild(h('ul', { class: 'plain' }, d.review.findings.map(function (f) { return h('li', { text: f }); }))); }
    if (d.taskId) box.appendChild(h('div', { class: 'badge ok', text: 'Übergeben als ' + d.taskId + (d.jira ? ' (Jira)' : ' (lokal)') }));
  }
  function renderActions(d) {
    var box = $('actions'); box.textContent = '';
    var busy = jobOn(d);
    function btn(text, fn, cls, enabled) { box.appendChild(h('button', { type: 'button', class: 'btn ' + (cls || ''), disabled: busy || enabled === false, onclick: fn, text: text })); }
    var run = function (kind) { return function () { draft(['run', kind, d.id]); }; };
    if (d.status === 'discussing') btn('Diskussion beenden → Entwurf erstellen', run('draft'), 'primary', (d.chat || []).length > 0);
    if (['drafted', 'rework', 'blocked'].indexOf(d.status) >= 0) { btn('Verfeinern + Review', run('pipeline'), 'primary'); btn('Nur verfeinern', run('refine')); }
    if (d.status === 'refined') { btn('Review durch Codex', run('review'), 'primary'); }
    if (d.status === 'reviewed') {
      var fit = d.fit || { ok: false, reasons: [] };
      btn('Sofort freigeben', function () { draft(['release', d.id, '--direct']); }, fit.ok ? 'primary' : '', fit.ok);
      btn(d.epic ? 'In Bündel ' + d.epic + ' freigeben' : 'Freigeben (Bündel)', function () { draft(['release', d.id, '--bundle']); });
      if (!fit.ok) box.appendChild(h('span', { class: 'muted', text: 'Nicht sofort: ' + fit.reasons.join('; ') }));
    }
    if (d.status === 'ready') {
      btn('Jetzt übergeben (Jira + Agents)', function () { handover([d.id]); }, 'primary');
      btn('Freigabe zurücknehmen', function () { draft(['status', d.id, 'reviewed']); });
    }
    if (['discarded', 'queued'].indexOf(d.status) < 0) btn('Verwerfen', function () { if (confirm('Entwurf ' + d.id + ' verwerfen?')) draft(['discard', d.id]); }, 'danger');
  }
  function renderDetail() {
    var d = current();
    $('empty').hidden = Boolean(d); $('detail').hidden = !d;
    if (!d) return;
    var st = STATUS[d.status] || [d.status, ''];
    $('title').textContent = d.title || '(ohne Titel)';
    var meta = $('meta'); meta.textContent = '';
    [badge(d.id), badge(MODE[d.mode], 'info'), badge(st[0], st[1])].forEach(function (b) { meta.appendChild(b); });
    if (d.lastError) meta.appendChild(badge('Fehler: ' + d.lastError, 'bad'));
    if (!($('props').contains(document.activeElement))) renderProps(d);
    renderChat(d); renderTicket(d); renderActions(d);
  }
  function render() { renderList(); renderDetail(); }

  function send() {
    var d = current(), text = $('text').value.trim(); if (!d || !text) return;
    $('text').value = '';
    draft(['chat', d.id, text], true);
  }
  $('send').addEventListener('click', send);
  $('text').addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); send(); } });
  function create(mode) {
    var text = $('idea').value.trim(); if (!text) { toast('Bitte zuerst kurz beschreiben, worum es geht.', true); return; }
    $('idea').value = '';
    draft(['new', '--mode', mode, text.slice(0, 120)], true).then(function (j) {
      var m = /(DRAFT-\\d+)/.exec(j.message || ''); if (!m) return;
      select(m[1]); draft(['chat', m[1], text], true);
    });
  }
  $('new-plan').addEventListener('click', function () { create('plan'); });
  $('new-adhoc').addEventListener('click', function () { create('adhoc'); });
  load();
  setInterval(function () { load(); }, 2500);
  setInterval(function () { updateBusy(current()); }, 1000);
})();
`;

export function buildRequirementsHtml({ token, brand, projectName = '', projectRoot = '', language = 'de' }) {
  const config = JSON.stringify({ token }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(brand?.name || 'ardai')} – Anforderungen</title>
<style>${CSS}${PAGE_HEADER_CSS}</style></head><body>
${renderPageHeader({ token, brand, active: 'requirements', language, currentProject: projectName ? { name: projectName, root: projectRoot } : null })}
<div class="layout">
  <aside class="card">
    <strong>Neue Anforderung</strong>
    <div class="compose">
      <textarea id="idea" rows="3" placeholder="Worum geht es? Ein, zwei Sätze genügen."></textarea>
      <div class="row"><button type="button" class="btn primary" id="new-plan" title="Langfristig geplant, wird mit anderen zu einem Epic gebündelt">Plan</button><button type="button" class="btn" id="new-adhoc" title="Akuter Bug oder dringender Änderungswunsch">Ad-hoc</button></div>
    </div>
    <div id="bundles" class="row" style="margin-top:10px"></div>
    <div id="list" class="list"></div>
  </aside>
  <main>
    <div id="empty" class="card muted">Wähle links einen Entwurf oder beschreibe eine neue Anforderung.</div>
    <div id="detail" class="card" hidden>
      <div class="row"><h2 id="title"></h2><span id="meta"></span></div>
      <div id="props" class="row" style="margin-top:10px"></div>
      <div class="cols">
        <section class="chat"><h3 style="margin-top:0">Gespräch</h3><div class="msgs" id="msgs" role="log" aria-live="polite"></div>
          <div class="busy" id="busy" aria-live="polite"></div>
          <div class="compose"><textarea id="text" rows="3" placeholder="Nachricht … (Strg+Enter sendet)"></textarea><div class="row"><button type="button" class="btn primary" id="send">Senden</button></div></div>
        </section>
        <section><h3 style="margin-top:0">Ticket</h3><div id="ticket"></div></section>
      </div>
      <div class="actions" id="actions"></div>
    </div>
  </main>
</div>
<div id="toast" role="status"></div>
<script>window.REQ = ${config};</script>
<script>${SCRIPT}</script>
</body></html>`;
}
