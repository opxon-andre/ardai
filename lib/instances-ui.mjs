// Seite "Instanzen" (GET /instances): bekannte ardai-Instanzen, Token je Gegenstelle, geplante Übergabe
// ("Feierabend") und Holen von einer anderen Instanz. Alle dynamischen Inhalte kommen per textContent in die Seite.
import { PAGE_HEADER_CSS, renderPageHeader } from './navigation.mjs';
import { CSS } from './requirements-ui.mjs';

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const LABELS = {
  de: {
    centralHint: 'Im Zentralmodus werden hier nur Gegenstellen verwaltet. Aufgabenübertragungen weiterhin auf den Workern ausführen.', title: 'Instanzen', hint: 'Die Liste liegt im Repository und kommt per git auf alle Geräte. Tokens stehen nie in Git, sondern nur auf diesem Gerät.',
    add: 'Instanz eintragen', name: 'Name', url: 'Adresse (https://…)', addBtn: 'Eintragen', none: 'Noch keine Instanz eingetragen.',
    self: 'diese Instanz', token: 'Token gesetzt', noToken: 'Token fehlt', setToken: 'Token setzen', handover: 'Übergeben, sobald möglich', pull: 'Jetzt holen', remove: 'Entfernen',
    tokenPrompt: 'API-Token der Gegenstelle (ARDAI_API_TOKEN):', removeAsk: 'Instanz aus der Liste entfernen?',
    handoverAsk: 'Es werden keine neuen Aufgaben mehr gestartet. Sobald kein Agent mehr läuft, werden alle offenen Aufgaben und Entwürfe an die Instanz übergeben und hier gesperrt. Fortfahren?',
    pullAsk: 'Aufgaben und Entwürfe jetzt von dieser Instanz holen? Dort werden die offenen Aufgaben gesperrt.',
    planned: 'Übergabe geplant an', waiting: 'wartet auf laufende Agenten', agents: 'Agent(en) laufen noch', retry: 'nächster Versuch', cancel: 'Abbrechen und weiterarbeiten',
    last: 'Letzte Übergabe', error: 'Fehler', gitHint: 'Einträge werden direkt im Git-Remote gespeichert und stehen allen Geräten zur Verfügung.',
    refresh: 'Liste aktualisieren', refreshing: 'Liste wird aus Git geholt …', saving: 'Wird gespeichert und gepusht …',
    modalTitle: 'Dort laufen noch Aufgaben', modalText: 'Die Aufgaben laufen auf der anderen Instanz. Wie soll übertragen werden?',
    optStop: 'Laufende Aufgaben beenden und sofort übertragen', optStopHint: 'Dort wird alles beendet (Arbeit bleibt auf den Branches) und gleich hierher verschoben.',
    optFollow: 'Auf laufende Aufgaben warten und danach übertragen', optFollowHint: 'Dort startet nichts Neues mehr. Was fertig ist, kommt sofort hierher; sobald die nächste Aufgabe fertig ist, wieder, bis nichts mehr läuft.',
    reachable: 'erreichbar', unreachable: 'nicht erreichbar', checking: 'wird geprüft …', recheck: 'Klicken, um erneut zu prüfen', addAnyway: 'Trotzdem eintragen?', closeLabel: 'Abbrechen',
    close: 'Abbrechen', follow: 'Fortlaufende Übernahme von', followSteps: 'Schritte', followDone: 'übernommen', followCancel: 'Übernahme abbrechen', working: 'Wird ausgeführt …',
  },
  en: {
    centralHint: 'Central mode manages connections here. Continue transferring work directly on the workers.', title: 'Instances', hint: 'The list lives in the repository and reaches every device through git. Tokens never go into git; they stay on this device.',
    add: 'Add instance', name: 'Name', url: 'Address (https://…)', addBtn: 'Add', none: 'No instance listed yet.',
    self: 'this instance', token: 'token set', noToken: 'token missing', setToken: 'Set token', handover: 'Hand over when possible', pull: 'Pull now', remove: 'Remove',
    tokenPrompt: 'API token of the other side (ARDAI_API_TOKEN):', removeAsk: 'Remove this instance from the list?',
    handoverAsk: 'No new tasks will be started. Once no agent is running, all open tasks and drafts are handed over to that instance and locked here. Continue?',
    pullAsk: 'Pull tasks and drafts from this instance now? Its open tasks will be locked there.',
    planned: 'Handover planned to', waiting: 'waiting for running agents', agents: 'agent(s) still running', retry: 'next attempt', cancel: 'Cancel and keep working',
    last: 'Last handover', error: 'Error', gitHint: 'Entries are stored directly in the Git remote and are available to all devices.',
    refresh: 'Refresh list', refreshing: 'Fetching the list from Git …', saving: 'Saving and pushing …',
    modalTitle: 'Tasks are still running there', modalText: 'The tasks run on the other instance. How should they be transferred?',
    optStop: 'Stop running tasks and transfer immediately', optStopHint: 'Everything there is stopped (work stays on the branches) and moved here right away.',
    optFollow: 'Wait for running tasks, then transfer', optFollowHint: 'Nothing new starts there. Finished work comes here immediately, and again whenever the next task finishes, until nothing runs any more.',
    reachable: 'reachable', unreachable: 'not reachable', checking: 'checking …', recheck: 'Click to check again', addAnyway: 'Add it anyway?', closeLabel: 'Cancel',
    close: 'Cancel', follow: 'Continuous transfer from', followSteps: 'steps', followDone: 'transferred', followCancel: 'Cancel transfer', working: 'Working …',
  },
};

const SCRIPT = `
(function () {
  var K = window.INST, L = K.labels, last = '', timer;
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
  function toast(msg, bad) { var el = $('toast'); el.textContent = msg; el.className = 'show' + (bad ? ' bad' : ''); clearTimeout(timer); timer = setTimeout(function () { el.className = ''; }, 9000); }
  function api(url, opts) {
    opts = opts || {}; opts.headers = Object.assign({ 'X-Orchestrator-Token': K.token, 'Content-Type': 'application/json' }, opts.headers);
    return fetch(url, opts).then(function (r) { if (r.status === 401) { location.assign('login'); throw new Error('login'); } return r.json(); });
  }
  function act(action, body, quiet) {
    return api('api/' + action, { method: 'POST', body: JSON.stringify(body || {}) }).then(function (j) {
      if (!quiet || !j.ok) toast(j.message || (j.ok ? 'OK' : 'Fehler'), !j.ok);
      last = ''; load(); return j;
    }).catch(function (e) { toast('Fehler: ' + e, true); });
  }
  // Erreichbarkeit als Knopf: Klick prüft sofort erneut. Grün = ardai antwortet (auch ohne Token), rot = nicht erreichbar,
  // gelb = ardai antwortet, aber es gibt einen Hinweis (z. B. MCP aus, Host-Name abgelehnt).
  function status(i) {
    var r = i.reachability, kind = !r ? '' : !r.reachable ? 'bad' : (r.hostBlocked || !r.mcp) ? 'warn' : 'ok';
    var label = i.checking && !r ? L.checking : !r ? L.checking : r.reachable ? L.reachable : L.unreachable;
    var b = h('button', { type: 'button', class: 'badge ' + kind, text: (i.checking ? '… ' : '') + label, title: (r ? r.detail + ' · ' : '') + L.recheck, 'aria-label': label + '. ' + L.recheck,
      style: 'cursor:pointer;font:inherit;font-size:11px', onclick: function () { b.disabled = true; act('instance-probe', { id: i.id }); } });
    return b;
  }
  function render(d) {
    var plan = d.transfer, follow = d.follow, box = $('plan'); box.textContent = ''; box.hidden = d.centralMode || (!plan && !d.lastTransfer && !follow);
    $('list-error').textContent = d.listError || ''; $('list-error').hidden = !d.listError;
    if (follow) {
      box.appendChild(h('div', {}, [h('strong', { text: L.follow + ' ' + follow.from }), h('span', { class: 'muted', text: ' · ' + follow.steps + ' ' + L.followSteps + ', ' + follow.transferred.length + ' ' + L.followDone })]));
      if (follow.lastError) box.appendChild(h('div', { class: 'badge bad', text: L.error + ': ' + follow.lastError + (follow.retryAt ? ' · ' + L.retry + ' ' + new Date(follow.retryAt).toLocaleTimeString() : '') }));
      box.appendChild(h('button', { type: 'button', class: 'btn', text: L.followCancel, onclick: function () { act('pull-cancel'); } }));
    }
    if (plan && plan.via === 'pull') {
      box.appendChild(h('div', {}, [h('strong', { text: L.planned + ' ' + plan.to }), h('span', { class: 'muted', text: ' · ' + (d.running ? d.running + ' ' + L.agents : L.waiting) })]));
    } else if (plan) {
      box.appendChild(h('div', {}, [h('strong', { text: L.planned + ' ' + plan.to }), h('span', { class: 'muted', text: ' · ' + (d.running ? d.running + ' ' + L.agents : L.waiting) })]));
      if (plan.lastError) box.appendChild(h('div', { class: 'badge bad', text: L.error + ': ' + plan.lastError + (plan.retryAt ? ' · ' + L.retry + ' ' + new Date(plan.retryAt).toLocaleTimeString() : '') }));
      box.appendChild(h('button', { type: 'button', class: 'btn', text: L.cancel, onclick: function () { act('transfer-cancel'); } }));
    } else if (d.lastTransfer && !follow) {
      box.appendChild(h('div', { class: 'muted', text: L.last + ': ' + new Date(d.lastTransfer.at).toLocaleString() + ' → ' + d.lastTransfer.to + ' (' + d.lastTransfer.released.length + ')' }));
    }
    var list = $('list'); list.textContent = '';
    if (d.centralMode) list.appendChild(h('p', { class: 'muted', text: L.centralHint }));
    if (!d.instances.length) list.appendChild(h('div', { class: 'muted', text: L.none }));
    d.instances.forEach(function (i) {
      var row = h('div', { class: 'item' }, [
        h('div', { class: 't', text: i.name }),
        h('div', { class: 'muted', text: i.url }),
        h('div', { class: 'row' }, i.self ? [h('span', { class: 'badge info', text: L.self })] : [status(i), h('span', { class: 'badge ' + (i.hasToken ? 'ok' : 'warn'), text: i.hasToken ? L.token : L.noToken })]),
      ]);
      var actions = h('div', { class: 'row', style: 'margin-top:6px' });
      if (!i.self) {
        actions.appendChild(h('button', { type: 'button', class: 'btn', text: L.setToken, onclick: function () { var v = window.prompt(L.tokenPrompt); if (v) act('instance-token', { id: i.id, token: v }); } }));
        if (!d.centralMode) {
        actions.appendChild(h('button', { type: 'button', class: 'btn primary', text: L.handover, disabled: !i.hasToken || Boolean(plan) || Boolean(follow), onclick: function () { if (window.confirm(L.handoverAsk)) act('transfer-schedule', { to: i.id }); } }));
        actions.appendChild(h('button', { type: 'button', class: 'btn', text: L.pull, disabled: !i.hasToken || Boolean(plan) || Boolean(follow), onclick: function () { startPull(i); } }));
        }
      }
      actions.appendChild(h('button', { type: 'button', class: 'btn danger', text: L.remove, onclick: function () { if (window.confirm(L.removeAsk)) act('instance-remove', { id: i.id }); } }));
      row.appendChild(actions); list.appendChild(row);
    });
  }
  function startPull(inst) {
    toast(L.working);
    api('api/transfer-peek', { method: 'POST', body: JSON.stringify({ from: inst.id }) }).then(function (j) {
      if (!j.ok) { toast(j.message || 'Fehler', true); return; }
      $('toast').className = '';
      var running = j.data.running;
      if (!running.length) { if (window.confirm(L.pullAsk)) act('transfer-pull', { from: inst.id, mode: 'now' }); return; }
      var dlg = $('pull-modal'), list = $('pull-running'); list.textContent = '';
      running.forEach(function (r) { list.appendChild(h('li', { text: r.id + (r.title ? ' – ' + r.title : '') + (r.agent ? ' (' + r.agent + ')' : '') })); });
      $('pull-stop').onclick = function () { dlg.close(); act('transfer-pull', { from: inst.id, mode: 'stop' }); };
      $('pull-follow').onclick = function () { dlg.close(); act('transfer-pull', { from: inst.id, mode: 'follow' }); };
      dlg.showModal();
    }).catch(function (e) { toast('Fehler: ' + e, true); });
  }
  function load(refresh) {
    return api('api/instances' + (refresh === true ? '?refresh=1' : '')).then(function (d) {
      if (!d || !d.instances) return;
      var json = JSON.stringify(d); if (json === last) return; last = json; render(d);
    }).catch(function () {});
  }
  // Eintragen mit Verbindungstest: antwortet dort kein ardai, fragt der Server nicht weiter; wer trotzdem will, bestätigt.
  function addInstance(force) {
    toast(L.saving);
    return api('api/instance-add', { method: 'POST', body: JSON.stringify({ name: $('name').value, url: $('url').value, force: force }) }).then(function (j) {
      if (!j.ok && !force && /^Nicht erreichbar/.test(j.message || '')) {
        if (window.confirm(j.message + '\\n\\n' + L.addAnyway)) return addInstance(true);
        $('toast').className = ''; return j;
      }
      toast(j.message || (j.ok ? 'OK' : 'Fehler'), !j.ok);
      if (j.ok) { $('name').value = ''; $('url').value = ''; }
      last = ''; load(); return j;
    }).catch(function (e) { toast('Fehler: ' + e, true); });
  }
  $('add').addEventListener('submit', function (ev) {
    ev.preventDefault();
    addInstance(false);
  });
  $('refresh').addEventListener('click', function () { toast(L.refreshing); last = ''; load(true).then(function () { $('toast').className = ''; }); });
  $('pull-close').addEventListener('click', function () { $('pull-modal').close(); });
  toast(L.refreshing); load(true).then(function () { $('toast').className = ''; });
  setInterval(load, 5000);
})();
`;

export function buildInstancesHtml({ token, brand, projectName = '', projectRoot = '', language = 'de' }) {
  const L = LABELS[language === 'en' ? 'en' : 'de'];
  const config = JSON.stringify({ token, labels: L }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="${language === 'en' ? 'en' : 'de'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(brand?.name || 'ardai')} – ${esc(L.title)}</title>
<style>${CSS}${PAGE_HEADER_CSS}</style></head><body>
${renderPageHeader({ token, brand, active: 'instances', language, currentProject: projectName ? { name: projectName, root: projectRoot } : null })}
<p class="muted">${esc(L.hint)}</p>
<div id="plan" class="card" hidden style="margin-bottom:12px"></div>
<div id="list-error" class="badge bad" hidden></div>
<div class="layout">
  <aside class="card">
    <strong>${esc(L.add)}</strong>
    <form id="add" class="compose">
      <input type="text" id="name" required maxlength="80" placeholder="${esc(L.name)}" autocomplete="off">
      <input type="text" id="url" required placeholder="${esc(L.url)}" autocomplete="off">
      <div class="row"><button type="submit" class="btn primary">${esc(L.addBtn)}</button></div>
    </form>
    <p class="muted">${esc(L.gitHint)}</p>
  </aside>
  <main><div class="row"><button type="button" class="btn" id="refresh">${esc(L.refresh)}</button></div><div id="list" class="list"></div></main>
</div>
<dialog id="pull-modal" class="card" aria-labelledby="pull-title" style="max-width:560px">
  <h2 id="pull-title">${esc(L.modalTitle)}</h2>
  <p>${esc(L.modalText)}</p>
  <ul class="plain" id="pull-running"></ul>
  <div class="list">
    <button type="button" class="item" id="pull-stop"><span class="t">${esc(L.optStop)}</span><br><span class="muted">${esc(L.optStopHint)}</span></button>
    <button type="button" class="item" id="pull-follow"><span class="t">${esc(L.optFollow)}</span><br><span class="muted">${esc(L.optFollowHint)}</span></button>
  </div>
  <div class="actions"><button type="button" class="btn" id="pull-close">${esc(L.close)}</button></div>
</dialog>
<div id="toast" role="status"></div>
<script>window.INST = ${config};</script>
<script>${SCRIPT}</script>
</body></html>`;
}
