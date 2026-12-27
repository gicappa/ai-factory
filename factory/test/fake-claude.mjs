#!/usr/bin/env node
// Finto `claude -p` per lo smoke test: si comporta come ciascun ruolo in modo deterministico,
// incluso un tentativo sbagliato (per provare il rework), una fetta orizzontale (per provare
// il validatore) e una richiesta di decisione (per provare la Decision Inbox).
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const prompt = args[args.indexOf('-p') + 1] || '';
const role = process.env.FACTORY_ROLE;
const story = process.env.FACTORY_STORY;
const cwd = process.cwd();
const out = (result, structured) => {
  console.log(JSON.stringify({ type: 'result', is_error: false, result, structured_output: structured, total_cost_usd: 0.01 }));
  process.exit(0);
};
const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true }); fs.writeFileSync(path.join(cwd, rel), text); };

const good = [
  { key: 'add-todo', title: "L'utente aggiunge una cosa da fare", as_a: 'utente', i_want: 'aggiungere una cosa da fare', so_that: 'non la dimentico',
    criteria: [{ given: 'la lista è vuota', when: 'invio POST /todos con titolo "Latte"', then: 'ricevo 201 e la cosa da fare con id e titolo "Latte"' }],
    depends_on: [], slice_rationale: 'scheletro: attraversa HTTP e memoria' },
  { key: 'list-todos', title: "L'utente vede la lista delle cose da fare", as_a: 'utente', i_want: 'vedere la lista', so_that: 'so cosa mi resta',
    criteria: [{ given: 'ho aggiunto "Latte"', when: 'chiedo GET /todos', then: 'ricevo 200 e una lista con "Latte"' }],
    depends_on: ['add-todo'], slice_rationale: 'nuovo percorso di lettura' },
];

if (role === 'slicer') {
  if (prompt.includes('respinto')) out('ok', { stories: good });
  out('ok', { stories: [{ ...good[0], key: 'model', title: 'Crea il modello Todo' }, ...good] });
}
if (role === 'reviewer') {
  const keys = [...prompt.matchAll(/"key": "([^"]+)"/g)].map(m => m[1]);
  out('ok', { reviews: keys.map(key => ({ key, verdict: 'accept', reasons: [] })) });
}
if (role === 'spec' && story === 'S-006') {
  // storia ridondante: lo Spec propone di scartarla, con l'esito esplicito
  write('.factory-decision.json', JSON.stringify({
    question: 'S-006 è ridondante: scartarla?',
    options: [{ label: 'Scartala, la copre già S-002', outcome: 'discard' }, { label: 'Riprova', outcome: 'retry' }],
    recommendation: 0,
  }));
  out('chiedo una decisione');
}
if (role === 'spec') {
  // S-003 ripete il comportamento di S-002: il suo test passa già
  const body = story === 'S-001'
    ? `const r = await fetch(app.url + '/todos', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Latte' }) });
    assert.equal(r.status, 201);
    const t = await r.json();
    assert.equal(t.title, 'Latte'); assert.ok(t.id);`
    : `await fetch(app.url + '/todos', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Latte' }) });
    const r = await fetch(app.url + '/todos');
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).map(t => t.title), ['Latte']);`;
  write(`tests/acceptance/${story}.test.mjs`, `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from '../helpers/app.mjs';

test('${story}', async () => {
  const app = await startApp();
  try {
    ${body}
  } finally { await app.close(); }
});
`);
  out('test scritti');
}
if (role === 'implementer') {
  // S-002 al primo giro chiede una decisione
  if (story === 'S-002' && !prompt.includes('Decisione D-')) {
    write('.factory-decision.json', JSON.stringify({ question: 'Ordine della lista?', options: ['Per data di creazione', 'Alfabetico'], recommendation: 0 }));
    out('chiedo una decisione');
  }
  const status = story === 'S-001' && !prompt.includes('respinto') ? 200 : 201; // primo tentativo sbagliato
  const list = story === 'S-002' ? `if (req.method === 'GET' && req.url === '/todos') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(todos)); }` : '';
  write('src/app.mjs', `import http from 'node:http';

export function createApp() {
  const todos = [];
  return http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true })); }
    if (req.method === 'POST' && req.url === '/todos') {
      let b = ''; for await (const c of req) b += c;
      const t = { id: String(todos.length + 1), title: JSON.parse(b).title, done: false };
      todos.push(t);
      res.writeHead(${status}, { 'content-type': 'application/json' }); return res.end(JSON.stringify(t));
    }
    ${list}
    res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'not found' }));
  });
}
`);
  out('implementato');
}
if (role === 'verifier') {
  const n = Number(prompt.match(/esattamente (\d+) elementi/)?.[1] || 1);
  out('ok', { verdict: 'pass', criteria: Array.from({ length: n }, (_, i) => ({ criterion: `criterio ${i + 1}`, result: 'pass', evidence: 'curl … → 201' })), issues: [] });
}
console.log(JSON.stringify({ type: 'result', is_error: true, result: `ruolo sconosciuto ${role}` }));
