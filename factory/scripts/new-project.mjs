#!/usr/bin/env node
// Inizializza un progetto per la factory.
//
//   npm run new -- <cartella> [--name <nome>] [--stack node] [--epic <file.md>] [--port <n>]
//
// Cartella nuova o vuota  → crea il progetto dallo scheletro dello stack, git init, primo commit.
// Repository git esistente → non tocca il codice: aggiunge .factory/ al .gitignore (con un commit)
//                            e segnala cosa manca perché la factory ci lavori bene.
// In entrambi i casi scrive projects/<nome>.config.json, poi si usa con --project <nome>.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FACTORY_DIR, PROJECTS_DIR, USER_CWD } from '../lib/store.mjs';

const TEMPLATES = path.join(FACTORY_DIR, 'templates');

// ───────────── argomenti ─────────────
const argv = process.argv.slice(2);
const opts = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) opts[argv[i].slice(2)] = argv[++i];
  else positional.push(argv[i]);
}
const stacks = fs.readdirSync(TEMPLATES).filter(d => fs.existsSync(path.join(TEMPLATES, d, 'stack.json')));
if (positional.length !== 1 || 'help' in opts) {
  console.log(`Uso: npm run new -- <cartella> [--name <nome>] [--stack ${stacks.join('|')}] [--epic <file.md>] [--port <n>]`);
  process.exit(positional.length === 1 ? 0 : 1);
}

const fail = msg => { console.error(`✖ ${msg}`); process.exit(1); };
const target = path.resolve(USER_CWD, positional[0]);
const name = opts.name || path.basename(target).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) fail(`Nome di progetto non valido: "${name}". Usa --name con lettere minuscole, cifre e trattini.`);
const configPath = path.join(PROJECTS_DIR, `${name}.config.json`);
if (fs.existsSync(configPath)) fail(`Esiste già un progetto "${name}" (${configPath}). Scegli un altro --name.`);
const stack = opts.stack || 'node';
if (!stacks.includes(stack)) fail(`Stack "${stack}" sconosciuto. Disponibili: ${stacks.join(', ')}`);
const stackDef = JSON.parse(fs.readFileSync(path.join(TEMPLATES, stack, 'stack.json'), 'utf8'));
const epic = opts.epic && path.resolve(USER_CWD, opts.epic);
if (epic && !fs.existsSync(epic)) fail(`Epica non trovata: ${epic}`);

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const hasIdentity = cwd => { try { return !!git(cwd, 'config', 'user.name'); } catch { return false; } };
const commit = (cwd, msg) => hasIdentity(cwd)
  ? git(cwd, 'commit', '-q', '-m', msg)
  : git(cwd, '-c', 'user.name=AI Factory', '-c', 'user.email=factory@localhost', 'commit', '-q', '-m', msg);

const exists = fs.existsSync(target);
const isEmpty = !exists || fs.readdirSync(target).length === 0;
const isRepo = exists && (() => { try { return git(target, 'rev-parse', '--show-toplevel') === fs.realpathSync(target); } catch { return false; } })();
if (!isEmpty && !isRepo) fail(`${target} non è vuota e non è la radice di un repository git. Usa una cartella nuova, oppure fai prima git init e un commit.`);

let mainBranch = 'main';
const warnings = [];

if (isEmpty) {
  // ───────────── progetto nuovo ─────────────
  fs.mkdirSync(target, { recursive: true });
  copyTemplate(path.join(TEMPLATES, stack, 'files'), target, { name });
  if (epic) fs.copyFileSync(epic, path.join(target, 'backlog', path.basename(epic)));
  git(target, 'init', '-q', '-b', mainBranch);
  git(target, 'add', '-A');
  commit(target, 'Initial skeleton');
  console.log(`✔ Creato ${target} dallo scheletro "${stack}" (${stackDef.description})`);
} else {
  // ───────────── repository esistente ─────────────
  try { git(target, 'rev-parse', 'HEAD'); } catch { fail(`${target} non ha ancora commit: fanne almeno uno.`); }
  mainBranch = git(target, 'rev-parse', '--abbrev-ref', 'HEAD');
  const ignored = (() => { try { git(target, 'check-ignore', '-q', '.factory/x'); return true; } catch { return false; } })();
  if (!ignored) {
    const gi = path.join(target, '.gitignore');
    const before = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
    fs.writeFileSync(gi, `${before}${before && !before.endsWith('\n') ? '\n' : ''}# stato della AI Factory\n.factory/\n`);
    git(target, 'add', '.gitignore');
    commit(target, 'chore: ignore AI Factory state (.factory/)');
    console.log('✔ Aggiunto .factory/ al .gitignore (con un commit)');
  }
  if (epic) {
    fs.mkdirSync(path.join(target, 'backlog'), { recursive: true });
    fs.copyFileSync(epic, path.join(target, 'backlog', path.basename(epic)));
    warnings.push(`Ho copiato l'epica in backlog/${path.basename(epic)} senza committarla: committala, o tienila fuori dal repo.`);
  }
  if (git(target, 'status', '--porcelain', '--untracked-files=no')) warnings.push('Il working tree ha modifiche non committate: la factory fa il merge solo con il working tree pulito.');
  if (!fs.existsSync(path.join(target, 'CLAUDE.md'))) warnings.push('Manca CLAUDE.md: descrivi stack, come si avvia l\'app e come si scrivono i test di accettazione (modello in templates/node/files/CLAUDE.md).');
  if (!fs.existsSync(path.join(target, 'tests', 'acceptance'))) warnings.push('Manca tests/acceptance/: la factory ci mette un test per storia, e gli hook proteggono quel percorso.');
  warnings.push(`Controlla che "acceptanceTest" e "gates" in ${path.relative(FACTORY_DIR, configPath)} siano i comandi giusti per questo progetto (ho messo quelli dello stack "${stack}").`);
  console.log(`✔ Preparato il repository esistente ${target} (branch ${mainBranch})`);
}

// ───────────── configurazione ─────────────
fs.mkdirSync(PROJECTS_DIR, { recursive: true });
const cfg = {
  project: target,
  mainBranch,
  claudeBin: 'claude',
  model: null,
  acceptanceTest: stackDef.acceptanceTest,
  gates: stackDef.gates,
  extraTools: stackDef.extraTools || [],
  maxAttempts: 3,
  maxSliceRounds: 2,
  agentTimeoutMinutes: 30,
  dashboardPort: Number(opts.port) || nextPort(),
};
fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\n');
console.log(`✔ Configurazione: ${path.relative(FACTORY_DIR, configPath)}`);

if (isEmpty) {
  const t = spawnTest(target);
  console.log(t ? '✔ Lo scheletro parte e la sua suite di test è verde' : '⚠ La suite di test dello scheletro non passa: controlla prima di avviare la factory');
}
for (const w of warnings) console.log(`⚠ ${w}`);

const epicArg = epic ? path.join(target, 'backlog', path.basename(epic)) : path.join(target, 'backlog', '<epica>.md');
console.log(`
Prossimi passi (dalla cartella factory/):
${epic ? '' : `  0. scrivi l'epica in ${path.join(target, 'backlog')}/ (guida: ${isEmpty ? 'backlog/README.md' : path.join(TEMPLATES, stack, 'files', 'backlog', 'README.md')})\n`}  1. npm run dashboard -- --project ${name}        → http://localhost:${cfg.dashboardPort}
  2. npm run slice -- --project ${name} ${epicArg}
  3. npm run run -- --project ${name}
`);

// ───────────── utilità ─────────────
function copyTemplate(from, to, vars) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name), dst = path.join(to, entry.name);
    if (entry.isDirectory()) { fs.mkdirSync(dst, { recursive: true }); copyTemplate(src, dst, vars); continue; }
    let text = fs.readFileSync(src, 'utf8');
    for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{{${k}}}`, v);
    fs.writeFileSync(dst, text);
  }
}

function nextPort() {
  const used = fs.readdirSync(PROJECTS_DIR).filter(f => f.endsWith('.config.json'))
    .map(f => { try { return JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, f), 'utf8')).dashboardPort; } catch { return 0; } });
  return Math.max(4400, ...used) + 1;
}

function spawnTest(cwd) {
  const cmd = stackDef.gates[0];
  if (!cmd) return true;
  try { execFileSync('sh', ['-c', cmd], { cwd, stdio: 'ignore', timeout: 120_000 }); return true; } catch { return false; }
}
