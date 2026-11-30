// Seite "Einstellungen > Projekte" (GET /projects): Projekte dieses Workers, je Projekt eine Konfigurationsseite (Git, Ticketsystem,
// Branches, freigegebene Agents, Zugangsdaten) und das Anlegen neuer Projekte. Zugangsdaten werden nie angezeigt, nur ob und woher sie
// kommen. Alle dynamischen Inhalte kommen per textContent in die Seite.
import { PAGE_HEADER_CSS, renderPageHeader } from './navigation.mjs';
import { CSS } from './requirements-ui.mjs';

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const LABELS = {
  de: {
    title: 'Projekte', hint: 'Hier stehen die Projekte dieses Workers und alles, was ein Projekt zum Arbeiten braucht: Git-Zugang, Ticketsystem, Branches und die freigegebenen Agents. Zugangsdaten gelten nur für das jeweilige Projekt und liegen als Dateien (nur für den Benutzer lesbar) neben dem Projektordner.',
    list: 'Projekte dieses Workers', open: 'geöffnet', unregistered: 'nicht in der Projektliste', configure: 'Konfigurieren', remove: 'Aus der Liste entfernen', removeAsk: 'Projekt aus der Projektliste entfernen? Die Dateien bleiben bestehen.',
    newTitle: 'Neues Projekt aus einem Git-Repository', name: 'Projektname', remote: 'Git-Adresse (https://…)', gitUser: 'Git-Benutzername', gitToken: 'Git-Token', jiraEmail: 'Jira-E-Mail', jiraToken: 'Jira-Token',
    dir: 'Zielordner (relativ zum Ordner des geöffneten Projekts oder absolut)', create: 'Anlegen und klonen', working: 'Läuft …', existingTitle: 'Vorhandenes Repository eintragen', existingRoot: 'Ordner des Repositories', register: 'Eintragen',
    configTitle: 'Konfiguration', git: 'Git', tracker: 'Ticketsystem', trackerType: 'Typ (z. B. jira)', trackerSite: 'Site / Cloud-ID', trackerUrl: 'Adresse (Jira-Basisadresse)', todoStatus: 'Status „zu erledigen“',
    packages: 'Zusätzliche Systempakete im Image', setup: 'Einrichtung des Arbeitsverzeichnisses', setupCommand: 'Befehl nach dem Auschecken (z. B. npm ci)', setupHint: 'Läuft vor dem Start eines Agenten in seinem Arbeitsverzeichnis, aber nur wenn sich der Befehl oder eine Lock-Datei geändert hat. Gilt nur für diesen Worker und wird nie über die Zentrale verteilt. Schlägt er fehl, startet der Agent trotzdem.',
    branches: 'Branches', baseBranch: 'Basis-Branch', integrationBranch: 'Integrations-Branch', agents: 'Agents für dieses Projekt', credentials: 'Zugangsdaten',
    credHint: 'Leer lassen = unverändert. Neue Werte werden als Datei neben dem Projekt gespeichert und gelten vor den Werten aus der Container-Umgebung.',
    setProject: 'gesetzt (dieses Projekt)', setEnv: 'gesetzt (Umgebung des Containers)', notSet: 'nicht gesetzt', save: 'Speichern', saved: 'Gespeichert.',
    reload: 'Änderungen am geöffneten Projekt wirken nach „Neu laden“ oder einem Neustart.', cloudLink: 'Mit der Zentrale verbunden als Projekt', cloudStatus: { current: 'aktuell', outdated: 'Zentrale hat eine neuere Fassung', conflict: 'lokal geändert und in der Zentrale neuer', ahead: 'lokal geändert, noch nicht gesendet', removed: 'in der Zentrale gelöscht' },
    none: 'Keine Projekte.', pick: 'Projekt wählen, um es zu konfigurieren.',
  },
  en: {
    title: 'Projects', hint: 'The projects of this worker and everything a project needs to work: Git access, ticket system, branches and the enabled agents. Credentials apply to their project only and are stored as files (readable by the user only) next to the project folder.',
    list: 'Projects of this worker', open: 'open', unregistered: 'not in the project list', configure: 'Configure', remove: 'Remove from list', removeAsk: 'Remove the project from the project list? The files stay.',
    newTitle: 'New project from a Git repository', name: 'Project name', remote: 'Git address (https://…)', gitUser: 'Git user name', gitToken: 'Git token', jiraEmail: 'Jira email', jiraToken: 'Jira token',
    dir: 'Target folder (relative to the open project\'s parent folder, or absolute)', create: 'Create and clone', working: 'Working …', existingTitle: 'Add an existing repository', existingRoot: 'Repository folder', register: 'Add',
    configTitle: 'Configuration', git: 'Git', tracker: 'Ticket system', trackerType: 'Type (e.g. jira)', trackerSite: 'Site / cloud ID', trackerUrl: 'Address (Jira base URL)', todoStatus: 'Status "to do"',
    packages: 'Extra system packages in the image', setup: 'Working directory setup', setupCommand: 'Command after checkout (e.g. npm ci)', setupHint: 'Runs in an agent\x27s working directory before it starts, but only when the command or a lock file changed. Applies to this worker only and is never distributed by the center. If it fails, the agent starts anyway.',
    branches: 'Branches', baseBranch: 'Base branch', integrationBranch: 'Integration branch', agents: 'Agents for this project', credentials: 'Credentials',
    credHint: 'Leave empty = unchanged. New values are stored as a file next to the project and take precedence over the container environment.',
    setProject: 'set (this project)', setEnv: 'set (container environment)', notSet: 'not set', save: 'Save', saved: 'Saved.',
    reload: 'Changes to the open project take effect after "Reload" or a restart.', cloudLink: 'Connected to the center as project', cloudStatus: { current: 'up to date', outdated: 'center has a newer version', conflict: 'changed locally and newer in the center', ahead: 'changed locally, not sent yet', removed: 'deleted in the center' },
    none: 'No projects.', pick: 'Pick a project to configure it.',
  },
};

const SCRIPT = String.raw`
(function () {
  var K = window.PRJ, L = K.labels, timer, sel = null, cfgKey = '';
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
  function toast(msg, bad) { var el = $('toast'); el.textContent = msg; el.className = 'show' + (bad ? ' bad' : ''); clearTimeout(timer); timer = setTimeout(function () { el.className = ''; }, 7000); }
  function api(url, opts) {
    opts = opts || {}; opts.headers = Object.assign({ 'X-Orchestrator-Token': K.token, 'Content-Type': 'application/json' }, opts.headers);
    return fetch(url, opts).then(function (r) { if (r.status === 401) { location.assign('login'); throw new Error('login'); } return r.json(); });
  }
  function act(action, body) {
    return api('api/' + action, { method: 'POST', body: JSON.stringify(body || {}) }).then(function (j) { toast(j.message || (j.ok ? 'OK' : 'Fehler'), !j.ok); return j; }).catch(function (e) { toast('Fehler: ' + e, true); return { ok: false }; });
  }
  function field(id, label, value, opts) {
    opts = opts || {};
    return h('div', {}, [h('label', { for: id, text: label }), h('input', { id: id, type: opts.type || 'text', value: value || '', placeholder: opts.placeholder || '', autocomplete: opts.type === 'password' ? 'new-password' : 'off', spellcheck: 'false' })]);
  }
  function credState(s) { return s && s.set ? (s.source === 'environment' ? L.setEnv : L.setProject) : L.notSet; }

  function renderList(d) {
    var root = $('plist'); root.textContent = '';
    if (!d.projects.length) { root.appendChild(h('p', { class: 'muted', text: L.none })); return; }
    d.projects.forEach(function (p) {
      root.appendChild(h('div', { class: 'row' }, [
        h('strong', { text: p.name }), p.current ? h('span', { class: 'badge ok', text: L.open }) : null, !p.registered ? h('span', { class: 'badge', text: L.unregistered }) : null,
        h('span', { class: 'muted', text: ' ' + p.root }),
        h('button', { type: 'button', class: 'btn' + (sel === p.id ? ' primary' : ''), text: L.configure, onclick: function () { sel = p.id; cfgKey = ''; loadConfig(); } }),
        p.current || !p.registered ? null : h('button', { type: 'button', class: 'btn', text: L.remove, onclick: function () { if (confirm(L.removeAsk)) act('project-unregister', { id: p.id }).then(function () { if (sel === p.id) { sel = null; $('pconfig').textContent = ''; } loadList(true); }); } }),
      ]));
    });
    var dir = $('n-dir'); if (dir && !dir.value && !dir.dataset.touched) dir.placeholder = d.base;
    K.base = d.base;
  }
  function loadList(force) {
    if (!force && document.activeElement && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
    return api('api/projects-config').then(function (d) { if (d && d.projects) renderList(d); }).catch(function () {});
  }

  function renderConfig(s) {
    var root = $('pconfig'); root.textContent = '';
    var o = s.open || {}, t = o.tracker || {}, c = s.credentials || {};
    var agents = h('div', {}, s.agents.map(function (a) {
      return h('label', { class: 'switch-row' }, [h('input', { type: 'checkbox', 'data-agent': a.name, checked: a.enabled }), h('span', { text: ' ' + a.name + ' (' + a.family + ')' })]);
    }));
    var kids = [
      h('h3', { text: L.configTitle + ': ' + s.name }), h('div', { class: 'muted', text: s.root }),
      s.cloud && s.cloud.id ? h('div', { class: 'muted', text: L.cloudLink + ' · Revision ' + s.cloud.revision + ' · ' + (L.cloudStatus[s.cloud.status || 'current'] || '') }) : null,
      h('h4', { text: L.git }), field('c-remote', L.remote, o.remote),
      field('c-gituser', L.gitUser, c.gitUsername, { placeholder: 'git' }),
      field('c-gittoken', L.gitToken + ' (' + credState(c.gitToken) + ')', '', { type: 'password' }),
      h('h4', { text: L.branches }), field('c-base', L.baseBranch, o.baseBranch), field('c-integ', L.integrationBranch, o.integrationBranch),
      h('h4', { text: L.tracker }), field('c-ttype', L.trackerType, t.type), field('c-tsite', L.trackerSite, t.site), field('c-turl', L.trackerUrl, t.baseUrl), field('c-ttodo', L.todoStatus, t.todoStatus),
      field('c-jemail', L.jiraEmail + ' (' + credState(c.jiraEmail) + ')', '', { type: 'text' }), field('c-jtoken', L.jiraToken + ' (' + credState(c.jiraToken) + ')', '', { type: 'password' }),
      h('p', { class: 'muted', text: L.credHint }),
      h('h4', { text: L.setup }), field('c-setup', L.setupCommand, (s.local && s.local.setup && s.local.setup.command) || '', { placeholder: 'npm ci' }), h('p', { class: 'muted', text: L.setupHint }),
      h('h4', { text: L.agents }), agents,
      s.current ? h('p', { class: 'muted', text: L.reload }) : null,
      h('div', { class: 'row', style: 'margin-top:8px' }, [h('button', { type: 'button', class: 'btn primary', id: 'c-save', text: L.save, onclick: function () { saveConfig(s); } })]),
    ];
    kids.forEach(function (k) { if (k) root.appendChild(k); });
    root.className = 'card'; root.style.marginTop = '12px';
  }
  function loadConfig() {
    if (!sel) { $('pconfig').textContent = ''; return; }
    return api('api/project-settings?id=' + encodeURIComponent(sel)).then(function (s) {
      if (!s || s.ok === false) { toast((s && s.message) || 'Fehler', true); return; }
      var key = JSON.stringify(s); if (key === cfgKey) return; cfgKey = key; renderConfig(s);
    }).catch(function () {});
  }
  function saveConfig(s) {
    var agents = {}; document.querySelectorAll('[data-agent]').forEach(function (el) { agents[el.getAttribute('data-agent')] = el.checked; });
    var b = $('c-save'); b.disabled = true;
    act('project-settings-save', {
      id: s.id, remote: $('c-remote').value, baseBranch: $('c-base').value, integrationBranch: $('c-integ').value,
      tracker: { type: $('c-ttype').value, site: $('c-tsite').value, baseUrl: $('c-turl').value, todoStatus: $('c-ttodo').value }, agents: agents, setup: $('c-setup').value,
      credentials: { gitUsername: $('c-gituser').value, gitToken: $('c-gittoken').value, jiraEmail: $('c-jemail').value, jiraToken: $('c-jtoken').value },
    }).then(function (j) { b.disabled = false; if (j.ok) { cfgKey = ''; loadConfig(); } });
  }

  function newForm() {
    var root = $('pnew');
    var dirInput = field('n-dir', L.dir, '');
    dirInput.querySelector('input').addEventListener('input', function (e) { e.target.dataset.touched = '1'; });
    var name = field('n-name', L.name, '');
    name.querySelector('input').addEventListener('input', function (e) { var d = $('n-dir'); if (d && !d.dataset.touched) d.value = e.target.value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-'); });
    root.appendChild(h('h3', { text: L.newTitle }));
    [name, field('n-remote', L.remote, ''), field('n-gituser', L.gitUser, '', { placeholder: 'git' }), field('n-gittoken', L.gitToken, '', { type: 'password' }),
      field('n-jemail', L.jiraEmail, ''), field('n-jtoken', L.jiraToken, '', { type: 'password' }), dirInput].forEach(function (k) { root.appendChild(k); });
    root.appendChild(h('div', { class: 'row', style: 'margin-top:8px' }, [h('button', { type: 'button', class: 'btn primary', id: 'n-go', text: L.create, onclick: function () {
      var b = $('n-go'); b.disabled = true; b.textContent = L.working;
      act('project-create', { name: $('n-name').value, remote: $('n-remote').value, dir: $('n-dir').value, credentials: { gitUsername: $('n-gituser').value, gitToken: $('n-gittoken').value, jiraEmail: $('n-jemail').value, jiraToken: $('n-jtoken').value } })
        .then(function (j) { b.disabled = false; b.textContent = L.create; if (j.ok) { ['n-name', 'n-remote', 'n-gituser', 'n-gittoken', 'n-jemail', 'n-jtoken', 'n-dir'].forEach(function (id) { $(id).value = ''; }); loadList(true); } });
    } })]));
    var ex = $('pexisting');
    ex.appendChild(h('h3', { text: L.existingTitle }));
    ex.appendChild(field('e-root', L.existingRoot, '')); ex.appendChild(field('e-name', L.name, ''));
    ex.appendChild(h('div', { class: 'row', style: 'margin-top:8px' }, [h('button', { type: 'button', class: 'btn', text: L.register, onclick: function () {
      act('project-register', { root: $('e-root').value, name: $('e-name').value }).then(function (j) { if (j.ok) { $('e-root').value = ''; $('e-name').value = ''; loadList(true); } });
    } })]));
  }

  newForm(); loadList(true);
  setInterval(function () { if (!document.hidden) { loadList(false); if (sel && !(document.activeElement && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName))) loadConfig(); } }, 15000);
})();
`;

export function buildProjectsHtml({ token, brand, projectName = '', projectRoot = '', language = 'de', extraPackages = '' }) {
  const L = LABELS[language === 'en' ? 'en' : 'de'];
  const config = JSON.stringify({ token, labels: L }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="${language === 'en' ? 'en' : 'de'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(brand?.name || 'ardai')} – ${esc(L.title)}</title>
<style>${CSS}${PAGE_HEADER_CSS}
#pconfig label,#pnew label,#pexisting label{display:block;margin-top:8px}#pconfig input[type=text],#pconfig input[type=password],#pnew input,#pexisting input{width:100%;max-width:38em}
#pconfig h4{margin:14px 0 2px}.switch-row{display:flex;gap:6px;align-items:center;margin-top:4px}
</style></head><body>
${renderPageHeader({ token, brand, active: 'projects', language, currentProject: projectName ? { name: projectName, root: projectRoot } : null })}
<p class="muted">${esc(L.hint)}</p>
${extraPackages ? `<p class="muted">${esc(L.packages)}: ${esc(extraPackages)}</p>` : ''}
<div class="card"><strong>${esc(L.list)}</strong><div id="plist" class="list"></div></div>
<div id="pconfig"></div>
<div class="card" style="margin-top:12px" id="pnew"></div>
<div class="card" style="margin-top:12px" id="pexisting"></div>
<div id="toast" role="status"></div>
<script>window.PRJ = ${config};</script>
<script>${SCRIPT}</script>
</body></html>`;
}
