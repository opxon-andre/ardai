import { parseEnv } from 'node:util';

// Update only setup-owned settings; preserve unrelated values and comments.
// Single quotes prevent Compose from interpolating dollar signs in user input.
const quote = (value) => "'" + String(value).replaceAll("'", "\\'") + "'";
function* assignments(contents) {
  const lines = contents.replaceAll('\r\n', '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const chunk = [lines[i]];
    const match = lines[i].match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    // Consume quoted multiline values as one assignment, including old secrets.
    if (match && ['"', "'"].includes(match[2][0])) {
      const delimiter = match[2][0];
      let rest = match[2].slice(1), closed = false, escaped = false;
      while (true) {
        for (const char of rest) {
          if (escaped) { escaped = false; continue; }
          if (char === '\\') { escaped = true; continue; }
          if (char === delimiter) { closed = true; break; }
        }
        if (closed || i + 1 >= lines.length) break;
        rest = lines[++i]; chunk.push(rest); escaped = false;
      }
    }
    yield { chunk, match };
  }
}
export function mergeComposeEnv(contents, values) {
  const newline = contents.includes('\r\n') ? '\r\n' : '\n';
  const remaining = new Map(Object.entries(values));
  const out = [];
  for (const { chunk, match } of assignments(contents)) {
    if (match && Object.hasOwn(values, match[1])) {
      if (remaining.has(match[1])) { out.push(`${match[1]}=${quote(remaining.get(match[1]))}`); remaining.delete(match[1]); }
    } else out.push(...chunk);
  }
  while (out.length && !out.at(-1).trim()) out.pop();
  if (remaining.size) {
    out.push('', '# ardai setup: effective runtime settings (credentials remain in secret files)');
    for (const [key, value] of remaining) out.push(`${key}=${quote(value)}`);
  }
  return out.join(newline) + newline;
}
export function composeValues(candidate, root) {
  const values = {};
  for (const name of ['CODEX_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ARDAI_JIRA_EMAIL', 'ARDAI_JIRA_TOKEN', 'ARDAI_UI_TOKEN', 'ARDAI_ADMIN_PASSWORD', 'ARDAI_API_TOKEN']) {
    values[name] = ''; values[name + '_FILE'] = '';
  }
  return { ...values, ARDAI_GIT_TOKEN_FILE: '', ORCHESTRATOR_CONFIG: '', ...candidate.env,
    ARDAI_ROOT: root, ARDAI_PROJECT_DIR: candidate.projectDir, ARDAI_SETUP_REVISION: candidate.revision };
}

// Node dotenv does not decode Compose's escaped apostrophes in single quotes.
// Preserve those literally, including dollar signs and multiline values.
export function parseComposeEnv(contents) {
  const values = parseEnv(contents);
  for (const { chunk, match } of assignments(contents)) {
    if (!match || !match[2].startsWith("'")) continue;
    const quoted = [match[2], ...chunk.slice(1)].join('\n');
    let value = '';
    for (let i = 1; i < quoted.length; i++) {
      if (quoted[i] === "\\" && quoted[i + 1] === "'") { value += "'"; i++; }
      else if (quoted[i] === "'") break;
      else value += quoted[i];
    }
    values[match[1]] = value;
  }
  return values;
}
