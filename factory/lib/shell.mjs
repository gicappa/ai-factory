import { spawnSync, execFileSync } from 'node:child_process';

/** Esegue un comando di shell e restituisce { code, out } senza mai lanciare eccezioni. */
export function sh(cmd, cwd, { timeoutMs = 10 * 60_000, env = {} } = {}) {
  const r = spawnSync(cmd, {
    cwd, shell: true, encoding: 'utf8', timeout: timeoutMs,
    env: { ...process.env, ...env }, maxBuffer: 32 * 1024 * 1024,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  return { code: r.status ?? (r.signal ? 124 : 1), out };
}

export function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function tail(text, lines = 60) {
  const arr = String(text).trimEnd().split('\n');
  return arr.slice(-lines).join('\n');
}
