export const accessHtml = `<section id="api-token-management"><h2>MCP-Zugänge dieser Instanz</h2>
<p>Jeder Token erlaubt den MCP-Zugriff auf diese Instanz und ihre Projekte. Für verschiedene Programme kannst du getrennte Tokens verwenden und einzeln löschen. Die Web-Anmeldung bleibt davon unabhängig.</p>
<p>MCP-Adresse: <code id="api-token-url"></code></p>
<form id="api-token-form" autocomplete="off"><label>Bezeichnung <input id="api-token-name" type="text" maxlength="80" required placeholder="z. B. Codex auf meinem Rechner"></label>
<label>API-Token <input id="api-token-value" type="password" minlength="32" maxlength="4096" autocomplete="new-password" required></label>
<button id="api-token-generate" type="button">Zufälligen Token einsetzen</button><button type="submit">Token eintragen</button>
<p>Vor dem Speichern den Token in deinem MCP-Client hinterlegen. Gespeicherte Werte werden nicht erneut angezeigt.</p></form>
<p id="api-token-result" role="status"></p><div class="scroll"><table><thead><tr><th>Bezeichnung</th><th>Erstellt</th><th>Zuletzt verwendet</th><th></th></tr></thead><tbody id="api-token-list"></tbody></table></div></section>`;

export const accessScript = `
function renderApiTokens(d){
 const list=byId('api-token-list');if(!list)return;list.replaceChildren();
 const url=byId('api-token-url');if(url){const base=(d.role==='central'?d.centralUrl:d.workerAddress?.url)||location.origin+location.pathname;url.textContent=(base.endsWith('/')?base.slice(0,-1):base)+'/mcp'}
 for(const token of d.apiTokens||[]){const row=document.createElement('tr');for(const value of [token.name,new Date(token.createdAt).toLocaleString(),token.lastUsedAt?new Date(token.lastUsedAt).toLocaleString():'Noch nicht verwendet']){const cell=document.createElement('td');cell.textContent=value;row.append(cell)}
 const cell=document.createElement('td'),button=document.createElement('button');button.type='button';button.textContent='Token löschen';button.onclick=async()=>{if(!confirm('Token „'+token.name+'“ löschen? Verbundene Programme mit diesem Token verlieren ihren Zugriff.'))return;try{button.disabled=true;const result=await api('api/distributed-api-token-revoke',{id:token.id});byId('api-token-result').textContent=result.message;await load()}catch(error){byId('api-token-result').textContent=error.message}finally{button.disabled=false}};cell.append(button);row.append(cell);list.append(row)}
 if(!(d.apiTokens||[]).length){const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=4;cell.textContent='Noch kein API-Token eingetragen. MCP-Anfragen werden bis dahin abgewiesen.';row.append(cell);list.append(row)}
}
if(byId('api-token-form')){
 byId('api-token-generate').onclick=async()=>{const bytes=crypto.getRandomValues(new Uint8Array(32));const value=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');const input=byId('api-token-value');input.value=value;input.type='text';byId('api-token-result').textContent='Token erzeugt. Jetzt für deinen Client kopieren und anschließend eintragen.';input.focus();input.select()};
 byId('api-token-form').onsubmit=async event=>{event.preventDefault();const button=event.submitter;try{if(button)button.disabled=true;const result=await api('api/distributed-api-token-add',{name:byId('api-token-name').value,value:byId('api-token-value').value});byId('api-token-form').reset();byId('api-token-value').type='password';byId('api-token-result').textContent=result.message;await load()}catch(error){byId('api-token-result').textContent=error.message}finally{if(button)button.disabled=false}};
}
`;
