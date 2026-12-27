// Lancia un agente Claude Code in modalità headless (`claude -p`).
// Ogni ruolo ha: un prompt di sistema (agents/<ruolo>.md), un insieme di tool permessi,
// e gli hook della factory (guardia sui test, eventi per la dashboard, gate sullo Stop).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { FACTORY_DIR } from './store.mjs';

const READ = ['Read', 'Glob', 'Grep'];
const EDIT = ['Write', 'Edit', 'MultiEdit'];
const RUN = ['Bash(node *)', 'Bash(npm *)', 'Bash(npx *)', 'Bash(ls *)', 'Bash(cat *)', 'Bash(mkdir *)',
  'Bash(git status*)', 'Bash(git diff*)', 'Bash(git log*)'];

export const ROLES = {
  slicer:      { tools: READ,                       disallow: [...EDIT, 'Bash'], schema: 'slicer' },
  reviewer:    { tools: READ,                       disallow: [...EDIT, 'Bash'], schema: 'reviewer' },
  spec:        { tools: [...READ, ...EDIT, ...RUN], disallow: [] },
  implementer: { tools: [...READ, ...EDIT, ...RUN], disallow: [] },
  verifier:    { tools: [...READ, ...RUN, 'Bash(curl *)'], disallow: EDIT, schema: 'verifier' },
};

const DECISION_SCHEMA = {
  type: 'object',
  description: 'Compila SOLO se serve una decisione umana secondo la policy di escalation.',
  properties: {
    question: { type: 'string' },
    context: { type: 'string' },
    options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4 },
    recommendation: { type: 'integer', description: 'indice dell\'opzione raccomandata' },
  },
  required: ['question', 'options'],
};

const CRITERION = {
  type: 'object',
  properties: { given: { type: 'string' }, when: { type: 'string' }, then: { type: 'string' } },
  required: ['given', 'when', 'then'],
};

export const SCHEMAS = {
  slicer: {
    type: 'object',
    properties: {
      stories: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'identificativo breve e stabile, es. "add-todo"' },
            title: { type: 'string' },
            as_a: { type: 'string' }, i_want: { type: 'string' }, so_that: { type: 'string' },
            criteria: { type: 'array', items: CRITERION },
            depends_on: { type: 'array', items: { type: 'string' } },
            slice_rationale: { type: 'string', description: 'perché questa fetta è verticale e cosa la rende dimostrabile' },
          },
          required: ['key', 'title', 'as_a', 'i_want', 'so_that', 'criteria', 'depends_on', 'slice_rationale'],
        },
      },
      decision: DECISION_SCHEMA,
    },
    required: ['stories'],
  },
  reviewer: {
    type: 'object',
    properties: {
      reviews: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            key: { type: 'string' },
            verdict: { type: 'string', enum: ['accept', 'reject'] },
            reasons: { type: 'array', items: { type: 'string' } },
          },
          required: ['key', 'verdict', 'reasons'],
        },
      },
    },
    required: ['reviews'],
  },
  verifier: {
    type: 'object',
    properties: {
      verdict: { type: 'string', enum: ['pass', 'fail'] },
      criteria: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            criterion: { type: 'string' },
            result: { type: 'string', enum: ['pass', 'fail'] },
            evidence: { type: 'string', description: 'comando eseguito e output osservato' },
          },
          required: ['criterion', 'result', 'evidence'],
        },
      },
      issues: { type: 'array', items: { type: 'string' } },
      decision: DECISION_SCHEMA,
    },
    required: ['verdict', 'criteria', 'issues'],
  },
};

export const DECISION_FILE = '.factory-decision.json';

function hookSettings() {
  const h = f => `node "${path.join(FACTORY_DIR, 'hooks', f)}"`;
  return JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: 'Write|Edit|MultiEdit|NotebookEdit|Bash', hooks: [{ type: 'command', command: h('guard-acceptance.mjs') }] }],
      PostToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: h('emit-event.mjs') }] }],
      Stop: [{ hooks: [{ type: 'command', command: h('stop-gate.mjs'), timeout: 600 }] }],
    },
  });
}

/**
 * @returns {Promise<{ ok, text, structured, cost, error }>}
 */
export function runAgent(cfg, store, { role, storyId, cwd, prompt, env = {} }) {
  const def = ROLES[role];
  const system = [
    fs.readFileSync(path.join(FACTORY_DIR, 'agents', `${role}.md`), 'utf8'),
    fs.readFileSync(path.join(FACTORY_DIR, 'policy', 'escalation.md'), 'utf8'),
  ].join('\n\n---\n\n');

  const args = ['-p', prompt,
    '--output-format', 'json',
    '--permission-mode', 'acceptEdits',
    '--append-system-prompt', system,
    '--settings', hookSettings(),
    // gli strumenti del progetto (pytest, cargo…) vanno solo ai ruoli che eseguono comandi
    '--allowedTools', ...def.tools, ...(def.tools.some(t => t.startsWith('Bash')) ? cfg.extraTools : [])];
  if (def.disallow.length) args.push('--disallowedTools', ...def.disallow);
  if (def.schema) args.push('--json-schema', JSON.stringify(SCHEMAS[def.schema]));
  if (cfg.model) args.push('--model', cfg.model);

  const bin = process.env.FACTORY_CLAUDE_BIN || cfg.claudeBin;
  store.event(storyId, 'agent', `▶ ${role} avviato`, { role });
  const started = Date.now();

  return new Promise(resolve => {
    const child = spawn(bin, args, {
      cwd,
      env: {
        ...process.env,
        FACTORY_ROLE: role,
        FACTORY_STORY: storyId || '',
        FACTORY_EVENTS: store.eventsFile,
        FACTORY_STATE: cfg.stateDir,
        FACTORY_RUN_ID: `${storyId || 'epic'}-${role}-${started}`,
        FACTORY_GATES: JSON.stringify(cfg.gates),
        FACTORY_ACCEPTANCE: storyId ? cfg.acceptanceTest.replaceAll('{story}', storyId) : '',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => child.kill('SIGTERM'), cfg.agentTimeoutMinutes * 60_000);

    child.on('close', code => {
      clearTimeout(timer);
      const secs = Math.round((Date.now() - started) / 1000);
      let parsed = null;
      try { parsed = JSON.parse(out.trim().split('\n').filter(Boolean).pop()); } catch {}
      if (!parsed) {
        const error = `Uscita ${code}, output non JSON: ${(err || out).slice(-800)}`;
        store.event(storyId, 'agent', `✖ ${role} fallito (${secs}s)`, { role, error });
        return resolve({ ok: false, error });
      }
      const text = parsed.result ?? '';
      if (/Failed to authenticate|claude auth login|Invalid API key|credit balance/i.test(text)) {
        // errore dell'ambiente, non della storia: fermati senza bruciare tentativi
        store.event(storyId, 'factory', `✖ Claude non è utilizzabile: ${text.slice(0, 300)}`);
        console.error(`\nClaude non è utilizzabile:\n${text}\n\nPer i job non presidiati: claude setup-token, poi esporta CLAUDE_CODE_OAUTH_TOKEN.`);
        process.exit(3);
      }
      let structured = parsed.structured_output ?? null;
      if (!structured && def.schema) structured = extractJson(text);
      const cost = parsed.total_cost_usd ?? 0;
      const ok = !parsed.is_error && (!def.schema || !!structured);
      store.event(storyId, 'agent', `${ok ? '■' : '✖'} ${role} terminato (${secs}s, $${cost.toFixed(2)})`, { role, cost, secs, summary: text.slice(0, 2000) });
      resolve({ ok, text, structured, cost, error: ok ? null : (text || 'risposta strutturata mancante') });
    });
  });
}

function extractJson(text) {
  const fenced = [...String(text).matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map(m => m[1]);
  for (const c of [...fenced.reverse(), text]) {
    try { return JSON.parse(c); } catch {}
  }
  return null;
}

/** Spec e Implementer chiedono una decisione scrivendo questo file nel worktree. */
export function takeDecisionRequest(cwd) {
  const f = path.join(cwd, DECISION_FILE);
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); }
  catch { return { question: 'L\'agente ha chiesto una decisione ma il file non è JSON valido', options: ['Riprova'] }; }
  finally { fs.rmSync(f, { force: true }); }
}
