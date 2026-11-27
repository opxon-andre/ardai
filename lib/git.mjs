import fs from 'node:fs';
import path from 'node:path';
import { sh, shAsync } from './util.mjs';

export function renderPrePushHook(template, worktreeRoot) {
  const root = worktreeRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  const quoted = `'${root.replace(/'/g, `'"'"'`)}'`;
  return template.replace(/\r\n/g, '\n').replace('__ARDAI_WORKTREE_ROOT__', () => quoted);
}

export class Git {
  constructor(repoRoot, config) {
    this.repoRoot = repoRoot;
    this.cfg = config;
    this.worktreeRoot = path.resolve(repoRoot, config.worktreeRoot);
  }

  git(cwd, args, opts) {
    return sh('git', ['-C', cwd, ...args], opts);
  }

  worktreePath(name) {
    return path.join(this.worktreeRoot, name);
  }

  branchExists(ref) {
    return this.git(this.repoRoot, ['rev-parse', '--verify', '--quiet', ref], { check: false }).code === 0;
  }

  fetch() {
    this.git(this.repoRoot, ['fetch', '--prune', this.cfg.remote], { check: false });
  }

  mergedBranches(base = this.cfg.baseBranch) {
    const result = this.git(this.repoRoot, ['for-each-ref', '--format=%(refname)', '--merged', base, 'refs/heads/'], { check: false });
    return new Set(result.code === 0 ? result.stdout.split(/\r?\n/).filter(Boolean) : []);
  }

  ensureIntegrationBranch() {
    const { integrationBranch: ib, baseBranch, remote } = this.cfg;
    if (!this.branchExists(`refs/heads/${ib}`)) {
      const start = this.branchExists(`refs/remotes/${remote}/${ib}`) ? `${remote}/${ib}` : baseBranch;
      this.git(this.repoRoot, ['branch', ib, start]);
    }
  }

  ensureWorktree(name, ref) {
    const wt = this.worktreePath(name);
    if (fs.existsSync(path.join(wt, '.git'))) {
      const common = (dir) => fs.realpathSync.native(path.resolve(dir,this.git(dir, ['rev-parse', '--git-common-dir']).stdout));
      if (common(wt) !== common(this.repoRoot)) throw new Error(`Worktree ${wt} gehört zu einem anderen Repository. Eigene worktreeRoot konfigurieren.`);
      return wt;
    }
    fs.mkdirSync(this.worktreeRoot, { recursive: true });
    const args = ref ? ['worktree', 'add', wt, ref] : ['worktree', 'add', '--detach', wt, this.cfg.integrationBranch];
    this.git(this.repoRoot, args);
    return wt;
  }

  isDirty(wt) {
    return this.git(wt, ['status', '--porcelain']).stdout.length > 0;
  }

  currentBranch(wt) {
    return this.git(wt, ['branch', '--show-current']).stdout;
  }

  // Bringt den Agent-Worktree auf den Task-Branch. Existiert der Branch remote
  // schon (z. B. weil der andere Agent vor einem Outage gepusht hat), wird von
  // dort fortgesetzt, sonst neu von integration abgezweigt.
  async checkoutTaskBranch(wt, branch) {
    const { remote, integrationBranch } = this.cfg;
    const run = (cwd, args, opts) => shAsync('git', ['-C', cwd, ...args], opts);
    const exists = async (ref) => (await run(this.repoRoot, ['rev-parse', '--verify', '--quiet', ref], { check: false })).code === 0;
    await run(this.repoRoot, ['fetch', '--prune', remote], { check: false });
    if (await exists(`refs/heads/${branch}`)) {
      await run(wt, ['switch', branch]);
      if (await exists(`refs/remotes/${remote}/${branch}`)) {
        await run(wt, ['merge', '--ff-only', `${remote}/${branch}`], { check: false });
      }
    } else if (await exists(`refs/remotes/${remote}/${branch}`)) {
      await run(wt, ['switch', '-c', branch, '--track', `${remote}/${branch}`]);
    } else {
      await run(wt, ['switch', '-c', branch, integrationBranch]);
    }
  }

  // Sichert nach Outage/Abbruch alles, was der Agent nicht mehr committen
  // konnte, und gibt den Branch frei, damit der andere Worktree ihn auschecken kann.
  autosaveAndRelease(wt, branch, reason) {
    if (!branch || this.currentBranch(wt) !== branch) {
      this.git(wt, ['switch', '--detach'], { check: false });
      return false;
    }
    let saved = false;
    if (this.isDirty(wt)) {
      this.git(wt, ['add', '-A']);
      this.git(wt, ['commit', '--no-verify', '-m', `wip(orchestrator): Autosave nach ${reason}`]);
      saved = true;
    }
    this.git(wt, ['push', '-u', this.cfg.remote, branch], { check: false });
    this.git(wt, ['switch', '--detach']);
    return saved;
  }

  // Sichert den Arbeitsstand eines laufenden Agenten unter refs/ardai/wip/<task>, ohne Branch, Index oder
  // Arbeitsverzeichnis des Agenten anzufassen: temporärer Index, Commit mit Task-Branch-HEAD als Elternteil.
  // Gibt den Commit zurück, oder null, wenn sich seit dem letzten Checkpoint nichts geändert hat.
  checkpoint(wt, taskId) {
    const ref = `refs/ardai/wip/${taskId}`;
    const gitDir = path.resolve(wt, this.git(wt, ['rev-parse', '--git-dir']).stdout);
    const index = path.join(gitDir, `ardai-wip-${process.pid}.index`);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    try {
      const head = this.git(wt, ['rev-parse', '--verify', '--quiet', 'HEAD'], { check: false });
      if (head.code === 0) this.git(wt, ['read-tree', 'HEAD'], { env });
      this.git(wt, ['add', '-A'], { env });
      const tree = this.git(wt, ['write-tree'], { env }).stdout;
      const previous = this.git(wt, ['rev-parse', '--verify', '--quiet', `${ref}^{tree}`], { check: false });
      const base = head.code === 0 ? head.stdout : null;
      const baseTree = base ? this.git(wt, ['rev-parse', `${base}^{tree}`]).stdout : null;
      if (previous.code === 0 ? previous.stdout === tree : baseTree === tree) return null;
      const message = `wip(${taskId}): Checkpoint ${new Date().toISOString()}`;
      const commit = this.git(wt, ['commit-tree', tree, ...(base ? ['-p', base] : []), '-m', message], { env }).stdout;
      this.git(wt, ['update-ref', ref, commit]);
      if (this.cfg.pushCheckpoints !== false) this.git(wt, ['push', '-q', '--force', this.cfg.remote, `${ref}:${ref}`], { check: false });
      return commit;
    } finally {
      fs.rmSync(index, { force: true });
    }
  }

  hasRemote() {
    return this.git(this.repoRoot, ['remote', 'get-url', this.cfg.remote], { check: false }).code === 0;
  }

  // Integrations-Worktree auf den Stand von origin/integration bringen. Ist der lokale Branch von der
  // Gegenstelle abgewichen (z. B. weil jemand direkt auf integration gepusht hat), wird NICHT weitergemergt:
  // sonst entstünden zwei Historien, und jeder spätere Push würde abgelehnt.
  prepareIntegration() {
    const { integrationBranch, remote } = this.cfg;
    const wt = this.ensureWorktree('integration');
    if (this.currentBranch(wt) !== integrationBranch) {
      // Häufigste Ursache: der Projekt-Checkout steht selbst auf dem Integrationsbranch, den ein Branch nur einmal belegen kann.
      const sw = this.git(wt, ['switch', integrationBranch], { check: false });
      if (sw.code !== 0) return { wt, error: { ok: false, kind: 'prepare', detail: `${integrationBranch} lässt sich im Integrations-Worktree nicht auschecken: ${sw.stderr || sw.stdout}` } };
    }
    if (this.branchExists(`refs/remotes/${remote}/${integrationBranch}`)) {
      const ff = this.git(wt, ['merge', '--ff-only', `${remote}/${integrationBranch}`], { check: false });
      if (ff.code !== 0) {
        return { wt, error: { ok: false, kind: 'diverged', detail: `${integrationBranch} und ${remote}/${integrationBranch} sind auseinandergelaufen: ${ff.stderr || ff.stdout}` } };
      }
    }
    return { wt };
  }

  // Push von integration. Wird er abgelehnt, nimmt ein Reset den lokalen Merge zurück: ein Merge, der
  // nur lokal existiert, würde sonst als Erfolg gelten und die Historien dauerhaft trennen.
  pushIntegration(wt, before) {
    const { integrationBranch, remote } = this.cfg;
    if (!this.hasRemote()) return { ok: true };
    const push = this.git(wt, ['push', remote, integrationBranch], { check: false });
    if (push.code === 0) return { ok: true };
    this.git(wt, ['reset', '--hard', before], { check: false });
    return { ok: false, kind: 'push', detail: `Push nach ${remote}/${integrationBranch} abgelehnt: ${push.stderr || push.stdout}` };
  }

  mergeIntoIntegration(branch, message) {
    const prepared = this.prepareIntegration();
    if (prepared.error) return prepared.error;
    const { wt } = prepared;
    const before = this.git(wt, ['rev-parse', 'HEAD']).stdout;
    const res = this.git(wt, ['merge', '--no-ff', '-m', message, branch], { check: false });
    if (res.code !== 0) {
      this.git(wt, ['merge', '--abort'], { check: false });
      return { ok: false, kind: 'conflict', detail: res.stdout || res.stderr };
    }
    this.removeHandoff(wt, branch);
    return this.pushIntegration(wt, before);
  }

  // Die Handoff-Datei dient nur dem Arbeitsstand der Aufgabe. Nach dem Merge gehört sie nicht in den Integrationsbranch
  // (die Historie des Task-Branches behält sie). Fehler sind nicht fatal: der Merge selbst gilt.
  removeHandoff(wt, branch) {
    if (this.cfg.removeHandoffAfterMerge === false) return;
    const id = /^task\/(.+)$/.exec(branch)?.[1];
    if (!id) return;
    const rel = `.handoff/${id}.md`;
    if (this.git(wt, ['ls-files', '--error-unmatch', rel], { check: false }).code !== 0) return;
    if (this.git(wt, ['rm', '-q', rel], { check: false }).code !== 0) return;
    this.git(wt, ['commit', '-q', '-m', `Handoff ${id} entfernt (Aufgabe gemergt)`], { check: false });
  }

  // Referenz von main, gegen die verglichen und gemergt wird: bevorzugt die Gegenstelle.
  baseRef() {
    const { baseBranch, remote } = this.cfg;
    const candidates = [`${remote}/${baseBranch}`, baseBranch];
    return candidates.find((ref) => this.branchExists(`refs/remotes/${ref}`) || this.branchExists(`refs/heads/${ref}`)) || null;
  }

  async fetchAsync() {
    if (!this.hasRemote()) return;
    await shAsync('git', ['-C', this.repoRoot, 'fetch', '--prune', this.cfg.remote], { check: false });
  }

  // Commits in main, die integration noch nicht enthält. null, wenn eine der beiden Seiten fehlt.
  mainAhead(limit = 10) {
    const { integrationBranch } = this.cfg;
    const base = this.baseRef();
    if (!base || !this.branchExists(`refs/heads/${integrationBranch}`)) return null;
    // Maßgeblich ist der aktuellere Stand von integration (lokal oder Remote): hat eine andere Instanz schon gemergt und gepusht, fehlt nichts mehr.
    const remoteIntegration = `${this.cfg.remote}/${integrationBranch}`;
    const range = [base, '--not', integrationBranch, ...(this.branchExists(`refs/remotes/${remoteIntegration}`) ? [remoteIntegration] : [])];
    // Commits, die nur die Instanzliste ändern, zählen nicht: die Oberfläche schreibt sie direkt nach main.
    const scope = ['--', '.', ':(exclude)ardai.instances.json'];
    const count = Number(this.git(this.repoRoot, ['rev-list', '--count', ...range, ...scope], { check: false }).stdout);
    if (!Number.isInteger(count)) return null;
    const log = this.git(this.repoRoot, ['log', `-n${limit}`, '--format=%h%x09%s', ...range, ...scope], { check: false }).stdout;
    const commits = log.split(/\r?\n/).filter(Boolean).map((line) => { const [sha, ...subject] = line.split('\t'); return { sha, subject: subject.join('\t') }; });
    return { base, count, commits };
  }

  // Bewusst ausgelöster Merge von main in integration. Bei Konflikten wird abgebrochen: es bleibt kein
  // halber Merge zurück, und die betroffenen Dateien stehen im Ergebnis.
  mergeMain() {
    const { integrationBranch } = this.cfg;
    const base = this.baseRef();
    if (!base) return { ok: false, kind: 'missing', detail: `Basis-Branch ${this.cfg.baseBranch} nicht gefunden` };
    const prepared = this.prepareIntegration();
    if (prepared.error) return prepared.error;
    const { wt } = prepared;
    if (this.git(wt, ['merge-base', '--is-ancestor', base, 'HEAD'], { check: false }).code === 0) {
      return { ok: true, merged: 0, detail: `${integrationBranch} enthält ${base} bereits` };
    }
    const before = this.git(wt, ['rev-parse', 'HEAD']).stdout;
    const merged = Number(this.git(wt, ['rev-list', '--count', `HEAD..${base}`]).stdout);
    const res = this.git(wt, ['merge', '--no-ff', '-m', `Merge ${base} into ${integrationBranch}`, base], { check: false });
    if (res.code !== 0) {
      const files = this.git(wt, ['diff', '--name-only', '--diff-filter=U'], { check: false }).stdout.split(/\r?\n/).filter(Boolean);
      this.git(wt, ['merge', '--abort'], { check: false });
      return { ok: false, kind: 'conflict', files, detail: res.stdout || res.stderr };
    }
    const pushed = this.pushIntegration(wt, before);
    return pushed.ok ? { ok: true, merged, detail: `${merged} Commit(s) aus ${base} in ${integrationBranch} gemergt` } : pushed;
  }
}
