// Embeddings of the code-review-graph per worktree. `code_review_graph update|build` does not embed, so new or changed
// nodes stay without a vector until this runs. Only nodes with a changed text hash are recomputed.

// Python run with the interpreter from codeGraph.python: argv[1] = worktree.
export const EMBED_SCRIPT = `
import sys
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
print(f"{n} Knoten neu eingebettet, gesamt {emb.count()}")
emb.close()
`;

// enabled: codeGraph.embed !== false and CRG_OPENAI_BASE_URL set. waitSeconds: how long an agent start may wait for the
// refresh (the job keeps running in the background afterwards). timeoutMinutes: hard limit of the job (first run ~2 h).
export function embedOptions(codeGraph = {}, env = process.env) {
  return {
    enabled: codeGraph.embed !== false && Boolean(String(env.CRG_OPENAI_BASE_URL || '').trim()),
    waitSeconds: Number(codeGraph.embedWaitSeconds ?? 120),
    timeoutMinutes: Number(codeGraph.embedTimeoutMinutes ?? 240),
  };
}
