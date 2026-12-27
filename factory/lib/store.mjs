// Stato della factory: tutto su file, dentro <project>/.factory/ (ignorato da git).
//   stories/S-001.json   stato + spec di ogni storia
//   decisions/D-001.json domande aperte per l'umano
//   events.jsonl         log append-only letto dalla dashboard
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FACTORY_DIR = path.resolve(here, '..');

export const PROJECTS_DIR = path.join(FACTORY_DIR, 'projects');

/** Cartella da cui l'utente ha lanciato il comando (npm run cambia cwd nella cartella della factory). */
export const USER_CWD = process.env.INIT_CWD || process.cwd();

/**
 * Quale progetto usare, in ordine di priorità:
 *   --project <nome>     → projects/<nome>.config.json (l'opzione viene tolta da process.argv)
 *   FACTORY_PROJECT=<nome>
 *   FACTORY_CONFIG=<file>
 *   factory.config.json  (il progetto di esempio)
 */
export function configFile() {
  const i = process.argv.indexOf('--project');
  let name = process.env.FACTORY_PROJECT;
  if (i !== -1) {
    name = process.argv[i + 1];
    process.argv.splice(i, 2);
    if (!name) { console.error('✖ --project richiede il nome del progetto'); process.exit(1); }
  }
  if (name) {
    const f = path.join(PROJECTS_DIR, `${name}.config.json`);
    if (!fs.existsSync(f)) {
      const known = fs.existsSync(PROJECTS_DIR) ? fs.readdirSync(PROJECTS_DIR).filter(x => x.endsWith('.config.json')).map(x => x.replace('.config.json', '')) : [];
      console.error(`✖ Progetto "${name}" non trovato. Progetti: ${known.join(', ') || '(nessuno: creane uno con npm run new)'}`);
      process.exit(1);
    }
    return f;
  }
  if (process.env.FACTORY_CONFIG) return path.resolve(USER_CWD, process.env.FACTORY_CONFIG);
  return path.join(FACTORY_DIR, 'factory.config.json');
}

let cached = null;
export function loadConfig() {
  if (cached) return cached;
  const file = configFile();
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.configFile = file;
  cfg.extraTools = cfg.extraTools || [];
  cached = cfg;
  cfg.project = path.resolve(path.dirname(file), cfg.project);
  if (cfg.template) cfg.template = path.resolve(path.dirname(file), cfg.template);
  cfg.stateDir = path.join(cfg.project, '.factory');
  return cfg;
}

// Stati di una storia, nell'ordine in cui avanzano.
export const STATUSES = [
  'ready',        // affettata e validata, in attesa
  'spec',         // l'agente Spec scrive i test di accettazione
  'implementing', // l'Implementer scrive il codice (anche dopo un rework)
  'verifying',    // gate deterministici + Verifier indipendente
  'done',
  'blocked',      // serve una tua decisione
  'discarded',
];

export class Store {
  constructor(cfg) {
    this.cfg = cfg;
    this.dir = cfg.stateDir;
    this.storiesDir = path.join(this.dir, 'stories');
    this.decisionsDir = path.join(this.dir, 'decisions');
    this.eventsFile = path.join(this.dir, 'events.jsonl');
    for (const d of [this.dir, this.storiesDir, this.decisionsDir]) fs.mkdirSync(d, { recursive: true });
  }

  // ---------- storie ----------
  stories() {
    return fs.readdirSync(this.storiesDir)
      .filter(f => f.endsWith('.json'))
      .map(f => JSON.parse(fs.readFileSync(path.join(this.storiesDir, f), 'utf8')))
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  }
  story(id) {
    const f = path.join(this.storiesDir, `${id}.json`);
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
  }
  saveStory(s) {
    s.updated_at = new Date().toISOString();
    writeAtomic(path.join(this.storiesDir, `${s.id}.json`), s);
    return s;
  }
  nextStoryId() {
    const n = this.stories().map(s => parseInt(s.id.slice(2), 10)).reduce((a, b) => Math.max(a, b), 0);
    return `S-${String(n + 1).padStart(3, '0')}`;
  }
  setStatus(s, status, msg) {
    const from = s.status;
    s.status = status;
    this.saveStory(s);
    this.event(s.id, 'status', msg || `${from} → ${status}`, { from, to: status });
  }

  // ---------- decisioni ----------
  decisions() {
    return fs.readdirSync(this.decisionsDir)
      .filter(f => f.endsWith('.json'))
      .map(f => JSON.parse(fs.readFileSync(path.join(this.decisionsDir, f), 'utf8')))
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  }
  decision(id) {
    const f = path.join(this.decisionsDir, `${id}.json`);
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
  }
  saveDecision(d) { writeAtomic(path.join(this.decisionsDir, `${d.id}.json`), d); return d; }

  /**
   * Blocca la storia e apre una domanda nella Decision Inbox.
   * options: [{ label, resume }]  resume = stato in cui riprende la storia se scegli quell'opzione
   */
  openDecision(story, { question, context = '', options, recommendation = null, raised_by, epic = null }) {
    const n = this.decisions().length + 1;
    const d = {
      id: `D-${String(n).padStart(3, '0')}`,
      story: story?.id ?? null,
      epic,
      raised_by,
      question,
      context,
      options,
      recommendation,
      answer: null,
      created_at: new Date().toISOString(),
    };
    this.saveDecision(d);
    if (story) {
      story.blocked_by = d.id;
      this.setStatus(story, 'blocked', `In attesa di decisione ${d.id}: ${question}`);
    } else {
      this.event(null, 'decision', `Nuova decisione ${d.id}: ${question}`);
    }
    return d;
  }

  /** Chiamato dalla dashboard: registra la risposta e sblocca la storia. */
  answerDecision(id, optionIndex, note = '') {
    const d = this.decision(id);
    if (!d) throw new Error(`Decisione ${id} non trovata`);
    if (d.answer) throw new Error(`Decisione ${id} già risolta`);
    const opt = d.options[optionIndex];
    if (!opt) throw new Error('Opzione non valida');
    d.answer = { option: optionIndex, label: opt.label, note, at: new Date().toISOString() };
    this.saveDecision(d);
    const s = d.story && this.story(d.story);
    if (s) {
      s.notes = s.notes || [];
      s.notes.push(`Decisione ${d.id} — "${d.question}": scelto "${opt.label}"${note ? `. Nota: ${note}` : ''}`);
      if (opt.reset_attempts) { s.attempts = 0; s.spec_rounds = 0; }
      if (opt.clear_review_notes) delete s.review_notes;
      delete s.blocked_by;
      delete s.discard_review;
      this.setStatus(s, opt.resume, `Decisione ${d.id} risolta: ${opt.label}`);
      // effetti sulle storie che dipendono da questa (decisioni sulle dipendenze scartate)
      for (const id of opt.discard_stories || []) {
        const o = this.story(id);
        if (o && !['done', 'discarded'].includes(o.status)) this.setStatus(o, 'discarded', `scartata con ${d.id}: dipendeva da ${s.id}`);
      }
      for (const id of opt.drop_dependency_from || []) {
        const o = this.story(id);
        if (!o) continue;
        o.depends_on = (o.depends_on || []).filter(x => x !== s.id);
        o.notes = o.notes || [];
        o.notes.push(`Decisione ${d.id}: ${s.id} è stata scartata e questa storia procede senza di lei. Non dare per scontato quello che ${s.id} avrebbe portato.`);
        this.saveStory(o);
        this.event(o.id, 'status', `non dipende più da ${s.id} (${d.id})`);
      }
    } else {
      this.event(null, 'decision', `Decisione ${d.id} risolta: ${opt.label}`);
    }
    return d;
  }

  // ---------- eventi ----------
  event(story, type, msg, extra = {}) {
    const e = { ts: new Date().toISOString(), story, type, msg, ...extra };
    fs.appendFileSync(this.eventsFile, JSON.stringify(e) + '\n');
    if (type !== 'tool') console.log(`[${e.ts.slice(11, 19)}] ${story || '-'} ${type}: ${msg}`);
    return e;
  }
  events(limit = 500) {
    if (!fs.existsSync(this.eventsFile)) return [];
    const lines = fs.readFileSync(this.eventsFile, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-limit).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  }
}

function writeAtomic(file, obj) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}
