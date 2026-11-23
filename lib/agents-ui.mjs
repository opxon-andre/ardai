// Seite "Einstellungen > Anmeldung" (GET /agents): Anmeldung der Agenten Claude und Codex über die Weboberfläche.
// Die Seite zeigt nur den Zustand, die Anmelde-URL und den Gerätecode; Zugangsdaten verwaltet allein die CLI.
// Alle dynamischen Inhalte kommen per textContent in die Seite.
import { PAGE_HEADER_CSS, renderPageHeader } from './navigation.mjs';
import { CSS } from './requirements-ui.mjs';

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const LABELS = {
  de: {
    title: 'Anmeldung', hint: 'Claude und Codex melden sich über ihren eigenen Anmeldeablauf an. ardai startet ihn für diese Instanz; die Zugangsdaten bleiben in den Dateien der jeweiligen CLI und werden hier nie angezeigt.',
    names: { claude: 'Claude', codex: 'Codex' }, in: 'angemeldet', out: 'nicht angemeldet', unknown: 'wird geprüft …', none: 'Keine Agenten eingerichtet.',
    login: 'Anmelden', relogin: 'Neu anmelden', cancel: 'Abbrechen', check: 'Status prüfen', waiting: 'Anmeldung läuft …',
    step1: '1. Diese Seite öffnen und anmelden:', open: 'Anmeldeseite öffnen',
    claudeStep: '2. Den angezeigten Code hier einfügen:', send: 'Code senden', codeLabel: 'Code von der Anmeldeseite',
    codexStep: '2. Diesen Code dort eingeben (gilt 15 Minuten, nicht weitergeben):', codexWait: 'Sobald die Anmeldung dort bestätigt ist, wird dieser Bereich automatisch aktualisiert.',
    done: 'Angemeldet.', failed: 'Fehlgeschlagen', account: 'Konto', plan: 'Tarif', method: 'Art', wait: 'Warte auf die Anmelde-URL …',
  },
  en: {
    title: 'Sign-in', hint: 'Claude and Codex sign in through their own login flow. ardai starts it for this instance; the credentials stay in the files of the respective CLI and are never shown here.',
    names: { claude: 'Claude', codex: 'Codex' }, in: 'signed in', out: 'not signed in', unknown: 'checking …', none: 'No agents configured.',
    login: 'Sign in', relogin: 'Sign in again', cancel: 'Cancel', check: 'Check status', waiting: 'Sign-in in progress …',
    step1: '1. Open this page and sign in:', open: 'Open sign-in page',
    claudeStep: '2. Paste the code shown there:', send: 'Send code', codeLabel: 'Code from the sign-in page',
    codexStep: '2. Enter this code there (valid for 15 minutes, do not share it):', codexWait: 'This section updates automatically once the sign-in is confirmed there.',
    done: 'Signed in.', failed: 'Failed', account: 'Account', plan: 'Plan', method: 'Type', wait: 'Waiting for the sign-in URL …',
  },
};

const SCRIPT = String.raw`
(function () {
  var K = window.AGL, L = K.labels, timer, data = null, drafts = {};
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
  function act(action, body) {
    return api('api/' + action, { method: 'POST', body: JSON.stringify(body || {}) }).then(function (j) {
      if (!j.ok) toast(j.message || 'Fehler', true); return load(true);
    }).catch(function (e) { toast('Fehler: ' + e, true); });
  }
  function session(kind, s) {
    var box = h('div', { class: 'login-session' });
    if (s.state === 'done') return h('p', { class: 'badge ok', text: L.done });
    if (s.state === 'failed') box.appendChild(h('p', { class: 'badge bad', text: L.failed + (s.message ? ': ' + s.message : '') }));
    if (s.state !== 'waiting') return box;
    box.appendChild(h('p', { class: 'muted', text: L.waiting }));
    if (!s.url) { box.appendChild(h('p', { class: 'muted', text: L.wait })); }
    else {
      box.appendChild(h('p', { text: L.step1 }));
      // Nur https-Adressen werden verlinkt; die CLI liefert sie, die Seite setzt sie nie als HTML ein.
      if (/^https:\/\//.test(s.url)) box.appendChild(h('p', {}, [h('a', { class: 'btn primary', href: s.url, target: '_blank', rel: 'noopener noreferrer', text: L.open })]));
      if (s.takesCode) {
        box.appendChild(h('p', { text: L.claudeStep }));
        var input = h('input', { type: 'text', id: 'code-' + kind, autocomplete: 'off', spellcheck: 'false', 'aria-label': L.codeLabel, style: 'min-width:22em', value: drafts[kind] || '' });
        input.addEventListener('input', function () { drafts[kind] = input.value; });
        var send = function () { var code = input.value; drafts[kind] = ''; act('agent-login-code', { kind: kind, code: code }); };
        input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); send(); } });
        box.appendChild(h('div', { class: 'row' }, [input, h('button', { type: 'button', class: 'btn primary', text: L.send, onclick: send })]));
      } else if (s.code) {
        box.appendChild(h('p', { text: L.codexStep }));
        box.appendChild(h('p', {}, [h('code', { class: 'device-code', style: 'font-size:1.6em;letter-spacing:.1em', text: s.code })]));
        box.appendChild(h('p', { class: 'muted', text: L.codexWait }));
      }
    }
    box.appendChild(h('div', { class: 'row' }, [h('button', { type: 'button', class: 'btn', text: L.cancel, onclick: function () { act('agent-login-cancel', { kind: kind }); } })]));
    return box;
  }
  function render(d) {
    data = d;
    var root = $('cards'); var keep = document.activeElement && root.contains(document.activeElement) ? document.activeElement.id : '';
    var kept = keep ? document.activeElement.value : null;
    root.textContent = '';
    var kinds = Object.keys(d);
    if (!kinds.length) root.appendChild(h('p', { class: 'muted', text: L.none }));
    kinds.forEach(function (kind) {
      var a = d[kind], s = a.session, busy = s && s.state === 'waiting';
      var badge = a.loggedIn === null ? h('span', { class: 'badge', text: L.unknown }) : h('span', { class: 'badge ' + (a.loggedIn ? 'ok' : 'bad'), text: a.loggedIn ? L.in : L.out });
      var facts = [];
      if (a.loggedIn && a.account) facts.push(L.account + ': ' + a.account);
      if (a.loggedIn && a.plan) facts.push(L.plan + ': ' + a.plan);
      if (a.loggedIn && a.method) facts.push(L.method + ': ' + a.method);
      var card = h('div', { class: 'card', style: 'margin-bottom:12px' }, [
        h('div', { class: 'row' }, [h('strong', { text: L.names[kind] || kind }), badge]),
        facts.length ? h('div', { class: 'muted', text: facts.join(' · ') }) : null,
        s ? session(kind, s) : null,
        busy ? null : h('div', { class: 'row' }, [h('button', { type: 'button', class: 'btn' + (a.loggedIn ? '' : ' primary'), text: a.loggedIn ? L.relogin : L.login, onclick: function () { act('agent-login-start', { kind: kind }); } })]),
      ]);
      root.appendChild(card);
    });
    if (keep && $(keep)) { $(keep).value = kept; $(keep).focus(); }
  }
  function load(refresh) {
    return api('api/agent-login' + (refresh ? '?refresh=1' : '')).then(function (d) {
      if (d && d.ok !== false) { var j = JSON.stringify(d); if (refresh || j !== K.last) { K.last = j; render(d); } }
    }).catch(function () {});
  }
  $('check').addEventListener('click', function () { load(true); });
  load(true);
  // Während eine Anmeldung läuft häufig abfragen, sonst selten.
  (function tick() { var waiting = data && Object.keys(data).some(function (k) { return data[k].session && data[k].session.state === 'waiting'; }); setTimeout(function () { load(false).then(tick); }, waiting ? 2000 : 10000); })();
})();
`;

export function buildAgentsHtml({ token, brand, projectName = '', projectRoot = '', language = 'de' }) {
  const L = LABELS[language === 'en' ? 'en' : 'de'];
  const config = JSON.stringify({ token, labels: L, last: '' }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="${language === 'en' ? 'en' : 'de'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(brand?.name || 'ardai')} – ${esc(L.title)}</title>
<style>${CSS}${PAGE_HEADER_CSS}</style></head><body>
${renderPageHeader({ token, brand, active: 'agents', language, currentProject: projectName ? { name: projectName, root: projectRoot } : null })}
<p class="muted">${esc(L.hint)}</p>
<div class="row"><button type="button" class="btn" id="check">${esc(L.check)}</button></div>
<div id="cards" style="margin-top:12px"></div>
<div id="toast" role="status"></div>
<script>window.AGL = ${config};</script>
<script>${SCRIPT}</script>
</body></html>`;
}
