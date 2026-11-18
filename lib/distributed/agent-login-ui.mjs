export const agentLoginHtml = `<section id="agent-login-management"><h2>Agenten auf diesem Worker anmelden</h2>
<p>Eine Anmeldung gilt für alle Projekte dieses Workers, für die du den Agenten ausgewählt hast. Sie wird nur hier gespeichert. Andere Worker und die Zentrale erhalten keine Anmeldedaten. Vorhandene separate Projektanmeldungen bleiben erhalten und haben Vorrang.</p>
<div id="agent-login-list"></div><p id="agent-login-result" role="status"></p></section>`;

export const agentLoginScript = `
function renderAgentLogins(d){
 const box=byId('agent-login-list');if(!box||!document.querySelectorAll)return;byId('agent-login-management').hidden=!d.agentLogins;if(!d.agentLogins)return;
 for(const agent of d.agentLogins){
  let card=byId('agent-login-'+agent.kind);
  if(!card){
   card=document.createElement('section');card.id='agent-login-'+agent.kind;
   const title=document.createElement('h3');title.textContent=agent.kind==='codex'?'Codex':'Claude';card.append(title);
   const status=document.createElement('p');status.dataset.authStatus='';status.setAttribute('role','status');card.append(status);
   const start=document.createElement('button');start.type='button';start.dataset.authStart='';start.textContent='Anmelden';card.append(start);
   const prompt=document.createElement('div');prompt.dataset.authPrompt='';
   const link=document.createElement('a');link.target='_blank';link.rel='noopener noreferrer';link.textContent='Anmeldeseite öffnen';prompt.append(link);
   const code=document.createElement('p');code.dataset.authDevice='';prompt.append(code);
   const form=document.createElement('form');form.autocomplete='off';
   const label=document.createElement('label');label.textContent=agent.kind==='codex'?'Rücksprung-Adresse aus der Browser-Adresszeile ':'Code von der Claude-Anmeldeseite ';const input=document.createElement('input');input.type='password';input.autocomplete='off';input.required=true;input.maxLength=agent.kind==='codex'?8192:4096;input.setAttribute('aria-label',agent.kind==='codex'?'Codex Rücksprung-Adresse':'Claude-Anmeldecode');label.append(input);form.append(label);
   const submit=document.createElement('button');submit.type='submit';submit.textContent=agent.kind==='codex'?'Browser-Anmeldung abschließen':'Code bestätigen';form.append(submit);if(agent.kind==='codex'){const help=document.createElement('p');help.textContent='Nach der Anmeldung führt OpenAI den Browser zu http://127.0.0.1:1455 zurück. Falls diese Seite nicht erreichbar ist: die vollständige Adresse aus der Adresszeile hier einfügen. Es müssen keine Ports freigegeben werden. Die Adresse nicht im Chat teilen.';form.prepend(help)}prompt.append(form);card.append(prompt);
   const cancel=document.createElement('button');cancel.type='button';cancel.dataset.authCancel='';cancel.textContent='Anmeldung abbrechen';card.append(cancel);
   if(agent.kind==='codex'){
    const keyForm=document.createElement('form');keyForm.dataset.authKey='';keyForm.autocomplete='off';
    const label=document.createElement('label');label.textContent='OpenAI API-Key ';const key=document.createElement('input');key.type='password';key.autocomplete='new-password';key.required=true;key.minLength=16;key.maxLength=4096;key.setAttribute('aria-label','OpenAI API-Key');label.append(key);keyForm.append(label);
    const save=document.createElement('button');save.type='submit';save.textContent='Mit API-Key anmelden';keyForm.append(save);
    const note=document.createElement('p');note.textContent='Gilt für alle Projekte dieses Workers. API-Nutzung wird über dein OpenAI-API-Konto abgerechnet. Der gespeicherte Key wird nicht erneut angezeigt.';keyForm.append(note);const keyDetails=document.createElement('details');keyDetails.dataset.authKeyDetails='';const keySummary=document.createElement('summary');keySummary.textContent='Alternative: API-Key mit separater API-Abrechnung';keyDetails.append(keySummary,keyForm);card.append(keyDetails);
    const hint=document.createElement('p');hint.textContent='Alternative: ChatGPT-Anmeldung mit Gerätecode. Dafür muss die Gerätecode-Anmeldung in deinem ChatGPT-Konto aktiviert sein. ';const settings=document.createElement('a');settings.href='https://chatgpt.com/#settings/Security';settings.target='_blank';settings.rel='noopener noreferrer';settings.textContent='ChatGPT-Sicherheitseinstellungen';hint.append(settings);const deviceDetails=document.createElement('details');deviceDetails.dataset.authDeviceDetails='';const deviceSummary=document.createElement('summary');deviceSummary.textContent='Alternative: Gerätecode-Anmeldung';const deviceButton=document.createElement('button');deviceButton.type='button';deviceButton.dataset.authDeviceStart='';deviceButton.textContent='Mit Gerätecode anmelden';deviceDetails.append(deviceSummary,hint,deviceButton);card.append(deviceDetails);
   }
   box.append(card);
  }
  const s=agent.session,waiting=s?.state==='waiting',start=card.querySelector('[data-auth-start]'),prompt=card.querySelector('[data-auth-prompt]'),form=prompt.querySelector('form'),cancel=card.querySelector('[data-auth-cancel]');
  card.querySelector('[data-auth-status]').textContent=s?.message||(agent.ready?'Anmeldung hinterlegt · für alle Projekte dieses Workers':'Noch nicht angemeldet');
  start.hidden=waiting;start.textContent=agent.kind==='codex'?'Mit ChatGPT anmelden':agent.ready?'Erneut anmelden':'Anmelden';prompt.hidden=!waiting||!s.url;cancel.hidden=!waiting;
  const link=prompt.querySelector('a');if(waiting&&s.url)link.href=s.url;else link.removeAttribute('href');
  card.querySelector('[data-auth-device]').textContent=s?.deviceCode?'Gerätecode: '+s.deviceCode:'';
  form.hidden=!waiting||!s.needsCode||(agent.kind==='codex'&&s.method!=='browser');
  if(!waiting)form.reset();
  const action=async(url,body,button)=>{button.disabled=true;try{const result=await api(url,{kind:agent.kind,...body});byId('agent-login-result').textContent=result.message;await load()}catch(error){byId('agent-login-result').textContent=error.message}finally{button.disabled=false}};
  start.onclick=()=>action('api/distributed-agent-login-start',agent.kind==='codex'?{method:'browser'}:{},start);
  const deviceButton=card.querySelector('[data-auth-device-start]');if(deviceButton){card.querySelector('[data-auth-device-details]').hidden=waiting;deviceButton.onclick=()=>action('api/distributed-agent-login-start',{method:'device'},deviceButton)};
  cancel.onclick=()=>action('api/distributed-agent-login-cancel',{sessionId:s.id},cancel);
  const keyForm=card.querySelector('[data-auth-key]');if(keyForm){card.querySelector('[data-auth-key-details]').hidden=waiting;keyForm.onsubmit=event=>{event.preventDefault();const input=keyForm.querySelector('input'),apiKey=input.value;input.value='';return action('api/distributed-agent-login-start',{method:'api-key',apiKey},keyForm.querySelector('button'))}};
  form.onsubmit=event=>{event.preventDefault();const input=form.querySelector('input'),code=input.value;input.value='';return action('api/distributed-agent-login-input',{sessionId:s.id,code},form.querySelector('button'))};
 }
}
`;
