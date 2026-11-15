# Zentralansicht für ein Projekt

[Projektablage und Migration nach `.ardai/`](PROJECT_LAYOUT.md)


Eine ardai-Instanz kann als reine Zentrale laufen: Sie zeigt Aufgaben mehrerer Worker desselben Git-Repositories und leitet Ticketaktionen an deren Instanzen weiter. Der lokale Scheduler wird nicht gestartet; auch Import- und Refinement-Agenten sind gesperrt. Die vorhandene Aufgabenübertragung zwischen Workern wird nicht verändert.

## Einrichten

1. Die Zentrale in einem eigenen Checkout des betreffenden Projekts betreiben. Alle Worker und die Zentrale müssen dasselbe Git-Remote verwenden; HTTPS- und SSH-Schreibweisen werden abgeglichen. Andere Repositories werden abgelehnt.
2. In der `.ardai/ardai.config.json` der Zentrale ergänzen:

   ```json
   {
     "schemaVersion": 2,
     "central": { "enabled": true, "pollSeconds": 10 }
   }
   ```

   Weitere vorhandene Projekteinstellungen beibehalten. Optional kann ein eigenes `runtimeDir` verwendet werden. Ein bereits laufender lokaler Runner muss vor dem Wechsel regulär beendet sein; der Zentralmodus beendet ihn nicht selbst.
3. In der `.ardai/.ardai.env` der Zentrale eine eigene Kennung setzen, etwa `ARDAI_INSTANCE_ID=central`. Diese Kennung darf keinem Worker entsprechen.
4. In der vorhandenen Seite **Instanzen** die Worker-Adressen und deren API-Tokens hinterlegen. Es gelten dieselbe Instanzliste und dieselbe serverseitige Tokenablage wie bei der Aufgabenübertragung. Der Browser erhält keine Worker-Tokens.
5. Auf den Workern muss der MCP-Zugang über `ARDAI_API_TOKEN_FILE` bzw. `ARDAI_API_TOKEN` aktiv und die Instanz erreichbar sein. Worker benötigen die Version mit `ardai_monitor_snapshot` und `ardai_monitor_action`. Eine ältere Version wird ausdrücklich als inkompatibel angezeigt. Laufende Arbeit vor einem erforderlichen Update/Neustart auslaufen lassen.
6. Die Zentrale mit `ardai serve --no-open` starten. `ardai run`, `work`, lokale Imports und Agentenaufträge sind im Zentralmodus gesperrt.

Zum Fernbetrieb weiterhin die bestehenden Einstellungen für Anmeldung, erlaubte Hostnamen, TLS/Reverse-Proxy und Pfadpräfix verwenden; siehe [CONTAINER.md](CONTAINER.md).

## Anzeige und Bedienung

- Instanzkarten zeigen Erreichbarkeit, Runnerstatus, Zahl laufender Aufgaben und den Zeitpunkt des letzten erfolgreichen Abrufs.
- Die Aufgabenliste enthält die Tickets aller Worker. Unter dem Agentennamen steht die Instanz. Ein Filter begrenzt die Liste und die Sammelauswahl auf eine Instanz.
- Gleiche Ticket-IDs verschiedener Instanzen werden getrennt behandelt. Nach einer Übergabe bleibt der abgegebene Eintrag mit seinem Übergabestatus sichtbar und ohne Aktionen. Es gibt keine automatische Neuzuordnung oder Zusammenführung.
- Stoppen, Fortsetzen, Clean, Archivieren und Wiederherstellen werden an die zugehörige Instanz weitergeleitet. Sammelaktionen werden je Instanz verarbeitet; die Rückmeldung nennt Ergebnisse und Fehler pro Gegenstelle. Es sind nur die für den aktuellen Aufgabenstatus erlaubten Aktionen verfügbar.
- Clean benötigt weiterhin eine ausdrückliche Bestätigung und verändert Jira nicht. Bei Weiterleitung wird das echte Ticket angezeigt, intern wird zusätzlich die Instanz zugeordnet.
- Vor jeder Aktion wird der Projekt- und Aufgabenstatus erneut geprüft; die Worker prüfen die Berechtigung anhand ihres aktuellen Zustands nochmals. Ein angenommener Befehl ist noch kein abgeschlossener Vorgang. Der folgende Statusabruf bestätigt das Ergebnis.
- Ausgefallene Instanzen behalten ihren letzten Stand im Speicher. Er wird als veraltet markiert, und Aktionen sind gesperrt. Nach einem Neustart der Zentrale muss zunächst wieder ein erfolgreicher Abruf erfolgen.
- Steuerbefehle werden bei Zeitüberschreitungen **nicht automatisch wiederholt**. Die Rückmeldung kennzeichnet ein möglicherweise unbekanntes Ergebnis. Zunächst den Zustand prüfen.
- Der Statusabruf erfolgt standardmäßig alle zehn Sekunden; `central.pollSeconds` erlaubt 2 bis 300 Sekunden. Eine Gegenstelle hat für Statusabrufe vier Sekunden, für Steuerbefehle fünfzehn Sekunden Zeit. Langsame Gegenstellen blockieren die übrige Anzeige nicht.

Diese erste Version zeigt Aufgaben einschließlich vorhandener Größen- und Verbrauchsdaten. Remote-Logs, das Beantworten von Fragen, Agentenschalter und eine projektübergreifende Übersicht sind noch nicht Teil der Zentralansicht. Dafür weiterhin die jeweilige Worker-Oberfläche verwenden. Fortsetzen folgt dem vorhandenen Worker-Verhalten: Ohne laufenden Runner wird dieser nur bei `autoStartRunner: true` gestartet.
