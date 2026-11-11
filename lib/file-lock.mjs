import fs from 'node:fs';
import path from 'node:path';

// Atomic writes protect readers; this lock also serializes cross-process updates.
export function withFileLock(file, update, message = 'Datei wird gerade aktualisiert. Bitte erneut versuchen.') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  let fd;
  try { fd = fs.openSync(lock, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let pid, age = 0;
    try { pid = Number(fs.readFileSync(lock, 'utf8')); age = Date.now() - fs.statSync(lock).mtimeMs; }
    catch (e) { if (e.code === 'ENOENT') return withFileLock(file, update, message); }
    let stale = !pid && age > 60_000;
    if (pid > 0) {
      try { process.kill(pid, 0); }
      catch (e) { stale = e.code === 'ESRCH'; }
    }
    if (stale) { fs.rmSync(lock, { force: true }); return withFileLock(file, update, message); }
    throw new Error(message);
  }
  try { fs.writeFileSync(fd, String(process.pid)); return update(); }
  finally { fs.closeSync(fd); fs.rmSync(lock, { force: true }); }
}
