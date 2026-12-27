#!/usr/bin/env node
// Hook PreToolUse: confini di scrittura per ruolo.
//   implementer → non può toccare tests/acceptance/
//   spec        → può scrivere solo sotto tests/ (niente codice di produzione)
//   verifier    → non scrive niente
// Uscita 2 = tool bloccato; il messaggio su stderr arriva all'agente.
import fs from 'node:fs';
import path from 'node:path';

const input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
const role = process.env.FACTORY_ROLE;
const cwd = input.cwd || process.cwd();
const tool = input.tool_name;
const ti = input.tool_input || {};

const block = msg => { process.stderr.write(msg); process.exit(2); };
const rel = p => path.relative(cwd, path.resolve(cwd, p)).split(path.sep).join('/');
const ACCEPT = /(^|\/)tests\/acceptance(\/|$)/;

if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
  const file = rel(ti.file_path || ti.notebook_path || '');
  if (file.startsWith('..')) block(`Scrittura fuori dal worktree non consentita: ${file}`);
  if (role === 'verifier') block('Il Verifier non modifica file.');
  if (role === 'implementer' && ACCEPT.test(file))
    block(`I test di accettazione sono bloccati (${file}). Fai passare quelli esistenti; se pensi che siano sbagliati, chiedi una decisione con .factory-decision.json.`);
  if (role === 'spec' && !file.startsWith('tests/') && file !== '.factory-decision.json')
    block(`L'agente Spec scrive solo test (sotto tests/), non codice di produzione: ${file}`);
}

if (tool === 'Bash' && role === 'implementer') {
  const cmd = String(ti.command || '');
  const writes = /(>|\btee\b|\bsed\s+-i|\brm\b|\bmv\b|\bcp\b|\btruncate\b|\bperl\s+-[a-z]*i|writeFile)/;
  if (/tests\/acceptance/.test(cmd) && writes.test(cmd))
    block('Questo comando modificherebbe i test di accettazione, che sono bloccati.');
}

process.exit(0);
