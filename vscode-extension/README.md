# ardai Control für Visual Studio Code

Native Erweiterung für ardai-Zentralen und einzelne Worker: Baumansichten für Aufgaben und Instanzen, schreibgeschützte Aufgabendetails im Editor und native Dialoge für alle Aktionen. Die Erweiterung verwendet keine Webviews und startet oder beendet keine ardai-Server.

## Installation

Die Datei `dist/ardai-control-0.1.0.vsix` in VS Code über **Erweiterungen → … → Aus VSIX installieren …** auswählen. Alternativ:

```sh
code --install-extension ardai-control-0.1.0.vsix
```

Voraussetzung ist VS Code ab 1.95 und ein vertrauenswürdiges Fenster/Workspace. Die Erweiterung läuft auf der UI-Seite, auch bei Remote/WSL-Fenstern: Die eingegebene Adresse muss vom Desktop aus erreichbar sein.

## Verbinden

1. ardai auf Zentrale/Worker mit dem aktuellen Code betreiben. Der MCP-Zugang muss über `ARDAI_API_TOKEN_FILE` bzw. `ARDAI_API_TOKEN` eingeschaltet sein. Bestehende Arbeit vor einem notwendigen Neustart auslaufen lassen.
2. Das ardai-Symbol in der Aktivitätsleiste öffnen und **Verbinden** wählen (oder `ardai: Verbinden` in der Befehlspalette).
3. Basisadresse inklusive eventuellem Reverse-Proxy-Präfix und API-Token eingeben. Ein abschließendes `/mcp` ist ebenfalls erlaubt. Keine Token-URL der Weboberfläche verwenden.

Die Adresse und Repository-Zuordnung werden im VS-Code-Benutzerspeicher gespeichert, das API-Token in `SecretStorage`. Keine Zugangsdaten gehören in `settings.json`. Beim Trennen der Verbindung wird das gespeicherte Verbindungstoken gelöscht. Beim Wechsel zu einer anderen Adresse bleiben zuvor ausdrücklich gespeicherte Tokens im geschützten Speicher, bis diese Verbindung getrennt wird.

HTTPS-Zertifikate werden regulär geprüft; die Erweiterung deaktiviert keine TLS-Prüfungen. HTTP wird für lokale Netze unterstützt. Zugangsdaten in URLs, Weiterleitungen und Token-Queryparameter werden nicht verwendet.

## Aufgaben

- Aufgaben sind nach Instanz gruppiert. Status, Agent und Instanz bleiben auch bei identischen Ticket-IDs zugeordnet.
- Ein Klick öffnet Titel, Jira-Size, Epic, Branch, Laufzeiten, Tokenzahlen und die vollständige letzte Notiz in einem schreibgeschützten Editor-Dokument. Die Details aktualisieren sich mit dem Statusabruf.
- Kontextmenüs bieten nur die aktuell möglichen Aktionen: Stoppen, Fortsetzen, Verwerfen (Clean), Archivieren und Wiederherstellen. Dieselben Aktionen sind in der Befehlspalette verfügbar.
- Clean verlangt die Eingabe der Ticket-ID, löscht Task-Branch und ardai-Eintrag und lässt Jira unverändert. Die übrigen Aktionen nennen Ticket und Zielinstanz in einer Bestätigung.
- Statusabrufe erfolgen standardmäßig alle zehn Sekunden. `ardai.refreshSeconds` und `ardai.showArchived` sind die beiden Einstellungen. Über den Filter im Aufgabenbereich lässt sich eine Instanz auswählen.
- Bei Verbindungsproblemen bleibt der letzte Stand sichtbar. Veraltete Daten erlauben keine Ticketaktionen. Zeitüberschreitungen von Schreibbefehlen werden nicht automatisch wiederholt.
- Eine Zentrale liefert ihre gemeinsame Übersicht; bei Verbindung zu einem Worker zeigt die Erweiterung dessen eigene Aufgaben. Weitere registrierte Instanzen können dort verwaltet werden, ihre Aufgaben werden aber erst über eine Zentrale zusammengeführt.

Die Erweiterung übernimmt keine Orchestrierungslogik. Ob Fortsetzen auch einen bisher nicht laufenden Runner startet, richtet sich nach `autoStartRunner` auf dem ausführenden Worker.

## Instanzen verwalten

- **Anlegen** trägt Name und Adresse in die gemeinsame Instanzregistry ein. Die verbundene ardai-Instanz committet und pusht die Änderung wie die bestehende Weboberfläche. Es wird keine Maschine oder Serverinstanz provisioniert.
- **API-Token setzen** übergibt das Token einer Gegenstelle an die verbundene ardai-Instanz. Es wird dort in der vorhandenen serverseitigen Tokenablage gespeichert; die Erweiterung speichert diese Peer-Tokens nicht lokal.
- **Entfernen** löscht die Registrierung aus der gemeinsamen Liste. Laufende Server, Aufgaben und Git-Task-Branches bleiben bestehen. Die verbundene Instanz kann nicht über sich selbst entfernt werden. Bereits serverseitig gespeicherte Peer-Tokens werden nicht global gelöscht, weil andere Projekte dieselbe Adresse verwenden können.
- **Aktualisieren** ruft die Registry zusätzlich von Git ab; automatische Statusabrufe lösen keinen Git-Fetch aus.

Für diese Verwaltungsaktionen braucht die verbundene ardai-Instanz Zugriff auf das Git-Remote der Registry. Anmeldung, Host-Freigaben und Netzwerkfreigaben werden weiterhin auf ardai konfiguriert. Die bestehende Verteilung von Aufgaben bleibt auf den Workern erhalten.

## Entwicklung und Paketbau

Keine npm-Laufzeitabhängigkeiten und kein Build-Schritt für JavaScript:

```sh
node --test ../test/vscode-extension.test.mjs
python3 scripts/package.py
code --extensionDevelopmentPath=/absoluter/pfad/ardai/vscode-extension
```

Das Paket wird lokal erzeugt; die Skripte veröffentlichen und installieren nichts. Auf Windows kann der Paketbau alternativ mit `py scripts/package.py` erfolgen.

Die nativen UI-Elemente verwenden die offiziellen [Tree View APIs](https://code.visualstudio.com/api/extension-guides/tree-view), [virtuelle Dokumente](https://code.visualstudio.com/api/extension-guides/virtual-documents) und [SecretStorage](https://code.visualstudio.com/api/references/vscode-api#SecretStorage).
