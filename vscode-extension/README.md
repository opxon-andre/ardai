# ardai Control für Visual Studio Code

Native Erweiterung für ardai-Zentralen und einzelne Worker: Baumansichten für Aufgaben und Instanzen, schreibgeschützte Aufgabendetails im Editor und native Dialoge für alle Aktionen. Die Erweiterung verwendet keine Webviews und startet oder beendet keine ardai-Server.

## Installation

Die Datei `dist/ardai-control-0.2.0.vsix` in VS Code über **Erweiterungen → … → Aus VSIX installieren …** auswählen. Alternativ:

```sh
code --install-extension ardai-control-0.2.0.vsix
```

Voraussetzung ist VS Code ab 1.95 und ein vertrauenswürdiges Fenster/Workspace. Die Erweiterung läuft auf der UI-Seite, auch bei Remote/WSL-Fenstern: Die eingegebene Adresse muss vom Desktop aus erreichbar sein.

## Verbinden

1. ardai auf Zentrale/Worker mit dem aktuellen Code betreiben. Im neuen Installationsmodus unter „MCP-Zugänge dieser Instanz“ einen Token eintragen. Bisherige Projektserver verwenden weiterhin `ARDAI_API_TOKEN_FILE` bzw. `ARDAI_API_TOKEN`. Bestehende Arbeit vor einem notwendigen Neustart auslaufen lassen.
2. Das ardai-Symbol in der Aktivitätsleiste öffnen und **Verbinden** wählen (oder `ardai: Verbinden` in der Befehlspalette).
3. Basisadresse inklusive eventuellem Reverse-Proxy-Präfix und API-Token eingeben. Ein abschließendes `/mcp` ist ebenfalls erlaubt. Keine Token-URL der Weboberfläche verwenden.

Die Adresse und Repository-Zuordnung werden im VS-Code-Benutzerspeicher gespeichert, das API-Token in `SecretStorage`. Keine Zugangsdaten gehören in `settings.json`. Beim Trennen der Verbindung wird das gespeicherte Verbindungstoken gelöscht. Beim Wechsel zu einer anderen Adresse bleiben zuvor ausdrücklich gespeicherte Tokens im geschützten Speicher, bis diese Verbindung getrennt wird.

HTTPS-Zertifikate werden regulär geprüft; die Erweiterung deaktiviert keine TLS-Prüfungen. HTTP wird für lokale Netze unterstützt. Zugangsdaten in URLs, Weiterleitungen und Token-Queryparameter werden nicht verwendet.

## Neue Installationsarchitektur

Die Erweiterung erkennt den neuen Installationsmodus automatisch. Sie verbindet
sich mit der Zentrale ohne Projektklon und auch mit einem noch projektlosen
Standalone-Worker. Die Verbindung wird an die Installations-ID gebunden; ein
Projektwechsel oder ein zusätzliches Projekt erfordert keine neue Verbindung.

- Aufgaben bleiben nach Worker gruppiert; Projektname und Projekt-ID erscheinen
  in Zeile und Details. Gleiche Aufgaben-IDs verschiedener Projekte bleiben getrennt.
- **Auftrag einreichen** fragt Projekt, Titel und Beschreibung ab. Auf der Zentrale
  geht der Auftrag an den Projektpool; am Worker wird er direkt lokal eingereicht.
  Für Jira-Bezug, Abhängigkeiten und feste Ziele die Weboberfläche verwenden.
- Wartende Aufgaben lassen sich **pausieren/aktivieren**. Laufende Ausführungen
  erhalten keine irreführenden alten Stop-/Clean-/Archivierungsaktionen.
- Worker können über Kontextmenü oder Befehlspalette normal pausiert und aktiviert
  werden. Eine Pause lässt aktive Arbeit auslaufen; der Befehl bestätigt zunächst
  die gespeicherte Anforderung, der folgende Status den tatsächlichen Zustand.
- **Weboberfläche öffnen** führt ohne Token in der URL zur normalen Anmeldung.
  Dort das erste Projekt anlegen, Worker koppeln und Agenten lokal einrichten.
- Die alte Git-Instanzregistry und Peer-API-Tokens werden im neuen Modus nicht benutzt.
  Aktualisieren fragt ausschließlich den lokalen Anzeigestand ab.

Der neue Server benötigt ebenfalls den aktualisierten Code: `distributed serve`
prüft `/mcp` gegen die in der Web-UI verwalteten Instanz-Tokens. Das
API-Token ist vom OIDC-/Browser-Login getrennt und erlaubt die genannten
Installationsaktionen. Die bestehende Datei `secrets/api_token` kann über `ARDAI_API_TOKEN_FILE` einmalig importiert werden;
kein Secret in `.env` oder die VS-Code-Einstellungen schreiben. Konkrete
Container-Images stellt der jeweilige Betreiber bereit.

## Bisheriger Projektmodus

Die folgenden Aufgaben- und Registry-Aktionen gelten weiterhin bei Verbindung
zu einem bisherigen projektgebundenen Server.

### Aufgaben

- Aufgaben sind nach Instanz gruppiert. Status, Agent und Instanz bleiben auch bei identischen Ticket-IDs zugeordnet.
- Ein Klick öffnet Titel, Jira-Size, Epic, Branch, Laufzeiten, Tokenzahlen und die vollständige letzte Notiz in einem schreibgeschützten Editor-Dokument. Die Details aktualisieren sich mit dem Statusabruf.
- Kontextmenüs bieten nur die aktuell möglichen Aktionen: Stoppen, Fortsetzen, Verwerfen (Clean), Archivieren und Wiederherstellen. Dieselben Aktionen sind in der Befehlspalette verfügbar.
- Clean verlangt die Eingabe der Ticket-ID, löscht Task-Branch und ardai-Eintrag und lässt Jira unverändert. Die übrigen Aktionen nennen Ticket und Zielinstanz in einer Bestätigung.
- Statusabrufe erfolgen standardmäßig alle zehn Sekunden. `ardai.refreshSeconds` und `ardai.showArchived` sind die beiden Einstellungen. Über den Filter im Aufgabenbereich lässt sich eine Instanz auswählen.
- Bei Verbindungsproblemen bleibt der letzte Stand sichtbar. Veraltete Daten erlauben keine Ticketaktionen. Zeitüberschreitungen von Schreibbefehlen werden nicht automatisch wiederholt.
- Eine Zentrale liefert ihre gemeinsame Übersicht; bei Verbindung zu einem Worker zeigt die Erweiterung dessen eigene Aufgaben. Weitere registrierte Instanzen können dort verwaltet werden, ihre Aufgaben werden aber erst über eine Zentrale zusammengeführt.

Die Erweiterung übernimmt keine Orchestrierungslogik. Ob Fortsetzen auch einen bisher nicht laufenden Runner startet, richtet sich nach `autoStartRunner` auf dem ausführenden Worker.

### Instanzen verwalten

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

## Aufgaben aus Codex und Claude an ardai delegieren

Ab **0.3.0** richtet die Erweiterung in beliebigen Projekt-Workspaces die
MCP-Verbindungen für **Codex und Claude Code** ein. Das sind die Clients im
Projektworkspace; die Agentenanmeldung auf einem ardai-Worker bleibt davon getrennt.

1. Den gewünschten Projektordner in VS Code öffnen und **ardai: Verbinden**
   ausführen. Die Zentrale oder einen Worker und dessen Instanz-Token auswählen.
2. **ardai: MCP für Codex und Claude im Workspace einrichten** ausführen
   (auch über das Werkzeug-Symbol in der Instanzansicht erreichbar).
3. Bei mehreren geöffneten Ordnern den Workspace wählen. Optional das zugehörige
   ardai-Projekt auswählen. Vorhandene Projektdefinitionen werden dabei nur gelesen.
4. Codex und Claude neu starten bzw. die MCP-Verbindungen neu laden. Die jeweiligen
   Workspace-/MCP-Freigaben bestätigen. Es werden keine Freigaben automatisch erteilt.

Danach kann beispielsweise die Anforderung **„Delegiere die Umsetzung dieser
Aufgabe an ardai und liefere mir die Aufgaben-ID“** an Codex oder Claude gehen.
Das Projekt muss für die tatsächliche Ausführung bereits in ardai angelegt und
auf einem Worker eingerichtet sein. Die MCP-Einrichtung legt keine Projekte an.
Die Clients können über MCP Projekte und Aufgaben lesen, Aufträge einreichen
und deren Zustand abfragen. Bei gewählter Projektzuordnung erhalten sie die
passende `projectId` als MCP-Kontext. Diese Zuordnung ist eine Arbeitshilfe,
keine zusätzliche Zugriffsbeschränkung des Instanz-Tokens.

Für weitere direkte Verbindungen (etwa Zentrale **und** lokaler Worker) mit der
anderen Instanz verbinden und den Einrichtungsbefehl im selben Workspace erneut
ausführen. Bestehende Verbindungen und andere MCP-Server bleiben erhalten.
Ein Zentralen-Token berechtigt nicht automatisch zum direkten Worker-Zugriff.
Jede Verbindung verwendet genau den Token, der für diese Instanz im Plugin
hinterlegt ist. Für einen anderen Projektworkspace dieselben Schritte verwenden.

### Konfiguration und Zugangsdaten

Die Erweiterung ergänzt die nativen Client-Dateien `.codex/config.toml` und
`.mcp.json`. Bestehende Einträge bleiben erhalten; manuell angelegte gleichnamige
Einträge werden nicht überschrieben. Sicherungen der bisherigen Dateien liegen
privat unter `~/.ardai/mcp-client/backups/`.

Die Projektdateien enthalten **keinen Token und keine absoluten Windows-/WSL-
Benutzerpfade**. Ein kleiner stdio-Adapter liest den Token aus einer Datei im
Benutzerprofil unter `~/.ardai/mcp-client/` und sendet ihn als Bearer-Token an
`/mcp`. Auf Linux/WSL haben diese Zugangsdaten Modus 0600, das Verzeichnis 0700;
auf Windows liegen sie im Benutzerprofil. Die Helferdateien liegen ebenfalls
dort und bleiben bei einem Plugin-Update erreichbar. Es wird kein weiterer
Container, Port oder Hintergrunddienst eingerichtet. Die Verbindung funktioniert
auch, wenn VS Code geschlossen ist.

Beim Ersetzen eines Instanz-Tokens über **Verbinden** aktualisiert die Erweiterung
bereits eingerichtete lokale MCP-Zugänge dieser Adresse. **Verbindung trennen**
löscht auch diesen privaten MCP-Zugang; betroffene Workspace-Einträge bleiben
ohne Zugangsdaten und müssen nach erneutem Verbinden wieder eingerichtet werden.
Der Token auf dem ardai-Server wird dadurch nicht widerrufen. Dafür die Web-UI
verwenden.

Node.js ab Version 18 muss dort im PATH liegen, wo Codex/Claude laufen. Bei WSL
oder SSH die Erweiterung im Remote-Workspace betreiben. Das Plugin bevorzugt
jetzt den Workspace-Extension-Host und verweigert eine Einrichtung aus dem
falschen lokalen UI-Host. Bestehende Aufgabenansichten funktionieren weiterhin
auch ohne MCP-Einrichtung für die Agent-Clients.

Die Konfiguration folgt den nativen Formaten von
[Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) und
[Claude Code](https://code.claude.com/docs/en/mcp).
