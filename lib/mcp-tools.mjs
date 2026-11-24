// Werkzeuge des ardai-MCP-Servers. Sie rufen dieselben Funktionen wie Web-Oberfläche und CLI auf (api.*),
// enthalten also keine eigene Fachlogik. Was nach außen wirkt oder nicht umkehrbar ist, verlangt
// confirm: true; die Beschreibung sagt dem Modell, vorher den Menschen zu fragen.

import { guide, guideTopics } from './mcp-guide.mjs';

const WAIT_MS = 100_000;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

const text = (description, extra = {}) => ({ type: 'string', description, ...extra });
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const ASK = ' Nur mit confirm=true aufrufen, nachdem der Mensch dies ausdrücklich bestätigt hat.';
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const DANGER = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };

function needConfirm(args, what) {
  if (args.confirm !== true) throw new Error(`Bestätigung fehlt: ${what}. Den Menschen fragen und danach mit confirm=true wiederholen.`);
}

// api: { runDraft(args, { wait }), overview(), getDraft(id), status(), mainAhead(), mergeMain(), task(cmd, args) }
export function buildTools(api) {
  // Agentenaufträge laufen im Hintergrund; wait=true wartet höchstens ~100 s und meldet dann den Zwischenstand.
  const runWaiting = async (args, wait) => {
    if (!wait) return api.runDraft(args, { wait: false });
    const result = await Promise.race([api.runDraft(args, { wait: true }), sleep(WAIT_MS).then(() => null)]);
    return result ?? 'Der Agent arbeitet noch. Mit ardai_draft_show den Stand abfragen.';
  };
  const id = text('Entwurfs-ID, z. B. DRAFT-3', { maxLength: 40 });
  const wait = { type: 'boolean', description: 'Auf das Ergebnis des Agenten warten (bis ca. 100 s). Sonst sofort zurückkehren und später mit ardai_draft_show nachsehen.' };

  return [
    { name: 'ardai_guide', description: 'Betriebsanleitung für ardai: was es ist, die Arbeitsabläufe (Anforderung → Entwurf → Jira → Agenten), wie Zustände zu lesen sind und welche Regeln gelten. Bei jedem neuen Gespräch mit ardai zuerst lesen, ohne Thema liefert es alles.',
      inputSchema: schema({ topic: { type: 'string', enum: guideTopics(), description: 'Nur dieses Thema; ohne Angabe die ganze Anleitung.' } }), annotations: READ, run: (args) => guide(args.topic) },
    { name: 'ardai_quality_submit', description: 'Qualitätsstand (Coverage, Befunde von Semgrep/Sonar o. Ä., Gate je Baustein) an ardai übermitteln. ardai zeigt ihn nur in der Kachel "Qualität" an: es startet keine Prüfung, wertet nichts aus und leitet nichts daraus ab. Nur Zahlen senden, die aus echten Prüfergebnissen stammen, nichts schätzen oder ergänzen. Format: { schema: 1, generated_at, revision, overall_gate: "passed"|"failed", report_url, components: [{ name, coverage: { lines_percent, branches_percent, baseline_lines_percent }, findings: { total, new, error, warning, info }, gate, detail_url }] }. Verweise nur als http(s)-Adresse. Ersetzt den bisherigen übermittelten Stand.',
      inputSchema: schema({ summary: { type: 'object', description: 'Zusammenfassung im Schema 1 (siehe Beschreibung des Werkzeugs).' }, source: text('Woher die Zahlen stammen, z. B. "analyze.ps1" oder "Sonar 10.4"', { maxLength: 80 }) }, ['summary']),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      run: (args) => api.qualitySubmit(args.summary, args.source) },
    { name: 'ardai_status', description: 'Zustand von ardai: Runner, Agenten (belegt/gesperrt), Aufgaben mit Status, offene Fragen und ob main Commits hat, die der Integrationsbranch noch nicht enthält.',
      inputSchema: schema(), annotations: READ, run: () => api.status() },
    { name: 'ardai_drafts_list', description: 'Alle Ticket-Entwürfe (Anforderungserfassung) mit Status, Modus, Größe, Epic, Lücken und Eignung zur Sofortfreigabe.',
      inputSchema: schema(), annotations: READ,
      run: async () => (await api.overview()).map((d) => ({ id: d.id, title: d.title, status: d.status, mode: d.mode, epic: d.epic, estimate: d.estimate, domain: d.domain, gaps: d.gaps, immediateRelease: d.fit?.ok ?? false, agentWorking: d.jobActive, taskId: d.taskId || null })) },
    { name: 'ardai_draft_show', description: 'Ein Entwurf vollständig: Story, Subtasks, Akzeptanzkriterien mit Testabdeckung, Schätzung, Review-Befunde und die letzten Gesprächsnachrichten.',
      inputSchema: schema({ id }, ['id']), annotations: READ, run: ({ id: draftId }) => api.runDraft(['show', draftId], { wait: false }) },
    { name: 'ardai_draft_new', description: 'Neuen Entwurf anlegen. mode "plan" = langfristig geplant, wird mit anderen zu einem Epic gebündelt; "adhoc" = akuter Bug oder dringender Änderungswunsch.',
      inputSchema: schema({ title: text('Kurztitel', { maxLength: 120 }), mode: text('plan oder adhoc', { enum: ['plan', 'adhoc'] }), epic: text('Epic (Jira-Key oder Name), optional', { maxLength: 80 }) }, ['title', 'mode']), annotations: WRITE,
      run: ({ title, mode, epic }) => api.runDraft(['new', '--mode', mode, ...(epic ? ['--epic', epic] : []), title], { wait: false }) },
    { name: 'ardai_draft_set', description: 'Felder eines Entwurfs ändern. domain ersetzt die Liste der betroffenen Pfad-Präfixe. Ein Wert "-" bei epic, size, complexity oder agent löscht das Feld.',
      inputSchema: schema({ id, title: text('Titel', { maxLength: 120 }), story: text('User Story', { maxLength: 4000 }), size: text('S, M, L oder -', { enum: ['S', 'M', 'L', '-'] }),
        complexity: text('low, medium, high oder -', { enum: ['low', 'medium', 'high', '-'] }), agent: text('claude, codex oder -', { enum: ['claude', 'codex', '-'] }),
        epic: text('Epic oder -', { maxLength: 80 }), mode: text('plan oder adhoc', { enum: ['plan', 'adhoc'] }),
        domain: { type: 'array', items: { type: 'string' }, description: 'Repo-relative Pfad-Präfixe, ersetzt die bisherigen' } }, ['id']), annotations: WRITE,
      run: async ({ id: draftId, domain, ...fields }) => {
        const args = ['set', draftId];
        for (const [key, value] of Object.entries(fields)) args.push(`--${key}`, value);
        if (domain) {
          const current = (await api.getDraft(draftId)).domain;
          for (const old of current) if (!domain.includes(old)) args.push('--domain', `-${old}`);
          for (const next of domain) if (!current.includes(next)) args.push('--domain', `+${next}`);
        }
        if (args.length === 2) throw new Error('Keine Änderung angegeben.');
        return api.runDraft(args, { wait: false });
      } },
    { name: 'ardai_draft_add_subtask', description: 'Technischen Subtask zum Entwurf hinzufügen.',
      inputSchema: schema({ id, title: text('Titel des Subtasks', { maxLength: 200 }), text: text('Technische Anforderung, optional', { maxLength: 2000 }) }, ['id', 'title']), annotations: WRITE,
      run: ({ id: draftId, title, text: body }) => api.runDraft(['subtask', draftId, title, ...(body ? ['--text', body] : [])], { wait: false }) },
    { name: 'ardai_draft_add_criterion', description: 'Akzeptanzkriterium hinzufügen. Testabdeckung: entweder coveredBy (Pfade bestehender Tests, die das Kriterium wirklich abdecken) oder newTest (Beschreibung eines neu zu schreibenden Tests).',
      inputSchema: schema({ id, text: text('Prüfbares Kriterium', { maxLength: 500 }), coveredBy: { type: 'array', items: { type: 'string' }, description: 'Testdateien' }, newTest: text('Neuer Test', { maxLength: 500 }) }, ['id', 'text']), annotations: WRITE,
      run: ({ id: draftId, text: body, coveredBy, newTest }) => {
        if (coveredBy && newTest) throw new Error('coveredBy und newTest schließen sich aus.');
        return api.runDraft(['ac', draftId, body, ...(coveredBy?.length ? ['--covered', coveredBy.join(',')] : []), ...(newTest ? ['--new', newTest] : [])], { wait: false });
      } },
    { name: 'ardai_draft_chat', description: 'Eine Nachricht an den Refinement-Agenten (Claude) im Gespräch zu diesem Entwurf senden. Der Agent liest den Code, kennt aktive Aufgaben und Branches, stellt Rückfragen und füllt den Entwurf.',
      inputSchema: schema({ id, message: text('Nachricht', { maxLength: 8000 }), wait }, ['id', 'message']), annotations: WRITE,
      run: ({ id: draftId, message, wait: w }) => runWaiting(['chat', draftId, message], w) },
    { name: 'ardai_draft_run', description: 'Agentenschritt für einen Entwurf: "draft" beendet die Diskussion und erstellt den Entwurf; "refine" verfeinert (Story, Subtasks, Akzeptanzkriterien, Testabdeckung); "review" lässt Codex prüfen; "pipeline" macht Verfeinerung und Review mit Rückschleife.',
      inputSchema: schema({ id, step: text('draft, refine, review oder pipeline', { enum: ['draft', 'refine', 'review', 'pipeline'] }), wait }, ['id', 'step']), annotations: WRITE,
      run: ({ id: draftId, step, wait: w }) => runWaiting(['run', step, draftId], w) },
    { name: 'ardai_draft_release', description: 'Geprüften Entwurf freigeben. how=auto: Ad-hoc und geeignete S-Tickets sofort (mit Übergabe), Plan-Tickets mit Epic ins Bündel; direct erzwingt Sofortübergabe (nur wenn geeignet); bundle legt es ins Bündel. Bei Sofortübergabe werden Jira-Tickets angelegt und Agenten gestartet.' + ASK,
      inputSchema: schema({ id, how: text('auto, direct oder bundle', { enum: ['auto', 'direct', 'bundle'] }), confirm: { type: 'boolean', description: 'Ausdrückliche Bestätigung des Menschen' } }, ['id', 'confirm']), annotations: DANGER,
      run: (args) => { needConfirm(args, 'Freigabe kann Jira-Tickets anlegen und Agenten starten'); return api.runDraft(['release', args.id, ...(args.how === 'direct' ? ['--direct'] : args.how === 'bundle' ? ['--bundle'] : [])], { wait: false }); } },
    { name: 'ardai_draft_handover', description: 'Freigegebene Entwürfe übergeben: Jira-Story mit Subtasks anlegen und die Entwicklungsagents beauftragen. ids oder epic (alle freigegebenen Bündel-Entwürfe des Epics). local=true übergibt ohne Jira-Ticket.' + ASK,
      inputSchema: schema({ ids: { type: 'array', items: { type: 'string' }, description: 'Entwurfs-IDs' }, epic: text('Epic eines freigegebenen Bündels', { maxLength: 80 }), local: { type: 'boolean', description: 'Ohne Jira-Ticket übergeben' }, confirm: { type: 'boolean', description: 'Ausdrückliche Bestätigung des Menschen' } }, ['confirm']), annotations: DANGER,
      run: (args) => {
        needConfirm(args, 'Übergabe legt Jira-Tickets an und startet Agenten');
        if (!args.ids?.length && !args.epic) throw new Error('ids oder epic angeben.');
        return api.runDraft(['handover', ...(args.epic ? ['--epic', args.epic] : args.ids), ...(args.local ? ['--local'] : [])], { wait: false });
      } },
    { name: 'ardai_draft_discard', description: 'Entwurf verwerfen (nicht umkehrbar).' + ASK,
      inputSchema: schema({ id, confirm: { type: 'boolean', description: 'Ausdrückliche Bestätigung des Menschen' } }, ['id', 'confirm']), annotations: DANGER,
      run: (args) => { needConfirm(args, `Entwurf ${args.id} wird verworfen`); return api.runDraft(['discard', args.id], { wait: false }); } },
    { name: 'ardai_main_ahead', description: 'Holt den Stand der Gegenstelle und meldet, welche Commits in main liegen, die der Integrationsbranch noch nicht enthält.',
      inputSchema: schema(), annotations: { ...READ, openWorldHint: true }, run: () => api.mainAhead() },
    { name: 'ardai_merge_main', description: 'main bewusst in den Integrationsbranch mergen. Bei Konflikten wird abgebrochen, ohne etwas zu verändern; die betroffenen Dateien stehen in der Antwort. Der Merge wird veröffentlicht.' + ASK,
      inputSchema: schema({ confirm: { type: 'boolean', description: 'Ausdrückliche Bestätigung des Menschen' } }, ['confirm']), annotations: DANGER,
      run: (args) => { needConfirm(args, 'main wird in den Integrationsbranch gemergt und gepusht'); return api.mergeMain(); } },
    { name: 'ardai_state_export', description: 'Zustandspaket für die Übergabe an eine andere ardai-Instanz: alle Aufgaben, ihre Fragen und die Ticket-Entwürfe (ohne Agent-Sitzungen und Logs). Den Code tragen die Git-Branches. Verweigert, solange Aufgaben laufen, außer mit partial=true: dann bleiben laufende Aufgaben draußen und stehen in "pending".',
      inputSchema: schema({ partial: { type: 'boolean', description: 'Laufende Aufgaben auslassen statt abzulehnen' } }), annotations: READ, run: (args) => api.exportState({ partial: Boolean(args.partial) }) },
    { name: 'ardai_pull_begin', description: 'Eine andere Instanz holt Arbeit hier ab: ab jetzt startet diese Instanz nichts Neues mehr, bis ardai_pull_end aufgerufen wird.' + ASK,
      inputSchema: schema({ requester: text('Name der abholenden Instanz', { maxLength: 200 }), confirm: { type: 'boolean', description: 'Ausdrückliche Bestätigung des Menschen' } }, ['requester', 'confirm']), annotations: DANGER,
      run: (args) => { needConfirm(args, 'Diese Instanz startet nichts Neues mehr'); return api.pullBegin(args.requester); } },
    { name: 'ardai_pull_end', description: 'Beendet die Sperre aus ardai_pull_begin (Abholung fertig oder abgebrochen): diese Instanz startet wieder Aufgaben.' + ASK,
      inputSchema: schema({ confirm: { type: 'boolean', description: 'Ausdrückliche Bestätigung des Menschen' } }, ['confirm']), annotations: DANGER,
      run: (args) => { needConfirm(args, 'Sperre wird aufgehoben'); return api.pullEnd(); } },
    { name: 'ardai_stop_running', description: 'Alle laufenden Aufgaben beenden (Arbeit wird auf dem Branch gesichert, sie bleiben für die Zielinstanz fortsetzbar) und warten, bis keine mehr läuft.' + ASK,
      inputSchema: schema({ confirm: { type: 'boolean', description: 'Ausdrückliche Bestätigung des Menschen' } }, ['confirm']), annotations: DANGER,
      run: (args) => { needConfirm(args, 'Laufende Aufgaben werden beendet'); return api.stopRunning(); } },
    { name: 'ardai_state_import', description: 'Zustandspaket einer anderen ardai-Instanz übernehmen. Die weiter fortgeschrittene Seite gewinnt je Aufgabe; bei Gleichstand bleibt der lokale Stand. dryRun=true zeigt nur, was passieren würde.' + ASK,
      inputSchema: schema({ bundle: { type: 'object', description: 'Ergebnis von ardai_state_export der Gegenstelle' }, dryRun: { type: 'boolean', description: 'Nur vorab prüfen, nichts ändern' }, confirm: { type: 'boolean', description: 'Ausdrückliche Bestätigung des Menschen (für dryRun nicht nötig)' } }, ['bundle']), annotations: DANGER,
      run: (args) => { if (!args.dryRun) needConfirm(args, 'Zustand wird übernommen'); return api.importState(args.bundle, { dryRun: Boolean(args.dryRun) }); } },
    { name: 'ardai_state_release', description: 'Aufgaben an die andere Instanz abgeben: sie werden hier als "handed-over" gesperrt und nicht mehr gestartet. Erst aufrufen, nachdem die Gegenstelle sie übernommen hat.' + ASK,
      inputSchema: schema({ ids: { type: 'array', items: { type: 'string' }, description: 'Aufgaben-IDs' }, to: text('Name der Gegenstelle (Hinweis im State)', { maxLength: 200 }), confirm: { type: 'boolean', description: 'Ausdrückliche Bestätigung des Menschen' } }, ['ids', 'confirm']), annotations: DANGER,
      run: (args) => { needConfirm(args, 'Aufgaben werden hier gesperrt'); return api.releaseState(args.ids, args.to || null); } },
    { name: 'ardai_work', description: 'Bestehende Jira-Tickets (Keys oder JQL) importieren und von den Agenten bearbeiten lassen (wie "ardai work"). Startet Agenten und verbraucht Tokens. Für neue, noch nicht erfasste Anforderungen stattdessen die ardai_draft_*-Werkzeuge nutzen.' + ASK,
      inputSchema: schema({ keys: { type: 'array', items: text('Ticket-Key, z. B. ABC-123', { maxLength: 60 }), maxItems: 50, description: 'Ticket-Keys (inklusive Kind-Tickets)' }, jql: text('JQL-Abfrage statt Keys', { maxLength: 1000 }),
        reimport: { type: 'boolean', description: 'Bereits bekannte Tickets erneut aus Jira einlesen' }, confirm: { type: 'boolean', description: 'Ausdrückliche Bestätigung des Menschen' } }, ['confirm']), annotations: DANGER,
      run: (args) => {
        needConfirm(args, 'Agenten werden gestartet und verbrauchen Tokens');
        if (!args.jql && !(args.keys || []).length) throw new Error('Ticket-Keys oder jql angeben.');
        return api.work({ keys: args.keys || [], jql: args.jql || null, reimport: Boolean(args.reimport) });
      } },
    { name: 'ardai_task_start', description: 'Eine Aufgabe jetzt starten: sofort, wenn ein passender Agent frei ist, sonst an die Spitze der Warteschlange. Bei offenen Vorbedingungen liefert der Aufruf den Abhängigkeitsbaum als Fehler; mit withDeps=true werden sie in Abhängigkeitsreihenfolge mit priorisiert. Kann die Aufgabe nicht starten, steht der Grund samt Lösungsvorschlag in der Antwort.',
      inputSchema: schema({ task: text('Aufgaben-ID, z. B. ABC-123', { maxLength: 60 }), withDeps: { type: 'boolean', description: 'Offene Vorbedingungen mit priorisieren' } }, ['task']), annotations: WRITE,
      run: ({ task, withDeps }) => api.task('start', [task, ...(withDeps ? ['--with-deps'] : [])]) },
    { name: 'ardai_task_retry', description: 'Gestoppte oder fehlgeschlagene Aufgabe fortsetzen.',
      inputSchema: schema({ task: text('Aufgaben-ID, z. B. ABC-123', { maxLength: 60 }) }, ['task']), annotations: WRITE, run: ({ task }) => api.task('retry', [task, '--force']) },
    { name: 'ardai_question_answer', description: 'Eine offene Frage (aus ardai_status, openQuestions) beantworten oder einem Hinweis (hints) widersprechen. Die Aufgabe setzt danach von selbst fort und verbraucht Tokens. Die Entscheidung gehört dem Menschen: Antworte nur mit dem, was er dir gesagt oder ausdrücklich freigegeben hat, und schreibe die Antwort so, dass der Agent sie ohne weiteren Kontext versteht. Bei Fragen mit triage.options darfst du den Text einer Option übernehmen, wenn der Mensch sie gewählt hat.' + ASK,
      inputSchema: schema({ id: text('Frage- oder Hinweis-ID, z. B. Q12', { maxLength: 20, pattern: '^[A-Za-z][A-Za-z0-9-]*$' }), answer: text('Antwort an den Agenten (Klartext)', { maxLength: 4000 }), confirm: { type: 'boolean', description: 'Ausdrückliche Bestätigung des Menschen' } }, ['id', 'answer', 'confirm']), annotations: WRITE,
      run: (args) => {
        needConfirm(args, `Antwort auf ${args.id} setzt die Aufgabe fort und verbraucht Tokens`);
        const answer = String(args.answer || '').trim();
        if (!answer) throw new Error('Antwort fehlt.');
        if (answer.startsWith('--')) throw new Error('Die Antwort darf nicht mit "--" beginnen.');
        return api.task('answer', [args.id, answer]);
      } },
    { name: 'ardai_hint_ack', description: 'Einen Hinweis (hints in ardai_status: der Agent hat mit einer Annahme weitergearbeitet) als gesehen bestätigen, wenn die Annahme passt. Widerspruch stattdessen mit ardai_question_answer.',
      inputSchema: schema({ id: text('Hinweis-ID, z. B. Q12', { maxLength: 20, pattern: '^[A-Za-z][A-Za-z0-9-]*$' }) }, ['id']), annotations: WRITE,
      run: ({ id }) => api.task('ack', [id]) },
    { name: 'ardai_task_stop', description: 'Agent einer Aufgabe abbrechen; die Arbeit wird auf dem Branch gesichert.' + ASK,
      inputSchema: schema({ task: text('Aufgaben-ID', { maxLength: 60 }), confirm: { type: 'boolean', description: 'Ausdrückliche Bestätigung des Menschen' } }, ['task', 'confirm']), annotations: DANGER,
      run: (args) => { needConfirm(args, `Aufgabe ${args.task} wird abgebrochen`); return api.task('stop', [args.task]); } },
  ];
}
