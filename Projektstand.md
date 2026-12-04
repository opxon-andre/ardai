# Projektstand ardai

Zweck: Chats und Agents (Claude, Codex, andere) sollen hier in wenigen Minuten erfahren, was sie über das Projekt wissen müssen.
Die Datei hält den Stand fest, nicht die Details: Details stehen im Code, in `README.md`, `CONFIGURATION.md`, `CONTAINER.md` und
`AGENT_PROTOCOL.md`. Das Repository ist öffentlich: keine Zugangsdaten, keine privaten Adressen, keine Informationen zu Projekten,
die ardai bearbeitet.

**Pflege:** Wer etwas Wesentliches ändert (Architektur, Stand eines Schritts, Entscheidung, bekannte Grenze), passt diese Datei im
selben Commit an. Nur Aktuelles, keine Historie (die steht in Git). Stand: 2026-12-02.

## Was ardai ist

Orchestrator für KI-Coding-Agents (Claude Code, Codex). Er nimmt Tickets (zum Beispiel aus Jira), startet pro Ticket einen Agenten in
einem eigenen Git-Worktree, überwacht Läufe, Token-Budgets und Kontingente, merged fertige Arbeit in einen Integrationsbranch und
stellt Rückfragen an den Menschen. Bedienung über Web-Oberfläche, CLI und MCP (für Chat-Clients wie VS Code). Node ≥ 24, keine
Laufzeit-Abhängigkeiten außer den Agent-CLIs; läuft direkt mit Node oder als Container (gleiches Image für alle Rollen).

Grundregeln: ardai bleibt projektunabhängig (nichts Projektspezifisches in Code, Texte oder Beispiele). Die Oberfläche und die
meisten Texte sind deutsch. Zugangsdaten liegen nie im Repository, sondern in Dateien (`*_FILE`-Variablen) oder der Umgebung.

## Aufbau

- `orchestrator.mjs`: Runner, CLI, Aktionen, Zustand (`state.json` im Projekt unter `.orchestrator/`).
- `lib/`: Module (Git, Berichte/Oberfläche, MCP, Triage, Budget, Projekt-Einstellungen, Jira-Import u. a.).
- `lib/cloud/`: ardai cloud (siehe unten). `central.mjs`: Einstieg der Zentrale.
- `test/`: Tests mit `node --test`. `deploy/central/`: Compose-Beispiel und README der Zentrale.
- Fragen an den Menschen sind Entscheidungsvorlagen (`lib/decision.mjs`): Kontext, 2–4 Optionen mit Folge, Empfehlung; Agents
  füllen sie über `AGENT_PROTOCOL.md` (Abschnitt 6). Eine Frage lässt sich ohne Antwort schließen (`close`).

## ardai cloud (Zentrale und Worker)

Ziel: mehrere Worker (Rechner oder Container) arbeiten Tickets aus einer gemeinsamen Warteschlange ab, eine Zentrale zeigt und
steuert alles. Der Worker verbindet sich ausgehend zur Zentrale (HTTPS oder HTTP, Protokoll v1, JSON), so funktionieren auch Worker
hinter NAT. Die Zentrale hat keine Agents, kein Jira und kein Git, nur Zustand und Oberfläche (`ARDAI_ROLE=central`).

Stand der Schritte (Branch `ardai-cloud`, enthält `main` plus Cloud-Arbeit; Merge nach `main` nur auf Wunsch des Besitzers):

1. Koppeln und Berichte: erledigt. Einmalcode (10 min) von einem angemeldeten Menschen, Token gehasht in der Zentrale; Worker
   melden Status, Aufgaben, Ereignisse; Befehle (Pause, Fortsetzen, Stoppen, Trennen, Projekte abgleichen) per Long-Poll.
2. Projekte: erledigt. Offener Teil (Remote, Branches, Tracker) im Klartext, Zugangsdaten mit Passwort verschlüsselt
   (AES-256-GCM, scrypt). Neu eingereichte Projekte muss ein Mensch in der Zentrale annehmen (Passwortprüfung im Speicher), Worker
   sehen nur angenommene. Revisionen mit optimistischer Nebenläufigkeit, erneutes Einreichen nach Löschen möglich.
3. Projekt-Einstellungen am Worker (Einstellungen → Projekte): erledigt. Pro Projekt `.ardai.local.json` (Whitelist) und
   Zugangsdaten als Dateien (0600) außerhalb des Repositories.
4. Warteschlange: erledigt. FIFO je Projekt, Reservierung mit Epoche (Fencing), Ziehen am Worker (Schalter, Standard aus),
   Rückgabe, „Übergeben“ durch den Menschen (keine automatische Neuvergabe bei Ausfall). Handoff-Kopie in der Zentrale und
   Wiederherstellen aus dem Checkpoint (`refs/ardai/wip/<Aufgabe>`) beim übernehmenden Worker; zugeteilte Tickets werden alle
   `pushMinSeconds` (Standard 120 s) gesichert.
5. Offen: MCP-Weiterleitung über die Zentrale und VS-Code-Plugin, damit Tickets und Serien auch von dort in die Warteschlange
   kommen (heute nur über die Zentrale).
6. Offen: gezielte Übergabe und Umverteilung, Serien an den Worker des ersten Tickets binden, lokale Entwürfe über die Zentrale.

Noch zu tun in der Zentrale: Layout der Oberfläche überarbeiten (am Worker orientieren: Kapazitäten, Aufgaben); optional
Passwortprüfung per Challenge, bevor der Worker Daten sendet; optional harte Drosselung der Schritt-Pushes.

## Ollama, Embeddings, Zusatzpakete

- Die Ollama-Adresse ist in den Einstellungen änderbar; `ARDAI_OLLAMA_URL` ist nur die Vorgabe. Die Embeddings des Code Review Graph
  laufen über dieselbe Ollama-Instanz (Aufgabe `embed`, Standardmodell `qwen3-embedding:0.6b`); eine selbst gesetzte
  `CRG_OPENAI_BASE_URL` geht vor. Die Kachel „Ollama“ auf der Steuerungsseite zeigt den Verbindungsstand und Aufrufzähler seit Start
  (`lib/ollama-stats.mjs`). Embedding-Jobs starten nur, wenn Ollama erreichbar ist und das Modell vorhanden ist; sonst pausieren
  sie still (jeder Versuch ohne Ollama erzeugt viele fehlschlagende Anfragen samt DNS-Abfragen). Ein Hostname statt IP/127.0.0.1
  in der Adresse erzeugt bei jeder neuen Verbindung eine DNS-Abfrage.
  Rangfolge der Embedding-Adresse: Einstellungen (Oberfläche) vor allem anderen, solange Ollama und die Aufgabe „embed“ aktiv sind;
  eine fremde `CRG_OPENAI_BASE_URL` (Umgebung, `.ardai.env`) wird dann ignoriert und in Log und Kachel gemeldet. Die Kachel zeigt den
  Live-Fortschritt (Vektoren je Graph).
- Der Graph-Server, den ardai pro Agent-Lauf startet, bekommt die `CRG_*`-Variablen ausdrücklich (Claude: `env` in der MCP-Konfiguration,
  Codex: `env_vars`, nur Namen). Ohne sie antwortet die semantische Suche nur per Volltext (`search_mode` `fts`) statt `hybrid`; das war
  bis dahin der Fall, die Embeddings blieben ungenutzt. Prüfen: Nutzungsstatistik, Zeile „davon mit Embeddings (hybrid)“.
- Nutzungsstatistik (`lib/usage-stats.mjs`, Datei `usage-stats.json` im Laufzeitordner, Karte unter Einstellungen > Ollama): Tageszähler je
  Agent-Familie (Läufe, Aufrufe des Code Review Graph je Werkzeug, Suchmodus, Shell/Dateien/Web/MCP) und Ollama (Anfragen, Embedding-Läufe,
  Vektoren), ausgewertet für 1 Tag, 1 Woche, 1 Monat. Beim ersten Start werden die vorhandenen Agent-Logs einmalig übernommen (Tag = Laufbeginn).
  Claude nutzte die Graph-Werkzeuge bisher nie (0 Aufrufe), Codex stark: Grund war die verzögerte Werkzeugliste (`ENABLE_TOOL_SEARCH`), die
  Graph-Werkzeuge erscheinen dort nur als Namen. `AGENT_PROTOCOL.md` Abschnitt 4 macht den Graphen deshalb zur Pflicht und nennt den
  `ToolSearch`-Aufruf zum Laden; ein Lauf mit Werkzeugaufrufen, aber ohne Graph-Aufruf, wird der Aufgabe als Hinweis vermerkt.
- Systempakete für bearbeitete Projekte (z. B. ffmpeg) kommen per Build-Argument `ARDAI_APT_PACKAGES` ins Image (siehe `CONTAINER.md`);
  projekteigene Pakete installiert der Befehl „Einrichtung des Arbeitsverzeichnisses“ (`setup.command`, nur lokal, nie über die Zentrale).

## Bekannte Grenzen und Fallstricke

- Container: `serve` ist nur die Oberfläche, der Runner ist ein abgekoppelter Kindprozess und überlebt keinen Neustart des
  Containers. Das Image setzt deshalb `ARDAI_AUTO_RUNNER=1` (`ensureRunner()` in `orchestrator.mjs`): bei laufenden oder
  unterbrochenen Aufgaben ohne Runner startet er automatisch; „Starten“ an einer Aufgabe startet ihn ebenfalls.

- Aufgaben ohne Arbeitsbereich (leer, beim Import als `['']` abgelegt) überschneiden sich mit allen anderen und serialisieren die Agenten:
  es läuft dann nur einer. Die Ableitung beim Import probiert alle verfügbaren Agenten der Reihe nach (z. B. abgelaufene Claude-Anmeldung);
  `retryEmptyDomains()` im Runner-Takt holt fehlende Bereiche nach (alle `source.emptyDomainRetryMinutes`, Standard 10).

- Oberfläche und Runner sind getrennte Prozesse (Befehle über die Inbox-Datei). Die Antwort auf einen Klick wartet deshalb, bis der Runner den
  Befehl übernommen und den Zustand gespeichert hat (`lib/inbox-wait.mjs`, höchstens 4 s bei Schaltern und Limits, sonst 2,5 s); die Seite lädt
  danach mehrfach nach. Sonst zeigt sie sofort den alten Stand und Schalter springen zurück.
- Token-Budget: Ein Neustart mit `--force` setzt die Grenze auf mindestens die bisherige harte Grenze (nie darunter); das Wochenlimit-Schieberegler
  beendet keine laufende Aufgabe (nur neue Starts), der Abbruch kommt vom Token-Budget oder der Kontingentschwelle.

- Nicht mit echten Systemen geprüft: Anmeldung über OIDC/Keycloak, Git-Import über HTTPS mit echtem Remote, Übernahme eines halb
  fertigen Tickets durch einen zweiten Worker im laufenden Orchestrator, Reverse-Proxy mit Long-Poll.
- Scheitert Jira-Import oder Start eines gezogenen Tickets, bleibt die Reservierung bis zu 10 Minuten bestehen.
- SSH-Schlüssel werden nicht übertragen; Git über HTTPS mit Token-Datei und Askpass ist der unterstützte Weg.
- Im Container-Worker gilt Compose-Umgebung weiter, außer die Variablen in `PROJECT_ENV_KEYS` (Git/Jira-Zugang), die eine
  Projektdatei `.ardai.env` überschreibt.
- Container laufen standardmäßig in `Europe/Berlin` (`TZ` im Compose überschreibt); Zeiten im Zustand sind UTC-ISO.
- `test/projects.test.mjs` und `test/project.test.mjs` schlagen parallel gelaufen fehl (bekannt, auch ohne Cloud-Änderungen).
- Unter Windows zeigen Zeilenenden (CRLF) in Tests und Skripten gelegentlich Unterschiede; Texte normalisieren.

## Arbeitsweise in diesem Projekt

- Kleine, gezielte Tests statt der ganzen Suite (`node --test test/<datei>.test.mjs`); die volle Suite nur auf Wunsch.
- Nichts pushen, keine Images in eine Registry schieben und nicht deployen, ohne dass der Besitzer es verlangt. Merges nach `main`
  nur schnell vorspulend (`--ff-only`).
- Niemals `docker compose pull` auf Entwicklungsrechnern: es überschreibt lokal gebaute Images.
- Keine Geheimnisse, Tokens, privaten Hostnamen oder Namen von Projekten, die ardai bearbeitet, in Dateien, Tests, Beispiele oder
  Commit-Texte schreiben.
- Sicherheit pragmatisch halten, nicht übertreiben; Auth, Verschlüsselung und Fencing sind bereits so gewählt.
