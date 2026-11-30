// Seite "Einstellungen > Ollama" (GET /settings): Verbindung zu Ollama, installierte Modelle, Modellzuordnung je Teilaufgabe
// mit Verfügbarkeit und Rückfall. Alle dynamischen Inhalte kommen per textContent in die Seite.
import { PAGE_HEADER_CSS, renderPageHeader } from './navigation.mjs';
import { CSS } from './requirements-ui.mjs';

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const LABELS = {
  de: {
    title: 'Ollama', hint: 'Ollama ist optional. Ohne erreichbares Ollama bleibt alles wie bisher; jede Teilaufgabe fällt dann auf den bisherigen Weg zurück. Die Einstellungen gelten nur für diese Instanz. Auch die Embeddings des Code Review Graph (semantische Codesuche, spart Agenten viele Lesezugriffe und Tokens) laufen über diese Ollama-Adresse; das Embedding-Modell muss installiert sein. Ist CRG_OPENAI_BASE_URL in der Umgebung gesetzt, gilt diese Umgebung statt dessen.',
    connection: 'Verbindung', enabled: 'Ollama verwenden', url: 'Adresse', urlLocked: 'Durch ARDAI_OLLAMA_URL festgelegt.', keepAlive: 'Modell im Speicher halten (keep_alive)',
    keepAliveHint: 'Nach dieser Zeit wird das Modell entladen, z. B. 2m. Auf einer CPU-Maschine kurz halten.', save: 'Speichern', test: 'Verbindung prüfen',
    reachable: 'erreichbar', unreachable: 'nicht erreichbar', off: 'abgeschaltet', cpu: 'Läuft ohne GPU (nur CPU): große Modelle antworten langsam und belegen viel Arbeitsspeicher.',
    models: 'Installierte Modelle', noModels: 'Keine Modelle (Ollama nicht erreichbar).', loaded: 'geladen', size: 'Größe',
    tasks: 'Aufgaben', task: 'Aufgabe', model: 'Modell', status: 'Status', active: 'aktiv', available: 'verfügbar', fallback: 'Rückfall',
    names: { triage: 'Vorentscheidung blockierender Fragen (nur Vorschläge)', polish: 'Kommentartexte glätten', chat: 'Chat (braucht ein Modell mit Werkzeugunterstützung)', embed: 'Embeddings des Code Review Graph (semantische Codesuche der Agents)' },
    saved: 'Gespeichert.', saving: 'Wird gespeichert …', custom: 'anderes Modell …',
  },
  en: {
    title: 'Ollama', hint: 'Ollama is optional. Without a reachable Ollama everything works as before; each task then falls back to its previous path. These settings apply to this instance only.',
    connection: 'Connection', enabled: 'Use Ollama', url: 'Address', urlLocked: 'Fixed by ARDAI_OLLAMA_URL.', keepAlive: 'Keep model in memory (keep_alive)',
    keepAliveHint: 'The model is unloaded after this time, e.g. 2m. Keep it short on a CPU-only machine.', save: 'Save', test: 'Check connection',
    reachable: 'reachable', unreachable: 'not reachable', off: 'switched off', cpu: 'Running without a GPU (CPU only): large models answer slowly and use a lot of memory.',
    models: 'Installed models', noModels: 'No models (Ollama not reachable).', loaded: 'loaded', size: 'Size',
    tasks: 'Tasks', task: 'Task', model: 'Model', status: 'Status', active: 'active', available: 'available', fallback: 'Fallback',
    names: { triage: 'Pre-decision of blocking questions (suggestions only)', polish: 'Polish comment texts', chat: 'Chat (needs a model with tool support)', embed: 'Embeddings of the code review graph (semantic code search for agents)' },
    saved: 'Saved.', saving: 'Saving …', custom: 'other model …',
  },
};

const SCRIPT = String.raw`
(function () {
  var K = window.OLL, L = K.labels, timer, data = null;
  var $ = function (id) { return document.getElementById(id); };
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') el.textContent = attrs[k]; else if (k.indexOf('on') === 0) el.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] != null && attrs[k] !== false) el.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c != null) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }
  function toast(msg, bad) { var el = $('toast'); el.textContent = msg; el.className = 'show' + (bad ? ' bad' : ''); clearTimeout(timer); timer = setTimeout(function () { el.className = ''; }, 6000); }
  function api(url, opts) {
    opts = opts || {}; opts.headers = Object.assign({ 'X-Orchestrator-Token': K.token, 'Content-Type': 'application/json' }, opts.headers);
    return fetch(url, opts).then(function (r) { if (r.status === 401) { location.assign('login'); throw new Error('login'); } return r.json(); });
  }
  function render(d) {
    data = d;
    var badge = $('state'); badge.textContent = !d.enabled ? L.off : d.reachable ? L.reachable : L.unreachable + (d.error ? ' (' + d.error + ')' : '');
    badge.className = 'badge ' + (!d.enabled ? '' : d.reachable ? 'ok' : 'bad');
    $('cpu').hidden = !(d.reachable && d.cpuOnly);
    var form = $('conn');
    if (document.activeElement && form.contains(document.activeElement)) { /* Eingabe nicht überschreiben */ } else {
      $('enabled').checked = d.enabled; $('url').value = d.url || ''; $('keepAlive').value = d.keepAlive || '';
    }
    $('url').disabled = d.urlLocked; $('url-note').hidden = !d.urlLocked;
    var models = $('models'); models.textContent = '';
    if (!d.models.length) models.appendChild(h('p', { class: 'muted', text: L.noModels }));
    else d.models.forEach(function (m) {
      var on = d.loaded.some(function (x) { return x.name === m.name; });
      models.appendChild(h('div', { class: 'row' }, [h('strong', { text: m.name }), h('span', { class: 'muted', text: ' ' + m.parameters + ' · ' + m.sizeGB + ' GB' }), on ? h('span', { class: 'badge ok', text: L.loaded }) : null]));
    });
    var body = $('tasks'); body.textContent = '';
    d.tasks.forEach(function (t) {
      var list = 'models-' + t.name;
      var sel = h('input', { type: 'text', id: 'model-' + t.name, value: t.model, list: list, 'aria-label': L.model, style: 'min-width:16em' });
      var dl = h('datalist', { id: list }, d.models.map(function (m) { return h('option', { value: m.name }); }));
      var on = h('input', { type: 'checkbox', id: 'on-' + t.name, 'aria-label': L.active }); on.checked = t.enabled;
      var state = t.available ? h('span', { class: 'badge ok', text: L.available }) : h('span', { class: 'badge bad', text: L.fallback }, []);
      var row = h('tr', {}, [h('td', { text: L.names[t.name] || t.name }), h('td', {}, [sel, dl]), h('td', {}, [on]), h('td', {}, [state, t.available ? null : h('div', { class: 'muted', text: t.reason })])]);
      body.appendChild(row);
    });
  }
  function load(refresh) {
    return api('api/ollama' + (refresh ? '?refresh=1' : '')).then(function (d) { if (d && d.tasks) { var j = JSON.stringify(d); if (refresh || j !== K.last) { K.last = j; render(d); } } }).catch(function () {});
  }
  function save() {
    toast(L.saving);
    var tasks = {};
    (data ? data.tasks : []).forEach(function (t) { tasks[t.name] = { model: $('model-' + t.name).value, enabled: $('on-' + t.name).checked }; });
    var body = { enabled: $('enabled').checked, keepAlive: $('keepAlive').value, tasks: tasks };
    if (!data || !data.urlLocked) body.url = $('url').value;
    return api('api/ollama-settings', { method: 'POST', body: JSON.stringify(body) }).then(function (j) {
      toast(j.ok ? L.saved : (j.message || 'Fehler'), !j.ok); if (j.ok) load(true);
    }).catch(function (e) { toast('Fehler: ' + e, true); });
  }
  $('conn').addEventListener('submit', function (ev) { ev.preventDefault(); save(); });
  $('test').addEventListener('click', function () { load(true); });
  load(true); setInterval(load, 10000);
})();
`;

export function buildSettingsHtml({ token, brand, projectName = '', projectRoot = '', language = 'de' }) {
  const L = LABELS[language === 'en' ? 'en' : 'de'];
  const config = JSON.stringify({ token, labels: L, last: '' }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="${language === 'en' ? 'en' : 'de'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(brand?.name || 'ardai')} – ${esc(L.title)}</title>
<style>${CSS}${PAGE_HEADER_CSS}</style></head><body>
${renderPageHeader({ token, brand, active: 'settings', language, currentProject: projectName ? { name: projectName, root: projectRoot } : null })}
<p class="muted">${esc(L.hint)}</p>
<div class="layout">
  <aside class="card">
    <strong>${esc(L.connection)}</strong> <span id="state" class="badge"></span>
    <form id="conn" class="compose">
      <label class="switch-row"><input type="checkbox" id="enabled"><span>${esc(L.enabled)}</span></label>
      <label for="url">${esc(L.url)}</label><input type="text" id="url" placeholder="http://localhost:11434" autocomplete="off">
      <div id="url-note" class="muted" hidden>${esc(L.urlLocked)}</div>
      <label for="keepAlive">${esc(L.keepAlive)}</label><input type="text" id="keepAlive" placeholder="2m" autocomplete="off">
      <div class="muted">${esc(L.keepAliveHint)}</div>
      <div class="row"><button type="submit" class="btn primary">${esc(L.save)}</button><button type="button" class="btn" id="test">${esc(L.test)}</button></div>
    </form>
    <p id="cpu" class="muted" hidden>${esc(L.cpu)}</p>
  </aside>
  <main>
    <div class="card"><strong>${esc(L.tasks)}</strong>
      <table><thead><tr><th>${esc(L.task)}</th><th>${esc(L.model)}</th><th>${esc(L.active)}</th><th>${esc(L.status)}</th></tr></thead><tbody id="tasks"></tbody></table>
    </div>
    <div class="card" style="margin-top:12px"><strong>${esc(L.models)}</strong><div id="models" class="list"></div></div>
  </main>
</div>
<div id="toast" role="status"></div>
<script>window.OLL = ${config};</script>
<script>${SCRIPT}</script>
</body></html>`;
}
