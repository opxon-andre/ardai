import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = '.ardai';
export const dataDir = (root) => path.join(root, DATA_DIR);
export const dataFile = (root, name) => path.join(dataDir(root), name);
// Compatibility reads only: all new metadata is written below .ardai/.
export function existingDataFile(root, name) {
  const current = dataFile(root, name);
  return fs.existsSync(current) ? current : path.join(root, name);
}
export function prepareDataDirectory(root) {
  const dir = dataDir(root);
  if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) throw new Error('.ardai darf kein symbolischer Link sein.');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, '.gitignore');
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('.ardai/.gitignore darf kein symbolischer Link sein.');
  const previous = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const additions = ['.ardai.env', '.orchestrator/', '.orchestrator-run/', 'results/', '.migration-backup/', '*.lock'].filter((line) => !previous.split(/\r?\n/).includes(line));
  if (additions.length) fs.writeFileSync(file, previous.replace(/\s*$/, '') + '\n' + additions.join('\n') + '\n');
  return dir;
}
