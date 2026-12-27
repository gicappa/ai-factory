#!/usr/bin/env node
// AI Factory — orchestratore.
//
//   node orchestrator.mjs slice <epic.md>   affetta un'epica in storie verticali
//   node orchestrator.mjs run [--once]      porta avanti le storie finché ce ne sono
//   node orchestrator.mjs status            riepilogo testuale
//   (aggiungi --project <nome> per lavorare su un progetto creato con `npm run new`)
//
// Ciclo di vita di una storia:
//   ready → spec (test rossi) → implementing → verifying (gate + Verifier) → done (merge su main)
//                                    ↑______________ rework ______________|
//   in qualunque momento → blocked (Decision Inbox) → riprende dallo stato scelto
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, Store, USER_CWD } from './lib/store.mjs';
import { Git } from './lib/git.mjs';
import { runAgent, takeDecisionRequest, DECISION_FILE } from './lib/agent.mjs';
import { sh, tail } from './lib/shell.mjs';
import { ruleCheck, storyToText } from './lib/slicing.mjs';

const cfg = loadConfig();
const store = new Store(cfg);
const repo = new Git(cfg);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ───────────────────────────── slicing ─────────────────────────────

async function slice(epicFile, extraNotes = []) {
  const epicPath = path.resolve(USER_CWD, epicFile);
  const epic = fs.readFileSync(epicPath, 'utf8');
  const existing = store.stories().filter(s => s.status !== 'discarded');
  const existingText = existing.length
    ? existing.map(s => `- ${s.id} [${s.status}] ${s.title}`).join('\n')
    : '(nessuna: il progetto parte da zero, la prima storia deve essere lo scheletro funzionante)';

  let feedback = '';
  let result = null;
  let verdicts = {};

  for (let round = 1; round <= cfg.maxSliceRounds; round++) {
    store.event(null, 'slice', `Slicing di ${path.basename(epicPath)} — giro ${round}`);
    const prompt = [
      `Affetta questa epica in storie verticali.\n\n<epic>\n${epic}\n</epic>`,
      `Storie già esistenti nel progetto:\n${existingText}`,
      extraNotes.length ? `Decisioni già prese dall'umano:\n${extraNotes.map(n => `- ${n}`).join('\n')}` : '',
      feedback ? `Il giro precedente è stato respinto. Correggi questi problemi e restituisci di nuovo TUTTE le storie:\n${feedback}` : '',
    ].filter(Boolean).join('\n\n');

    const r = await runAgent(cfg, store, { role: 'slicer', cwd: cfg.project, prompt });
    if (!r.ok) throw new Error(`Slicer fallito: ${r.error}`);
    result = r.structured;

    if (result.decision) {
      store.openDecision(null, {
        raised_by: 'slicer', epic: epicPath,
        question: result.decision.question, context: result.decision.context || '',
        options: result.decision.options.map(label => ({ label, resume: 'reslice' })),
        recommendation: result.decision.recommendation ?? null,
      });
      console.log('Lo slicer ha bisogno di una decisione: rispondi dalla dashboard, poi `run` riprenderà lo slicing.');
      return;
    }

    // 1) regole deterministiche  2) reviewer LLM con contesto pulito
    const ruleProblems = Object.fromEntries(result.stories.map(s => [s.key, ruleCheck(s)]));
    const review = await runAgent(cfg, store, {
      role: 'reviewer', cwd: cfg.project,
      prompt: `Valuta queste storie appena affettate dall'epica.\n\n<epic>\n${epic}\n</epic>\n\n<stories>\n${JSON.stringify(result.stories, null, 2)}\n</stories>`,
    });
    const reviews = review.ok ? review.structured.reviews : [];
    verdicts = {};
    for (const s of result.stories) {
      const rv = reviews.find(x => x.key === s.key);
      const reasons = [...ruleProblems[s.key], ...(rv?.verdict === 'reject' ? rv.reasons : [])];
      verdicts[s.key] = reasons;
    }
    const rejected = Object.entries(verdicts).filter(([, r]) => r.length);
    store.event(null, 'slice', `Giro ${round}: ${result.stories.length} storie, ${rejected.length} respinte`);
    if (!rejected.length) break;
    feedback = rejected.map(([k, r]) => `- ${k}:\n${r.map(x => `    • ${x}`).join('\n')}`).join('\n');
  }

  // salva le storie, traducendo le chiavi in id
  const keyToId = {};
  let next = parseInt(store.nextStoryId().slice(2), 10);
  for (const s of result.stories) keyToId[s.key] = `S-${String(next++).padStart(3, '0')}`;
  for (const s of result.stories) {
    const story = store.saveStory({
      id: keyToId[s.key], key: s.key, epic: path.basename(epicPath),
      title: s.title, as_a: s.as_a, i_want: s.i_want, so_that: s.so_that,
      criteria: s.criteria, slice_rationale: s.slice_rationale,
      depends_on: (s.depends_on || []).map(k => keyToId[k] || k).filter(id => id !== keyToId[s.key]),
      status: 'ready', attempts: 0, spec_rounds: 0, notes: [], history: [],
      created_at: new Date().toISOString(),
    });
    store.event(story.id, 'status', `creata: ${story.title}`);
    if (verdicts[s.key]?.length) {
      store.openDecision(story, {
        raised_by: 'reviewer',
        question: `La fetta "${story.title}" non ha passato la validazione dopo ${cfg.maxSliceRounds} giri. Che faccio?`,
        context: verdicts[s.key].map(x => `• ${x}`).join('\n'),
        options: [
          { label: 'Accettala così', resume: 'ready' },
          { label: 'Scartala', resume: 'discarded' },
        ],
        recommendation: 1,
      });
    }
  }
  console.log(`Create ${result.stories.length} storie.`);
}

// ───────────────────────────── esecuzione ─────────────────────────────

function nextActionable() {
  const all = store.stories();
  const done = new Set(all.filter(s => s.status === 'done').map(s => s.id));
  const active = ['verifying', 'implementing', 'spec', 'ready']; // prima finisci quello che hai iniziato
  for (const st of active) {
    const s = all.find(x => x.status === st && (x.depends_on || []).every(d => done.has(d)));
    if (s) return s;
  }
  return null;
}

function blockFromAgent(story, req, role, resume) {
  store.openDecision(story, {
    raised_by: role,
    question: req.question,
    context: req.context || '',
    options: (req.options || ['Procedi']).map(label => ({ label, resume })),
    recommendation: req.recommendation ?? null,
  });
}

function acceptanceCmd(s) { return cfg.acceptanceTest.replaceAll('{story}', s.id); }

async function stepReady(s) {
  repo.ensureWorktree(s.id);
  store.setStatus(s, 'spec', 'worktree creato, si scrivono i test di accettazione');
}

async function stepSpec(s) {
  const wt = repo.ensureWorktree(s.id);
  const prompt = [
    storyToText(s),
    `Scrivi i test di accettazione per questa storia nel file indicato dal comando: \`${acceptanceCmd(s)}\`.`,
    s.spec_feedback ? `Problema col tentativo precedente:\n${s.spec_feedback}` : '',
  ].filter(Boolean).join('\n\n');

  const r = await runAgent(cfg, store, { role: 'spec', storyId: s.id, cwd: wt, prompt });
  const req = takeDecisionRequest(wt);
  if (req) return blockFromAgent(s, req, 'spec', 'spec');
  if (!r.ok) return retryOrBlock(s, 'spec', `Agente Spec fallito: ${r.error}`);

  repo.commitAll(wt, `test(${s.id}): acceptance tests for "${s.title}"`);

  // I test devono essere ROSSI prima dell'implementazione, altrimenti non provano niente.
  const red = sh(acceptanceCmd(s), wt);
  if (red.code === 0) {
    return retryOrBlock(s, 'spec', `I test di accettazione passano già senza implementazione: non stanno verificando il nuovo comportamento.\n${tail(red.out, 20)}`);
  }
  if (/Could not find|Cannot find module|no such file|ENOENT/i.test(red.out) && !/assert|expected|actual/i.test(red.out)) {
    return retryOrBlock(s, 'spec', `Il comando dei test non trova il file dei test:\n${tail(red.out, 20)}`);
  }
  s.spec_sha = repo.head(wt);
  s.spec_feedback = null;
  s.red_output = tail(red.out, 40);
  store.event(s.id, 'gate', '✔ test di accettazione scritti e rossi');
  store.setStatus(s, 'implementing');
}

async function stepImplementing(s) {
  const wt = repo.ensureWorktree(s.id);
  const prompt = [
    storyToText(s),
    `I test di accettazione sono già scritti e falliscono. Comando: \`${acceptanceCmd(s)}\`. Gate di qualità: ${cfg.gates.map(g => `\`${g}\``).join(', ')}.`,
    s.feedback ? `## Il tentativo precedente è stato respinto\n${s.feedback}` : '',
  ].filter(Boolean).join('\n\n');

  const r = await runAgent(cfg, store, { role: 'implementer', storyId: s.id, cwd: wt, prompt });
  const req = takeDecisionRequest(wt);
  if (req) return blockFromAgent(s, req, 'implementer', 'implementing');
  repo.commitAll(wt, `feat(${s.id}): ${s.title}${s.attempts ? ` (tentativo ${s.attempts + 1})` : ''}`);
  if (!r.ok) return rework(s, `L'agente si è interrotto con un errore: ${r.error}`);

  // Integrità: l'Implementer non può toccare i test di accettazione (oltre all'hook, verifica su git).
  const touched = repo.changedSince(wt, s.spec_sha, 'tests/acceptance');
  if (touched.length) {
    repo.restoreFrom(wt, s.spec_sha, 'tests/acceptance');
    repo.commitAll(wt, `revert(${s.id}): restore acceptance tests`);
    return rework(s, `Hai modificato i test di accettazione (${touched.join(', ')}). Sono stati ripristinati: fai passare quelli originali. Se pensi che un test sia sbagliato, chiedi una decisione.`);
  }
  store.setStatus(s, 'verifying');
}

async function stepVerifying(s) {
  const wt = repo.ensureWorktree(s.id);

  // 1) gate deterministici
  for (const cmd of [acceptanceCmd(s), ...cfg.gates]) {
    const g = sh(cmd, wt);
    store.event(s.id, 'gate', `${g.code === 0 ? '✔' : '✖'} ${cmd}`, { output: tail(g.out, 40) });
    if (g.code !== 0) return rework(s, `Il gate \`${cmd}\` fallisce:\n\`\`\`\n${tail(g.out, 50)}\n\`\`\``);
  }

  // 2) Verifier indipendente, contesto pulito, senza permessi di scrittura
  const base = repo.mergeBase(wt);
  const prompt = [
    storyToText(s),
    `Il codice di questa storia è nel branch corrente. Base: ${base}. Vedi le modifiche con \`git diff ${base} HEAD\`.`,
    `Comando dei test di accettazione: \`${acceptanceCmd(s)}\`. I gate deterministici sono già passati: il tuo lavoro è verificare che il COMPORTAMENTO soddisfi ogni criterio, e che i test non siano aggirati.`,
    `Restituisci in \`criteria\` esattamente ${s.criteria.length} elementi, uno per criterio, nello stesso ordine.`,
  ].join('\n\n');
  const r = await runAgent(cfg, store, { role: 'verifier', storyId: s.id, cwd: wt, prompt });
  fs.rmSync(path.join(wt, DECISION_FILE), { force: true });
  if (!r.ok) return rework(s, `Il Verifier non ha prodotto un verdetto: ${r.error}`, { countAttempt: false });

  const v = r.structured;
  s.verification = { ...v, at: new Date().toISOString(), attempt: s.attempts + 1 };
  store.saveStory(s);
  if (v.decision) return blockFromAgent(s, v.decision, 'verifier', 'verifying');
  if (v.verdict !== 'pass' || v.criteria.some(c => c.result !== 'pass')) {
    const failed = v.criteria.filter(c => c.result !== 'pass').map(c => `- ${c.criterion}: ${c.evidence}`);
    return rework(s, `Il Verifier ha respinto la storia.\n${failed.join('\n')}\n${v.issues.map(i => `- ${i}`).join('\n')}`);
  }
  store.event(s.id, 'gate', `✔ Verifier: ${v.criteria.length}/${v.criteria.length} criteri soddisfatti`);

  // 3) merge su main
  const m = repo.merge(s.id, `Merge ${s.id}: ${s.title}`);
  if (!m.ok) {
    return store.openDecision(s, {
      raised_by: 'orchestrator',
      question: `Il merge di ${s.id} su ${cfg.mainBranch} non è riuscito.`,
      context: m.error,
      options: [
        { label: 'Ho risolto io, riprova il merge', resume: 'verifying' },
        { label: 'Rifai l\'implementazione sopra main aggiornato', resume: 'implementing', reset_attempts: true },
      ],
      recommendation: 0,
    });
  }
  repo.removeWorktree(s.id);
  s.feedback = null;
  store.setStatus(s, 'done', `✔ completata e integrata su ${cfg.mainBranch}`);
}

function rework(s, reason, { countAttempt = true } = {}) {
  if (countAttempt) s.attempts = (s.attempts || 0) + 1;
  s.feedback = reason;
  s.history = s.history || [];
  s.history.push({ at: new Date().toISOString(), attempt: s.attempts, reason: reason.slice(0, 4000) });
  store.event(s.id, 'rework', `tentativo ${s.attempts}/${cfg.maxAttempts} respinto`, { reason: reason.slice(0, 4000) });
  if (s.attempts >= cfg.maxAttempts) {
    return store.openDecision(s, {
      raised_by: 'orchestrator',
      question: `${s.id} non converge dopo ${s.attempts} tentativi. Come procedo?`,
      context: reason.slice(0, 3000),
      options: [
        { label: `Altri ${cfg.maxAttempts} tentativi (scrivi un suggerimento nella nota)`, resume: 'implementing', reset_attempts: true },
        { label: 'La storia va riscritta: torna ai test di accettazione', resume: 'spec', reset_attempts: true },
        { label: 'Ho corretto io nel worktree: verifica di nuovo', resume: 'verifying' },
        { label: 'Scartala', resume: 'discarded' },
      ],
      recommendation: 0,
    });
  }
  store.setStatus(s, 'implementing', `rework: ${reason.split('\n')[0]}`);
}

function retryOrBlock(s, stage, reason) {
  s.spec_rounds = (s.spec_rounds || 0) + 1;
  s.spec_feedback = reason;
  store.event(s.id, 'rework', `spec respinta (${s.spec_rounds}/2)`, { reason });
  if (s.spec_rounds >= 2) {
    return store.openDecision(s, {
      raised_by: 'orchestrator',
      question: `Non riesco a produrre test di accettazione validi per ${s.id}.`,
      context: reason,
      options: [
        { label: 'Riprova (scrivi un suggerimento nella nota)', resume: 'spec', reset_attempts: true },
        { label: 'Scartala', resume: 'discarded' },
      ],
      recommendation: 0,
    });
  }
  store.saveStory(s);
}

async function step() {
  // decisioni sull'epica risolte → rifai lo slicing con la risposta
  for (const d of store.decisions().filter(d => d.epic && d.answer && !d.consumed)) {
    d.consumed = true; store.saveDecision(d);
    await slice(d.epic, [`${d.question} → ${d.answer.label}${d.answer.note ? ` (${d.answer.note})` : ''}`]);
    return true;
  }
  const s = nextActionable();
  if (!s) return false;
  const handlers = { ready: stepReady, spec: stepSpec, implementing: stepImplementing, verifying: stepVerifying };
  try {
    await handlers[s.status](store.story(s.id));
  } catch (e) {
    store.openDecision(store.story(s.id), {
      raised_by: 'orchestrator',
      question: `Errore imprevisto dell'orchestratore su ${s.id} (fase ${s.status}).`,
      context: String(e.stack || e),
      options: [{ label: 'Riprova', resume: s.status }, { label: 'Scartala', resume: 'discarded' }],
      recommendation: 0,
    });
  }
  return true;
}

async function run({ once = false } = {}) {
  repo.check();
  store.event(null, 'factory', '▶ factory avviata');
  let idleNoticed = false;
  while (true) {
    const worked = await step();
    if (once) break;
    if (worked) { idleNoticed = false; continue; }
    const all = store.stories();
    const open = store.decisions().filter(d => !d.answer);
    const pending = all.filter(s => !['done', 'discarded'].includes(s.status));
    if (!pending.length && !open.length) {
      store.event(null, 'factory', `■ nessun lavoro rimasto (${all.filter(s => s.status === 'done').length} storie completate)`);
      break;
    }
    if (!idleNoticed) {
      store.event(null, 'factory', `in attesa: ${open.length} decisioni aperte, ${pending.length} storie non finite`);
      idleNoticed = true;
    }
    await sleep(3000);
  }
}

function status() {
  const all = store.stories();
  for (const s of all) console.log(`${s.id}  ${s.status.padEnd(12)} ${s.title}${s.blocked_by ? `  ⟵ ${s.blocked_by}` : ''}`);
  const open = store.decisions().filter(d => !d.answer);
  if (open.length) console.log(`\nDecisioni aperte:\n${open.map(d => `  ${d.id} (${d.story || 'epica'}) ${d.question}`).join('\n')}`);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'slice' && arg) await slice(arg);
else if (cmd === 'run') await run({ once: process.argv.includes('--once') });
else if (cmd === 'status') status();
else {
  console.log('Uso:\n  node orchestrator.mjs [--project <nome>] slice <epic.md>\n  node orchestrator.mjs [--project <nome>] run [--once]\n  node orchestrator.mjs [--project <nome>] status');
  process.exit(1);
}
