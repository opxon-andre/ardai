'use strict';
const { Model, STATUS, detail } = require('./model.cjs');
const { endpoint } = require('./client.cjs');
const { configure: configureMcp, syncExisting, removePrivate } = require('./workspace-mcp.cjs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');

function createExtension(vscode, context, dependencies = {}) {
  const changed = new vscode.EventEmitter();
  const documents = new Map(), documentChanged = new vscode.EventEmitter();
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 40);
  let disposed = false, configuring = false;
  let filter = context.workspaceState.get('ardai.instanceFilter', '');
  const pollMs = () => Math.max(5, Math.min(300, vscode.workspace.getConfiguration('ardai').get('refreshSeconds', 10))) * 1000;
  const model = new Model(context, { tokenChanged: syncExisting, tokenRemoved: removePrivate, ...dependencies, pollMs: pollMs(), changed: () => update() });
  function update() {
    if (disposed) return;
    if (filter && model.snapshot && !model.snapshot.instances.some((instance) => instance.id === filter)) {
      filter = ''; context.workspaceState.update('ardai.instanceFilter', '');
    }
    changed.fire();
    for (const uri of documents.values()) documentChanged.fire(uri);
    const instances = model.snapshot?.instances || [], running = model.snapshot?.tasks.filter((t) => t.status === 'running').length || 0;
    status.text = !model.connection ? '$(plug) ardai: Verbinden' : model.fresh() ? `$(hubot) ardai: ${running} laufend` : '$(warning) ardai: offline';
    status.tooltip = model.error || (model.connection ? `${model.connection.url}\n${instances.filter((i) => i.online).length}/${instances.length} Instanzen erreichbar\nStand: ${model.snapshot?.at || '-'}` : 'Mit ardai verbinden');
    status.command = model.connection ? 'ardai.refresh' : 'ardai.connect'; status.show();
  }
  function placeholder(label, command) { const item = new vscode.TreeItem(label); if (command) item.command = { command, title: label }; return item; }
  function instanceItem(instance, group) {
    const tasks = (model.snapshot?.tasks || []).filter((task) => task.instanceId === instance.id && (!task.archivedAt || vscode.workspace.getConfiguration('ardai').get('showArchived', false)));
    const item = new vscode.TreeItem(instance.name || instance.id, group ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
    item.id = (group ? 'tasks:' : 'instance:') + instance.id; item.instance = instance; item.connection = model.connection;
    item.description = `${instance.online === true && model.fresh() ? 'online' : instance.online === undefined ? 'Status unbekannt' : 'offline / veraltet'}${group ? ` · ${tasks.length} Aufgaben` : ''}`;
    item.tooltip = [instance.name, instance.url, instance.error, instance.at ? 'Letzter Stand: ' + new Date(instance.at).toLocaleString() : ''].filter(Boolean).join('\n');
    item.iconPath = new vscode.ThemeIcon(instance.online && model.fresh() ? 'remote' : 'warning');
    item.contextValue = model.snapshot?.backend === 'distributed' ? (model.snapshot.mode === 'central' && instance.self ? 'ardaiSelf' : 'ardaiDistributedWorker') : instance.self || instance.id === model.snapshot?.self ? 'ardaiSelf' : 'ardaiInstance';
    return item;
  }
  function taskItem(task) {
    const item = new vscode.TreeItem(`${task.remoteTaskId || task.id} — ${task.title || '-'}`);
    item.id = 'task:' + task.id; item.taskId = task.id; item.connection = model.connection;
    const actions = model.actions(task);
    item.contextValue = 'ardaiTask.' + actions.join('.');
    item.description = `${task.projectName ? task.projectName + ' · ' : ''}${STATUS[task.status] || task.status} · ${task.assignedAgent || task.lastAgent || task.preferredAgent || '-'}${task.archivedAt ? ' · archiviert' : ''}`;
    item.tooltip = detail(task, model.snapshot, model.fresh());
    item.iconPath = new vscode.ThemeIcon({ running: 'play-circle', done: 'pass', failed: 'error', stopped: 'debug-pause', 'needs-human': 'question', 'handed-over': 'arrow-right' }[task.status] || 'circle-outline');
    item.command = { command: 'ardai.task.details', title: 'Aufgabendetails', arguments: [item] };
    return item;
  }
  const tasksProvider = {
    onDidChangeTreeData: changed.event,
    getTreeItem: (item) => item,
    getChildren: (parent) => {
      if (!model.connection) return [placeholder('Mit ardai verbinden', 'ardai.connect')];
      if (!model.snapshot) return [placeholder(model.error || 'Status wird abgerufen …', 'ardai.refresh')];
      if (parent?.instance) return model.snapshot.tasks.filter((task) => task.instanceId === parent.instance.id && (!task.archivedAt || vscode.workspace.getConfiguration('ardai').get('showArchived', false))).map(taskItem);
      if (parent) return [];
      const instances = model.snapshot.instances.filter((instance) => !filter || filter === instance.id);
      return instances.length ? instances.map((instance) => instanceItem(instance, true)) : [placeholder('Noch keine Instanzen. Instanz anlegen', 'ardai.instance.add')];
    },
  };
  const instancesProvider = { onDidChangeTreeData: changed.event, getTreeItem: (item) => item,
    getChildren: () => !model.connection ? [placeholder('Mit ardai verbinden', 'ardai.connect')] : (model.snapshot?.instances || []).length ? model.snapshot.instances.map((instance) => instanceItem(instance, false)) : [placeholder(model.snapshot ? 'Instanz anlegen' : 'Status wird abgerufen …', model.snapshot ? 'ardai.instance.add' : 'ardai.refresh')] };
  const tasksView = vscode.window.createTreeView('ardai.tasks', { treeDataProvider: tasksProvider });
  const instancesView = vscode.window.createTreeView('ardai.instances', { treeDataProvider: instancesProvider });
  const contentProvider = { onDidChange: documentChanged.event, provideTextDocumentContent: (uri) => {
    let repository, key;
    try { [repository, key] = JSON.parse(uri.query); } catch { return 'Ungültige Aufgabendetails.'; }
    if (repository !== model.connection?.repository) return 'Diese Details gehören zu einer anderen Verbindung. Aufgabe erneut im Baum öffnen.';
    return (model.error ? `Verbindungsfehler: ${model.error}\nLetzter bekannter Stand:\n\n` : '') + detail(model.task(key), model.snapshot || {}, model.fresh());
  } };
  function register(name, fn) {
    context.subscriptions.push(vscode.commands.registerCommand(name, async (...args) => {
      try { return await fn(...args); } catch (error) { if (!disposed) await vscode.window.showErrorMessage('ardai: ' + error.message); }
    }));
  }
  function ensureConnection(connection) { if (connection !== model.connection) throw new Error('Verbindung geändert. Auswahl erneut öffnen.'); }
  async function chooseTask(item) {
    if (item?.connection) ensureConnection(item.connection);
    if (item?.taskId) return model.task(item.taskId);
    const pick = await vscode.window.showQuickPick((model.snapshot?.tasks || []).map((task) => ({ label: `${task.remoteTaskId || task.id} — ${task.title || ''}`, description: task.instanceName, task })), { title: 'Aufgabe auswählen' });
    return pick?.task;
  }
  async function chooseInstance(item) {
    if (item?.connection) ensureConnection(item.connection);
    if (item?.instance) return item.instance;
    const pick = await vscode.window.showQuickPick((model.snapshot?.instances || []).filter((i) => !i.self && i.id !== model.snapshot.self).map((instance) => ({ label: instance.name || instance.id, description: instance.url, instance })), { title: 'Instanz auswählen' });
    return pick?.instance;
  }
  register('ardai.connect', async () => {
    if (configuring) return; configuring = true;
    try {
      const url = await vscode.window.showInputBox({ title: 'ardai verbinden', prompt: 'Adresse der Zentrale oder eines Workers (MCP muss aktiv sein)', value: model.connection?.url || 'http://127.0.0.1:4711', ignoreFocusOut: true,
        validateInput: (value) => { try { endpoint(value); } catch (error) { return error.message; } } });
      if (!url) return;
      const token = await vscode.window.showInputBox({ title: 'API-Token', prompt: 'Instanz-Token aus der ardai-Web-UI: MCP-Zugänge dieser Instanz', password: true, ignoreFocusOut: true });
      if (!token) return;
      await model.connect(url, token); filter = ''; await context.workspaceState.update('ardai.instanceFilter', ''); update();
    } finally { configuring = false; }
  });
  register('ardai.mcp.configureWorkspace', async () => {
    if (!vscode.workspace.isTrusted && vscode.workspace.isTrusted !== undefined) throw new Error('Workspace zuerst als vertrauenswürdig öffnen.');
    const folders=vscode.workspace.workspaceFolders||[];
    if(!folders.length)throw new Error('Zuerst einen Projektordner in VS Code öffnen.');
    if(vscode.env?.remoteName && context.extension?.extensionKind===vscode.ExtensionKind?.UI)throw new Error('ardai Control für diesen Remote-/WSL-Workspace installieren.');
    const folder=folders.length===1?folders[0]:(await vscode.window.showQuickPick(folders.map(folder=>({label:folder.name,folder})),{title:'Workspace für Codex und Claude auswählen'}))?.folder;
    if(!folder)return;
    if(!['file','vscode-remote'].includes(folder.uri.scheme))throw new Error('MCP-Einrichtung benötigt einen lokalen oder Remote-Datei-Workspace.');
    const targets=[path.join(folder.uri.fsPath,'.codex/config.toml'),path.join(folder.uri.fsPath,'.mcp.json')];
    if((vscode.workspace.textDocuments||[]).some(d=>d.isDirty&&targets.includes(d.uri.fsPath)))throw new Error('Offene Änderungen an .codex/config.toml bzw. .mcp.json zuerst speichern.');
    if(!model.connection)throw new Error('Zuerst die gewünschte Zentrale oder den Worker über „ardai: Verbinden“ auswählen.');
    const connection=model.connection;
    if(!await model.refresh())throw new Error(model.error||'ardai ist nicht erreichbar.');
    ensureConnection(connection);
    const selection=await vscode.window.showQuickPick([{label:'Keine feste Projektzuordnung',projectId:null},...(model.snapshot.projects||[]).map(p=>({label:p.name,description:p.projectId,projectId:p.projectId}))],{title:'Projekt dieses Workspaces in ardai (optional)'});
    if(!selection)return;
    try{const version=execFileSync('node',['--version'],{timeout:5000,encoding:'utf8',stdio:['ignore','pipe','ignore']});if(Number(version.trim().replace(/^v/,'').split('.')[0])<18)throw new Error();}catch{throw new Error('Node.js ab Version 18 muss in dieser lokalen bzw. Remote-Umgebung im PATH verfügbar sein.');}
    const token=await context.secrets.get(model.key(connection.url));ensureConnection(connection);
    if(!token)throw new Error('Instanz-Token fehlt. Erneut verbinden.');
    const result=(dependencies.configureWorkspaceMcp||configureMcp)({workspace:folder.uri.fsPath,url:connection.url,token,projectId:selection.projectId});
    await vscode.window.showInformationMessage('ardai-MCP für Codex und Claude in „'+folder.name+'“ eingerichtet. Beide Clients neu starten und ihre MCP-Freigabe bestätigen. Andere Instanzen lassen sich zusätzlich einrichten.');
    return result;
  });
  register('ardai.disconnect', async () => { await model.disconnect(); });
  register('ardai.refresh', async () => { if (!await model.refresh(true) && model.error) throw new Error(model.error); });
  register('ardai.filterInstances', async () => {
    const selected = await vscode.window.showQuickPick([{ label: 'Alle Instanzen', id: '' }, ...(model.snapshot?.instances || []).map((i) => ({ label: i.name || i.id, id: i.id }))], { title: 'Aufgaben nach Instanz filtern' });
    if (selected) { filter = selected.id; await context.workspaceState.update('ardai.instanceFilter', filter); update(); }
  });
  register('ardai.task.details', async (item) => {
    const task = await chooseTask(item); if (!task) return;
    const uri = vscode.Uri.from({ scheme: 'ardai-task', path: '/' + encodeURIComponent(model.connection.repository) + '/' + encodeURIComponent(task.instanceId) + '/' + encodeURIComponent(task.remoteTaskId || task.id) + '.txt', query: JSON.stringify([model.connection.repository, task.id]) });
    documents.set(uri.toString(), uri);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: true });
  });
  for (const [action, label] of [['stop', 'Stoppen'], ['retry', 'Fortsetzen'], ['clean', 'Verwerfen (Clean)'], ['archive', 'Archivieren'], ['unarchive', 'Wiederherstellen'], ['pause', 'Pausieren'], ['activate', 'Aktivieren']]) {
    register('ardai.task.' + action, async (item) => {
      const task = await chooseTask(item); if (!task) return;
      if (!model.actions(task).includes(action)) throw new Error('Aktion aktuell nicht möglich oder Daten veraltet.');
      const connection = model.connection;
      const id = task.remoteTaskId || task.id, instance = task.instanceName || task.instanceId;
      if (action === 'clean') {
        const answer = await vscode.window.showInputBox({ title: `${id} auf ${instance} verwerfen`, prompt: `Löscht Task-Branch lokal und remote sowie den ardai-Eintrag. Jira bleibt unverändert. Zum Bestätigen ${id} eingeben.`, ignoreFocusOut: true });
        if (answer !== id) return;
      } else if (await vscode.window.showWarningMessage(`${label}: ${id} auf ${instance}?`, { modal: true }, label) !== label) return;
      ensureConnection(connection);
      const result = await model.perform(action, task.id);
      const message = typeof result === 'string' ? result : result.message || JSON.stringify(result);
      if (/unklar|fehlgeschlagen|übersprungen/i.test(message)) await vscode.window.showWarningMessage(message);
      else await vscode.window.showInformationMessage(message + ' Der nächste Statusabruf bestätigt das Ergebnis.');
    });
  }
  register('ardai.instance.add', async () => {
    if (!model.connection) throw new Error('Zuerst mit ardai verbinden.');
    if (model.snapshot?.backend === 'distributed') throw new Error('Worker über die Weboberfläche koppeln: ardai: Weboberfläche öffnen.');
    const connection = model.connection;
    const name = await vscode.window.showInputBox({ title: 'Instanz anlegen', prompt: 'Name in der gemeinsamen Instanzregistry', validateInput: (v) => !v.trim() || v.trim().length > 80 ? 'Name mit 1–80 Zeichen eingeben.' : undefined });
    if (!name) return;
    const url = await vscode.window.showInputBox({ title: 'Instanzadresse', prompt: 'Vorhandene ardai-Instanz, HTTP(S)-Adresse', validateInput: (v) => { try { endpoint(v); } catch (e) { return e.message; } } });
    if (!url) return;
    if (await vscode.window.showWarningMessage(`${name} (${url}) eintragen? Die gemeinsame Registry wird per Git committet und gepusht. Es wird kein Server gestartet.`, { modal: true }, 'Anlegen') !== 'Anlegen') return;
    ensureConnection(connection);
    const result = await model.manage('add', { name: name.trim(), url });
    await vscode.window.showInformationMessage(result.message || 'Instanz angelegt.');
    if (await vscode.window.showInformationMessage('API-Token für diese Gegenstelle auf der verbundenen Instanz hinterlegen?', 'Token setzen') === 'Token setzen') await setToken({ id: result.id, name, url }, connection);
  });
  async function setToken(instance, connection = model.connection) {
    ensureConnection(connection);
    if (model.snapshot?.backend === 'distributed') throw new Error('Die neue Architektur verwendet individuelle MQTT-Zugänge aus der Worker-Kopplung.');
    const token = await vscode.window.showInputBox({ title: `API-Token für ${instance.name || instance.id}`, prompt: 'Wird auf der verbundenen ardai-Instanz gespeichert, nicht in Git.', password: true, ignoreFocusOut: true,
      validateInput: (value) => value.trim().length < 32 ? 'Mindestens 32 Zeichen eingeben.' : undefined });
    if (!token) return;
    ensureConnection(connection);
    await model.manage('token', { id: instance.id, token });
    await vscode.window.showInformationMessage('API-Token serverseitig gespeichert.');
  }
  register('ardai.instance.token', async (item) => { const instance = await chooseInstance(item); if (instance) await setToken(instance); });
  register('ardai.instance.remove', async (item) => {
    if (model.snapshot?.backend === 'distributed') throw new Error('Kopplung über die Weboberfläche verwalten: ardai: Weboberfläche öffnen.');
    const instance = await chooseInstance(item); if (!instance) return;
    const connection = model.connection;
    if (instance.self || instance.id === model.snapshot.self) throw new Error('Die verbundene Instanz kann hier nicht entfernt werden.');
    if (await vscode.window.showWarningMessage(`${instance.name || instance.id} aus der gemeinsamen Registry entfernen? Die Änderung wird committet und gepusht. Laufende Aufgaben und Server bleiben unverändert.`, { modal: true }, 'Entfernen') !== 'Entfernen') return;
    ensureConnection(connection);
    await model.manage('remove', { id: instance.id });
    await vscode.window.showInformationMessage('Registrierung entfernt.');
  });
  register('ardai.openWeb', async () => {
    if (!model.connection) throw new Error('Zuerst mit ardai verbinden.');
    const url = model.connection.url.replace(/\/mcp$/, '/');
    await vscode.env.openExternal(vscode.Uri.parse(url));
  });
  register('ardai.task.submit', async () => {
    if (model.snapshot?.backend !== 'distributed') throw new Error('Für neue Aufträge mit der neuen ardai-Installation verbinden.');
    const connection = model.connection;
    const projects = model.snapshot.projects || [];
    if (!projects.length) throw new Error('Noch kein Projekt. Erstes Projekt über die Weboberfläche anlegen.');
    const project = await vscode.window.showQuickPick(projects.map((p) => ({ label: p.name, description: p.projectId, projectId: p.projectId })), { title: 'Projekt für neuen Auftrag' });
    if (!project) return;
    const title = await vscode.window.showInputBox({ title: 'Neuer Auftrag', prompt: 'Kurzer, konkreter Titel', validateInput: (s) => !s.trim() || s.length > 1000 ? 'Titel mit 1–1000 Zeichen eingeben.' : undefined });
    if (!title) return;
    const description = await vscode.window.showInputBox({ title: 'Auftragsbeschreibung', prompt: 'Anforderung und Abnahmekriterien (optional)' });
    if (description === undefined) return;
    if (await vscode.window.showWarningMessage(`Auftrag „${title}“ in ${project.label} einreichen? ${model.snapshot.mode === 'central' ? 'Zuweisung über den Projektpool.' : 'Ausführung direkt auf diesem Worker.'}`, { modal: true }, 'Einreichen') !== 'Einreichen') return;
    ensureConnection(connection);
    const result = await model.installationCall('ardai_installation_submit', { projectId: project.projectId, taskId: randomUUID(), submissionId: randomUUID(), title, description });
    await vscode.window.showInformationMessage(result.message);
  });
  for (const [desired, label] of [['paused', 'Pausieren'], ['active', 'Aktivieren']]) register('ardai.worker.' + desired, async (item) => {
    if (model.snapshot?.backend !== 'distributed') throw new Error('Neue ardai-Installation erforderlich.');
    const connection = model.connection;
    if (item?.connection) ensureConnection(item.connection);
    const workers = model.snapshot.instances.filter((i) => model.snapshot.mode !== 'central' || !i.self);
    const worker = item?.instance || (await vscode.window.showQuickPick(workers.map((i) => ({ label: i.name, instance: i })), { title: 'Worker auswählen' }))?.instance;
    if (!worker) return;
    if (await vscode.window.showWarningMessage(`${label}: ${worker.name}? Aktive Arbeit läuft bei einer Pause aus.`, { modal: true }, label) !== label) return;
    ensureConnection(connection);
    const result = await model.installationCall('ardai_installation_worker_control', { workerId: worker.id, desired });
    await vscode.window.showInformationMessage(result.message);
  });
  let timer;
  function schedule() {
    if (timer) clearInterval(timer);
    model.pollMs = pollMs();
    timer = (dependencies.setInterval || setInterval)(() => { model.refresh(); }, pollMs());
  }
  schedule();
  const dispose = () => { disposed = true; clearInterval(timer); };
  context.subscriptions.push(changed, documentChanged, status, tasksView, instancesView,
    vscode.workspace.registerTextDocumentContentProvider('ardai-task', contentProvider), { dispose },
    vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration('ardai')) { schedule(); update(); } }));
  model.refresh(); update();
  return { model, tasksProvider, instancesProvider, contentProvider, dispose };
}
function activate(context) { return createExtension(require('vscode'), context); }
module.exports = { activate, createExtension };
