export const projectSetupHtml = `
<section id="local-setup" hidden><h2>Projekt für die Ausführung vorbereiten</h2>
<p>Wähle ein zugewiesenes Projekt. Dieser Worker lädt den Quellcode herunter und legt für jeden ausgewählten Agenten einen eigenen Arbeitsbereich an. Die Anmeldung im Abschnitt „Agenten auf diesem Worker anmelden“ gilt standardmäßig für alle seine Projekte.</p>
<label>Projekt <select id="setup-project"><option value="">Projekt auswählen</option></select></label>
<p id="setup-project-hint" class="muted"></p>
<form id="setup-prepare"><h3>1. Quellcode und Git-Zugang</h3>
<p id="setup-repository" class="muted"></p>
<label><input id="setup-clone" type="checkbox" checked> Repository auf diesen Worker herunterladen</label>
<p>Vorhandene Repositorys werden nicht gelöscht. Für ein privates Repository den hier hinterlegten Git-Zugang auswählen.</p>
<p><label><input id="setup-git" type="checkbox"> Hinterlegten Git-Zugang verwenden</label>
<label id="setup-jira-label"><input id="setup-jira" type="checkbox"> Hinterlegten Jira-Zugang verwenden</label></p>
<p id="setup-secrets" class="muted"></p>
<h3>2. Autor der Git-Commits</h3><p>Mit diesem Namen und dieser E-Mail-Adresse werden die Änderungen der Agenten im Repository gespeichert. Dies sind keine Anmeldedaten.</p>
<p><label>Name <input id="setup-author" type="text" required></label><label>E-Mail-Adresse <input id="setup-email" type="email" required></label></p>
<h3>3. Agenten auswählen</h3><p>Welche Agenten sollen auf diesem Worker für das Projekt arbeiten können?</p>
<p><label><input id="setup-codex" type="checkbox" checked> Codex</label><label><input id="setup-claude" type="checkbox"> Claude</label></p>
<button id="setup-prepare-save" type="submit" class="btn primary">Projekt herunterladen und vorbereiten</button></form>
<p id="setup-result" role="status"></p><pre id="setup-status"></pre>
<section id="setup-login-section"><h3>4. Anmeldung prüfen</h3><p>Fehlt noch eine Anmeldung? Im Abschnitt <a href="#agent-login-management" id="setup-open-agent-login">Agenten auf diesem Worker anmelden</a> oben kannst du dich direkt anmelden. Danach kann der ausgewählte Agent für dieses und weitere Projekte arbeiten.</p>
<details><summary>Erweitert: Anmeldung über die Kommandozeile</summary><p>Alternativ auf diesem Worker ausführen. Bei Docker zuerst in den Ordner seiner Compose-Datei wechseln. Auch diese Anmeldung gilt für alle Projekte dieses Workers.</p><pre id="setup-login"></pre></details></section>
<details><summary>Erweitert: bereits vorhandenes Repository verwenden</summary>
<form id="setup-bind"><p>Nur verwenden, wenn Repository und Agentenkonfiguration bereits manuell eingerichtet wurden. Die Pfade müssen auf diesem Worker verfügbar sein; bei Docker innerhalb des Containers. Ein nicht eingebundener Host-Pfad kann nicht verwendet werden.</p>
<p><label>Repository-Verzeichnis <input id="setup-bind-clone" type="text" required></label><label>Verzeichnis für Agenten-Arbeitsbereiche <input id="setup-bind-worktrees" type="text" required></label></p>
<p><label>Datei mit lokalen Zugangsdaten-Verweisen (JSON, optional) <input id="setup-bind-secrets" type="text"></label><label>Datei mit Agenteneinstellungen (JSON) <input id="setup-bind-agents" type="text" required></label></p>
<button id="setup-bind-save" type="submit">Vorhandenes Repository prüfen und verwenden</button></form></details>
</section>`;

export const projectSetupScript = `
let localSetupData=null,localSetupSignature='';
function renderLocalSetup(d){
 const section=byId('local-setup');if(!section)return;section.hidden=!d.localSetup;if(!d.localSetup)return;
 localSetupData=d;const menu=byId('setup-project'),signature=JSON.stringify(d.projects.map(p=>[p.projectId,p.name]));
 if(signature!==localSetupSignature){localSetupSignature=signature;const selected=menu.value;menu.replaceChildren();const empty=document.createElement('option');empty.value='';empty.textContent='Projekt auswählen';menu.append(empty);for(const p of d.projects){const option=document.createElement('option');option.value=p.projectId;option.textContent=p.name;menu.append(option)}menu.value=d.projects.some(p=>p.projectId===selected)?selected:''}
 const refs=d.secretReferences||{};byId('setup-secrets').textContent=['Git-Zugang: '+(refs.git?.available?'hinterlegt':'nicht hinterlegt'),'Jira-Zugang: '+(refs.jiraEmail?.available&&refs.jiraToken?.available?'hinterlegt':'nicht hinterlegt')].join(' · ');
 showLocalSetup();
}
function showLocalSetup(reset=false){
 if(!localSetupData)return;const selected=byId('setup-project').value,p=localSetupData.localSetup.projects.find(p=>p.projectId===selected);
 const project=localSetupData.projects.find(p=>p.projectId===selected);
 const hint=byId('setup-project-hint');if(hint)hint.textContent=!localSetupData.projects.length?(localSetupData.paired?'Noch kein Projekt zugewiesen. Auf der Zentrale ein Projekt anlegen und diesem Worker zuweisen.':'Noch kein Projekt vorhanden. Oben ein Projekt anlegen oder diesen Worker mit einer Zentrale koppeln.'):!selected?'Zuerst ein Projekt auswählen.':'';
 const repository=byId('setup-repository');if(repository)repository.textContent=project?'Repository: '+project.definition.repository.url:'';
 const jiraLabel=byId('setup-jira-label');if(jiraLabel)jiraLabel.hidden=!project?.definition.jira;
 byId('setup-prepare-save').disabled=!selected;
 const state={unconfigured:'Noch nicht vorbereitet',preparing:'Repository und Arbeitsbereiche werden vorbereitet …',configured:'Projekt vorbereitet',needs_attention:'Vorbereitung fehlgeschlagen. Angaben prüfen und erneut versuchen.',interrupted:'Vorbereitung wurde unterbrochen. Erneut versuchen.'};
 byId('setup-status').textContent=p?(state[p.state]||p.state)+'\\n'+p.agents.map(a=>a.name+': '+(a.ready?'Anmeldung hinterlegt'+(a.scope==='worker'?' (Worker)':' (Projekt)'):'noch anmelden')).join('\\n'):'';
 const loginSection=byId('setup-login-section');if(loginSection)loginSection.hidden=!p?.configurationReady;
 byId('setup-prepare').hidden=Boolean(p?.configurationReady);
 byId('setup-login').textContent=p?.configurationReady?p.login.join('\\n\\n'):'';
 if(reset){const b=p?.binding||{};byId('setup-bind-clone').value=b.clone||'';byId('setup-bind-worktrees').value=b.worktrees||'';byId('setup-bind-secrets').value=b.secretsFile||'';byId('setup-bind-agents').value=b.agentConfigFile||''}
}
if(byId('setup-project')){
 const loginLink=byId('setup-open-agent-login');if(loginLink)loginLink.onclick=event=>{event.preventDefault();byId('agent-login-management')?.scrollIntoView({behavior:'smooth'})};
 byId('setup-project').onchange=()=>showLocalSetup(true);
 const setupAction=async(button,url,body)=>{button.disabled=true;try{if(!byId('setup-project').value)throw Error('Zuerst ein Projekt auswählen.');const result=await api(url,{projectId:byId('setup-project').value,...body});byId('setup-result').textContent=result.message;await load();showLocalSetup(true)}catch(error){byId('setup-result').textContent=error.message}finally{button.disabled=false}};
 byId('setup-prepare').onsubmit=event=>{event.preventDefault();return setupAction(byId('setup-prepare-save'),'api/distributed-project-prepare',{options:{cloneRepository:byId('setup-clone').checked,useGitSecret:byId('setup-git').checked,useJiraSecrets:byId('setup-jira').checked,gitAuthorName:byId('setup-author').value,gitAuthorEmail:byId('setup-email').value,agents:['codex','claude'].filter(name=>byId('setup-'+name).checked)}})};
 byId('setup-bind').onsubmit=event=>{event.preventDefault();return setupAction(byId('setup-bind-save'),'api/distributed-project-bind',{binding:{clone:byId('setup-bind-clone').value,worktrees:byId('setup-bind-worktrees').value,secretsFile:byId('setup-bind-secrets').value||null,agentConfigFile:byId('setup-bind-agents').value||null}})};
}
`;
