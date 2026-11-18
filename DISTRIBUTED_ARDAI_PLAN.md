# Plan: Eigenständiges ardai mit optionaler Zentrale

Stand: 16.11.2026 · Status: **M1–M7 im Code umgesetzt; M8-Zielabnahme ausstehend**

Dieser Plan hält die besprochene Zielarchitektur und ihre Milestones fest. Er ist
keine Beschreibung bereits vollständig implementierter Funktionen und kein
Auftrag zum Bauen, Pushen oder Neustarten von Instanzen. Bestehende Änderungen
im Arbeitsverzeichnis bleiben davon unberührt.

## Ziel und Rahmen

ardai bleibt ohne Zentrale vollständig nutzbar. Eine Instanz kann zusätzlich als
Worker an eine Zentrale gekoppelt werden. Node- und Container-Instanzen verwenden
denselben Anwendungscode. Die Zentrale verwaltet mehrere Projekte und Worker,
verteilt Aufgaben und zeigt deren Zustand an. Ein eigener Projektklon auf der
Zentrale ist für die Instanzverwaltung nicht mehr erforderlich.

Die Umsetzung soll vorhandene Aufgaben-, Git-, Jira- und Handoff-Funktionen
weiterverwenden. Kein zusätzliches verteiltes Sperrsystem und keine zusätzlichen
Jira-Felder für die erste Version. Das verbleibende kleine Rennfenster bei zwei
vollständig unabhängigen Starts wird akzeptiert und durch Konflikthinweise
sichtbar gemacht; eine absolute Ausschlussgarantie wird nicht versprochen.

## Vereinbarte Regeln

### Betrieb und Projekte

- Neue Installationen starten ohne Projekt. Das erste Projekt wird über die Web-UI
  angelegt; projektspezifische Muster sind optionale Daten, keine feste Codevorgabe.
- Bestehende Secret-Dateien und ihre Env-/Compose-Verweise weiterverwenden;
  gültige Secrets nicht durch neue leere Platzhalter ersetzen.

- Worker bleiben direkt bedienbar und können ohne verfügbare Zentrale arbeiten.
- Aufgaben können an die Zentrale oder direkt an einen Worker gegeben werden.
  Direkte Aufgaben werden nicht zur Ausführung durch die Zentrale geschleust;
  der Worker meldet dieselben Statusinformationen wie bei zugeteilten Aufgaben.
- Die Zentrale entscheidet bei zentral eingereichten Aufgaben über den Worker.
  Sie liest die Agentenpräferenz aus dem Ticket und reicht sie unverändert weiter.
  Ob und wie verbindlich die Präferenz ist, entscheidet der Worker. Keine neue
  harte Agentenzuweisung auf der Zentrale.
- Projekte können zentral oder lokal angelegt werden. Sie besitzen stabile IDs
  und versionierte Definitionen. Gleiche Namen bedeuten nicht automatisch
  dasselbe Projekt; konkurrierende Änderungen werden nicht still überschrieben.
- Für zentral verwaltete Projekte werden alle gemeinsam geltenden Einstellungen
  ausschließlich in der Zentrale gepflegt und versioniert an die Worker verteilt.
  Dazu gehören beispielsweise Repository-Zuordnung und Jira-Projektbezug. Lokale
  Pfade, Zugangsdaten und Agenteninstallation bleiben beim jeweiligen Worker.
  Jeder Worker speichert die übernommene Projektkonfiguration dauerhaft lokal.
  Sie ist vor Ort nutzbar und bleibt über Neustarts erhalten. Der Worker kann
  damit jederzeit eigenständig arbeiten, auch ohne verfügbare Zentrale; deren
  Erreichbarkeit ist keine Voraussetzung für lokale Aufgabenstarts.
  Standalone-Projekte werden weiterhin vollständig lokal verwaltet.
- Laufende Aufgaben arbeiten mit dem Konfigurationsstand ihres Starts weiter.
  Neu verteilte Einstellungen verändern eine laufende Ausführung nicht. Bei
  Wiederaufnahme nach einer Unterbrechung oder einem Reload darf die aktuelle
  lokal verfügbare Konfiguration gelten. Es wird keine Konfigurationskopie oder
  dauerhafte Bindung an eine Konfigurationsversion pro Aufgabe gespeichert.
- Ein Worker kann mehrere Projekte bedienen. Klone, Worktrees, Projektzustände
  und Agentenumgebungen sind getrennt; seine Agentenkapazität gilt über alle
  Projekte zusammen. Es werden keine zusätzlichen öffentlichen Ports je Projekt
  benötigt.
- Projektdateien liegen unter `<Projekt>/.ardai/`. Installationsdateien wie die
  Compose-`.env`, Worker-Identität und separate Secret-Dateien bleiben außerhalb
  der Projektklone. Anwendungspfade bestimmt der jeweilige Worker lokal.

### Kommunikation und Registrierung

Festgelegte Standardports:

| Dienst | Port |
|---|---|
| Zentrale | 4710 |
| Worker | 4711 |
| Einrichtungsassistent, falls benötigt | 4712 |
| MQTT über TLS | 4713 |


- MQTT verbindet Zentrale und gekoppelte Worker; lokale Nutzung benötigt keinen
  Broker. MQTT transportiert Status, Handoffs, Aufträge und Bestätigungen.
- **Eclipse Mosquitto** ist der festgelegte Broker. Er läuft als eigener Dienst
  im Zentrale-Stack mit dauerhafter Datenablage und eigenem Zugang pro Worker
  und kann später ausgelagert werden. Ein Neustart der Zentralanwendung darf
  keinen Broker-Neustart erfordern.
- TLS und individuelle Worker-Zugangsdaten sind vorgesehen. MQTT verwendet
  standardmäßig **4713 über TLS**, bei der Einrichtung konfigurierbar. Keine
  Listener auf den typischen MQTT-Ports 1883/8883. Die Einrichtung prüft den
  gewählten Port auf Belegung; kein unbemerktes Ausweichen auf einen anderen Port.
- Jeder Worker hat eine dauerhaft gespeicherte Identität und einen eigenen,
  widerrufbaren Zugang. Nach endgültigem Entfernen ist eine neue Kopplung nötig.
  Pausieren widerruft keine Registrierung.
- Die Zentrale hält ihre Registrierungen dauerhaft. MQTT ersetzt die bisherige
  Git-Verteilung von `ardai.instances.json` für den verteilten Betrieb.
- Die Netzwerksuche startet **ausschließlich nach manueller Auslösung** über
  „Worker suchen“. Sie prüft konfigurierte Bereiche auf Port 4711 und zeigt
  ungekoppelte ardai-Instanzen an. Keine periodischen Scans und keine automatischen
  Scans beim Start oder bei Wiederverbindungen. Eine Discovery-Antwort identifiziert
  den Dienst; Erkennung allein erlaubt weder Steuerung noch Zugriff auf Secrets.
  Statusmeldungen bereits gekoppelter Worker über MQTT bleiben davon unabhängig.
- Bereits gekoppelte Worker verbinden sich ausgehend. Wechselnde IP-Adressen
  ändern ihre Identität nicht. Anmeldung ohne erfolgreiche Netzwerkerkennung
  muss möglich bleiben.
- Vorgesehen ist MQTT 5 mit QoS 1 und einer zusätzlichen ardai-Bestätigung für die
  Aufgabenübernahme. MQTT-Zustellung und Aufgabenabschluss sind verschiedene
  Ereignisse. Erneute Zustellung derselben Aufgabe startet keinen zweiten Lauf.
- Eine dauerhafte Statushistorie wird nicht geführt. Meldungen wie gestartet,
  pausiert oder übernommen werden nach ihrer Verarbeitung nicht als Verlauf
  archiviert. Aktueller Aufgabenstand und für zuverlässige Zustellung,
  Wiederabgleich und Duplikaterkennung benötigte Daten bleiben erhalten.
- Worker und Zentrale speichern relevante Zustände dauerhaft. Ausgehende
  Statusänderungen werden bei Verbindungsproblemen lokal gepuffert. Alte oder
  doppelte Meldungen dürfen keinen neueren Aufgabenstand überschreiben.

### Aufgabenverteilung und Konkurrenz

- Normale Aufgaben folgen der Reihenfolge, in der sie an ardai übergeben werden.
  Ticket-Abhängigkeiten bestimmen ihre Ausführbarkeit; es gibt keine zusätzliche
  automatische Priorisierung normaler Aufgaben. Die Übergabereihenfolge wird als
  beabsichtigte Bearbeitungsreihenfolge behandelt.
- Freigegebene Handoff-Aufgaben erhalten Vorrang vor den normalen wartenden
  Aufgaben und werden bei der nächsten geeigneten freien Kapazität übernommen.
  Mehrere wartende Handoff-Aufgaben werden untereinander in Eingangsreihenfolge
  übernommen (FIFO). Laufende Aufgaben werden dafür nicht unterbrochen. Abhängigkeiten, Eignung
  des Agenten und ausdrückliche Pausen bleiben gültig.

- Projektpool und feste Worker-Zuweisung verwenden denselben Übernahmeablauf.
  Die feste Zuweisung beschränkt den berechtigten Zielworker. Auch bei einem
  Ausfall bleibt diese Bindung bestehen; nur eine ausdrückliche manuelle
  Aufforderung darf die Aufgabe an einen anderen Worker oder in den Pool geben.
- Der Worker übernimmt aus dem Pool **nur so viele Aufgaben, wie er unmittelbar
  mit aktuell freien, geeigneten Agentenplätzen starten kann**. Keine Übernahme
  auf Vorrat und keine zusätzliche lokale Warteschlange für reservierte
  Pool-Aufgaben. Seine Kapazität wird über alle Projekte gemeinsam betrachtet.
  Der Broker kennt Agentenkapazität und Ticketpräferenzen nicht von sich aus;
  reine Verteilung einer Nachricht gilt daher noch nicht als Arbeitsbeginn.
- Unmittelbar vor einem neuen Start werden Jira und der erforderliche Git-Stand
  geprüft. `In Progress` und ein vorhandener Aufgabenbranch sind Belegungssignale.
  Eine eigene unterbrochene Ausführung darf fortgesetzt werden; ein unbekannter
  oder fremder Stand wird nicht blind neu gestartet.
- Übernahme wird lokal gespeichert und über MQTT bestätigt. Danach ist die
  Aufgabe nicht mehr wartend, bleibt aber als laufender Auftrag erhalten.
- Ein fehlgeschlagener Start oder eine verlorene Bestätigung darf weder zum
  Verlust der Aufgabe noch zu einem doppelten Lauf führen.
- Jira, Git und MQTT werden gemeinsam als pragmatische Schutzmechanismen genutzt.
  Nicht jeder vorhandene Branch und nicht jedes `In Progress` ist ein Konflikt:
  Das ist auch der normale Zustand einer einzelnen laufenden Aufgabe.
- Bei Broker-Ausfall werden keine weiteren Aufgaben aus dem verteilten Pool
  übernommen. Laufende Arbeit und direkt eingereichte lokale Aufgaben bleiben
  möglich; für neue Starts müssen Jira und Git erreichbar sein.
- Last Will bedeutet Verbindungsverlust, nicht den Beweis eines beendeten Agenten.
  Vor einer Übernahme eines unerreichbaren Workers werden Git, Jira und der
  bekannte Ausführungsstand geprüft. Bereits abgeschlossene Arbeit wird nicht
  erneut ausgeführt.
- Eine Aufgabe gilt als **abgeschlossen, wenn sie in den für das Projekt
  konfigurierten Integration-Branch gemergt wurde**. Ein vorhandener Aufgabenbranch,
  ein erfolgreicher Push, eine Erfolgsmeldung des Agenten oder Jira-Status Done
  allein ersetzen diesen Nachweis nicht. Ist der Merge nicht zuverlässig
  feststellbar, gilt die Aufgabe nicht automatisch als abgeschlossen; der unklare
  Stand wird vor einer erneuten Ausführung geklärt. Die separate Regel zur
  Handoff-Löschung bei Jira-Status Done bleibt bestehen.
- Nach einer aktuellen Last-Will-Meldung wartet die Zentrale **15 Minuten** auf
  eine Wiederverbindung. Kommt der Worker rechtzeitig zurück, wird zuerst sein
  Zustand abgeglichen; eine nicht mehr erforderliche Neuverteilung entfällt.
- Nach Ablauf der Frist erfolgt die Neuverteilung für Aufgaben **ohne feste
  Worker-Bindung automatisch**: Jira, Git und
  letzten bekannten Aufgabenstand prüfen, abgeschlossene Aufgaben nicht erneut
  starten, offene Aufgaben mit verfügbarem Handoff priorisiert in den Pool geben.
  Eine Übernahme erhält eine neue Ausführungskennung.
- Die Neuverteilung kann in der Zentrale manuell vor Ablauf der 15 Minuten
  angestoßen werden. Auch dabei bleiben Jira-/Git-Prüfung und Zuständigkeitswechsel
  erforderlich. Bei fest gebundenen Aufgaben ist eine ausdrückliche manuelle
  Aufforderung zur Änderung der Worker-Bindung notwendig; der Ablauf der
  15 Minuten allein löst keine Übergabe aus.
- Sind die notwendigen Prüfungen nicht möglich, bleibt die Neuverteilung
  ausstehend. Wiederholungen beachten die Anbieterbudgets und Wartezeiten.

### Handoff und Wiederaufnahme

- Laufende Handoffs bleiben lokale Dateien und werden regelmäßig per MQTT
  **ausschließlich an die Zentrale** geliefert. Keine Verteilung an alle Worker.
  Geänderte Handoff-Daten werden **alle 60 Sekunden** übertragen; ohne Änderungen
  entfällt die Übertragung. Bei Pause oder Übergabe wird der aktuelle Stand
  zusätzlich sofort übertragen. Dieser MQTT-Takt löst keinen Git-Push aus.
- Die Zentrale speichert den neuesten Handoff-Stand dauerhaft. Er nennt den
  letzten veröffentlichten Code-Commit und noch nicht übertragene Änderungen.
- Handoff-Daten bleiben erhalten, solange die Aufgabe offen ist, einschließlich
  pausierter Aufgaben. Nach Abschluss werden sie höchstens **14 Tage** aufbewahrt.
  Wird der Jira-Ticketstatus auf **Done** gesetzt, werden die Handoff-Daten bereits
  beim Erkennen dieses Status entfernt. Dafür erfolgen keine zusätzlichen
  Jira-Abfragen außerhalb des vorgesehenen Änderungsabgleichs. Die Bereinigung
  betrifft die gespeicherten Handoff-Daten, nicht die bestehende Git-Historie.
- Bei geplanter Worker-Übergabe oder Rückgabe in den Pool hält die Quelle den
  Agenten an, konsolidiert das Handoff und pusht es gemeinsam mit dem Code in den
  zugehörigen Aufgabenbranch. Erst ein erfolgreicher Push erlaubt die Freigabe.
- Der Zielworker bekommt Branch und Commit-ID im Auftrag und holt Code und
  Handoff gemeinsam aus Git. Die vorhandene Aufgabenübertragung liefert die
  übrigen benötigten Daten, etwa Antworten und relevante Testergebnisse.
- Bei spontanem Ausfall gibt es keinen abschließenden Push. Dann stehen der
  letzte Handoff-Stand der Zentrale und der zuletzt gesicherte Git-Stand zur
  Verfügung. Rein lokale Änderungen können verloren sein; das wird angezeigt.
- Ein zurückkehrender Worker startet alte Aufgaben nicht allein anhand seiner
  lokalen Daten. Er gleicht aktuelle Zuständigkeit, Ausführungskennung, Jira und
  Git ab. Dasselbe gilt nach einer Wiederverbindung.
- Eine neue Übernahme erhält eine neue Ausführungskennung. Alte Meldungen und
  Befehle dürfen die neue Ausführung nicht beeinflussen. Ist die Zuständigkeit
  nicht sicher klärbar, bleibt die betreffende alte Aufgabe angehalten.
- Wiedergefundene lokale Änderungen werden erhalten, nicht automatisch über den
  inzwischen weiterbearbeiteten Aufgabenbranch gepusht oder verworfen.
- Verbindungsfehler schalten gekoppelte Worker nicht automatisch in einen
  unabhängigen Standalone-Modus um. Frische lokale Aufgaben bleiben möglich;
  ehemalige verteilte Aufträge behalten ihre Abgleichpflicht.

### Pause und kontrolliertes Beenden

- Lokal und zentral kann ein Worker pausiert werden. Normale Pause: keine neuen
  Aufgabenstarts, laufende Aufgaben dürfen fertig werden. Sind die Arbeitsstände
  gesichert, zeigt der Worker „Bereit zum Beenden“. Kein automatischer OS-Shutdown.
- Vorgesehene Semantik: Die Pause gilt für neue Starts aus allen Eingangswegen.
  Bereits angebotene, nicht übernommene Aufgaben bleiben wartend; feste
  Worker-Zuweisungen werden nicht still in den Pool umgewandelt.
- Pausen bleiben nach Neustarts erhalten. Eine ausdrückliche Aktivierung und die
  Bestätigung des Workers sind erforderlich, bevor er wieder verteilt bekommt.
- Optionales `force`: laufende Aufgaben möglichst zeitnah per Handoff sichern
  und anhalten. Nicht mehr reagierende Agenten hinterlassen einen entsprechend
  gekennzeichneten, möglicherweise unvollständigen Übergabestand.
- Standalone: Handoff und Arbeitsstand bleiben lokal. Fortsetzen nach Aktivierung
  des Workers, wenn ein passender Agent verfügbar ist.
- Gekoppelt: konsolidierter Git-Stand und Handoff werden nach erfolgreicher
  Sicherung vor den normalen wartenden Aufgaben zur nächsten geeigneten
  Übernahme angeboten. Standard ist die
  priorisierte Übergabe, nicht dauerhaftes Pausieren der einzelnen Aufgabe.
- Die Zentrale kann die Aufgabe bis zur Wiederaufnahme weiter pausieren lassen.
  Hat ein Zielworker schon übernommen, muss die Pause vor dessen Start bestätigt
  werden. Ein bereits laufender Auftrag benötigt eine ausdrückliche Stoppaktion.
- Bei fehlgeschlagener Übertragung bleibt der Übergabewunsch lokal ausstehend;
  es wird keine erfolgreiche Freigabe vorgetäuscht.

### Konflikthinweise und externe Zugriffe

- Hinweise auf mögliche Parallelbearbeitung erscheinen bei den Beteiligten,
  sobald entsprechende Informationen vorliegen. Ein ungekoppelter Standalone
  erkennt fremde Arbeit erst beim vorgesehenen Jira-/Git-Abgleich.
- Das **Hinweisfenster besitzt einen Schließen-Button**. Schließen blendet die
  Meldung aus und löst den Konflikt nicht; es gibt weder einen automatischen
  Merge noch ein Zurücksetzen, Verwerfen oder Freigeben von Aufgaben.
- Derselbe unveränderte Hinweis öffnet sich nicht bei jedem Refresh erneut.
  Die Konfliktinformation bleibt am Ticket wieder auffindbar. Ein neuer oder
  wesentlich veränderter Konflikt darf erneut angezeigt werden. Das Schließen
  auf einer Oberfläche blendet Hinweise anderer Beteiligter nicht global aus.
- MQTT versorgt laufenden Status, Handoffs und UI. Kein Git-/Jira-Zugriff je
  UI-Refresh und kein wiederholter Ticketabruf durch jeden Agenten.
- Git-Fetches und Pushes werden gebündelt; lokale Commits erfordern keinen Zugriff
  auf den Git-Anbieter. Kein zwingender Push je Handoff-Notiz oder Teilziel.
- Git-Pushes erfolgen bei Änderungen **alle 15 Minuten** sowie unmittelbar bei
  Übergabe und Abschluss. Der Sicherungstakt ist einstellbar. Kurze Aufgaben
  werden in der Regel bereits durch den Abschluss-Push gesichert. Ein Checkpoint
  gilt erst nach bestätigtem Push als auf einem anderen Worker verfügbar.
- Jira-Aufrufe konzentrieren sich auf Import/Änderungsabgleich, Startprüfung,
  fachliche Zustandswechsel und Abschluss. Keine Fortschrittskommentare je Schritt.
  Clean bleibt ohne Jira-Transition.
- Aufrufe werden pro Anbieter/Zugang gemessen, begrenzt und bei Bedarf gebündelt.
  Wiederholungen beachten `Retry-After`, Backoff und begrenzte Parallelität.
  Gemeinsame Accounts werden über alle Worker betrachtet; keine pauschalen
  Aussagen über sichere Free-Account-Limits.

## Milestones

M1 ist als Protokoll- und Zustandsvertrag dokumentiert. M2–M7 sind im optionalen
Installationsmodus implementiert und durch isolierte Tests einschließlich eines
echten TLS-Brokers geprüft. M8 bleibt für die Einrichtung und Gesamtabnahme auf
den tatsächlichen Zielsystemen offen; die reale Zielinstallation ist noch nicht
umgestellt. Details, Bedienung und Grenzen:
[Umsetzungsstand](docs/distributed/IMPLEMENTATION.md).
Die Laufzeitabnahme besteht aus beobachtbarem Verhalten, nicht nur aus einer
vorhandenen Konfigurationsoption. M1 wird anhand konkreter Protokollabläufe
abgenommen, nicht als bereits implementierter verteilter Betrieb.

| Milestone | Ergebnis | Voraussetzung |
|---|---|---|
| M1 | Protokoll und Zustandsmodell | Dieser Plan |
| M2 | Broker, Kopplung und Worker-Registrierung | M1 |
| M3 | Projektverwaltung und Bereitstellung | M1, M2 |
| M4 | Einheitliche Aufgabenverteilung | M2, M3 |
| M5 | Neustartabgleich und Wiederverbindung | M4 |
| M6 | Handoff-Übergabe, Pause und Force | M4, M5 |
| M7 | Konflikt-UI und Aufrufbudgets | M4–M6; Querschnitt ab M1 |
| M8 | Migration und Abnahme des Gesamtsystems | M1–M7 |

### M1 — Protokoll und Zustandsmodell festlegen

Vertrag: [Protokoll und Zustandsmodell v1](docs/distributed/PROTOCOL_V1.md).
Abschnitt 8 beschreibt die Abnahmebeispiele einschließlich verlorener Antworten,
direkter Arbeit und Wiederverbindung. Es wurden keine Instanzen neu gestartet.

- [x] Versionierte Nachrichten für Registrierung, Verfügbarkeit, Auftrag,
  Übernahme, Ausführung, Handoff, Pause und Rückmeldungen beschreiben.
- [x] Projekt-, Aufgaben-, Worker- und Ausführungskennungen sowie Regeln für
  doppelte, verspätete und widersprüchliche Meldungen definieren.
- [x] Topic-Struktur, Berechtigungen, Zustell-/Speicherregeln und Wiederabgleich
  festlegen. Handoff-Zugriff standardmäßig nur für Quelle und Zentrale.
- [x] Übernahmebestätigung, Warteschlange und lokal dauerhaft gespeicherter
  Auftrag bleiben auch bei verloren gegangenen Antworten konsistent.

**Abnahme:** Beispiele decken beide Eingangswege, Pool/feste Zuweisung, zentrale
und direkte lokale Arbeit sowie Ausfall/Wiederverbindung ab. Kein zusätzlicher
Jira-Feldbedarf und keine behauptete globale Einmaligkeitsgarantie.

### M2 — Broker und Worker-Lebenszyklus

- [x] Eclipse Mosquitto als separaten Broker mit TLS, Persistenz und
  konfigurierbarem Standardport 4713 in den Zentrale-Stack aufnehmen;
  spätere Auslagerung ermöglichen.
- [x] Individuelle Kopplung, stabile Identität, Widerruf und endgültiges Entfernen
  umsetzen. Geheimnisse weder im Browser auflisten noch über Git verteilen.
- [x] Registrierung und Statusanzeigen über MQTT betreiben; bisherige Git-Liste
  für den neuen Betrieb ablösen und bestehende Einträge kontrolliert übernehmen.
- [x] Direkte Registrierung sowie ausschließlich manuell ausgelöste
  Netzwerksuche auf Port 4711 ermöglichen; keine automatischen Scans.

**Abnahme:** Node- und Container-Worker verbinden sich nach IP-Wechsel und Neustart
mit derselben Identität. Fremde Worker dürfen keine anderen Zugänge verwenden.
Pausieren behält die Kopplung; Entfernen verhindert eine erneute Anmeldung mit
dem alten Zugang. Ein Neustart der Zentralanwendung unterbricht den Broker nicht.

### M3 — Projekte und Bereitstellung

Bereits vorhanden: versionierte Definitionen, gezielte dauerhafte MQTT-Verteilung,
expliziter Zuständigkeitswechsel, Agentenlaufzeit, lokale Bindings und individuelle
Pakete. Der lokale Web-Assistent bietet explizites Klonen, bestehende Zuordnungen,
Secret-Dateiverweise und getrennte Agentenprofile samt Anmeldestatus.
Deployment-Dateien liegen getrennt unter deploy/zentrale und deploy/worker.
Zentrale Bearbeitung und Zuweisung sowie lokale Einrichtung sind angebunden.
Die realen Zielhosts und interaktiven Anmeldungen werden getrennt in M8 abgenommen.

- [x] Stabile Projektdefinitionen zentral und lokal anlegen und abgleichen;
  gemeinsame Einstellungen zentral verwalteter Projekte nur in der Zentrale
  ändern, lokale Pfade und Zugangsdaten beim Worker belassen. Standalone-Projekte
  lokal verwalten; Namens-/Versionskonflikte sichtbar behandeln. Verteilte
  Konfiguration dauerhaft lokal speichern und ohne Zentrale nutzen können.
- [x] Konfigurationsänderungen erst für neue Starts beziehungsweise Wiederaufnahme
  oder Reload übernehmen; laufende Ausführungen mit ihrem bisherigen Stand
  weiterarbeiten lassen, ohne Konfiguration pro Aufgabe dauerhaft zu speichern.
- [x] Mehrere Projekte pro Worker mit isolierten Klonen, `.ardai/`-Daten,
  Worktrees, Agentenumgebungen und gemeinsamer Kapazitätsgrenze verwalten.
- [x] Worker zunächst ohne Projekt bereitstellen und Projekte später zuweisen.
- [x] Container-Paket aus Compose, individueller Env und freigegebenen
  Secret-Dateien erzeugen. Nur benötigte Zugänge eines Projekts ausliefern.
- [x] Node-Paket mit Voraussetzungen, Agenten-Anmeldung, Verzeichnissen und
  konkreten Anweisungen für Einrichtung, Start, Stop und Aktualisierung liefern.
- [x] Zentralen Assistenten von der tatsächlichen lokalen Verzeichnisprüfung
  trennen. Zusätzliche Host-Mounts erfordern angepasste Compose-Konfiguration;
  die Zentrale behauptet nicht, fremde Host-Verzeichnisse geprüft zu haben.

**Abnahme:** Ein Worker führt zwei Projekte ohne Vermischung von Zustand oder
Zugängen und ohne zusätzlichen öffentlichen Port je Projekt aus. Ungekoppelte
Node- und Container-Instanzen funktionieren weiterhin ohne Broker/Zentrale.
Dateipfade und Secret-Dateipfade stimmen im jeweiligen Betriebsmodell.

### M4 — Aufgaben annehmen, verteilen und ausführen

Queue, MQTT-Dispatcher, Startprüfungen und Agentenlaufzeit sind verbunden.
Isolierte echte Broker-/Git-/Agenten-Tests decken beide Eingangswege, gemeinsame
Abhängigkeiten, Pool/feste Ziele und den Betrieb ohne Zentralanwendung ab.

- [x] Zentral eingereichte und direkt lokale Aufgaben in denselben Ablauf führen.
- [x] Pool und feste Worker-Zuweisung mit derselben Übernahmelogik behandeln.
- [x] Normale Eingangsreihenfolge und Ticket-Abhängigkeiten erhalten;
  freigegebene Handoffs bei der nächsten geeigneten Kapazität vorziehen und
  untereinander FIFO übernehmen, ohne laufende Aufgaben zu unterbrechen.
- [x] Agentenpräferenz unverändert aus dem Ticket weitergeben; Auswahl im Worker.
- [x] Startprüfung gegen Jira/Git, lokale Sicherung, Bestätigung und Zustandsupdates
  verbinden. Erneute Zustellung startet keinen zweiten lokalen Lauf.
- [x] Pool-Übernahme auf aktuell freie, geeignete Agentenplätze begrenzen;
  keine Vorratsreservierung. Projektberechtigung und Pausen beachten.

**Abnahme:** Bei verfügbarem Broker und gestoppter Zentralanwendung werden bereits
bereitgestellte Pool-Aufgaben weiter bearbeitet. Ohne Broker funktionieren laufende
und direkt eingereichte lokale Aufgaben; es gibt keine verteilte Neuübernahme.
Eine direkte Aufgabe erscheint nach Wiederverbindung korrekt in der Zentrale.

### M5 — Neustart und Wiederverbindung absichern

Kontrollierter Dispatcher-Wechsel ist bei erreichbaren Projekt-Workern und einer
abgeglichenen Queue (wartend/abgeschlossen) möglich. Ein neuer Dispatcher wird
erst nach Snapshot-Prüfung, Rollen-/Sessionwechsel und bestätigter neuer Epoche
aktiviert. Es gibt keine automatische Wahl und keinen Wechsel bei unklarer Quelle.

- [x] Alte lokale Aufträge zunächst ohne Agentenstart laden und Zuständigkeiten
  mit den aktuellen Informationen abgleichen.
- [x] Neue Ausführungskennungen bei Übernahme berücksichtigen; alte Meldungen
  überschreiben keine neuere Ausführung.
- [x] Automatische Neuverteilung nach 15 Minuten ab aktueller Last-Will-Meldung
  nur ohne feste Worker-Bindung umsetzen; manuelles vorzeitiges Anstoßen und
  ausdrückliches manuelles Umverteilen fest gebundener Aufgaben jeweils mit
  Jira-/Git-Abgleich ermöglichen.
- [x] Abschluss anhand des Merge in den projektspezifischen Integration-Branch
  prüfen; Branch, Push, Agentenerfolg oder Jira Done allein genügen nicht.
- [x] Bereits weitergegebene oder abgeschlossene Aufgaben lokal nicht fortsetzen.
  Unklare Fälle angehalten und wiedergefundene Änderungen erhalten lassen.

**Abnahme:** A fällt aus, B übernimmt und arbeitet weiter; A kommt zurück und
startet den alten Auftrag nicht erneut. Derselbe Test gilt nach bloßer
Wiederverbindung. Ohne ausreichende Abgleichinformationen bleiben betroffene alte
Aufgaben angehalten; die direkte Annahme frischer lokaler Aufgaben bleibt möglich.

### M6 — Handoff, Pool-Rückgabe und Worker-Pause

- [x] Verdichtete lokale Handoffs bei Änderungen alle 60 Sekunden nur an die
  Zentrale übertragen und dort dauerhaft speichern; bei Pause oder Übergabe
  zusätzlich sofort senden, ohne Git-Push pro MQTT-Aktualisierung.
- [x] Handoff offener und pausierter Aufgaben erhalten; nach Abschluss spätestens
  nach 14 Tagen oder früher bei erkanntem Jira-Status Done entfernen.
- [x] Geänderte Code-Stände alle 15 Minuten und unmittelbar bei Übergabe oder
  Abschluss im Aufgabenbranch sichern; unveränderte Stände nicht erneut pushen.
- [x] Geplante Übergabe mit angehaltenem Agenten, konsolidiertem Handoff,
  bestätigtem Git-Push und eindeutigem Commit für den Zielworker umsetzen.
- [x] Rückgabe in den Pool und gezielte Übergabe mit derselben Sicherung behandeln.
- [x] Normale Pause, ausdrückliche Aktivierung und „Bereit zum Beenden“ lokal und
  zentral anbieten; Pause über Neustarts erhalten.
- [x] Force-Pause mit lokalem Standalone-Handoff beziehungsweise priorisierter
  zentraler Übergabe und der Möglichkeit zum weiteren Pausieren anbieten.

**Abnahme:** Kein Zielworker startet vor gesicherter Freigabe. Ein fehlgeschlagener
Push lässt die Übergabe ausstehend. Ein pausierter Worker holt keine neuen Jobs.
Ein Broker-Ausfall verliert weder lokale Handoffs noch ausstehende Meldungen.
Bei spontanem Ausfall ist der verfügbare Stand als letzter gesicherter Stand
kenntlich; nicht gepushter Code wird nicht als vorhanden ausgegeben.

### M7 — Konflikthinweise und geringe Anbieterlast

- [x] Verdachtsfälle aus MQTT, Jira und Git von normaler laufender Bearbeitung
  unterscheiden und mit vorhandenen Belegen anzeigen.
- [x] Schließbares Hinweisfenster, wieder auffindbare Konfliktinformation und
  Vermeidung wiederholter Popups für denselben unveränderten Fall umsetzen.
- [x] Zugriffe messen, UI aus lokalen Daten bedienen, Ticketdaten wiederverwenden
  und Git-/Jira-Operationen begrenzen und bündeln.

**Abnahme:** Schließen funktioniert, ohne Arbeit zu verändern oder den Konflikt
auf anderen Oberflächen zu quittieren. Ein UI-Refresh erzeugt keine externen
Git-/Jira-Abfragen. Simulierte Limits führen zu Wartezeiten statt Retry-Schleifen.
Die Tests weisen die Zahl externer Operationen pro typischem Ablauf aus.

### M8 — Migration und Gesamtabnahme

- [x] Migrationsentscheidung vom 16.11.2026 umsetzen: neue Installationen leer
  beginnen, bisherigen Aufgabenstand und laufende Altinstanzen unverändert
  behalten. Keine automatische Projekt-/Aufgabenübernahme.
- [x] Dokumentation und Pakete für Node und Docker an isolierten realistischen Installationen
  prüfen. Docker-Startweg bleibt Compose; kein zusätzlicher Starter-Wrapper.
- [ ] Einrichtung, Login und Proxy-Betrieb einschließlich tatsächlicher Env- und
  Secret-Pfade im Zusammenspiel mit der neuen Architektur testen.
- [x] Die folgenden Betriebsszenarien durch isolierte Kern- und Integrationstests
  abdecken. Zielabnahme auf dem Zentralhost und mit echten Benutzeranmeldungen bleibt separat offen.

**Abnahme-Szenarien:**

| Szenario | Erwartung |
|---|---|
| Reiner Standalone ohne Broker | Vollständig lokal bedienbar |
| Direkter Auftrag am gekoppelten Worker | Lokal gestartet, zentral korrekt sichtbar |
| Projektpool mit mehreren Workern | Geeignete freie Kapazität wird genutzt |
| Feste Worker-Zuweisung | Kein anderer Worker übernimmt |
| Zentralanwendung gestoppt | Broker und vorhandene Pool-Verteilung arbeiten weiter |
| Broker gestoppt | Lokale Arbeit möglich, keine neue Pool-Übernahme |
| Worker-IP geändert | Identität und Zuordnung bleiben erhalten |
| Worker kehrt vor Ablauf von 15 Minuten zurück | Abgleich statt unnötiger Neuverteilung |
| Worker bleibt länger als 15 Minuten ausgefallen, Aufgabe ohne feste Bindung | Automatische geprüfte Neuverteilung |
| Fest gebundener Worker bleibt ausgefallen | Aufgabe wartet unabhängig von der Frist auf ihren Worker |
| Fest gebundene Aufgabe manuell umverteilen | Ausdrückliche Änderung der Bindung und geprüfte Übergabe |
| Neuverteilung vor Fristablauf manuell angefordert | Gleiche Prüfungen, verkürzte Wartezeit |
| Worker kehrt nach Übernahme durch B zurück | Keine Fortsetzung der alten Ausführung |
| Normal/Force pausieren und neu starten | Pause bleibt erhalten; Handoff geht nicht verloren |
| Fehler bei Git-Push | Keine ungesicherte Freigabe |
| Veraltete/mehrfach zugestellte Meldungen | Kein Rückschritt und kein zweiter Lauf |
| Möglicher Konflikt, Hinweis schließen | Ausblendung ohne automatische Arbeitsänderung |
| Provider liefert Rate-Limit | Begrenzte Wiederholung unter Beachtung der Wartezeit |

## Technische Entscheidungen und verbleibende Ausarbeitung

- Technische Details der Mosquitto-Konfiguration und der Begrenzung einzelner
  Suchläufe. Mosquitto, dauerhafte Datenablage, individuelle Worker-Zugänge und
  ausschließlich manuelle Netzwerksuche sind festgelegt. Standardports:
  Zentrale 4710, Worker 4711, Assistent 4712, MQTT/TLS 4713.
- M1 legt einen dauerhaft zugeordneten Queue-Dispatcher pro Projekt auf einem
  Worker fest, mit lokalen transaktionalen Übernahmen, zentral vorgegebenen
  Verteilungsregeln und globalem Kapazitätskonto pro Worker. So benötigen bereits
  bereitgestellte Pool-Aufträge keine laufende Zentralanwendung. Bei
  Dispatcher-Ausfall warten neue Pool-Übernahmen bis zum kontrollierten Abgleich;
  keine automatische Worker-Wahl und kein zusätzliches verteiltes Sperrsystem.
  Umsetzung und Fehlerfalltests sind in M4/M5 enthalten; ein unklarer Dispatcher
  bleibt gesperrt, statt still ersetzt zu werden.
- Technischer Nachweis des Merge einer Aufgabe in den Integration-Branch; dieser
  Merge ist das festgelegte Abschlusskriterium. Automatische Neuverteilung nach
  15 Minuten und manuelles
  vorzeitiges Anstoßen sind festgelegt. Feste Worker-Bindungen dürfen nur auf
  ausdrückliche manuelle Aufforderung geändert werden. Last Will allein ist kein
  Nachweis eines beendeten Agenten.
- Aufrufbudgets und Speicherdauer der UI-Quittierung. Gemeinsame Git-/Jira-Budgets
  werden bei erreichbarer Zentrale koordiniert. Entscheidung vom 16.11.2026:
  bei fehlender gemeinsamer Budgetsteuerung lokal mit Backoff weiterarbeiten;
  während Netztrennung keine strikt globale Limitgarantie. Eine dauerhafte
  Statushistorie ist nicht vorgesehen. Handoff bleibt für offene und pausierte Aufgaben erhalten;
  nach Abschluss maximal 14 Tage, bei erkanntem Jira-Status Done früher entfernen.
  Die Sicherungstakte sind festgelegt:
  MQTT-Handoff alle 60 Sekunden bei Änderungen und sofort bei Pause oder Übergabe;
  Git bei Änderungen alle 15 Minuten und unmittelbar bei Übergabe oder Abschluss.
- Technische Konfliktbehandlung bei Übernahme lokaler Projekte in die zentrale
  Verwaltung. Die Zuständigkeit ist festgelegt: gemeinsame Projekteinstellungen
  zentral, lokale Pfade und Zugangsdaten beim Worker, Standalone-Projekte lokal.
  Keine stillen Zusammenführungen.
- Software-/Container-Updates sind vom Austausch von Status- und
  Konfigurationsupdates zu trennen und nicht automatisch Teil dieses ersten Umbaus.
