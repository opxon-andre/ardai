export const managementHtml = `
<section id="management" hidden>
<details id="project-editor"><summary>Projekteinstellungen ändern</summary>
<form id="edit-project-form"><label>Projekt ändern <select id="edit-project"><option value="">Projekt auswählen</option></select></label>
<button id="edit-reload" type="button">Gespeicherte Fassung laden</button><p id="edit-version"></p>
<p><label>Name <input id="edit-name" required></label><label>Repository <input id="edit-repository" required></label><label>Remote <input id="edit-remote" value="origin" required></label></p>
<p><label>Basisbranch <input id="edit-base" required></label><label>Integration-Branch <input id="edit-integration" required></label></p>
<fieldset><legend>Jira (optional)</legend><label>Adresse <input id="edit-jira-url" type="url"></label><label>Projektschlüssel <input id="edit-jira-key"></label><label>Cloud-ID <input id="edit-jira-cloud"></label></fieldset>
<button id="edit-save" type="submit">Änderungen speichern</button></form>
</details><div id="central-management" hidden><h3>Projekt einem Worker zuweisen</h3>
<label>Projekt <select id="manage-project"><option value="">Projekt auswählen</option></select></label>
<label>Worker <select id="manage-worker"><option value="">Worker auswählen</option></select></label>
<p id="manage-worker-hint" role="status"></p>
<button id="manage-assign" type="button">Projekt zuweisen</button><button id="manage-dispatcher" type="button">Aufgabenverteilung auf diesem Worker einrichten</button>
<p>Der Projekt-Dispatcher verwaltet die Warteschlange dieses Projekts und verteilt Aufträge an seine zugewiesenen Worker. Er muss nicht jeden Auftrag selbst ausführen. Bei einem einzelnen Worker: zuerst das Projekt zuweisen, danach auf demselben Worker die Aufgabenverteilung einrichten. Jedes Projekt hat einen Dispatcher; direkte lokale Aufträge benötigen ihn nicht.</p>
<button id="manage-dispatcher-abort" type="button" hidden>Vorbereitung des Dispatcher-Wechsels abbrechen</button><p id="manage-assignment"></p><p>Die lokale Einrichtung erfolgt anschließend in der Web-UI des Workers. Die Zentrale prüft keine Pfade auf fremden Rechnern. Ein Dispatcher-Wechsel benötigt erreichbare Projekt-Worker und ausschließlich wartende oder abgeschlossene Pool-Aufgaben. Laufende Aufgaben vorher gesichert übergeben und bei Bedarf weiter pausieren.</p></div>
<section id="submit-task-section"><h3>Neuer Auftrag</h3>
<form id="submit-task-form"><label>Projekt <select id="submit-project"><option value="">Projekt auswählen</option></select></label>
<p><label>Titel <input id="submit-title" required></label></p><p><label>Beschreibung <textarea id="submit-description" rows="4"></textarea></label></p>
<label>Jira-Ticket (optional, Key oder ID) <input id="submit-jira" placeholder="ABC-123"></label>
<label>Agentenpräferenz (optional) <input id="submit-agent" placeholder="z. B. codex"></label>
<label id="submit-target-label">Ziel <select id="submit-target"><option value="pool">Projektpool</option></select></label>
<p><label>Vorausgesetzte Aufgaben-UUIDs (optional, kommagetrennt) <input id="submit-dependencies"></label></p>
<button id="submit-save" type="submit">Auftrag einreichen</button></form>
</section><section id="handoff-management" hidden><h2>Einzelne Aufgabe übergeben</h2>
<form id="handoff-form"><label>Laufende Aufgabe <select id="handoff-task"><option value="">Aufgabe auswählen</option></select></label>
<label>Ziel <select id="handoff-target"><option value="pool">Projektpool</option></select></label>
<p><label><input id="handoff-binding" type="checkbox"> Feste Worker-Bindung ausdrücklich ändern</label>
<label><input id="handoff-paused" type="checkbox"> Aufgabe nach der Übergabe weiter pausieren</label></p>
<button id="handoff-save" type="submit">Agent anhalten und gesichert übergeben</button></form>
<p>Die Quelle bleibt zuständig, bis Git-Sicherung und Freigabe bestätigt sind. Ohne bestätigten Push startet das Ziel nicht.</p></section>
<section id="task-pause-controls"><h3>Wartende Aufgabe pausieren oder aktivieren</h3>
<label>Aufgabe <select id="control-task"><option value="">Aufgabe auswählen</option></select></label>
<button id="task-pause" type="button">Aufgabe pausieren</button><button id="task-activate" type="button">Aufgabe aktivieren</button>
</section><section id="worker-settings"><h3>Worker steuern</h3><p id="worker-effective"></p>
<label id="control-worker-label">Worker <select id="control-worker"><option value="">Worker auswählen</option></select></label>
<button id="worker-pause" type="button">Neue Starts pausieren</button><button id="worker-force" type="button">Force-Pause mit Sicherung und Übergabe</button><button id="worker-activate" type="button">Worker aktivieren</button>
<p>Normale Pause lässt laufende Aufgaben weiterarbeiten. Force beendet den Agenten und sichert den Stand; eine Pool-Übergabe wird erst nach bestätigtem Push freigegeben.</p>
<form id="capacity-form"><h3>Agentenkapazität dieses Workers</h3><label>Gemeinsame Agentenplätze <input id="worker-slots" type="number" min="1" max="1000" required></label><button id="capacity-save" type="submit">Kapazität speichern</button></form>
</section><p id="management-result" role="status"></p></section>`;

export const managementScript = `
let managementData=null,editRevision=null,editDefinition=null,submissionAttempt=null,handoffAttempt=null,dispatcherAttempt=null;
function fillMenu(id,items,empty){const menu=byId(id);if(!menu)return;const signature=JSON.stringify(items);if(menu.ardaiSignature===signature)return;menu.ardaiSignature=signature;const selected=menu.value;menu.replaceChildren();const first=document.createElement('option');first.value='';first.textContent=empty;menu.append(first);for(const [value,label] of items){const option=document.createElement('option');option.value=value;option.textContent=label;menu.append(option)}menu.value=items.some(item=>item[0]===selected)?selected:''}
function renderManagement(d){
 if(!byId('management'))return;managementData=d;byId('management').hidden=false;const central=d.role==='central';
 const projects=d.projects.map(p=>[p.projectId,p.name]),workers=(d.workers||[]).filter(w=>w.state==='active').map(w=>[w.registrationId,w.name]);
 const hint=byId('manage-worker-hint');if(hint)hint.textContent=central&&!workers.length?((d.workers||[]).some(w=>w.state==='registered')?'Worker gekoppelt, aber noch nicht über MQTT bestätigt. Den dauerhaften Worker-Dienst starten und dessen MQTT-Verbindung prüfen. Der Kopplungsbefehl allein startet keinen Worker.':'Noch kein aktiver Worker. Zuerst einen Worker starten und koppeln.'):'';
 fillMenu('edit-project',d.projects.filter(p=>p.authority.kind===(central?'central':'local')).map(p=>[p.projectId,p.name]),'Projekt auswählen');
 for(const id of ['manage-project','submit-project'])fillMenu(id,projects,'Projekt auswählen');
 for(const id of ['manage-worker','control-worker'])fillMenu(id,workers,'Worker auswählen');
 byId('central-management').hidden=!central;byId('handoff-management').hidden=!central;
 fillMenu('handoff-task',(d.tasks||[]).filter(t=>t.origin!=='local'&&t.executionId&&t.state!=='completed').map(t=>[t.projectId+':'+t.taskId,t.taskId+' · '+(d.projects.find(p=>p.projectId===t.projectId)?.name||t.projectId)]),'Aufgabe auswählen');byId('control-worker-label').hidden=!central;byId('capacity-form').hidden=central;byId('submit-target-label').hidden=!central;
 if(byId('worker-slots').value==='')byId('worker-slots').value=d.slots||1;
 fillMenu('control-task',(d.tasks||[]).filter(t=>t.state!=='completed'&&(central?t.origin!=='local':t.origin==='local')).map(t=>[t.projectId+':'+t.taskId,t.taskId+' · '+t.state+(t.paused?' · pausiert':'')]),'Aufgabe auswählen');
 showManagement();
}
function showManagement(){
 if(!managementData)return;const d=managementData,projectId=byId('manage-project').value;
 const members=(d.assignments||[]).filter(a=>a.projectId===projectId).map(a=>d.workers.find(w=>w.registrationId===a.registrationId)?.name||a.registrationId);
 const route=(d.routing||[]).find(r=>r.projectId===projectId);
 byId('manage-assignment').textContent=projectId?'Zugewiesen: '+(members.join(', ')||'noch niemand')+' · Dispatcher: '+(d.workers.find(w=>w.workerId===route?.dispatcherId)?.name||'noch keiner'):'';
 const transfer=(d.dispatcherTransfers||[]).find(t=>t.projectId===projectId);if(transfer)byId('manage-assignment').textContent+=' · Dispatcher-Wechsel: '+transfer.phase+(transfer.error?' · '+transfer.error:'');byId('manage-dispatcher-abort').hidden=!transfer||!['collecting','staging'].includes(transfer.phase);
 const eligible=(d.routing||[]).find(r=>r.projectId===byId('submit-project').value)?.members||[];
 const targets=[['pool','Projektpool'],...eligible.map(m=>[m.workerId,d.workers.find(w=>w.workerId===m.workerId)?.name||m.workerId])];
 const menu=byId('submit-target'),old=menu.value;fillMenu('submit-target',targets,'Ziel auswählen');if(!old)menu.value='pool';
 const handoffProject=byId('handoff-task').value.split(':')[0],handoffMembers=(d.routing||[]).find(r=>r.projectId===handoffProject)?.members||[];
 fillMenu('handoff-target',[['pool','Projektpool'],...handoffMembers.map(m=>[m.workerId,d.workers.find(w=>w.workerId===m.workerId)?.name||m.workerId])],'Ziel auswählen');if(!byId('handoff-target').value)byId('handoff-target').value='pool';
 const worker=d.role==='central'?d.workers.find(w=>w.registrationId===byId('control-worker').value):null;
 const c=worker?.control;byId('worker-effective').textContent=d.role==='central'?(worker?(c?(c.effective==='paused'?'Pausiert':'Aktiv')+' · '+(c.readyToStop?'Bereit zum Beenden':'Noch nicht bereit zum Beenden'):'Noch keine Steuerungsbestätigung')+(worker.requestedControl&&worker.requestedControl.commandId!==c?.commandId?' · Änderung ausstehend':''):'Worker auswählen'):(d.paused?'Pausiert':'Aktiv')+' · '+(d.readyToStop?'Bereit zum Beenden':'Noch nicht bereit zum Beenden');
 const p=d.projects.find(p=>p.projectId===byId('edit-project').value);byId('edit-version').textContent=editRevision&&p?(p.revision===editRevision?'Version '+editRevision:'Projekt wurde inzwischen geändert. Entwurf bleibt erhalten; gespeicherte Fassung bei Bedarf neu laden.') : '';
}
function loadProjectEdit(){
 const p=managementData?.projects.find(p=>p.projectId===byId('edit-project').value);editDefinition=p?.definition;editRevision=p?.revision||null;
 const d=editDefinition||{},r=d.repository||{},j=d.jira||{};
 for(const [id,value] of Object.entries({'edit-name':d.name,'edit-repository':r.url,'edit-remote':r.remote||'origin','edit-base':r.baseBranch,'edit-integration':r.integrationBranch,'edit-jira-url':j.baseUrl,'edit-jira-key':j.projectKey,'edit-jira-cloud':j.cloudId}))byId(id).value=value||'';showManagement();
}
async function managementAction(button,url,body){button.disabled=true;try{const result=await api(url,body);byId('management-result').textContent=result.message;await load();return true}catch(error){byId('management-result').textContent=error.message;return false}finally{button.disabled=false}}
if(byId('management')){
 byId('edit-project').onchange=loadProjectEdit;byId('edit-reload').onclick=loadProjectEdit;
 for(const id of ['manage-project','submit-project','control-worker','handoff-task'])byId(id).onchange=showManagement;
 byId('edit-project-form').onsubmit=async event=>{event.preventDefault();if(!editDefinition)return;const definition={...editDefinition,name:byId('edit-name').value.trim(),repository:{url:byId('edit-repository').value.trim(),remote:byId('edit-remote').value.trim(),baseBranch:byId('edit-base').value.trim(),integrationBranch:byId('edit-integration').value.trim()}};
 const url=byId('edit-jira-url').value.trim(),key=byId('edit-jira-key').value.trim(),cloud=byId('edit-jira-cloud').value.trim();if(url||key||cloud)definition.jira={baseUrl:url,projectKey:key,...(cloud?{cloudId:cloud}:{})};else delete definition.jira;
 if(await managementAction(byId('edit-save'),'api/distributed-project-update',{projectId:byId('edit-project').value,expectedRevision:editRevision,definition}))loadProjectEdit();};
 byId('manage-assign').onclick=()=>managementAction(byId('manage-assign'),'api/distributed-project-assign',{projectId:byId('manage-project').value,registrationId:byId('manage-worker').value});
 byId('manage-dispatcher').onclick=async()=>{const projectId=byId('manage-project').value,registrationId=byId('manage-worker').value,route=(managementData.routing||[]).find(r=>r.projectId===projectId);const changing=route&&route.dispatcherRegistrationId!==registrationId;
 if(changing&&!confirm('Projektverteilung für den kontrollierten Dispatcher-Wechsel kurz anhalten? Alle Projekt-Worker müssen erreichbar und Pool-Aufgaben wartend oder abgeschlossen sein.'))return;
 const signature=projectId+':'+registrationId;if(!dispatcherAttempt||dispatcherAttempt.signature!==signature)dispatcherAttempt={signature,requestId:requestId()};
 if(await managementAction(byId('manage-dispatcher'),changing?'api/distributed-dispatcher-transfer':'api/distributed-dispatcher',{projectId,registrationId,requestId:dispatcherAttempt.requestId}))dispatcherAttempt=null;};
 byId('manage-dispatcher-abort').onclick=()=>managementAction(byId('manage-dispatcher-abort'),'api/distributed-dispatcher-abort',{projectId:byId('manage-project').value});
 byId('submit-task-form').onsubmit=async event=>{event.preventDefault();const central=managementData.role==='central',workerId=byId('submit-target').value;
 const input={title:byId('submit-title').value.trim(),description:byId('submit-description').value.trim()},preference=byId('submit-agent').value.trim(),dependencies=byId('submit-dependencies').value.split(',').map(v=>v.trim()).filter(Boolean);
 const issue=byId('submit-jira').value.trim();
 const task={input,dependencies,...(issue?{source:{provider:'jira',issueId:issue}}:{}),...(preference?{agentPreference:preference}:{}),...(central?{target:workerId==='pool'?{kind:'pool'}:{kind:'worker',workerId}}:{})};const projectId=byId('submit-project').value,signature=JSON.stringify({projectId,task});
 if(!submissionAttempt||submissionAttempt.signature!==signature)submissionAttempt={signature,taskId:requestId(),submissionId:requestId()};
 if(await managementAction(byId('submit-save'),'api/distributed-submit',{projectId,task:{...task,taskId:submissionAttempt.taskId,submissionId:submissionAttempt.submissionId}})){submissionAttempt=null;byId('submit-task-form').reset();}};
 for(const [id,desired,force] of [['worker-pause','paused',false],['worker-force','paused',true],['worker-activate','active',false]])byId(id).onclick=()=>{if(force&&!confirm('Laufende Agenten jetzt für eine gesicherte Übergabe anhalten?'))return;return managementAction(byId(id),'api/distributed-worker-control',{desired,force,requestId:requestId(),...(managementData.role==='central'?{registrationId:byId('control-worker').value}:{})})};
 byId('handoff-form').onsubmit=async event=>{event.preventDefault();const [projectId,taskId]=byId('handoff-task').value.split(':'),workerId=byId('handoff-target').value;
 const body={projectId,taskId,target:workerId==='pool'?{kind:'pool'}:{kind:'worker',workerId},changeBinding:byId('handoff-binding').checked,paused:byId('handoff-paused').checked},signature=JSON.stringify(body);
 if(!handoffAttempt||handoffAttempt.signature!==signature)handoffAttempt={signature,requestId:requestId()};
 if(await managementAction(byId('handoff-save'),'api/distributed-handoff',{...body,requestId:handoffAttempt.requestId}))handoffAttempt=null;};
 for(const [id,desired] of [['task-pause','paused'],['task-activate','active']])byId(id).onclick=()=>{const [projectId,taskId]=byId('control-task').value.split(':');return managementAction(byId(id),'api/distributed-task-control',{projectId,taskId,desired,requestId:requestId()})};
 byId('capacity-form').onsubmit=event=>{event.preventDefault();return managementAction(byId('capacity-save'),'api/distributed-worker-capacity',{slots:Number(byId('worker-slots').value)})};
}
`;
