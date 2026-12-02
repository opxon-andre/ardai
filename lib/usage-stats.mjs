// Nutzungsstatistik: wie benutzen die Agent-Familien (claude, codex) den Code Review Graph, die Embeddings und die übrigen Werkzeuge,
// und was leistet Ollama. Tageszähler in einer Datei im Laufzeitordner (usage-stats.json); mehrere Prozesse (Oberfläche, Runner)
// addieren ihre Zähler additiv. Die Auswertung fasst Tage zu 1 Tag, 1 Woche und 1 Monat zusammen.
import fs from 'node:fs';
import path from 'node:path';

const KEEP_DAYS = 400;
export const RANGES = { day: 1, week: 7, month: 30 };
export const TOOL_CATEGORIES = ['shell', 'edit', 'read', 'web', 'mcp', 'other'];

export const dayKey = (ms = Date.now()) => {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const CLAUDE_CATEGORY = { Bash: 'shell', Edit: 'edit', Write: 'edit', NotebookEdit: 'edit', Read: 'read', Glob: 'read', Grep: 'read', WebSearch: 'web', WebFetch: 'web' };

// "search_mode" der Antwort von semantic_search_nodes_tool: fts (nur Volltext), hybrid (mit Embeddings), none (kein Treffer).
export function searchModeOf(result) {
  const text = typeof result === 'string' ? result : JSON.stringify(result ?? '');
  const m = /search_mode\W+(\w+)/.exec(text);
  if (m) return m[1];
  return /validation error|"?is_error"?\W+true/i.test(text) ? 'error' : 'other';
}

// Wertet die Ereignisse eines Agent-Laufs aus (Zeile für Zeile): feed(Ereignis) -> Liste { category, tool, mode? }.
// category: 'graph' (Code Review Graph) oder eine aus TOOL_CATEGORIES. Der Suchmodus kommt erst mit der Antwort des Werkzeugs.
export function createToolParser(kind) {
  const pending = new Map(); // Claude: tool_use_id -> Werkzeugname der Graph-Suche
  const graphName = (n) => { const m = /^mcp__code-review-graph__(.+)$/.exec(n); return m ? m[1] : null; };
  return {
    feed(ev) {
      const out = [];
      if (!ev || typeof ev !== 'object') return out;
      if (kind === 'claude') {
        if (ev.type === 'assistant') {
          for (const b of ev.message?.content || []) {
            if (b?.type !== 'tool_use') continue;
            const g = graphName(String(b.name));
            if (g) { out.push({ category: 'graph', tool: g }); if (g === 'semantic_search_nodes_tool') pending.set(b.id, g); }
            else out.push({ category: CLAUDE_CATEGORY[b.name] || (String(b.name).startsWith('mcp__') ? 'mcp' : 'other'), tool: String(b.name) });
          }
        } else if (ev.type === 'user') {
          for (const b of ev.message?.content || []) {
            if (b?.type === 'tool_result' && pending.has(b.tool_use_id)) { pending.delete(b.tool_use_id); out.push({ category: 'graph', tool: 'semantic_search_nodes_tool', mode: searchModeOf(b.content), resultOnly: true }); }
          }
        }
        return out;
      }
      const it = ev.item;
      if (ev.type !== 'item.completed' || !it) return out;
      if (it.type === 'command_execution') out.push({ category: 'shell', tool: 'command' });
      else if (it.type === 'file_change') out.push({ category: 'edit', tool: 'file_change' });
      else if (it.type === 'web_search') out.push({ category: 'web', tool: 'web_search' });
      else if (it.type === 'mcp_tool_call') {
        if (it.server === 'code-review-graph') {
          const e = { category: 'graph', tool: String(it.tool) };
          if (it.tool === 'semantic_search_nodes_tool') e.mode = searchModeOf(it.result ?? it.error);
          out.push(e);
        } else out.push({ category: 'mcp', tool: `${it.server}__${it.tool}` });
      }
      return out;
    },
  };
}

const bump = (obj, key, n = 1) => { obj[key] = (obj[key] || 0) + n; };

// Zähler eines Tages: { agents: { <Familie>: { runs, tools: { shell, ... }, graph: { calls, byTool: {}, search: { fts, hybrid, ... } } } }, ollama: { status, ... } }
export function applyToolEvent(day, family, event) {
  const a = ((day.agents ||= {})[family] ||= { runs: 0, tools: {}, graph: { calls: 0, byTool: {}, search: {} } });
  if (event.category === 'graph') {
    if (!event.resultOnly) { a.graph.calls += 1; bump(a.graph.byTool, event.tool); }
    if (event.mode) bump(a.graph.search, event.mode);
  } else bump(a.tools, event.category);
}

export function createUsageStore(file, { now = Date.now, flushMs = 15_000 } = {}) {
  let pending = []; // [{ day, family?, ... }]
  let timer = null;

  const read = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' && j.days ? j : { version: 1, days: {} }; } catch { return { version: 1, days: {} }; } };
  const write = (data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const keys = Object.keys(data.days).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete data.days[k];
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  };
  // Einfache Sperre gegen gleichzeitiges Schreiben der Prozesse (Oberfläche, Runner); veraltete Sperren (> 10 s) werden übernommen.
  const withLock = (fn) => {
    const lock = `${file}.lock`;
    for (let i = 0; i < 40; i++) {
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; }
      catch { try { if (Date.now() - fs.statSync(lock).mtimeMs > 10_000) fs.rmSync(lock, { force: true }); } catch { /* weg */ } const t = Date.now(); while (Date.now() - t < 25) { /* kurz warten */ } }
    }
    try { return fn(); } finally { try { fs.rmSync(lock, { force: true }); } catch { /* egal */ } }
  };

  const store = {
    file,
    // Ereignisse vormerken, gesammelt schreiben (nie bei jedem Aufruf)
    toolEvent(family, event) { pending.push({ kind: 'tool', day: dayKey(now()), family, event }); store.schedule(); },
    run(family) { pending.push({ kind: 'run', day: dayKey(now()), family }); store.schedule(); },
    ollama(key, n = 1) { pending.push({ kind: 'ollama', day: dayKey(now()), key, n }); store.schedule(); },
    schedule() { if (!timer) { timer = setTimeout(() => { timer = null; store.flush(); }, flushMs); timer.unref?.(); } },
    flush() {
      if (!pending.length) return;
      const batch = pending; pending = [];
      try {
        withLock(() => {
          const data = read();
          for (const p of batch) {
            const day = (data.days[p.day] ||= {});
            if (p.kind === 'tool') applyToolEvent(day, p.family, p.event);
            else if (p.kind === 'run') { const a = ((day.agents ||= {})[p.family] ||= { runs: 0, tools: {}, graph: { calls: 0, byTool: {}, search: {} } }); a.runs += 1; }
            else bump((day.ollama ||= {}), p.key, p.n);
          }
          write(data);
        });
      } catch { pending = batch.concat(pending); /* nächster Versuch */ }
    },
    read,
    // Einmalige Übernahme aus den vorhandenen Agent-Logs (Ereigniszeit = Startzeit des Laufs aus dem Dateinamen)
    backfill(logsDir, familyOf) {
      let files = [];
      try { files = fs.readdirSync(logsDir).filter((f) => f.endsWith('.jsonl')); } catch { return 0; }
      return withLock(() => {
        const data = read();
        if (data.backfilled) return 0;
        let runs = 0;
        for (const f of files) {
          const m = /^(.+)-(\d{13})\.jsonl$/.exec(f);
          if (!m) continue;
          const family = familyOf(m[1]);
          if (!family) continue;
          const day = (data.days[dayKey(Number(m[2]))] ||= {});
          const parser = createToolParser(family);
          ((day.agents ||= {})[family] ||= { runs: 0, tools: {}, graph: { calls: 0, byTool: {}, search: {} } }).runs += 1; runs += 1;
          let text = '';
          try { text = fs.readFileSync(path.join(logsDir, f), 'utf8'); } catch { continue; }
          for (const line of text.split('\n')) {
            if (!line.startsWith('{')) continue;
            let ev; try { ev = JSON.parse(line); } catch { continue; }
            for (const e of parser.feed(ev)) applyToolEvent(day, family, e);
          }
        }
        data.backfilled = new Date(now()).toISOString();
        write(data);
        return runs;
      });
    },
  };
  return store;
}

// Auswertung: Tage der letzten 1/7/30 (einschließlich heute) je Familie zusammenfassen.
export function summarize(data, { now = Date.now, ranges = RANGES } = {}) {
  const out = {};
  for (const [name, days] of Object.entries(ranges)) {
    const keys = [];
    for (let i = 0; i < days; i++) keys.push(dayKey(now() - i * 86_400_000));
    const agents = {}; const ollama = {};
    for (const k of keys) {
      const d = data.days?.[k]; if (!d) continue;
      for (const [family, a] of Object.entries(d.agents || {})) {
        const t = (agents[family] ||= { runs: 0, tools: {}, graph: { calls: 0, byTool: {}, search: {} } });
        t.runs += a.runs || 0;
        for (const [c, n] of Object.entries(a.tools || {})) bump(t.tools, c, n);
        t.graph.calls += a.graph?.calls || 0;
        for (const [c, n] of Object.entries(a.graph?.byTool || {})) bump(t.graph.byTool, c, n);
        for (const [c, n] of Object.entries(a.graph?.search || {})) bump(t.graph.search, c, n);
      }
      for (const [c, n] of Object.entries(d.ollama || {})) bump(ollama, c, n);
    }
    out[name] = { days, agents, ollama };
  }
  return { ranges: out, backfilled: data.backfilled || null, firstDay: Object.keys(data.days || {}).sort()[0] || null };
}
