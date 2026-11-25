// Seiten für ardai cloud: Zentrale ("Steuerung", "Worker") und der Reiter "Cloud" am Worker. Alle dynamischen Inhalte kommen per
// textContent in die Seite (nie als HTML), Daten per GET api/cloud, Aktionen per POST api/<aktion> mit dem Token im Header.
import { PAGE_HEADER_CSS, renderPageHeader } from '../navigation.mjs';
import { CSS } from '../requirements-ui.mjs';

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const LABELS = {
  de: {
    jobs: 'Steuerung', workers: 'Worker', projects: 'Projekte', centerTitle: 'ardai cloud',
    queue: 'Warteschlange', queueIntro: 'Tickets, die Worker nacheinander ziehen („wer zuerst kommt“). Ein Worker mit freiem Agenten bekommt das erste passende Ticket seines Projekts reserviert; kein Ticket läuft auf zwei Workern. Fällt ein Worker aus, bleibt die Reservierung bestehen, bis du sie übergibst.',
    qProject: 'Projekt', qKeys: 'Ticket-Schlüssel (einer pro Zeile oder mit Komma getrennt)', qPrefer: 'Bevorzugte Agent-Familie (optional, z. B. claude)', qAdd: 'Einreihen', qNone: 'Die Warteschlange ist leer.', qNoProject: 'Noch kein angenommenes Projekt.',
    qStates: { queued: 'wartet', claimed: 'reserviert', done: 'fertig', failed: 'fehlgeschlagen', stopped: 'gestoppt' }, qColKey: 'Ticket', qColState: 'Zustand', qColWorker: 'Worker', qColSince: 'Seit', qColPrefer: 'Familie', qColHandoff: 'Handoff',
    qHandOver: 'Übergeben', qHandOverAsk: 'Reservierung entziehen? Das Ticket kommt zurück in die Schlange; der Worker bricht ab, sobald er sich meldet.', qRequeue: 'Wieder einreihen', qRemove: 'Entfernen',
    pullLabel: 'Tickets aus der Warteschlange der Zentrale ziehen', pullHint: 'Aus: dieser Worker arbeitet wie bisher nur an eigenen Aufgaben. An: er zieht bei freiem Agenten das nächste Ticket des geöffneten Projekts (nur wenn das Projekt aktuell und angenommen ist, der Worker nicht pausiert ist).', pullClaims: 'Reservierte Tickets',
    pendingTitle: 'Eingereicht, wartet auf Annahme', acceptedTitle: 'Angenommene Projekte', accept: 'Annehmen', reject: 'Ablehnen', rejectAsk: 'Eingereichtes Projekt ablehnen? Es wird entfernt.', acceptGo: 'Annehmen', sentBy: 'Gesendet von', pendingAtCenter: 'wartet auf Annahme in der Zentrale', acceptHint: 'Das Passwort wird nur zur Prüfung verwendet und nicht gespeichert. Es beweist, dass das Paket lesbar ist.', noPending: 'Nichts eingereicht.',
    projectsIntro: 'Projekte, die Worker an die Zentrale gesendet haben. Die Zugangsdaten (Git, Jira) liegen hier nur verschlüsselt; das Passwort kennt allein, wer das Projekt gesendet hat. Löschen entfernt das Projekt nur aus der Zentrale, die Worker behalten ihre Kopie.',
    noProjects: 'Noch kein Projekt in der Zentrale.', colRevision: 'Revision', colBy: 'Zuletzt von', colRemote: 'Git-Remote', colSecrets: 'Zugangsdaten', colLocal: 'Hier', yes: 'ja', no: 'nein', delete: 'Löschen',
    deleteAsk: 'Projekt aus der Zentrale löschen? Worker behalten ihre lokale Kopie, sie lässt sich aber nicht mehr aktualisieren.',
    thisProject: 'Dieses Projekt', inCenter: 'In der Zentrale: Revision', notSent: 'Noch nicht an die Zentrale gesendet.', withSecrets: 'Zugangsdaten mitsenden', noSecrets: 'Keine Zugangsdaten erkannt (Git-Token oder Jira fehlen auf diesem Worker); gesendet werden nur die Projektdaten.',
    password: 'Passwort', passwordHint: 'Schützt die Zugangsdaten (mindestens 12 Zeichen). Ohne dieses Passwort lässt sich das Projekt nicht importieren; es wird nirgends gespeichert.', suggest: 'Vorschlagen', send: 'An die Zentrale senden',
    centerProjects: 'Projekte in der Zentrale', importBtn: 'Importieren', importDir: 'Zielordner (relativ zum Ordner dieses Projekts oder absolut)', importGo: 'Importieren und klonen', cancel: 'Abbrechen', localHere: 'bereits hier', working: 'Läuft …',
    importHint: 'Der Import klont das Repository mit den übertragenen Zugangsdaten, legt sie als Dateien neben dem Projekt ab und trägt das Projekt in die Projektliste ein.',
    projStatus: { current: 'aktuell', outdated: 'Zentrale ist neuer', conflict: 'Konflikt: lokal geändert, Zentrale neuer', ahead: 'lokal geändert, nicht gesendet', removed: 'in der Zentrale gelöscht' },
    updateBtn: 'Zentrale übernehmen', updateAsk: 'Die Fassung der Zentrale übernehmen? Lokale Änderungen an Branches, Ticketsystem und Agents dieses Projekts gehen verloren.', colWorkers: 'Worker', staleTag: 'veraltet',
    colTicket: 'Ticket', colTitle: 'Titel', colProject: 'Projekt', colWorker: 'Worker', colStatus: 'Status', colAgent: 'Agent', colBranch: 'Branch', colAge: 'Stand',
    noJobs: 'Noch keine Aufgaben gemeldet.', noWorkers: 'Noch kein Worker verbunden.', all: 'alle', groupBy: 'Gruppieren', none: 'keine', byWorker: 'nach Worker', byProject: 'nach Projekt', filter: 'Status',
    states: { idle: 'Erreichbar, keine Aufgaben', working: 'Arbeitet an Aufgaben', attention: 'Wartet auf eine Antwort', paused: 'Pausiert (zieht nichts Neues)', problem: 'Problem gemeldet', unreachable: 'Nicht erreichbar', blocked: 'Geblockt' },
    cmdPause: 'Pausieren', cmdResume: 'Fortsetzen', cmdStop: 'Laufende Aufgaben stoppen', cmdDisconnect: 'Trennen', stopAsk: 'Alle laufenden Aufgaben dieses Workers stoppen? Der Stand wird gesichert, die Aufgaben können später fortgesetzt werden.', disconnectCmdAsk: 'Worker trennen? Er arbeitet weiter, meldet sich aber nicht mehr bei der Zentrale und muss neu gekoppelt werden.',
    lastCommand: 'Letzter Befehl', cmdWaiting: 'wartet auf den Worker', pausedHere: 'Pausiert: dieser Worker startet nichts Neues.', resumeHere: 'Fortsetzen',
    lastSeen: 'Zuletzt gesehen', version: 'Version', agents: 'Agents', trackers: 'Ticketsysteme', projects: 'Projekte', running: 'Läuft', capacity: 'Kapazität', problems: 'Probleme', openQuestions: 'Offene Fragen', events: 'Letzte Ereignisse',
    pair: 'Worker verbinden', pairHint: 'Erzeugt einen Kopplungscode (10 Minuten gültig, einmalig). Im Worker unter „Cloud“ die Adresse dieser Zentrale und den Code eingeben.',
    code: 'Kopplungscode', remove: 'Entfernen', removeAsk: 'Worker entfernen? Er verliert die Verbindung und muss neu gekoppelt werden.', ago: 'vor', sec: 's', min: 'min', h: 'h', never: 'nie',
    staleRow: 'Letzter bekannter Stand (Worker nicht erreichbar)', intro: 'Hier laufen die Meldungen der Worker zusammen. Die Zentrale zeigt den Stand und führt selbst keine Aufgaben aus.',
    // Worker
    cloudTitle: 'Cloud', cloudInfo: 'Hier kann dieser Worker mit einer privaten ardai cloud (Zentrale) verbunden werden. Dafür muss eine ardai-Zentrale installiert sein: dasselbe Image mit ARDAI_ROLE=central, Anleitung und compose-Vorlage unter deploy/central/ im ardai-Verzeichnis. Der Worker bleibt auch verbunden eigenständig arbeitsfähig und behält seinen MCP-Zugang.',
    centerUrl: 'Adresse der Zentrale', connect: 'Verbinden', disconnect: 'Trennen', disconnectAsk: 'Verbindung zur Zentrale trennen?', refreshNow: 'Jetzt melden', connected: 'Verbunden mit', notConnected: 'Nicht verbunden',
    codeHint: 'Den Code erzeugt ein angemeldeter Mensch in der Zentrale unter „Worker“ → „Worker verbinden“.', workerName: 'Name dieses Workers', lastOk: 'Letzte erfolgreiche Meldung', lastError: 'Letzter Fehler',
    insecure: 'Unverschlüsselte Verbindung (http://): Token und Daten laufen im Klartext durchs Netz. Bitte https:// verwenden.',
    revoked: 'Die Zentrale hat die Verbindung widerrufen. Bitte neu verbinden.', reportsInfo: 'Gemeldet werden: Fähigkeiten beim Verbinden, alle 60 Sekunden der Stand, alle 180 Sekunden die Aufgabenliste, Zustandswechsel sofort. Zugangsdaten und Tickettexte werden nicht übertragen.',
  },
  en: {
    jobs: 'Control', workers: 'Workers', projects: 'Projects', centerTitle: 'ardai cloud',
    queue: 'Queue', queueIntro: 'Tickets that workers pull one after another ("first come, first served"). A worker with a free agent gets the first matching ticket of its project reserved; no ticket runs on two workers. If a worker fails the reservation stays until you hand it over.',
    qProject: 'Project', qKeys: 'Ticket keys (one per line or comma separated)', qPrefer: 'Preferred agent family (optional, e.g. claude)', qAdd: 'Add to queue', qNone: 'The queue is empty.', qNoProject: 'No accepted project yet.',
    qStates: { queued: 'waiting', claimed: 'reserved', done: 'done', failed: 'failed', stopped: 'stopped' }, qColKey: 'Ticket', qColState: 'State', qColWorker: 'Worker', qColSince: 'Since', qColPrefer: 'Family', qColHandoff: 'Handoff',
    qHandOver: 'Hand over', qHandOverAsk: 'Withdraw the reservation? The ticket goes back to the queue; the worker stops as soon as it reports.', qRequeue: 'Queue again', qRemove: 'Remove',
    pullLabel: 'Pull tickets from the center\'s queue', pullHint: 'Off: this worker works on its own tasks only, as before. On: with a free agent it pulls the next ticket of the open project (only if the project is current and accepted and the worker is not paused).', pullClaims: 'Reserved tickets',
    pendingTitle: 'Submitted, waiting for acceptance', acceptedTitle: 'Accepted projects', accept: 'Accept', reject: 'Reject', rejectAsk: 'Reject the submitted project? It will be removed.', acceptGo: 'Accept', sentBy: 'Sent by', pendingAtCenter: 'waiting for acceptance at the center', acceptHint: 'The password is only used for verification and is not stored. It proves the package is readable.', noPending: 'Nothing submitted.',
    projectsIntro: 'Projects workers have sent to the center. Credentials (Git, Jira) are stored here encrypted only; the password is known only to whoever sent the project. Deleting removes the project from the center only, workers keep their copy.',
    noProjects: 'No project in the center yet.', colRevision: 'Revision', colBy: 'Last by', colRemote: 'Git remote', colSecrets: 'Credentials', colLocal: 'Here', yes: 'yes', no: 'no', delete: 'Delete',
    deleteAsk: 'Delete this project from the center? Workers keep their local copy, but it can no longer be updated.',
    thisProject: 'This project', inCenter: 'In the center: revision', notSent: 'Not sent to the center yet.', withSecrets: 'Send credentials too', noSecrets: 'No credentials found (Git token or Jira missing on this worker); only the project data is sent.',
    password: 'Password', passwordHint: 'Protects the credentials (at least 12 characters). Without it the project cannot be imported; it is stored nowhere.', suggest: 'Suggest', send: 'Send to the center',
    centerProjects: 'Projects in the center', importBtn: 'Import', importDir: 'Target folder (relative to this project\'s parent folder, or absolute)', importGo: 'Import and clone', cancel: 'Cancel', localHere: 'already here', working: 'Working …',
    importHint: 'Importing clones the repository with the transferred credentials, stores them as files next to the project and adds the project to the project list.',
    projStatus: { current: 'up to date', outdated: 'center is newer', conflict: 'conflict: changed locally, center newer', ahead: 'changed locally, not sent', removed: 'deleted in the center' },
    updateBtn: 'Take the center version', updateAsk: 'Take the center version? Local changes to branches, ticket system and agents of this project are lost.', colWorkers: 'Workers', staleTag: 'outdated',
    colTicket: 'Ticket', colTitle: 'Title', colProject: 'Project', colWorker: 'Worker', colStatus: 'Status', colAgent: 'Agent', colBranch: 'Branch', colAge: 'As of',
    noJobs: 'No tasks reported yet.', noWorkers: 'No worker connected yet.', all: 'all', groupBy: 'Group', none: 'none', byWorker: 'by worker', byProject: 'by project', filter: 'Status',
    states: { idle: 'Reachable, no tasks', working: 'Working on tasks', attention: 'Waiting for an answer', paused: 'Paused (takes nothing new)', problem: 'Problem reported', unreachable: 'Unreachable', blocked: 'Blocked' },
    cmdPause: 'Pause', cmdResume: 'Resume', cmdStop: 'Stop running tasks', cmdDisconnect: 'Disconnect', stopAsk: 'Stop all running tasks of this worker? Progress is saved, tasks can be resumed later.', disconnectCmdAsk: 'Disconnect this worker? It keeps working but no longer reports to the center and must be paired again.',
    lastCommand: 'Last command', cmdWaiting: 'waiting for the worker', pausedHere: 'Paused: this worker starts nothing new.', resumeHere: 'Resume',
    lastSeen: 'Last seen', version: 'Version', agents: 'Agents', trackers: 'Ticket systems', projects: 'Projects', running: 'Running', capacity: 'Capacity', problems: 'Problems', openQuestions: 'Open questions', events: 'Recent events',
    pair: 'Connect worker', pairHint: 'Creates a pairing code (valid 10 minutes, single use). Enter this center\'s address and the code in the worker under "Cloud".',
    code: 'Pairing code', remove: 'Remove', removeAsk: 'Remove this worker? It loses the connection and must be paired again.', ago: '', sec: 's ago', min: 'min ago', h: 'h ago', never: 'never',
    staleRow: 'Last known state (worker unreachable)', intro: 'The workers\' reports come together here. The center shows the state and does not run tasks itself.',
    cloudTitle: 'Cloud', cloudInfo: 'Connect this worker to a private ardai cloud (center). A center must be installed first: the same image with ARDAI_ROLE=central; instructions and a compose template are in deploy/central/ of the ardai directory. A connected worker keeps working on its own and keeps its MCP access.',
    centerUrl: 'Center address', connect: 'Connect', disconnect: 'Disconnect', disconnectAsk: 'Disconnect from the center?', refreshNow: 'Report now', connected: 'Connected to', notConnected: 'Not connected',
    codeHint: 'A signed-in person creates the code in the center under "Workers" → "Connect worker".', workerName: 'Name of this worker', lastOk: 'Last successful report', lastError: 'Last error',
    insecure: 'Unencrypted connection (http://): token and data cross the network in clear text. Please use https://.',
    revoked: 'The center revoked the connection. Please connect again.', reportsInfo: 'Reported: capabilities when connecting, the state every 60 seconds, the task list every 180 seconds, state changes immediately. Credentials and ticket texts are not transmitted.',
  },
};

const EXTRA_CSS = `
.st{display:inline-block;min-width:1.4em;text-align:center;font-weight:700}
.st-idle{color:#1a7f37}.st-working{color:#0969da}.st-problem,.st-paused{color:#9a6700}.st-attention{color:#8250df}.st-unreachable,.st-blocked{color:#cf222e}
tr.stale td{opacity:.55}
.worker-card{margin-bottom:12px}.worker-card dl{display:grid;grid-template-columns:max-content 1fr;gap:2px 12px;margin:8px 0}.worker-card dt{color:var(--muted,#666)}
.pair-code{font-size:1.8em;letter-spacing:.12em}
.proj-table{width:100%;border-collapse:collapse;margin:8px 0}.proj-table th,.proj-table td{padding:5px 8px;text-align:left;border-bottom:1px solid rgba(128,128,128,.3);vertical-align:top}
.proj-form{margin:8px 0}.proj-form input[type=text],.proj-form input[type=password]{width:100%;max-width:34em}
`;

const SCRIPT = String.raw`
(function () {
  var K = window.CLD, L = K.labels, timer, last = '';
  var $ = function (id) { return document.getElementById(id); };
  var SYMBOL = { idle: '\u2714', working: '\u2714', paused: '\u23F8', attention: '\u2753', problem: '\u26A0', unreachable: '\u2757', blocked: '\u26D4' };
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
  function act(action, body) {
    return api('api/' + action, { method: 'POST', body: JSON.stringify(body || {}) }).then(function (j) {
      if (!j.ok) toast(j.message || 'Fehler', true); else if (j.message) toast(j.message); load(); return j;
    }).catch(function (e) { toast('Fehler: ' + e, true); });
  }
  function age(iso) {
    var t = Date.parse(iso); if (!isFinite(t)) return L.never;
    var s = Math.max(0, Math.round((Date.now() - t) / 1000));
    var v = s < 90 ? s + ' ' + L.sec : s < 5400 ? Math.round(s / 60) + ' ' + L.min : Math.round(s / 3600) + ' ' + L.h;
    return (L.ago ? L.ago + ' ' : '') + v;
  }
  function stateBadge(state) { return h('span', { class: 'st st-' + state, title: L.states[state] || state, text: SYMBOL[state] || '?' }); }

  // ---- Zentrale: Steuerung ----
  function renderJobs(d) {
    var root = $('jobs'); root.textContent = '';
    var fs = $('f-status').value, gb = $('f-group').value;
    var rows = d.jobs.filter(function (j) { return !fs || j.status === fs; });
    if (!rows.length) { root.appendChild(h('p', { class: 'muted', text: L.noJobs })); return; }
    var groups = {};
    rows.forEach(function (j) { var key = gb === 'worker' ? j.worker : gb === 'project' ? (j.project || '-') : ''; (groups[key] = groups[key] || []).push(j); });
    Object.keys(groups).sort().forEach(function (key) {
      if (key) root.appendChild(h('h3', { text: key }));
      var head = h('tr', {}, [L.colTicket, L.colTitle, L.colProject, L.colWorker, L.colStatus, L.colAgent, L.colBranch, L.colAge].map(function (c) { return h('th', { text: c }); }));
      var body = groups[key].map(function (j) {
        var stale = j.workerState === 'unreachable';
        return h('tr', { class: stale ? 'stale' : '', title: stale ? L.staleRow : '' }, [
          h('td', { text: j.id }), h('td', { text: j.title }), h('td', { text: j.project }),
          h('td', {}, [stateBadge(j.workerState), ' ' + j.worker]), h('td', { text: j.status }), h('td', { text: j.agent }), h('td', { text: j.branch }),
          h('td', { class: 'muted', text: age(j.since || j.dataAt) }),
        ]);
      });
      root.appendChild(h('div', { class: 'scroll' }, [h('table', {}, [h('thead', {}, [head]), h('tbody', {}, body)])]));
    });
    var statuses = {}; d.jobs.forEach(function (j) { statuses[j.status] = 1; });
    var sel = $('f-status'), cur = sel.value; if (sel.options.length - 1 !== Object.keys(statuses).length) {
      sel.textContent = ''; sel.appendChild(h('option', { value: '', text: L.all }));
      Object.keys(statuses).sort().forEach(function (s) { sel.appendChild(h('option', { value: s, text: s })); }); sel.value = cur;
    }
  }

  // ---- Zentrale: Worker ----
  function renderWorkers(d) {
    var root = $('workers'); root.textContent = '';
    if (!d.workers.length) { root.appendChild(h('p', { class: 'muted', text: L.noWorkers })); return; }
    d.workers.forEach(function (w) {
      var caps = w.capabilities || { agents: [], trackers: [], projects: [], families: {} };
      var dl = h('dl', {}, []);
      function row(k, v) { if (v === '' || v == null) return; dl.appendChild(h('dt', { text: k })); dl.appendChild(h('dd', { text: v })); }
      row(L.lastSeen, age(w.lastSeenAt)); row(L.version, w.version);
      row(L.agents, Object.keys(caps.families || {}).map(function (f) { return f + ' \u00D7' + caps.families[f]; }).join(', '));
      row(L.trackers, (caps.trackers || []).map(function (t) { return t.type + (t.site ? ' (' + t.site + ')' : ''); }).join(', '));
      row(L.projects, (caps.projects || []).map(function (p) { return p.name + (p.ticketKey ? ' [' + p.ticketKey + ']' : ''); }).join(', '));
      row(L.running, ((w.status && w.status.running) || []).map(function (r) { return r.task + ' (' + (r.agent || '?') + ')'; }).join(', '));
      var cap = (w.status && w.status.capacity) || {};
      row(L.capacity, Object.keys(cap).map(function (f) { return f + ': ' + (cap[f].fiveHourPercent != null ? cap[f].fiveHourPercent + '% / 5h' : '') + (cap[f].weekPercent != null ? ' ' + cap[f].weekPercent + '% / Woche' : ''); }).join('; '));
      row(L.problems, ((w.status && w.status.problems) || []).join('; '));
      row(L.openQuestions, ((w.status && w.status.questions) || []).map(function (q) { return q.id + (q.task ? ' (' + q.task + ')' : ''); }).join(', '));
      var lc = w.lastCommand;
      row(L.lastCommand, lc ? ({ pause: L.cmdPause, resume: L.cmdResume, 'stop-tasks': L.cmdStop, disconnect: L.cmdDisconnect }[lc.type] || lc.type) + ': ' + (lc.ackAt ? (lc.ok ? 'ok' : 'Fehler') + (lc.message ? ' \u2013 ' + lc.message : '') : lc.ok === false ? lc.message : L.cmdWaiting) + ' (' + age(lc.sentAt) + ')' : '');
      function cmd(type, label, ask) { return h('button', { type: 'button', class: 'btn', text: label, onclick: function () { if (ask && !confirm(ask)) return; act('cloud-command', { id: w.id, type: type }); } }); }
      var ev = (w.events || []).slice(0, 5).map(function (e) { return h('div', { class: 'muted', text: age(e.at) + ' \u00B7 ' + e.kind + (e.task ? ' ' + e.task : '') + (e.text ? ': ' + e.text : '') }); });
      root.appendChild(h('div', { class: 'card worker-card' }, [
        h('div', { class: 'row' }, [stateBadge(w.state), h('strong', { text: ' ' + w.name }), h('span', { class: 'muted', text: ' ' + (L.states[w.state] || '') + (w.state === 'problem' && w.status && w.status.problems && w.status.problems.length ? ': ' + w.status.problems.slice(0, 2).join('; ') : '') + (w.state === 'attention' ? ' (' + w.status.questions.length + ')' : '') }),
          w.status && w.status.paused ? cmd('resume', L.cmdResume) : cmd('pause', L.cmdPause), cmd('stop-tasks', L.cmdStop, L.stopAsk), cmd('disconnect', L.cmdDisconnect, L.disconnectCmdAsk),
          h('button', { type: 'button', class: 'btn', text: L.remove, onclick: function () { if (confirm(L.removeAsk)) act('cloud-remove', { id: w.id }); } })]),
        dl, ev.length ? h('div', {}, [h('div', { class: 'muted', text: L.events })].concat(ev)) : null,
      ]));
    });
  }
  function pairInit() {
    var b = $('pair'); if (!b) return;
    b.addEventListener('click', function () {
      api('api/cloud-pair-code', { method: 'POST', body: '{}' }).then(function (j) {
        if (!j.ok) return toast(j.message || 'Fehler', true);
        var box = $('pair-box'); box.textContent = '';
        box.appendChild(h('div', { class: 'muted', text: L.code }));
        box.appendChild(h('code', { class: 'pair-code', text: j.data.code }));
      });
    });
  }

  // ---- Zentrale: Warteschlange ----
  var Q = { last: '', built: false };
  function renderQueue(d) {
    var form = $('queue-form');
    if (!Q.built || Q.projects !== JSON.stringify(d.projects)) {
      Q.built = true; Q.projects = JSON.stringify(d.projects); form.textContent = '';
      if (!d.projects.length) form.appendChild(h('p', { class: 'muted', text: L.qNoProject }));
      else {
        var sel = h('select', { id: 'q-project' }, d.projects.map(function (p) { return h('option', { value: p.id, text: p.name }); }));
        form.appendChild(h('div', { class: 'card', style: 'margin-bottom:12px' }, [
          h('label', { for: 'q-project', text: L.qProject }), sel,
          h('label', { for: 'q-keys', text: L.qKeys }), h('textarea', { id: 'q-keys', rows: '3', style: 'width:100%;max-width:34em', spellcheck: 'false' }),
          h('label', { for: 'q-prefer', text: L.qPrefer }), h('input', { id: 'q-prefer', type: 'text', style: 'max-width:14em' }),
          h('div', { class: 'row', style: 'margin-top:8px' }, [h('button', { type: 'button', class: 'btn primary', text: L.qAdd, onclick: function () {
            act('cloud-queue-add', { project: $('q-project').value, keys: $('q-keys').value, prefer: $('q-prefer').value }).then(function (j) { if (j && j.ok) $('q-keys').value = ''; load(); });
          } })]),
        ]));
      }
    }
    var key = JSON.stringify(d.entries); if (key === Q.last) return; Q.last = key;
    var root = $('queue-list'); root.textContent = '';
    if (!d.entries.length) { root.appendChild(h('p', { class: 'muted', text: L.qNone })); return; }
    var rows = d.entries.map(function (e, i) {
      var who = e.claim ? e.claim.workerName + ' \u00B7 ' + age(e.claim.seenAt) : '';
      var buttons = [];
      if (e.state === 'claimed') buttons.push(h('button', { type: 'button', class: 'btn', text: L.qHandOver, onclick: function () { if (confirm(L.qHandOverAsk)) act('cloud-queue-handover', { id: e.id }); } }));
      if (e.state === 'failed' || e.state === 'stopped') buttons.push(h('button', { type: 'button', class: 'btn', text: L.qRequeue, onclick: function () { act('cloud-queue-requeue', { id: e.id }); } }));
      if (e.state !== 'claimed') buttons.push(h('button', { type: 'button', class: 'btn', text: L.qRemove, onclick: function () { act('cloud-queue-remove', { id: e.id }); } }));
      return h('tr', {}, [h('td', { text: String(i + 1) }), h('td', {}, [h('strong', { text: e.key })]), h('td', { text: e.projectName }), h('td', {}, [h('span', { class: 'badge' + (e.state === 'failed' ? ' bad' : e.state === 'done' ? ' ok' : ''), text: L.qStates[e.state] || e.state })]),
        h('td', { text: who }), h('td', { text: e.prefer || '' }), h('td', { text: 'E' + e.epoch }),
        h('td', { class: 'muted', text: e.handoff ? age(e.handoff.at) + (e.handoff.commit ? ' · ' + e.handoff.commit.slice(0, 8) : '') : '' }), h('td', {}, buttons)]);
    });
    root.appendChild(h('table', { class: 'proj-table' }, [h('thead', {}, [h('tr', {}, ['#', L.qColKey, L.qProject, L.qColState, L.qColWorker, L.qColPrefer, '', L.qColHandoff, ''].map(function (t) { return h('th', { text: t }); }))]), h('tbody', {}, rows)]));
  }

  // ---- Zentrale: Projekte ----
  var CP = { sel: null, last: '' };
  function renderPending(root, pending) {
    root.appendChild(h('h3', { text: L.pendingTitle }));
    if (!pending.length) { root.appendChild(h('p', { class: 'muted', text: L.noPending })); return; }
    pending.forEach(function (p) {
      var box = h('div', { class: 'card', style: 'margin-bottom:8px' }, [
        h('div', { class: 'row' }, [h('strong', { text: p.name }), h('span', { class: 'muted', text: ' ' + L.sentBy + ' ' + (p.updatedBy && p.updatedBy.name || '?') + ', ' + age(p.updatedAt) }),
          h('span', { class: 'muted', text: ' \u00B7 ' + (p.remote || '') + ' \u00B7 ' + L.colSecrets + ': ' + (p.hasSecrets ? L.yes : L.no) })]),
      ]);
      if (CP.sel === p.id) {
        box.appendChild(p.hasSecrets ? h('div', {}, [h('label', { for: 'a-pw', text: L.password }), h('input', { id: 'a-pw', type: 'password', autocomplete: 'off', style: 'max-width:30em' }), h('p', { class: 'muted', text: L.acceptHint })]) : null);
        box.appendChild(h('div', { class: 'row' }, [
          h('button', { type: 'button', class: 'btn primary', text: L.acceptGo, onclick: function () { act('cloud-project-accept', { id: p.id, password: $('a-pw') ? $('a-pw').value : '' }).then(function (j) { if (j && j.ok) CP.sel = null; CP.last = ''; load(); }); } }),
          h('button', { type: 'button', class: 'btn', text: L.cancel, onclick: function () { CP.sel = null; CP.last = ''; load(); } })]));
      } else {
        box.appendChild(h('div', { class: 'row', style: 'margin-top:6px' }, [
          h('button', { type: 'button', class: 'btn primary', text: L.accept, onclick: function () { CP.sel = p.id; CP.last = ''; load(); } }),
          h('button', { type: 'button', class: 'btn', text: L.reject, onclick: function () { if (confirm(L.rejectAsk)) act('cloud-project-reject', { id: p.id }); } })]));
      }
      root.appendChild(box);
    });
  }
  function renderCenterProjects(d) {
    var root = $('projects-center');
    var key = JSON.stringify([d, CP.sel]); if (key === CP.last) return;
    if (root.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    CP.last = key; root.textContent = '';
    renderPending(root, d.projects.filter(function (p) { return p.status === 'pending'; }));
    root.appendChild(h('h3', { text: L.acceptedTitle }));
    d = { projects: d.projects.filter(function (p) { return p.status !== 'pending'; }) };
    if (!d.projects.length) { root.appendChild(h('p', { class: 'muted', text: L.noProjects })); return; }
    var head = h('tr', {}, [L.colTitle, L.colRevision, L.colBy, L.colRemote, L.colSecrets, L.colWorkers, ''].map(function (t) { return h('th', { text: t }); }));
    var rows = d.projects.map(function (p) {
      return h('tr', {}, [h('td', {}, [h('strong', { text: p.name })]), h('td', { text: String(p.revision) }), h('td', { text: (p.updatedBy && p.updatedBy.name || '?') + ', ' + age(p.updatedAt) }),
        h('td', { text: p.remote || '' }), h('td', { text: p.hasSecrets ? L.yes : L.no }),
        h('td', {}, (p.workers || []).map(function (w) { return h('div', { class: w.revision < p.revision || w.status === 'conflict' ? 'badge bad' : 'muted', text: w.name + ' · ' + w.revision + (w.revision < p.revision ? ' (' + L.staleTag + ')' : '') + (w.status === 'conflict' ? ' (' + L.projStatus.conflict + ')' : '') }); })),
        h('td', {}, [h('button', { type: 'button', class: 'btn', text: L.delete, onclick: function () { if (confirm(L.deleteAsk)) act('cloud-project-delete', { id: p.id }); } })])]);
    });
    root.appendChild(h('table', { class: 'proj-table' }, [h('thead', {}, [head]), h('tbody', {}, rows)]));
  }

  // ---- Worker: Projekte (senden und importieren) ----
  var P = { sel: null, last: '', data: null };
  function passphrase() { var a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = new Uint8Array(20), s = '', i; crypto.getRandomValues(b); for (i = 0; i < 20; i++) { s += a[b[i] % 32]; if (i % 5 === 4 && i < 19) s += '-'; } return s; }
  function pwField(id) {
    var input = h('input', { id: id, type: 'password', autocomplete: 'new-password', spellcheck: 'false' });
    return h('div', { class: 'row' }, [input, h('button', { type: 'button', class: 'btn', text: L.suggest, onclick: function () { input.value = passphrase(); input.type = 'text'; } })]);
  }
  function renderProjects(s, d) {
    var root = $('projects'); if (!root) return;
    var key = JSON.stringify([s.project, d, P.sel]); if (key === P.last) return;
    if (root.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    P.last = key; root.textContent = '';
    var info = s.project || {}, has = info.has || {};
    var secretsText = (has.git ? 'Git' : '') + (has.git && has.jira ? ' + ' : '') + (has.jira ? 'Jira' : '');
    root.appendChild(h('h2', { text: L.projects }));
    root.appendChild(h('div', { class: 'card' }, [
      h('div', { class: 'row' }, [h('strong', { text: L.thisProject + ': ' + (info.name || '') })]),
      h('div', { class: 'muted', text: info.link ? L.inCenter + ' ' + info.link.revision + ' (' + age(info.link.syncedAt) + ')' + (info.link.centerStatus === 'pending' ? ' \u2013 ' + L.pendingAtCenter : '') : L.notSent }),
      secretsText ? h('label', {}, [h('input', { id: 'p-sec', type: 'checkbox', checked: true }), ' ' + L.withSecrets + ' (' + secretsText + ')']) : h('div', { class: 'muted', text: L.noSecrets }),
      h('label', { for: 'p-pw', text: L.password }), pwField('p-pw'), h('p', { class: 'muted', text: L.passwordHint }),
      h('div', { class: 'row' }, [h('button', { type: 'button', class: 'btn primary', text: L.send, onclick: function () {
        act('cloud-project-send', { password: $('p-pw').value, includeSecrets: !$('p-sec') || $('p-sec').checked }).then(function () { P.last = ''; });
      } })]),
    ]));
    root.appendChild(h('h3', { text: L.centerProjects }));
    if (!(d.projects || []).length) { root.appendChild(h('p', { class: 'muted', text: L.noProjects })); return; }
    var rows = d.projects.map(function (p) {
      return h('tr', {}, [h('td', {}, [h('strong', { text: p.name })]), h('td', { text: String(p.revision) }), h('td', { text: (p.updatedBy && p.updatedBy.name || '?') + ', ' + age(p.updatedAt) }),
        h('td', { text: p.hasSecrets ? L.yes : L.no }),
        h('td', {}, [p.status === 'pending' ? h('span', { class: 'muted', text: L.pendingAtCenter }) : p.local ? h('span', {}, [h('span', { class: 'muted', text: L.localHere + ': ' + (L.projStatus[p.local.status] || '') + ' ' }), p.local.status === 'outdated' || p.local.status === 'conflict' ? h('button', { type: 'button', class: 'btn', text: L.updateBtn, onclick: function () { if (p.local.status === 'outdated' || confirm(L.updateAsk)) act('cloud-project-update', { id: p.id }).then(function () { P.last = ''; loadProjects(K.data); }); } }) : null]) : h('button', { type: 'button', class: 'btn', text: L.importBtn, onclick: function () { P.sel = p.id; P.last = ''; renderProjects(s, d); } })])]);
    });
    root.appendChild(h('table', { class: 'proj-table' }, [h('thead', {}, [h('tr', {}, [L.colTitle, L.colRevision, L.colBy, L.colSecrets, ''].map(function (t) { return h('th', { text: t }); }))]), h('tbody', {}, rows)]));
    var sel = d.projects.filter(function (p) { return p.id === P.sel; })[0];
    if (sel) {
      root.appendChild(h('div', { class: 'card proj-form' }, [
        h('strong', { text: L.importBtn + ': ' + sel.name }), h('p', { class: 'muted', text: L.importHint }),
        h('label', { for: 'i-dir', text: L.importDir }), h('input', { id: 'i-dir', type: 'text', value: sel.suggestedDir || '' }),
        sel.hasSecrets ? h('label', { for: 'i-pw', text: L.password }) : null, sel.hasSecrets ? h('input', { id: 'i-pw', type: 'password', autocomplete: 'off' }) : null,
        h('div', { class: 'row', style: 'margin-top:8px' }, [
          h('button', { type: 'button', class: 'btn primary', id: 'i-go', text: L.importGo, onclick: function () {
            var b = $('i-go'); b.disabled = true; b.textContent = L.working;
            act('cloud-project-import', { id: sel.id, dir: $('i-dir').value, password: $('i-pw') ? $('i-pw').value : '' }).then(function (j) { if (j && j.ok) P.sel = null; P.last = ''; loadProjects(K.data); });
          } }),
          h('button', { type: 'button', class: 'btn', text: L.cancel, onclick: function () { P.sel = null; P.last = ''; renderProjects(s, d); } })]),
      ]));
    }
  }
  function loadProjects(s) {
    var root = $('projects'); if (!root || !s) return;
    if (!s.connected) { root.textContent = ''; P.last = ''; return; }
    api('api/cloud-projects').then(function (d) {
      if (!d || d.ok === false) { if (root.contains(document.activeElement)) return; root.textContent = ''; root.appendChild(h('p', { class: 'badge bad', text: (d && d.message) || '' })); P.last = ''; return; }
      renderProjects(s, d);
    }).catch(function () {});
  }

  // ---- Worker: Reiter Cloud ----
  function renderLink(s) {
    var root = $('link'); var keep = document.activeElement && root.contains(document.activeElement) ? document.activeElement.id : ''; var kept = keep ? document.activeElement.value : null;
    root.textContent = '';
    if (s.connected) {
      root.appendChild(h('div', { class: 'card' }, [
        h('div', { class: 'row' }, [h('span', { class: 'badge ok', text: L.connected }), h('strong', { text: ' ' + s.url })]),
        s.insecure ? h('div', { class: 'badge bad', text: L.insecure }) : null,
        h('div', { class: 'muted', text: L.workerName + ': ' + s.name }),
        h('div', { class: 'muted', text: L.lastOk + ': ' + (s.lastOkAt ? age(s.lastOkAt) : L.never) }),
        s.lastError ? h('div', { class: 'badge bad', text: L.lastError + ': ' + s.lastError }) : null,
        h('label', { class: 'switch-row', style: 'margin-top:8px' }, [h('input', { type: 'checkbox', id: 'pull', checked: s.pull, onchange: function (ev) { act('cloud-pull', { enabled: ev.target.checked }); } }), h('span', { text: ' ' + L.pullLabel })]),
        h('div', { class: 'muted', text: L.pullHint }),
        (s.claims || []).length ? h('div', { class: 'muted', text: L.pullClaims + ': ' + s.claims.map(function (c) { return c.key; }).join(', ') }) : null,
        s.paused ? h('div', { class: 'row' }, [h('span', { class: 'badge', text: L.pausedHere }), h('button', { type: 'button', class: 'btn primary', text: L.resumeHere, onclick: function () { act('cloud-resume', {}); } })]) : null,
        h('div', { class: 'row', style: 'margin-top:8px' }, [
          h('button', { type: 'button', class: 'btn', text: L.refreshNow, onclick: function () { act('cloud-connect', { refresh: true }); } }),
          h('button', { type: 'button', class: 'btn', text: L.disconnect, onclick: function () { if (confirm(L.disconnectAsk)) act('cloud-disconnect', {}); } })]),
      ]));
      return;
    }
    if (s.revoked) root.appendChild(h('p', { class: 'badge bad', text: L.revoked }));
    root.appendChild(h('div', { class: 'card' }, [
      h('div', { class: 'row' }, [h('span', { class: 'badge', text: L.notConnected })]),
      h('label', { for: 'c-url', text: L.centerUrl }), h('input', { id: 'c-url', type: 'url', placeholder: 'https://ardai.example.com', value: s.url || '' }),
      h('label', { for: 'c-code', text: L.code }), h('input', { id: 'c-code', type: 'text', autocomplete: 'off', placeholder: 'ABCD-EFGH', maxlength: '9' }),
      h('p', { class: 'muted', text: L.codeHint }),
      s.lastError ? h('div', { class: 'badge bad', text: s.lastError }) : null,
      h('div', { class: 'row' }, [h('button', { type: 'button', class: 'btn primary', text: L.connect, onclick: function () {
        act('cloud-connect', { url: $('c-url').value, code: $('c-code').value });
      } })]),
    ]));
    if (keep && $(keep)) { $(keep).value = kept; $(keep).focus(); }
  }

  function render(d) {
    if (K.view === 'jobs') renderJobs(d); else if (K.view === 'workers') renderWorkers(d); else renderLink(d);
  }
  function load() {
    if (K.view === 'queue') return api('api/cloud-queue').then(function (d) { if (d && d.ok !== false) renderQueue(d); }).catch(function () {});
    if (K.view === 'projects') return api('api/cloud-projects').then(function (d) { if (d && d.ok !== false) renderCenterProjects(d); }).catch(function () {});
    return api('api/cloud').then(function (d) {
      if (!d || d.ok === false) return;
      if (K.view === 'link') { K.data = d; loadProjects(d); }
      var j = JSON.stringify(d); var typing = document.activeElement && /^(INPUT|SELECT)$/.test(document.activeElement.tagName);
      if (j !== last || K.view !== 'link') { if (!(typing && K.view === 'link' && j === last)) { last = j; K.data = d; render(d); } }
    }).catch(function () {});
  }
  ['f-status', 'f-group'].forEach(function (id) { var el = $(id); if (el) el.addEventListener('change', function () { render(K.data); }); });
  pairInit(); load();
  setInterval(function () { if (!document.hidden) load(); }, K.view === 'link' ? 10000 : 5000);
  setInterval(function () { if (K.data && K.view !== 'link') render(K.data); }, 30000);
})();
`;

const shellHead = (title, token, view, L, language) => `<!doctype html>
<html lang="${language === 'en' ? 'en' : 'de'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${CSS}${PAGE_HEADER_CSS}${EXTRA_CSS}</style></head><body>`;
const shellTail = (token, view, L) => `<div id="toast" role="status"></div>
<script>window.CLD = ${JSON.stringify({ token, view, labels: L }).replace(/</g, '\\u003c')};</script>
<script>${SCRIPT}</script></body></html>`;

// Zentrale: eigene, schlanke Kopfzeile (Steuerung, Worker); die Navigation des Workers passt hier nicht.
export function buildCenterHtml({ token, view = 'jobs', brand, language = 'de' }) {
  const L = LABELS[language === 'en' ? 'en' : 'de'];
  const q = `?t=${encodeURIComponent(token || '')}`;
  const nav = [['jobs', './', L.jobs], ['workers', 'workers', L.workers], ['projects', 'projects', L.projects], ['queue', 'queue', L.queue]]
    .map(([id, href, label]) => `<a href="${href}${esc(q)}"${id === view ? ' aria-current="page"' : ''}>${esc(label)}</a>`).join('');
  const body = view === 'queue'
    ? `<p class="muted">${esc(L.queueIntro)}</p><div id="queue-form"></div><div id="queue-list"></div>`
    : view === 'projects'
    ? `<p class="muted">${esc(L.projectsIntro)}</p><div id="projects-center"></div>`
    : view === 'workers'
    ? `<p class="muted">${esc(L.pairHint)}</p><div class="row"><button type="button" class="btn primary" id="pair">${esc(L.pair)}</button></div><div id="pair-box" style="margin:8px 0"></div><div id="workers"></div>`
    : `<p class="muted">${esc(L.intro)}</p><div class="row"><label>${esc(L.filter)} <select id="f-status"><option value="">${esc(L.all)}</option></select></label>
<label>${esc(L.groupBy)} <select id="f-group"><option value="worker">${esc(L.byWorker)}</option><option value="project">${esc(L.byProject)}</option><option value="">${esc(L.none)}</option></select></label></div><div id="jobs"></div>`;
  return `${shellHead(`${brand?.name || 'ardai'} – ${L.centerTitle}`, token, view, L, language)}
<header class="page-head"><div class="page-brand"><h1>${esc(L.centerTitle)}</h1></div><!--ardai-logout--></header>
<nav class="site-nav" aria-label="${language === 'en' ? 'Main navigation' : 'Hauptnavigation'}">${nav}</nav>
${body}
${shellTail(token, view, L)}`;
}

// Worker: Reiter "Cloud" (Verbindung zur Zentrale).
export function buildCloudHtml({ token, brand, projectName = '', projectRoot = '', language = 'de' }) {
  const L = LABELS[language === 'en' ? 'en' : 'de'];
  return `${shellHead(`${brand?.name || 'ardai'} – ${L.cloudTitle}`, token, 'link', L, language)}
${renderPageHeader({ token, brand, active: 'cloud', language, currentProject: projectName ? { name: projectName, root: projectRoot } : null })}
<p class="muted">${esc(L.cloudInfo)}</p><p class="muted">${esc(L.reportsInfo)}</p>
<div id="link" style="margin-top:12px"></div>
<div id="projects" style="margin-top:16px"></div>
${shellTail(token, 'link', L)}`;
}
