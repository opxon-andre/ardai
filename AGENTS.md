# Hinweise für Agents (Claude, Codex und andere)

Zuerst `Projektstand.md` lesen: aktueller Stand, Aufbau, bekannte Grenzen und Arbeitsweise des Projekts. Wer etwas Wesentliches
ändert, aktualisiert diese Datei im selben Commit.

- Dieses Repository ist öffentlich. Keine Zugangsdaten, privaten Adressen, Namen von Personen oder Informationen zu Projekten,
  die ardai bearbeitet, in Dateien, Tests, Beispielen oder Commit-Texten.
- ardai bleibt projektunabhängig: nichts Projektspezifisches in Code und Texten.
- Tests gezielt ausführen (`node --test test/<datei>.test.mjs`). Nichts pushen, keine Registry-Pushes und keine Deployments ohne
  ausdrückliche Anweisung des Besitzers.
- Sprache der Oberfläche, Kommentare und Dokumente: Deutsch (Code-Bezeichner englisch).
- Weitere Dokumente: `README.md`, `CONFIGURATION.md`, `CONTAINER.md`, `AGENT_PROTOCOL.md` (Protokoll für Agents, die Tickets in
  anderen Projekten bearbeiten, nicht für die Arbeit an ardai selbst).
