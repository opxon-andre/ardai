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
    usage: 'Nutzungsstatistik', usageHint: 'Wie die Agent-Familien den Code Review Graph, die Embeddings und die übrigen Werkzeuge nutzen, und was Ollama leistet. Gezählt wird ab dem ersten Start mit dieser Statistik; frühere Läufe wurden einmalig aus den Agent-Logs übernommen (Tageszuordnung nach Laufbeginn).',
    usageEmpty: 'Noch keine Daten.', usageSince: 'Daten ab', ranges: { day: '1 Tag', week: '1 Woche', month: '1 Monat' },
    rows: { runs: 'Läufe', graph: 'Code-Review-Graph-Aufrufe', graphShare: 'Anteil an allen Werkzeugaufrufen', search: 'Semantische Suche', hybrid: 'davon mit Embeddings (hybrid)', fts: 'davon nur Volltext (fts)', none: 'davon ohne Treffer', shell: 'Shell-Befehle', edit: 'Dateien ändern', read: 'Lesen und Suchen', web: 'Web', mcp: 'Andere MCP-Werkzeuge', other: 'Sonstige' },
    graphTools: 'Meistgenutzte Graph-Werkzeuge (1 Monat)', ollamaTitle: 'Ollama', ollamaRows: { status: 'Statusabfragen', generate: 'Anfragen (Vorentscheidung, Glätten, Chat)', embedRuns: 'Embedding-Läufe', embedVectors: 'Vektoren berechnet', embedFailed: 'Läufe fehlgeschlagen', embedSkipped: 'Läufe pausiert (Ollama nicht erreichbar)' },
    failedSuffix: 'fehlgeschlagen',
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
    usage: 'Usage statistics', usageHint: 'How the agent families use the code review graph, embeddings and other tools, and what Ollama does. Counting starts with the first run of this statistic; earlier runs were imported once from the agent logs (assigned to the day a run started).',
    usageEmpty: 'No data yet.', usageSince: 'Data since', ranges: { day: '1 day', week: '1 week', month: '1 month' },
    rows: { runs: 'Runs', graph: 'Code review graph calls', graphShare: 'Share of all tool calls', search: 'Semantic search', hybrid: 'with embeddings (hybrid)', fts: 'full text only (fts)', none: 'no match', shell: 'Shell commands', edit: 'File changes', read: 'Reading and searching', web: 'Web', mcp: 'Other MCP tools', other: 'Other' },
    graphTools: 'Most used graph tools (1 month)', ollamaTitle: 'Ollama', ollamaRows: { status: 'Status checks', generate: 'Requests (pre-decision, polish, chat)', embedRuns: 'Embedding runs', embedVectors: 'Vectors computed', embedFailed: 'Runs failed', embedSkipped: 'Runs paused (Ollama not reachable)' },
    failedSuffix: 'failed',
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
  function num(n) { return Number(n || 0).toLocaleString(); }
  function pct(a, b) { return b > 0 ? (100 * a / b).toFixed(0) + ' %' : '–'; }
  function table(head, rows) {
    var t = h('table', {}, [h('thead', {}, [h('tr', {}, [h('th', { text: '' }), h('th', { text: L.ranges.day }), h('th', { text: L.ranges.week }), h('th', { text: L.ranges.month })])]), h('tbody', {}, rows)]);
    if (head) t.insertBefore(h('caption', { text: head, style: 'text-align:left;font-weight:600' }), t.firstChild);
    return t;
  }
  function row(label, vals) { return h('tr', {}, [h('td', { text: label })].concat(vals.map(function (v) { return h('td', { text: v }); }))); }
  function renderUsage(d) {
    var box = $('usage'); box.textContent = '';
    var R = ['day', 'week', 'month'];
    var families = {}; R.forEach(function (r) { Object.keys(d.ranges[r].agents).forEach(function (f) { families[f] = 1; }); });
    var names = Object.keys(families).sort();
    if (!names.length && !Object.keys(d.ranges.month.ollama).length) { box.appendChild(h('p', { class: 'muted', text: L.usageEmpty })); return; }
    names.forEach(function (f) {
      var at = function (r) { return d.ranges[r].agents[f] || { runs: 0, tools: {}, graph: { calls: 0, byTool: {}, search: {} } }; };
      var tools = function (a) { return Object.keys(a.tools).reduce(function (s, k) { return s + a.tools[k]; }, 0); };
      var srch = function (a) { return Object.keys(a.graph.search).reduce(function (s, k) { return s + a.graph.search[k]; }, 0); };
      var rows = [
        row(L.rows.runs, R.map(function (r) { return num(at(r).runs); })),
        row(L.rows.graph, R.map(function (r) { return num(at(r).graph.calls); })),
        row(L.rows.graphShare, R.map(function (r) { var a = at(r); return pct(a.graph.calls, a.graph.calls + tools(a)); })),
        row(L.rows.search, R.map(function (r) { return num(srch(at(r))); })),
        row(L.rows.hybrid, R.map(function (r) { var a = at(r); return num(a.graph.search.hybrid) + ' (' + pct(a.graph.search.hybrid || 0, srch(a)) + ')'; })),
        row(L.rows.fts, R.map(function (r) { return num(at(r).graph.search.fts); })),
        row(L.rows.none, R.map(function (r) { return num(at(r).graph.search.none); }))
      ];
      ['shell', 'edit', 'read', 'web', 'mcp', 'other'].forEach(function (c) { rows.push(row(L.rows[c], R.map(function (r) { return num(at(r).tools[c]); }))); });
      box.appendChild(table(f, rows));
      var by = at('month').graph.byTool, top = Object.keys(by).sort(function (a, b) { return by[b] - by[a]; }).slice(0, 6);
      if (top.length) box.appendChild(h('div', { class: 'muted', text: L.graphTools + ': ' + top.map(function (k) { return k.replace(/_tool$/, '') + ' ' + by[k]; }).join(' · ') }));
    });
    var o = function (r) { return d.ranges[r].ollama || {}; };
    var sum = function (r, k) { var x = o(r); return (x[k + '.ok'] || 0) + (x[k + '.failed'] || 0); };
    var fail = function (r, k) { return o(r)[k + '.failed'] ? ' (' + num(o(r)[k + '.failed']) + ' ' + L.failedSuffix + ')' : ''; };
    var orows = [
      row(L.ollamaRows.status, R.map(function (r) { return num(sum(r, 'status')) + fail(r, 'status'); })),
      row(L.ollamaRows.generate, R.map(function (r) { return num(sum(r, 'generate')) + fail(r, 'generate'); }))
    ];
    ['embedRuns', 'embedVectors', 'embedFailed', 'embedSkipped'].forEach(function (k) { orows.push(row(L.ollamaRows[k], R.map(function (r) { return num(o(r)[k]); }))); });
    box.appendChild(h('div', { style: 'margin-top:12px' }, [table(L.ollamaTitle, orows)]));
    if (d.firstDay) box.appendChild(h('div', { class: 'muted', text: L.usageSince + ': ' + d.firstDay }));
  }
  function loadUsage() { return api('api/usage-stats').then(function (d) { if (d && d.ranges) renderUsage(d); }).catch(function () {}); }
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
  loadUsage(); setInterval(loadUsage, 30000);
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
    <div class="card" style="margin-top:12px"><strong>${esc(L.usage)}</strong><p class="muted">${esc(L.usageHint)}</p><div id="usage"></div></div>
  </main>
</div>
<div id="toast" role="status"></div>
<script>window.OLL = ${config};</script>
<script>${SCRIPT}</script>
</body></html>`;
}
