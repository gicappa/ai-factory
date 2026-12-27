// Smoke test end-to-end SENZA chiamare Claude: copia il progetto di esempio in una cartella
// temporanea, usa test/fake-claude.mjs al posto di `claude` e verifica che:
//   - lo slicing scarti la fetta orizzontale e crei 2 storie
//   - S-001 passi da test rossi → rework → verde → merge
//   - S-002 si blocchi su una decisione, che risolviamo via API della dashboard
//   - entrambe finiscano su main e gli hook facciano il loro lavoro
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const factory = path.resolve(here, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-smoke-'));
const project = path.join(tmp, 'project');
fs.cpSync(path.resolve(factory, '../example-project'), project, { recursive: true, filter: s => !s.includes(`${path.sep}.factory`) && !s.endsWith(`${path.sep}.git`) });
const port = 4400 + Math.floor(Math.random() * 500);
const configFile = path.join(tmp, 'factory.config.json');
const cfg = JSON.parse(fs.readFileSync(path.join(factory, 'factory.config.json'), 'utf8'));
delete cfg.template; // lo smoke test copia il modello da sé
fs.writeFileSync(configFile, JSON.stringify({ ...cfg, project, dashboardPort: port }));

const env = { ...process.env, FACTORY_CONFIG: configFile, FACTORY_CLAUDE_BIN: path.join(here, 'fake-claude.mjs') };
fs.chmodSync(env.FACTORY_CLAUDE_BIN, 0o755);
const node = (args, opts = {}) => spawnSync('node', args, { cwd: factory, env, encoding: 'utf8', ...opts });
const ok = (msg) => console.log(`  ✔ ${msg}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const read = rel => JSON.parse(fs.readFileSync(path.join(project, '.factory', rel), 'utf8'));

console.log(`Smoke test in ${tmp}`);

// 0. hook in isolamento
const hook = (name, role, input) => spawnSync('node', [path.join(factory, 'hooks', name)], {
  input: JSON.stringify({ cwd: project, ...input }), env: { ...env, FACTORY_ROLE: role }, encoding: 'utf8',
});
assert.equal(hook('guard-acceptance.mjs', 'implementer', { tool_name: 'Edit', tool_input: { file_path: path.join(project, 'tests/acceptance/S-001.test.mjs') } }).status, 2);
assert.equal(hook('guard-acceptance.mjs', 'implementer', { tool_name: 'Edit', tool_input: { file_path: path.join(project, 'src/app.mjs') } }).status, 0);
assert.equal(hook('guard-acceptance.mjs', 'spec', { tool_name: 'Write', tool_input: { file_path: path.join(project, 'src/app.mjs') } }).status, 2);
assert.equal(hook('guard-acceptance.mjs', 'implementer', { tool_name: 'Bash', tool_input: { command: 'sed -i s/201/200/ tests/acceptance/S-001.test.mjs' } }).status, 2);
assert.equal(hook('guard-acceptance.mjs', 'implementer', { tool_name: 'Bash', tool_input: { command: 'node --test tests/acceptance/S-001.test.mjs' } }).status, 0);
assert.equal(hook('guard-acceptance.mjs', 'verifier', { tool_name: 'Write', tool_input: { file_path: path.join(project, 'x.txt') } }).status, 2);
ok('hook guard-acceptance: blocchi per ruolo');

// 1. repository + slicing
node(['scripts/init-example.mjs'], { stdio: 'ignore' });
const sl = node(['orchestrator.mjs', 'slice', path.join(project, 'backlog/todo.md')]);
assert.equal(sl.status, 0, sl.stderr + sl.stdout);
assert.match(sl.stdout, /Giro 1: 3 storie, 1 respinte/);
assert.match(sl.stdout, /Giro 2: 2 storie, 0 respinte/);
assert.deepEqual(read('stories/S-002.json').depends_on, ['S-001']);
ok('slicing: fetta orizzontale respinta, 2 storie verticali create con dipendenze');

// 2. dashboard + run
const dash = spawn('node', ['dashboard/server.mjs'], { cwd: factory, env, stdio: 'ignore' });
const run = spawn('node', ['orchestrator.mjs', 'run'], { cwd: factory, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; run.stdout.on('data', d => { log += d; }); run.stderr.on('data', d => { log += d; });
const exited = new Promise(r => run.on('close', r));

try {
  // aspetta la decisione di S-002 e rispondi dalla dashboard
  let decision;
  for (let i = 0; i < 100 && !decision; i++) {
    await sleep(300);
    const st = await fetch(`http://127.0.0.1:${port}/api/state`).then(r => r.json()).catch(() => null);
    decision = st?.decisions.find(d => d.story === 'S-002' && !d.answer);
  }
  assert.ok(decision, `nessuna decisione aperta per S-002\n${log}`);
  const html = await fetch(`http://127.0.0.1:${port}/`).then(r => r.text());
  assert.match(html, /AI Factory/);
  const ans = await fetch(`http://127.0.0.1:${port}/api/decisions/${decision.id}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ option: 0, note: 'ordine di inserimento' }),
  }).then(r => r.json());
  assert.equal(ans.answer.label, 'Per data di creazione');
  ok('Decision Inbox: S-002 bloccata e sbloccata via API della dashboard');

  const code = await Promise.race([exited, sleep(60_000).then(() => 'timeout')]);
  assert.equal(code, 0, `orchestratore: ${code}\n${log}`);

  const s1 = read('stories/S-001.json'), s2 = read('stories/S-002.json');
  assert.equal(s1.status, 'done', log); assert.equal(s2.status, 'done', log);
  assert.equal(s1.attempts, 1, 'S-001 doveva avere un rework');
  assert.match(s1.history[0].reason, /fallisce/);
  ok('S-001: test rossi → tentativo respinto dal gate → rework → verde');
  assert.match(s2.notes.join(), /Per data di creazione.*ordine di inserimento/);
  ok('S-002: la risposta alla decisione è nelle note passate all\'agente');

  const merges = execFileSync('git', ['log', 'main', '--merges', '--format=%s'], { cwd: project, encoding: 'utf8' });
  assert.match(merges, /Merge S-001/); assert.match(merges, /Merge S-002/);
  const t = spawnSync('npm', ['test', '--silent'], { cwd: project, encoding: 'utf8' });
  assert.equal(t.status, 0, t.stdout);
  assert.match(t.stdout, /pass 3/);
  ok('main contiene entrambi i merge e la suite completa è verde (3 test)');

  const events = fs.readFileSync(path.join(project, '.factory/events.jsonl'), 'utf8');
  assert.match(events, /test di accettazione scritti e rossi/);
  assert.match(events, /Verifier: 1\/1 criteri soddisfatti/);
  ok('eventi registrati per la dashboard');
  console.log('\nSmoke test superato.');
} finally {
  dash.kill(); run.kill();
  if (!process.env.KEEP) fs.rmSync(tmp, { recursive: true, force: true });
}
