# Betrieb direkt mit Node/npm oder als Container

[Projektablage und Migration nach `.ardai/`](PROJECT_LAYOUT.md)


Beide Varianten verwenden denselben ardai-Code und dieselbe Projektkonfiguration.
Direktbetrieb bleibt möglich (`node orchestrator.mjs install-cli` oder
`npm install --global /absoluter/pfad/zu/ardai`). Das Paket wird dabei aus dem
lokalen Checkout installiert; eine Veröffentlichung auf npm ist nicht erforderlich.

## Container auf einem Linux-Docker-Host

Das Image basiert auf `node:24-bookworm` und enthält Node 24, Git, SSH-Client, curl, Python, Compiler, Codex CLI, Claude Code sowie
Docker CLI mit Compose und Buildx (ohne Docker-Socket unbenutzbar, siehe unten). Mit `NODE_IMAGE=node:24-bookworm-slim` ist es
etwa 1 GB kleiner, enthält dann aber keine Compiler (Git, SSH, curl und Python werden nachinstalliert). Projektspezifische Werkzeuge
können in einem abgeleiteten Image ergänzt werden. Ein eigener Docker-Daemon wird nicht gestartet.

Die mitgelieferte Vorlage `compose.example.yaml` (kopiert als `compose.yaml`, die nicht versioniert wird) verwendet:

- Host-Netzwerk: ardai bindet unverändert an **127.0.0.1:4711 auf dem Host**.
- Ausschließlich Bind-Mounts für Arbeitsbereich, Benutzerverzeichnis und Secrets;
  keine benannten Docker-Volumes.
- Einen Benutzer ohne root-Rechte mit konfigurierbarer UID/GID. **Standardmäßig ohne
  Docker-Socket und ohne Zusatzgruppen**: der Container hat keinen Weg zu root-Rechten auf dem Host.
  Er sieht weiterhin, was eingebunden ist (Arbeitsbereich, Secrets), und wegen des Host-Netzwerks
  die lokalen Dienste des Hosts auf `127.0.0.1`; ein Benutzer ohne root-Rechte ist keine Netzwerk-Isolation.
  Docker-Zugriff (nur für Phasentests nötig) ist ein ausdrücklicher Schalter, siehe
  [Docker-Zugriff und Phasentests](#docker-zugriff-und-phasentests-optional).
- Einen Supervisor, damit „Änderungen neu laden“ den Container nicht beendet.

Host-Netzwerk ist für Linux vorgesehen. Docker Desktop benötigt dafür separat
aktivierte Host-Netzwerk-Unterstützung. Alternativ ist eine eigene Compose-Override
mit Bridge-Netzwerk und Portfreigabe möglich.

## Einrichtung mit Web-Assistent

Für neue Installationen die aktuelle Compose-Vorlage verwenden und den
[Setup-Assistenten](SETUP.md) starten. Er übernimmt Projektklon, Betriebsart,
Agenten, Zugänge, Prüfung und Übergabe an ardai. Setup läuft standardmäßig auf
4712, Worker auf 4711 und die Zentrale auf 4710. Die bestehende private
Compose-Datei wird nicht automatisch ersetzt.

## Manuelle Einrichtung / bestehende Installationen

Auf dem Docker-Host:

```sh
cp .env.example .env
mkdir -p secrets/home
chmod 700 secrets secrets/home
umask 077
test -s secrets/ui_token || openssl rand -hex 24 > secrets/ui_token
id -u
id -g
```

Die zwei ermittelten Werte in `.env` als `ARDAI_UID` und `ARDAI_GID` eintragen. Der Container-Benutzer benötigt Schreibrechte auf dem Arbeitsbereich und
`secrets/home`, sowie Leserechte auf den verwendeten Secret-Dateien.

Alle Pfade hängen an **einem Wurzelverzeichnis** `ARDAI_ROOT` in `.env`, beispielsweise:

```dotenv
ARDAI_ROOT=${HOME}/ardai
ARDAI_UI_HOST=127.0.0.1
ARDAI_UI_PORT=4711
```

`ARDAI_ROOT` muss ein absoluter Pfad sein. `~` funktioniert in Compose nicht durchgängig: bei der Quelle eines
Mounts wird es aufgelöst, beim Zielpfad im Container nicht. `${HOME}` wird aus der Umgebung eingesetzt (Compose nicht
mit `sudo` aufrufen, dort ist `HOME` ein anderer). Darunter liegt:

```text
$ARDAI_ROOT/
├── compose.yaml, .env, …      Checkout von ardai (am einfachsten gleich hier)
├── secrets/                   → /run/secrets (nur lesbar)
│   └── home/                  → /home/node (schreibbar: Agenten-Anmeldungen, Sitzungen)
└── workspace/                 → unter demselben Pfad im Container (schreibbar)
    ├── project/               Klon des Zielprojekts (ARDAI_PROJECT_DIR, optional anders)
    ├── <projekt>-worktrees/   Worktrees (worktreeRoot, relativ zur Projektwurzel)
    └── ardai.container.json   Overrides der Projekt-Config (ORCHESTRATOR_CONFIG)
```

Nur `workspace/` ist für die Agenten beschreibbar. `compose.yaml`, `.env` und `secrets/` liegen bewusst daneben: Ein
Agent könnte sonst die Compose-Datei ändern und sich beim nächsten Neustart mehr Rechte geben (z. B. einen Docker-Socket).
`workspace/project` muss ein Git-Repository mit erstem Commit und Remote sein. Der Arbeitsbereich wird unter **demselben
absoluten Host- und Container-Pfad** gemountet. Das ist für den optionalen Docker-Zugriff wichtig: Bind-Mount-Quellpfade
von Docker-Befehlen werden vom Host-Daemon ausgewertet.
Vorhandene verknüpfte Worktrees müssen zum verwendeten Host-Pfad passen.

Das vorhandene Wurzelverzeichnis ist Voraussetzung. Die neue Compose-Vorlage
bereitet feste Unterverzeichnisse über den Setup-Hilfsdienst vor; dieser gibt
root-Rechte vor dem HTTP-Start ab. Bei einer alten manuellen Compose-Datei müssen
die Bind-Mount-Quellen weiterhin selbst angelegt werden. `.env` enthält Konfiguration und Secret-Dateipfade, keine
Zugangsdaten. `.env` und `secrets/` sind aus Git und dem Docker-Build-Kontext ausgeschlossen.

## Image bauen und veröffentlichen

Das Image heißt `registry.example.com/ardai:latest` (`ARDAI_IMAGE` in `.env` überschreibt es), es gibt nur den Tag `latest`.
Gebaut und gepusht wird auf einem Rechner mit Docker, der Server holt es nur:

```sh
docker compose build ardai     # oder buildx, siehe unten
docker compose push ardai
```

Die beiden Agenten-CLIs (Codex, Claude) sind der einzige große Download beim Bauen. Ihre Schicht bleibt im Cache, solange das
Dockerfile darüber und die Versionen gleich bleiben. Weil `CODEX_VERSION=latest` als Zeichenkette im Cache-Schlüssel steht, holt ein
Neubau **nicht** automatisch neuere Versionen: dafür `docker compose build --no-cache ardai` oder die Version pinnen.

**Langsame Leitung:** `# syntax=docker/dockerfile:1` lässt BuildKit den Tag `node:24-bookworm` gegen die Registry auflösen und die
aktuelle Version laden, obwohl eine ältere lokal liegt. Mit dem Digest des lokalen Images (kein Download, das Basis-Image ist 1,65 GB):

```sh
DIGEST=$(docker image inspect node:24-bookworm --format '{{index .RepoDigests 0}}' | sed 's/^node@/node:24-bookworm@/')
docker buildx build -t registry.example.com/ardai:latest --build-arg NODE_IMAGE="$DIGEST" .
docker push registry.example.com/ardai:latest
```

Dabei entsteht das Image auf dem Node-Stand des lokalen Basis-Images. Das Dockerfile normalisiert die Zeilenenden der Skripte mit
Shebang selbst, ein Windows-Checkout mit CRLF ist also unproblematisch.

## Erststart auf dem Linux-Server

Voraussetzungen: Docker Engine mit Compose-Plugin, ausgehender Zugriff auf Docker Hub, npm, GitHub, Atlassian,
Anthropic und OpenAI. Alle Schritte im ardai-Verzeichnis auf dem Server.

```sh
# 1. Verzeichnisse und Secrets (Besitzer = ARDAI_UID/ARDAI_GID aus .env, hier der aktuelle Benutzer)
cd ~/ardai                                   # = ARDAI_ROOT, mit compose.yaml und .env
cp -n compose.example.yaml compose.yaml      # eigene Kopie: Image-Name (your.registry.local → deine Registry) anpassen
mkdir -p workspace secrets/home
chown -R "$(id -u):$(id -g)" workspace secrets
chmod 700 secrets secrets/home && chmod 600 secrets/* secrets/home/.claude/.credentials.json secrets/home/.codex/auth.json

# 2. Image aus der Registry holen (gebaut wird anderswo, siehe oben) und die Versionen der Agenten-CLIs prüfen
#    (Codex ab 0.167, sonst kennt es neuere Modelle nicht)
docker login registry.example.com
docker compose pull
docker compose run --rm --entrypoint codex ardai --version
docker compose run --rm --entrypoint claude ardai --version

# 3. Projekt klonen: im Container, damit dieselbe Anmeldung (ARDAI_GIT_TOKEN_FILE) getestet wird
docker compose run --rm --workdir "$HOME/ardai/workspace" --entrypoint git ardai clone https://github.com/<owner>/<projekt>.git project

# 4. Container-Overrides der Projekt-Config bereitstellen (Windows-Pfade, Code-Graph)
cp docker/ardai.container.example.json workspace/ardai.container.json

# 5. Einmalig: Hook und Integrations-Worktrees einrichten, dann starten
docker compose run --rm --entrypoint ardai ardai init
docker compose up -d && docker compose logs -f ardai
```

In `.env` stimmen vorher: `ARDAI_ROOT`, `ARDAI_UID`/`ARDAI_GID` (`id -u`, `id -g`) und
`ORCHESTRATOR_CONFIG=${ARDAI_ROOT}/workspace/ardai.container.json`. Läuft der Webserver (z. B. nginx) auf demselben Host, `ARDAI_UI_HOST=127.0.0.1`
lassen: `0.0.0.0` öffnet die Oberfläche unverschlüsselt auf allen Netzwerkschnittstellen. Der Container braucht einen **eigenen
Klon** des Projekts; ein zweiter ardai auf demselben Klon (z. B. am Arbeitsplatz) konkurriert um State und Worktrees. Die
Worktrees entstehen unterhalb von `workspace/` (`worktreeRoot` relativ zur Projektwurzel), also im Arbeitsbereich.

Prüfen: `docker compose exec ardai ardai status`. Die Oberfläche ist unter `127.0.0.1:4711` erreichbar, per
SSH-Tunnel (`ssh -L 4711:127.0.0.1:4711 user@server`) oder über den Webserver.

## Zugangsdaten

Nur die tatsächlich benötigten Dateien unter `secrets/` ablegen und die passenden
Dateinamen in `.env` aktivieren. In den `*_FILE`-Variablen genügt der **reine Dateiname**: ardai sucht ihn im
Secrets-Ordner, auf dem Host `$ARDAI_ROOT/secrets/<name>` (im Container `/run/secrets/<name>`, fest durch Compose). Ein
Wert **mit Verzeichnis** wird unverändert verwendet und überschreibt das, zum Beispiel `/run/secrets/anderer_name` oder ein
Pfad außerhalb des Containers, den du selbst eingebunden hast:

| Variable | Beispielwert | Verwendung |
| --- | --- | --- |
| `CODEX_API_KEY_FILE` | `codex_api_key` | Codex im nicht interaktiven API-Betrieb |
| `ANTHROPIC_API_KEY_FILE` | `anthropic_api_key` | Claude über API-Key |
| `CLAUDE_CODE_OAUTH_TOKEN_FILE` | `claude_oauth_token` | Claude-Abonnement-Token aus `claude setup-token` |
| `ARDAI_JIRA_EMAIL_FILE` | `jira_email` | Jira-Konto für direkte REST-Aktionen |
| `ARDAI_JIRA_TOKEN_FILE` | `jira_token` | Jira-API-Token |
| `ARDAI_GIT_TOKEN_FILE` | `git_token` | HTTPS-Git-Authentifizierung über Askpass |
| `ARDAI_UI_TOKEN_FILE` | `ui_token` | UI-Token; Compose verwendet standardmäßig diese Datei |
| `ARDAI_ADMIN_PASSWORD_FILE`, `ARDAI_OIDC_CLIENT_SECRET_FILE`, `ARDAI_API_TOKEN_FILE` | `<Dateiname>` | Anmeldung und MCP, siehe [Anmeldung, Pfadpräfix und Webserver](#anmeldung-pfadpräfix-und-webserver) |

Secrets-Dateien enthalten jeweils nur den Wert. ardai liest die Agenten- und
Jira-Secrets beim Start und gibt sie zur Laufzeit über die von den CLIs benötigten
Umgebungsvariablen weiter. Sie werden nicht in das Image oder die Projekt-Config
geschrieben. Keine direkten Werte gleichzeitig mit der zugehörigen `_FILE`-Variable
setzen. Die Dateien müssen für die konfigurierte UID lesbar sein. Eigene Compose
`secrets:` können statt des Verzeichnismounts ebenfalls nach `/run/secrets` liefern.
Das UI-Token benötigt mindestens 20 URL-sichere Zeichen; bei bereits vorhandenem
`secrets/ui_token` den Generierungsschritt überspringen, um Lesezeichen zu erhalten.

Alternativ können bestehende Agenten-Anmeldungen und MCP-Konfigurationen im
Benutzerverzeichnis `secrets/home` eingerichtet werden. Dieses Verzeichnis wird
schreibbar nach `/home/node` gemountet, damit Token-Erneuerungen und Session-Logs
Neustarts überleben. Nicht beide Claude-Authentifizierungswege gleichzeitig setzen:
Ein API-Key hat Vorrang vor dem Abonnement. Jira-MCP-Zugriff ist zusätzlich zur
Agenten-Anmeldung einzurichten, wenn Aufgaben aus Jira importiert werden sollen.

Für HTTPS-Git `ARDAI_GIT_USERNAME` passend zum Git-Anbieter setzen; das Token liest
der Askpass-Helfer aus der Datei. Für SSH alternativ Schlüssel und `known_hosts`
aus `secrets/` mounten und `GIT_SSH_COMMAND` in einer Compose-Override setzen.
SSH-Dateirechte müssen den Anforderungen von OpenSSH entsprechen.
Git-Identität über die `GIT_AUTHOR_*`-/`GIT_COMMITTER_*`-Variablen in `.env` oder
eine `.gitconfig` in `secrets/home` konfigurieren.

## Anmeldung, Pfadpräfix und Webserver

Im lokalen Betrieb schützt allein das UI-Token. Für den Betrieb auf einem Server kommen eine Anmeldung,
ein Webserver mit TLS und ein MCP-Zugang für VS Code und Claude Code hinzu. Alles ist optional und wird
nur über Umgebungsvariablen (Secrets als `*_FILE`) eingeschaltet.

| Variable | Beispielwert | Verwendung |
| --- | --- | --- |
| `ARDAI_PUBLIC_URL` | `https://ardai.example.com/ardai` | Öffentliche Adresse einschließlich Präfix; nötig für OIDC (Rückkehradresse) und das Cookie |
| `ARDAI_BASE_PATH` | `/ardai` | Nur, wenn der Proxy das Präfix **nicht** entfernt. Mit entferntem Präfix leer lassen |
| `ARDAI_ADMIN_USER` | `admin` | Nur ohne OIDC: Name des lokalen Admins |
| `ARDAI_ADMIN_PASSWORD_FILE` | `admin_password` | Nur ohne OIDC (z. B. im internen Netz): Passwort des lokalen Admins, mindestens 20 Zeichen. Nicht mit OIDC kombinierbar |
| `ARDAI_OIDC_ISSUER` | `https://auth.example.com/realms/realm` | OpenID-Connect-Anbieter (bei Keycloak: Adresse des Realms) |
| `ARDAI_OIDC_CLIENT_ID` | `ardai` | Client im Anbieter |
| `ARDAI_OIDC_CLIENT_SECRET_FILE` | `oidc_client_secret` | Client-Geheimnis |
| `ARDAI_OIDC_GROUP` | `ardai_dev` | Nur Mitglieder dieser Gruppe erhalten Zugriff |
| `ARDAI_OIDC_GROUPS_CLAIM` | `groups` | Name des Gruppen-Claims (Vorgabe `groups`) |
| `ARDAI_SESSION_HOURS` | `12` | Gültigkeit einer Sitzung (Vorgabe 12 Stunden) |
| `ARDAI_API_TOKEN_FILE` | `api_token` | Schaltet den MCP-Endpunkt `/mcp` ein (Bearer-Token, mindestens 32 Zeichen) |
| `ARDAI_INSTANCE_ID` | `server` | Seite „Instanzen“: welcher Eintrag der gemeinsamen Instanzliste diese Instanz ist. Ohne Angabe gilt der Rechnername des Containers, der sich bei jeder Neuerstellung ändert |
| `ARDAI_INSTANCES_BRANCH` | `main` | Branch, auf dem `ardai.instances.json` gespeichert wird (Vorgabe `baseBranch`); braucht Push-Recht |

```sh
# Secrets erzeugen (nur wenn sie noch nicht existieren):
test -s secrets/admin_password || openssl rand -base64 24 > secrets/admin_password
test -s secrets/api_token      || openssl rand -hex 32     > secrets/api_token
```

**Anmeldung.** Für eine Anwendung im Internet gilt: nur OIDC. Sobald `ARDAI_OIDC_ISSUER` (oder, nur ohne OIDC,
`ARDAI_ADMIN_PASSWORD_FILE`) gesetzt ist, verlangen alle Seiten eine Sitzung. Beides zusammen lehnt ardai beim
Start ab: mit OIDC gibt es kein Passwortformular, das man angreifen könnte. Unvollständige Angaben brechen den Start ab, statt die Seite offen zu lassen. Das Token in der
Adresse (`?t=`) gilt dann nicht mehr; Programme (CLI, Projektwechsel) verwenden weiter den Header
`X-Orchestrator-Token`. Die Sitzung ist ein signiertes Cookie (HttpOnly, SameSite=Lax, bei https Secure). Sie
überlebt Neustarts und „Änderungen laden“ und läuft nach `ARDAI_SESSION_HOURS` ab; sie lässt sich vorzeitig nur
durch Wechsel des UI-Tokens beenden. Es gibt bewusst **keine Sperre nach Fehlversuchen**: hinter einem Proxy
sieht ardai für alle dieselbe Absenderadresse, eine Sperre würde jedem Angreifer erlauben, alle auszusperren.
Den Schutz vor Durchprobieren übernimmt Keycloak: im Realm unter *Realm settings → Security defenses → Brute
force detection* einschalten und eine Passwort-Richtlinie sowie MFA festlegen. Beim MCP-Token und beim lokalen
Passwort schützt die Länge (Zufallswerte aus `openssl rand`); jeder Fehlversuch wird zusätzlich verzögert.

**Pfadpräfix.** Die Seiten verwenden ausschließlich relative Adressen und funktionieren deshalb unter `/`,
`/ardai/` und jedem anderen Präfix. Der Proxy muss `/ardai` auf `/ardai/` umleiten (relative Adressen lösen sonst
eine Ebene zu hoch auf) und entfernt das Präfix (Vorgabe) oder reicht es mit `ARDAI_BASE_PATH` durch.

**TLS und Proxy (nginx).** Lokal läuft ardai über http auf `127.0.0.1`. TLS endet im Webserver davor; ardai
braucht dafür keinen eigenen Dienst. Ausschnitt für den `server`-Block mit dem Zertifikat:

```nginx
location = /ardai { return 308 /ardai/$is_args$args; }
location /ardai/ {
    proxy_pass http://127.0.0.1:4711/;        # der Schrägstrich am Ende entfernt das Präfix
    proxy_http_version 1.1;
    proxy_read_timeout 300s;                  # MCP-Aufrufe mit wait=true dauern bis ca. 100 s (Vorgabe: 60 s)
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Ohne eigenes `proxy_set_header Host` sendet der Webserver `127.0.0.1:4711`; das akzeptiert ardai. Wer
`Host $host` setzt, darf den in `ARDAI_PUBLIC_URL` konfigurierten Namen verwenden; dieser wird automatisch akzeptiert. Weitere Namen gehören in `ARDAI_UI_ALLOWED_HOSTS`. In `.env` genügt dann
`ARDAI_PUBLIC_URL=https://<domain>/ardai` (daraus folgen Rückkehradresse und das `Secure`-Cookie). Läuft der
Webserver nicht auf demselben Host, `ARDAI_UI_HOST` auf eine erreichbare Adresse setzen und den Port nur für den
Webserver freigeben. Der Port von ardai (4711) darf nicht aus dem Internet erreichbar sein.

Bei gesetztem `ARDAI_PUBLIC_URL` verwendet die Anmeldung diese öffentliche Adresse.
Ein Aufruf der Login-Seite über eine andere IP sendet das Formular deshalb an die
konfigurierte Adresse. Bei HTTPS bleibt das Sitzungscookie `Secure`: Der Browser
verwendet HTTPS zum nginx, während nginx intern HTTP zu ardai sprechen darf.
Das ist unabhängig vom direkten HTTP-Aufruf des Backend-Ports. HTTPS-Cookies
werden beim direkten HTTP-Zugriff nicht zurückgesendet.

Beispiel für eine Zentrale ohne Pfadpräfix:

```dotenv
ARDAI_PUBLIC_URL=https://ardai.example.com
ARDAI_BASE_PATH=
ARDAI_UI_ALLOWED_HOSTS=
```

Der konfigurierte öffentliche Host funktioniert auch mit leerer Zusatzliste.
Zusätzliche Host-Freigaben erlauben weitere Adressen, ändern aber nicht das
Anmeldeziel oder die HTTPS-Eigenschaft des Cookies.

### OIDC mit Keycloak

Einrichtung im Realm (Beispiel: Client `ardai`, Gruppe `ardai_dev`):

1. **Clients → Create client:** Typ *OpenID Connect*, Client ID `ardai`. *Client authentication*
   einschalten (vertraulicher Client), nur *Standard flow* aktivieren, *Direct access grants* ausschalten.
2. **Valid redirect URIs:** `https://<domain>/ardai/oidc/callback` (genau diese Adresse, ohne Platzhalter).
3. **Credentials:** das Client-Geheimnis in `secrets/oidc_client_secret` ablegen.
4. **Gruppen-Claim:** *Clients → ardai → Client scopes → ardai-dedicated → Add mapper →
   By configuration → Group Membership*. *Name* und *Token Claim Name* `groups`, *Full group path* **aus**,
   *Add to ID token* und *Add to userinfo* **ein**.
5. **Gruppe:** `ardai_dev` anlegen und die berechtigten Konten hinzufügen.
6. **ardai:** `ARDAI_OIDC_ISSUER=https://auth.example.com/realms/your_realm`,
   `ARDAI_OIDC_CLIENT_ID=ardai`, `ARDAI_OIDC_GROUP=ardai_dev`, dazu die Secret-Datei und
   `ARDAI_PUBLIC_URL`.

ardai nutzt den Authorization-Code-Flow mit PKCE, prüft Signatur, Aussteller, Zielgruppe, Ablauf und Nonce des
ID-Tokens gegen die Schlüssel des Anbieters und liest die Gruppen aus dem ID-Token, sonst aus dem Userinfo.
Gruppen mit und ohne führenden Schrägstrich werden gleich behandelt. Fällt Keycloak aus, kommt man über die
Weboberfläche nicht hinein. Notzugang: auf dem Server ardai mit angepasster `.env` ohne `ARDAI_OIDC_ISSUER`
starten (dann gilt wieder das UI-Token in der Adresse, nur über einen SSH-Tunnel zu `127.0.0.1`) oder das
CLI/MCP mit den Tokens verwenden, die nicht von Keycloak abhängen.

Typische Fehlerbilder: *„Kein Zugriff: … nicht zur Gruppe“* → Mapper fehlt oder *Add to ID token/userinfo* ist
aus. *Invalid redirect_uri* → Adresse im Client weicht von `ARDAI_PUBLIC_URL` + `/oidc/callback` ab.
*Anmeldung fehlgeschlagen* → im Log von ardai steht der Grund (z. B. falscher Aussteller: bei älteren Keycloak-Versionen
enthält die Adresse `/auth`).

### MCP-Zugang

Mit `ARDAI_API_TOKEN_FILE` stellt ardai unter `<ARDAI_PUBLIC_URL>/mcp` einen MCP-Server bereit (Streamable HTTP,
ohne Sitzungen). Er verwendet ein eigenes Bearer-Token, unabhängig vom Browser-Login, und akzeptiert weder das
UI-Token noch eine Sitzung. Er bietet Status, Entwürfe, Gespräch mit dem Refinement-Agenten, Freigabe, Übergabe,
`main`-Hinweis und `merge-main`. Alles mit Wirkung nach außen verlangt `confirm=true`, das das Modell erst nach
ausdrücklicher Bestätigung setzen soll.

```sh
claude mcp add --transport http --scope user ardai https://<domain>/ardai/mcp   --header "Authorization: Bearer $(cat secrets/api_token)"
```

**Protokoll.** Jeder MCP-Zugriff wird festgehalten, im Log (`docker compose logs ardai`) und dauerhaft in
`<runtimeDir>/mcp-access.log` (eine JSON-Zeile je Ereignis, Modus 0600, ab 5 MB wird auf `.1` gedreht):

- `login`: erste Anmeldung eines Absenders, und wieder nach 30 Minuten Pause (die Anmeldung gilt je Anfrage, es gibt keine Sitzung);
- `denied`: abgelehnte Versuche mit Grund (*Token fehlt*, *Token falsch*, *Origin nicht erlaubt*); mehr als zehn je Absender und Minute
  werden zu einer Sammelmeldung zusammengefasst;
- `call`: jeder ausgeführte Werkzeugaufruf, nur mit Namen und Ergebnis (ok/Fehler), nie mit Argumenten.

Das gezeigte Token wird nie protokolliert. Als `source` steht die Verbindungsadresse. Hinter einem Proxy ist das der Proxy; den
Header `X-Forwarded-For` hält ardai getrennt als `forwarded` fest und kennzeichnet ihn als ungeprüft, weil ihn jeder Client setzen kann.
Fremde Texte wie der `User-Agent` werden auf druckbares ASCII gekürzt, damit sie keine Logzeilen fälschen können.

**Zwischen Instanzen** (Seite „Instanzen“, `ardai transfer`) darf die Adresse der Gegenstelle auch `http://` sein, etwa im lokalen
Netz. Das Token geht dann im Klartext über die Leitung; über öffentliche Verbindungen gehört TLS davor. Die empfangende Instanz
muss dafür erreichbar sein: `ARDAI_UI_HOST=0.0.0.0` (oder die LAN-Adresse) und bei Namen statt IP-Adressen `ARDAI_UI_ALLOWED_HOSTS`.

Für VS Code kann dieselbe Adresse in `.vscode/mcp.json` stehen; das Token gehört nicht in ein eingechecktes
Repository. Das Token ist einzeln widerrufbar: Datei ändern und ardai neu starten.

## Startfehler: Keine Projekt-Config gefunden

Mit der aktuellen Compose-Vorlage öffnet sich dafür der [Setup-Assistent](SETUP.md).
Die folgenden Schritte gelten für die manuelle Einrichtung mit älteren Vorlagen.

`No ardai.config.json found from ... upwards` nennt das Arbeitsverzeichnis **im Container**. Dort oder in einem übergeordneten Ordner muss die Projektdatei des Zielprojekts liegen. Das ist nicht die globale `config.json` aus der ardai-Installation und auch nicht allein die Datei aus `ORCHESTRATOR_CONFIG`.

1. Im Verzeichnis der tatsächlich verwendeten Compose-Datei den Container-Projektpfad prüfen:

   ```sh
   docker compose run --rm --no-deps --entrypoint sh ardai -c 'echo "$ARDAI_PROJECT_DIR"'
   ```

   `ARDAI_PROJECT_DIR` bzw. `working_dir` muss auf den Klon des gewünschten Git-Projekts zeigen. Dieser Pfad muss über einen Bind-Mount erreichbar sein. Ein leerer Workspace-Ordner reicht nicht. Ein Unterordner des ardai-Quellcode-Repositories ist ohne eigenen Projektklon weiterhin Teil des ardai-Repositories; dort nicht versehentlich dessen Branches und Hooks initialisieren.

2. In der Wurzel dieses Projektklons eine `.ardai/ardai.config.json` anlegen oder die bestehende Projektkonfiguration übernehmen. Minimal:

   ```json
   { "schemaVersion": 2 }
   ```

   Jira-, Agenten- und sonstige Projektwerte anschließend ergänzen. Container-Overrides aus `ORCHESTRATOR_CONFIG` werden erst darübergelegt, nachdem die Projektwurzel gefunden wurde.

3. Betriebsart auswählen:
   - **Worker:** Git-Identität und Authentifizierung einrichten und einmalig bei gestopptem Dienst `docker compose run --rm --no-deps --entrypoint ardai ardai init` ausführen. Der Befehl installiert einen Hook, erstellt Integrationsbranch/Worktrees und versucht zu pushen.
   - **Reine Zentrale:** Stattdessen `"central": { "enabled": true }` in der Projektdatei ergänzen und mit `serve --no-open` starten. Hier **kein `init`** ausführen. Auch die Zentrale benötigt denselben Git-Remote wie ihre Worker für Projektzuordnung und gemeinsame Instanzregistry; siehe [CENTRAL.md](CENTRAL.md).

Danach den vorgesehenen Dienst starten. ardai legt beim fehlgeschlagenen normalen Start keine Projektkonfiguration an und verändert keine Git-Branches automatisch.

## Start und Bedienung

```sh
docker compose build
# Nur bei der ersten Einrichtung und bei gestopptem Dienst:
docker compose run --rm ardai init
docker compose up -d
docker compose logs -f ardai
```

`init` erstellt Worktrees und einen Hook und versucht, den Integration-Branch zu
pushen. Vorher `.ardai/ardai.config.json`, Authentifizierung und Git-Identität einrichten.
Nur die benötigten Agenten aktivieren. Die Logs enthalten die URL mit Zugangs-Token.

Steuerbefehle bei laufendem Dienst **im selben Container** ausführen:

```sh
docker compose exec ardai ardai status
docker compose exec ardai ardai work TASK-123
docker compose exec ardai ardai stop
```

Keine zweite `compose run`-Instanz und keinen parallelen nativen Runner auf demselben
Projektzustand betreiben: PID-Dateien gelten jeweils für den eigenen PID-Namensraum.
Vor einem Wechsel zwischen Direkt- und Containerbetrieb den bisherigen Betrieb beenden.
Vor `docker compose down` laufende Arbeit mit `ardai stop` stoppen und das Ende des
Runners abwarten. Projektzustand, Arbeitsdateien und Anmeldungen bleiben in den Bind-Mounts.

## Docker-Zugriff und Phasentests (optional)

**Standard: kein Docker-Zugriff.** Der Container läuft als unprivilegierter Benutzer (`ARDAI_UID`/`ARDAI_GID`),
ohne Docker-Socket und ohne zusätzliche Gruppen. Phasentests (Playwright und Container-Stacks pro Epic) werden
dann **nicht eingeplant** (`ARDAI_PHASE_TESTS=off`). Folgen: Agenten können keine `docker`-/`docker compose`-Befehle
ausführen, Aufgaben mit Docker-abhängigen Tests laufen nicht, und es gibt keine automatischen Phasentests. Alles
andere (Aufgaben, Refinement, Review, Übergabe, MCP) funktioniert unverändert.

**Einschalten.** Der Socket `/var/run/docker.sock` gibt Zugriff auf den Docker-Daemon des **Hosts**, und das ist
dort gleichbedeutend mit root-Rechten. Agenten laufen mit abgeschalteten Berechtigungsprüfungen und könnten den
Host dann verändern. Nur für vertrauenswürdige Aufgaben aktivieren. In `.env`:

```dotenv
COMPOSE_FILE=compose.yaml:compose.docker.yaml
DOCKER_GID=<Ausgabe von: stat -c '%g' /var/run/docker.sock>
# Rootless-Docker: DOCKER_SOCKET=/run/user/<uid>/docker.sock
```

Danach den Container neu erstellen (`docker compose up -d`). `DOCKER_GID=0` ist die Gruppe `root` und nur richtig, wenn
der Socket `root:root` gehört. **Ausschalten:** beide Zeilen entfernen und den Container neu erstellen. Der Schalter
`ARDAI_PHASE_TESTS` (`on`/`off`, überstimmt `phaseTests.enabled`) lässt sich auch einzeln setzen, etwa um bei
vorhandenem Docker-Zugriff keine Phasentests einzuplanen. Container, die ein Agent startet, benötigen ihre eigene
Bereinigung. Der Arbeitsbereich wird unter demselben absoluten Pfad gemountet, damit die Bind-Mount-Quellen von
Docker-Befehlen auf dem Host stimmen.

## CPU-Priorität

ardai läuft standardmäßig als Hintergrundlast: `cpu_shares: 256` (`ARDAI_CPU_SHARES`, Docker-Standard 1024). Das
ist ein relatives Gewicht und wirkt **nur bei Auslastung**: konkurrieren ardai und ein Standard-Container um die
CPU, bekommt ardai gut ein Viertel (auf cgroup v2 Gewicht 35 gegen 100). Ist die CPU frei, nutzt ardai sie voll.
`ARDAI_CPUS` setzt zusätzlich eine harte Obergrenze (z. B. `2`; `0` = keine). Speicher und Festplatte werden nicht
begrenzt. Unter Docker Desktop gilt die Gewichtung nur innerhalb der Docker-VM.

**Agenten gegenüber der Oberfläche.** Zusätzlich laufen alle Agentenprozesse (Claude, Codex und ihre Kindprozesse,
also auch Tests und Builds) mit einem höheren `nice`-Wert: `ARDAI_AGENT_NICE=10` (0–19; `0` = unverändert). Das
hält die Weboberfläche und den Orchestrator flüssig, wenn ein Agent die CPU auslastet. Dieser Wert wirkt nur
gegenüber Prozessen **derselben** cgroup, im Container also gegenüber ardai selbst. Gegenüber dem Host und anderen
Containern ist `cpu_shares` das richtige Mittel, nicht `nice`: der Kernel gewichtet zuerst die cgroups. Beide
Einstellungen ergänzen sich. Unter Windows wählt `ARDAI_AGENT_NICE` die Prioritätsklasse (10 = „niedriger als
normal“). Ohne Sonderrechte kann ein Prozess seine Kinder nur abwerten, nicht aufwerten; das reicht hier.

## Netzwerk und Updates

Für Remote-Zugriff die Loopback-Bindung beibehalten und einen SSH-Tunnel verwenden:

```sh
ssh -L 4711:127.0.0.1:4711 user@server
```

Abweichende Bindung/Port über `ARDAI_UI_HOST` und `ARDAI_UI_PORT` in `.env` oder
Compose setzen. Für Reverse-Proxies die erlaubten HTTP-Host-Angaben explizit mit
`ARDAI_UI_ALLOWED_HOSTS=ardai.example.com` konfigurieren. Token-Prüfung bleibt aktiv.
Bei Bridge-Netzwerk innerhalb des Containers `ARDAI_UI_HOST=0.0.0.0` setzen und
die Host-Portfreigabe ausdrücklich begrenzen; beim Host-Netzwerk keine `ports:` setzen.
Im Direktbetrieb liest ardai seine Einstellungen aus `.ardai/.ardai.env` (gesucht ab dem Startordner aufwärts bis zum Projektstamm, also
bis zum ersten Ordner mit `.git` oder `.ardai/ardai.config.json`). Die `.env` des Projekts wird dann bewusst nicht gelesen, damit sie nicht
mit der von docker compose oder der Anwendung kollidiert. Nur ohne `.ardai/.ardai.env` gilt wie bisher die `.env` im Startordner. Explizite
Prozess-Umgebungsvariablen haben immer Vorrang; beim Start nennt das Log die gelesene Datei. Dateien-Secrets funktionieren dort ebenfalls.

„Änderungen neu laden“ startet den ardai-Prozess innerhalb des laufenden Containers
neu und liest Konfiguration und Secrets erneut. Laufende Aufgaben dürfen vorher
fertig werden. Änderungen an den von Compose übergebenen Umgebungsvariablen
benötigen eine Neuerstellung des Containers; Compose liest seine `.env` beim Aufruf.
Neue Image-Versionen werden ebenfalls über Compose installiert:

```sh
# Zuerst laufende Arbeit beenden:
docker compose exec ardai ardai stop
docker compose build --pull --no-cache
docker compose up -d --force-recreate
```

`CODEX_VERSION` und `CLAUDE_CODE_VERSION` können in `.env` auf getestete Versionen
festgelegt werden. Native Nutzung und Container-Nutzung bleiben unabhängig wählbar.

Grundlagen: [Docker Host-Netzwerk](https://docs.docker.com/engine/network/drivers/host/),
[Compose Secrets](https://docs.docker.com/compose/how-tos/use-secrets/),
[Codex nicht interaktiv](https://developers.openai.com/codex/noninteractive),
[Claude-Authentifizierung](https://code.claude.com/docs/en/authentication).
