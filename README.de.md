# ardai — Orchestrator für Claude + Codex

[English](README.md) · [Konfiguration und Migration](CONFIGURATION.md) · [Agentenprotokoll](AGENT_PROTOCOL.md)

## Zweck

ardai steuert Claude Code und Codex unbeaufsichtigt über ihre CLIs in getrennten Git-Worktrees.
Der Scheduler selbst nutzt keine KI und läuft weiter, wenn einem Agenten das Kontingent ausgeht.
Er importiert Jira-Tickets oder lokale JSON-Aufgaben, verhindert Überschneidungen deklarierter
Arbeitsbereiche und Ressourcen, sammelt Fragen und Tests und mergt fertige Aufgaben nach integration.
Das eigenständige Projekt ist [ardai](https://github.com/opxon-andre/ardai).

## Installation

Zwei Betriebsmodelle stehen zur Verfügung: direkt mit Node/npm wie unten beschrieben,
oder als Container mit Bind-Mounts, Secrets und Host-Docker-Zugriff.
Siehe [Container-Einrichtung](CONTAINER.md). Beide verwenden standardmäßig `127.0.0.1:4711`.

Voraussetzungen: Node.js **24 oder neuer**, Git und authentisierte Claude-Code-/Codex-CLIs.
Windows und Linux werden unterstützt. Unter Linux müssen die nativen CLIs und Git
in derselben Umgebung wie Node installiert sein (auch bei Nutzung von WSL).
Für Jira benötigt der Agent Zugriff auf sein Atlassian-MCP; der Orchestrator hält keine Jira-Zugangsdaten.
Docker/Playwright sind nur für entsprechende Aufgaben nötig. Es gibt keine npm-Abhängigkeiten.

In der Wurzel des ardai-Repositories:

```sh
node orchestrator.mjs install-cli
```

Der Installer erstellt ausführbare Shell-Launcher für die wirksame CLI und ihre konfigurierten Aliase im Benutzerverzeichnis `.local/bin`.
Unter Windows kommen `.cmd`-Launcher hinzu.
Dieses Verzeichnis zu PATH hinzufügen, falls der Installer es meldet. Ein optionales
Verzeichnisargument ändert das Installationsziel. Die Launcher referenzieren diesen Checkout;
er muss verfügbar bleiben. Alternativ aus dem Zielprojekt
`node /absoluter/pfad/orchestrator.mjs <Befehl>` aufrufen.

Unter Linux bei Bedarf in das Shell-Profil aufnehmen:

```sh
export PATH="$HOME/.local/bin:$PATH"
ardai --help
```

Auf Linux-Desktops öffnet `xdg-open` (Paket `xdg-utils`) die Oberfläche. Auf einem
Server ohne Desktop `ardai serve --no-open` und die ausgegebene URL verwenden.
Für entfernte Server den lokalen UI-Port mit `ssh -L 4711:127.0.0.1:4711 user@server`
weiterleiten und die ausgegebene Token-URL lokal öffnen. Der Server bindet weiterhin nur Loopback.
Stoppen und Zeitlimits beenden unter Linux die Prozessgruppe des Agenten einschließlich
gewöhnlicher Shell-/Test-Unterprozesse. Programme, die sich in eine andere Sitzung abkoppeln,
und Docker-Container benötigen eine eigene Bereinigung. `SIGTERM` gibt wie Strg+C den
Runner-Lock frei; `ardai stop` beendet auch die Agenten und sichert deren Arbeit.

## Schnellstart

In einem Git-Projekt mit erstem Commit und konfiguriertem Remote beginnen.
Vor init eine `ardai.config.json` in der Projektwurzel mit eigenen Werten anlegen, etwa:

```json
{
  "schemaVersion": 2,
  "language": "de",
  "jiraBaseUrl": "https://example.atlassian.net",
  "source": { "type": "jira", "cloudId": "<eigene-cloud-id>" },
  "contextDocs": [{ "path": "docs/architecture.md", "note": "Hintergrund, kein Zusatzauftrag" }]
}
```

Echte Projektwerte und ein vorhandenes Kontextdokument verwenden. Ein Marker nur mit
`{"schemaVersion":2}` nutzt die Defaults; Jira benötigt Agentenzugriff und Projekteinstellungen.
`.orchestrator/` und `.orchestrator-run/` im Projekt ignorieren; Handoffs committen.
init nicht bloß zum Ausprobieren hier ausführen: Es installiert einen Hook, erstellt integration
und Agenten-Worktrees und versucht, den Integration-Branch zu pushen.

```sh
ardai init
ardai import TASK-123
ardai status
ardai patch TASK-123 --domain +src/component/ --domain -old/component/ --size S --note "Aktuelle Komponente verwenden"
ardai work TASK-123
ardai status
ardai run
```

`import` erlaubt die Prüfung des Auftrags vor dem Start. `work` importiert und startet einen
Hintergrund-Runner für diese Aufgaben; er wartet über Outages und Fragen hinweg, bis sie fertig
oder gestoppt sind. `run` verarbeitet den gesamten gespeicherten State im Vordergrund;
separat verwenden, wenn kein Runner aktiv ist. `run --exit-when-idle` endet ohne ausführbare Arbeit.
`run -v` / `work -v` zeigen Live-Aktivität.
`work --jql "project = TASK AND status = 'To Do'"` fragt passende Aufgaben regelmäßig neu ab.
`work --file tasks.json` akzeptiert lokale IDs ohne Jira-Key-Prüfung.

Beispiel für eine lokale Aufgabendatei (importiert wird ein Array):

```json
[
  {
    "id": "local-docs",
    "title": "Komponente dokumentieren",
    "domain": ["src/component/"],
    "description": "Einrichtung und Grenzen erklären.",
    "acceptanceCriteria": ["Einrichtungsbefehle sind dokumentiert"],
    "dependsOn": [],
    "size": "S"
  }
]
```

## Aufgaben im Betrieb korrigieren

`patch` unterstützt `--epic`, `--agent claude|codex`, `--size S|M|L`, `--note`
sowie wiederholbare `--domain +pfad/-pfad` und `--depends +ID/-ID`.
Abhängigkeiten müssen existieren; Zyklen und leere Domains werden abgelehnt.
`--agent` bindet die Aufgabe an diesen Agenten, auch wenn er beschäftigt oder nicht verfügbar ist; erneute Imports erhalten diese Zuweisung.
Bei laufenden Aufgaben ist nur `--note` erlaubt. Vor Scope-Änderungen die Aufgabe stoppen.
Ein aktiver Runner besitzt den State; CLI-Änderungen laufen über `inbox.jsonl`.
Ohne Runner wirken sie direkt. Patch startet keinen Runner.

```sh
ardai stop TASK-123
ardai patch TASK-123 --epic TASK-100 --depends +TASK-122
ardai retry TASK-123
ardai run
ardai answer Q1 "Vorhandene API verwenden"
ardai hints --all
ardai ack Q2
```

retry/answer speichern ohne laufenden Runner standardmäßig nur Änderungen.
`--start` oder `autoStartRunner: true` starten einen Hintergrund-Runner für den **gesamten State**.
Ein laufender work-Runner nimmt durch Antworten oder retry wiederaufgenommene Aufgaben in seinen Umfang auf. Unterbrochene Aufgaben werden beim Runner-Neustart und nach positivem Budget-Urteil automatisch weiter eingeplant.
Antworten auf fertige/archivierte Aufgaben erzeugen Nachträge `<Ursprungs-ID>-N<n>`;
`answer Q1 "..." --domain +extra/pfad/` erweitert nur diesen Nachtrag.
Ursprungszähler und vorhandene Suffixe verhindern die erneute Vergabe alter Nummern.

## Architektur und Ablauf

Die Diagramme entsprechen [Runner](orchestrator.mjs), [Scheduler](lib/planning.mjs),
[Git-Operationen](lib/git.mjs) und [Phasentest-Planer](lib/phasetests.mjs).
Die Sequenz zeigt Auftrag, Agent, Integration und die anschließende menschliche Review vor main.

```mermaid
flowchart LR
    User[Operator CLI or local web UI] --> Runner[orchestrator.mjs runner]
    Jira[Jira via agent MCP / JSON file] --> Import[Import and source actions]
    Import --> Runner
    Config[project.mjs + brand.mjs / configuration] --> Runner
    Runner --> Plan[planning.mjs / domains and resources]
    Plan --> Agents[agents.mjs / Claude and Codex CLIs]
    Agents --> Worktrees[git.mjs / task worktrees]
    Worktrees --> Integration[integration branch]
    Agents --> Result[handoff + result.json]
    Result --> Runner
    Runner --> State[state.json + inbox + logs]
    Runner --> Reports[report.mjs + server.mjs]
    Runner --> Phase[phasetests.mjs / epic test tasks]
    Phase --> Plan
```

```mermaid
stateDiagram-v2
    [*] --> ready: import
    [*] --> stopped: import with stop label
    blocked --> ready: dependencies done
    ready --> running: eligible agent
    interrupted --> running: resume or takeover
    running --> interrupted: quota outage / timeout / restart
    running --> ready: failure or merge conflict below attempt limit
    running --> failed: failure at attempt limit
    running --> needs_human: result needs-human
    state "needs-human" as needs_human
    needs_human --> ready: answer clears blocking questions / retry
    failed --> ready: answer clears blocking questions / retry
    running --> done: result done, no failed tests, integration merge succeeds
    running --> stopped: stop and autosave
    ready --> stopped: stop
    interrupted --> stopped: stop
    blocked --> stopped: stop
    failed --> stopped: stop
    needs_human --> stopped: stop
    stopped --> interrupted: retry with resumable session
    stopped --> ready: retry without session
```

```mermaid
sequenceDiagram
    actor Operator
    participant Runner
    participant Agent
    participant Git
    participant Human as Human review
    Operator->>Runner: work keys / --jql / --file
    Runner->>Runner: import, check dependencies/domains/resources
    Runner->>Git: checkout task branch in agent worktree
    Runner->>Agent: task prompt + protocol + project addendum
    Agent->>Git: small steps, handoff, commit and push task branch
    Agent->>Runner: result.json (tests, questions, status)
    alt completed + result done + no failed tests
        Runner->>Git: merge task branch into integration, attempt push
        Git-->>Runner: merge succeeds
        Runner->>Runner: task status done
        Runner-->>Human: branch + test report ready for review
        Human->>Git: review and merge integration into main
        Runner->>Runner: archive when branch is contained in main
    else needs-human or failure
        Runner-->>Operator: question / retry / failed
    end
```

Die Task-Zustände heißen exakt `ready`, `running`, `interrupted`, `needs-human`,
`failed`, `stopped`, `blocked` und `done`. Der Mermaid-Alias `needs_human` zeigt den
Code-Wert `needs-human`. Offene Abhängigkeiten verhindern die Auswahl auch bei ready;
bestehende/importierte blocked-Aufgaben werden bei erfüllten Abhängigkeiten ready.
Im State fehlende Abhängigkeiten gelten als historisch/extern erledigt.

Es gibt keinen eigenen Review-Zustand und keine technische Review-Freigabe vor dem Integration-Merge.
Ein abgeschlossener Prozess mit Ergebnisstatus done ohne fehlgeschlagene Tests erlaubt den Merge.
Der Runner beweist nicht selbst, dass jedes Akzeptanzkriterium getestet wurde; das fordert das Protokoll.
Jira „In Review“ und interner Task-Status done sind verschiedene Begriffe.
Archivierung setzt `archivedAt`, keinen neuen Status. Automatisch wird archiviert, sobald der
Task-Branch in main enthalten ist. Manuelles archive/unarchive ist ebenfalls möglich. Aufgabenlisten zeigen die zuletzt hinzugefügten Aufgaben zuerst. In der Web-Oberfläche lassen sich fertige, gestoppte oder fehlgeschlagene Aufgaben per Checkbox markieren und mit **Auswahl archivieren** gemeinsam archivieren. Die Checkbox im Tabellenkopf wählt alle geeigneten Aufgaben aus. Auch die CLI unterstützt mehrere IDs: `ardai archive TASK-1 TASK-2`.

### Kontingent-Übernahme bei Outage

Claude liefert strukturierte `rate_limit_event`-Daten; Codex-Kontingente stammen aus Session-Logs.
Textmuster sind ein Fallback. Die Vorabprüfung verwendet quotaThresholdPercent; kostenpflichtige
Nutzung ist nur bei expliziter Erlaubnis und verfügbarem Zusatzkontingent zulässig.
Bei Outage sperrt der Runner den Agenten bis zum Reset (sonst fallbackBackoffMinutes),
versucht Autosave-Commit und Push und gibt den Worktree frei. Die Aufgabe wird interrupted;
ein Kontingent-Outage verbraucht keinen Fehlversuch.
Ein anderer verfügbarer Agent kann übernehmen, soweit Domains, Ressourcen und Abhängigkeiten passen.
Derselbe Agent setzt seine gespeicherte Session nur fort, wenn ihm die unterbrochene Aufgabe noch
zugeordnet ist; eine Übernahme bekommt einen neuen Prompt und den Handoff.
Ein Reset holt keine bereits anderswo laufende Aufgabe zurück. Timeout/Neustart unterbrechen ebenfalls.
Beim Runner-Neustart werden eingetragene lebende Prozesse beendet und ihre Aufgaben als interrupted
wiederhergestellt. Autosave-/Push-Fehler werden protokolliert; bei Transportfehlern Remote-Stand prüfen.

### Phasentests

Sobald alle Implementierungsaufgaben eines Epics done sind, plant der Orchestrator
`<EPIC>-PHASENTEST` (später -2, -3 für neue, bisher nicht abgedeckte Aufgaben).
Dies sind lokale Aufgaben vom Typ phase-test mit Größe S, Ressource docker und Abhängigkeiten
auf die neu abgedeckten Implementierungsaufgaben. skipEpics schließt ausgewählte Epics aus.
Offene Phasentests verhindern doppelte Planung. Einzelaufgaben erledigen Code-Checks und direkte
Akzeptanztests; Phasentests bündeln Playwright-/Container-Tests und erhalten bereits grüne
check/ac-Ergebnisse als Liste „nicht wiederholen“.

Bei phaseTestLocalSecrets null wird nichts bereitgestellt. Ein konfiguriertes Verzeichnis muss
relativ, ohne Punkt-/Traversal-Segmente innerhalb des Repos und im Worktree per Git ignoriert sein.
Nur ein Phasentest-Prompt mit bereitgestellten Secrets gewährt diese Ausnahme. Nach dem Lauf wird
das Verzeichnis entfernt. phaseTestComposeProject isoliert Compose-Ressourcen vom lokalen Benutzerstack.

## Projektzusatz-Protokoll

[AGENT_PROTOCOL.md](AGENT_PROTOCOL.md) enthält die allgemeinen Regeln: Handoff zuerst lesen,
START/DONE/NOTE kleinteilig anhängen, jeden fertigen Schritt committen/pushen, Scope einhalten,
Ergebnisse protokollieren. Projektregeln gehören in `ardai.protocol.md` in der Projektwurzel.
Fehlt die Datei, werden die Namen in `brand.legacyNames.protocolFiles` der Reihe nach versucht.
Ein explizites `protocolAddendum` (etwa `docs/agent-protocol.md`) hat Vorrang;
fehlt diese Datei, wird kein Fallback geladen. Genau ein Zusatz wird angehängt, auch bei Resume.
Der Pfad muss innerhalb des Projekts liegen. Firmenspezifische Regeln gehören hierhin, außerhalb des Tools.

Agenten schreiben `.handoff/<TASK-ID>.md` und `.orchestrator-run/result.json` in ihren Worktree;
diese Pfade sind unabhängig von runtimeDir. Das Ergebnis enthält taskId, status
(done/needs-human/failed), summary, questions und tests; exaktes JSON siehe Protokoll.
Fragen enthalten question/context/assumption/blocking; Tests component/criterion/kind/result/note.
Jedes direkt geprüfte Kriterium muss aufgeführt werden. Die Ergebnisdatei wird nicht committet.

## Konfigurationsreferenz

Die Projektsuche prüft aufwärts zuerst `ardai.config.json`, dann die Tool-Namen
`brand.configFile` und `brand.legacyNames.configFiles`.
Der nächste Marker definiert die Projektwurzel. Priorität: mitgelieferte [config.json](config.json),
Projektmarker, dann die Datei aus `ORCHESTRATOR_CONFIG`.
Objekte werden rekursiv zusammengeführt; Arrays/Skalare ersetzen vollständig, auch false, [] und null.
Ein relativer ORCHESTRATOR_CONFIG-Dateiname bezieht sich auf das Aufrufverzeichnis; enthaltene Pfade
beziehen sich weiterhin auf die Projektwurzel. Die Variable ersetzt keinen Projektmarker.

Alle Felder der mitgelieferten Default-Config einschließlich Objektcontainer folgen.
Werte sind JSON; die CLI-Argumentlisten sind die exakten Defaults.

| Feld | Default (JSON) | Bedeutung |
| --- | --- | --- |
| `schemaVersion` | `2` | Config-Schema; Version 1 oder fehlende Version wird im Speicher auf 2 migriert; neuere Versionen werden abgelehnt. |
| `resultsDir` | `".orchestrator/results"` | HTML-Testberichte mit Zeitstempel; relativ zur Projektwurzel. |
| `keyPattern` | `"[A-Z][A-Z0-9]+-\\d+"` | Regex-Quelltext zur vollständigen Ticket-Key-Prüfung; lokale Datei-IDs umgehen diese Prüfung. |
| `exampleDomains` | `["src/component/"]` | Neutrale Pfadbeispiele im Import-Prompt; [] entfernt sie. |
| `hooks` | Objekt (siehe Unterfelder) | Git-Hook-Einstellungen. |
| `hooks.prePush` | `null` | Eigener projektrelativer Hook oder null für den mitgelieferten Hook; init kopiert ihn. |
| `jiraBaseUrl` | `""` | Jira-Basis-URL für Ticketlinks; pro Projekt setzen. |
| `language` | `"de"` | Sprache für Konsole, Berichte und UI: de oder en. |
| `ui` | Objekt (siehe Unterfelder) | Einstellungen der lokalen Weboberfläche. |
| `ui.enabled` | `true` | UI automatisch mit run/work starten. |
| `ui.reuseExisting` | `false` | `true`: run/work öffnet keine zweite Oberfläche, wenn für dieses Projekt schon `serve` läuft. Änderungen in der `serve`-Oberfläche erreichen den Runner dann mit dem nächsten Takt statt sofort. |
| `ui.port` | `4711` | Lokaler HTTP-Port. |
| `source` | Objekt (siehe Unterfelder) | Ticketquelle; Jira ist die unterstützte externe Quelle. |
| `source.importDomainAgent` | `true` | REST-Import: Der Arbeitsbereich stammt aus Repo-Pfaden und Dateinamen der Beschreibung (ein Dateiname, der im Repo genau einmal vorkommt, wird zu seinem Verzeichnis), ohne Agent. Nur Tickets, die danach noch keinen Bereich haben, bekommen ihren Arbeitsbereich durch einen kurzen Agentenlauf (alle solchen Tickets zusammen, nur Repo-Pfade), damit jede Aufgabe einen eigenen Bereich hat und Agenten nicht kollidieren. `false` lässt den Bereich leer (die Aufgabe serialisiert dann mit allen anderen). |
| `source.importVia` | `"auto"` | Importweg für Tickets: `"auto"` liest Tickets per REST ohne Agent, wenn Jira-Zugangsdaten vorhanden sind, und fällt bei Fehlern auf den Agenten-Import zurück; `"rest"` nur REST; `"agent"` immer Agent. Der REST-Import übernimmt Titel, Beschreibung, Akzeptanzkriterien (Überschrift „Acceptance Criteria“/„Akzeptanzkriterien“), Labels, Epic, „is blocked by“-Verknüpfungen und das Size-Feld direkt; Domänen sind die in der Beschreibung genannten Repo-Pfade (sonst leer). Optionale Schlüssel: `source.sizeFieldName` (Standard `"Size"`), `source.importSkipStatuses` (Standard `["In Review"]`). |
| `source.type` | `"jira"` | Externer Quelladapter: jira. |
| `source.cloudId` | `""` | Atlassian-Cloud-ID für Agenten-MCP-Prompts; pro Projekt setzen. |
| `source.maxConcurrency` | `4` | Gleichzeitige REST-Ticketaktionen (1–32); Aktionen desselben Tickets bleiben geordnet. MCP-Fallback bleibt sequenziell. |
| `source.requestTimeoutSeconds` | `45` | Zeitlimit je HTTP-Aufruf einschließlich Antwortinhalt (1–300 Sekunden). |
| `source.todoStatus` | `"To Do"` | Legacy-Einstellung; clean verändert Jira nicht. |
| `worktreeRoot` | `"../ardai-worktrees-{project}"` | Übergeordnetes Worktree-Verzeichnis, ab Projektwurzel aufgelöst; `{project}` wird durch Repository-Name und ID ersetzt. Vorhandene alte Worktrees werden weiterverwendet. |
| `integrationBranch` | `"integration"` | Automatisches Merge-Ziel; für sicheren Betrieb von main getrennt halten. |
| `baseBranch` | `"main"` | Ausgangsbranch zum Anlegen von integration. |
| `remote` | `"origin"` | Git-Remote für Fetch/Push. |
| `tickSeconds` | `30` | Scheduler-Intervall in Sekunden. |
| `checkpointMinutes` | `10` | Minuten zwischen automatischen Sicherungen laufender Aufgaben unter `refs/ardai/wip/<Aufgabe>` (temporärer Index, Agent-Branch bleibt unberührt); 0 schaltet ab. |
| `pushCheckpoints` | `true` | Sicherungs-Ref `refs/ardai/wip/<Aufgabe>` nach jedem Checkpoint zum Remote pushen; `false` hält Checkpoints nur lokal (weniger Upload). |
| `pushSteps` | `true` | `step DONE` pusht den Task-Branch nach jedem Teilziel; `false` committet nur lokal. Der Branch wird bei Stopp/Outage gepusht, der gemergte Integration-Branch nach Abschluss der Aufgabe. |
| `ollama` | object (see child fields) | Optionales lokales Modell, das den Review-Kommentar umformuliert; Default an, ohne erreichbaren Ollama gilt der Vorlagentext. |
| `ollama.enabled` | `true` | Ollama für Kommentar-Entwürfe nutzen; bei jedem Fehler gilt der Vorlagentext. |
| `ollama.url` | `"http://localhost:11434"` | Adresse des Ollama-Servers. |
| `ollama.model` | `"qwen2.5:1.5b"` | Modellname; kleine Modelle passen zu reinen CPU-Rechnern. |
| `ollama.timeoutSeconds` | `60` | Timeout je Anfrage; danach gilt der Vorlagentext. |
| `ollama.keepAlive` | `"2m"` | Wie lange Ollama ein Modell nach einer Anfrage im Speicher hält (`keep_alive`). Auf CPU-Maschinen kurz halten, damit das Modell wieder entladen wird. Adresse, Modelle je Aufgabe und dieser Wert lassen sich auch in der Oberfläche unter Einstellungen > Ollama ändern (je Instanz in `settings.json` im Laufzeitordner); `ARDAI_OLLAMA_URL` überschreibt und sperrt die Adresse. Fehlt das Modell einer Aufgabe (oder ist Ollama nicht erreichbar), bleibt die Aufgabe beim bisherigen Verhalten. |
| `ollama.triage` | Objekt (siehe Unterfelder) | Vorentscheidung blockierender Fragen mit Ollama. Nur Vorschläge in der Oberfläche (mit einem Klick übernehmen), nie automatisch angewendet; ohne Ollama oder bei jedem Fehler ändert sich nichts. Gleichartige offene Fragen einer Aufgabe werden zu einer Entscheidung gebündelt. |
| `ollama.triage.enabled` | `true` | Schaltet die Vorentscheidung ein (setzt `ollama.enabled` voraus). Klasse a (nach Regeln lösbar, z. B. Tests/Doku des eigenen Moduls oder gemeinsame Bereiche): Antwort plus `--domain`-Ergänzung; Klasse b (fachliche Entscheidung): konkrete Frage mit 2–4 Optionen und Empfehlung; Klasse c (falsch geschnitten): Schnittvorschlag, nur Anzeige. Secrets, Deployment, Keycloak und fremde Module werden nie vorgeschlagen. |
| `ollama.triage.model` | `"llama3.1:8b"` | Modell für die Vorentscheidung; muss JSON-Anweisungen befolgen. |
| `ollama.triage.timeoutSeconds` | `120` | Zeitlimit je Anfrage; Ollama kann langsam sein, bei Ablauf wartet die Frage unverändert. |
| `ollama.triage.autoApply` | `false` | `true`: Vorschläge der Klasse a, die mindestens einen zulässigen Bereich ergänzen (Tests/Doku des eigenen Moduls oder gemeinsame Bereiche), werden automatisch angewendet (Antwort plus Bereich). Nie Klasse b/c, nie etwas mit Secrets, Deployment oder Keycloak. Die Aufgabennotiz hält das fest; alles andere bleibt ein Vorschlag per Klick. |
| `autoStartRunner` | `false` | retry/answer dürfen einen Hintergrundlauf für den gesamten State starten; --start erlaubt es pro Aufruf. |
| `freshSession` | Objekt (siehe Unterfelder) | Sitzungswechsel: Nach einem gesicherten Teilziel (`step DONE`) wird der Agent beendet und die Aufgabe in einer frischen Sitzung mit der Handoff-Zusammenfassung fortgesetzt, damit der Verlauf nicht über alle Schritte wächst. |
| `freshSession.enabled` | `true` | Schaltet den Sitzungswechsel ein. |
| `freshSession.minTokens` | `400000` | Rückfall, wenn die Kontextgröße unbekannt ist (z. B. Codex): Wechsel erst, wenn die aktuelle Sitzung mindestens so viele Tokens (inkl. Cache) verbraucht hat. |
| `freshSession.minContextTokens` | `100000` | Wechsel (und bei einem Neustart nach gesichertem Teilziel: frischer Start statt Fortsetzung der alten Sitzung) erst, wenn der Kontext, den jeder weitere Schritt erneut liest, mindestens so groß ist. Eine frische Sitzung beginnt bei etwa 25 k, ein kleiner Kontext lohnt den Wechsel nicht. |
| `freshSession.settleSeconds` | `20` | Wartezeit nach `step DONE`, damit ein abschließender Agent noch `result.json` schreiben kann. |
| `removeHandoffAfterMerge` | `true` | Nach dem Merge einer Aufgabe in den Integrationsbranch wird ihre `.handoff/<ID>.md` dort entfernt (ein zusätzlicher Commit, der Task-Branch behält die Datei). |
| `importDomainRules` | `[]` | Regeln, die den Arbeitsbereich importierter Tickets erweitern, z. B. `[{"match":"^src/Backend/([^/]+)/","add":["testing/Backend/$1/"]}]`: Für jeden zu `match` passenden Bereich werden die `add`-Pfade (mit `$1`… aus dem Treffer) ergänzt, sofern sie existieren. Hält die vorhandenen Tests eines Moduls im Bereich, damit Agenten nicht nachfragen müssen. |
| `maxRunMinutes` | `120` | Agenten-Laufzeitlimit in Minuten; Timeout unterbricht die Aufgabe. |
| `notify` | Objekt (siehe Unterfelder) | Benachrichtigung bei Stillstand, weil Menschen erwartet werden (kein Agent läuft, nichts ist startbar, offene blockierende Fragen oder Aufgaben, die eine Entscheidung brauchen). |
| `notify.webhookUrl` | `""` | URL, die je neuem Stillstand einen JSON-POST `{ event: "stall", text, project, tasks, questions }` erhält (`text` passt direkt zu Slack-/Teams-/Mattermost-/ntfy-artigen Endpunkten). Leer = aus. Fehler werden nur protokolliert. |
| `notify.repeatMinutes` | `360` | Wiederholt die Benachrichtigung nach so vielen Minuten, solange derselbe Stillstand besteht. |
| `maxAttempts` | `2` | Harte Fehlschlaggrenze je Aufgabe vor failed und blockierender Frage; Kontingent-Outages zählen nicht. Sind alle blockierenden Fragen beantwortet, setzt eine Antwort die Aufgabe mit zurückgesetztem Fehlschlagzähler und erneuertem Budget fort. Alternativ: `retry --force`. Derselbe Fehler auf unverändertem Branch-Inhalt führt sofort zu failed. |
| `quality` | Objekt (siehe Kindfelder) | Optionale Qualitätskachel auf der Statusseite, gelesen aus einer Zusammenfassungsdatei, die das Projekt schreibt (Schema 1: Coverage, Befunde, Gate, Links). |
| `quality.summaryFile` | `null` | Repo-relativer Pfad der Qualitäts-Zusammenfassung (JSON); null blendet die Kachel aus. Einfache Dateinamen in den Links (z. B. `report_url: "semgrep-report.html"`) werden per HTTP als `/reports/<Datei>` aus demselben Ordner ausgeliefert (Token nötig, funktioniert mit jedem `ARDAI_UI_HOST`). Zusätzlich kann ein MCP-Client den Stand mit `ardai_quality_submit` übermitteln (z. B. wenn die Prüfung auf einem anderen Rechner läuft); ardai zeigt ihn nur an, der jüngere Stand von Datei und Übermittlung gilt, Links nur als http(s). Die Kachel erscheint dann auch ohne `summaryFile`. |
| `budget` | Objekt (siehe Kindfelder) | Token-Budget je Aufgabe: Schätzung aus dem gleitenden Durchschnitt der letzten fertigen Aufgaben gleicher Größe, harte Grenze und Prüfung vor jeder Verlängerung. |
| `budget.enabled` | `true` | Schaltet das Token-Budget mit false ab. |
| `budget.window` | `8` | Anzahl der zuletzt fertigen Aufgaben gleicher Größe für den Durchschnitt. |
| `budget.minSamples` | `3` | Mindestanzahl fertiger Aufgaben dieser Größe; darunter gilt nur die feste Grenze aus `budget.limits`. |
| `budget.limits` | Objekt (siehe Unterfelder) | Feste harte Grenze je Größe (Tokens inkl. Cache). Sie gilt, solange weniger als `minSamples` Vergleichsaufgaben vorliegen; danach bestimmt der gleitende Durchschnitt fertiger Aufgaben die Grenze. Beim Erreichen prüft der jeweils andere Agent den Stand; bewilligte Erhöhungen laufen wie bisher. `0` oder `null` für eine Größe = keine feste Grenze. |
| `budget.limits.S` | `1200000` | Harte Grenze für kleine Aufgaben. |
| `budget.limits.M` | `3000000` | Harte Grenze für mittlere Aufgaben. |
| `budget.limits.L` | `5000000` | Harte Grenze für große Aufgaben. |
| `budget.estimateFactor` | `1.5` | Hebt die Erstschätzung an (Durchschnitt × Faktor). |
| `budget.rebaseFactor` | `0.5` | Zusatzbudget nach Entscheidung des Menschen, als Vielfaches der Schätzung. |
| `budget.hardFactor` | `2` | Harte Grenze als Vielfaches der Schätzung; beim Erreichen wird der Agent beendet und der Stand geprüft. |
| `budget.graceFactor` | `2.5` | Äußerste Grenze als Vielfaches der Schätzung, nur nach einer Prüfung mit eindeutigem Abschlusssignal; sonst entscheidet ein Mensch. |
| `budget.reviewerModel` | `"sonnet"` | Claude-Modell des kurzen Prüflaufs an der harten Grenze. |
| `fallbackBackoffMinutes` | `30` | Agentensperre in Minuten, wenn der Reset-Zeitpunkt unbekannt ist. |
| `quotaThresholdPercent` | `97` | Sperrgrenze für die Kontingentauslastung in Prozent. Wird vor jedem Start und anhand der laufenden Rate-Limit-Ereignisse auch für laufende Agenten geprüft: bei Erreichen wird der Agent beendet, der Stand gesichert, die Aufgabe unterbrochen und der Agent bis zum Zurücksetzen gesperrt. |
| `reimportMinutes` | `30` | Jira-Import-Cache und Aktualisierungsintervall für work --jql in Minuten; --reimport erzwingt Import. |
| `phaseTests` | Objekt (siehe Unterfelder) | Gebündelte Epic-Testplanung. |
| `phaseTests.enabled` | `true` | Phasentests automatisch einplanen. Sie brauchen Docker; der Container setzt `ARDAI_PHASE_TESTS=off`, solange `compose.docker.yaml` nicht aktiviert ist. Die Umgebungsvariable `ARDAI_PHASE_TESTS` (`on`/`off`) überstimmt dieses Feld. |
| `phaseTests.skipEpics` | `[]` | Von automatischen Phasentests ausgeschlossene Epic-IDs. |
| `phaseTests.slots` | `0` | Höchstzahl der Epics, die gleichzeitig Phasentests ausführen (eine gemeinsame, begrenzte Testumgebung, z. B. einige Stacks auf einem Rechner). `0` = unbegrenzt, keine Anzeige. Halter kommen aus dem eigenen State (Epics mit laufenden oder unterbrochenen Phasentests) und optional aus `phaseTests.slotStateDir`. Die Oberfläche zeigt, wer welchen Slot hält (seit wann, voraussichtlich bis wann, geschätzt). Sind alle Slots von anderen Epics belegt, wartet ein Phasentest auf einen freien Slot, statt zu scheitern; ein Epic, der schon einen Slot hält, läuft weiter. |
| `phaseTests.slotStateDir` | `""` | Optional: Verzeichnis eines externen Werkzeugs mit einem Unterverzeichnis je Halter, darin eine JSON-Datei (Standard `stack.json`, Schlüssel `slotStateFile`) mit Besitzer-PID (`ownerPid`, Schlüssel `slotPidField`) und Startzeit (`started`, Sekunden oder Millisekunden, Schlüssel `slotStartedField`). Nur lebende Besitzer zählen. `%VARIABLE%` wird unterstützt. |
| `phaseTests.env` | `{}` | Zusätzliche Umgebungsvariablen für die Agentenläufe der Phasentests (z. B. der Datenordner des Testwerkzeugs). `{slotStateDir}` wird durch das aufgelöste `slotStateDir` ersetzt (wird bei Bedarf angelegt); `%VARIABLE%` wird aufgelöst. Ein relatives `slotStateDir` gilt ab dem Projektstamm, die Einstellung funktioniert so unter Windows, WSL und im Container gleich. |
| `phaseTestLocalSecrets` | `null` | Null deaktiviert Bereitstellung; sonst ignoriertes repo-relatives Verzeichnis, nur für Phasentests kopiert und danach entfernt. |
| `phaseTestComposeProject` | `"ardai-phasetest-{project}"` | Eigener Docker-Compose-Projektname im Phasentest-Auftrag; `{project}` wird durch die Repository-ID ersetzt. |
| `contextDocs` | `[]` | Liste von {path, note?} für Projektkontext im Aufgaben-Prompt. |
| `codeGraph` | `{}` | Optionale code-review-graph-Anbindung; leer deaktiviert. |
| `agents` | Objekt (siehe Unterfelder) | Benannte Agenten-Konfigurationsobjekte. |
| `agents.claude` | Objekt (siehe Unterfelder) | Konfiguration dieses Agenten. |
| `agents.claude.kind` | `"claude"` | CLI-Adapter (claude oder codex). |
| `agents.claude.enabled` | `true` | Für Scheduler und Import-Empfehlungen aktiviert. |
| `agents.claude.command` | `"claude"` | CLI-Programm; Umgebungsplatzhalter werden expandiert. Codex bevorzugt unter Windows gegebenenfalls das Desktop-App-Programm. |
| `agents.claude.args` | `["-p","--output-format","stream-json","--verbose","--dangerously-skip-permissions","--disallowedTools","mcp__atlassian","--disable-slash-commands","--exclude-dynamic-system-prompt-sections","--tools","Bash,Read,Edit,Write,Grep,Glob,ToolSearch"]` | Basis-CLI-Argumente, unverändert übergeben; Flags zur Umgehung von Berechtigungsabfragen vor Nutzung prüfen. |
| `agents.claude.env` | `{"ENABLE_TOOL_SEARCH":"true"}` | Zusätzliche Umgebungsvariablen für den Agentenprozess. |
| `agents.claude.env.ENABLE_TOOL_SEARCH` | `"true"` | Zusätzliche Umgebungsvariablen für den Agentenprozess. `ENABLE_TOOL_SEARCH=true` lädt MCP-Werkzeugdefinitionen bei Bedarf (über ToolSearch), statt sie in jeden Turn zu legen. |
| `agents.claude.preferredDomains` | `[]` | Bevorzugte Pfadpräfixe; Scheduler-Präferenz, keine Zugriffsgrenze. |
| `agents.claude.bySize` | Objekt (siehe Unterfelder) | Überschreibungen nach Aufgabengröße (S/M/L); passende args ergänzen die Basisargumente. |
| `agents.claude.bySize.S` | Objekt (siehe Unterfelder) | Überschreibung für kleine Aufgaben. |
| `agents.claude.bySize.S.label` | `"Sonnet"` | Angezeigter Modell-/Reasoning-Name. |
| `agents.claude.bySize.S.args` | `["--model","sonnet"]` | Zusätzliche CLI-Argumente dieser Größe. |
| `agents.claude.allowOverage` | `false` | Anfangswert für kostenpflichtige Nutzung; State/overage-Befehl hat Vorrang. |
| `agents.codex` | Objekt (siehe Unterfelder) | Konfiguration dieses Agenten. |
| `agents.codex.kind` | `"codex"` | CLI-Adapter (claude oder codex). |
| `agents.codex.enabled` | `true` | Für Scheduler und Import-Empfehlungen aktiviert. |
| `agents.codex.command` | `"codex"` | CLI-Programm; Umgebungsplatzhalter werden expandiert. Codex bevorzugt unter Windows gegebenenfalls das Desktop-App-Programm. |
| `agents.codex.fallbackCommand` | `"codex"` | Programm-Fallback, wenn Desktop-Codex nicht gefunden wird. |
| `agents.codex.args` | `["exec","--json","--dangerously-bypass-approvals-and-sandbox","-c","model=\"gpt-6.1-sol\"","-c","model_reasoning_effort=\"medium\""]` | Basis-CLI-Argumente, unverändert übergeben; Flags zur Umgehung von Berechtigungsabfragen vor Nutzung prüfen. |
| `agents.codex.sessionsDir` | `"~/.codex/sessions"` | Codex-Session-Logs zur Kontingentprüfung; Home- und Umgebungsvariablen-Expansion unterstützt. |
| `agents.codex.preferredDomains` | `[]` | Bevorzugte Pfadpräfixe; Scheduler-Präferenz, keine Zugriffsgrenze. |
| `agents.codex.bySize` | Objekt (siehe Unterfelder) | Überschreibungen nach Aufgabengröße (S/M/L); passende args ergänzen die Basisargumente. |
| `agents.codex.bySize.S` | Objekt (siehe Unterfelder) | Überschreibung für kleine Aufgaben. |
| `agents.codex.bySize.S.label` | `"Reasoning low"` | Angezeigter Modell-/Reasoning-Name. |
| `agents.codex.bySize.S.args` | `["-c","model_reasoning_effort=\"low\""]` | Zusätzliche CLI-Argumente dieser Größe. |
| `agents.codex2` | Objekt (siehe Unterfelder) | Zweite parallele Codex-Instanz mit eigenem Worktree. |
| `agents.codex2.extends` | `"codex"` | Erbt die wirksame Codex-Konfiguration einschließlich Projekt-Overrides; eigene Einstellungen haben Vorrang. |

Codex läuft standardmäßig mit zwei unabhängigen Instanzen: `codex` und `codex2`.
Mit `agents.codex2.enabled: false` bleibt es bei einer. Wird `codex` deaktiviert,
gilt das auch für den Geschwisteragenten, sofern `codex2.enabled` es nicht explizit
überschreibt. Die Oberfläche gruppiert Instanzen nach Typ in einer Codex- und einer
Claude-Kachel, mit eigener Tätigkeitszeile je Instanz. Abhängigkeiten, Arbeitsbereiche
und exklusive Ressourcen gelten weiterhin. Siehe [Konfiguration](CONFIGURATION.md).

### Weitere unterstützte Felder

Optionale Laufzeit-/Loader-Einstellungen außerhalb der rohen Default-Config:

| Feld | Effektiver Default | Bedeutung |
| --- | --- | --- |
| `runtimeDir` | `".orchestrator"` | Zentraler State, Logs, Lock, Inbox und Live-Bericht; überschreibt brand.runtimeDir. |
| `protocolAddendum` | `"ardai.protocol.md"` | Ohne expliziten Wert: Branding-Datei, dann legacyNames.protocolFiles; ein expliziter fehlender Pfad lädt keinen Zusatz. |
| `source.stoppedLabel` | `"ardai:stopped"` | Stopp-Label; zusätzlich werden brand.legacyNames.stoppedLabels erkannt und bei Resume/Clean entfernt. |
| `source.jiraEmail` | `""` | Atlassian-Konto-E-Mail für direkten REST-Zugriff (Env `ARDAI_JIRA_EMAIL`). Mit Token sendet ardai Status-, Kommentar- und Label-Änderungen selbst, ohne Agent-Tokens. |
| `source.tokenFile` | `""` | Gitignorierte Datei (relativ, absolut oder mit `~/`) mit dem Atlassian-API-Token (Env `ARDAI_JIRA_TOKEN`); Agenten sehen ihn nie. |
| `source.inProgressStatus` | `"In Progress"` | Status beim Start der Arbeit (nur REST). |
| `source.reviewStatus` | `"In Review"` | Status nach erfolgreichem Merge, mit Kommentar (nur REST). |
| `source.todoStatus` | `"To Do"` | Legacy-Einstellung; clean verändert Jira nicht. |
| `source.failedLabel` | `"AC:Issue"` | Label, wenn eine Aufgabe aufgegeben wird (nur REST). |
| `codeGraph.embed` | `true` | Nach erfolgreichem Graph-Update/-Build die Embeddings auffrischen (nur geänderte Knoten), wenn `CRG_OPENAI_BASE_URL` in der Umgebung gesetzt ist. Fehler werden protokolliert und blockieren den Agentenstart nie. |
| `codeGraph.embedWaitSeconds` | `120` | Wie lange der Agentenstart auf die Auffrischung wartet; ein längerer Lauf (z. B. der erste eines Worktrees, 1½–2 h) läuft im Hintergrund weiter. |
| `codeGraph.embedTimeoutMinutes` | `240` | Hartes Zeitlimit eines Embedding-Jobs. |
| `codeGraph.embedResumeMinutes` | `10` | Pause zwischen Versuchen, einen Graphen mit Knoten ohne Vektor zu vervollständigen (wird im Takt anhand der Graph-Statistik geprüft, auch nach Neustart oder abgebrochenem Job). Nach jeder gemergten Aufgabe wird außerdem ihr Worktree im Hintergrund aufgefrischt. Läuft für den Worktree schon ein anderer Refresh (`.code-review-graph/refresh.lock` mit lebender PID, z. B. durch die Git-Hooks), verzichtet ardai auf den eigenen. |
| `codeGraph.embedCache` | `unset` | SQLite-Datei mit berechneten Vektoren, abgelegt nach dem Text eines Knotens (nicht nach seinem Pfad): alle Worktrees verwenden sie wieder, und durch Kopieren der Datei bekommt sie eine andere ardai-Instanz (Windows, WSL, anderer Rechner). Leer = `<Laufzeitordner>/embedding-cache.db`; `false` = aus; `%VARIABLE%` möglich. Vektoren eines vorhandenen Graphen kommen beim nächsten Lauf hinzu. |
| `codeGraph.python` | `unset` | Python-Programm mit installiertem code_review_graph; %VARIABLE% möglich. Build/Update je Worktree, MCP mit auto-watch. |
| `contextDocs[].path` | `unset` | Projektrelative Dokumentreferenz; Agent erhält Leseauftrag. |
| `contextDocs[].note` | `unset` | Optionaler Kontexthinweis, etwa zu ignorierende überholte Abschnitte. |
| `agents.codex.allowOverage` | `false (effective)` | Fehlt im JSON; Boolean-Konvertierung ergibt effektiv false, wie bei anderen Agenten. |
| `agents.<name>.bySize.M` | `unset` | Optionale M-Überschreibung mit label und args; sonst Basisargumente. |
| `agents.<name>.bySize.L` | `unset` | Optionale L-Überschreibung mit label und args; sonst Basisargumente. |

## Branding

Die mitgelieferte [brand.json](brand.json) liefert diese Defaults.
Ein `brand`-Objekt in der Projekt-Config überschreibt einzelne Felder.

| Feld | Default (JSON) | Bedeutung |
| --- | --- | --- |
| `brand.name` | `"ardai"` | Anzeigename. |
| `brand.cli` | `"ardai"` | Primärer Launcher-Befehl. |
| `brand.aliases` | `[]` | Zusätzliche Launcher-Namen. |
| `brand.configFile` | `"ardai.config.json"` | Primärer Projektmarker-Dateiname. |
| `brand.protocolAddendum` | `"ardai.protocol.md"` | Erster Zusatzdateiname ohne explizite Überschreibung. |
| `brand.runtimeDir` | `".orchestrator"` | Default des zentralen Laufzeitordners. |
| `brand.stoppedLabel` | `"ardai:stopped"` | Default-Label für gestoppte Tickets. |
| `brand.processName` | `"ardai"` | Prozesstitel im Betriebssystem. |
| `brand.legacyNames` | object (siehe Unterfelder) | Optionale Namen für bestehende Projekte. |
| `brand.legacyNames.configFiles` | `[]` | Alte Config-Dateinamen für die Projektsuche; vor der Suche auf Tool-Ebene konfigurieren. |
| `brand.legacyNames.protocolFiles` | `[]` | Alte Protokoll-Dateinamen, der Reihe nach geprüft. |
| `brand.legacyNames.stoppedLabels` | `[]` | Alte Stopp-Labels für Import, Resume und Clean. |
| `brand.legacyNames.agentIds` | `[]` | Alte interne Absender-IDs in State-Dateien. |

ARDAI_BRAND_FILE benennt eine JSON-Datei im Format von brand.json, die vor der Projektsuche die eingebauten Marken-Defaults überschreibt. Relative Pfade beziehen sich auf das Aufrufverzeichnis. Projekt-brand und anschließend ORCHESTRATOR_CONFIG haben Vorrang. Ohne Projekt gelten die Tool-Werte auch für Hilfe und install-cli. Arrays ersetzen vorhandene Listen.

Beispiel für diese Tool-Datei:

```json
{"aliases":["demo-alias"],"legacyNames":{"configFiles":["old.config.json"],"protocolFiles":["old.protocol.md"],"stoppedLabels":["old:stopped"],"agentIds":["old-runner"]}}
```

Nach Änderungen an CLI-Namen install-cli erneut ausführen. Explizite runtimeDir und source.stoppedLabel haben Vorrang. Die konfigurierten alten Labels werden beim Import erkannt und bei Resume/Clean entfernt. Die interne Absenderkennung bleibt orchestrator; brand.legacyNames.agentIds erkennt alte interne IDs.

Projektrelative runtimeDir/resultsDir/worktreeRoot/eigene Hook-Pfade dürfen auch absolut sein.
Nur mitgelieferte Ressourcen beziehen sich auf das Tool-Verzeichnis.
Im Laufzeitordner liegen state.json, logs/, run.lock, inbox.jsonl, runner.log, report.html,
hints.md, Importe und source-actions/. Config und State verwenden schemaVersion 2;
Version 1/fehlende Version bleibt lesbar. Lesen schreibt keine Dateien um.
Die erste State-Migration erzeugt eine bytegenaue state.json.bak; spätere Schreibvorgänge sind atomar.
Nur bei gestopptem Runner wiederherstellen. Ungültige/neuere Versionen werden abgelehnt.
Details zu Migration/Pfaden stehen in [CONFIGURATION.md](CONFIGURATION.md).

## Betrieb und Berichte

`status` zeigt Aufgaben, Kontingente und Fragen. `log [TASK|AGENT] -f [-n N]` verfolgt Aktivität.
`report` schreibt einen HTML-Bericht mit Zeitstempel nach resultsDir; die Live-Ansicht liegt in
runtimeDir/report.html. `serve [--no-open]` startet die lokale UI; run/work starten sie bei Aktivierung
automatisch. Das Terminal zeigt die URL mit Token. Das Token liegt in `<runtimeDir>/ui-token` und bleibt über Neustarts gleich (Lesezeichen funktionieren; Datei löschen erzeugt ein neues). Nach dem letzten Auftrag beendet sich ardai nicht, solange die Oberfläche aktiv ist: die Statusseite bleibt erreichbar, Strg+C beendet. Diese URL und Logs vertraulich behandeln.

**Änderungen neu laden** in der Web-Oberfläche lädt die installierten Programmdateien und
die Konfiguration durch einen Neustart von ardai. Laufende Aufgaben und Ticketupdates werden
zuerst abgeschlossen; währenddessen starten keine neuen Agenten. Aufgaben, der aktuelle
Auftragsumfang, URL und Zugangs-Token bleiben erhalten. Die Browserseite lädt automatisch neu.
Auch ein separater Hintergrund-Runner erhält die Aufforderung zum Neuladen. Der neue Prozess
läuft im Hintergrund und schreibt nach `<runtimeDir>/reload.log`; `ardai stop` beendet den Runner.
Bei ungültigem neuem Code oder ungültiger Konfiguration läuft der bisherige Prozess weiter.
Der Button lädt keine Updates herunter. Nach Einbau dieser Funktion einmal manuell neu starten,
damit der Button erscheint.

`stop <ID>` beendet den Prozessbaum, versucht Autosave/Push und lässt stopped bis retry bestehen;
`stop` beendet alle Agenten und den Runner. `clean <ID>` löscht lokale/Remote-Task-Branches,
Fragen und Testergebnisse, ohne Jira zu verändern; integrierte Aufgaben sind davon ausgeschlossen.
Jeder Agent hat vor seinem Namen einen eigenen Aktivierungsschalter. Beim Ausschalten beendet er die laufende Aufgabe und startet keine neue. Beim Einschalten nimmt die bestehende Aufgabenvergabe ihn wieder auf; Kontingent- und Abhängigkeitsprüfungen gelten weiterhin. Der Zustand bleibt über Neustarts erhalten und hat Vorrang vor `agents.<name>.enabled`. Per CLI: `ardai agent-enabled <agent> on|off`.

`archive`/`unarchive` verbergen/zeigen Einträge. `overage codex on|off` (auch claude) schaltet
kostenpflichtige Nutzung im State für alle Geschwister desselben Agententyps. Jede Kachel
hat einen gemeinsamen Schalter und die Projekt-Tokenstatistik inklusive Archiv:
In = New + Cache; Out enthält Reasoning/Thinking. Die Werte stammen aus vorhandenen
Projektlogs und bilden keinen kontoweiten Verbrauch ab.
`sync` wiederholt vorgemerkte Quellupdates; nach drei Fehlern
werden sie zu Fragen. Ticketupdates nutzen kurze Agenten-MCP-Aufrufe; fehlende Agenten verzögern sie.

Mit REST-Zugang laufen Jira-HTTP und die optionale Ollama-Formulierung in einem eigenen
Worker-Thread, unabhängig von synchroner Git-/Berichtsarbeit im Haupt-Thread. Nur der
Haupt-Thread schreibt den Projektzustand. Bis zu `source.maxConcurrency` unabhängige
Tickets werden parallel aktualisiert. Eine verzögerte Wiederholung blockiert auch
spätere Aktionen desselben Tickets. Bestätigte Teilschritte werden vor dem Fortsetzen
gespeichert; ein bestätigter Kommentar wird bei einem späteren Fehler nicht erneut gesendet.
Bei unklarem Ausgang eines Schreib-Timeouts bleibt eine Prüfung in Jira erforderlich;
Schreibaufrufe werden nicht blind sofort wiederholt. Jira-`Retry-After` pausiert neue
Aktionen. Bei ausgelastetem Ollama wird die Vorlage verwendet, statt Kommentare dahinter
aufzustauen. Die Zahl der Coding-Agenten und der Agenten-/MCP-basierte Ticketimport
werden dadurch nicht parallelisiert.

## Sicherheitsregeln

- Agentenarbeit niemals nach main pushen. init installiert einen pre-push-Hook gegen Main-Pushes
  aus konfigurierten Worktree-Pfaden, verknüpften Worktrees und ORCHESTRATOR_AGENT-Prozessen.
  Menschliche Pushes aus dem Hauptprojekt bleiben möglich. Nach worktreeRoot-Änderungen init
  wiederholen; zusätzlich serverseitigen Branch-Schutz aktivieren. Ein vorhandener fremder Hook
  erfordert manuelle Zusammenführung; eigene Hooks werden unverändert kopiert.
- Während der Implementierung keine Secrets, Zugangsdaten oder Dateien außerhalb des Repos lesen/schreiben.
  Nur explizit bereitgestellte lokale Phasentest-Secrets sind ausgenommen. Keine Zugangsdaten in
  Konfiguration, Prompts, Logs, Handoffs oder Commits aufnehmen.
- Agenten laufen standardmäßig mit Flags zur Umgehung von Berechtigungsabfragen/Sandbox.
  Domain- und Secret-Grenzen sind Protokollregeln, keine Betriebssystem-Sandbox.
  Nur vertrauenswürdige Projekte, Konfigurationen, Aufgaben und Zusätze verwenden;
  ausführbare Programme und Argumentlisten prüfen.
- Der Webserver bindet standardmäßig 127.0.0.1, prüft Host und verlangt bei jeder Anfrage ein Token. Im Direktbetrieb wird es in `<runtimeDir>/ui-token` erzeugt, Compose liest es aus einer Secret-Datei. Bindung und erlaubte Hosts sind explizit per Umgebung konfigurierbar.
  Lokal halten und die Token-URL nicht veröffentlichen.

## Grenzen

Windows verwendet `taskkill /T`, Linux isolierte Prozessgruppen. Native CLI-Befehle
(`claude`, `codex`) sind die portablen Defaults. Windows-Programmpfade in einer privaten
Konfiguration müssen unter Linux ersetzt werden. Codex-Sessions liegen standardmäßig unter
`~/.codex/sessions`; bei abweichendem Codex-Home `agents.codex.sessionsDir` setzen.
Der Datei-Importer übernimmt ein angegebenes jira:false derzeit nicht; Quellaktionen für lokale
Importaufgaben können deshalb trotzdem Jira-Updates versuchen. Diese Grenze bei Dateiaufgaben beachten.
Der externe Ticketadapter unterstützt Jira; GitHub Issues ist geplant. Import und Ticketupdates
benötigen einen Agenten mit MCP-Zugriff, Kontingent und Netzverbindung.
Handoffs und gepushte Commits bilden die Wiederaufnahmebasis; fehlgeschlagene Pushes garantieren
keine Remote-Wiederherstellung.

Der Scheduler verhindert deklarierte Pfad-/Ressourcenkonflikte; ungenannte Abhängigkeiten,
gemeinsame externe Dienste und falscher Scope brauchen weiterhin menschliche Beurteilung.
Auto-Merge vertraut Ergebnisangaben; menschliche Review vor main bleibt nötig.
Der Git-Wrapper wertet fehlgeschlagene Integration-Pushes derzeit nicht als Merge-Fehler;
bei Netzfehlern Remote-Stand prüfen. Echte Kontingent-Fehlertexte können je CLI-Version abweichen;
Fallback-Muster beim ersten echten Outage gegen Logs prüfen.

## Tests

```sh
node --test test
npm test
```

Alternativ npm test im Tool-Verzeichnis ausführen. Die Suite benötigt Node 24+ und Git und verwendet
isolierte lokale Fixtures ohne Netz, Jira, echte Agenten oder laufenden Stack.
Der Dokumentationstest prüft jedes Default-Feld samt Blattwert in beiden READMEs und die Diagramm-/Zustandsregeln.

## Tokens sparen

Jeder Werkzeugaufruf und jede Ausgabe bleibt im Kontext des Agenten und wird in jedem weiteren Turn erneut gelesen. Deshalb bestimmen die Größe des Basiskontexts und die Zahl der Turns den Verbrauch. Gemessen an 82 Läufen: Der Standard-Basiskontext von Claude Code liegt bei etwa 34.000 Tokens pro Turn. Die Standardwerte dieses Tools senken ihn auf rund 10.000: `--tools` beschränkt die eingebauten Werkzeuge auf die sechs fürs Programmieren nötigen, `ENABLE_TOOL_SEARCH=true` lädt MCP-Werkzeugdefinitionen bei Bedarf, `--disable-slash-commands` entfernt die Skill-Liste. Die Befehle `ardai step` und `ardai handoff` (siehe Agentenprotokoll) ersetzen drei Werkzeugaufrufe je Arbeitsschritt durch einen und halten die Handoff-Datei kurz.

## Tokenverbrauch und unabhängige Projekte

Unter der Kopfzeile führt eine gemeinsame Navigationsleiste zu **Steuerung**,
**Anforderungen** und **Hilfe**. Sie erscheint auf allen drei Seiten und markiert
die aktive Seite. Beim Seitenwechsel bleibt der Projektkontext erhalten.
Das große Fragezeichen im Kreis oben rechts öffnet eine eigene Hilfeseite in einem
neuen Tab. Dort stehen Hinweise zu Projekteinrichtung und Registrierung,
Agentenschaltern, Aufträgen, Tokenverbrauch und dem Neuladen von Änderungen.

Die Agentenkacheln zählen den Verbrauch ab dem ersten Start mit der neuen Erfassung.
Alte Logs werden nur als Ausgangsstand gelesen; es wird keine Historie nachgetragen.
**Reset** setzt In, Out, Cache und New der jeweiligen Agentenfamilie auf null und
speichert den neuen Ausgangsstand dauerhaft. Geschwisteragenten werden zusammengezählt.
**Details** öffnet ein gemeinsames Diagramm mit den Zeiträumen 1 Tag, 1 Woche,
1 Monat (30 Tage), 6 Monate (183 Tage) und 1 Jahr (365 Tage). Die Kurven zeigen
Tokens je Intervall: 5 Minuten in der Tagesansicht, Stunden in Wochen-/Monatsansichten
und Tage in den längeren Ansichten. Die Summen unter dem Diagramm gelten seit
Erfassungsbeginn und bleiben von Reset unberührt.

`<runtimeDir>/usage-history.json` enthält begrenzte Rundlaufarchive mit 577
Fünfminuten-, 745 Stunden- und 367 Tagesplätzen je Familie sowie dauerhafte Zähler.
Es ist keine zusätzliche Datenbankinstallation nötig. Messungen erfolgen beim
Auswerten neuer Verbrauchsdaten; nachgelieferte Tokenzahlen werden bei ihrer
Erfassung verbucht. Während ardai nicht läuft, werden keine Messpunkte erzeugt.
Die Begrenzung betrifft die Zeitreihe; vorhandene Agentenlogs bleiben unverändert.

Weitere lokale Git-Repositories mit eigener `ardai.config.json` werden per
`ardai projects add <Repository-Pfad> "Projektname"` registriert.
Eine Konfigurationsdatei allein trägt das Repository nicht automatisch in die Liste ein.
Die Oberfläche enthält nur die Projektauswahl; diese öffnet die eigene Oberfläche
oder startet sie bei Bedarf. Aufgaben werden dort wie bisher über einen Auftrag
gestartet. Bereits laufende Projekte arbeiten unabhängig weiter; Stoppen, Schalter,
Reset, Jira-Konfiguration, Logs und Zähler wirken nur im jeweiligen Repository.
Jedes Projekt konfiguriert seine Jira-Zugangsdaten selbst, beispielsweise in seiner
eigenen `.ardai.env` (ohne diese Datei die `.env`) oder über `source.tokenFile`. Zugangsdaten und Konfigurations-Overrides
des vorherigen Projekts werden beim Start einer anderen Oberfläche nicht übernommen.

Die gemeinsame Liste enthält nur Projektpfade und Anzeigenamen und liegt unter
`~/.ardai/projects.json`; mit `ARDAI_PROJECTS_FILE` lässt sich ein anderer Speicherort
festlegen. Im Container müssen alle registrierten Repository-Pfade dort erreichbar
und die Projektliste persistent eingebunden sein. Projektverwaltung per CLI:

```text
ardai projects add /pfad/zum/repository "Projektname"
ardai projects list
ardai projects remove <ID>
```

Das Entfernen eines Listeneintrags löscht kein Repository und beendet keinen Runner.
Die Standardpfade für Worktrees und Compose-Phasentests enthalten jetzt eine
Repository-ID. Eigene ältere Konfigurationen mit gemeinsamem `worktreeRoot` müssen
vor parallelem Betrieb getrennte Pfade erhalten. Überschneidende Datenverzeichnisse
werden bei der Registrierung abgewiesen. Nach einem Wechsel des Worktree-Pfads
`ardai init` erneut ausführen, um den Push-Hook anzupassen; alte Worktrees werden
nicht automatisch gelöscht. Projektwechsel öffnen eine eigene Serveradresse mit
eigenem Port; im LAN müssen die entsprechenden Ports erreichbar sein.

## Anforderungserfassung (Ticket-Entwürfe)

Anforderungen lassen sich vollständig remote erfassen, von der ersten Idee bis zur Umsetzung.
Dazu im Dashboard **Anforderungen** öffnen (`/requirements`) oder `ardai draft …` verwenden.
Jede Anforderung ist ein *Entwurf* in `.orchestrator/drafts/` und durchläuft diese Stufen:

| Stufe | Status | Wer |
| --- | --- | --- |
| Diskussion im Chat | `discussing` | Du und ein Claude-Agent, der den Code liest und die aktiven Aufgaben und Branches kennt |
| Entwurf: Story, grobe Subtasks, frühe Schätzung | `drafted` | Claude |
| Verfeinerung: Story, technische Subtasks, Akzeptanzkriterien, Testabdeckung je Kriterium (bestehender Test mit Fundstelle oder neuer Test) | `refined` | Claude |
| Unabhängiges Review, korrigiert direkt oder gibt zurück (höchstens 2 Überarbeitungsrunden, dann `blocked`) | `reviewed` / `rework` | Codex |
| Freigabe | `ready` | Du oder automatisch |
| Übergabe: Jira-Story mit Subtasks, danach die Entwicklungsagents | `queued` | ardai |

**Modi:** *Plan*-Entwürfe werden zu einem Epic gebündelt und gemeinsam freigegeben. *Ad-hoc*-Entwürfe
(Bugs, akute Änderungen) gehen den kurzen Weg. In beiden Modi kann ein Entwurf einzeln freigegeben
werden. Ein geprüftes **S**-Ticket ohne Überschneidung harter Domänen mit laufenden oder bereiten
Aufgaben und mit erledigten Abhängigkeiten darf sofort freigegeben und übergeben werden.

**Schätzung:** Aufwand (S/M/L), Komplexität (low/medium/high) und empfohlene Agent-Familie werden so
früh wie möglich gesetzt und später verfeinert. Aufwand und Agent-Familie gehen in die Aufgabe über.

Die Agenten arbeiten in einem Wegwerf-Worktree (`<worktreeRoot>/refine`, detached) und schreiben nur
eine Ergebnisdatei; Branches und Jira ändern sie nicht. Die Jira-Tickets legt ardai selbst per REST an
(`ARDAI_JIRA_EMAIL` / `ARDAI_JIRA_TOKEN`, siehe Installation) im Projekt aus der optionalen Einstellung
`source.projectKey` (`source.storyType` und `source.subtaskType` stehen standardmäßig auf `Story` und
`Sub-task`). Ohne Jira-Zugang wird die Übergabe abgelehnt, bis du eine lokale Übergabe bestätigst
(`--local`, Aufgaben-ID `local-N`, kein Jira-Ticket). Ein fehlgeschlagener Jira-Aufruf behält seinen
Fortschritt; ein erneuter Versuch legt nichts doppelt an.

```sh
ardai draft new --mode adhoc "Login schlägt bei leerem Passwort fehl"
ardai draft chat DRAFT-1 "Passiert nur in der mobilen Ansicht"   # diskutieren
ardai draft run draft DRAFT-1                                    # Diskussion beenden
ardai draft run pipeline DRAFT-1                                 # verfeinern + Codex-Review (Schleife bei rework)
ardai draft release DRAFT-1                                      # sofort bei S, sonst Bündel (--direct / --bundle)
ardai draft handover --epic EPIC-1                               # freigegebenes Bündel übergeben
```

## Fernbetrieb: main, Anmeldung, Pfadpräfix, MCP

**Wer welchen Branch schreibt.** ardai arbeitet nur auf `task/*` und ist der einzige Schreiber des
Integrationsbranches; `main` und deine eigenen Branches gehören dir. ardai mergt `main` nie von selbst in den
Integrationsbranch. Es fetcht regelmäßig und zeigt ein Banner (und eine Zeile in `ardai status`), wenn `main`
Commits hat, die der Integrationsbranch noch nicht enthält. Den Merge löst du bewusst aus: `ardai merge-main`,
der Knopf im Banner oder das MCP-Werkzeug `ardai_merge_main`. Bei Konflikten bricht er ab, ohne etwas zu
verändern, und nennt die Dateien. Ein Merge in den Integrationsbranch, dessen Push abgelehnt wird oder dessen
Branch vom Remote abweicht, gilt nicht mehr als Erfolg: die Aufgabe wartet als `needs-human`, statt erneut
ausgeführt zu werden.

**Serverbetrieb.** Die Seiten verwenden relative Adressen und funktionieren hinter einem Reverse-Proxy unter
jedem Pfadpräfix (TLS bleibt im Webserver; ein Angie-/nginx-Ausschnitt steht in CONTAINER.md). Mit
`ARDAI_OIDC_ISSUER` (mit einem Testanbieter geprüft; auf Keycloak ausgelegt, Zugriff über eine Gruppe, z. B.
`ardai_dev`) verlangen alle Seiten eine Anmeldung; ohne OIDC bietet `ARDAI_ADMIN_PASSWORD_FILE` einen lokalen
Admin für interne Netze. Es gibt keine Sperre nach Fehlversuchen (sie würde Angreifern erlauben, alle
auszusperren); den Schutz vor Durchprobieren übernimmt der Identitätsanbieter. Mit `ARDAI_API_TOKEN_FILE` stellt `/mcp` einen MCP-Server
bereit (eigenes Bearer-Token), damit VS Code und Claude Code Entwürfe, Status und `merge-main` auf einem
entfernten ardai bedienen können. Einrichtung, Keycloak-Client und Sicherheitshinweise:
[CONTAINER.md](CONTAINER.md#anmeldung-pfadpräfix-und-webserver).

### Arbeit zwischen zwei ardai-Instanzen verschieben

Ein neuer Server kennt die bisherigen Aufgaben und Entwürfe nicht. `ardai transfer` verschiebt sie einmalig (kein
dauerhafter Sync) über den MCP-Zugang der Gegenstelle. Den Code tragen die Git-Branches auf dem Remote; übertragen werden
Aufgaben, ihre Fragen und die Ticket-Entwürfe, nicht Agent-Sitzungen, Logs und Verbrauchszähler.

```sh
export ARDAI_REMOTE_TOKEN=…                 # ARDAI_API_TOKEN der Gegenstelle (oder --token-file)
ardai transfer pull https://ardai.example/ardai          # Vorschau: Arbeit von dort holen
ardai transfer pull https://ardai.example/ardai --yes    # übernehmen; dort werden die Aufgaben gesperrt
ardai transfer push https://ardai.example/ardai --yes    # umgekehrt: von hier dorthin schicken
```

Ohne `--yes` gibt es nur eine Vorschau. Beide Seiten müssen dasselbe Git-Remote verwenden, und es darf keine Aufgabe
laufen (erst `ardai stop`). Je Aufgabe gewinnt die weiter fortgeschrittene Seite; bei gleichem Fortschritt mit
verschiedenem Status bleibt der lokale Stand und der Konflikt wird gemeldet. Fehlt der Branch einer unterbrochenen
Aufgabe hier, bricht die Übernahme ab (die Quelle muss ihn zuerst pushen). Übertragene offene Aufgaben stehen an der
Quelle danach als „übergeben“ (`handed-over`) und werden dort nicht mehr gestartet; `--keep` macht eine reine Kopie.
Adressen der Gegenstellen dürfen `http://` sein (lokales Netz); das Token geht dann im Klartext über die Leitung, über öffentliche Verbindungen sorgst du selbst für https. Entwürfe werden nur kopiert, nicht gesperrt. Zurückschieben funktioniert in die Gegenrichtung genauso. Dafür bietet der
MCP-Server auch `ardai_state_export`, `ardai_state_import` und `ardai_state_release`. `ardai_task_start` startet eine Aufgabe jetzt (`withDeps` priorisiert offene Vorbedingungen mit), wie `ardai start <ID> [--with-deps]` und der Start-Knopf in der Oberfläche. `ardai_work` übergibt bestehende Jira-Tickets (Keys oder JQL) wie `ardai work` an die Agenten (mit `confirm=true`).

**Oberfläche und Instanzliste.** Auf der Seite „Instanzen“ (`/instances`) stehen alle bekannten ardai-Instanzen. Die Liste
liegt als `ardai.instances.json` (ID, Name, Adresse) im Git-Remote und ist damit auf allen Geräten dieselbe. „Eintragen“ und
„Entfernen“ schreiben einen eigenen Commit direkt auf den Remote-Branch (Standard: `baseBranch`, mit
`ARDAI_INSTANCES_BRANCH` wählbar) und pushen ihn; Arbeitsbaum und Index des Repositorys bleiben unberührt. Das braucht
Push-Recht auf diesen Branch (bei geschütztem Branch einen anderen wählen). Beim Öffnen der Seite und mit „Liste
aktualisieren“ wird der Remote geholt (das dauert einen Moment); sonst zeigt die Seite den lokal zwischengespeicherten Stand.
Die API-Tokens der Gegenstellen stehen nie in Git, sondern pro Gerät in `~/.ardai/peer-tokens.json` (Modus 0600,
`ARDAI_PEER_TOKENS_FILE` wählt einen anderen Ort) und werden nie angezeigt. `ARDAI_INSTANCE_ID` (sonst der Rechnername)
sagt einer Instanz, welcher Eintrag sie selbst ist. Je Gegenstelle gibt es:

- **Übergeben, sobald möglich** („Feierabend“): diese Instanz startet nichts Neues mehr, laufende Agenten arbeiten fertig,
  danach werden alle offenen Aufgaben und Entwürfe übertragen und hier gesperrt. Ein Hinweis auf der Steuerungsseite zeigt
  die geplante Übergabe; „Abbrechen und weiterarbeiten“ nimmt sie zurück. Ist die Gegenstelle nicht erreichbar, bleibt die
  Instanz gesperrt und versucht es mit wachsendem Abstand (bis 15 min) erneut; der Fehler steht in der Oberfläche.
  Mit `autoStartRunner` startet die Zielinstanz nach der Übernahme selbst.
- **Jetzt holen**: Läuft bei der Gegenstelle nichts, wird sofort übernommen. Laufen dort Aufgaben, zeigt ein Dialog sie an
  und bietet an:
  1. *Laufende Aufgaben beenden und sofort übertragen*: dort wird alles beendet (die Arbeit bleibt auf den Branches), die
     Aufgaben kommen hier fortsetzbar an.
  2. *Auf laufende Aufgaben warten und danach übertragen*: dort startet nichts Neues mehr. Diese Instanz fragt alle 30 s
     nach und übernimmt, was dort fertig geworden ist, bis nichts mehr läuft; dann endet die Sperre dort. Die abholende
     Seite fragt an, die Gegenstelle muss sie also nicht erreichen können. „Übernahme abbrechen“ beendet das jederzeit.

## Status / Contributing

Das Projekt steht am Anfang; Beitragsregeln folgen.

## Lizenz

MIT-Lizenz, Copyright (c) 2026 opXon GmbH, Andre Joswig. Siehe [LICENSE](LICENSE). Der Copyright-Hinweis und der Lizenzhinweis müssen in allen Kopien oder wesentlichen Teilen der Software erhalten bleiben.

## Name

Der offizielle Name ist **ardai**. Jede*r kann sich über `brand.aliases` in der Projektkonfiguration einen eigenen Rufnamen für den Befehl setzen (und mit `brand.legacyNames` alte Datei- oder Label-Namen behalten).
