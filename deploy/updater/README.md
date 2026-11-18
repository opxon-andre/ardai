# Stable-Updates über die Weboberfläche

Zentrale und Worker verwenden dasselbe Image. In den Beispielen stehen
`registry.example.org/ardai` und die Hostnamen und Pfade für die eigenen
Werte. Bei einer erneuten Installation des Host-Dienstes das bisherige
Image-Repository über `--repository` angeben.
`stable` bezeichnet den freigegebenen Stand, `latest` den neuesten, eventuell
experimentellen Stand. Jedes veröffentlichte Image erhält zusätzlich einen
festen Versions-Tag, beispielsweise `2026.11.17-r6`. Die UI bietet ausschließlich
`stable` an und installiert dessen zuvor geprüften Digest.

## Einmalige Einrichtung je Host/Stack

Voraussetzungen: Linux/WSL mit systemd, Python 3, Docker mit Compose und ein
bereits eingerichteter Stack. Als Docker-Benutzer ausführen. Die bisherige Compose-
Projektkennung wird aus dem vorhandenen Container gelesen; sie wird nicht ersetzt.
Die Dateien `.env`, `compose.yaml` und alle Installationsdaten bleiben bestehen.
Die Anwendung muss einmalig auf eine Version mit Update-UI und Update-Protokoll
gebracht werden. Bestehende r3/r4-Instanzen besitzen dieses Protokoll noch nicht.
Diesen ersten Austausch wie bisher nach dem Auslaufen der Aufgaben ausführen.

Der Dienst verwendet die Docker-Anmeldung des ausführenden Benutzers auf dem jeweiligen Host:

```bash
docker login registry.example.org
```

Keine Registry-Passwörter in ardai, Compose oder der Web-UI eintragen. Bei einem
Credential-Helper muss dieser auch ohne interaktive Desktop-Sitzung nutzbar sein.
Registry und Docker-Socket werden nur vom Host-Dienst verwendet; die Anwendung
spricht mit ihm über einen Unix-Socket mit Modus 0600 im eigenen Volume.
Ein direkter Docker-Socket-Mount in den Anwendungscontainer ist nicht nötig.

### Lokaler Worker

Im aktuellen ardai-Quellverzeichnis:

```bash
python3 deploy/updater/install.py --repository registry.example.org/ardai --root /srv/ardai/worker --role worker --api-url http://localhost:4711
```

Der Installer bereitet nur Dateien vor. Anschließend die von ihm ausgegebenen
`sudo install`- und `systemctl`-Befehle ausführen. Er startet weder den Worker
noch andere Anwendungscontainer neu. Der Dienstname enthält den tatsächlichen
Compose-Projektnamen, zum Beispiel `ardai-update-ardai-worker.service`.

### Zentrale auf dem Zentralhost

Das Verzeichnis `deploy/updater` ohne Secrets zum Zentralhost übertragen, etwa:

```bash
scp -r deploy/updater operator@central-host.example.org:/srv/ardai/central/updater-install
```

Auf dem Zentralhost als Docker-Benutzer:

```bash
python3 /srv/ardai/central/updater-install/install.py --repository registry.example.org/ardai --root /srv/ardai/central --role central --api-url https://central-host.example.org:4710
```

Wieder die ausgegebenen Befehle ausführen. HTTPS wird direkt über Loopback am
veröffentlichten Port geprüft, mit dem Zertifikatsnamen `central-host.example.org` und der vorhandenen
`tls/ca.crt`. Der HTTP-Host bleibt die öffentliche Adresse `ardai.example.org`. Der Reverse Proxy ist nicht Teil des Updates. Bei einem abweichenden
Host-Port die URL entsprechend anpassen. Die Zentrale wird weiterhin vom Betreiber
bereitgestellt; das lokale Einrichten des Workers verändert den Zentralhost nicht.

Programm, aufgelöste Compose-Konfiguration und Status/Sicherungen liegen außerhalb
des Anwendungs-Volumes unter
`/home/operator/.local/share/ardai-updater/<Compose-Projekt>-<Dienst>/`.
Die Sicherungen liegen dort unter `state/<Update-ID>/`. Die Anwendung erhält
nur den Unix-Socket unter `<Installation>/private/updates/control.sock`.
Verzeichnisse haben Modus 0700, private Dateien 0600. Der Host-Dienst verwendet
seine eigene eingefrorene Compose-Konfiguration und einen Image-Override. Dadurch
können Änderungen innerhalb des Container-Volumes keine anderen Dienste,
Host-Mounts oder Docker-Befehle für den Updater freischalten. Nach beabsichtigten
Änderungen an Compose oder seiner Umgebung den Installer erneut aufrufen und
den Host-Dienst neu starten; die Anwendungscontainer bleiben dabei unberührt.

Der Installer übernimmt Benutzer, Docker-Pfad, Credential-Verzeichnis und PATH
aus der aufrufenden Umgebung. Für getrennte Compose-/Datenverzeichnisse zusätzlich
`--stack /pfad/zur/compose-datei` angeben.

## Nutzung

Im eigenen Konfigurationstab (**Worker** bzw. **Zentrale**) **Auf Updates prüfen**
wählen. Danach zeigt ardai installierte und verfügbare Version. **Stable-Update
installieren** bestätigen. Der Ablauf:

1. Den bereits geprüften Registry-Digest herunterladen; ein inzwischen anders
   gesetztes `stable` verändert den laufenden Vorgang nicht.
2. Eine dauerhafte Update-Sperre setzen. Der normale Pausenzustand bleibt
   unverändert; auch eine parallele Betreiber-Pause wird nicht überschrieben.
3. Laufende Aufgaben ohne Zwangsabbruch fertig werden lassen. Offene
   Agentenanmeldungen müssen vorher abgeschlossen oder abgebrochen werden.
4. Ausschließlich den Anwendungsdienst stoppen, SQLite konsistent sichern und
   `.env`/Compose sichern. Broker und andere Stacks bleiben in Betrieb.
5. Nur `ARDAI_IMAGE` in der bestehenden `.env` auf den konkreten Digest setzen.
   Den eigenen Anwendungscontainer mit `--no-deps --no-build --pull never`
   ersetzen. Die Digest-Festlegung gilt auch bei späteren manuellen Compose-Starts.
6. Authentifizierte API, Rolle, Containerstatus und tatsächliche Image-ID prüfen.
   Erst danach die Update-Sperre entfernen. Die UI kommt automatisch zurück.

Bei fehlgeschlagenem Start wird das lokal festgehaltene alte Image gestartet.
Der aktuelle Aufgabenstand wird dabei **nicht auf eine ältere Datenbanksicherung
zurückgesetzt**: So bleiben inzwischen bestätigte MQTT-Meldungen erhalten.
Automatische Updates sind deshalb nur für Releases mit Update-Protokoll 1 und
kompatiblem Zustandsformat 1 zugelassen. Eine nicht rückwärtskompatible Migration
benötigt einen gesonderten manuellen Upgrade-Ablauf und darf nicht als Format 1
veröffentlicht werden. Die private SQLite-Sicherung ist für manuelle Wiederherstellung,
nicht für einen automatischen Datenverlust beim Image-Rollback.

Der Updater hält einen exklusiven Host-Lock und bearbeitet je Stack nur einen
Vorgang. Nach einem Dienst-/Host-Neustart stellt er ein unterbrochenes Update
wieder her. Hat die Anwendung die Sperre bereits erfolgreich entfernt, wird sie
nicht erneut neu gestartet. Vor einem problematischen Rollback bleibt die Sperre
bestehen und der Status verlangt eine Wiederherstellung auf dem Host.

## Fehler und manuelle Wiederherstellung

`systemctl status` und `journalctl -u <Dienstname>` auf dem jeweiligen Host prüfen.
Bei Registry-Problemen `docker login registry.example.org` erneuern und
in der UI erneut prüfen. Der Dienst läuft als Docker-Benutzer, nicht als root.

Falls eine automatische Wiederherstellung scheitert, den Updater zunächst stoppen.
Die private Datei `state/status.json` im Host-Dienstverzeichnis nennt `rollback`, `backup`, `previousId` und `jobId`.
Das dort genannte Rollback-Image lokal prüfen. Dann ausschließlich den eigenen
Anwendungsdienst mit diesem Image starten. Beispiel für den Worker:

```bash
python3 - <<'PY'
import json
from pathlib import Path
# Den vom Installer ausgegebenen Compose-Projektnamen verwenden.
state_file = Path.home() / '.local/share/ardai-updater/ardai-worker/state/status.json'
state = json.loads(state_file.read_text())
print('Rollback-Image:', state['rollback'])
print('Sicherung:', state['backup'])
PY
```

Vor einer manuellen Änderung am Aufgabenstand eine weitere Sicherung anlegen.
Die SQLite-Datei nicht blind aus einem älteren Snapshot ersetzen. Nach Behebung
den Host-Dienst wieder starten; er nimmt die gespeicherte Wiederherstellung auf
und entfernt erst nach erfolgreicher Prüfung seine eigene Update-Sperre.
Rollback-Images und private Sicherungen werden nicht automatisch gelöscht.

## Releases veröffentlichen

Aus dem getesteten Quellstand als Benutzer mit Push-Recht:

```bash
docker login registry.example.org
npm test
python3 deploy/publish-image.py --repository registry.example.org/ardai --version 2026.11.17-r6 --stable
```

Das Skript baut ein gemeinsames Image mit festgelegten Basis-/CLI-Versionen aus
`deploy/worker/.env`, prüft den CLI-Start und veröffentlicht Versions-Tag, `latest`
und mit `--stable` zusätzlich `stable`. Ohne `--stable` bleibt die UI-Freigabe
unverändert. `--build-only` baut nur für lokale Abnahmetests und veröffentlicht
nichts. Bereits vorhandene Versions-Tags werden nicht überschrieben. Die Registry
sollte feste Versions-Tags ebenfalls gegen Überschreiben schützen.

OCI-Labels enthalten Release-Version, einen Hash des tatsächlichen Quellinhalts,
Update-Protokoll und Zustandsformat. Dadurch sind auch noch nicht committete,
getestete Quellstände eindeutig zuordenbar. Ein experimenteller Stand lässt sich
weiterhin außerhalb der UI über `latest` oder einen festen Tag installieren.

Docker-Hintergrund: [Registry-Anmeldung](https://docs.docker.com/reference/cli/docker/login/),
[gezielter Compose-Austausch](https://docs.docker.com/reference/cli/docker/compose/up/).

Für den ersten Wechsel von einer laufenden r3/r4-Instanz:
[konkrete Befehle für Worker und Zentrale](FIRST_UPDATE.md).
