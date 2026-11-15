import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runSetupService } from './setup-service.mjs';
import { runManagedRuntime } from './runtime.mjs';
import { supervise } from '../lib/supervisor.mjs';

// Propagated to ardai so startup errors can show the correct host-side Docker commands.
process.env.ARDAI_CONTAINER = '1';

const args = process.argv.slice(2);
if (!args.length) args.push('serve', '--no-open');
const script = fileURLToPath(new URL('../orchestrator.mjs', import.meta.url));
if (args[0] === 'setup-service' || args.includes('--setup')) {
  try { await runSetupService({ force: args.includes('--setup') }); }
  catch (error) { console.error(error.message); process.exit(1); }
} else if (process.env.ARDAI_SETUP_CONTROL && !process.env.ARDAI_SETUP_CHILD && ['serve', 'run', 'work'].includes(args[0])) {
  try { await runManagedRuntime({ args }); }
  catch (error) { console.error(error.message); process.exit(1); }
} else if (['serve', 'run', 'work'].includes(args[0])) {
  try { await supervise({ script, args }); }
  catch (error) { console.error(error.message); process.exit(1); }
} else {
  const child = spawn(process.execPath, [script, ...args], { stdio: 'inherit' });
  child.on('error', (error) => { console.error(error.message); process.exit(1); });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code) => process.exit(code ?? 1));
}
