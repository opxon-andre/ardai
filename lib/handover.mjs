import fs from 'node:fs';
import path from 'node:path';
import { loadDraft, saveDraft, loadDrafts, transition } from './refinement.mjs';
import { adf } from './jira.mjs';

// Übergabe freigegebener Entwürfe: Jira-Ticket mit Subtasks anlegen (sofern Zugang vorhanden) und die
// Aufgabe an die Entwicklungsagents geben (Datei im Format von `ardai work --file`).
// Schlägt ein Jira-Aufruf fehl, bleibt der Fortschritt im Entwurf (draft.jira) stehen; ein erneuter
// Versuch legt nichts doppelt an.

const KEY_OF = (draft, keyRe) => (draft.epic && keyRe.test(draft.epic) ? draft.epic : null);

export const localTaskId = (draft) => `local-${draft.id.replace(/\D+/g, '') || draft.id.toLowerCase()}`;

function bullets(items) { return items.map((i) => `- ${i}`).join('\n'); }

export function jiraStoryText(draft) {
  const e = draft.estimate;
  return [
    draft.story,
    `Schätzung: Größe ${e.size ?? '?'} · Komplexität ${e.complexity ?? '?'} · empfohlene Agent-Familie ${e.agent ?? '?'}`,
    draft.domain.length ? `Betroffene Bereiche:\n${bullets(draft.domain)}` : '',
    `Akzeptanzkriterien:\n${bullets(draft.acceptance.map((a) => `${a.text} ${a.coverage?.kind === 'existing' ? `(Test vorhanden: ${a.coverage.refs.join(', ')})` : a.coverage?.kind === 'new' ? `(neuer Test: ${a.coverage.newTest})` : ''}`.trim()))}`,
  ].filter(Boolean).join('\n\n');
}

// Subtasks des Tickets: die technischen Anforderungen plus je ein Subtask für jeden neu zu schreibenden Test.
export function subtaskList(draft) {
  return [
    ...draft.subtasks.map((s) => ({ title: s.title, text: s.text || '' })),
    ...draft.acceptance.filter((a) => a.coverage?.kind === 'new').map((a) => ({ title: `Test: ${a.text}`.slice(0, 250), text: a.coverage.newTest })),
  ];
}

export async function createJiraTicket(client, draft, { projectKey, storyType = 'Story', subtaskType = 'Sub-task', keyRe, save }) {
  if (!projectKey) throw new Error('Jira-Projekt unbekannt: source.projectKey in der Projekt-Config setzen.');
  const created = (draft.jira ||= { key: null, subtasks: [] });
  if (!created.key) {
    const parent = KEY_OF(draft, keyRe);
    const fields = { project: { key: projectKey }, issuetype: { name: storyType }, summary: draft.title.slice(0, 250), description: adf(jiraStoryText(draft)), ...(parent ? { parent: { key: parent } } : {}) };
    created.key = (await client.request('POST', '/rest/api/3/issue', { fields })).key;
    save();
  }
  const subtasks = subtaskList(draft);
  for (let i = created.subtasks.length; i < subtasks.length; i++) {
    const s = subtasks[i];
    const fields = { project: { key: projectKey }, issuetype: { name: subtaskType }, parent: { key: created.key }, summary: s.title.slice(0, 250), ...(s.text ? { description: adf(s.text) } : {}) };
    created.subtasks.push((await client.request('POST', '/rest/api/3/issue', { fields })).key);
    save();
  }
  return created;
}

// Aufgabe im Format von importTasks (work --file).
export function taskItem(draft, id, { dependsOn = draft.dependsOn } = {}) {
  const subs = subtaskList(draft);
  return {
    id, title: draft.title, epic: draft.epic || id,
    description: [draft.story, subs.length ? `Technische Anforderungen:\n${bullets(subs.map((s) => (s.text ? `${s.title}: ${s.text}` : s.title)))}` : ''].filter(Boolean).join('\n\n'),
    acceptanceCriteria: draft.acceptance.map((a) => `${a.text}${a.coverage?.kind === 'new' ? ` [Neuer Test: ${a.coverage.newTest}]` : a.coverage?.kind === 'existing' ? ` [Bestehende Tests: ${a.coverage.refs.join(', ')}]` : ''}`),
    domain: draft.domain, dependsOn, preferredAgent: draft.estimate.agent, resources: [], size: draft.estimate.size, labels: [],
  };
}

// deps: { dir, handoverDir, jira (JiraClient|null), jiraCfg, keyRe, queueFile(file) → Nachricht, now }
export async function handover(ids, deps, { local = false } = {}) {
  const { dir, now = () => new Date().toISOString() } = deps;
  const all = loadDrafts(dir);
  const batch = ids.map((id) => all.find((d) => d.id === id) || (() => { throw new Error(`Unbekannter Entwurf: ${id}`); })());
  for (const d of batch) if (d.status !== 'ready') throw new Error(`${d.id}: Übergabe nur für freigegebene Entwürfe (ist ${d.status})`);
  if (!deps.jira && !local) throw new Error('Kein Jira-Zugang (ARDAI_JIRA_EMAIL/ARDAI_JIRA_TOKEN): die Tickets würden nicht in Jira angelegt. Übergabe nur lokal bestätigen oder Zugang einrichten.');

  // Abhängigkeiten zwischen Entwürfen: nur auf bereits übergebene oder im selben Bündel liegende.
  const inBatch = new Set(batch.map((d) => d.id));
  const order = [];
  const visiting = new Set();
  const visit = (d) => {
    if (order.includes(d)) return;
    if (visiting.has(d.id)) throw new Error(`Zyklische Abhängigkeit bei ${d.id}`);
    visiting.add(d.id);
    for (const dep of d.dependsOn.filter((x) => /^DRAFT-\d+$/.test(x))) {
      const other = all.find((x) => x.id === dep);
      if (!other) throw new Error(`${d.id}: Abhängigkeit ${dep} existiert nicht`);
      if (inBatch.has(dep)) visit(other);
      else if (!other.taskId) throw new Error(`${d.id}: hängt von ${dep} ab, das noch nicht übergeben ist`);
    }
    visiting.delete(d.id);
    order.push(d);
  };
  batch.forEach(visit);

  const taskIds = new Map(all.filter((d) => d.taskId).map((d) => [d.id, d.taskId]));
  const items = [];
  const done = [];
  try {
    for (const d of order) {
      let id = localTaskId(d);
      if (deps.jira) {
        const created = await createJiraTicket(deps.jira, d, { ...deps.jiraCfg, keyRe: deps.keyRe, save: () => saveDraft(dir, d) });
        id = created.key;
      }
      taskIds.set(d.id, id);
      items.push(taskItem(d, id, { dependsOn: d.dependsOn.map((x) => taskIds.get(x) || x) }));
      done.push([d, id]);
    }
  } finally {
    // Auch bei einem Fehler später im Bündel: was fertig angelegt ist, wird übergeben und vermerkt.
    if (done.length) {
      const file = path.join(deps.handoverDir, `${done[0][0].id}-${Date.now()}.json`);
      fs.mkdirSync(deps.handoverDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(items, null, 2));
      for (const [d, id] of done) { d.taskId = id; transition(d, 'queued', { now: now() }); saveDraft(dir, d); }
      deps.lastQueue = await deps.queueFile(file);
    }
  }
  return { tasks: done.map(([d, id]) => ({ draft: d.id, task: id, jira: Boolean(deps.jira) })), message: deps.lastQueue };
}
