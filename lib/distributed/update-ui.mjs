export const updateHtml = `<section id="installation-updates" class="card"><h2>Diese Instanz aktualisieren</h2>
<p>Installiert freigegebene Versionen aus dem Kanal <strong>stable</strong>. Neue Aufgabenstarts werden für das Update pausiert; laufende Aufgaben dürfen fertig werden. Bei einem fehlgeschlagenen Start wird die vorherige Version wiederhergestellt.</p>
<p id="update-versions"></p><p id="update-status" role="status"></p>
<button id="update-check" type="button">Auf Updates prüfen</button><button id="update-install" type="button" hidden>Stable-Update installieren</button>
<p class="muted">Während des Neustarts ist diese Oberfläche kurz nicht erreichbar. Der Update-Dienst arbeitet auf dem Host weiter. Experimentelle latest-Versionen werden hier nicht angeboten.</p></section>`;
export const updateScript = `
let availableUpdate=null;
function renderUpdates(d){
 const status=byId('update-status');if(!status)return;const u=d.updates||{};
 status.textContent=u.message||'Update-Dienst auf diesem Host noch nicht eingerichtet.';
 byId('update-versions').textContent='Installiert: '+(u.installed?.version||'noch nicht geprüft')+' · Stable: '+(u.available?.version||'noch nicht geprüft');
 const busy=['checking','pulling','draining','stopping','backup','replacing','verifying','finishing','rolling_back'].includes(u.phase);
 byId('update-check').disabled=!u.enabled||busy||u.phase==='recovery_required';
 availableUpdate=u.available;
 byId('update-install').hidden=!u.enabled||!u.available||u.available.id===u.installed?.id||busy||u.phase==='recovery_required';
}
if(byId('update-check')){
 const updateAction=async(action,body)=>{const check=byId('update-check'),install=byId('update-install');check.disabled=true;install.disabled=true;try{const result=await api('api/distributed-update-'+action,body);byId('update-status').textContent=result.message;await load()}catch(error){byId('update-status').textContent=error.message}finally{install.disabled=false}};
 byId('update-check').onclick=()=>updateAction('check',{});
 byId('update-install').onclick=()=>{if(!availableUpdate||!confirm('Stable-Version '+availableUpdate.version+' installieren? Laufende Aufgaben dürfen fertig werden. Die Oberfläche ist während des Neustarts kurz nicht erreichbar.'))return;return updateAction('install',{digest:availableUpdate.digest})};
}
`;
