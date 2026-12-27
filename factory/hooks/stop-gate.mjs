#!/usr/bin/env node
// Hook Stop: l'Implementer non può dichiararsi finito con i test rossi.
// Dopo 3 rifiuti nella stessa esecuzione lo lascia terminare: a quel punto
// ci pensa l'orchestratore (rework con feedback, o escalation).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

if (process.env.FACTORY_ROLE !== 'implementer') process.exit(0);
let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch {}
const cwd = input.cwd || process.cwd();

// l'agente ha chiesto una decisione: può fermarsi
if (fs.existsSync(path.join(cwd, '.factory-decision.json'))) process.exit(0);

const counter = path.join(process.env.FACTORY_STATE || cwd, `stopgate-${process.env.FACTORY_RUN_ID || 'x'}.count`);
const n = fs.existsSync(counter) ? parseInt(fs.readFileSync(counter, 'utf8'), 10) || 0 : 0;
if (n >= 3) process.exit(0);

const cmds = [process.env.FACTORY_ACCEPTANCE, ...JSON.parse(process.env.FACTORY_GATES || '[]')].filter(Boolean);
for (const cmd of cmds) {
  const r = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8', timeout: 5 * 60_000 });
  if (r.status !== 0) {
    fs.writeFileSync(counter, String(n + 1));
    const out = `${r.stdout || ''}${r.stderr || ''}`.trimEnd().split('\n').slice(-40).join('\n');
    process.stderr.write(`Non puoi ancora terminare: \`${cmd}\` fallisce.\n\n${out}\n\nCorreggi il codice di produzione e riprova.`);
    process.exit(2);
  }
}
process.exit(0);
