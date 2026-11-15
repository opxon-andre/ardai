import { DEFAULT_BRAND, resolveBrand } from './brand.mjs';
import { PAGE_HEADER_CSS, renderPageHeader } from './navigation.mjs';

const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function sections(cli, en) {
  return en ? [
    { id: 'projects', title: 'Projects and repositories', paragraphs: [
      'Each project is a separate Git repository with its own ardai.config.json, Jira configuration, tasks, agent settings, logs and token counters.',
      'Prepare the configuration in the repository first, including its Jira connection and credentials. A configuration file alone does not automatically add a repository to the project selector. Register each repository once using the CLI:',
    ], command: `${cli} projects add "/path/to/repository" "Project name"\n${cli} projects list\n${cli} projects remove <ID>`, after: [
      'The project selector opens or starts that repository’s independent UI. Running projects continue working when you switch. Removing a registration does not delete its repository or stop its runner.',
      'Repository paths refer to the machine running ardai. In a container, the repositories must be mounted and reachable there. The shared registry is ~/.ardai/projects.json; ARDAI_PROJECTS_FILE selects another location.',
      'Projects need separate runtime and worktree directories. New defaults include a repository ID in worktree paths; existing legacy worktrees belonging to a repository are retained. After manually changing worktreeRoot, run init again to update the push hook.',
    ] },
    { id: 'agents', title: 'Enable and disable agents', paragraphs: [
      'The switch before each agent’s name applies to that individual agent. Switching it off lets its current task finish, then prevents new work. Switching it on returns the agent to the scheduler for the next suitable task.',
      'The switch state survives restarts and overrides agents.<name>.enabled in the configuration. Quota limits, dependencies and resource conflicts still apply.',
      'The paid extra quota switch applies to all sibling agents in the same family. Turning it on permits paid extra usage when the included allowance is exhausted.',
    ] },
    { id: 'work', title: 'Start work and answer questions', paragraphs: [
      'Use “New job” to enter ticket keys or a JQL query for the selected project. A work order starts a runner if necessary. The runner assigns suitable tasks to available agents.',
      'Open questions requiring a decision appear in the questions section. Answer them there. Hints document assumptions; acknowledge them or explain a correction.',
      'Retry makes a stopped or failed task eligible again. If no runner is active, start it explicitly using the CLI:',
    ], command: `${cli} run`, after: [
      'Stopping a task interrupts its agent and keeps work on the branch. “Stop all” stops the selected project’s agents and runner. This differs from disabling an agent, which lets the current task finish.',
    ] },
    { id: 'usage', title: 'Token usage, Reset and Details', paragraphs: [
      'Agent cards combine all siblings of a family. In counts input tokens, Out counts output, Cache is cached input and New is freshly processed input. Cache and New are parts of In; the total is In plus Out.',
      'Reset sets all four displayed values for that family to zero and counts from that point onward. The timestamp and baseline survive restarts. Other families and projects are unaffected.',
      'Details opens a shared usage chart. Select 1 day, 1 week, 1 month (30 days), 6 months (183 days) or 1 year (365 days). Curves show tokens per interval: five minutes, one hour or one day depending on the range. Hover over a point to inspect its value.',
      'Totals below the chart count from collection start, include all siblings and survive resets. Collection begins on the first start with history enabled; old logs are not backfilled. Bounded round-robin archives retain the graph history without an additional database installation.',
      'Some usage arrives only when a run finishes. Provisional values may therefore change, and newly reported usage is assigned to its observation interval. No measurements are collected while ardai is stopped.',
    ] },
    { id: 'refresh', title: 'Refresh and reload changes', paragraphs: [
      'The dashboard refreshes automatically. Refresh pauses while text is being edited or the token details dialog is open.',
      '“Reload changes” reloads ardai’s code and configuration. Running agent tasks finish before the restart. Reload the application after an update to make new features available.',
    ] },
  ] : [
    { id: 'projects', title: 'Projekte und Repositories', paragraphs: [
      'Jedes Projekt ist ein eigenes Git-Repository mit eigener ardai.config.json, Jira-Konfiguration, Aufgaben, Agenteneinstellungen, Logs und Tokenzählern.',
      'Zuerst wird die Konfiguration im Repository eingerichtet, einschließlich Jira-Verbindung und Zugangsdaten. Eine Konfigurationsdatei allein nimmt das Repository noch nicht automatisch in die Projektauswahl auf. Jedes Repository wird einmalig per CLI registriert:',
    ], command: `${cli} projects add "/pfad/zum/repository" "Projektname"\n${cli} projects list\n${cli} projects remove <ID>`, after: [
      'Die Projektauswahl öffnet oder startet die unabhängige Oberfläche des jeweiligen Repositories. Laufende Projekte arbeiten beim Wechsel weiter. Das Entfernen eines Listeneintrags löscht kein Repository und beendet keinen Runner.',
      'Repository-Pfade beziehen sich auf den Rechner, auf dem ardai läuft. Im Container müssen die Repositories dort eingebunden und erreichbar sein. Die gemeinsame Projektliste liegt unter ~/.ardai/projects.json; ARDAI_PROJECTS_FILE legt einen anderen Speicherort fest.',
      'Projekte benötigen getrennte Daten- und Worktree-Verzeichnisse. Neue Standardpfade für Worktrees enthalten eine Repository-ID; bereits vorhandene alte Worktrees eines Repositories werden weiterverwendet. Nach einer manuellen Änderung von worktreeRoot init erneut ausführen, um den Push-Hook anzupassen.',
    ] },
    { id: 'agents', title: 'Agenten aktivieren und deaktivieren', paragraphs: [
      'Der Schalter vor dem Namen gilt für den jeweiligen einzelnen Agenten. Beim Ausschalten beendet er seine laufende Aufgabe und startet danach keine neue. Beim Einschalten berücksichtigt ihn die Aufgabenvergabe wieder für die nächste passende Aufgabe.',
      'Der Schalterzustand bleibt über Neustarts erhalten und hat Vorrang vor agents.<name>.enabled in der Konfiguration. Kontingentgrenzen, Abhängigkeiten und Ressourcenkonflikte gelten weiterhin.',
      'Der Schalter für kostenpflichtige Kontingente gilt für alle Geschwisteragenten derselben Familie. Einschalten erlaubt kostenpflichtige Zusatznutzung, wenn das enthaltene Kontingent aufgebraucht ist.',
    ] },
    { id: 'work', title: 'Aufträge starten und Fragen beantworten', paragraphs: [
      'Unter „Neuer Auftrag“ werden Ticket-Keys oder eine JQL-Abfrage für das ausgewählte Projekt eingegeben. Ein Auftrag startet bei Bedarf einen Runner. Dieser verteilt passende Aufgaben an verfügbare Agenten.',
      'Offene Rückfragen erscheinen im Fragenbereich und können dort beantwortet werden. Hinweise dokumentieren Annahmen; diese können bestätigt oder mit einer Korrektur beantwortet werden.',
      'Erneutes Starten gibt eine gestoppte oder fehlgeschlagene Aufgabe wieder frei. Falls kein Runner aktiv ist, wird er ausdrücklich über die CLI gestartet:',
    ], command: `${cli} run`, after: [
      'Das Stoppen einer Aufgabe unterbricht ihren Agenten und sichert die Arbeit auf dem Branch. „Alles stoppen“ beendet die Agenten und den Runner des ausgewählten Projekts. Beim Deaktivieren eines Agenten darf die aktuelle Aufgabe dagegen noch fertiglaufen.',
    ] },
    { id: 'usage', title: 'Tokenverbrauch, Reset und Details', paragraphs: [
      'Die Agentenkacheln fassen alle Geschwister einer Agentenfamilie zusammen. In zählt Eingabetokens, Out die Ausgabe, Cache die Eingabe aus dem Cache und New die neu verarbeitete Eingabe. Cache und New sind Teile von In; der Gesamtverbrauch ist In plus Out.',
      'Reset setzt alle vier angezeigten Werte dieser Familie auf null und zählt ab diesem Zeitpunkt weiter. Zeitstempel und Ausgangsstand bleiben über Neustarts erhalten. Andere Familien und Projekte sind davon unabhängig.',
      'Details öffnet ein gemeinsames Verbrauchsdiagramm. Zur Auswahl stehen 1 Tag, 1 Woche, 1 Monat (30 Tage), 6 Monate (183 Tage) und 1 Jahr (365 Tage). Die Kurven zeigen Tokens je Intervall: je nach Zeitraum fünf Minuten, eine Stunde oder einen Tag. Beim Überfahren eines Messpunkts wird dessen Wert angezeigt.',
      'Die Summen unter dem Diagramm zählen seit Erfassungsbeginn, schließen alle Geschwister ein und bleiben von Reset unberührt. Die Erfassung beginnt beim ersten Start mit aktivierter Verbrauchshistorie; alte Logs werden nicht nachgetragen. Begrenzte Rundlaufarchive speichern die Graphen ohne zusätzliche Datenbankinstallation.',
      'Einige Verbrauchswerte treffen erst nach Abschluss eines Laufs ein. Vorläufige Werte können deshalb korrigiert werden; neu gemeldeter Verbrauch wird dem Intervall seiner Erfassung zugeordnet. Während ardai nicht läuft, werden keine Messpunkte erfasst.',
    ] },
    { id: 'instances', title: 'Mehrere Instanzen: Arbeit verschieben', paragraphs: [
      'Läuft ardai auf mehreren Geräten mit demselben Repository (zum Beispiel am Arbeitsplatz und auf einem Server), lässt sich Arbeit von einer Instanz zur anderen verschieben, ohne dass eine Aufgabe doppelt läuft. Das ist kein dauerhafter Abgleich, sondern eine bewusste Übergabe. Den Code tragen die Git-Branches; übertragen werden Aufgaben, ihre Fragen und die Ticket-Entwürfe, nicht aber Agenten-Sitzungen, Logs und Verbrauchszähler. Beide Instanzen müssen dasselbe Git-Remote verwenden.',
      'Einrichten (Seite „Instanzen“): Mit „Instanz eintragen“ werden Name und Adresse der anderen Instanz aufgenommen, zum Beispiel https://ardai.example.com/ardai oder im lokalen Netz http://server.lan:4711. Der Eintrag wird als Datei .ardai/ardai.instances.json direkt im Git-Remote gespeichert (Branch: baseBranch, mit ARDAI_INSTANCES_BRANCH wählbar) und braucht dafür Push-Recht. Beim Öffnen der Seite und mit „Liste aktualisieren“ wird die Liste aus Git geholt; das dauert einen Moment.',
      'Mit „Token setzen“ wird das API-Token der Gegenstelle (deren ARDAI_API_TOKEN, mindestens 32 Zeichen) hinterlegt. Es bleibt auf diesem Gerät (~/.ardai/peer-tokens.json), steht nie in Git und wird nie angezeigt. Außerdem setzt jede Instanz ARDAI_INSTANCE_ID auf die ID ihres eigenen Eintrags (der Name in Kleinbuchstaben, Sonderzeichen werden zu „-“; „Server“ wird zu „server“), in der Datei .ardai/.ardai.env im Projektordner (nicht in der .env des Projekts) oder in der Umgebung. Sonst gilt der Rechnername. Nur so erkennt sich eine Instanz in der Liste als „diese Instanz“.',
      'Übergeben, sobald möglich („Feierabend“): Diese Instanz startet nichts Neues mehr, laufende Agenten arbeiten ihre Aufgabe fertig. Sobald keiner mehr läuft, werden alle offenen Aufgaben und Entwürfe an die gewählte Instanz übertragen und hier gesperrt (Status „An andere Instanz übergeben“). Auf der Steuerungsseite zeigt ein Hinweis die geplante Übergabe; „Abbrechen und weiterarbeiten“ nimmt sie zurück. Ist die Gegenstelle nicht erreichbar, bleibt die Instanz gesperrt und versucht es mit wachsendem Abstand (bis 15 Minuten) erneut; der Fehler steht auf der Seite. Dafür muss ardai hier weiterlaufen, bis die Übergabe erledigt ist.',
      'Jetzt holen: Läuft bei der Gegenstelle nichts, wird sofort übernommen. Laufen dort Aufgaben, zeigt ein Dialog sie an. „Laufende Aufgaben beenden und sofort übertragen“ beendet dort alles (die Arbeit bleibt auf den Branches), die Aufgaben kommen hier fortsetzbar an. „Auf laufende Aufgaben warten und danach übertragen“ lässt dort nichts Neues mehr starten; diese Instanz fragt alle 30 Sekunden nach und übernimmt, was dort fertig geworden ist, bis nichts mehr läuft. Die abholende Seite fragt an, die Gegenstelle muss sie also nicht erreichen können. „Übernahme abbrechen“ beendet das jederzeit.',
      'Gut zu wissen: Übernommene Aufgaben starten erst, wenn auf der Zielinstanz ein Runner läuft (oder autoStartRunner aktiv ist). Entwürfe werden kopiert, aber nicht gesperrt. Zurückschieben funktioniert in die Gegenrichtung genauso. Mit http:// geht das Token im Klartext über die Leitung; über öffentliche Verbindungen sorgst du selbst für https. Jeder MCP-Zugriff auf eine Instanz wird in der Datei mcp-access.log im Laufzeitverzeichnis protokolliert. Ohne Oberfläche geht es auch per CLI:',
    ], command: `export ARDAI_REMOTE_TOKEN=<API-Token der Gegenstelle>\n${cli} transfer pull https://ardai.example.com/ardai          # Vorschau\n${cli} transfer pull https://ardai.example.com/ardai --yes    # holen und dort sperren\n${cli} transfer push https://ardai.example.com/ardai --yes    # hinschicken und hier sperren`, after: [
      'Container und Direktbetrieb (Node) zusammen: Beide Arten lassen sich frei mischen, zum Beispiel ein ardai am Arbeitsplatz direkt mit Node und eines auf einem Server im Container. Sie tauschen nur Zustand und Branches aus, deshalb dürfen Pfade, Betriebssystem und Worktree-Verzeichnisse verschieden sein. Gemeinsam sein müssen das Git-Remote (dieselbe Adresse), ein Push-Recht auf die Branches und eine ardai-Version mit dieser Funktion. Nach einem Update zuerst beide Seiten auf denselben Stand bringen.',
      'Unterschiede bei der Einrichtung: Im Direktbetrieb steht ARDAI_INSTANCE_ID in der .ardai/.ardai.env des Projektordners (oder in der Umgebung; ardai sucht sie ab dem Startordner aufwärts bis zum Projektstamm) und das Token der Gegenstelle unter ~/.ardai/peer-tokens.json des Benutzers. Im Container steht ARDAI_INSTANCE_ID in der .env neben der compose.yaml; sie wird nur nach einer Neuerstellung des Containers (docker compose up -d --force-recreate) übernommen. Die Token-Datei liegt dort im persistenten Benutzerverzeichnis secrets/home/.ardai/. Die Git-Anmeldung des Containers (ARDAI_GIT_TOKEN_FILE) braucht Schreibrecht auf den Branch der Instanzliste.',
      'Erreichbarkeit: Der Direktbetrieb erreicht den Container-Server über dessen Adresse (https über den Proxy oder http im lokalen Netz). In der Gegenrichtung muss der Arbeitsplatz vom Server aus erreichbar sein, was meist nicht der Fall ist. Deshalb ist es üblich, vom Arbeitsplatz aus zu übergeben oder zu holen; „Auf laufende Aufgaben warten“ funktioniert ebenfalls so, weil die abholende Seite anfragt. Eine Instanz im lokalen Netz, die andere erreichen sollen, braucht ARDAI_UI_HOST=0.0.0.0 (oder ihre LAN-Adresse) und bei Namen statt IP-Adressen ARDAI_UI_ALLOWED_HOSTS (mehrere Namen mit Komma getrennt).',
      'Übernommene Aufgaben setzen auf dem Branch fort, auf dem die Quelle ihre Arbeit gesichert hat. Agenten-Sitzungen werden nicht mitgenommen; der Agent der Zielinstanz beginnt deshalb mit dem Stand des Branches und den Handoff-Notizen der Aufgabe.',
    ] },
    { id: 'refresh', title: 'Aktualisieren und Änderungen neu laden', paragraphs: [
      'Die Statusoberfläche aktualisiert sich automatisch. Während Texteingaben oder bei geöffneten Verbrauchsdetails pausiert die automatische Aktualisierung der Hauptansicht.',
      '„Änderungen neu laden“ lädt den Programmcode und die Konfiguration von ardai neu. Laufende Agentenaufgaben werden vor dem Neustart noch beendet. Nach einem Update stehen neue Funktionen nach diesem Neuladen bereit.',
    ] },
  ];
}

export function buildHelpHtml({ token, brand: override = DEFAULT_BRAND, language = 'de', projectName = '', projectRoot = '' } = {}) {
  const brand = resolveBrand(override), en = language === 'en';
  const title = en ? 'Help' : 'Hilfe';
  const content = sections(brand.cli, en);
  const paragraphs = (items = []) => items.map((p) => `<p>${esc(p)}</p>`).join('');
  return `<!doctype html>
<html lang="${en ? 'en' : 'de'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · ${esc(brand.name)}</title>
<style>
:root { color-scheme:light dark; --bg:#f7f7f5; --fg:#1d1d1b; --card:#fff; --line:#e3e3df; --muted:#6b6b66; --accent:#1f56ad; }
@media(prefers-color-scheme:dark) { :root { --bg:#141413; --fg:#ecece8; --card:#1e1e1c; --line:#33332f; --muted:#a3a39c; --accent:#8fb6f5; } }
* { box-sizing:border-box; }
body { margin:0; padding:24px clamp(16px, 2vw, 32px); background:var(--bg); color:var(--fg); font:16px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif; }
.help-content { max-width:1040px; margin:auto; }
h1 { font-size:28px; margin:0; } h2 { font-size:21px; margin:0 0 12px; }
a { color:var(--accent); text-underline-offset:3px; }
a:focus-visible { outline:3px solid var(--accent); outline-offset:4px; }
.muted { color:var(--muted); }
.help-topics { display:flex; flex-wrap:wrap; gap:8px 20px; margin:24px 0; padding:16px 20px; border:1px solid var(--line); border-radius:10px; background:var(--card); }
section { padding:24px; margin:20px 0; border:1px solid var(--line); border-radius:10px; background:var(--card); scroll-margin-top:20px; }
p { margin:12px 0; overflow-wrap:anywhere; }
pre { overflow-x:auto; padding:16px; border:1px solid var(--line); border-radius:8px; background:var(--bg); line-height:1.7; }
@media(max-width:520px) { section { padding:18px; } h1 { font-size:24px; } }
${PAGE_HEADER_CSS}
</style></head><body>
${renderPageHeader({ token, brand, active: 'help', language, currentProject: projectName ? { name: projectName, root: projectRoot } : null })}
<main class="help-content">
<nav class="help-topics" aria-label="${en ? 'Help topics' : 'Hilfethemen'}">${content.map((s) => `<a href="#${s.id}">${s.title}</a>`).join('')}</nav>
${content.map((s) => `<section id="${s.id}" aria-labelledby="help-${s.id}"><h2 id="help-${s.id}">${s.title}</h2>${paragraphs(s.paragraphs)}${s.command ? `<pre><code>${esc(s.command)}</code></pre>` : ''}${paragraphs(s.after)}</section>`).join('')}
</main></body></html>`;
}
