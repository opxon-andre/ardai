# Projekt-Config und Datenformat

## Projekt finden und konfigurieren

Jira-REST-Aktualisierungen laufen unabhängig vom Haupt-Event-Loop in einem eigenen
Worker-Thread. `source.maxConcurrency` (Default `4`, erlaubt `1`–`32`) begrenzt die
Zahl gleichzeitig bearbeiteter Tickets; innerhalb eines Tickets bleibt die Reihenfolge
erhalten. `source.requestTimeoutSeconds` (Default `45`, erlaubt `1`–`300`) gilt pro
HTTP-Aufruf samt Antwortinhalt. Diese Parameter in `ardai.config.json` setzen.
MCP-Import und Coding-Agenten behalten ihre bisherigen Parallelitätsregeln.
`sync` umgeht lokale Wiederholungszeiten, jedoch keine aktive Jira-`Retry-After`-Pause.
Beim Leeren der Warteschlange werden höchstens fünf Minuten neue Aktionen gestartet;
bereits laufende Aktionen werden vor einem geordneten Beenden noch abgeschlossen.

Direktbetrieb und Container-Betrieb verwenden dieselbe Konfiguration.
[Container-Anleitung](CONTAINER.md): Bind-Mounts, Secrets und Host-Docker.
`ARDAI_UI_HOST`, `ARDAI_UI_PORT` und `ARDAI_UI_ALLOWED_HOSTS` überschreiben die UI-
Einstellungen. Standard bleibt `127.0.0.1:4711`. Im Direktbetrieb wird `.ardai.env` (sonst `.env`) aus
dem Aufrufverzeichnis gelesen; vorhandene Prozessvariablen haben Vorrang.
API-Zugangsdaten können aus den in `CONTAINER.md` beschriebenen `_FILE`-Variablen
geladen werden, ohne sie in der Projekt-Config zu speichern.

Der erste Ordner mit `ardai.config.json`, vom aktuellen Arbeitsverzeichnis
aufwärts gesucht, ist die Projektwurzel. Eine verschachtelte Projekt-Config
beginnt ein eigenes Projekt; die Config darüber wird nicht zusätzlich geladen.
Ohne Marker bricht ardai mit einem Hinweis auf `ardai init` ab.
`ORCHESTRATOR_CONFIG` ersetzt den Projektmarker nicht.

`ardai init` erstellt einen fehlenden Marker im aktuellen Verzeichnis:

```json
{
  "schemaVersion": 2
}
```

Das reicht, um die Tool-Defaults zu verwenden. Vor `init` projektspezifische
Werte ergänzen: Es installiert den Hook, erstellt den Integration-Branch und
die Worktrees und versucht, den Integration-Branch zum Remote zu pushen.
Ein erster Git-Commit muss vorhanden sein. `install-cli` installiert nur den
Launcher und benötigt keinen Projektmarker.

Windows und Linux werden unterstützt. Externe Pfade unterstützen `~`, `$VARIABLE`,
`${VARIABLE}` und `%VARIABLE%`; unbekannte Variablen bleiben unverändert. Der Default
für `agents.codex.sessionsDir` ist `~/.codex/sessions`. Private Windows-Programmpfade
auf Linux durch native Befehle oder Linux-Pfade ersetzen. Der Installer erzeugt unter
Linux ausführbare Shell-Launcher in `~/.local/bin`, unter Windows zusätzlich `.cmd`.

```mermaid
flowchart TD
    CWD[Aktuelles Verzeichnis] --> Suche[Aufwärts nach ardai.config.json suchen]
    Suche --> Root[Ordner des nächsten Markers = Projektwurzel]
    Defaults[Tool: config.json] --> Merge[Deep-Merge]
    Root --> Projekt[Projekt: ardai.config.json]
    Projekt --> Merge
    Env[Optional: ORCHESTRATOR_CONFIG] --> Merge
    Merge --> Pfade[Projektwurzel + wirksame Config]
    Pfade --> Laufzeit[State, Logs, Inbox, Lock, Live-Bericht]
    Pfade --> Git[Worktrees und Hooks]
    Pfade --> Ergebnisse[Ergebnisberichte]
```

Priorität, aufsteigend: Tool-Defaults in `config.json`,
Projekt-Config, optionale Datei aus `ORCHESTRATOR_CONFIG`. Objekte werden
rekursiv zusammengeführt. Arrays und skalare Werte werden vollständig ersetzt;
`false`, leere Arrays und `null` sind explizite Überschreibungen. `null` ist
allerdings nur dort sinnvoll, wo die jeweilige Option es unterstützt.
Zum Beispiel behält `{"ui":{"port":4800}}` den Default `ui.enabled: true`.
Ein Agent wird mit `{"agents":{"codex":{"enabled":false}}}` deaktiviert.

Standardmäßig gibt es zwei Codex-Instanzen, `codex` und `codex2`, mit getrennten
Worktrees. `codex2` erbt über `"extends": "codex"` die wirksame Konfiguration
von `codex`, einschließlich projektspezifischer Befehle, Modelle und `enabled`.
Eigene Einstellungen unter `agents.codex2` überschreiben die geerbten Werte.
Nur die zweite Instanz lässt sich mit `{"agents":{"codex2":{"enabled":false}}}`
abschalten. `extends` kann auch für weitere Instanzen verwendet werden;
unbekannte Eltern und Vererbungszyklen führen zum Abbruch.

Unabhängige Aufgaben können gleichzeitig laufen. Abhängigkeiten, sich überlappende
Arbeitsbereiche und exklusive Ressourcen bleiben berücksichtigt. Die Oberfläche
gruppiert Instanzen nach `kind`: eine Kachel für Codex und eine für Claude, darin
je Instanz eine Tätigkeitszeile mit Ticket, Titel und letzter Aktivität.
Die Kachel zeigt zuerst die Tätigkeiten, dann die Kontingentskala, einen gemeinsamen
Schalter für kostenpflichtige Kontingente, den Kapazitätsstand und den Tokenverbrauch.
Die Freigabe gilt für alle Instanzen desselben `kind`, auch bei Bedienung per CLI.
Der Anfangswert und alte State-Werte werden von der kanonischen Instanz (`codex`
oder `claude`, andernfalls der ersten Instanz des Typs) übernommen.
Die Tokenstatistik summiert alle vorhandenen Projektlogs inklusive Importen und
archivierter Tickets: In = New + Cache, Out = Ausgabe inklusive Reasoning/Thinking.
New entspricht der neu verarbeiteten Eingabe; Cache der aus dem Cache gelesenen
Eingabe. Laufende Läufe können vorläufige Werte liefern. Es wird kein vollständiger
Kontoverbrauch außerhalb dieses Projekts erfasst.

Ein relativer Dateiname in `ORCHESTRATOR_CONFIG` bezieht sich auf das aktuelle
Arbeitsverzeichnis beim Aufruf. Pfade **in** dieser Datei beziehen sich wie
alle anderen Projektpfade auf die gefundene Projektwurzel. Fehlende Dateien,
ungültiges JSON und unbekannte Schema-Versionen führen zum Abbruch.

Die Markenfelder (`brand`) sowie CLI-Aliase und kompatible Config-/Protokoll-
und Stopp-Label-Namen beschreibt [Branding](README.md#branding). Ein explizites
`runtimeDir` hat Vorrang vor `brand.runtimeDir`.

## Projekte konfigurieren (Einstellungen > Projekte)

Jedes Projekt hat eine Konfigurationsseite: Git-Adresse, Git-Benutzer und -Token, Ticketsystem (Typ, Site, Jira-Adresse, Status), Jira-Zugang,
Branches und die für dieses Projekt freigegebenen Agents. Dort lassen sich auch neue Projekte aus einem Git-Repository anlegen oder
vorhandene eintragen.

- **Zugangsdaten** liegen als Dateien (Modus 0600) in `.ardai-secrets/<Projektordner>/` neben dem Projektordner, nie im Repository. Die `.ardai.env`
  des Projekts verweist nur auf sie (`ARDAI_GIT_TOKEN_FILE`, `ARDAI_GIT_USERNAME`, `ARDAI_JIRA_TOKEN_FILE`, `ARDAI_JIRA_EMAIL_FILE`, `GIT_ASKPASS`).
  Diese Schlüssel gelten **vor** gleichnamigen Werten aus der Prozessumgebung (z. B. Compose): ein Projekt kann eigene Zugänge haben, auch
  wenn der Container Standardwerte setzt. Für alle anderen Schlüssel behalten Prozessvariablen den Vorrang. Änderungen am geöffneten Projekt
  wirken nach „Neu laden“ oder einem Neustart.
- **Abweichungen pro Worker** stehen in `.ardai.local.json` im Projektordner (nicht im Repository, wird in `.git/info/exclude` eingetragen).
  Gelesen werden nur `baseBranch`, `integrationBranch`, `jiraBaseUrl`, `source.type/cloudId/todoStatus` und `agents.<name>.enabled`; alles andere
  wird ignoriert, damit eine mitgeklonte Datei keine Befehle einschleusen kann. Sie liegt zwischen `ardai.config.json` und `ORCHESTRATOR_CONFIG`.

## Handy, LAN und VPN

Mit `ardai run --lan` oder `ardai serve --lan` lauscht die Oberfläche auf allen
IPv4-Schnittstellen. Beim Start erscheinen unter `LAN / VPN` die Zugriffslinks
mit Token für die erkannten privaten LAN- und VPN-Adressen. Einen solchen Link
auf dem Handy im gleichen Netz oder über eine ins LAN geroutete VPN-Verbindung
öffnen. Der Standard ohne `--lan` bleibt `127.0.0.1:4711`.

Dauerhaft lässt sich im Projektverzeichnis in `.ardai.env` setzen (nicht in der `.env` des Projekts, die ardai dann ignoriert):

```dotenv
ARDAI_UI_HOST=0.0.0.0
ARDAI_UI_PORT=4711
```

Das gilt auch für Compose mit Host-Netzwerk. Für einen eigenen lokalen DNS-Namen
diesen unter `ARDAI_UI_ALLOWED_HOSTS` ergänzen, zum Beispiel `ardai.lan`.
Eine feste DHCP-Zuweisung im Router hält die IP-Adresse stabil. Die Host-Firewall
muss eingehendes TCP auf Port 4711 aus LAN beziehungsweise VPN erlauben.
Es ist keine Portfreigabe ins Internet nötig. Die vorhandene Token-Anmeldung und
die Prüfung des HTTP-Host-Headers bleiben aktiv.

Bis 760 Pixel Breite teilt die Oberfläche sich in Übersicht, Aufgaben, Fragen,
Tests und Verlauf auf. Die Tab-Auswahl bleibt beim Nachladen erhalten. Kacheln
stehen untereinander und breite Tabellen lassen sich horizontal wischen.
Auf dem Desktop bleiben alle Bereiche und vier gleich breite Kacheln sichtbar.

## Startdauer untersuchen

`ardai run` protokolliert die Dauer der Worktree-Vorbereitung, der ersten
Statusauswertung und des gesamten Starts. Vor jedem Agentenlauf erscheinen
zusätzlich Meldungen für Git-Vorbereitung inklusive Fetch und Graph-Aufbau/Update.
Git-Fetch, Branch-Vorbereitung und Graph-Aufbau laufen asynchron; die Oberfläche
bleibt währenddessen erreichbar. Verbrauch, Kontingente und Qualität werden in
einem separaten Worker berechnet und nachgeladen. Die Archivprüfung verwendet
eine gemeinsame Git-Abfrage für alle Aufgaben. Neue Worktrees können bei der
einmaligen Erstellung weiterhin etwas Zeit benötigen. Die Verbrauchsauswertung
liest das Logverzeichnis einmal für alle Tickets gemeinsam ein.

## Code-Review-Graph-Statistik

Neben den Agentenkacheln erscheint bei aktiviertem `codeGraph.python` oder einem
vorhandenen lokalen Index eine eigene Kachel „Code Review Graph“. Sie zeigt pro
Projekt-/Agenten-Worktree Dateien, Knoten, Beziehungen, Funktionen, Klassen,
Sprachen, Branch und Indexstand. Die Werte mehrerer Worktrees werden nicht addiert.
Die Details je Index sind standardmäßig eingeklappt; die Zusammenfassung zeigt
Name, Dateianzahl und Indexstand. Die gewählte Aufklappansicht bleibt beim
Aktualisieren erhalten.
Unvollständige, fehlende oder gerade gesperrte Indizes werden entsprechend markiert.
Die Abfrage läuft einmal beim ersten Anzeigen im Hintergrund und anschließend nur,
wenn ein Ticket erfolgreich abgeschlossen und nach `integration` gemergt wurde.
Regelmäßige UI-Aktualisierungen lösen keine erneute Graph-Abfrage aus.
Sie liest vorhandene Datenbanken, ohne einen Index aufzubauen oder das Schema zu
migrieren. Die Statistik misst den Indexbestand, keine geschätzte Tokenersparnis.
„Statistik abgefragt“ bezeichnet den Lesezeitpunkt, „Indexstand“ die letzte vom
Graph gespeicherte Indexaktualisierung. Ein erneutes Einlesen erneuert den Index
nicht: ardai baut/aktualisiert den jeweiligen Agenten-Worktree vor einem Lauf;
der Graph-MCP läuft dort mit Auto-Watch. Ein vorhandener Index in der Projektwurzel
wird dadurch nicht automatisch aktualisiert.

## Pfad-Referenz

| Option | Tool-Default | Bedeutung |
| --- | --- | --- |
| `runtimeDir` | `.orchestrator` | Verzeichnis für alle zentralen Laufzeitdateien |
| `resultsDir` | `.orchestrator/results` | HTML-Momentaufnahmen der Testergebnisse |
| `worktreeRoot` | `../ardai-worktrees-{project}` | Git-Worktrees `<worktreeRoot>/<agent>` und `integration`; `{project}` ist Repository-Name plus ID. Vorhandene alte Worktrees bleiben erhalten. |
| `hooks.prePush` | `null` | Eigener Hook relativ zur Projektwurzel; `null` verwendet den mitgelieferten Hook |
| `contextDocs[].path` | keine Dokumente | Projektdateien, die Agenten als Kontext erhalten |
| `protocolAddendum` | `ardai.protocol.md` (Branding siehe unten) | Optionaler Protokoll-Zusatz relativ zur Projektwurzel |
| `phaseTestLocalSecrets` | `null` | Keine Secrets; optional relativer Projektpfad, der in denselben Pfad im Phasentest-Worktree kopiert wird |

`runtimeDir`, `resultsDir`, `worktreeRoot` und ein eigener Hook können auch
absolute Pfade enthalten. Unter `runtimeDir` liegen `state.json`, `logs/`,
`inbox.jsonl`, `run.lock`, `runner.log`, `report.html`, `hints.md`, temporäre
Importdateien und `source-actions/`. Das Hook-Ziel bestimmt Git über
`git rev-parse --git-path hooks/pre-push`; dadurch funktionieren auch
`core.hooksPath` und verknüpfte Worktrees mit einer `.git`-Datei.
Der Standard-Hook bekommt bei `init` den absoluten `worktreeRoot` shell-sicher
eingetragen. Er sperrt Main-Pushes unter diesem Pfad, aus verknüpften Worktrees und
aus Agentenprozessen (`ORCHESTRATOR_AGENT`). Menschliche Pushes aus dem
Hauptverzeichnis bleiben erlaubt. Nach einer Änderung von `worktreeRoot` erneut
`ardai init` ausführen. Eigene Hooks werden unverändert kopiert.
Die Aktivitätsanzeige entfernt den konfigurierten absoluten Worktree-Pfad samt
Agentenverzeichnis aus Windows- und POSIX-Pfaden; andere Pfade bleiben vollständig.

`phaseTestLocalSecrets` erlaubt nur relative Verzeichnisse innerhalb des Projekts,
ohne `.`-/`..`-Segmente. Vor der Kopie muss der Zielpfad per Git ignoriert sein.
Nur wenn Secrets bereitgestellt wurden, nennt der Phasentest-Prompt den
konfigurierten Pfad und erlaubt dessen Nutzung. Nach dem Lauf wird er entfernt.
Nur mitgelieferte Tool-Ressourcen (Defaults, Standard-Hook und Arbeitsprotokoll)
werden relativ zum Tool selbst geladen.

Agenten schreiben weiterhin `.handoff/<TASK-ID>.md` und
`.orchestrator-run/result.json` in ihren jeweiligen Worktree. Diese Pfade sind
Teil des Agentenprotokolls und unabhängig vom zentralen `runtimeDir`.
`agents.<name>.command` und `sessionsDir` bleiben externe Programm-/Sessionpfade;
die vorhandene `%VARIABLE%`-Expansion bleibt erhalten.

## Projektzusatz zum Agentenprotokoll

`AGENT_PROTOCOL.md` enthält die allgemeinen Regeln. Projektregeln stehen im
Repo-Root in `ardai.protocol.md` und werden nach dem Kernprotokoll angehängt;
auch Wiederaufnahme-Prompts erhalten den Zusatz. Ohne Datei läuft der Agent
ohne Zusatz. Beispiel für einen eigenen Pfad in der Projekt-Config:

```json
{ "protocolAddendum": "docs/agent-protocol.md" }
```

Ein explizites `protocolAddendum` hat Vorrang vor dem Branding. Fehlt diese
konfigurierte Datei, wird kein anderer Zusatz geladen. Ohne expliziten Pfad
wird aus Kompatibilitätsgründen zuerst `brand.protocolAddendum` (öffentlich
`ardai.protocol.md`) und danach die Liste `brand.legacyNames.protocolFiles` durchsucht.
Es wird genau eine Datei geladen. Pfade müssen innerhalb der Projektwurzel liegen.
Der neutrale Beispielzusatz liegt unter `test/fixtures/example-project/ardai.protocol.md`.

## Weitere Optionen

Die vollständigen Vorgabewerte stehen in [config.json](config.json).
Die Projektdatei enthält nur die gewünschten Abweichungen; eine bestehende Projektdatei
im Repo-Root enthält die bisherigen Projekteinstellungen.

| Option | Bedeutung |
| --- | --- |
| `schemaVersion` | Aktuelle Version `2`; fehlt das Feld, gilt Version `1` |
| `language`, `ui.enabled`, `ui.port` | Sprache (`de`/`en`), automatische Web-Oberfläche, Port |
| `jiraBaseUrl`, `source` | Jira-URL, Quelltyp, Cloud-ID, Stop-Label und To-Do-Status |
| `source.projectKey`, `source.storyType`, `source.subtaskType` | Optional, nur für die Anforderungserfassung: Jira-Projekt, in dem Entwürfe als Story mit Subtasks angelegt werden (Vorgabe `Story` / `Sub-task`; ohne `projectKey` schlägt die Übergabe fehl) |
| `checkpointMinutes` | Default `10`: ardai sichert den Stand laufender Aufgaben alle n Minuten unter `refs/ardai/wip/<Aufgabe>` (temporärer Index, Branch und Index des Agenten bleiben unberührt) und pusht den Ref; `0` schaltet das ab |
| `pushCheckpoints` | `true` | Sicherungs-Ref `refs/ardai/wip/<Aufgabe>` nach jedem Checkpoint zum Remote pushen; `false` hält Checkpoints nur lokal (weniger Upload). |
| `pushSteps` | `true` | `step DONE` pusht den Task-Branch nach jedem Teilziel; `false` committet nur lokal. Der Branch wird bei Stopp/Outage gepusht, der gemergte Integration-Branch nach Abschluss der Aufgabe. |
| `ollama` | Optional, Default an: `enabled`, `url` (`http://localhost:11434`), `model`, `timeoutSeconds`. Formuliert den Review-Kommentar im Ticket lokal um; bei Fehler, Timeout oder fehlenden Branch-/Testangaben gilt immer der Vorlagentext `jira.comment.*` |
| `remote`, `baseBranch`, `integrationBranch` | Git-Remote und Zielbranches |
| `tickSeconds`, `reimportMinutes` | Scheduler-Intervall und erneuter Aufgabenimport |
| `autoStartRunner` | Boolean, Default `false`: `retry`/`answer` starten ohne laufenden Runner nur bei `true` einen Hintergrund-Runner für den gesamten State. `--start` erlaubt den Start pro Aufruf. `run`/`work` sind selbst ausdrückliche Startbefehle |
| `maxRunMinutes`, `maxAttempts`, `fallbackBackoffMinutes` | Laufzeitlimit, Versuche und Rückfallpause |
| `budget` | Token-Budget je Aufgabe (`enabled`, `window`, `minSamples`, `limits`, `estimateFactor`, `hardFactor`, `graceFactor`, `rebaseFactor`, `reviewerModel`): Schätzung = gleitender Durchschnitt der letzten fertigen Aufgaben gleicher Größe × `estimateFactor` (1,5), harte Grenze bei `hardFactor` (200 % der Schätzung), danach Prüfung; nur bei eindeutigem Abschlusssignal gilt bis `graceFactor` (250 %), entschieden vom jeweils anderen Agenten (Codex↔Claude), sonst entscheidet ein Mensch |
| `quotaThresholdPercent` | Grenze für die Kontingent-Sperre |
| `phaseTests.skipEpics`, `phaseTestComposeProject` | Phasentest-Ausnahmen und Compose-Projektname |
| `codeGraph.python` | Python-Executable für das optionale Graph-MCP |
| `agents.<name>` | CLI, Argumente, Aktivierung, Domänenpräferenz und Modelle nach Aufgabengröße |
| `agents.<name>.preferredDomains` | Pfadpräfixe für Scheduler und Import-Prompt; Default `[]` (keine Präferenz), deaktivierte Agenten werden im Import nicht empfohlen |
| `exampleDomains` | Pfadbeispiele im Import-Prompt; Default `["src/component/"]`, `[]` lässt Beispiele weg |
| `keyPattern` | Regex-Quelltext ohne Trennzeichen; Default `[A-Z][A-Z0-9]+-\d+`. CLI/Web prüfen den ganzen Schlüssel, Jira-Links erkennen auch das Präfix einer Phasentest-ID |

Ticket-Eingaben werden wie bisher in Großbuchstaben normalisiert; bereits
bekannte lokale IDs behalten ihre Schreibweise. In JSON muss
der Regex-Backslash verdoppelt werden, etwa `"keyPattern": "CASE-\\d+"`.
Ungültige oder leere Muster werden beim Laden abgelehnt. Dateibasierte Aufgaben
(`--file`) können weiterhin eigene IDs verwenden und umgehen die Jira-Key-Prüfung.
Bekannte lokale IDs im State werden auch bei `work <ID...>` akzeptiert und
ohne Jira-Import aufgelöst (auch zusammen mit Jira-Keys).

Für Korrekturen an vorhandenen Aufgaben dient `patch`; Details und Ablauf:
[Aufgaben im Betrieb korrigieren](README.de.md#aufgaben-im-betrieb-korrigieren).
Nachträge speichern `parentTicket` als Ursprungs-ID. `followUpSequence` an der
Ursprungsaufgabe hält die höchste vergebene Nachtragsnummer fest; alte States
ohne dieses Feld werden anhand vorhandener IDs weitergezählt.

Die öffentliche Default-Config enthält leere `jiraBaseUrl`-/`source.cloudId`-Werte,
neutrale Pfadbeispiele, keine projektspezifischen Ticket-Schlüssel und keine
Agentenpräferenzen. Jira-Adressen, Cloud-IDs und Projekt-/Firmennamen gehören
ausschließlich in die jeweilige `ardai.config.json`.

## Schema und bestehender State

Config-Dateien und `state.json` verwenden aktuell `schemaVersion: 2`.
Ohne Feld und mit expliziter Version `1` werden sie rückwärtskompatibel gelesen.
Die Migration auf Version `2` ergänzt die Schema-Version und erhält vorhandene
Aufgaben, Historien, Agentenzustände, Fragen und zusätzliche Felder.

Lesen verändert keine Datei. Beim nächsten Speichern schreibt ardai die
aktuelle Version atomar. Vor der ersten State-Migration entsteht eine
bytegenaue Kopie `state.json.bak` neben `state.json`. Eine vorhandene Kopie wird
auch nach Wiederherstellung eines alten States nicht überschrieben. Neue und
bereits aktuelle States benötigen kein Migrationsbackup. Die Projekt-Config
wird beim Laden nur im Speicher migriert; die Config-Speicherfunktion schreibt
Version `2`, wenn eine Config gespeichert wird.

Eine neuere unbekannte Version oder eine ungültige Versionsangabe wird beim
Lesen **und vor dem Überschreiben einer vorhandenen Datei** abgelehnt.
Dann eine passende neuere ardai-Version verwenden; das Feld nicht einfach
herabsetzen. Syntaktisch beschädigtes JSON wird ebenfalls nicht überschrieben.

Ein bestehendes Projekt verwendet weiterhin `.orchestrator/state.json` und
`testing/results/` sowie `../project-worktrees`. Ein bestehender State kann
an seinem bisherigen Ort bleiben. Vor einer manuellen Wiederherstellung aus
`state.json.bak` zuerst den laufenden Orchestrator beenden.

## Prüfen

```powershell
node --test test
```

Die Tests verwenden isolierte Projekte, einschließlich CLI-Aufrufen aus
Unterverzeichnissen und eines lokalen Git-Repositories für die Hook-Installation.

## Tool-Branding vor der Projektsuche

`ARDAI_BRAND_FILE` benennt eine JSON-Datei im Format von `brand.json`. Relative Pfade beziehen sich auf das Aufrufverzeichnis. Diese Werte überschreiben die eingebauten Marken-Defaults vor der Suche. Je Verzeichnis wird zuerst `ardai.config.json`, dann `brand.configFile` und danach jeder Name aus `brand.legacyNames.configFiles` geprüft. Erst danach können Projektwerte unter `brand.legacyNames` und `brand.aliases` geladen werden; für die erste Suche müssen alte Dateinamen deshalb in der Tool-Datei stehen. Listen sind standardmäßig leer und werden vollständig ersetzt. Projekt-Config und `ORCHESTRATOR_CONFIG` haben danach Vorrang.
