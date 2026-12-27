#!/usr/bin/env node
// Dashboard della factory: nessuna dipendenza, legge lo stato da <project>/.factory/.
//   GET  /                    UI
//   GET  /api/state           storie, decisioni, eventi recenti
//   GET  /api/stream          Server-Sent Events: "change" quando lo stato cambia
//   GET  /api/stories/:id/diff  diff --stat del lavoro della storia
//   POST /api/decisions/:id   { option, note } → risponde a una decisione
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, Store } from '../lib/store.mjs';
import { Git } from '../lib/git.mjs';
import { git } from '../lib/shell.mjs';

const cfg = loadConfig();
const store = new Store(cfg);
const repo = new Git(cfg);
const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || cfg.dashboardPort);

function stamp() {
  // cambia ogni volta che cambia un file di stato
  let s = '';
  for (const d of [store.storiesDir, store.decisionsDir]) {
    for (const f of fs.readdirSync(d)) s += f + fs.statSync(path.join(d, f)).mtimeMs;
  }
  if (fs.existsSync(store.eventsFile)) s += fs.statSync(store.eventsFile).size;
  return s;
}

function diffFor(id) {
  const wt = repo.worktree(id);
  try {
    if (fs.existsSync(path.join(wt, '.git'))) {
      const base = git(wt, 'merge-base', cfg.mainBranch, 'HEAD');
      return git(wt, 'diff', '--stat', base, 'HEAD') || '(nessuna modifica ancora)';
    }
    const merge = git(cfg.project, 'log', cfg.mainBranch, '--merges', '--format=%H', `--grep=^Merge ${id}:`, '-n', '1');
    if (merge) return git(cfg.project, 'diff', '--stat', `${merge}^1`, merge);
  } catch (e) { return String(e.message); }
  return '(il lavoro non è ancora iniziato)';
}

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(here, 'index.html')));
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      return json(res, 200, {
        project: path.basename(cfg.project),
        maxAttempts: cfg.maxAttempts,
        stories: store.stories(),
        decisions: store.decisions(),
        events: store.events(800),
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      let last = stamp();
      const t = setInterval(() => {
        const now = stamp();
        if (now !== last) { last = now; res.write('event: change\ndata: {}\n\n'); }
        else res.write(': ping\n\n');
      }, 1000);
      req.on('close', () => clearInterval(t));
      return;
    }
    let m;
    if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/stories\/(S-\d+)\/diff$/))) {
      return json(res, 200, { diff: diffFor(m[1]) });
    }
    if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/decisions\/(D-\d+)$/))) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { option, note } = JSON.parse(body || '{}');
      return json(res, 200, store.answerDecision(m[1], Number(option), String(note || '').slice(0, 2000)));
    }
    json(res, 404, { error: 'not found' });
  } catch (e) {
    json(res, 400, { error: e.message });
  }
});

server.listen(port, '127.0.0.1', () => console.log(`Dashboard: http://localhost:${port}`));
