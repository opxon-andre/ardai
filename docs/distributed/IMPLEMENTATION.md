# Umsetzungsstand des verteilten Betriebs

Stand: 16.11.2026. Vertrag: [Protokoll v1](PROTOCOL_V1.md).

Navigation, wiederverwendete Aufgabenansicht, lokale Einrichtung und Worker-Links:
[Weboberfläche](WEB_UI.md).

Der Installationsmodus wird mit `ardai distributed …` aufgerufen und benötigt
keinen Projektklon. Bestehende Projektbefehle bleiben nutzbar. Keine laufende
Nutzerinstanz wurde neu gestartet. Ein lokales Prüfimage wurde gebaut; die
Integrationstests verwenden ausschließlich eigene temporäre Dienste.

| Bereich | Implementiert | Verbleibende Abnahme / Arbeit |
|---|---|---|
| M2 | Separater persistenter TLS-Mosquitto, individuelle Zugänge, stabile Worker-ID, Kopplung/Widerruf, MQTT-Status und manuelle Discovery | Tatsächliche Zielhosts, Proxy und Login |
| M3 | Versionierte Projektdefinitionen, gezielte Verteilung, explizite lokale Übernahme, getrennte Bindings und Agentenumgebungen, Node-/Compose-Pakete, projektloser Start, Projektanlage und lokale Einrichtung in der Web-UI mit explizitem Klonen, Secret-Auswahl, Agentenprofilen und Anmeldestatus | Zielabnahme; interaktive Agentenanmeldung erfolgt lokal |
| M4 | Dauerhafte Dispatcher-Queues, FIFO/Handoff-Vorrang, feste Ziele, Accept/Commit, gemeinsame Worker-Kapazität, Startprüfung und Agentenausführung über vorhandene Git-/Jira-/Agentenmodule | Zielabnahme mit echten Benutzerzugängen; Web-Einreichung und Steuerung implementiert |
| M5 | Wiederanlaufsperre, Prozessidentität, Ausführungswechsel, Git-Abschlussprüfung, automatische geprüfte Executor-Neuverteilung nach 15 Minuten und explizite manuelle Neuverteilung | Zielabnahme; kontrollierter Wechsel setzt erreichbare Worker und abgeglichene Queue voraus |
| M6 | Verdichtete Handoffs, Aufbewahrung, Sicherungstakte, bestätigter Push vor Freigabe, persistente Pause/Force und Wiederholungen bei Push-Fehlern | Zielabnahme; direkte Force-Übergabe, gezielte Übergabe und weitere Aufgabenpause implementiert |
| M7 | Lokale Konfliktanzeige mit schließbarem Dialog, lokale Aufrufbudgets/Backoff, zentrale Nutzungsaggregation, UI-Refresh ohne Git/Jira | Zielabnahme; gemeinsame Budgetfreigaben und begrenzte Jira-Statusbeobachtung implementiert, lokaler Backoff bei Ausfall ausdrücklich vorgesehen |
| M8 | Regressionen, echte TLS-Broker-Integration und separater Compose-Test | Leerer Start ausdrücklich beschlossen; Zielabnahme auf dem Zentralhost/WSL und echte Anmeldungen ausstehend |

Die offenen Punkte sind keine Freigabe zur Ablösung bestehender Installationen.
M1–M7 sind im Code umgesetzt und durch isolierte Tests geprüft. M8 bleibt für
Login, Proxy und echte Agentenanmeldungen auf den tatsächlichen Zielhosts offen.
Die Zielinstallation wird manuell vom Betreiber bereitgestellt.

## Projektlos starten und erstes Projekt anlegen

```sh
ardai distributed init-worker --root /srv/ardai-worker --name Worker-A
ardai distributed serve --root /srv/ardai-worker
```

Der Worker startet auf Port 4711 ohne Projekt, Broker oder externen Git-/Jira-Aufruf.
Belegte Ports führen zum Fehler. In der Web-UI unter „Projekt anlegen“ Name,
Repository, Branches und optional Jira angeben. Erst Speichern erzeugt eine
Projekt-UUID. Wiederholte Übermittlung derselben Anlage erzeugt kein Duplikat.
Die Zentrale bietet dieselbe Anlage an; dort liegen gemeinsame Projekteinstellungen.

Operatoren können gemeinsame Definitionen als JSON unter `<Installation>/examples/`
ablegen. Diese Dateien sind optionale Vorlagen: keine automatische Auswahl,
Projektanlage oder Aktivierung beim Start. Projektzuordnungen werden bei der
Einrichtung festgelegt.

Vorhandene Secrets bleiben gültig. Die installationsbezogene `.env` wird gelesen;
`*_FILE`-Verweise und `ARDAI_SECRETS_PATH` werden weiterverwendet. Docker kann das
vorhandene Secret-Verzeichnis schreibgeschützt nach `/run/secrets` einbinden.
Die UI erhält ausschließlich Verweise und Verfügbarkeitsangaben, keine Inhalte.
Ein konfiguriertes UI-Token wird wiederverwendet; ohne Konfiguration entsteht
eines privat unter `<Installation>/ui-token`. Token werden nicht ausgegeben.
Projektzugänge werden erst über die lokale Projektbindung ausdrücklich ausgewählt.
Es gibt keinen automatischen Export des ganzen Secret-Verzeichnisses zur Zentrale.

## Lokale Einrichtung über die Worker-Web-UI

Unter „Projekt auf diesem Worker einrichten“ ausdrücklich ein lokal bekanntes
Projekt auswählen. Für eine neue Einrichtung Git-Autorname und E-Mail sowie
Codex und/oder Claude wählen. Vorhandene Git-/Jira-Secrets werden nur auf
explizite Auswahl eingebunden. „Repository jetzt klonen“ erlaubt genau diesen
Netzwerkzugriff; UI-Refresh und Vorlagenauswahl klonen nichts.

Die verwalteten Verzeichnisse liegen unter `workspace/<Projekt-UUID>/clone`,
`worktrees/<Projekt-UUID>`, `config/` und `agents/`. Bestehende Konfigurationsdateien
werden nicht überschrieben. Ein fehlgeschlagener Klon führt nicht zum Löschen
lokaler Dateien; ein unterbrochener Einrichtungsversuch bleibt sichtbar. Ein
wiederholter identischer erfolgreicher Versuch liefert dieselbe Zuordnung.

Alternativ vorhandene absolute Klon-, Worktree- und JSON-Konfigurationspfade
angeben. Der Worker prüft Git-Wurzel, Remote und Verzeichnisüberschneidungen.
Geänderte Bindings werden bei ungeklärten vorhandenen Ausführungen verweigert.
Zusätzliche Host-Pfade benötigen weiterhin entsprechende Compose-Mounts.
Die Zentrale führt keine lokale Pfadprüfung für fremde Worker aus.

Die Oberfläche zeigt je ausgewähltem Agent den lokalen Anmeldestatus und die
Befehle für seine getrennte Anmeldung an. Sie öffnet keine Agentensitzung durch
Seitenaufruf und zeigt keine Secret-Inhalte. Eine vorhandene Anmeldedatei ist kein
Nachweis einer noch gültigen externen Sitzung; der tatsächliche Agentenstart kann
eine erneute Anmeldung erfordern.

Compose-Dateien und `.env.example` liegen in `deploy/zentrale/` und
`deploy/worker/`. Für die Einrichtung die jeweilige `.env.example` als lokale
`.env` übernehmen und an die Zielumgebung anpassen.

## Einrichtung und Kopplung

```sh
ardai distributed init-central --root /srv/ardai-central --host central.example.org
ardai distributed invite --root /srv/ardai-central --out /privat/einladung.json
ardai distributed pair --root /srv/ardai-worker --invitation /privat/einladung.json
```

Die Zentrale erzeugt CA, TLS-Zertifikat, private Broker-Konfiguration und eine
separate `compose.central.yaml`. Ports: HTTPS 4710, Worker 4711, MQTT/TLS 4713.
1883/8883 sind ausgeschlossen. Bestehende TLS-/Brokerdateien werden nicht ersetzt.
Für öffentliche Zentralen ist vollständiges OIDC erforderlich. Einladungen sind
zehn Minuten gültig; Kopplung wird erst nach Broker-Bestätigung abgeschlossen.
Worker übernehmen neue Verbindungen ohne Neustart. Widerruf deaktiviert das
individuelle Brokerkonto und wird bei Unterbrechung wiederholt.

Discovery erfolgt ausschließlich ausdrücklich über „Worker suchen“ oder
`distributed discover --ranges 192.168.1.0/24`. Höchstens 256 IPv4-Adressen,
acht parallele Anfragen, 750 ms je Adresse, Port 4711. Keine automatische Kopplung.
Altlisten können mit `import-legacy` als Kandidaten ohne Zugriffsrechte importiert
werden; alte Dateien und laufende Instanzen bleiben unverändert.

## Lokale Ausführung und Pakete

```sh
ardai distributed package --kind container --out /tmp/worker-a --name Worker-A
ardai distributed package --kind node --out /tmp/worker-b --name Worker-B
ardai distributed project-bind --root /srv/ardai-worker --project PROJEKT-UUID --clone /srv/workspace/beispiel --worktrees /srv/worktrees/beispiel --secrets /privat/beispiel.environment.json --agents /privat/beispiel.agents.json
```

Pakete enthalten eine eigene stabile Worker-ID, Code und Lockfile, keine festen
Projekte. Containerstart bleibt Docker Compose. Voraussetzungen, separate
Agentenanmeldung und Aktualisierung stehen im jeweiligen `EINRICHTUNG.md`.
Nur ausdrücklich ausgewählte Dateien werden mit `--secrets-map` kopiert.

Projektbindungen prüfen lokale Klonwurzel, Remote und getrennte Verzeichnisse.
Die Zentrale bestätigt keine fremden Pfade. Jeder Start erhält seine aktuelle
Projektkonfiguration; laufende Aufgaben behalten ihren begonnenen Stand.
Agentenanmeldungen liegen getrennt unter
`agent-environments/<Projekt-UUID>/<Agent>`. Echte Aufgaben benötigen weiterhin
vollständige lokale Bindings, passende Agenten, Git-Identität und Zugänge.

`distributed submit`, `dispatcher`, `pause`, `task-pause` und `redistribute`
bedienen den neuen Ablauf. Der Dispatcher bleibt auf einem festgelegten Worker.
Ein Ausfall der Zentralanwendung stoppt bereits bereitgestellte Pool-Aufträge
nicht. Beim Ausfall des Dispatchers selbst warten neue Übernahmen auf Klärung.
Ein kontrollierter Wechsel ist nach Wiederherstellung erreichbarer Projekt-Worker
und mit abgeglichener Queue möglich; es gibt keine automatische Wahl. Lokale Aufträge benötigen keinen Broker.

## Zentrale Verwaltung, Übergaben und Budgets

Die Web-UI bietet versionierte Projektbearbeitung, Worker-Zuweisung und
Dispatcher-Auswahl. Ein neuerer Stand überschreibt keinen offenen Entwurf;
Speichern verwendet die geladene Revision. Aufträge lassen sich zentral in den
Pool oder an einen festen Worker einreichen; direkt lokale Aufträge bleiben lokal.
Ein Jira-Ticket kann explizit per Key/ID angegeben werden. Projekt und Ticket
werden vor einem Start abgeglichen. Ticket-Agentenpräferenzen bleiben erhalten.
Voraussetzungen zwischen lokalen und Pool-Aufträgen verwenden verifizierte
Abschlussbelege. Eine neue Einreichung wird bei verlorener Antwort nicht dupliziert.

Normale Pause lässt laufende Arbeit auslaufen; Force sichert und übergibt
gekoppelte lokale Arbeit an den Pool. Eine einzelne verteilte Aufgabe kann gezielt
an einen Worker oder in den Pool übergeben und dabei weiter pausiert werden.
Feste Bindungen ändern sich nur ausdrücklich. Das Ziel startet erst nach bestätigtem
Git-Push und Freigabe. Wartende Aufgaben lassen sich separat aktivieren/pausieren.
„Bereit zum Beenden“ wird nach tatsächlichem Ende ausstehender Übergaben aktualisiert.

Ein veröffentlichter Branch auf seinem Ausgangscommit gilt nicht als erledigt.
Git-Abschlussprüfung nutzt den Integrationsbasis-Commit und den integrierten
Aufgabenstand beziehungsweise einen eindeutigen Mergebeleg. Ein erfolgreicher
No-Code-Abschluss bekommt einen leeren Abschlusscommit, der ausdrücklich gemergt
wird. Checkpoints sichern auch uncommittete Änderungen und pushen unveränderte
Stände nicht erneut. Bei Zuständigkeitswechsel bleiben lokale Änderungen erhalten.

Kontrollierter Dispatcher-Wechsel: alle Projekt-Worker erreichbar, alle Pool-Jobs
wartend oder abgeschlossen. Der alte Dispatcher friert die Queue ein; ein
hashgeprüfter, in begrenzte Teile aufgeteilter Snapshot wird am Ziel dauerhaft
installiert. Projekt-/Epochenrollen werden gewechselt und Broker-Sessions bereinigt,
bevor die neue Epoche aktiviert wird. Laufende Agenten anderer Projekte werden
nicht neu gestartet. Vor dem ACL-Wechsel kann abgebrochen werden; danach bleibt
bei Fehlern der Wechsel sicher angehalten und wird idempotent fortgesetzt.
Nicht bestätigte zentrale Einreichungen gehen dabei nicht verloren. Alte
Broker-Rollen aus früheren Entwicklungsständen werden nicht still übernommen.

Gemeinsame Git-/Jira-Budgets koordinieren Freigaben je nicht umkehrbar abgeleitetem
Zugangsschlüssel über die Zentrale. Der Broker transportiert die Anfrage über die
bestehenden individuellen Worker-Kanäle; Secret-Werte werden nicht übertragen.
Standard: 30 Git- und 60 Jira-Budgeteinheiten pro Minute, in kleinen Kontingenten
reserviert; ungenutzte Reserven verfallen. Dies sind konfigurierbare lokale
Betriebsgrenzen, keine Behauptung über Kontingente des externen Anbieters.
`ARDAI_GIT_SHARED_BUDGET_PER_MINUTE` und
`ARDAI_JIRA_SHARED_BUDGET_PER_MINUTE` akzeptieren 8–100000. Tatsächliche Aufrufe
werden zusätzlich gezählt; Anbieter-`Retry-After` bleibt maßgeblich.

Entscheidung des Betreibers: Bei ausgefallenem Broker beziehungsweise nach fünf
Sekunden ohne Budgetantwort wird lokal mit eigenem Backoff weitergearbeitet.
Eine bestätigte Kontingenterschöpfung löst Warten aus, keinen Ausfall-Fallback.
Während einer Netztrennung wird keine strikt globale Grenze garantiert.

Hintergrundbeobachtung liest höchstens einen bekannten Jira-Status je 30 Sekunden,
pro Ticket frühestens nach fünf Minuten. Gleicher Zugang und dieselbe Issue-ID
verwenden einen gemeinsamen lokalen Cache. Done löscht den Handoff, macht ohne
Git-Beleg keine Aufgabe fertig; Wiederöffnung beginnt einen neuen Handoff-Zyklus.
UI-Refresh erzeugt keine Git-/Jira-Anfrage. Direkte lokale Konflikte werden sichtbar
angehalten; eine explizite Aktivierung prüft erneut. Verspätete alte Hinweise dürfen
neuere Belege oder eine bestätigte Konfliktauflösung nicht überschreiben.

## Zielabnahme

Es wird **kein alter Aufgabenstand importiert**. Der Betreiber hat ausdrücklich
einen leeren Start und unveränderten Altbestand gewählt. Weder Windows-Zustand
noch alte Klone oder Secrets werden dafür repariert, zurückgesetzt oder ersetzt.
Für die Zielabnahme sind vom Betreiber bereitgestellte Stacks, das
OIDC-Client-Secret und interaktive Agentenanmeldungen erforderlich.

## Prüfungen

```sh
npm test
ARDAI_TEST_MQTT=1 node --test test/distributed-broker.test.mjs
ARDAI_TEST_CONTAINER_WORKER=1 node --test test/distributed-container.test.mjs
```

Die zusätzlichen Tests benötigen Docker und das lokale Image
`ardai:distributed-review`. Sie erzeugen ausschließlich eigene temporäre
Broker/Worker. Der Broker-Test prüft TLS, ACLs, Kopplung, dauerhafte Konfiguration,
Verteilung bei gestoppter Testzentrale und Executor-Ausfall mit Rückkehrschutz.
Der Compose-Test prüft das tatsächliche Anwendungsimage und stabile Identität
beim Neustart ausschließlich seines eigenen Testcontainers.

Hostnamen, OIDC-Einstellungen und Secret-Dateien werden bei der Einrichtung
für die jeweilige Installation lokal konfiguriert.
