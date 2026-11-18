import { TASK_SORT_SCRIPT, TASK_DETAIL_SCRIPT } from '../ui-assets.mjs';

export const installationStyle = `
[hidden] { display:none !important; }
.site-nav { position:sticky; top:0; z-index:6; }
[data-installation-panel] { max-width:1600px; margin:auto; }
[data-installation-panel] > section, #project-configuration, #local-setup, #project-editor, #central-management { margin:18px 0; }
form, .card { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:16px; margin:12px 0; }
form form { border:0; padding:0; }
label { display:inline-flex; flex-wrap:wrap; gap:6px; align-items:center; margin:6px 14px 6px 0; }
input:not([type=checkbox]):not([type=radio]), select, textarea { font:inherit; color:var(--fg); background:var(--bg); border:1px solid var(--line); border-radius:6px; padding:7px 9px; max-width:100%; }
button { font:inherit; color:var(--fg); background:var(--card); border:1px solid var(--line); border-radius:6px; padding:7px 12px; margin:4px 6px 4px 0; cursor:pointer; }
button:hover { border-color:var(--m-norm); } button:disabled { opacity:.5; cursor:default; }
fieldset { border:1px solid var(--line); border-radius:6px; margin:12px 0; }
pre { background:var(--bg); border:1px solid var(--line); padding:12px; border-radius:6px; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; }
summary { cursor:pointer; } #error { color:var(--bad); } .row { display:flex; flex-wrap:wrap; gap:10px; }
#installation-report .task-open { display:inline; } #installation-report .desktop-task-title { display:none; }
#installation-report .mobile-panel { display:block; }
#installation-report .mobile-tabs { display:flex; position:static; }
#installation-report .mobile-panel[hidden] { display:none; }
dialog { background:var(--card); color:var(--fg); border:1px solid var(--line); border-radius:10px; max-width:min(900px,95vw); }
@media(max-width:650px) { label { display:flex; } input:not([type=checkbox]),select { width:100%; } }
`;

export const deploymentHelp = `<details id="worker-deployment" class="card"><summary><strong>Wie ein neuer Worker deployed wird</strong></summary>
<p>Auf dem neuen Rechner werden Docker mit Compose und Node.js ab Version 24 benötigt. Lege dort den aktuellen ardai-Quellstand ab; verwende denselben Stand wie auf dieser Zentrale. Das Paket enthält keine Projekte oder Zugangsdaten. Jeder neue Worker bekommt eine eigene Identität.</p>
<h3>1. Auf dem neuen Worker-Rechner</h3><p>Den ersten Pfad durch den Ordner mit dem aktuellen ardai-Quellstand ersetzen. Das Zielverzeichnis darf noch nicht existieren.</p>
<pre>cd /pfad/zum/aktuellen/ardai
worker_dir="$HOME/docker/ardai"
umask 077
node orchestrator.mjs distributed package --kind container --layout flat --out "$worker_dir" --name neuer-worker
cd "$worker_dir"
install -d -m 0700 secrets
install -m 0600 /dev/null secrets/admin_password
printf '\nARDAI_ADMIN_PASSWORD_FILE=admin_password\n' &gt;&gt; .env
\${EDITOR:-nano} secrets/admin_password
docker compose --env-file .env -f compose.yaml build worker
docker compose --env-file .env -f compose.yaml up -d --no-deps --no-recreate worker
docker compose --env-file .env -f compose.yaml ps
curl --fail http://localhost:4711/healthz</pre>
<p>Im Editor ein langes lokales Admin-Passwort eintragen (mindestens 20 Zeichen). Danach im Browser <code>http://localhost:4711</code> öffnen und als <code>admin</code> anmelden. Git-/Jira-Zugänge bei Bedarf als eigene Secret-Dateien auf diesem Worker bereitstellen; keine Agentenanmeldungen von anderen Rechnern kopieren.</p>
<h3>2. Auf dem Zentralhost eine Einladung erzeugen</h3>
<pre>cd /srv/ardai/central
docker compose --env-file .env -f compose.yaml exec -T central node /opt/ardai/orchestrator.mjs distributed invite --root /var/lib/ardai --out /var/lib/ardai/private/neuer-worker.json</pre>
<h3>3. Innerhalb von zehn Minuten auf dem neuen Worker koppeln</h3>
<pre>cd "$HOME/docker/ardai"
install -d -m 0700 private
scp operator@central-host.example.org:/srv/ardai/central/private/neuer-worker.json private/einladung.json
chmod 0600 private/einladung.json
docker compose --env-file .env -f compose.yaml run --rm --no-deps worker distributed pair --root "$PWD" --invitation "$PWD/private/einladung.json"
docker compose --env-file .env -f compose.yaml logs --tail 30 worker
rm private/einladung.json</pre>
<p>Nach erfolgreicher Kopplung die Einladungsdatei auch auf dem Zentralhost löschen. Diese Zentrale muss den Worker als aktiv und online zeigen. In der Worker-Konfiguration seine vom LAN erreichbare Adresse eintragen. Danach hier ein Projekt zuweisen und die Aufgabenverteilung festlegen. Auf dem Worker das Projekt herunterladen und den gewünschten Agenten anmelden.</p>
<p>Für Node-Betrieb beim Paketbau <code>--kind node</code> wählen, im neuen Paket <code>npm --prefix app ci --omit=dev</code> ausführen und <code>node app/orchestrator.mjs distributed serve --root "$PWD"</code> als dauerhaften Dienst betreiben. Node-Worker melden standardmäßig <code>http://localhost:4711</code>; eine andere Adresse lässt sich in ihrer Konfiguration festlegen.</p></details>`;

export const installationScript = `
${TASK_SORT_SCRIPT}
${TASK_DETAIL_SCRIPT}
let installationData=null,reportSignature='',reportTab='overview';
function installNavigation(){
 if(!document.querySelectorAll)return;
 const move=(id,target)=>{const el=byId(id),box=byId(target);if(el&&box)box.append(el)};
 const central=Boolean(byId('worker-deployment'));
 if(central)move('worker-list','worker-projects');else if(byId('worker-list'))byId('worker-list').hidden=true;
 move('installation-updates',central?'central-projects':'worker-projects');
 move('project-configuration',central?'central-projects':'worker-projects');
 if(!central){move('agent-login-management','worker-projects');move('local-setup','worker-projects');}
 move('project-editor',central?'central-projects':'worker-projects');
 move('api-token-management',central?'central-projects':'worker-projects');
 move('project-transfer-management',central?'central-projects':'worker-projects');
 move('central-management','worker-projects');move('capacity-form','worker-projects');move('worker-settings','task-controls');
 move('submit-task-section','panel-requirements');
 for(const id of ['handoff-management','task-pause-controls','task-conflicts','provider-overview','management-result'])move(id,'task-controls');
 if(byId('search'))move('discovery-controls','worker-projects');
 const selectTab=()=>{const name=location.hash.slice(1)||'control';const selected=['control','requirements','instances','central','worker','help'].includes(name)?name:'control';
  document.querySelectorAll('[data-installation-panel]').forEach(p=>p.hidden=p.getAttribute('data-installation-panel')!==selected);
  document.querySelectorAll('.site-nav a[href^="#"]').forEach(a=>{if(a.getAttribute('href')==='#'+selected)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
  try{localStorage.setItem('ardai-installation-tab',selected)}catch{}
 };
 if(!location.hash)try{const tab=localStorage.getItem('ardai-installation-tab');if(tab)location.hash=tab}catch{}
 window.addEventListener('hashchange',selectTab);selectTab();
 const addressForm=byId('worker-address-form');if(addressForm)addressForm.onsubmit=async event=>{event.preventDefault();try{const r=await api('api/distributed-worker-address',{url:byId('worker-address').value});byId('worker-address-status').textContent=r.message;byId('worker-address-status').dataset.saved='yes';await load()}catch(error){byId('worker-address-status').textContent=error.message}};
 document.addEventListener('keydown',event=>{const tab=event.target.closest('[data-mobile-tab]');if(!tab||!['ArrowRight','ArrowLeft','Home','End'].includes(event.key))return;const tabs=Array.from(document.querySelectorAll('#installation-report [data-mobile-tab]')),index=tabs.indexOf(tab),next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;event.preventDefault();reportTab=tabs[next].getAttribute('data-mobile-tab');bindReport();tabs[next].focus();});
 document.addEventListener('click',async event=>{
  const button=event.target.closest('button[data-installation-task]');if(button){try{byId('task-detail-modal')?.close();const [projectId,taskId]=button.getAttribute('data-installation-task').split(':');await api('api/distributed-task-control',{projectId,taskId,desired:button.getAttribute('data-desired'),requestId:requestId()});await load()}catch(error){byId('error').textContent=error.message}}
  const tab=event.target.closest('[data-mobile-tab]');if(tab){reportTab=tab.getAttribute('data-mobile-tab');bindReport();}
 });
}
function bindReport(){
 if(!document.querySelectorAll)return;
 document.querySelectorAll('#installation-report [data-mobile-panel]').forEach(p=>p.hidden=p.getAttribute('data-mobile-panel')!==reportTab);
 document.querySelectorAll('#installation-report [data-mobile-tab]').forEach(b=>{const active=b.getAttribute('data-mobile-tab')===reportTab;b.setAttribute('aria-selected',String(active));b.tabIndex=active?0:-1});
 const active=byId('sec-tasks');if(active)active.open=true;
}
function renderInstallation(d){
 if(!document.querySelectorAll)return;installationData=d;
 const report=byId('installation-report');if(d.dashboard&&reportSignature!==d.dashboard&&!byId('task-detail-modal')?.open){const openIds=Array.from(report.querySelectorAll('details[open]')).map(x=>x.id);report.innerHTML=d.dashboard;reportSignature=d.dashboard;bindTaskSort();bindTaskDetails();openIds.forEach(id=>{const e=byId(id);if(e)e.open=true});bindReport();}
 const centralTab=document.querySelector('a[data-installation-tab=central]');if(centralTab&&d.role!=='central'){centralTab.href=d.centralUrl||'#central';if(d.centralUrl){centralTab.target='_blank';centralTab.rel='noopener'}}
 const link=byId('central-link');link.replaceChildren();if(d.centralUrl){const a=document.createElement('a');a.href=d.centralUrl;a.textContent=d.role==='central'?'Diese Zentrale öffnen':'Zentrale öffnen';a.target='_blank';a.rel='noopener';link.append(a)}else link.textContent='Dieser Worker ist eigenständig. Nach der Kopplung erscheint hier der Link zur Zentrale.';
 const summary=byId('instance-summary');summary.textContent=d.role==='central'?(d.workers.length+' gekoppelte Worker'):(d.paired?'Dieser Worker ist mit einer Zentrale gekoppelt.':'Dieser Worker arbeitet eigenständig.');
 const links=byId('instance-links');links.replaceChildren();for(const [label,href] of [['Zentrale','#central'],['Worker','#worker']]){const a=document.createElement('a');a.href=href;a.textContent=label;links.append(a)}
 const input=byId('worker-address');if(input&&!input.dataset.loaded){input.value=d.workerAddress?.source==='configured'?d.workerAddress.url:'';input.dataset.loaded='yes'}
 const addressStatus=byId('worker-address-status');if(addressStatus&&!addressStatus.dataset.saved)addressStatus.textContent=d.workerAddress?.url?'Gemeldete Adresse: '+d.workerAddress.url:'Keine eindeutige LAN-Adresse erkannt. Bitte die vom Browser erreichbare Host-Adresse eintragen.';
 const workerRows=byId('workers');if(workerRows)for(const row of workerRows.rows||[]){const state=row.cells[1];if(state)state.textContent=({registered:'Gekoppelt · Bestätigung fehlt',active:'Aktiv',revoked:'Kopplung entfernt',revoking:'Wird entfernt'}[state.textContent]||state.textContent)}
}
installNavigation();bindReport();if(document.querySelectorAll){bindTaskSort();bindTaskDetails();}
`;
