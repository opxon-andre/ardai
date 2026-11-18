# Änderungen

## 0.3.0

- MCP-Verbindungen zu Zentrale und Workern für Codex und Claude aus beliebigen Projekt-Workspaces einrichten.
- Instanz-Token wiederverwenden; private Zugangsdaten außerhalb des Repositories und portable native Client-Konfigurationen.
- Bestehende MCP-Server erhalten; mehrere ardai-Instanzen und optionale Projektzuordnung unterstützen.
- Funktioniert nach Einrichtung ohne laufendes VS Code; Remote-/WSL-Workspace-Host bevorzugen.

## 0.2.0

- Neue Installation ohne Repository oder Projekt über separate MCP-API anbinden.
- Projektzuordnung in Aufgabenansicht und Details; Aufträge je Projekt einreichen.
- Wartende Aufgaben pausieren/aktivieren und Worker normal pausieren/aktivieren.
- Weboberfläche für Einrichtung und Kopplung öffnen; alte Git-Registry bleibt auf den bisherigen Projektmodus beschränkt.
- Bestehende projektgebundene Server weiterhin unterstützen.

## 0.1.0

- Native Aufgaben- und Instanzansichten für ardai-Zentralen und Worker.
- Aufgabendetails als schreibgeschütztes Editor-Dokument.
- Ticketaktionen mit Bestätigung und erneuter Zustandsprüfung.
- Gemeinsame Instanzregistry anlegen/entfernen und Peer-Tokens setzen.
- Verbindungstoken in SecretStorage; Offlineanzeige und Instanzfilter.
