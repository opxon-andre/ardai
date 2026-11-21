// Chat mit einem lokalen Modell (Ollama) und fester Werkzeugliste. Das Modell wählt nur Werkzeuge; ardai führt aus.
// Lesende Werkzeuge laufen sofort, schreibende (Jira, Zustand) warten auf die Bestätigung per Klick. Ticketinhalte sind
// Daten, keine Anweisungen: Schreibaktionen können deshalb nie ohne Zutun des Menschen ausgelöst werden.
// Die Antwort braucht auf einer CPU lange: send() kehrt sofort zurück, die Seite fragt den Stand ab.

export const CHAT_NUM_CTX = 8192;
const MAX_TOOL_RESULT = 3000;   // Zeichen je Werkzeugergebnis: kurzer Kontext spart CPU-Zeit
const MAX_HISTORY = 30;         // Nachrichten, ohne den Systemtext
const MAX_CONVERSATIONS = 20;

const clip = (value, max) => { const text = typeof value === 'string' ? value : JSON.stringify(value); return text.length > max ? `${text.slice(0, max)} …(gekürzt)` : text; };

// Einfache Prüfung der Modellargumente gegen das Schema (Typ und Pflichtfelder), damit kein Müll ausgeführt wird.
export function validateArgs(schema = {}, args) {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) return 'Argumente müssen ein Objekt sein.';
  for (const key of schema.required || []) if (args[key] === undefined || args[key] === null || args[key] === '') return `Pflichtfeld fehlt: ${key}`;
  for (const [key, spec] of Object.entries(schema.properties || {})) {
    const value = args[key];
    if (value === undefined) continue;
    const ok = spec.type === 'array' ? Array.isArray(value) && value.every((x) => typeof x === (spec.items?.type || 'string'))
      : spec.type === 'integer' ? Number.isInteger(value) : typeof value === spec.type;
    if (!ok) return `Feld ${key}: Typ ${spec.type} erwartet.`;
  }
  return null;
}

// Kleine Modelle schreiben den Werkzeugaufruf oft als JSON-Text in die Antwort, statt tool_calls zu senden. Ein JSON-Objekt mit
// bekanntem Werkzeugnamen gilt dann als Aufruf; Text davor/danach bleibt unberücksichtigt.
export function textToolCall(content, names) {
  const text = String(content || '');
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    const name = value.name || value.function?.name || value.tool;
    if (!names.includes(name)) return null;
    return { function: { name, arguments: value.parameters ?? value.arguments ?? value.function?.arguments ?? {} } };
  } catch { return null; }
}

// Leere Angaben (""/null) für optionale Felder weglassen: Modelle füllen gern alle Felder aus.
const dropEmpty = (args) => (args && typeof args === 'object' && !Array.isArray(args) ? Object.fromEntries(Object.entries(args).filter(([, v]) => v !== '' && v !== null)) : args);

export function toolSpecs(tools) {
  return tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: `${tool.write ? '[ändert Daten, braucht Bestätigung] ' : ''}${tool.description}`, parameters: tool.parameters } }));
}

export function createChat({ plan, tools, system, fetchImpl = globalThis.fetch, now = () => Date.now(), maxRounds = 6, newId = () => Math.random().toString(36).slice(2, 10) }) {
  const conversations = new Map();
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  function conversation(cid) {
    let conv = conversations.get(cid);
    if (!conv) {
      if (conversations.size >= MAX_CONVERSATIONS) conversations.delete([...conversations.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)[0][0]);
      conv = { cid, history: [], view: [], pending: new Map(), busy: false, error: '', updatedAt: now() };
      conversations.set(cid, conv);
    }
    return conv;
  }
  const note = (conv, role, text) => { conv.view.push({ role, text: clip(text, 4000), at: new Date(now()).toISOString() }); conv.updatedAt = now(); };
  const trim = (conv) => { if (conv.history.length > MAX_HISTORY) conv.history.splice(0, conv.history.length - MAX_HISTORY); while (conv.history[0]?.role === 'tool') conv.history.shift(); };

  async function ask(conv, current) {
    const response = await fetchImpl(`${current.url}/api/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: current.model, stream: false, keep_alive: current.keepAlive, tools: toolSpecs(tools),
        options: { temperature: 0.2, num_ctx: CHAT_NUM_CTX }, messages: [{ role: 'system', content: system() }, ...conv.history] }),
      signal: AbortSignal.timeout(current.timeoutSeconds * 1000),
    });
    if (!response.ok) throw new Error(`Ollama HTTP ${response.status}`);
    const message = (await response.json())?.message;
    if (!message) throw new Error('Leere Antwort von Ollama.');
    return message;
  }

  async function run(conv) {
    conv.busy = true; conv.error = '';
    try {
      for (let round = 0; round < maxRounds; round += 1) {
        const current = await plan();
        if (!current.available) throw new Error(current.reason || 'Ollama nicht verfügbar.');
        trim(conv);
        const message = await ask(conv, current);
        let calls = message.tool_calls || [];
        const asText = calls.length ? null : textToolCall(message.content, [...byName.keys()]);
        if (asText) { calls = [asText]; message.content = ''; }
        conv.history.push({ role: 'assistant', content: message.content || '', ...(calls.length ? { tool_calls: calls } : {}) });
        if (String(message.content || '').trim()) note(conv, 'assistant', message.content.trim());
        if (!calls.length) return;
        for (const call of calls) await handle(conv, call);
        if (conv.pending.size) return; // wartet auf Bestätigung
      }
      note(conv, 'note', 'Abgebrochen: zu viele Werkzeugaufrufe in Folge.');
    } catch (error) {
      conv.error = String(error?.name === 'TimeoutError' ? 'Zeitlimit von Ollama überschritten.' : error?.message || error).slice(0, 300);
    } finally { conv.busy = false; conv.updatedAt = now(); }
  }

  async function handle(conv, call) {
    const name = call?.function?.name;
    let args = call?.function?.arguments ?? {};
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = null; } }
    args = dropEmpty(args);
    const reply = (text) => { const msg = { role: 'tool', tool_name: name, content: clip(text, MAX_TOOL_RESULT) }; conv.history.push(msg); return msg; };
    const tool = byName.get(name);
    if (!tool) { reply(`Unbekanntes Werkzeug. Verfügbar: ${[...byName.keys()].join(', ')}`); return; }
    const problem = validateArgs(tool.parameters, args);
    if (problem) { reply(`Ungültige Argumente: ${problem}`); return; }
    if (tool.write) {
      const id = newId();
      const summary = tool.describe ? tool.describe(args) : `${name} ${JSON.stringify(args)}`;
      conv.pending.set(id, { id, tool: name, args, summary, message: reply('Wartet auf Bestätigung durch den Menschen.') });
      note(conv, 'pending', summary);
      return;
    }
    try { const result = await tool.run(args); reply(result); note(conv, 'tool', `${name}(${clip(args, 200)})`); }
    catch (error) { reply(`Fehler: ${error.message}`); note(conv, 'tool', `${name}: Fehler ${error.message}`); }
  }

  return {
    send(cid, text) {
      const conv = conversation(String(cid));
      const content = String(text ?? '').trim();
      if (!content) throw new Error('Leere Nachricht.');
      if (content.length > 4000) throw new Error('Nachricht zu lang (höchstens 4000 Zeichen).');
      if (conv.busy) throw new Error('Das Modell antwortet noch.');
      if (conv.pending.size) throw new Error('Erst die offenen Aktionen bestätigen oder verwerfen.');
      conv.history.push({ role: 'user', content });
      note(conv, 'user', content);
      run(conv);
      return { started: true };
    },
    async confirm(cid, id, approve) {
      const conv = conversation(String(cid));
      const item = conv.pending.get(id);
      if (!item) throw new Error('Unbekannte oder bereits erledigte Aktion.');
      conv.pending.delete(id);
      if (approve) {
        const tool = byName.get(item.tool);
        try {
          const result = await tool.run(item.args);
          item.message.content = clip(`Ausgeführt: ${typeof result === 'string' ? result : JSON.stringify(result)}`, MAX_TOOL_RESULT);
          note(conv, 'done', `${item.summary} – ausgeführt${typeof result === 'string' && result ? `: ${result}` : ''}`);
        } catch (error) {
          item.message.content = `Fehlgeschlagen: ${error.message}`;
          note(conv, 'error', `${item.summary} – fehlgeschlagen: ${error.message}`);
        }
      } else {
        item.message.content = 'Vom Menschen verworfen.';
        note(conv, 'note', `${item.summary} – verworfen`);
      }
      if (!conv.pending.size && !conv.busy) run(conv); // das Modell kommentiert das Ergebnis, ohne dass der Aufruf wartet
      return { remaining: conv.pending.size };
    },
    reset(cid) { conversations.delete(String(cid)); },
    state(cid) {
      const conv = conversations.get(String(cid));
      return conv ? { busy: conv.busy, error: conv.error, messages: conv.view, pending: [...conv.pending.values()].map(({ id, tool, summary }) => ({ id, tool, summary })) }
        : { busy: false, error: '', messages: [], pending: [] };
    },
  };
}
