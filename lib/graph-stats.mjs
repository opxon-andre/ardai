import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

// One worker per graph with its own time limit: a slow graph (cold file cache, CPU load) no longer blanks all others.
// timeoutMs applies to each graph.
function readOne(source, timeoutMs) {
  return new Promise((resolve) => {
    const completed = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(new URL('./graph-stats-worker.mjs', import.meta.url), {
      workerData: { sources: [source], completed: completed.buffer }, execArgv: ['--no-warnings'],
    });
    let settled = false;
    const finish = (graph) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(graph);
    };
    const unavailable = (reason) => ({ name: source.name, status: 'unavailable', reason });
    const timer = setTimeout(() => {
      // Message delivery can be delayed by synchronous Git in the main thread.
      // A completed worker must never be mistaken for a slow database query.
      if (Atomics.load(completed, 0)) return;
      finish(unavailable('timeout')); void worker.terminate();
    }, timeoutMs);
    worker.once('message', (graphs) => finish(graphs[0] || unavailable('worker-error')));
    worker.once('error', () => finish(unavailable('worker-error')));
    worker.once('exit', () => finish(unavailable('worker-error')));
  }).catch(() => ({ name: source.name, status: 'unavailable', reason: 'worker-error' }));
}

export async function readGraphs(sources, { timeoutMs = 30000 } = {}) {
  const graphs = [];
  for (const source of sources) graphs.push(await readOne(source, timeoutMs));
  return graphs;
}

const MAX_RETRIES = 5;
const RETRY_DELAY_MS = 30_000;

// Snapshot stays synchronous for the report. SQLite scans run off the main loop,
// once initially and after invalidation by a successful ticket merge. Reads never
// overlap or create/migrate an index.
export class GraphStatistics {
  constructor({ repoRoot, worktreeRoot, agents, enabled, onUpdate = () => {}, timeoutMs }) {
    Object.assign(this, { repoRoot, worktreeRoot, agents, enabled, onUpdate, timeoutMs });
    this.data = { enabled, graphs: [], loading: false };
    this.dirty = true;
    this.retries = 0;
  }

  invalidate() { this.dirty = true; }

  snapshot() {
    if (!this.pending && this.dirty) {
      this.dirty = false;
      const sources = [{ name: 'Projekt', dir: this.repoRoot },
        ...Object.entries(this.agents).map(([name, cfg]) => ({ name, dir: path.join(this.worktreeRoot, name), enabled: cfg.enabled }))]
        .map((s) => ({ ...s, file: path.join(s.dir, '.code-review-graph', 'graph.db') }))
        .filter((s) => fs.existsSync(s.file) || (this.enabled && s.enabled));
      if (sources.length) {
        this.data = { ...this.data, loading: true };
        this.pending = readGraphs(sources, { timeoutMs: this.timeoutMs }).then((graphs) => {
          this.data = { enabled: this.enabled, graphs, loading: false, checkedAt: Date.now() };
          // Timeouts (e.g. cold file cache after a restart) must not stay on screen until the next merge: read again shortly.
          if (graphs.some((g) => g.reason === 'timeout') && this.retries < MAX_RETRIES) {
            this.retries += 1;
            setTimeout(() => this.invalidate(), RETRY_DELAY_MS * this.retries).unref?.();
          } else if (!graphs.some((g) => g.reason === 'timeout')) this.retries = 0;
        }).finally(() => {
          this.pending = null;
          // A merge during the read must not be lost; coalesce such events into
          // one follow-up read after the current worker finishes.
          if (this.dirty) this.snapshot();
          this.onUpdate();
        });
      }
    }
    return this.data;
  }
}
