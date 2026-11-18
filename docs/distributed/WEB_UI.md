# Oberfläche für Zentrale und Worker

Die Installation verwendet dieselbe Seitennavigation, das Berichts-CSS, die
Aufgabentabelle, Sortierung und Aufgabendetails wie der bisherige Projektbetrieb.
Die bestehende Oberfläche des Projektbetriebs bleibt erhalten. Der neue
Installationsmodus ergänzt die Tabs **Zentrale** und **Worker**:

- **Steuerung:** Aufgabenübersicht und Aufgabenaktionen; Konfigurationen liegen
  in den dafür vorgesehenen Tabs. Die Unteransichten Übersicht, Aufgaben,
  Fragen, Tests und Verlauf behalten ihre Gestaltung.
- **Anforderungen:** neue Aufträge je Projekt einreichen. Der bisherige
  projektgebundene Refinement-Chat ist damit nicht automatisch auf eine
  projektübergreifende Installation übertragen; hier wird der bereits verfügbare
  Installations-Auftragseingang verwendet.
- **Instanzen:** Zugang zu Zentrale und Worker-Verwaltung.
- **Zentrale:** gemeinsame Projektdefinitionen. Auf gekoppelten Workern führt
  der Navigationseintrag direkt zur öffentlichen Zentraladresse.
- **Worker:** auf der Zentrale die verbundenen Worker und ihre Projektzuweisungen;
  auf einem Worker dessen Adresse, lokale Projektvorbereitung und Kapazität.
- **Hilfe:** kurze Erläuterung der Ansichten und des ersten Projektablaufs.

Lokale Projektvorbereitung: Projekt wählen, Repository und Zugänge auswählen,
Git-Autor angeben, Agenten auswählen und vorbereiten. Die Anmeldung erfolgt
direkt im Worker-Tab unter **Agenten auf diesem Worker anmelden**. Bestehende Repositorys sind weiterhin
über eine eingeklappte erweiterte Zuordnung nutzbar. Git-Autor und Anmeldung
sind ausdrücklich getrennt erklärt.

## Worker-Adressen

Worker übermitteln ihre Webadresse als optionales `webUrl` in der bestehenden
MQTT-Kapazitätsmeldung. Die Zentrale validiert HTTP(S), verbietet Zugangsdaten,
Query und Fragment und übernimmt die Adresse mit dem Revisionsstand der Meldung.
Online-Worker werden als Links ohne Login-Token angeboten; am Ziel gilt dessen
normale Anmeldung. Offline-Worker bleiben ohne klickbaren Zugangslink sichtbar.

Priorität: lokale Einstellung aus der Worker-Web-UI, danach
`ARDAI_WORKER_PUBLIC_URL`, danach automatische Erkennung. Node-Betrieb meldet
standardmäßig `http://localhost:4711/`. Bei Containern wird nur eine eindeutige
private LAN-Adresse verwendet. Reine Bridge-Adressen werden nicht als Host-IP
ausgegeben. Bei Docker Desktop/WSL oder mehreren Netzen die vom Browser aus
erreichbare Host-IP oder einen DNS-Namen manuell eintragen. Portweiterleitung
und Firewall bleiben Sache des Hosts.

Die manuelle Einstellung bleibt in der Worker-Datenbank gespeichert und wird
ohne Neustart gemeldet. Auch die Host-Freigabe wird direkt aktualisiert. Es wird
keine beliebige Host-Kopfzeile freigegeben und keine TLS-Prüfung abgeschaltet.
Die öffentliche Zentraladresse wird beim Koppeln und bei der MQTT-Bestätigung
gespeichert. `ARDAI_CENTRAL_PUBLIC_URL` ist ein optionaler Verweis für bereits
gekoppelte ältere Installationen.

## Vorlagen und Deployment-Hilfe

Projektvorlagen können als JSON-Dateien im lokalen Installationsverzeichnis
`examples/` hinterlegt werden. Sie werden beim Start nicht automatisch als
Projekte angelegt. Das Entfernen einer Vorlage entfernt kein angelegtes Projekt.

Auf der Zentrale enthält der Worker-Tab den aufklappbaren Abschnitt **„Wie ein
neuer Worker deployed wird“**. Er trennt zusammenhängende Befehle für Worker,
Einladung auf dem Zentralhost und Kopplung von den nötigen manuellen Einstellungen.
Die Anleitung setzt den passenden aktuellen Quellstand voraus; sie verweist
nicht auf ein vermeintlich bereits veröffentlichtes Image. Neue Pakete enthalten
keine Zentraldatenbank oder automatisch kopierte Secrets.

## Mehrere MCP-Zugänge pro Instanz

Im eigenen Konfigurationstab enthält jede Instanz den Bereich **MCP-Zugänge
dieser Instanz**. Tokens bekommen eine Bezeichnung und werden dort eingegeben
oder vor dem Speichern zufällig erzeugt. Der Wert wird nur zur Prüfung übertragen
und als SHA256-Prüfsumme gespeichert. Listen, Status und Protokolle enthalten
keinen lesbaren Token. Jeder Zugang berechtigt für die ganze Instanz; mehrere
Clients können gleichzeitig getrennte Tokens verwenden.

Löschen widerruft genau diesen Zugang sofort. Web-Anmeldung und andere Tokens
bleiben gültig. Auch der letzte API-Token kann gelöscht werden; die Anmeldung
an der Weboberfläche funktioniert weiterhin. Ohne gültigen Token antwortet
`/mcp` mit 401. Bereits konfigurierte Datei-/Umgebungs-Tokens werden einmalig
importiert und sind ebenfalls in der UI löschbar. Der Import-Merker verhindert,
dass sie bei einem Neustart wieder aktiviert werden. Bestehende Secret-Dateien
werden nicht geändert. Nur eine ausdrückliche erneute Eintragung aktiviert
einen gelöschten Wert wieder.

## Lokales Projekt an die Zentrale übertragen

1. Am gekoppelten Worker im Tab **Worker** unter **Lokales Projekt an die
   Zentrale übertragen** das Projekt auswählen und die Übertragung anfragen.
2. Auf der Zentrale im Tab **Zentrale** unter **Projekte von Workern übernehmen**
   die Anfrage prüfen und annehmen oder ablehnen.
3. Bei Annahme wird dieselbe Projekt-ID zentral verwaltet und automatisch dem
   bisherigen Worker zugewiesen. Für zentrale Pool-Aufträge anschließend die
   Aufgabenverteilung auf einem zugewiesenen Worker einrichten.

Übertragen werden nur die gemeinsamen Einstellungen, keine Klone, lokalen
Pfade, Secrets oder Agentenanmeldungen. Laufende Ausführungen, Aufgaben und
lokale Bindings bleiben auf dem Quellworker. Lokale Aufgaben werden dabei nicht
in neue Pool-Aufträge umgeschrieben. Der Worker erhält die zentrale Definition
dauerhaft über MQTT; die Kopplung muss nicht neu eingerichtet werden.

Bis zur Entscheidung bleiben gemeinsame Einstellungen auf dem Worker gegen
Änderungen gesperrt. Lokale Ausführungen dürfen weiterlaufen. Eine Ablehnung
hebt die Änderungssperre wieder auf. Gleiche Namen führen nicht zur Verschmelzung;
eine bereits vorhandene Projekt-ID wird nicht überschrieben. Netzunterbrechungen
verlieren die persistente Anfrage nicht. Entkoppeln beziehungsweise Widerrufen
der Kopplung während einer offenen Übertragung wird bis zum Abschluss verweigert.


## Agentenanmeldung am Worker

Im Worker-Tab lassen sich Codex und Claude unabhängig vom ausgewählten Projekt
anmelden. Codex verwendet standardmäßig die normale ChatGPT-Browser-Anmeldung.
Falls der Browser nach dem Login die Rücksprung-Adresse unter
`http://127.0.0.1:1455/auth/callback` nicht erreicht, die vollständige Adresse
in das dafür vorgesehene Passwortfeld der Worker-UI einfügen. Der Worker
prüft die Zuordnung zur laufenden Anmeldung und leitet ausschließlich Code
und State an seine lokale CLI weiter. Es werden keine zusätzlichen Ports
veröffentlicht. Gerätecode und API-Key bleiben eingeklappte Alternativen.
Bei Claude den Link öffnen, beim Anbieter anmelden und den dort angezeigten
Code in der Worker-UI bestätigen. Die Oberfläche wartet auf die Bestätigung
der lokalen CLI. Während der Anmeldung startet sie selbst keinen Auftrag.
Bereits wartende Aufgaben können nach erfolgreicher Anmeldung regulär anlaufen.

Die Anmeldung gilt standardmäßig für alle Projekte dieses Workers, die den
Agenten aktiviert haben. Die Zugangsdaten liegen im persistenten Worker-Volume
unter `agent-environments/_worker/codex` bzw. `agent-environments/_worker/claude`.
Es werden keine Anmeldungen des Hosts importiert oder an die Zentrale bzw.
andere Worker übertragen. Bestehende separate Projektanmeldungen unter
`agent-environments/<Projekt-ID>/<Agent>` haben weiterhin Vorrang. Ohne
Worker-Anmeldung bleiben die bisherigen getrennten Arbeitsumgebungen bestehen.
Projektkonfigurationen, Arbeitskopien und Aufgaben bleiben getrennt.

Anmeldelinks und Gerätecodes werden nur während des Vorgangs angezeigt, nicht
in der Datenbank oder in Protokollen gespeichert. Ein Vorgang kann abgebrochen
werden und endet nach spätestens zehn Minuten; beim Beenden des Workers wird
der Anmeldeprozess ebenfalls beendet. Gleichzeitiges erneutes Klicken startet
keinen zweiten Vorgang für denselben Agenten. Die UI zeigt nach einem Neustart,
ob eine Anmeldedatei hinterlegt ist; eine vom Anbieter abgelaufene Sitzung
kann eine erneute Anmeldung erfordern. CLI-Befehle bleiben als eingeklappte
Alternative bei der Projektvorbereitung erhalten und verwenden ebenfalls den
Worker-Zugang.


## Stable-Updates

Im eigenen Konfigurationstab wird der Update-Status des lokalen Host-Dienstes
angezeigt. „Auf Updates prüfen“ lädt ausschließlich den Tag `stable` aus dem konfigurierten Image-Repository.
Die Installation verlangt den zuvor angebotenen Digest, pausiert neue Starts
und lässt laufende Aufgaben fertig werden. Die Oberfläche ist während des
Containerwechsels kurz nicht erreichbar. Ein Neustart des Browsers oder
Anwendungscontainers unterbricht den externen Host-Dienst nicht. `latest`
wird nie über die UI angeboten. Einrichtung und Rollback:
[Updater-Anleitung](../../deploy/updater/README.md).


### Codex mit API-Key

Im Worker-Tab den OpenAI API-Key im Passwortfeld eingeben und „Mit API-Key
anmelden“ wählen. Der Worker übergibt ihn ausschließlich über stdin an
`codex login --with-api-key`. Die CLI speichert den Zugang in ihrem privaten
Worker-Verzeichnis; die Datei hat Modus 0600. Der Key erscheint weder im
Status noch in der Installationsdatenbank oder in ardai-Protokollen. Bestehende
Projektanmeldungen behalten Vorrang. Das Speichern bestätigt keine API-Berechtigung;
der tatsächliche Zugriff wird bei der Ausführung geprüft. API-Nutzung läuft
über das OpenAI-API-Konto. Die alternative Gerätecode-Anmeldung erfordert eine
Freigabe in den ChatGPT-Sicherheitseinstellungen.


### Vorhandene ChatGPT-Anmeldung übernehmen

Eine bestehende `auth.json` kann auf ausdrücklichen Wunsch des Betreibers
als privater Worker-Zugang unter `agent-environments/_worker/codex/.codex/auth.json`
hinterlegt werden (Modus 0600). Die Originaldatei wird dabei nicht verändert.
Dies ist keine automatische Übernahme beim Start. Eine solche Datei enthält
ChatGPT-Tokens und darf nicht über Chat, Tickets oder Protokolle übertragen
werden. `codex login status` bestätigt die lokal erkannte Anmeldeart; die
tatsächliche Berechtigung und gegebenenfalls Token-Erneuerung prüft die CLI
bei der Nutzung. Eine neue Datei wird künftig durch „Mit ChatGPT anmelden“
in der Worker-UI erzeugt.
