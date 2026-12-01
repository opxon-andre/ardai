// Embeddings of the code-review-graph per worktree. `code_review_graph update|build` does not embed, so new or changed
// nodes stay without a vector until this runs. Only nodes with a changed text hash are recomputed.
import fs from 'node:fs';
import path from 'node:path';
import { isAlive, toLocalPath } from './platform.mjs';

// Python run with the interpreter from codeGraph.python: argv[1] = worktree. The last output line is a JSON summary.
export const EMBED_SCRIPT = `
import sys, os, json, hashlib, sqlite3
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

# Vektor-Cache: ein Vektor gehoert zum Text eines Knotens (Name, Signatur, Verzeichnisname, ...), nicht zu seinem Pfad.
# Schluessel (text_hash, provider) ist darum unabhaengig von Betriebssystem, Checkout-Ordner und Worktree.
cache = None
cache_path = os.environ.get("ARDAI_EMBED_CACHE", "").strip()
if cache_path:
    try:
        cache = sqlite3.connect(cache_path, timeout=120)
        cache.execute("PRAGMA busy_timeout=120000")
        cache.execute("CREATE TABLE IF NOT EXISTS vectors (text_hash TEXT NOT NULL, provider TEXT NOT NULL, vector BLOB NOT NULL, PRIMARY KEY (text_hash, provider))")
        cache.commit()
    except Exception as exc:
        print("Vektor-Cache nicht nutzbar: %s" % exc, file=sys.stderr); cache = None

reused = 0
embedded = 0
if cache is None:
    embedded = embed_all_nodes(store, emb)
else:
    from code_review_graph.embeddings import _node_to_text
    con = emb._conn
    provider = emb.provider.name
    emb.purge_orphans()
    nodes = store.get_all_nodes(exclude_files=True)
    def digest(node):
        return hashlib.sha256(_node_to_text(node).encode()).hexdigest()
    # Nur Vektoren in den Cache schreiben, die dort noch fehlen (sonst wird bei jedem Lauf der ganze Graph, rund 100 MB, neu geschrieben).
    cached = set(r[0] for r in cache.execute("SELECT text_hash FROM vectors WHERE provider = ?", (provider,)))
    def harvest(chunk):
        rows = []
        for node in chunk:
            r = con.execute("SELECT text_hash, provider FROM embeddings WHERE qualified_name = ?", (node.qualified_name,)).fetchone()
            if r is not None and not (r[1] == provider and r[0] in cached):
                v = con.execute("SELECT vector FROM embeddings WHERE qualified_name = ?", (node.qualified_name,)).fetchone()
                rows.append((r[0], r[1], v[0]))
                cached.add(r[0])
        cache.executemany("INSERT OR IGNORE INTO vectors (text_hash, provider, vector) VALUES (?, ?, ?)", rows)
        cache.commit()
    have = {r[0]: (r[1], r[2]) for r in con.execute("SELECT qualified_name, text_hash, provider FROM embeddings")}
    pending, fill = [], []
    for node in nodes:
        h = digest(node)
        if have.get(node.qualified_name) == (h, provider):
            continue
        hit = cache.execute("SELECT vector FROM vectors WHERE text_hash = ? AND provider = ?", (h, provider)).fetchone()
        if hit is not None:
            fill.append((node.qualified_name, hit[0], h, provider))
        else:
            pending.append(node)
    if fill:
        con.executemany("INSERT OR REPLACE INTO embeddings (qualified_name, vector, text_hash, provider) VALUES (?, ?, ?, ?)", fill)
        reused = len(fill)
    # bereits vorhandene Vektoren dieses Graphen dem Cache zufuehren (ersteinrichtung, Austausch zwischen Instanzen)
    harvest([n for n in nodes if n.qualified_name in have])
    step = 100  # kleine Blöcke: Fortschritt wird nach jedem Block gespeichert (sichtbar in der Kachel, ein Neustart kostet wenig)
    for i in range(0, len(pending), step):
        chunk = pending[i:i + step]
        embedded += emb.embed_nodes(chunk)
        harvest(chunk)

nodes_total = len(store.get_all_nodes(exclude_files=True))
print(json.dumps({"embedded": embedded, "reused": reused, "vectors": emb.count(), "nodes": nodes_total}))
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

// Vektor-Cache (SQLite): ein Vektor gehört zum Text eines Knotens, nicht zu seinem Pfad. Alle Worktrees und – durch Kopieren
// der Datei – alle ardai-Instanzen (Windows, WSL, andere Rechner) teilen sich so die bereits berechneten Vektoren.
// codeGraph.embedCache: Pfad (%VARIABLE% möglich), leer = <Laufzeitordner>/embedding-cache.db, false = aus.
export function embedCachePath(codeGraph = {}, { runtimeDir = '.', expand = (x) => x } = {}) {
  if (codeGraph.embedCache === false) return '';
  const configured = String(codeGraph.embedCache ?? '').trim();
  return configured ? path.resolve(toLocalPath(expand(configured))) : path.join(runtimeDir, 'embedding-cache.db');
}

// Last JSON line of the script output -> { embedded, vectors, nodes, coverage (0..1 or null) }.
export function parseEmbedSummary(stdout) {
  const line = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
  try {
    const s = JSON.parse(line);
    const nodes = Number(s.nodes), vectors = Number(s.vectors);
    return { embedded: Number(s.embedded) || 0, reused: Number(s.reused) || 0, vectors, nodes, coverage: nodes > 0 ? Math.min(1, vectors / nodes) : null };
  } catch { return null; }
}

export function describeEmbedSummary(summary, seconds) {
  if (!summary) return `abgeschlossen (${seconds} s)`;
  const pct = summary.coverage === null ? '?' : (summary.coverage * 100).toFixed(1);
  const reused = summary.reused ? `, ${summary.reused.toLocaleString('de-DE')} aus dem Vektor-Cache übernommen` : '';
  return `${summary.embedded.toLocaleString('de-DE')} Knoten eingebettet${reused}, Abdeckung ${pct} % (${summary.vectors.toLocaleString('de-DE')} von ${summary.nodes.toLocaleString('de-DE')}), ${seconds} s`;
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

// Name des Embedding-Anbieters, wie ihn der Code Review Graph in der Tabelle "embeddings" ablegt (openai:<Modell>@<Adresse>). Die Adresse gehört
// dazu: wechselt sie (auch nur der Hostname), gelten alle vorhandenen Vektoren als veraltet und werden neu berechnet. null ohne Adresse.
export function embeddingProviderName(env = process.env) {
  const base = String(env.CRG_OPENAI_BASE_URL || '').trim();
  const model = String(env.CRG_OPENAI_MODEL || '').trim();
  if (!base || !model) return null;
  let url;
  try { url = new URL(base); } catch { return null; }
  const scheme = url.protocol.replace(':', '').toLowerCase();
  const defaults = { http: '80', https: '443' };
  const host = url.hostname.toLowerCase();
  const hostPart = url.port && url.port !== defaults[scheme] ? `${host}:${url.port}` : host;
  const pathPart = url.pathname.replace(/\/+$/, '').replace(/\/embeddings$/, '').replace(/\/+$/, '');
  return `openai:${model}@${scheme}://${hostPart}${pathPart}`;
}
