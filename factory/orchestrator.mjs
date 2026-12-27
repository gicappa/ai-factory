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
  }
  for (const s of result.stories) {
    if (!verdicts[s.key]?.length) continue;
    const story = store.story(keyToId[s.key]);
    // i rilievi restano nella storia: se l'accetti, lo Spec li legge e ne tiene conto nei test
    story.review_notes = verdicts[s.key];
    store.saveStory(story);
    const deps = result.stories.filter(o => (o.depends_on || []).includes(s.key)).map(o => keyToId[o.key]);
    store.openDecision(story, {
      raised_by: 'reviewer',
      question: `La fetta "${story.title}" ha ancora dei rilievi dopo ${cfg.maxSliceRounds} giri. Che faccio?`,
      context: verdicts[s.key].map(x => `• ${x}`).join('\n') +
        (deps.length ? `\n\nDipendono da questa storia: ${deps.join(', ')}. Se la scarti, la factory ti chiederà cosa fare di loro.` : ''),
      options: [
        { label: 'Accettala: lo Spec terrà conto dei rilievi nei test di accettazione', resume: 'ready' },
        { label: 'Accettala così e ignora i rilievi', resume: 'ready', clear_review_notes: true },
        { label: 'Scartala', resume: 'discarded' },
      ],
      recommendation: 0,
    });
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

// Un agente può dire cosa succede alla storia per ogni opzione: senza `outcome` la storia
// torna allo stesso agente. "discard" la scarta, "already_done" la manda in verifica così com'è
// (gate + Verifier + merge), per esempio quando il comportamento esiste già.
const OUTCOMES = { retry: null, discard: 'discarded', already_done: 'verifying' };

function blockFromAgent(story, req, role, resume) {
  const options = (req.options?.length ? req.options : ['Procedi']).map(o => {
    const { label, outcome = 'retry' } = typeof o === 'string' ? { label: o } : o;
    const to = OUTCOMES[outcome] === undefined ? null : OUTCOMES[outcome];
    if (to === 'verifying' && role === 'verifier') return { label, resume };
    return { label: String(label), resume: to || resume };
  });
  // L'umano deve poter sempre chiudere la storia, qualunque opzione abbia proposto l'agente.
  if (!options.some(o => o.resume === 'discarded')) options.push({ label: 'Scarta la storia', resume: 'discarded' });
  if (role === 'spec') story.spec_sha = repo.head(repo.worktree(story.id));
  store.openDecision(story, {
    raised_by: role,
    question: req.question,
    context: req.context || '',
    options,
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
  if (req) {
    // i test scritti fin qui restano nel branch: servono se l'umano dice che la storia è già fatta
    repo.commitAll(wt, `test(${s.id}): acceptance tests for "${s.title}" (in attesa di decisione)`);
    return blockFromAgent(s, req, 'spec', 'spec');
  }
  if (!r.ok) return retryOrBlock(s, 'spec', `Agente Spec fallito: ${r.error}`);

  repo.commitAll(wt, `test(${s.id}): acceptance tests for "${s.title}"`);

  // I test devono essere ROSSI prima dell'implementazione, altrimenti non provano niente.
  // Se passano già, o il test è sbagliato o il comportamento esiste già: lo decide l'umano,
  // perché ritentare con lo stesso criterio dà sempre lo stesso risultato.
  const red = sh(acceptanceCmd(s), wt);
  if (red.code === 0) {
    s.spec_sha = repo.head(wt);
    return store.openDecision(s, {
      raised_by: 'orchestrator',
      question: `I test di accettazione di ${s.id} passano già, senza nuovo codice. La storia è già fatta?`,
      context: `Lo Spec ha scritto i test, ma passano prima dell'implementazione. O il comportamento esiste già (per esempio l'ha portato una storia precedente), o i test non verificano davvero il criterio.\n${tail(red.out, 20)}`,
      options: [
        { label: 'È già fatta: tieni i test come regressione, verificala e fai il merge', resume: 'verifying' },
        { label: 'I test sono sbagliati: riscrivili (scrivi un suggerimento nella nota)', resume: 'spec', reset_attempts: true },
        { label: 'Scartala senza merge', resume: 'discarded' },
      ],
      recommendation: 0,
    });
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

const FINISHED = ['done', 'discarded'];

// Pulizia e storie orfane. Una storia che dipende da una storia scartata non potrà mai partire:
// invece di aspettare per sempre, la factory chiede all'umano cosa fare.
function housekeeping() {
  const all = store.stories();
  for (const s of all.filter(s => s.status === 'discarded')) {
    if (fs.existsSync(repo.worktree(s.id))) {
      repo.removeWorktree(s.id);
      store.event(s.id, 'status', 'worktree rimosso (storia scartata, il branch resta per consultazione)');
    }
  }
  // una storia scartata su cui l'umano sta già decidendo non conta: se la recupera, toccherà alle sue dipendenze
  const waiting = o => !FINISHED.includes(o.status) && !(o.status === 'blocked' && o.discard_review);
  const dependents = id => all.filter(o => waiting(o) && (o.depends_on || []).includes(id));
  for (const x of all.filter(s => s.status === 'discarded')) {
    const direct = dependents(x.id);
    if (!direct.length) continue;
    const transitive = new Set();
    const visit = id => { for (const o of dependents(id)) if (!transitive.has(o.id)) { transitive.add(o.id); visit(o.id); } };
    visit(x.id);
    const names = direct.map(o => `${o.id} "${o.title}"`).join(', ');
    x.discard_review = true;
    if (!x.review_notes) {
      // storie scartate allo slicing prima che i rilievi venissero salvati nella storia
      const rv = store.decisions().find(d => d.story === x.id && d.raised_by === 'reviewer');
      const notes = (rv?.context || '').split('\n').filter(l => l.startsWith('• ')).map(l => l.slice(2))
        .filter(l => !/il "then" verifica un dettaglio interno/.test(l)); // regola tolta: dava falsi positivi
      if (notes.length) x.review_notes = notes;
    }
    store.openDecision(x, {
      raised_by: 'orchestrator',
      question: `${x.id} "${x.title}" è scartata, ma ${direct.length === 1 ? 'una storia dipende' : `${direct.length} storie dipendono`} da lei: ${direct.map(o => o.id).join(', ')}. Che faccio?`,
      context: `Finché ${x.id} è scartata, queste storie non possono partire: ${names}.${transitive.size > direct.length ? `\nA catena ne aspettano altre: ${[...transitive].filter(id => !direct.some(o => o.id === id)).join(', ')}.` : ''}\n\nStoria scartata:\n${storyToText(x)}`,
      options: [
        { label: `Recupera ${x.id}: rimettila in coda (le note con i rilievi passano allo Spec)`, resume: 'ready', reset_attempts: true },
        { label: `Le storie dipendenti procedono senza ${x.id}`, resume: 'discarded', drop_dependency_from: direct.map(o => o.id) },
        { label: `Scarta anche le storie che dipendono da ${x.id} (${[...transitive].join(', ')})`, resume: 'discarded', discard_stories: [...transitive] },
      ],
      recommendation: 0,
    });
    return true;
  }
  return false;
}

async function step() {
  if (housekeeping()) return true;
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
    if (!open.length) {
      // nessuna decisione da aspettare e nessuna storia può partire: è uno stallo, non un'attesa
      const ids = new Set(all.map(s => s.id));
      const why = pending.map(s => {
        const waits = (s.depends_on || []).filter(d => !ids.has(d) || store.story(d).status !== 'done')
          .map(d => ids.has(d) ? `${d} (${store.story(d).status})` : `${d} (non esiste)`);
        return `${s.id} aspetta ${waits.join(', ') || '?'}`;
      });
      store.event(null, 'factory', `✖ stallo: nessuna storia può partire e non ci sono decisioni aperte.\n${why.join('\n')}\nCorreggi le dipendenze, oppure usa \`reopen\` o \`discard\`.`);
      process.exitCode = 2;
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

// Interventi manuali sullo stato, al posto di modificare i file JSON a mano.
function setByHand(id, to) {
  const s = store.story(id);
  if (!s) { console.error(`✖ Storia ${id} non trovata`); process.exit(1); }
  if (s.status === 'blocked' || (s.blocked_by && store.decision(s.blocked_by) && !store.decision(s.blocked_by).answer)) {
    console.error(`✖ ${id} aspetta la decisione ${s.blocked_by}: rispondi dalla dashboard.`); process.exit(1);
  }
  if (s.status === 'done') { console.error(`✖ ${id} è già integrata su ${cfg.mainBranch}.`); process.exit(1); }
  if (to === 'ready') { s.attempts = 0; s.spec_rounds = 0; s.spec_feedback = null; s.feedback = null; }
  if (to === 'discarded') repo.removeWorktree(id);
  store.setStatus(s, to, `${to === 'ready' ? 'rimessa in coda' : 'scartata'} a mano`);
  console.log(`${id}: ${to}`);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'slice' && arg) await slice(arg);
else if (cmd === 'reopen' && arg) setByHand(arg, 'ready');
else if (cmd === 'discard' && arg) setByHand(arg, 'discarded');
else if (cmd === 'run') await run({ once: process.argv.includes('--once') });
else if (cmd === 'status') status();
else {
  console.log('Uso:\n  node orchestrator.mjs [--project <nome>] slice <epic.md>\n  node orchestrator.mjs [--project <nome>] run [--once]\n  node orchestrator.mjs [--project <nome>] status\n  node orchestrator.mjs [--project <nome>] reopen <S-xxx>   rimette in coda una storia scartata\n  node orchestrator.mjs [--project <nome>] discard <S-xxx>  scarta una storia');
  process.exit(1);
}
