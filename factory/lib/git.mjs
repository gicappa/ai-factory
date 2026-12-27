// Ogni storia vive nel suo branch `story/S-xxx` e nel suo worktree.
// Il merge su main avviene solo dopo che la verifica è passata.
import fs from 'node:fs';
import path from 'node:path';
import { git } from './shell.mjs';

export class Git {
  constructor(cfg) {
    this.cfg = cfg;
    this.repo = cfg.project;
    this.wtRoot = path.join(cfg.stateDir, 'worktrees');
  }

  check() {
    try { git(this.repo, 'rev-parse', '--git-dir'); }
    catch { throw new Error(`${this.repo} non è un repository git. Esegui prima: git init && git commit`); }
    const ignored = (() => { try { git(this.repo, 'check-ignore', '-q', '.factory/x'); return true; } catch { return false; } })();
    if (!ignored) throw new Error(`Aggiungi ".factory/" al .gitignore di ${this.repo}`);
  }

  worktree(id) { return path.join(this.wtRoot, id); }
  branch(id) { return `story/${id}`; }

  ensureWorktree(id) {
    const wt = this.worktree(id);
    if (fs.existsSync(path.join(wt, '.git'))) return wt;
    fs.mkdirSync(this.wtRoot, { recursive: true });
    // un worktree cancellato a mano resta registrato in git e blocca `worktree add`
    try { git(this.repo, 'worktree', 'prune'); } catch {}
    const exists = (() => { try { git(this.repo, 'rev-parse', '--verify', this.branch(id)); return true; } catch { return false; } })();
    if (exists) git(this.repo, 'worktree', 'add', wt, this.branch(id));
    else git(this.repo, 'worktree', 'add', '-b', this.branch(id), wt, this.cfg.mainBranch);
    return wt;
  }

  /** Committa tutto quello che l'agente ha cambiato. Restituisce lo sha, o null se non c'era nulla. */
  commitAll(wt, message) {
    git(wt, 'add', '-A');
    const staged = git(wt, 'diff', '--cached', '--name-only');
    if (!staged) return null;
    git(wt, '-c', 'user.name=AI Factory', '-c', 'user.email=factory@localhost', 'commit', '-q', '-m', message);
    return this.head(wt);
  }

  head(wt) { return git(wt, 'rev-parse', 'HEAD'); }

  changedSince(wt, sha, pathspec) {
    const out = git(wt, 'diff', '--name-only', sha, 'HEAD', '--', pathspec);
    return out ? out.split('\n') : [];
  }

  restoreFrom(wt, sha, pathspec) {
    git(wt, 'checkout', sha, '--', pathspec);
    // file aggiunti dopo sha sotto pathspec: rimuovili
    const added = git(wt, 'diff', '--name-only', '--diff-filter=A', sha, 'HEAD', '--', pathspec);
    for (const f of added ? added.split('\n') : []) fs.rmSync(path.join(wt, f), { force: true });
  }

  diffStat(wt, base) { return git(wt, 'diff', '--stat', base, 'HEAD'); }
  mergeBase(wt) { return git(wt, 'merge-base', this.cfg.mainBranch, 'HEAD'); }

  /** Merge --no-ff su main. Restituisce { ok, error }. */
  merge(id, message) {
    const status = git(this.repo, 'status', '--porcelain');
    if (status) return { ok: false, error: `Il working tree di main non è pulito:\n${status}` };
    const current = git(this.repo, 'rev-parse', '--abbrev-ref', 'HEAD');
    if (current !== this.cfg.mainBranch) return { ok: false, error: `Il repo principale è su "${current}", non su "${this.cfg.mainBranch}"` };
    try {
      git(this.repo, '-c', 'user.name=AI Factory', '-c', 'user.email=factory@localhost',
        'merge', '--no-ff', '-q', '-m', message, this.branch(id));
      return { ok: true };
    } catch (e) {
      try { git(this.repo, 'merge', '--abort'); } catch {}
      return { ok: false, error: String(e.stderr || e.message) };
    }
  }

  removeWorktree(id) {
    try { git(this.repo, 'worktree', 'remove', '--force', this.worktree(id)); } catch {}
    try { git(this.repo, 'worktree', 'prune'); } catch {}
    fs.rmSync(this.worktree(id), { recursive: true, force: true });
  }
}
