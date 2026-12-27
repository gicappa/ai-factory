// Prepara il progetto su cui lavora la factory: copia il modello (example-project/)
// nella cartella di lavoro indicata da "project" e lo inizializza come repository git.
// Così il modello resta pulito e puoi ripartire da zero cancellando la cartella di lavoro.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../lib/store.mjs';

const cfg = loadConfig();
if (fs.existsSync(path.join(cfg.project, '.git'))) {
  console.log(`${cfg.project} è già un repository git.`);
  process.exit(0);
}
if (cfg.template) {
  fs.cpSync(cfg.template, cfg.project, { recursive: true });
  console.log(`Copiato ${cfg.template} → ${cfg.project}`);
}
const g = (...a) => execFileSync('git', a, { cwd: cfg.project, stdio: 'inherit' });
g('init', '-q', '-b', cfg.mainBranch);
g('add', '-A');
g('-c', 'user.name=AI Factory', '-c', 'user.email=factory@localhost', 'commit', '-q', '-m', 'Initial skeleton');
console.log(`Repository inizializzato in ${cfg.project}`);
