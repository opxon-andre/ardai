# Projektdateien unter .ardai

Alle von ardai verwalteten Dateien eines Projekts liegen bei neuen Projekten in
`<Projektverzeichnis>/.ardai/`. Die Projektwurzel bleibt die Wurzel des Git-Klons;
Anwendungscode und relative Arbeitsbereiche beziehen sich weiterhin darauf.

```text
workspace/project/
├── .git/
├── src/ …                         Anwendungscode
└── .ardai/
    ├── ardai.config.json          Projektkonfiguration
    ├── ardai.instances.json       gemeinsame Instanzliste, über Git geteilt
    ├── ardai.protocol.md          optionale projektspezifische Agentenregeln
    ├── .ardai.env                 generierte CLI-Einstellungen, privat
    ├── .gitignore                gezielte Ausschlüsse privater Daten
    ├── .handoff/                  versionierte Übergaben der Agenten
    ├── .orchestrator/             State, Fragen, Logs, Inbox, UI, Entwürfe, Berichte
    ├── .orchestrator-run/         kurzlebige Agentenergebnisse im jeweiligen Worktree
    └── .migration-backup/         Sicherung der bisherigen Konfiguration
```

`ardai init` und der Web-Assistent erzeugen die Projektdateien dort. Auch die
Agenten verwenden in ihren Worktrees `.ardai/.handoff/` und
`.ardai/.orchestrator-run/`. Das Protokoll wird weiterhin **ardai.protocol.md**
geschrieben. Der Orchestrator sucht Konfiguration und Env-Datei aus
Unterverzeichnissen aufwärts; `.ardai` selbst wird nicht zur Git-Projektwurzel.

`runtimeDir` und `resultsDir` beziehen sich in einer Konfiguration unter `.ardai/`
auf dieses Verzeichnis. Die Defaults bleiben `.orchestrator` und
`.orchestrator/results`. `worktreeRoot`, Anwendungspfade, Hooks, Kontextdokumente
und explizite Protokollpfade beziehen sich weiterhin auf die Git-Projektwurzel.
Alte Konfigurationen im Projektstamm behalten bis zur Migration ihre bisherigen
Pfadregeln, damit keine zweite, leere Aufgabenablage entsteht.

Konfiguration, Instanzliste, Protokoll und Handoffs können versioniert werden.
Die Env-Datei, lokale Laufzeitdaten, Ergebnisse und Sicherungen werden gezielt
über `.ardai/.gitignore` ausgeschlossen. Deshalb nicht pauschal das ganze
`.ardai/`-Verzeichnis ignorieren. API-Keys bleiben in den separaten Secret-Dateien,
die Env-Datei enthält nur Einstellungen und Dateiverweise.

## Bestehende Projekte migrieren

Runner, Coding-Agenten, Entwurfsprozesse und Weboberfläche zuerst regulär beenden.
Die Migration wird bei aktiven Prozessen, vorhandener Runner-Sperre, Zielkonflikten,
Symlinks oder externen Datenverzeichnissen verweigert. Sie startet keine Prozesse
neu und verändert keine Jira-Tickets.

Im Projektklon:

```sh
ardai migrate-layout --dry-run
ardai migrate-layout
```

Der Befehl verschiebt die bisherigen Projektdateien und Laufzeitdaten nach
`.ardai/`, korrigiert die Laufzeit-/Berichtspfade und sichert die ursprüngliche
Konfiguration unter `.ardai/.migration-backup/`. Schlägt ein Verschieben fehl,
werden bereits verschobene Dateien zurückgelegt. Vorhandene Zielinhalte werden
nicht überschrieben. Git-Änderungen anschließend prüfen und bei Bedarf selbst
committen; der Migrationsbefehl committet und pusht nicht.

Alte Pfade bleiben lesbar. Der Assistent migriert einen alten Projektklon vor dem
Speichern, wenn er vollständig inaktiv und ohne Konflikte ist. Die gemeinsame
Instanzregistry liest zunächst `.ardai/ardai.instances.json`, ersatzweise die alte
Datei. Die nächste ausdrücklich ausgelöste Änderung der Registry schreibt den
neuen Pfad, erhält die bestehenden Einträge und entfernt den alten Pfad aus dem
Registry-Commit; Arbeitsbaum und Index bleiben dabei unverändert.

## Installation und Container

Die Compose-`.env` bleibt bei `compose.yaml` und wird vom Setup aktualisiert.
Das ist eine Installationsdatei, keine Projektdatei. Auch `secrets/` mit Keys und
CLI-Logins sowie `.ardai-setup/` für den Assistenten bleiben außerhalb des
Projektklons: Diese Daten werden bereits vor dem Klonen benötigt beziehungsweise
sollen nicht im Git-Projekt liegen. Git-Hooks bleiben im von Git vorgegebenen
Hooks-Verzeichnis; gemeinsam genutzte Benutzeranmeldungen bleiben im Benutzer-Home.
