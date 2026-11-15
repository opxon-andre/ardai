import fs from 'node:fs';
import path from 'node:path';
import { loadProject } from './project.mjs';

// A saved setup decision is not proof that the project still exists. In
// particular, upward discovery must not accept an unrelated parent project.
export function configuredSetupProject(projectDir, env = process.env) {
  if (!projectDir || !path.isAbsolute(projectDir)) return false;
  try {
    if (!fs.statSync(projectDir).isDirectory()) return false;
    return loadProject({ cwd: projectDir, env }).repoRoot === path.resolve(projectDir);
  } catch { return false; }
}
