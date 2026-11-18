export const outgoingTransferHtml = `<section id="project-transfer-management"><h2>Lokales Projekt an die Zentrale übertragen</h2>
<p>Die Zentrale übernimmt die gemeinsamen Projekteinstellungen. Projekt-ID, Repository, Agentenanmeldungen und lokale Aufgaben bleiben auf diesem Worker erhalten. Auf der Zentrale muss die Übertragung anschließend angenommen werden.</p>
<form id="project-transfer-form"><label>Lokales Projekt <select id="project-transfer-project"><option value="">Projekt auswählen</option></select></label><button id="project-transfer-request" type="submit">Übertragung anfragen</button></form>
<p id="project-transfer-result" role="status"></p><div id="project-transfer-list"></div></section>`;

export const incomingTransferHtml = `<section id="project-transfer-management"><h2>Projekte von Workern übernehmen</h2>
<p>Hier erscheinen Übertragungen, die am jeweiligen Worker angefragt wurden. Mit der Übernahme wird das vorhandene Projekt zentral verwaltet und seinem bisherigen Worker zugewiesen. Anschließend bei Bedarf die Aufgabenverteilung einrichten.</p>
<p id="project-transfer-result" role="status"></p><div id="project-transfer-list"></div></section>`;

export const projectTransferScript = `
let projectTransferData=null,projectTransferAttempt=null;
function updateProjectTransferButton(){const d=projectTransferData,button=byId('project-transfer-request');if(!d||!button)return;const projectId=byId('project-transfer-project').value;button.disabled=!d.paired||!projectId||(d.projectTransfers||[]).some(r=>r.projectId===projectId&&['pending','awaiting_definition'].includes(r.state))}
function renderProjectTransfers(d){
 const list=byId('project-transfer-list');if(!list)return;projectTransferData=d;list.replaceChildren();
 if(projectTransferAttempt&&(d.projectTransfers||[]).some(r=>r.requestId===projectTransferAttempt.requestId&&['failed','rejected','completed'].includes(r.state)))projectTransferAttempt=null;
 const states={pending:'Wartet auf Annahme durch die Zentrale',accepted:'Übernommen',awaiting_definition:'Zentrale hat angenommen; Bestätigung wird übertragen',completed:'Zentral verwaltet',rejected:'Übertragung abgelehnt',failed:'Zentrale konnte die Anfrage nicht annehmen. Version und Kopplung prüfen und erneut anfragen.'};
 if(d.role!=='central'){
  const local=d.projects.filter(p=>p.authority.kind==='local');fillMenu('project-transfer-project',local.map(p=>[p.projectId,p.name]),'Projekt auswählen');
  byId('project-transfer-form').hidden=!d.paired||!local.length;
  updateProjectTransferButton();
  if(!d.paired){const p=document.createElement('p');p.textContent='Diesen Worker zuerst mit einer Zentrale koppeln.';list.append(p)}
 }
 for(const request of d.projectTransfers||[]){const row=document.createElement('div');row.className='card';const title=document.createElement('strong');title.textContent=request.project?.definition.name||request.name;row.append(title);const summary=document.createElement('p');summary.textContent=(d.role==='central'?(d.workers.find(w=>w.workerId===request.workerId)?.name||request.workerId)+' · ':'')+(states[request.state]||request.state);row.append(summary);
  if(d.role==='central'&&request.state==='pending'){const repo=document.createElement('p');repo.textContent=request.project.definition.repository.url;row.append(repo);for(const [accept,label] of [[true,'Projekt übernehmen'],[false,'Ablehnen']]){const button=document.createElement('button');button.type='button';button.textContent=label;button.onclick=async()=>{if(!confirm(accept?'Projekt „'+request.project.definition.name+'“ von diesem Worker zentral übernehmen? Die lokalen Arbeitsbereiche bleiben erhalten.':'Projektübertragung ablehnen? Das Projekt bleibt lokal verwaltet.'))return;try{button.disabled=true;const result=await api('api/distributed-project-transfer-decide',{requestId:request.requestId,accept});byId('project-transfer-result').textContent=result.message;await load()}catch(error){byId('project-transfer-result').textContent=error.message}finally{button.disabled=false}};row.append(button)}}list.append(row)}
 if(!(d.projectTransfers||[]).length&&d.role==='central'){const p=document.createElement('p');p.className='muted';p.textContent='Noch keine Projektübertragung angefragt.';list.append(p)}
}
if(byId('project-transfer-project'))byId('project-transfer-project').onchange=updateProjectTransferButton;
if(byId('project-transfer-form'))byId('project-transfer-form').onsubmit=async event=>{event.preventDefault();const d=projectTransferData,project=d.projects.find(p=>p.projectId===byId('project-transfer-project').value);if(!project)return;
 if(!confirm('Projekt „'+project.name+'“ zur Übernahme an die Zentrale senden? Bis zur Entscheidung werden seine gemeinsamen Einstellungen nicht mehr lokal geändert.'))return;
 const signature=project.projectId+':'+project.revision;if(!projectTransferAttempt||projectTransferAttempt.signature!==signature)projectTransferAttempt={signature,requestId:requestId()};
 const button=byId('project-transfer-request');try{button.disabled=true;const result=await api('api/distributed-project-transfer-request',{projectId:project.projectId,expectedRevision:project.revision,requestId:projectTransferAttempt.requestId});projectTransferAttempt=null;byId('project-transfer-result').textContent=result.message;await load()}catch(error){byId('project-transfer-result').textContent=error.message}finally{updateProjectTransferButton()}};
`;
