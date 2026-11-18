# Verteiltes ardai: Protokoll und Zustandsmodell v1

Stand: 15.11.2026. Normativer Vertrag für M1 des
[Umsetzungsplans](../../DISTRIBUTED_ARDAI_PLAN.md). Der tatsächliche Stand der
optionalen MQTT-Laufzeit steht im [Umsetzungsstand](IMPLEMENTATION.md).
Die bisherige HTTP-Zentralansicht und `ardai.instances.json` bleiben bis zur
ausdrücklichen späteren Migration bestehender Instanzen unverändert.

## 1. Identitäten und Zuständigkeiten

Alle neuen IDs sind einmal erzeugte UUIDs, unabhängig von Namen, IP, Pfaden und
Jira-Schlüsseln. Eine lokale Datenbank erzwingt ihre jeweiligen Unique-Keys.

| Feld | Bedeutung / Lebensdauer |
|---|---|
| `installationId` | Identität der Zentrale, außerhalb der Projektklone gespeichert |
| `workerId` | Identität der Worker-Installation; bleibt bei IP-Wechsel und Neustart |
| `registrationId` | Kopplung eines Workers an diese Zentrale; Entfernen widerruft sie endgültig |
| `projectId` | Projektidentität; gleicher Name oder gleiches Remote führt nicht zum Zusammenführen |
| `taskId` | Auftrag im Projekt; bleibt bei Übergaben erhalten |
| `submissionId` | Idempotenzschlüssel der Einreichung; Retry verwendet denselben Wert |
| `executionId` | Ein Übernahmeversuch; neue Übernahme erhält immer eine neue ID |
| `messageId` | Einzelne Nachricht; unverändert bei erneuter Zustellung |
| `commandId` | Idempotenzschlüssel einer fachlichen Aktion einschließlich ihrer Retries |
| `sessionId` | Einzelne MQTT-Verbindung; verhindert Verarbeitung alter Last Wills |

Jira-Bezug ist `source: {provider, siteId, issueId, issueKey}`. `issueId` ist die
stabile Anbieter-ID, `issueKey` die Anzeige. Eine lokale Eindeutigkeitsprüfung
über `(projectId, provider, siteId, issueId)` verhindert doppelte aktive Aufträge
derselben bekannten Quelle. Unabhängige Standalone-Instanzen können dennoch
gleichzeitig starten. Es gibt keine globale Einmaligkeitsgarantie und keine
neuen Jira-Felder. Bestehende Instanz-/Task-IDs benötigen in M8 eine explizite,
dauerhafte Zuordnung; sie werden nicht nach Namen erraten.

Projektdefinition: `{projectId, authority, revision, definition}` mit
`authority = {kind: central|local, id}`. Änderungen nennen `expectedRevision`;
nur die zuständige Stelle erhöht `revision`. Abweichende Basisversionen erzeugen
`revision_conflict`. Definitionen enthalten gemeinsame Einstellungen wie Remote,
Integration-Branch, Jira-Bezug und Agentenregeln. Worker-Bindings enthalten lokale
Pfade und Secret-Verweise und werden nicht als Projektdefinition verteilt.
Ein Wechsel von lokal zu zentral ist eine bestätigte Übernahme mit expliziter
Versionsbasis, keine automatische Zusammenführung. Der Worker speichert die
angenommene Definition dauerhaft; laufende Prozesse behalten ihren geladenen
Stand. Wiederaufnahme/Reload darf die aktuelle lokale Definition laden. Keine
dauerhafte Konfigurationskopie oder Versionsbindung pro Aufgabe.

## 2. Nachrichtenhülle und Versionierung

Jede Nachricht ist ein UTF-8-JSON-Objekt mit folgenden Pflichtfeldern:

```json
{
  "protocolVersion": 1,
  "type": "execution.status",
  "messageId": "00000000-0000-4000-8000-000000000001",
  "sender": {"kind": "worker", "id": "00000000-0000-4000-8000-000000000002"},
  "recipient": {"kind": "central", "id": "00000000-0000-4000-8000-000000000003"},
  "projectId": "00000000-0000-4000-8000-000000000004",
  "taskId": "00000000-0000-4000-8000-000000000005",
  "executionId": "00000000-0000-4000-8000-000000000006",
  "registrationId": "00000000-0000-4000-8000-000000000007",
  "sentAt": "2026-11-15T18:00:00Z",
  "revision": 7,
  "payload": {"state": "running", "details": {}}
}
```

`projectId`, `taskId`, `executionId`, `registrationId`, `sessionId`, `commandId`
und `correlationId` sind je nach Nachricht zusätzliche Hüllenfelder.
`correlationId` verweist auf die auslösende `messageId`. IDs in Topic und Hülle
müssen übereinstimmen. `revision` ist eine positive sichere Ganzzahl innerhalb
des jeweiligen unten genannten Aggregats, **kein globaler Zähler**. `sentAt`
dient der Anzeige, niemals der Konfliktentscheidung. Transport-Retries ändern
weder ID noch Inhalt. Gleiche ID mit anderem Inhalt wird als Protokollkonflikt
abgelehnt, nicht als neues Ereignis ausgeführt.

Unbekannte optionale Felder werden ignoriert. Unbekannte Typen, ungültige
Pflichtfelder und unbekannte Hauptversionen werden ohne Zustandsänderung
abgelehnt. Fehlerantworten nennen Code und referenzierte Nachricht, enthalten
keine Secrets. Nachrichtenversion und Projektkonfigurationsversion sind getrennt.
Maximale kodierte Nachrichtengröße: 256 KiB; größere Handoffs werden verdichtet
und als `truncated: true` gekennzeichnet, Code bleibt in Git. Normale Aufgaben-/Handoff-Nachrichten werden nicht fragmentiert. Für den
kontrollierten Dispatcher-Wechsel gibt es ausdrücklich hashgeprüfte, begrenzte
Snapshotteile; eine unvollständige Menge aktiviert keine Queue. Ungültige/zu große Nachrichten führen nicht zu endlosen Retries.

| Typ | Absender → Empfänger | Pflichtinhalt in `payload`; Zählerbereich |
|---|---|---|
| `registration.request` | Worker → Zentrale | `workerId, pairingRequestId, capabilities`; Kopplungsversuch |
| `registration.result` | Zentrale → Worker | `pairingRequestId, registrationId, outcome`; Registrierung |
| `registration.revoke` | Zentrale → Worker | `registrationId, reason`; Registrierung |
| `project.definition` | zuständige Stelle → Worker/Zentrale | Projektdefinition aus §1; Projekt |
| `project.result` | Worker → Zentrale | `projectId, appliedRevision, outcome`; lokales Binding |
| `project.dispatcher` | Zentrale → betroffene Worker | `dispatcherId, dispatcherRegistrationId, epoch, revision, members, securityVersion: 2, transfer?`; Projekt-Dispatcher |
| `worker.presence` | Worker → Zentrale/Dispatcher | `sessionId, state: online\|offline`; Verbindung |
| `worker.availability` | Worker → Dispatcher/Zentrale | `availabilityId, freeSlots, projects, agents, paused, validUntil`; Worker |
| `task.submit` | Zentrale/Worker → Dispatcher | `submissionId, source, input, target, agentPreference, dependencies, queueClass`; Aufgabe |
| `task.queued` | Dispatcher → Einreicher/Zentrale | `submissionId, queueSequence, taskRevision`; Aufgabe |
| `task.offer` | Dispatcher → ein Worker | `offerId, availabilityId, validUntil, taskRevision, input, target, agentPreference, resume`; Aufgabe |
| `task.accept` | Worker → Dispatcher | `offerId, availabilityId, executionId, checks, localState: prepared`; Ausführung |
| `task.commit` | Dispatcher → Worker/Zentrale | `offerId, ownerWorkerId, executionId, taskRevision`; Aufgabe |
| `task.result` | Dispatcher/Worker → Gegenstelle | `outcome, code, taskRevision`; referenzierter Befehl |
| `execution.status` | Worker → Zentrale/Dispatcher | `state, details`; Ausführung |
| `handoff.snapshot` | Quellworker → Zentrale | `content, publishedCommit, branch, unpublishedChanges, completeness, truncated`; Ausführung |
| `handoff.release` | Quellworker → Dispatcher/Zentrale | `publishedCommit, branch, pushConfirmed, destination, paused`; Aufgabe |
| `worker.pause` | Zentrale/lokale Bedienung → Worker | `desired: active\|paused, force`; Worker-Steuerung |
| `worker.pause.result` | Worker → Zentrale | `desired, effective, readyToStop, pendingTransfers`; Worker-Steuerung |
| `task.pause` | Zentrale → Dispatcher/Worker | `desired: paused\|active`; Aufgabe |
| `task.reassign` | Zentrale → Dispatcher | `expectedTaskRevision, previousExecutionId, target, manualBindingChange, checks`; Aufgabe |
| `execution.stop` | Zentrale/lokale Bedienung → Worker | `reason, preserveHandoff`; Ausführung |
| `execution.stop.result` | Worker → Auftraggeber | `state, completeness, pendingTransfers`; Ausführung |
| `sync.request` | Worker/Dispatcher/Zentrale → Gegenstelle | `knownRevisions, executionIds, sessionId`; Synchronisationsanfrage |
| `sync.snapshot` | jeweiliger Eigentümer → Gegenstelle | `scope, records, cursor, complete`; jeweilige Aggregate |
| `ack` | Empfänger → Absender | `messageId, outcome: applied\|duplicate\|rejected, code`; referenzierte Nachricht |

`task.*`, `execution.*` und `handoff.*` tragen `projectId` und `taskId`;
ausführungsbezogene Nachrichten zusätzlich `executionId`. Alle gekoppelten
Worker-Nachrichten tragen `registrationId`; verbindungsbezogene `sessionId`.
Steueraktionen tragen `commandId`. Antworten tragen `correlationId`.
`target` ist `{kind: pool}` oder `{kind: worker, workerId}`. `resume` ist `null`
oder `{branch, commit, handoffAvailable, possibleLocalLoss}`. `agentPreference`
wird unverändert weitergegeben; ausschließlich der Worker entscheidet über den
Agenten. `checks` nennt Jira-/Git-Prüfzeitpunkt und Ergebnis, nicht Zugangsdaten.
`queueClass` ist `normal` oder nach gesicherter Freigabe `handoff`.
`outcome` und Fehlercodes unterscheiden `accepted`, `pending`, `rejected`,
`stale`, `revision_conflict`, `needs_reconciliation`, `paused`, `no_capacity`,
`provider_unavailable`, `ownership_conflict`, `push_failed`, `unsupported_version`.
Eine negative Antwort ist keine Freigabe eines bereits bestätigten Auftrags.
`task.reassign` und `project.dispatcher` benötigen `commandId` und werden nur
von der Zentrale autorisiert. Aktivierung einer neuen Dispatcher-Epoche benötigt
bestätigte Speicherung der vorbereiteten Queue sowie den abgeschlossenen
ACL-/Session-Wechsel. Der allgemeine `ack` quittiert keine andere `ack`-Nachricht;
es gibt keine Quittierungsschleife. Fachliche Antworten wie `task.commit`
ersetzen für den zugehörigen Schritt den allgemeinen Ack.

Ergänzende implementierte Steuer-/Abgleichnachrichten:

| Typ | Bedeutung |
|---|---|
| `dependency.status` | Verifizierter Abschlussbeleg zwischen lokalem Eingang und Pool; kein Jira-Done-Ersatz |
| `handoff.adopt` | Gesichert veröffentlichte lokale Arbeit ausdrücklich in die Projektqueue übernehmen |
| `task.handoff` / `execution.handoff` | Geplante Einzelübergabe; Ziel und weitere Pause bleiben am Dispatcher bis zur Freigabe gespeichert |
| `conflict.notice` / `conflict.clear` | Beleg-Fingerprint melden beziehungsweise nach erfolgreicher Prüfung auflösen; UI-Schließen sendet keine Aktion |
| `budget.request` / `budget.result` | Idempotente gemeinsame Budgetfreigabe beziehungsweise Wartezeit |
| `dispatcher.barrier` / `.result` | Alle Projekt-Worker bestätigen die Sperre neuer Pool-Starts |
| `dispatcher.freeze` / `.freeze.chunk` | Alte Queue dauerhaft einfrieren und vollständig hashgeprüft übertragen |
| `dispatcher.install.chunk` / `.install.result` | Snapshot am Ziel dauerhaft installieren; noch keine Verteilung |
| `project.dispatcher` / `dispatcher.route.result` | Neue Epoche erst nach Rollen-/Sessionwechsel bestätigen |
| `dispatcher.activate` / `.result` | Neue Queue nach Bestätigung aller Routingänderungen freigeben |
| `dispatcher.abort` | Nur vor dem ACL-Wechsel abbrechen; danach sicher anhalten und denselben Vorgang fortsetzen |

Ein Dispatcher-Wechsel setzt in v1 erreichbare Projekt-Worker und ausschließlich
wartende oder abgeschlossene Queue-Aufträge voraus. Unklare oder noch laufende
Arbeit wird vorher mit dem normalen Handoff-Verfahren abgeglichen; ein nicht
mehr erreichbarer Dispatcher wird nicht aus einer unvollständigen Zentralansicht
rekonstruiert. Snapshotteile enthalten maximal 80000 Base64-Zeichen, höchstens
4096 Teile pro Wechsel. Vollständigkeit und Hash werden vor Aktivierung geprüft.
Bei Neustart werden die gespeicherten Phasen idempotent fortgesetzt. Während
des Rollenwechsels werden nur MQTT-Sessions bereinigt, keine Anwendungen oder
Agenten anderer Projekte neu gestartet.

## 3. MQTT-Topics und Zugriffsgrenzen

Basis: `ardai/v1/<installationId>`. Identitäten in Topic-Segmenten werden nur als
UUID zugelassen; keine vom Anwender eingegebenen Pfade oder MQTT-Wildcards.

| Relatives Topic | Publizieren | Abonnieren |
|---|---|---|
| `central/inbox/<workerId>` | genau dieser gekoppelte Worker | Zentrale |
| `workers/<workerId>/inbox` | ausschließlich Zentrale | genau dieser Worker |
| `projects/<projectId>/workers/<workerId>/from/<dispatcherId>` | genau dieser Projekt-Dispatcher | genau dieser Projekt-Worker |
| `workers/<workerId>/presence` | dieser Worker einschließlich seines Wills | Zentrale, berechtigte Dispatcher |
| `workers/<workerId>/availability` | dieser Worker | Zentrale, Dispatcher seiner Projekte |
| `projects/<projectId>/dispatch/<dispatcherId>/inbox/<workerId>` | dieser projektberechtigte Worker | aktueller Dispatcher |
| `projects/<projectId>/dispatch/<dispatcherId>/central` | Zentrale | aktueller Dispatcher |
| `projects/<projectId>/state` | aktueller Dispatcher | Zentrale |
| `handoffs/<projectId>/<taskId>/<workerId>` | genau dieser Quellworker | ausschließlich Zentrale |

`projects/.../state` enthält Queue-/Eigentumsmetadaten, keinen Handoff-Inhalt,
keine Antworten, Logs oder Secrets. Die Zentrale leitet den benötigten Handoff
erst nach bestätigter neuer Zuständigkeit gezielt über dessen Worker-Inbox weiter.
Geplante Übergaben laden Code und Handoff primär aus dem benannten Git-Commit.

ACLs werden aus Registrierung, Projektberechtigung und Dispatcher-Zuordnung
erzeugt: standardmäßig alles verbieten, keine Worker-weiten `#`-Freigaben.
Projektrollen sind nach Projekt und Epoche getrennt. Peer-Kommandos binden
Projekt, Ziel und Dispatcher im Topic; ein Recht aus einem anderen Projekt
autorisiert keine gefälschten Nutzdaten. Die generische Worker-Inbox bleibt
ausschließlich der Zentrale vorbehalten.
Anwendungsvalidierung prüft zusätzlich Typ, Sender, Empfänger und Zuständigkeit;
ein Dispatcher darf dadurch keine Pause, Registrierung oder fremde Ausführung
fälschen. Handoff-Quellen lesen ihre lokale Datei, nicht fremde Broker-Topics.
Zentrale besitzt Verwaltungsrechte. Entzug einer Projektberechtigung entfernt
auch die zugehörigen ACLs und gespeicherten Broker-Zustellungen.

MQTT 5, TLS, QoS 1. Port standardmäßig 4713; 1883/8883 werden nicht geöffnet.
Stabile Client-ID aus `registrationId`, Session Expiry sieben Tage. Fachliche
Nachrichten sind **nicht retained**; nur Presence und Availability sind retained.
Availability läuft nach 30 Sekunden ab und wird während aktiver Verbindung
spätestens alle zehn Sekunden erneuert. Angebote laufen nach 30 Sekunden ab.
Fachliche Aufträge laufen nicht durch MQTT Message Expiry ab; ihre Quelle behält
sie bis zur fachlichen Quittierung dauerhaft. Sessionverlust nach sieben Tagen
wird über Snapshots und Outbox ausgeglichen, nicht als Auftragsverlust behandelt.

Online-Presence nennt die neue `sessionId`; das vor Verbindungsaufbau vorbereitete
Last Will nennt dieselbe ID und `offline`. Nur ein Will zur aktuell bestätigten
Session eröffnet einen Ausfallfall. Doppelte Wills verlängern die Frist nicht.
Zentrale speichert `offlineObservedAt` und eine Frist von 15 Minuten dauerhaft.
Nach Zentralen-Ausfall ist ein erstmals beobachtetes Will konservativ der
Fristbeginn. Retained Presence allein autorisiert keine Neuübernahme.

Kopplung beginnt außerhalb der normalen Worker-ACL mit einem einmaligen,
kurzlebigen Einrichtungstoken über einen authentifizierten TLS-Einrichtungsweg.
MQTT-`registration.request` bestätigt anschließend diese vorbereitete Kopplung.
Einladung, HTTPS-Antwort und Worker-Anmeldung nennen die Fähigkeiten
`mqtt-v1`, `project-commands-v2`, `dispatcher-transfer-v1`, `shared-budget-v1`.
Eine neue Kopplung setzt die aktuelle Protokollfassung auf beiden Seiten voraus;
alte Entwicklungsrollen werden nicht unbemerkt weiterverwendet.
Keine offenen anonymen Registrierungstopics. Individuelle Broker-Zugangsdaten
und private Schlüssel werden nur über den Einrichtungsweg übertragen und lokal
außerhalb der Klone gespeichert; weder Nachrichtenbeispiele noch Browserlisten
oder Git enthalten sie. Widerruf sperrt Zugang und Session; erneute Kopplung
erzeugt neue `registrationId`. Discovery auf 4711 ist davon unabhängig und
beginnt ausschließlich durch „Worker suchen“, niemals durch MQTT-Reconnect.

## 4. Queue ohne laufende Zentralanwendung

**Architekturentscheidung M1:** Pro Projekt gibt es genau einen dauerhaft
zugeordneten **Queue-Dispatcher auf einem gekoppelten Worker**. Er ist ein
Teil des späteren Worker-Prozesses, kein weiterer Dienst oder verteiltes
Sperrsystem. Die Zentrale bestimmt Verteilungsregeln, Projektberechtigungen,
feste Zielbindungen und Dispatcher-Zuordnung. Der Dispatcher führt diese
Entscheidung anhand aktueller Kapazitäten aus. Seine Queue ist keine lokale
Reservierungswarteschlange für dessen Agenten. Ein Worker kann Dispatcher sein,
ohne selbst eine Aufgabe dieses Projekts auszuführen.

Begründung: Ein Broadcast oder eine MQTT-Zustellbestätigung ist keine geeignete,
dauerhafte Auswahl genau eines freien Agenten. Der Dispatcher serialisiert
Übernahmen mit lokalen Transaktionen und funktioniert auch bei gestoppter
Zentralanwendung. MQTT transportiert Angebote, ersetzt aber nicht die Queue.
Es gibt keine automatische Dispatcher-Wahl unter den Workern. Fällt der
Dispatcher aus, warten neue Pool-Übernahmen dieses Projekts; laufende und direkt
lokale Aufgaben bleiben möglich. Die Zentrale darf nach geprüftem Abgleich eine
neue Dispatcher-Epoche einsetzen. Eine unklare alte Zuständigkeit bleibt
angehalten. Broker-ACL-Wechsel, Entzug alter Sessions und Bereinigung alter
Zustellungen gehen der Aktivierung der neuen Epoche voraus. Während der
Umschaltung gibt es keine neuen Pool-Starts.

Dispatcher-Zuordnung `{projectId, dispatcherId, epoch}` wird dauerhaft auf
Zentrale und betroffenen Workern gespeichert. Jede verteilte Task-Nachricht
trägt `dispatcherEpoch`; alte Epochen dürfen weder Angebote noch Bestätigungen
auslösen. Queue-Revision und aktuelle Zuständigkeit stammen ausschließlich vom
Dispatcher; direkt lokale Ausführungsstände ausschließlich vom Quellworker.
Die Zentrale ist eine Projektion dieser Zustände, kein konkurrierender Writer.
Aufträge sind erst nach `task.queued` bereitgestellt; ohne erreichbaren
Dispatcher bleibt eine zentrale Einreichung in der dauerhaften Zentral-Outbox.

Dispatcher ordnet `queueSequence` monoton pro Projekt bei erster Annahme zu.
Normale Aufgaben sind FIFO; nicht ausführbare Abhängigkeiten blockieren nur die
betreffenden Aufgaben. Freigegebene Handoffs sind vor normalen Aufgaben und
untereinander FIFO. Es gibt keine projektübergreifende Totalordnung unabhängiger
Einreichungen. Worker teilen ihre freien Agentenplätze projektübergreifend;
konkurrierende Angebote mehrerer Dispatcher werden lokal atomar gegen dasselbe
Kapazitätskonto geprüft. Nur sofort geeignete freie Plätze erlauben `accept`.
`availabilityId` ist ein kurzlebiger Hinweis, kein reservierter Platz. Ein
Angebot reserviert keine Aufgabe beim Worker. Pro Aufgabe ist beim Dispatcher
höchstens ein Angebot offen; abgelehnte/abgelaufene Angebote gehen mit derselben
Queue-Position zurück. Feste Zielbindung wird dabei niemals geändert.
`freeSlots` zählt global sofort freie Plätze, `agents` beschreibt ihre lokale
Eignung; ein pausierter Worker meldet null. Dispatcher dürfen diese Angaben
nicht projektweise addieren. Bereits `prepared` belegte Plätze zählen nicht frei.

## 5. Dauerhafte Übernahme und Zustände

Aufgabe (Dispatcher): `queued → offered → assigned → active → completed`.
Seitenausgänge: `reconciliation_required`, `paused`, `handoff_pending`.
`offered → queued` nur vor bestätigter Übernahme. Nach `assigned` ist ein
Timeout **kein** Grund zum erneuten Anbieten. Erst geprüfte Freigabe/Neuzuweisung
erzeugt eine neue Ausführung. Startfehler werden als `start_failed` an der
zugewiesenen Ausführung gespeichert; unklarer Ausgang bleibt abzugleichen.

Ausführung (Worker): `prepared → accepted → starting → running → stopping →
stopped`, alternativ `starting → start_failed` oder `running → completed`.
`reconciliation_required` blockiert alle Agentenstarts nach Unterbrechung.
`prepared` ist ein dauerhaft gespeicherter Übernahmewunsch samt lokalem
Kapazitätsplatz, kein gestarteter Agent. Ein bestätigter Abschluss darf niemals
durch einen verspäteten Status auf `running` zurückfallen.

Übernahme einer zentralen Aufgabe:

1. Dispatcher bietet nur einer berechtigten Gegenstelle die älteste geeignete
   Aufgabe an. Worker prüft Projekt, Pause, Agenteneignung, Abhängigkeiten und
   aktuell freie Kapazität über alle Projekte.
2. Worker prüft unmittelbar vor Start Jira und notwendigen Git-Stand. Fremdes
   `In Progress`, unbekannter Branch oder unklarer Merge erzeugen Abgleichbedarf.
   Eigene unterbrochene Arbeit wird anhand ihrer Identität gesondert behandelt.
   Keine Anbietererreichbarkeit: kein Start; begrenzte Wiederholung mit Backoff.
3. Worker speichert Auftrag, neue `executionId`, Prüfbelege, Kapazitätsbelegung
   und `task.accept` in **einer lokalen Transaktion**, dann sendet seine Outbox.
4. Dispatcher speichert `assigned`, Eigentümer, Ausführungskennung und
   `task.commit` in **einer lokalen Transaktion**. Die Aufgabe ist jetzt nicht
   mehr wartend. Doppelte Accepts liefern denselben Commit.
5. Worker speichert Commit und Zustand `accepted`, prüft erneut Pause und die
   Aktualität der Jira-/Git-Belege (bei Wartezeit erneut prüfen), speichert
   `starting` und startet den Agenten einmal. Prozessidentität wird lokal erfasst.
   Crash zwischen Start und Prozessbestätigung erfordert Prozess-/Git-/Jira-
   Abgleich, niemals blindes Wiederholen des Starts.

Geht `accept` verloren, sendet die Outbox denselben Versuch. Geht `commit`
verloren, fragt der Worker denselben Versuch ab; er startet bis dahin nicht.
Läuft das Angebot ab, bevor der Dispatcher den Accept verarbeitet, lehnt dieser
den Versuch ab; erst dessen bestätigte Ablehnung gibt den lokalen Platz frei.
Ist der Commit bereits gespeichert, bleibt er trotz Angebotsablauf gültig.
Unklarer Zustand wird weder lokal vergessen noch erneut verteilt. Geht eine
Quittierung nach Agentenstart verloren, führt Wiederholung zum aktuellen Stand,
nicht zu einem zweiten Agenten. Ein dauerhaft blockierter vorbereiteter Platz
wird über Abgleich aufgelöst, nicht per lokaler Timeout-Freigabe.

Direkte lokale Arbeit wird im Worker transaktional unter `submissionId` angelegt,
durchläuft dieselben Pause-/Kapazitäts-/Startprüfungen und erhält eine eigene
`executionId`; sie benötigt keinen Dispatcher-Commit. `origin: local` bleibt
erhalten. Gekoppelt werden Status und aktuelle Zuständigkeit über die Outbox
gemeldet; sie durchläuft keine zentrale Ausführungsqueue. Erkennt der Dispatcher
für denselben Quellbezug einen wartenden zentralen Auftrag, hält er ihn zum
Abgleich an. Er überschreibt niemals die lokale Ausführung. Frische lokale Arbeit
bleibt auch ohne Broker möglich; alte verteilte Aufträge behalten ihre Abgleichpflicht.

## 6. Speichern, Duplikate und Wiederabgleich

Jeder Empfänger prüft authentifizierten Sender und aktuelle Zuständigkeit **vor**
einer Mutation. Prüfung und Inbox-Eintrag erfolgen zusammen mit Zustandsänderung
und Antwort-Outbox in einer lokalen Transaktion. MQTT-PUBACK ersetzt diese
Transaktion oder die fachliche Übernahmebestätigung nicht. Implementierung in
M2–M5 benötigt einen transaktionalen lokalen Speicher; lose JSON-Dateien mit
getrennten Schreibvorgängen erfüllen diesen Vertrag nicht.

| Daten | Eigentümer / Aufbewahrung |
|---|---|
| Registrierung, Projekt, Dispatcher-Epoche, Pause | zuständige Installation; dauerhaft |
| Queue und aktuelle Aufgabenzuständigkeit | Dispatcher; bis ausdrücklichem Archivieren |
| lokaler Auftrag, Prozess-/Ausführungsstand | Worker; dauerhaft bis geklärtem Abschluss/Archivieren |
| Outbox | Absender; bis fachlichem Ack, durch neueren bestätigten Snapshot ersetzbar |
| Inbox-Deduplizierung | Empfänger; IDs/Hash/Ergebnis bis Abgleich; kein Statusverlauf |
| Revisions-Hochwasserstände, Abschluss-/Befehls-Tombstones | zuständiger Speicher; bleiben nach Archivierung erhalten |
| aktuellster Handoff | Quelle lokal und Zentrale dauerhaft; Regeln unten |
| aktueller UI-Status | Zentrale/Worker; ersetzbare Projektion, keine Ereignishistorie |

Inbox-Inhalte dürfen nach bestätigtem Snapshot auf Hochwasserstände und kompakte
Idempotenz-Tombstones reduziert werden. Nicht bestätigte Kommandos werden nie
weggeräumt. Ein Snapshot-Ack muss den vollständigen Umfang und Cursor bestätigen;
Teilseiten berechtigen nicht zum Löschen. Es gibt keinen vollständigen dauerhaften
Statusverlauf. Alte Ausführungen benötigen mindestens ID, endgültigen Zustand
und Zuständigkeitswechsel als Duplikat-/Wiederanlaufschutz.

Reihenfolge der Entscheidung: Berechtigung → Projekt/Dispatcher-Epoche → aktuelle
`executionId`/Eigentümer → Aggregat-Revision → zulässiger Zustandsübergang.
Alte Revision: `stale`, keine Mutation. Gleiche Revision und gleicher Inhalt:
`duplicate`. Gleiche Revision mit anderem Inhalt oder unzulässiger Übergang:
`revision_conflict`, Abgleich. Lücken sind nur bei vollständigen ersetzenden
Statussnapshots zulässig; Kommandos werden nicht übersprungen. Revisionen
verschiedener Worker oder Ausführungen sind nicht miteinander vergleichbar.
Eine neue `executionId` wird nur durch eine aktuelle Zuständigkeitsentscheidung
akzeptiert, niemals allein durch einen höheren Worker-Zähler.
Der Inhaltsvergleich einer Aggregat-Revision verwendet deren fachliche Nutzdaten
und Zuständigkeit, nicht Transportfelder wie `messageId` oder `sentAt`.

Nach Prozessneustart oder MQTT-Reconnect: alte verteilte Aufträge ohne Agentenstart
laden; Session anmelden; Registrierung, Projekt-/Dispatcher-Epoche, Pause,
Eigentümer und Ausführung abgleichen. Vollständige Snapshots tragen Scope,
Cursor und `complete`; fehlende Einträge einer Teilseite bedeuten keine Löschung.
Outbox danach idempotent abarbeiten. Jira/Git prüfen, bevor ein alter Auftrag
fortgesetzt wird. Bei Widerspruch bleibt er angehalten, lokale Änderungen bleiben
erhalten und werden nicht automatisch gepusht oder verworfen. Direkt lokale
Altaufträge benötigen Prozess-/Jira-/Git-Abgleich, aber keine zentrale Erlaubnis.

Nach aktuellem Last Will: 15 Minuten warten, Rückkehr zuerst abgleichen.
Danach darf ausschließlich die Zentrale die geprüfte Neuverteilung veranlassen;
bei gestoppter Zentralanwendung wartet dieser Vorgang. Dispatcher verteilt keine
ungeklärten aktiven Aufträge eigenständig neu. Automatisch nur ohne feste
Zielbindung; manuell früher mit denselben Prüfungen. Eine feste Bindung ändert
sich nur auf ausdrücklichen manuellen Auftrag. Neue Ausführung erhält neue ID.
Scheitert Jira-/Git-Prüfung, bleibt Neuverteilung ausstehend.

Abschlussbeleg: Aufgaben-Commit, Remote und projektspezifischen Integration-Branch
aktualisieren; veröffentlichter Aufgabenstand muss in dessen Historie enthalten
sein. Für Squash-/Rebase-Merges ist eine verifizierte Zuordnung des tatsächlich
integrierten Ergebnisses nötig (z. B. Anbieter-Mergebeleg mit Integrationscommit).
Ein Branch, der nur auf dem Integrationsbasis-Commit steht, ist ebenfalls kein
Abschlussbeleg. Ein erfolgreicher No-Code-Abschluss erhält einen eigenen leeren
Abschlusscommit und wird ausdrücklich integriert. Branchname, Push, Agentenerfolg
und Jira Done allein reichen nicht. Fehlt ein
zuverlässiger Beleg, `reconciliation_required`; niemals automatisch neu starten.

## 7. Handoff, Pause und Grenzen

Handoff-Snapshot bei Änderungen alle 60 Sekunden und sofort bei Pause/Übergabe;
ohne Änderungen keine Nachricht. Snapshot enthält letzten bestätigten
veröffentlichten Commit, Hinweise auf lokale Änderungen und
`completeness: complete|partial`. Kein Git-Push als Folge eines MQTT-Snapshots. Git-Sicherung
bei Änderungen standardmäßig alle 15 Minuten, sofort bei Übergabe und Abschluss.

`handoff.release` wird erst nach angehaltenem Agenten, konsolidiertem Handoff und
bestätigtem Push akzeptiert. Dispatcher prüft aktuellen Eigentümer und Ausführung.
Fehlgeschlagener Push lässt `handoff_pending` und lokalen Übergabewunsch bestehen.
Ziel startet mit Branch und exakter Commit-ID, holt Code und Handoff gemeinsam
aus Git und erhält relevante Antworten/Testergebnisse gezielt. Bei spontanem
Ausfall liefert die Zentrale ihren letzten Snapshot, mit Hinweis auf möglichen
Verlust ungepushter Änderungen. Kein fingierter abschließender Checkpoint.

Offene/pausierte Handoffs bleiben erhalten; nach belegtem Abschluss maximal
14 Tage. Erkennt der reguläre Jira-Änderungsabgleich Done, werden gespeicherte
Handoffs sofort entfernt, auch ohne belegten Merge. Diese Löschung erklärt die
Aufgabe nicht für abgeschlossen. Ein persistenter Löschmarker verhindert, dass
verspätete Snapshots gelöschte Daten wiederherstellen; eine explizite Wiederöffnung
benötigt einen neuen Handoff-Zyklus. Keine zusätzlichen Jira-Abfragen für Cleanup,
keine Entfernung bestehender Git-Historie.
Jeder Snapshot trägt zusätzlich `handoffCycle` (positive Ganzzahl).
Die Zentrale speichert den gelöschten Zyklus und akzeptiert einen neuen Zyklus
erst nach bestätigter Wiederöffnung durch den regulären Jira-Abgleich oder eine
ausdrückliche lokale Wiederöffnung bei Aufgaben ohne Jira. Ein Worker darf den
Löschmarker nicht durch bloßes Hochzählen umgehen.

Pause wird vor ihrer positiven Antwort dauerhaft gespeichert. Sie blockiert
neue Starts aus **allen** Eingängen, einschließlich bereits bestätigter Aufträge,
und bleibt über Neustarts bestehen. `readyToStop` erst, wenn laufende Arbeit und
ausstehende Sicherung geklärt sind. Aktivierung benötigt ausdrücklichen Befehl
und Worker-Bestätigung. `force` hält mit Handoff an; nicht reagierende Agenten
ergeben `partial`. Standalone bleibt lokal, gekoppelt wird nach erfolgreicher
Sicherung als Handoff priorisiert freigegeben, sofern die Zentrale nicht
ausdrücklich die Aufgabe pausiert hält. Bereits übernommene Aufgabe: Ziel muss
Pause vor Start bestätigen; nach Start ist ein eigener Stoppbefehl erforderlich.

UI liest lokale Projektionen. Konflikthinweise besitzen einen lokalen
Quittierungsschlüssel aus Projekt/Aufgabe/Konfliktart/Beleg-Fingerprint. Schließen
ändert keine Aufgabe; neue Belege erlauben einen neuen Hinweis. Quittierung bleibt
bis Konfliktauflösung oder expliziter lokaler UI-Datenbereinigung erhalten und
ist nicht global. Anbieterzugriffe werden nach Anbieter/Zugang gebündelt und mit
Retry-After/Backoff begrenzt; gemeinsame Zugänge benötigen in M7 ein gemeinsames
Budget, keine behaupteten pauschalen Free-Account-Limits.

Implementierte Budgetpolitik: zentrale, idempotente Freigaben je opakem
Anbieter-/Zugangsschlüssel; höchstens acht Einheiten je Freigabe, gebunden an
Registrierung und Ablauf. Bestätigte Erschöpfung wartet bis zum angegebenen
Zeitpunkt. Nach fünf Sekunden ohne Antwort oder bei Broker-Ausfall wird gemäß
Betreiberentscheidung lokal mit Backoff weitergearbeitet. Während Netztrennung
besteht keine strikt globale Limitgarantie. Secret-Werte verlassen den Worker
nicht; tatsächlich ausgeführte Aufrufe werden unabhängig von Reserven gezählt.

## 8. Abnahmebeispiele für den Vertrag

Die folgenden Abläufe sind Protokollbeispiele, keine bereits ausgeführten
Integrationstests. A/B sind Worker, D ist der Projekt-Dispatcher, C die Zentrale.
`e1/e2`, `m1` usw. stehen hier lesbar für vollständige UUIDs.

| Fall | Nachrichten und erwarteter dauerhafter Stand |
|---|---|
| Zentraler Pool | C→D `submit(s1,pool)`; D speichert Queue-Position 1 und antwortet `queued`; A meldet einen freien geeigneten Platz; D→A `offer`; A sichert `prepared(e1)` und sendet `accept`; D sichert `assigned(A,e1)` und sendet `commit`; A startet und meldet `running(e1)` |
| Feste Zuweisung | `submit(s2,worker=A)`; B meldet freie Plätze, erhält kein Angebot; A bleibt offline, Aufgabe bleibt wartend; nur manueller Bindungswechsel erlaubt B |
| Direkte gekoppelte Arbeit | A nimmt `s3` lokal an, prüft Jira/Git, sichert e3 und startet; Status geht an C und D, ohne `submit/offer/commit` für die lokale Ausführung |
| Standalone | Derselbe lokale Ablauf für s4 ohne MQTT; kein Broker und keine Zentralregistrierung erforderlich |
| Zentralanwendung gestoppt | s1 ist bereits bei D gespeichert; D erhält Kapazität von B und führt den Übernahmeablauf aus; Nachrichten an C bleiben ausstehend, der Agentenstart wartet nicht auf C |
| Broker ausgefallen | A arbeitet an e1 weiter und puffert Status/Handoff; keine Pool-Neuübernahme; frischer lokaler Auftrag s5 darf nach Jira-/Git-Prüfung starten |
| Accept verloren | A wiederholt `accept(m1,e1)` aus Outbox; D bindet einmal, antwortet mit demselben Commit; keine zweite Ausführung |
| Commit verloren | D bleibt `assigned(A,e1)`; A bleibt `prepared(e1)` und fragt ab; wiederholter Commit führt einmal zu `accepted`, nicht zu neuer Queue-Aufnahme |
| Start schlägt fehl | A meldet `start_failed(e1)`; D behält Auftrag und Zuständigkeit, prüft vor Freigabe; kein Verlust durch Entfernen aus wartender Queue |
| Angebotsablauf kreuzt Accept | Hat D noch nicht gebunden, lehnt D ab und A gibt nach bestätigtem Abgleich Platz frei; hat D bereits gebunden, gilt derselbe Commit trotz abgelaufenem Angebot |
| Zwei Projekte, ein Platz | D1 und D2 bieten A Arbeit; A speichert genau ein `prepared`; zweites Angebot erhält `no_capacity`, bleibt im Dispatcher-Pool ohne lokale Reservierungsqueue |
| Handoff-Vorrang | Normale Queue n1,n2; freigegebene Handoffs h1,h2; nächste geeignete Plätze bedienen h1,h2,n1,n2; ungeeignete oder abhängige Aufgaben werden übersprungen, laufende nicht unterbrochen |
| Veralteter Status | D hat e2/B; verspätetes `running(e1,A,revision=99)` wird trotz höherem Zähler abgewiesen; e2 bleibt unverändert |
| Rückkehr nach fünf Minuten | Aktuelles Will für A, dann neue Session nach fünf Minuten; C/D gleichen e1 ab und verteilen nicht allein wegen des alten Wills neu |
| Rückkehr nach Neuverteilung | Nach 15 Minuten prüft C Jira/Git; ohne feste Bindung bestätigt C Übergabe, D bindet B/e2; A lädt e1 ohne Start, erkennt fremde Zuständigkeit, erhält lokale Änderungen |
| Feste Bindung bei Ausfall | Auch nach 15 Minuten kein Wechsel zu B; manueller Auftrag muss Bindungsänderung und dieselben Prüfungen ausdrücklich enthalten |
| Dispatcher fällt aus | Neue Pool-Übernahmen warten; keine Worker-Selbstwahl; direkte lokale und laufende Arbeit bleibt möglich; Epochenwechsel nur kontrolliert durch C |
| Force mit Pushfehler | A stoppt soweit möglich, meldet partiellen Handoff; Push scheitert, `handoff_pending` bleibt; kein Angebot an B vor gesicherter Freigabe |
| Pause kreuzt Commit | A speichert Pause vor Start; eintreffender Commit darf keinen Agenten starten; Zustand bleibt gebunden/pausiert bis bestätigter Freigabe oder Aktivierung |
| Jira Done ohne Merge | Handoff wird beim regulären Abgleich gelöscht; Aufgabe bleibt ohne Integrationsbeleg ungeklärt; verspäteter Handoff-Snapshot wird verworfen |
| Gleiche Nachricht, anderer Inhalt | Bereits bekannte `messageId` mit verändertem Eigentümer wird als Konflikt abgewiesen; keine Zustandsmutation |

M2 implementiert Broker/Registrierung; M3 Projekte und dauerhaften Speicher;
M4 Dispatcher, Kapazitätskonto und Übernahme; M5 Wiederabgleich einschließlich
kontrollierten Dispatcher-Wechsels; M6 Handoff und Pause; M7 Budgets und UI.
Bis zu deren Integration gelten diese Regeln als Implementierungsvertrag.

## Optionale Webadressen (16.11.2026)

`worker.availability` darf zusätzlich `webUrl` (HTTP(S)-URL ohne Zugangsdaten,
Query oder Fragment) enthalten. Die Zentrale speichert sie mit dem bestehenden
Revisionsstand der Kapazitätsmeldung. Nur als online gemeldete Worker werden
verlinkt. Die URL ist kein Zugangstoken und ändert keine MQTT-Berechtigungen.

Die ACK einer erfolgreichen `registration.request` darf `centralUrl` enthalten.
Der Worker übernimmt diese Adresse ausschließlich aus der autorisierten Antwort
auf seine eigene offene Registrierungsnachricht. Neue Kopplungen speichern
zusätzlich die öffentliche URL ihrer Einladung. Diese optionalen Felder sind
mit älteren Nachrichten kompatibel.

## Projektübernahme vom Worker (16.11.2026)

`project.transfer.request` geht vom Worker über dessen autorisierte private
Zentral-Inbox an die Zentrale. Die Nutzlast enthält `requestId` und die explizit
freigegebene lokale Projektdefinition mit ihrer unveränderten UUID, lokalen
Zuständigkeit und erwarteten Revision. Lokale Bindings und Zugangsdaten werden
nicht übertragen. Der Worker speichert die Zustimmung und sperrt Änderungen
der gemeinsamen Definition bis zur Entscheidung; Ausführungen laufen weiter.

Die Anfrage erzeugt auf der Zentrale zunächst nur einen Übernahmewunsch. Erst
eine ausdrückliche Annahme legt das Projekt unter derselben UUID an, erhöht
seine Revision, setzt die zentrale Zuständigkeit und weist den Quellworker zu.
Projektanlage, Zuweisung und ausgehende Nachrichten werden atomar gespeichert.
Ein bestehendes Projekt mit gleicher UUID wird nicht überschrieben.

Die Zentrale sendet die bestehende `project.definition` mit Übernahmebeleg und
`project.transfer.result` mit `requestId` und `accepted` beziehungsweise
`rejected`. Die lokale Definition wird nur mit passender Zustimmung zur exakten
Quellrevision übernommen. Eine Ablehnung entfernt diese Zustimmung. Bestätigte
Definitionen markieren die zentrale Übernahme als `completed`; die Zustellung
der Entscheidung wird getrennt bestätigt. Während der offenen Übergabe darf
die Kopplung nicht widerrufen werden. ACK-Buchung und Bestätigungsmetadaten
werden gemeinsam in einer SQLite-Transaktion aktualisiert.

Eine alte Zentrale, die den neuen Anfragetyp ablehnt, hinterlässt keine lokale
Änderungssperre: Der Worker vermerkt den Fehlschlag und beendet die Anfrage.
Normale Verbindungsunterbrechungen behalten die persistente Outbox bei.
