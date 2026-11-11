export const USAGE_MODAL = `<dialog id="usage-modal" aria-labelledby="usage-title">
  <div class="usage-modal-head"><h2 id="usage-title">Tokenverbrauch · Projekt</h2><button type="button" class="btn" data-usage-close aria-label="Schließen">Schließen</button></div>
  <div class="usage-ranges" role="group" aria-label="Zeitraum">${[['day', '1 Tag'], ['week', '1 Woche'], ['month', '1 Monat'], ['six-months', '6 Monate'], ['year', '1 Jahr']].map(([range, label]) => `<button type="button" class="btn" data-usage-range="${range}" aria-pressed="${range === 'day'}">${label}</button>`).join('')}</div>
  <p class="muted" data-usage-info role="status">Verbrauch wird geladen …</p>
  <div data-usage-chart aria-busy="true"></div>
  <h3>Projektgesamtverbrauch seit Beginn der Erfassung</h3>
  <div data-usage-totals></div>
  <p class="muted">Alle Geschwisteragenten sind je Agentenfamilie zusammengefasst. Ein Reset der Kacheln verändert diese Historie und Gesamtsummen nicht. Verbrauch wird dem Intervall zugeordnet, in dem er gemeldet wird; laufende Aufgaben können Werte nachliefern.</p>
</dialog>`;

export const USAGE_CSS = `
#usage-modal { width:min(1050px, calc(100vw - 32px)); max-height:calc(100vh - 32px); overflow:auto; padding:24px; border:1px solid var(--line); border-radius:12px; color:var(--fg); background:var(--card); }
#usage-modal::backdrop { background:rgba(0,0,0,.55); }
.usage-modal-head, .usage-ranges, .usage-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.usage-modal-head { justify-content:space-between; }
.usage-modal-head h2 { margin:0; }
.usage-ranges { margin-top:20px; }
.usage-ranges [aria-pressed=true] { background:var(--m-norm); color:white; border-color:var(--m-norm); }
.usage-actions { margin-top:10px; }
.usage-chart { width:100%; min-width:520px; display:block; }
[data-usage-chart] { overflow-x:auto; }
.usage-legend { display:flex; flex-wrap:wrap; gap:16px; }
.usage-legend span::before { content:''; display:inline-block; width:12px; height:3px; margin-right:6px; vertical-align:middle; background:var(--series-color); }
.usage-point { opacity:0; }
.usage-point:hover { opacity:1; }
`;

export const USAGE_SCRIPT = `
(function () {
  var modal = document.getElementById('usage-modal');
  if (!modal) return;
  var token = window.ORCHESTRATOR.token, range = 'day', request = 0, loading = false;
  var colors = ['#5089ed', '#d68c24', '#a879dc', '#22a98b', '#db627a', '#78943d'];
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]; }); }
  function number(n) { return Math.round(n).toLocaleString('de-DE'); }
  function short(n) { return n >= 1e6 ? (n / 1e6).toLocaleString('de-DE', { maximumFractionDigits:1 }) + ' Mio.' : n >= 1000 ? (n / 1000).toLocaleString('de-DE', { maximumFractionDigits:1 }) + ' Tsd.' : number(n); }
  function date(ms, step) { return new Date(ms).toLocaleString('de-DE', step < 86400000 ? { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' } : { day:'2-digit', month:'2-digit', year:'2-digit' }); }
  function render(data) {
    var left = 70, top = 30, width = 790, height = 240;
    var max = Math.max.apply(null, [4].concat(data.series.reduce(function (all, s) { return all.concat(s.points.map(function (p) { return p[1]; })); }, [])));
    var from = data.series.length ? data.series[0].points[0][0] : data.from;
    var to = data.series.length ? data.series[0].points.slice(-1)[0][0] : data.to;
    function x(at) { return left + (at - from) / Math.max(1, to - from) * width; }
    function y(value) { return top + height - value / max * height; }
    var svg = '<svg class="usage-chart" viewBox="0 0 900 335" role="img" aria-label="Tokenverbrauch je Zeitintervall und Agentenfamilie"><text x="70" y="16" fill="currentColor" font-size="12">Tokens / ' + (data.step === 300000 ? '5 Minuten' : data.step === 3600000 ? 'Stunde' : 'Tag') + '</text>';
    for (var i = 0; i <= 4; i++) {
      var value = max * i / 4, yy = y(value), at = from + (to - from) * i / 4;
      svg += '<path d="M' + left + ' ' + yy + 'h' + width + '" stroke="var(--line)"/><text x="60" y="' + (yy + 4) + '" text-anchor="end" fill="currentColor" font-size="11">' + short(value) + '</text>';
      svg += '<text x="' + x(at) + '" y="295" text-anchor="' + (i === 0 ? 'start' : i === 4 ? 'end' : 'middle') + '" fill="currentColor" font-size="11">' + esc(date(at, data.step)) + '</text>';
    }
    data.series.forEach(function (s, index) {
      var color = colors[index % colors.length], points = s.points.filter(function (p) { return p[0] + data.step > data.startedAt; });
      svg += '<polyline fill="none" stroke="' + color + '" stroke-width="2" points="' + points.map(function (p) { return x(p[0]) + ',' + y(p[1]); }).join(' ') + '"/>';
      points.forEach(function (p) { svg += '<circle class="' + (points.length === 1 ? '' : 'usage-point') + '" cx="' + x(p[0]) + '" cy="' + y(p[1]) + '" r="5" fill="' + color + '"><title>' + esc(s.name + ' · ' + date(p[0], data.step) + ': ' + number(p[1]) + ' Tokens') + '</title></circle>'; });
    });
    svg += '</svg><div class="usage-legend">' + data.series.map(function (s, i) { return '<span style="--series-color:' + colors[i % colors.length] + '">' + esc(s.name) + '</span>'; }).join('') + '</div>';
    modal.querySelector('[data-usage-chart]').innerHTML = svg;
    modal.querySelector('[data-usage-totals]').innerHTML = '<div class="scroll"><table><thead><tr><th>Agentenfamilie</th><th>In</th><th>Out</th><th>Cache</th><th>New</th><th>Gesamt</th></tr></thead><tbody>' + data.series.map(function (s) { return '<tr><td>' + esc(s.name) + '</td>' + ['input', 'output', 'cached', 'fresh', 'total'].map(function (k) { return '<td class="num">' + number(s.total[k]) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
    modal.querySelector('[data-usage-info]').textContent = data.startedAt ? 'Erfassung seit ' + new Date(data.startedAt).toLocaleString('de-DE') + ' · ' + data.label + ' bis jetzt' : 'Noch keine Verbrauchsdaten vorhanden.';
  }
  function load() {
    var id = ++request;
    loading = true;
    modal.querySelector('[data-usage-chart]').setAttribute('aria-busy', 'true');
    fetch('api/usage?range=' + range, { headers: { 'X-Orchestrator-Token': token } })
      .then(function (r) { return r.json().then(function (data) { if (!r.ok) throw new Error(data.message || r.status); return data; }); })
      .then(function (data) { if (id === request && modal.open) render(data); })
      .catch(function (error) { if (id === request && modal.open) modal.querySelector('[data-usage-info]').textContent = 'Verbrauch konnte nicht geladen werden: ' + error.message; })
      .then(function () { if (id === request) { loading = false; modal.querySelector('[data-usage-chart]').setAttribute('aria-busy', 'false'); } });
  }
  document.addEventListener('click', function (ev) {
    var button = ev.target.closest && ev.target.closest('[data-usage-details], [data-usage-reset], [data-usage-close], [data-usage-range]');
    if (!button) return;
    if (button.hasAttribute('data-usage-details')) { modal.showModal(); load(); return; }
    if (button.hasAttribute('data-usage-close')) { modal.close(); return; }
    if (button.hasAttribute('data-usage-range')) {
      range = button.getAttribute('data-usage-range');
      Array.prototype.forEach.call(modal.querySelectorAll('[data-usage-range]'), function (b) { b.setAttribute('aria-pressed', String(b === button)); });
      load(); return;
    }
    button.disabled = true;
    fetch('api/usage-reset', { method:'POST', headers: { 'Content-Type':'application/json', 'X-Orchestrator-Token':token }, body:JSON.stringify({ family:button.getAttribute('data-usage-reset') }) })
      .then(function (r) { return r.json().then(function (data) { if (!data.ok) throw new Error(data.message); return data; }); })
      .then(function (data) { var toast = document.getElementById('toast'); toast.textContent = data.message; toast.className = 'show'; })
      .catch(function (error) { var toast = document.getElementById('toast'); toast.textContent = error.message; toast.className = 'show bad'; })
      .then(function () { button.disabled = false; });
  });
  setInterval(function () { if (modal.open && !loading) load(); }, 4000);
})();`;
