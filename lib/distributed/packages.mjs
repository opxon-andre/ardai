import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InstallationStore } from './store.mjs';
import { initializeWorker } from './registry.mjs';
import { writeFile, writeJson } from '../setup-files.mjs';

const sourceRoot = fileURLToPath(new URL('../../', import.meta.url));
export function copyApplication(destination) {
  fs.mkdirSync(destination, { recursive: true });
  for (const relative of ['Dockerfile', '.dockerignore', 'package.json', 'package-lock.json', 'config.json', 'brand.json', 'orchestrator.mjs', 'LICENSE', 'AGENT_PROTOCOL.md', 'lib', 'assets', 'hooks', 'docker']) {
    fs.cpSync(path.join(sourceRoot, relative), path.join(destination, relative), { recursive: true, dereference: false });
  }
  fs.mkdirSync(path.join(destination, 'deploy/updater'), { recursive: true });
  for (const name of ['daemon.py', 'install.py', 'README.md', 'FIRST_UPDATE.md']) fs.copyFileSync(path.join(sourceRoot, 'deploy/updater', name), path.join(destination, 'deploy/updater', name));
}
// Packages contain a fresh worker identity and only explicitly selected files.
// Never copy the central database, installation environment, or secrets directory.
export function createWorkerPackage({ destination, kind, name = 'Worker', image = process.env.ARDAI_IMAGE || 'ardai:local', secretFiles = {}, flatInstallation = false }) {
  if (!['node', 'container'].includes(kind) || !path.isAbsolute(destination)) throw new Error('node/container und absolutes Zielverzeichnis erforderlich.');
  if (fs.existsSync(destination)) throw new Error('Paket-Ziel existiert bereits.');
  if (!secretFiles || Array.isArray(secretFiles) || typeof secretFiles !== 'object') throw new Error('Explizite Secret-Dateizuordnung erforderlich.');
  const selected = Object.entries(secretFiles).map(([name, file]) => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(name) || !path.isAbsolute(file) || !fs.lstatSync(file).isFile()) throw new Error('Ungültige Secret-Dateizuordnung.');
    return [name, file];
  });
  fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
  let store;
  try {
    const installationRoot = flatInstallation ? destination : path.join(destination, 'installation');
    store = new InstallationStore(installationRoot);
    const identity = initializeWorker(store, name);
    store.close(); store = null;
    for (const [name, file] of selected) writeFile(installationRoot, `secrets/${name}`, fs.readFileSync(file), { backup: false });
    const uid = String(process.getuid?.() ?? 1000), gid = String(process.getgid?.() ?? 1000);
    copyApplication(path.join(destination, 'app'));
    if (kind === 'container') fs.cpSync(path.join(destination, 'app/deploy/updater'), path.join(destination, 'updater'), { recursive: true });
    if (kind === 'container') {
      writeFile(destination, '.env', `ARDAI_ROOT=${installationRoot}\nARDAI_UID=${uid}\nARDAI_GID=${gid}\nARDAI_IMAGE=${image}\n`, { backup: false });
      writeJson(destination, 'compose.yaml', { services: { worker: {
        image: '${ARDAI_IMAGE}', build: { context: './app' }, init: true, user: '${ARDAI_UID}:${ARDAI_GID}', restart: 'unless-stopped', ports: ['4711:4711'],
        command: ['distributed', 'serve', '--root', '${ARDAI_ROOT}'],
        volumes: ['${ARDAI_ROOT}:${ARDAI_ROOT}'],
      } } }, { backup: false });
    }
    const cli = kind === 'node' ? 'node app/orchestrator.mjs' : 'docker compose run --rm --no-deps worker';
    writeFile(destination, 'EINRICHTUNG.md', workerReadme({ identity, kind, cli, installationRoot, flatInstallation }), { backup: false });
    return { kind, workerId: identity.workerId, destination, selectedSecrets: selected.map(([name]) => name) };
  } catch (error) {
    store?.close(); fs.rmSync(destination, { recursive: true, force: true }); throw error;
  }
}

function workerReadme({ identity, kind, cli, installationRoot, flatInstallation }) {
  const prefix = flatInstallation ? '' : 'installation/';
  const rootArg = kind === 'node' ? (flatInstallation ? '"$PWD"' : '"$PWD/installation"') : `'${installationRoot.replaceAll("'", "'\"'\"'")}'`;
  return [
    `# Worker ${identity.workerId}`, '',
    'Individuelle Installation; nicht für mehrere Worker kopieren. Lokale Projekte benötigen keinen Broker.', '',
    kind === 'node' ? 'Voraussetzungen: Node.js >=24, npm, Git, OpenSSL und Agenten-CLIs. Im Paket: `cd app && npm ci --omit=dev --ignore-scripts`, anschließend zurück ins Paketverzeichnis.'
      : 'Voraussetzungen: Docker Compose. Das aktuelle Image mit `docker compose build worker` aus app/ bauen; keine Annahme, dass ein vorhandenes latest bereits diesen Code enthält.', '',
    'Bei Verschieben Pfade und UID/GID in der .env anpassen. Zusätzliche Host-Verzeichnisse benötigen eigene Compose-Mounts; fremde Verzeichnisse werden nicht zentral geprüft.', '',
    '## Kopplung', '',
    'Eine frische Einladung über einen privaten Kanal im Installationsverzeichnis unter private/invitation.json ablegen. Sie ist zehn Minuten gültig.', '',
    '```sh', `${cli} distributed pair --root ${rootArg} --invitation ${kind === 'node' ? rootArg.replace(/"$/, '/private/invitation.json"') : `'${installationRoot}/private/invitation.json'`}`, '```', '',
    '## Start, Stop und Aktualisierung', '',
    kind === 'node' ? `Start: \`${cli} distributed serve --root ${rootArg}\`. Stop: SIGTERM/Strg-C an genau diesen Prozess. Vor Aktualisierung Arbeit auslaufen lassen, Anwendungscode austauschen und npm ci erneut ausführen.`
      : 'Start: `docker compose up -d worker`. Stop: `docker compose stop worker`. Vor Aktualisierung Arbeit auslaufen lassen, `docker compose build worker`, anschließend ausdrücklich `docker compose up -d worker`.', '',
    `Port 4711 muss frei sein; kein Ausweichen. Ohne konfiguriertes ARDAI_UI_TOKEN_FILE steht der private UI-Zugang in ${prefix}ui-token; vorhandene Token-Dateien bleiben gültig.`, '',
    '## Projekte und Agenten', '',
    'Der Worker startet ohne Projekt. Das erste Projekt in der Web-UI anlegen; optionale Dateien unter examples/*.json sind nur ausdrücklich auswählbare Vorlagen. Alternativ Definitionen mit project-create/project-assign verteilen. Vor Ort Klon, Worktrees sowie lokale Agenten-/Secret-Konfiguration über project-bind zuordnen. Projektverzeichnisse müssen getrennt sein.', '',
    `Vorhandene Secret-Dateien über ihre bisherigen *_FILE-Verweise weiterverwenden; im Container den bestehenden Secret-Ordner schreibgeschützt einbinden und ARDAI_SECRETS_PATH passend setzen. Nur fehlende Projektzugänge unter ${prefix}secrets ablegen. Die lokale Secret-Konfiguration ist JSON aus Umgebungsnamen und Werten beziehungsweise *_FILE-Verweisen. Dateiverweise werden lokal aufgelöst.`, '',
    'Die lokale Agentenkonfiguration hat das Format {"agents":{"codex":{"kind":"codex","command":"codex","args":["exec","--json","--dangerously-bypass-approvals-and-sandbox"]}}}. Vorhandene Standardprofile stehen in app/config.json; nur gewünschte Profile in die lokale Datei übernehmen.', '',
    'Codex und Claude im Worker-Tab anmelden. Eine Anmeldung gilt standardmäßig für alle Projekte dieses Workers. Bestehende Projektanmeldungen unter <Installation>/agent-environments/<Projekt-UUID>/<Agent> haben Vorrang.', '',
    kind === 'container' ? [
      'Beispiel nach Zuweisung einer Projekt-UUID (Pfade an die tatsächliche Installation anpassen):', '',
      '```sh',
      `docker compose run --rm --no-deps -e HOME=${installationRoot}/agent-environments/PROJEKT-UUID/codex -e CODEX_HOME=${installationRoot}/agent-environments/PROJEKT-UUID/codex/.codex --entrypoint codex worker login --device-auth`,
      `docker compose run --rm --no-deps -e HOME=${installationRoot}/agent-environments/PROJEKT-UUID/claude -e CLAUDE_CONFIG_DIR=${installationRoot}/agent-environments/PROJEKT-UUID/claude/.claude --entrypoint claude worker auth login`,
      '```', '',
    ].join('\n') : 'Node-Agenten vor dem Start mit den entsprechenden projektspezifischen CODEX_HOME-/CLAUDE_CONFIG_DIR-Verzeichnissen anmelden.', '',
    ...(kind === 'container' ? ['## Updates über die UI', '', 'Auf dem Host als Docker-Benutzer anmelden: `docker login registry.example.org`. Nach dem ersten Start den Host-Dienst vorbereiten:', '', '```sh', `python3 updater/install.py --repository registry.example.org/ardai --root '${installationRoot}' --stack "$PWD" --role worker --api-url http://localhost:4711`, '```', '', 'Die ausgegebenen systemctl-Befehle ausführen. Im Worker-Tab ist anschließend „Auf Updates prüfen“ verfügbar. Die UI installiert ausschließlich stable und verändert keine anderen Container. Der erste Start dieses Pakets baut den mitgelieferten Quellstand; ein lokales development-Image wird nicht automatisch veröffentlicht.', ''] : []),
    '## Betrieb', '',
    `Gemeinsame Kapazität: \`${cli} distributed worker-config --root ${rootArg} --slots 2\`.`,
    `Pause: \`${cli} distributed pause --root ${rootArg} --state paused\`; optional --force true. Aktivierung: --state active. Pausen bleiben über Neustarts erhalten.`,
    'serve übernimmt ausdrücklich eingereichte Aufträge, sobald Projekt, Zugänge, Agenteneignung und Startprüfungen vollständig sind. Es startet keine vorhandenen Altsystem-Instanzen neu.', '',
  ].join('\n');
}
