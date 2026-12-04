// Die Oberfläche (serve) und der Runner sind getrennte Prozesse: Befehle gehen über die Inbox-Datei. Damit die Seite nach einem Klick
// nicht den alten Stand lädt, wartet die Antwort, bis der Runner die Zeile übernommen und danach den Zustand gespeichert hat.
import fs from 'node:fs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// true: übernommen und gespeichert; false: nach maxMs noch nicht übernommen (die Seite lädt danach erneut nach).
export async function waitForCommand({ inboxFile, stateFile, id, startedAt, maxMs, pollMs = 40 }) {
  const deadline = Date.now() + maxMs;
  const pending = () => { try { return fs.readFileSync(inboxFile, 'utf8').includes(id); } catch { return false; } };
  while (pending() && Date.now() < deadline) await sleep(pollMs);
  if (pending()) return false;
  const saved = () => { try { return fs.statSync(stateFile).mtimeMs >= startedAt; } catch { return true; } };
  while (!saved() && Date.now() < deadline) await sleep(pollMs);
  return saved();
}
