# Web-Assistent für die Ersteinrichtung

Die Projektablage wird in [PROJECT_LAYOUT.md](PROJECT_LAYOUT.md) beschrieben.

Der Assistent richtet **ein Projekt pro Installation** ein. Er klont das Projekt,
legt die Konfiguration und Secret-Dateien an, prüft die Einrichtung und startet
nach Bestätigung ardai. Eine Zentrale führt keine eigenen Coding-Agenten aus.

## Auf dem Docker-Host vorbereiten

Die aktuelle `compose.example.yaml` als eigene `compose.yaml` verwenden. Bei einer
bestehenden Installation die Änderungen gezielt übernehmen; die private
Compose-Datei wird durch ein Update nicht ersetzt. Laufende Aufgaben vor einem
Wechsel der Compose-Konfiguration regulär beenden.

```sh
cp compose.example.yaml compose.yaml
cp .env.example .env
id -u
id -g
mkdir -p /absoluter/pfad/ardai
```

In `.env` mindestens `ARDAI_ROOT` (dieser vorhandene absolute Pfad), `ARDAI_UID`,
`ARDAI_GID` und `ARDAI_IMAGE` setzen. Das Image muss diese Version des Assistenten
enthalten; alternativ lokal mit `docker compose build ardai` bauen.
Das Wurzelverzeichnis muss für die gewählte UID beschreibbar sein.
Unterverzeichnisse werden vorbereitet, vorhandene Projektdateien nicht rekursiv
umgechownt. Compose und Assistent verwenden denselben absoluten Host-Pfad.

```sh
docker compose up -d ardai
docker compose logs ardai-setup
```

Fehlt die Projektkonfiguration, enthalten die Logs einen persönlichen Setup-Link
für jede erkannte Netzwerk-IPv4-Adresse auf Port **4712** sowie einen separat
markierten lokalen Link. Den zum Docker-Host passenden vollständigen Link im Browser öffnen. Der
Token wird beim Öffnen in ein HttpOnly-Cookie übernommen und aus der Adresse
entfernt. Den Link wie ein Passwort behandeln.

Für einen entfernten Linux-Host beispielsweise einen SSH-Tunnel nutzen:

```sh
ssh -L 4712:127.0.0.1:4712 -L 4711:127.0.0.1:4711 -L 4710:127.0.0.1:4710 user@host
```

Der Assistent lauscht auf allen Netzwerkschnittstellen auf Port **4712**.
Die Logs enthalten fertige Links für alle erkannten Netzwerk-IPv4-Adressen.
Eine öffentliche Router-Adresse hinter NAT wird nicht automatisch ermittelt. Eine Host-Freigabeliste ist
nicht nötig. Frühere Werte für `ARDAI_SETUP_HOST` und `ARDAI_SETUP_ALLOWED_HOSTS`
werden nicht mehr verwendet. Der Setup-Token bleibt für die Einrichtung nötig.
Bei einer öffentlichen Adresse übernimmt der Assistent auch deren Hostnamen.
Die Anmeldung verwendet anschließend diese Adresse, damit Cookie-Host, Pfad
und HTTPS zusammenpassen. TLS darf am Reverse-Proxy enden; das Backend kann
weiter HTTP verwenden.
Die spätere ardai-Erreichbarkeit wird im Assistenten separat gewählt;
Reverse-Proxy und TLS werden außerhalb des Assistenten eingerichtet.

## Ablauf

1. Zentrale oder Worker, Instanzname und Verzeichnisse wählen. Standardports:
   Zentrale **4710**, Worker **4711**, Assistent **4712**.
2. Git-URL und gegebenenfalls HTTPS-Token angeben. Ein vorhandener eigener Klon
   wird geprüft; er wird nicht zurückgesetzt oder auf einen anderen Branch
   umgeschaltet. Das Repository benötigt einen ersten Commit und `origin`.
   Die Zentrale benötigt denselben Remote wie die Worker für die gemeinsame
   Instanzliste und Projektzuordnung. Sie verwendet dafür automatisch
   `workspace/project`; Verzeichnisfelder werden ausgeblendet und keine
   Agenten-Worktrees angelegt.
3. Worker: beliebig viele Plätze für **Codex** oder **Claude Code** auswählen,
   jeweils mit API-Key oder CLI-Login. Jira ist optional und benötigt URL,
   Konto-E-Mail und API-Token. Die optionale Worker-Initialisierung installiert
   den Hook, erstellt Branches/Worktrees und versucht zu pushen. Zentrale:
   optional Worker samt API-Token hinzufügen; die gemeinsame Instanzregistry
   wird nur nach ausdrücklicher Bestätigung per Commit/Push geändert.
4. Dateien schreiben, dann prüfen. Geprüft werden Konfiguration, Secret-Dateien,
   Git-Lesezugriff, freier Zielport und die gewählten Zugänge. Für API-Keys wird
   die Modellliste abgefragt, ohne Modellgenerierung. CLI-Logins werden lokal
   geprüft. Kontingente und Atlassian-MCP-Zugang bleiben ausdrücklich ungeprüft.
5. Hinweise bestätigen und „OK“ wählen. Dabei wird die Compose-`.env` aktualisiert. Der Assistent zeigt **15 Sekunden** an,
   prüft den gestarteten Dienst und leitet zur Oberfläche weiter. Bei einem
   Fehler bleibt die Diagnose sichtbar und der Start kann erneut angefordert
   werden. Erst nach erfolgreicher Übergabe beendet sich der Einrichtungsdienst.

Interaktive Agenten-Anmeldungen auf dem Docker-Host in einem zweiten Terminal:

```sh
docker compose run --rm --no-deps --entrypoint codex ardai login --device-auth
docker compose run --rm --no-deps --entrypoint claude ardai auth login
```

Die Anmeldung bleibt unter `secrets/home` erhalten. SSH-Git-Zugriff benötigt
vorher dort eingerichtete Schlüssel und bekannte Hosts. Der Jira-REST-Token
ersetzt nicht den Atlassian-MCP-Login der Agenten; dieser bleibt separat nötig.
Die JQL-Eingabe ist ein gespeicherter Einrichtungshinweis, kein Importauftrag.

## Dateien und Sicherheitsgrenzen

Beim bestätigten Start aktualisiert der Assistent die **`.env` neben der
Compose-Datei**: Projektpfad, Netzwerkadresse, Port, Instanzkennung,
Git-Identität und Secret-Dateipfade. Andere Einstellungen und Kommentare bleiben
erhalten; zuvor wird eine private Sicherung angelegt. Passwörter und API-Keys
werden weiterhin ausschließlich als Secret-Dateien gespeichert.

Standardmäßig ist ardai im Netzwerk erreichbar (`ARDAI_UI_HOST=0.0.0.0`).
„Nur lokal“ ist eine ausdrückliche Auswahl. Der Assistent übernimmt bei
Netzwerkzugriff die im Browser verwendete Serveradresse, wenn keine eigenen
Hostnamen angegeben wurden. Ports: Zentrale 4710, Worker 4711.

Nach dem Setup liest ein neu erstellter Compose-Container die gespeicherte `.env`.
Der beim Setup bereits laufende Container bekommt dieselben Einstellungen über
die Startkonfiguration übergeben; auch ein einfaches `docker compose restart`
behält diesen Stand. Manuelle Änderungen an der `.env` werden mit
`docker compose up -d ardai` in die Container-Umgebung übernommen, wie bei Docker
Compose üblich. Der gespeicherte Setup-Stand überschreibt diese Änderungen nicht.
Laufende Aufgaben vor einem erforderlichen Neuerstellen auslaufen lassen.

Die `.ardai/.ardai.env` im Projektklon bleibt eine generierte Ergänzung für direkte
CLI-Aufrufe. Für den Compose-Betrieb stehen die gewählten Werte sichtbar in der
Compose-`.env`; `.ardai-setup/control/installation.json` dient der Übergabe und
Neustarts bereits bestehender Container.

Nur der Einrichtungsdienst bindet zusätzlich das Compose-Verzeichnis unter
`/run/ardai-compose` beschreibbar ein. Standard ist das Verzeichnis der
Compose-Datei. Bei abweichender Lage `ARDAI_COMPOSE_DIR` setzen; für einen
abweichenden Dateinamen (etwa `--env-file server.env`) zusätzlich
`ARDAI_SETUP_ENV_NAME=server.env`. Beide Angaben bereits beim ersten Start setzen.
Dieser Pfad ist eine feste Docker-Mount-Vorgabe und wird nicht im Webformular
geändert. Der normale Dienst und seine Agenten erhalten diesen Mount nicht.

```text
ARDAI_ROOT/
├── .env                             # Compose-Einstellungen (falls Compose hier liegt)
├── workspace/project/.ardai/ardai.config.json
├── workspace/project/.ardai/.ardai.env      # Einstellungen und Secret-Dateipfade
├── workspace/worktrees/
├── secrets/setup/                    # Keys und automatisch erzeugte UI/API-Tokens
├── secrets/home/                     # Persistente CLI-Logins und Peer-Tokens
└── .ardai-setup/
    ├── control/                      # Kandidat, Installation, Startanforderung
    ├── status/                       # Bereitschaft des Laufzeitdienstes
    └── private/                      # Setup-Token und Sicherungen alter Dateien
```

Projekt und Worktrees müssen getrennte Unterverzeichnisse unter `workspace/`
sein; Secret-Dateien liegen unter `secrets/`. Absolute Pfade, `..` und Symlinks
werden im Assistenten abgelehnt. Externe Verzeichnisse können später durch
manuelles Anpassen der Konfiguration **und der Docker-Mounts** verwendet werden.

Die Compose-Vorlage startet einen Hilfsdienst und einen wartenden Laufzeitdienst.
Docker-Profile können nicht automatisch nach Dateiexistenz gewählt werden:
Deshalb entscheidet der Hilfsdienst, ob eine Einrichtung nötig ist. Bei bereits
vorhandener Konfiguration startet ardai direkt. Das Profil `setup` erzwingt die
Oberfläche für eine erneute Einrichtung:

```sh
docker compose --profile setup up -d setup
docker compose logs setup
```

Der Laufzeitdienst pausiert dafür seine eigene Oberfläche erst, wenn keine
Runner, Agenten oder Entwurfsprozesse mehr aktiv sind. Solange Aufträge laufen,
bleibt das Setup gesperrt. Eigenständig gestartete ältere Runner mit vorhandener
Sperrdatei müssen zuerst dort regulär beendet werden.

Der Hilfsdienst bereitet nur die festen Verzeichnisse mit root-Rechten vor und
wechselt **vor dem HTTP-Start dauerhaft** zur konfigurierten UID/GID. Er hat keinen
Docker-Socket. Der normale Dienst erhält Secrets und Startkonfiguration weiterhin
nur lesbar; lediglich CLI-Home, Workspace und Laufzeitstatus sind beschreibbar.
Der zusätzliche Compose-Mount ist ausschließlich für den Einrichtungsdienst bestimmt.

## Neustart nach einem Reset

`docker compose up -d` zeigt nur den Containerstart. Die Setup-Links stehen in:

```sh
docker compose logs --tail=40 ardai-setup
```

Wurde der Projektordner oder seine Konfiguration gelöscht, startet der Assistent
wieder automatisch. Erhaltene `secrets/`, alte Startentscheidungen und eine noch
vorhandene Compose-`.env` gelten nicht als vorhandene Projektkonfiguration.
Auch ein Projektmarker in einem übergeordneten, anderen Verzeichnis zählt nicht.
Der Hilfsdienst protokolliert, ob er die Einrichtung startet oder wegen einer
vorhandenen Projektkonfiguration überspringt.

Für einen bewussten Aufruf bei bereits laufendem Laufzeitcontainer kann nur der
Einrichtungsdienst gestartet werden:

```sh
docker compose --profile setup up -d --no-deps setup
docker compose logs --tail=40 setup
```

Vorhandene Secrets bleiben erhalten. Laufende Aufgaben werden weiterhin nicht
für eine Neueinrichtung abgebrochen.
