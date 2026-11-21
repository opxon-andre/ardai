// Seite "Chat" (GET /chat): Unterhaltung mit dem lokalen Modell. Schreibende Aktionen erscheinen als Karte mit
// "Ausführen" / "Verwerfen". Alle dynamischen Inhalte kommen per textContent in die Seite.
import { PAGE_HEADER_CSS, renderPageHeader } from './navigation.mjs';
import { CSS } from './requirements-ui.mjs';

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const LABELS = {
  de: {
    title: 'Chat', hint: 'Lokales Modell (Ollama) für Verwaltungsaufgaben, auch wenn die großen Agenten gesperrt sind: Tickets lesen, kommentieren, Status ändern, Rückfragen beantworten, priorisieren, übernehmen. Änderungen werden nur vorgeschlagen und erst nach Klick ausgeführt.',
    placeholder: 'Nachricht …', send: 'Senden', reset: 'Neue Unterhaltung', busy: 'Das Modell antwortet … (auf einer CPU kann das dauern)',
    run: 'Ausführen', discard: 'Verwerfen', unavailable: 'Chat nicht verfügbar', model: 'Modell', you: 'Du', bot: 'Ollama', tool: 'Werkzeug', action: 'Vorgeschlagene Aktion',
    empty: 'Beispiele: „Welche Aufgaben warten auf eine Antwort?“ · „Zeig mir DEV-123“ · „Kommentiere DEV-123: Umsetzung ist in Review.“',
  },
  en: {
    title: 'Chat', hint: 'Local model (Ollama) for administration, even when the large agents are blocked: read tickets, comment, change status, answer questions, prioritize, import. Changes are only proposed and run after a click.',
    placeholder: 'Message …', send: 'Send', reset: 'New conversation', busy: 'The model is answering … (can take a while on a CPU)',
    run: 'Run', discard: 'Discard', unavailable: 'Chat unavailable', model: 'Model', you: 'You', bot: 'Ollama', tool: 'Tool', action: 'Proposed action',
    empty: 'Examples: "Which tasks wait for an answer?" · "Show me DEV-123" · "Comment on DEV-123: implementation is in review."',
  },
};

const SCRIPT = String.raw`
(function () {
  var K = window.CHAT, L = K.labels, timer, cid = null;
  try { cid = sessionStorage.getItem('ardai-chat'); } catch (e) {}
  if (!cid) { cid = Math.random().toString(36).slice(2) + Date.now().toString(36); try { sessionStorage.setItem('ardai-chat', cid); } catch (e) {} }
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
  var last = '', poll;
  function render(d) {
    var json = JSON.stringify(d); if (json === last) return; last = json;
    var log = $('log'), stick = log.scrollTop + log.clientHeight >= log.scrollHeight - 40;
    log.textContent = '';
    if (!d.available) log.appendChild(h('div', { class: 'badge bad', text: L.unavailable + ': ' + (d.reason || '') }));
    if (!d.messages.length && d.available) log.appendChild(h('p', { class: 'muted', text: L.empty }));
    d.messages.forEach(function (m) {
      var who = m.role === 'user' ? L.you : m.role === 'assistant' ? L.bot : m.role === 'tool' ? L.tool : '';
      log.appendChild(h('div', { class: 'chat-msg ' + m.role }, [who ? h('strong', { text: who + ' ' }) : null, h('span', { text: m.text })]));
    });
    d.pending.forEach(function (p) {
      var card = h('div', { class: 'card chat-pending' }, [h('strong', { text: L.action }), h('div', { text: p.summary }), h('div', { class: 'row' }, [
        h('button', { type: 'button', class: 'btn primary', text: L.run, onclick: function () { decide(p.id, true); } }),
        h('button', { type: 'button', class: 'btn', text: L.discard, onclick: function () { decide(p.id, false); } })])]);
      log.appendChild(card);
    });
    if (d.busy) log.appendChild(h('p', { class: 'muted', text: L.busy }));
    if (d.error) log.appendChild(h('div', { class: 'badge bad', text: d.error }));
    $('send').disabled = d.busy || d.pending.length > 0 || !d.available; $('text').disabled = !d.available;
    $('model').textContent = d.model ? L.model + ': ' + d.model : '';
    if (stick) log.scrollTop = log.scrollHeight;
  }
  function load() {
    return api('api/chat?cid=' + encodeURIComponent(cid)).then(function (d) { if (d && d.messages) render(d); }).catch(function () {});
  }
  function decide(id, approve) {
    api('api/chat-confirm', { method: 'POST', body: JSON.stringify({ cid: cid, id: id, approve: approve }) }).then(function (j) { if (!j.ok) toast(j.message || 'Fehler', true); load(); });
  }
  $('form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var text = $('text').value.trim(); if (!text) return;
    $('send').disabled = true;
    api('api/chat-send', { method: 'POST', body: JSON.stringify({ cid: cid, text: text }) }).then(function (j) {
      if (j.ok) { $('text').value = ''; } else toast(j.message || 'Fehler', true);
      last = ''; load();
    }).catch(function (e) { toast('Fehler: ' + e, true); });
  });
  $('text').addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); $('form').requestSubmit(); } });
  $('reset').addEventListener('click', function () { api('api/chat-reset', { method: 'POST', body: JSON.stringify({ cid: cid }) }).then(function () { last = ''; load(); }); });
  load(); setInterval(load, 2000);
})();
`;

export function buildChatHtml({ token, brand, projectName = '', projectRoot = '', language = 'de' }) {
  const L = LABELS[language === 'en' ? 'en' : 'de'];
  const config = JSON.stringify({ token, labels: L }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="${language === 'en' ? 'en' : 'de'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(brand?.name || 'ardai')} – ${esc(L.title)}</title>
<style>${CSS}${PAGE_HEADER_CSS}
#log { min-height:240px; max-height:60vh; overflow-y:auto; padding:12px; border:1px solid var(--line); border-radius:8px; background:var(--card); }
.chat-msg { margin:0 0 10px; white-space:pre-wrap; overflow-wrap:anywhere; }
.chat-msg.user { color:var(--m-norm-text, var(--accent)); }
.chat-msg.tool, .chat-msg.note, .chat-msg.done { color:var(--muted); font-size:13px; }
.chat-msg.error { color:var(--bad, #b00020); }
.chat-pending { margin:8px 0; }
#form textarea { width:100%; min-height:64px; font:inherit; box-sizing:border-box; }
</style></head><body>
${renderPageHeader({ token, brand, active: 'chat', language, currentProject: projectName ? { name: projectName, root: projectRoot } : null })}
<p class="muted">${esc(L.hint)} <span id="model"></span></p>
<div id="log" aria-live="polite"></div>
<form id="form" class="compose" style="margin-top:12px">
  <textarea id="text" maxlength="4000" placeholder="${esc(L.placeholder)}" aria-label="${esc(L.placeholder)}"></textarea>
  <div class="row"><button type="submit" class="btn primary" id="send">${esc(L.send)}</button><button type="button" class="btn" id="reset">${esc(L.reset)}</button></div>
</form>
<div id="toast" role="status"></div>
<script>window.CHAT = ${config};</script>
<script>${SCRIPT}</script>
</body></html>`;
}
