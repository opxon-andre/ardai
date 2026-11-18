// Ticket import over the Jira REST API: no agent, no tokens.
// Produces the same item shape the agent import writes (see importPrompt in prompts.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { jiraSizeValue, schedulerSizeFromJira } from './task-size.mjs';

const FIELDS = ['summary', 'description', 'labels', 'status', 'issuetype', 'parent', 'issuelinks'];
const MAX_DEPTH = 5;
const MAX_DESCRIPTION_LINES = 15;

// Atlassian Document Format → plain text (headings and list items on their own lines).
export function adfToText(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  const children = () => (node.content || []).map(adfToText);
  switch (node.type) {
    case 'text': return node.text || '';
    case 'hardBreak': return '\n';
    case 'mention': return node.attrs?.text || '';
    case 'emoji': return node.attrs?.text || node.attrs?.shortName || '';
    case 'inlineCard': return node.attrs?.url || '';
    case 'listItem': return `- ${children().join('').trim()}\n`;
    case 'paragraph': case 'heading': return `${children().join('')}\n`;
    case 'codeBlock': return `${children().join('')}\n`;
    default: return children().join('');
  }
}

// Bullet lines below a heading such as "Acceptance Criteria" / "Akzeptanzkriterien" until the next heading-like line.
export function extractAcceptanceCriteria(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim());
  const start = lines.findIndex((l) => /^(#+\s*)?(acceptance criteria|akzeptanzkriterien|ac)\s*:?\s*$/i.test(l));
  if (start < 0) return [];
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (!line) { if (out.length) break; continue; }
    if (/^[-*•]\s+|^\d+[.)]\s+/.test(line)) out.push(line.replace(/^[-*•]\s+|^\d+[.)]\s+/, ''));
    else if (/:\s*$/.test(line) || /^#+\s/.test(line)) break;
    else out.push(line);
  }
  return out;
}

// Alle versionierten Dateien des Repos (leer, wenn kein Git-Repository).
export function listRepoFiles(repoRoot) {
  try { return execFileSync('git', ['-C', repoRoot, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true }).split(String.fromCharCode(0)).filter(Boolean); } catch { return []; }
}

// Dateinamen aus dem Text (z. B. `channelsApi.ts`), die im Repo genau einmal vorkommen, werden zu deren Verzeichnis.
// Mehrdeutige Namen (index.js, package.json …) bleiben außen vor. So entsteht ohne Agent ein eigener Arbeitsbereich.
export function resolveFileNames(text, repoFiles = []) {
  if (!repoFiles.length) return [];
  const byName = new Map();
  for (const file of repoFiles) {
    const name = file.split('/').pop();
    byName.set(name, [...(byName.get(name) || []), file]);
  }
  const dirs = new Set();
  for (const name of new Set(String(text || '').match(/[\w.-]+\.(?:mjs|cjs|jsx?|tsx?|py|md|json|ya?ml|sh|ps1|css|html|sql)\b/g) || [])) {
    const hits = byName.get(name) || [];
    if (hits.length !== 1) continue;
    const dir = hits[0].split('/').slice(0, -1).join('/');
    if (dir) dirs.add(`${dir}/`);
  }
  return [...dirs];
}

// Repo-relative path prefixes named in the text that exist in the repository.
export function extractDomains(text, repoRoot) {
  const found = new Set();
  for (const match of String(text || '').matchAll(/(?:^|[\s`'"(])((?:\.?[\w-]+\/)+[\w.-]*)/g)) {
    const rel = match[1].replace(/\\/g, '/').replace(/^\.\//, '');
    if (!rel || rel.startsWith('/') || rel.includes('..')) continue;
    try { if (fs.existsSync(path.join(repoRoot, rel))) found.add(rel); } catch { /* ignore */ }
  }
  return [...found];
}

const isEpic = (issue) => /^epic$/i.test(issue?.fields?.issuetype?.name || '');
const isDone = (issue, skipStatus) => issue?.fields?.status?.statusCategory?.key === 'done'
  || skipStatus.some((s) => String(issue?.fields?.status?.name || '').toLowerCase() === s.toLowerCase());

async function search(client, jql, fields) {
  const issues = [];
  let nextPageToken;
  do {
    const page = await client.request('POST', '/rest/api/3/search/jql', { jql, fields, maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) });
    issues.push(...(page?.issues || []));
    nextPageToken = page?.nextPageToken;
  } while (nextPageToken);
  return issues;
}

export async function findSizeField(client, name = 'Size') {
  const list = await client.request('GET', '/rest/api/3/field');
  const hit = (Array.isArray(list) ? list : []).find((f) => String(f.name || '').toLowerCase() === name.toLowerCase());
  return hit?.id || null;
}

// Maps loaded issues to import items. `all` = every loaded issue by key, `children` = key → child keys.
export function mapIssues({ roots, all, children, sizeField, repoRoot = '.', repoFiles = [], config = {} }) {
  const skipStatus = config.source?.importSkipStatuses || ['In Review'];
  const epicOf = (issue) => {
    for (let cur = issue, i = 0; cur && i < MAX_DEPTH; i++) {
      const parent = cur.fields?.parent;
      if (!parent) return null;
      const full = all.get(parent.key) || parent;
      if (isEpic(full)) return full.key;
      cur = full;
    }
    return null;
  };
  const items = [];
  const imported = new Set();
  const leaves = [...all.values()].filter((i) => !(children.get(i.key) || []).length && !isEpic(i) && !isDone(i, skipStatus));
  for (const issue of leaves) imported.add(issue.key);
  for (const issue of leaves) {
    const text = adfToText(issue.fields.description).replace(/\n{3,}/g, '\n\n').trim();
    const lines = text.split('\n');
    const description = lines.slice(0, MAX_DESCRIPTION_LINES).join('\n') + (lines.length > MAX_DESCRIPTION_LINES ? '\n…' : '');
    const labels = issue.fields.labels || [];
    const parentKey = issue.fields.parent?.key;
    const explicit = extractDomains(text, repoRoot);
    // Dateinamen, die schon als vollständiger Pfad genannt sind, ergeben kein zusätzliches Verzeichnis.
    const unnamed = explicit.reduce((t, p) => t.split(p).join(String.fromCharCode(32)), text);
    const domain = [...new Set([...explicit, ...resolveFileNames(unnamed, repoFiles)])];
    const jiraSize = sizeField ? jiraSizeValue(issue.fields[sizeField]) : null;
    const dependsOn = (issue.fields.issuelinks || [])
      .filter((l) => /blocked by/i.test(l.type?.inward || '') && l.inwardIssue)
      .filter((l) => imported.has(l.inwardIssue.key) || !isDone(l.inwardIssue, skipStatus))
      .map((l) => l.inwardIssue.key);
    const preferred = Object.entries(config.agents || {})
      .find(([, cfg]) => cfg.enabled !== false && (cfg.preferredDomains || []).some((p) => domain.some((d) => d.startsWith(p) || p.startsWith(d))));
    items.push({
      id: issue.key, labels, title: issue.fields.summary || issue.key,
      epic: epicOf(issue) || parentKey || issue.key,
      description, acceptanceCriteria: extractAcceptanceCriteria(text), domain, dependsOn,
      preferredAgent: preferred ? preferred[0] : null,
      resources: labels.some((l) => /^docker$/i.test(l)) ? ['docker'] : [],
      jiraSize, size: schedulerSizeFromJira(jiraSize) || 'M',
    });
  }
  return items;
}

export async function importViaRest(client, { keys = [], jql = null, repoRoot = '.', config = {} }) {
  const sizeField = await findSizeField(client, config.source?.sizeFieldName || 'Size');
  const fields = [...FIELDS, ...(sizeField ? [sizeField] : [])];
  const all = new Map(), children = new Map();
  const add = (issues) => { for (const i of issues) all.set(i.key, i); };
  let frontier;
  if (jql) {
    const found = await search(client, jql, fields);
    add(found);
    frontier = found.map((i) => i.key);
  } else {
    const found = await search(client, `key in (${keys.map((k) => `"${k}"`).join(',')})`, fields);
    const missing = keys.filter((k) => !found.some((i) => i.key === k));
    if (missing.length) throw new Error(`Tickets nicht gefunden: ${missing.join(', ')}`);
    add(found);
    frontier = keys;
  }
  for (let depth = 0; depth < MAX_DEPTH && frontier.length; depth++) {
    const kids = await search(client, `parent in (${frontier.map((k) => `"${k}"`).join(',')})`, fields);
    for (const kid of kids) {
      const parent = kid.fields.parent?.key;
      if (parent) children.set(parent, [...(children.get(parent) || []), kid.key]);
    }
    const fresh = kids.filter((k) => !all.has(k.key));
    add(fresh);
    frontier = fresh.map((k) => k.key);
  }
  return mapIssues({ all, children, sizeField, repoRoot, repoFiles: listRepoFiles(repoRoot), config });
}

// Config importDomainRules: [{ "match": "^src/Backend/([^/]+)/", "add": ["testing/Backend/$1/"] }].
// For every domain entry matching a rule the listed paths (capture groups as $1…) are added, if they exist in the repository.
// This keeps e.g. the existing tests of a module in the work area, so agents do not have to ask for it.
export function applyDomainRules(domain = [], rules = [], repoRoot = '.') {
  const out = [...domain];
  for (const rule of Array.isArray(rules) ? rules : []) {
    let re;
    try { re = new RegExp(rule.match); } catch { continue; }
    for (const entry of domain) {
      const m = re.exec(String(entry).replaceAll('\\', '/'));
      if (!m) continue;
      for (const template of rule.add || []) {
        const rel = String(template).replace(/\$(\d)/g, (_, i) => m[Number(i)] ?? '');
        if (!rel || rel.includes('..') || rel.startsWith('/') || out.includes(rel)) continue;
        try { if (fs.existsSync(path.join(repoRoot, rel))) out.push(rel); } catch { /* ignore */ }
      }
    }
  }
  return out;
}

// Antwort des Domänen-Agenten ({ "<ID>": ["pfad/", …] }) prüfen: nur repo-relative, vorhandene Pfade, nichts Sensibles.
const SENSITIVE = /secret|passwor|credential|keycloak|(^|\/)\.env|\.pem$|\.key$/i;
export function sanitizeDerivedDomains(raw, ids, repoRoot = '.') {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const id of ids) {
    const list = Array.isArray(raw[id]) ? raw[id] : [];
    const ok = [];
    for (const entry of list) {
      const rel = String(entry).replaceAll('\\', '/').replace(/^\.\//, '');
      if (!rel || rel.startsWith('/') || rel.includes('..') || SENSITIVE.test(rel) || ok.includes(rel)) continue;
      try { if (fs.existsSync(path.join(repoRoot, rel))) ok.push(rel); } catch { /* ignore */ }
    }
    if (ok.length) out[id] = ok;
  }
  return out;
}
