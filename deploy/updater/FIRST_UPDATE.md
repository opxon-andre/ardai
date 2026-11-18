# Einmaliger Wechsel von r3/r4 auf Registry-Images

Dieser erste Austausch wird noch auf dem Host ausgeführt. Anschließend stehen
Agentenanmeldung und Stable-Updates in der Weboberfläche bereit. Die Zentrale
wird vom Betreiber auf dem Zentralhost aktualisiert. Diese Anleitung startet nichts
von selbst und verändert keine Projektzuordnungen oder Zugänge.

In den Beispielen Registry, Image-Tag, Benutzernamen, Adressen und Pfade
durch die Werte der eigenen Installation ersetzen.

## 1. Lokaler Worker

Im bisherigen Worker-Tab neue Aufgabenstarts pausieren und warten, bis laufende
Aufgaben fertig sind. Keinen Zwangsabbruch wählen. Danach auf WSL als Docker-Benutzer:

```bash
cd /srv/ardai/worker
docker login registry.example.org
docker pull registry.example.org/ardai:2026.11.17-r6
umask 077
backup="$PWD/private/first-registry-update-$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 0700 "$backup"
cp .env compose.yaml "$backup/"
container_id=$(docker compose --env-file .env -f compose.yaml ps -a -q worker)
rollback_image="ardai-manual-rollback:worker-$(date -u +%Y%m%dT%H%M%SZ)"
docker image tag "$(docker inspect "$container_id" --format '{{.Image}}')" "$rollback_image"
printf '%s\n' "$rollback_image" > "$backup/rollback-image"
docker compose --env-file .env -f compose.yaml stop --timeout 60 worker
python3 - "$backup" <<'PY'
import sqlite3, sys
from pathlib import Path
root = Path.cwd()
with sqlite3.connect(root / 'installation.sqlite') as source, sqlite3.connect(Path(sys.argv[1]) / 'installation.sqlite') as target:
    source.backup(target)
sys.path.insert(0, '/path/to/ardai/deploy/updater')
from daemon import set_image
set_image(root / '.env', 'registry.example.org/ardai:2026.11.17-r6')
PY
docker compose --env-file .env -f compose.yaml up -d --no-deps --no-build --pull never worker
curl --fail http://localhost:4711/healthz
python3 /path/to/ardai/deploy/updater/install.py --repository registry.example.org/ardai --root "$PWD" --role worker --api-url http://localhost:4711
```

Die ausgegebenen `sudo install`-/`systemctl`-Befehle ausführen. Danach
`http://localhost:4711` neu laden. Im Worker-Tab Codex/Claude anmelden, Projekte
prüfen und die vorher gesetzte Worker-Pause aufheben, wenn er wieder arbeiten
soll. Eine vorhandene dauerhafte Pause nicht unbeabsichtigt aufheben.

## 2. Zentrale vorbereiten

Vom aktuellen Quellverzeichnis auf WSL nur die öffentlichen Updater-Dateien
übertragen. Keine lokalen Worker-Daten oder Secrets zum Zentralhost kopieren:

```bash
scp -r deploy/updater operator@central-host.example.org:/srv/ardai/central/updater-install
```

Alternativ enthält das vorbereitete Paket unter `deploy/updater/releases/`
dieselben Dateien ohne Python-Caches. Auf dem Zentralhost als Docker-Benutzer:

```bash
cd /srv/ardai/central
docker login registry.example.org
docker pull registry.example.org/ardai:2026.11.17-r6
umask 077
backup="$PWD/private/first-registry-update-$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 0700 "$backup"
cp .env compose.yaml "$backup/"
container_id=$(docker compose --env-file .env -f compose.yaml ps -a -q central)
rollback_image="ardai-manual-rollback:central-$(date -u +%Y%m%dT%H%M%SZ)"
docker image tag "$(docker inspect "$container_id" --format '{{.Image}}')" "$rollback_image"
printf '%s\n' "$rollback_image" > "$backup/rollback-image"
docker compose --env-file .env -f compose.yaml stop --timeout 60 central
python3 - "$backup" <<'PY'
import sqlite3, sys
from pathlib import Path
root = Path.cwd()
with sqlite3.connect(root / 'installation.sqlite') as source, sqlite3.connect(Path(sys.argv[1]) / 'installation.sqlite') as target:
    source.backup(target)
sys.path.insert(0, str(root / 'updater-install'))
from daemon import set_image
set_image(root / '.env', 'registry.example.org/ardai:2026.11.17-r6')
PY
docker compose --env-file .env -f compose.yaml up -d --no-deps --no-build --pull never central
curl --fail --cacert tls/ca.crt -H 'Host: ardai.example.org' https://central-host.example.org:4710/healthz
curl --fail https://ardai.example.org/healthz
python3 updater-install/install.py --repository registry.example.org/ardai --root "$PWD" --role central --api-url https://central-host.example.org:4710
```

Wieder die ausgegebenen Aktivierungsbefehle ausführen. Broker, bestehende TLS-
Dateien, OIDC-Konfiguration und Secrets werden nicht ersetzt. Anschließend über
Keycloak anmelden und im Zentrale-Tab **Auf Updates prüfen** testen.

## Wenn dieser erste Austausch fehlschlägt

Der automatische Dienst ist erst nach seiner Einrichtung zuständig. In der
jeweiligen Shell enthalten `$backup` und `$rollback_image` die vorherige
Konfiguration bzw. das lokal festgehaltene Image. Nur den betroffenen
Anwendungsdienst zurücksetzen; keine ältere Datenbank blind darüberkopieren.
Beispiel Worker, für die Zentrale `worker` durch `central` ersetzen:

```bash
cp "$backup/.env" .env
cp "$backup/compose.yaml" compose.yaml
ARDAI_IMAGE="$rollback_image" docker compose --env-file .env -f compose.yaml up -d --no-deps --no-build --pull never worker
```

Weitere Updates benötigen diese Befehlsfolge nicht mehr. Dafür gilt die
[Anleitung zur Update-UI und zum Host-Dienst](README.md).
