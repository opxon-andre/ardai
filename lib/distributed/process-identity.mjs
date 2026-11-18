import fs from 'node:fs';
import { isAlive } from '../platform.mjs';

export function processIdentity(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || process.platform !== 'linux') return null;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { boot: fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(), namespace: fs.readlinkSync(`/proc/${pid}/ns/pid`), started: fields[19] };
  } catch { return null; }
}
export function originalProcessAlive(execution) {
  if (!isAlive(execution.pid)) return false;
  // On platforms without a verifiable birth identity an uncertain live PID
  // blocks automatic resume. A PID alone never authorizes killing a process.
  if (!execution.processIdentity) return true;
  const current = processIdentity(execution.pid), old = execution.processIdentity;
  return Boolean(current && current.boot === old.boot && current.namespace === old.namespace && current.started === old.started);
}
