// Embeddings of the code-review-graph per worktree. `code_review_graph update|build` does not embed, so new or changed
// nodes stay without a vector until this runs. Only nodes with a changed text hash are recomputed.
import fs from 'node:fs';
import path from 'node:path';
import { isAlive } from './platform.mjs';

// Python run with the interpreter from codeGraph.python: argv[1] = worktree. The last output line is a JSON summary.
export const EMBED_SCRIPT = `
import sys, json
from pathlib import Path
from code_review_graph.graph import GraphStore
from code_review_graph.embeddings import EmbeddingStore, embed_all_nodes
db = Path(sys.argv[1]) / ".code-review-graph" / "graph.db"
if not db.exists():
    print("kein Graph", file=sys.stderr); sys.exit(2)
store = GraphStore(db)
emb = EmbeddingStore(db)
if not emb.available:
    print("kein Embedding-Provider (CRG_OPENAI_* gesetzt?)", file=sys.stderr); sys.exit(3)
n = embed_all_nodes(store, emb)
nodes = len(store.get_all_nodes(exclude_files=True))
print(json.dumps({"embedded": n, "vectors": emb.count(), "nodes": nodes}))
emb.close()
`;

// enabled: codeGraph.embed !== false and CRG_OPENAI_BASE_URL set. waitSeconds: how long an agent start may wait for the
// refresh (the job keeps running in the background afterwards). timeoutMinutes: hard limit of the job (first run ~2 h).
// resumeMinutes: pause between two attempts to complete an incomplete graph.
export function embedOptions(codeGraph = {}, env = process.env) {
  return {
    enabled: codeGraph.embed !== false && Boolean(String(env.CRG_OPENAI_BASE_URL || '').trim()),
    waitSeconds: Number(codeGraph.embedWaitSeconds ?? 120),
    timeoutMinutes: Number(codeGraph.embedTimeoutMinutes ?? 240),
    resumeMinutes: Number(codeGraph.embedResumeMinutes ?? 10),
  };
}

// Last JSON line of the script output -> { embedded, vectors, nodes, coverage (0..1 or null) }.
export function parseEmbedSummary(stdout) {
  const line = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
  try {
    const s = JSON.parse(line);
    const nodes = Number(s.nodes), vectors = Number(s.vectors);
    return { embedded: Number(s.embedded) || 0, vectors, nodes, coverage: nodes > 0 ? Math.min(1, vectors / nodes) : null };
  } catch { return null; }
}

export function describeEmbedSummary(summary, seconds) {
  if (!summary) return `abgeschlossen (${seconds} s)`;
  const pct = summary.coverage === null ? '?' : (summary.coverage * 100).toFixed(1);
  return `${summary.embedded.toLocaleString('de-DE')} Knoten eingebettet, Abdeckung ${pct} % (${summary.vectors.toLocaleString('de-DE')} von ${summary.nodes.toLocaleString('de-DE')}), ${seconds} s`;
}

// Ein Graph braucht Embeddings, wenn Knoten ohne Vektor existieren (Zahlen aus der Statistikabfrage).
export const needsEmbedding = (graph) => graph?.status === 'ready' && Number(graph.embeddable) > 0 && Number(graph.vectors) < Number(graph.embeddable);

// Läuft für dieses Verzeichnis gerade ein anderer Refresh (z. B. die Git-Hooks außerhalb von ardai)? Sperre = Datei mit der PID.
export function externalRefreshRunning(dir, alive = isAlive) {
  try {
    const pid = Number(fs.readFileSync(path.join(dir, '.code-review-graph', 'refresh.lock'), 'utf8').trim());
    return Number.isSafeInteger(pid) && pid > 0 && alive(pid) ? pid : null;
  } catch { return null; }
}
