# Jira über Atlassian MCP

Für dieses Projekt ist in `.codex/config.toml` der offizielle Atlassian-MCP
unter `https://mcp.atlassian.com/v2/mcp` eingetragen. Der bestehende
Code-Review-Graph-Eintrag bleibt erhalten. Die globale Codex-Konfiguration
und die Jira-Zugänge der ardai-Anwendung wurden nicht verändert.

## Persönliche Anmeldung

Im eigenen WSL-Terminal ausführen:

```bash
cd /path/to/ardai
codex mcp login atlassian
codex mcp list
```

Die angezeigte Atlassian-Anmeldung im Browser durchführen und die gewünschte
Site freigeben. Danach sollte die Liste für `atlassian` OAuth statt
`Not logged in` anzeigen. Falls der Browser nicht automatisch startet:

```bash
codex mcp login atlassian --no-browser
```

Bei diesem alternativen Ablauf die vom Befehl angezeigte Anleitung befolgen;
eine angeforderte Callback-URL ausschließlich in diesem lokalen Terminal
eingeben, nicht im Chat. OAuth-Zugangsdaten verwaltet Codex selbst; sie gehören
nicht in die Projektkonfiguration oder in Git.

Eine laufende Codex-Sitzung gegebenenfalls neu verbinden, damit sie den neuen
MCP-Eintrag lädt. Der bestehende Atlassian-App-Connector in ChatGPT ist eine
separate Anmeldung und wurde bei der Prüfung als erneut anmeldepflichtig
gemeldet. Ardai-Instanzen müssen hierfür nicht neu gestartet werden.

Nach der Anmeldung zunächst die erreichbaren Jira-Sites und ein bekanntes
Projekt nur lesend prüfen. Diese Einrichtung legt keine Tickets oder
Projektzuordnungen an.

[Offizielle Atlassian-Anleitung](https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/)
