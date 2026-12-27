# AI Factory con Claude Code

Una factory che prende un'epica, la affetta in **storie verticali**, e per ciascuna scrive prima i **test di accettazione rossi**, poi l'implementazione, poi una **verifica indipendente**, e infine fa il merge su `main`. Ti interpella solo quando serve una decisione importante.

```
epica.md ─► Slicer ─► regole + Reviewer ─► storie "ready"
                                                │
   ┌────────────────────────────────────────────┘
   ▼
 ready ─► spec ─► implementing ─► verifying ─► done (merge su main)
           │  test rossi   ▲  hook: test bloccati  │ gate + Verifier
           │               └──────── rework ───────┘
           └──────► blocked ◄── Decision Inbox (tu) ──► riprende
```

Non ha dipendenze: Node ≥ 20, git e il CLI `claude`.

## Avvio rapido

```bash
cd factory
npm run smoke                 # prova tutta la pipeline con un finto Claude (gratis, ~10 s)
```

```bash
claude auth login             # oppure: claude setup-token && export CLAUDE_CODE_OAUTH_TOKEN=...
```

```bash
npm run init-example          # copia example-project in work/ e ne fa un repository git
```

```bash
npm run dashboard             # http://localhost:4400 — lascialo aperto in un terminale
```

```bash
npm run slice -- ../work/example-project/backlog/todo.md
```

```bash
npm run run                   # lavora finché ci sono storie; aspetta quando servono decisioni
```

`npm run step` fa avanzare di un solo passo, utile per osservare. `npm run status` stampa un riepilogo. Per ripartire da zero cancella `work/` e rilancia `npm run init-example`.

Per cambiare lo stato di una storia a mano, senza modificare i file in `.factory/`:

```bash
npm run reopen -- S-003        # rimette in coda una storia scartata
```

```bash
npm run discard -- S-003       # scarta una storia e ne rimuove il worktree
```

## Un nuovo progetto

```bash
npm run new -- ~/code/mio-progetto --epic ~/epiche/prima-epica.md
```

Con una **cartella nuova o vuota**, il comando:
- crea il progetto dallo scheletro funzionante dello stack (`--stack node`, l'unico per ora), cioè l'app che parte, l'helper che la avvia nei test e un test verde;
- aggiunge un `CLAUDE.md` da completare con le regole del tuo dominio e una guida per scrivere le epiche in `backlog/README.md`;
- inizializza git con il primo commit e controlla che la suite sia verde.

Con un **repository git esistente** non tocca il codice. Aggiunge `.factory/` al `.gitignore` con un commit e ti segnala cosa manca: `CLAUDE.md`, `tests/acceptance/`, i comandi dei test da verificare.

In entrambi i casi scrive `factory/projects/<nome>.config.json`, che git ignora perché contiene percorsi locali, con una porta della dashboard libera. Da lì in poi, ogni comando prende `--project <nome>`:

```bash
npm run dashboard -- --project mio-progetto
```

```bash
npm run slice -- --project mio-progetto ~/code/mio-progetto/backlog/prima-epica.md
```

```bash
npm run run -- --project mio-progetto
```

In alternativa a `--project` puoi usare la variabile `FACTORY_PROJECT=<nome>`. Opzioni del comando: `--name` (di default il nome della cartella), `--stack`, `--epic`, `--port`.

**Altri stack.** Uno stack è una cartella `factory/templates/<stack>/` che contiene:
- `files/`, lo scheletro, dove `{{name}}` viene sostituito con il nome del progetto;
- `stack.json`, con `acceptanceTest`, `gates` ed `extraTools`. Questi ultimi sono i comandi in più che gli agenti possono eseguire, per esempio `["Bash(pytest *)", "Bash(uv *)"]`.

## Come risponde ai tre problemi

### 1. Specifiche tagliate in verticale

- **`agents/slicer.md`** impone lo scheletro funzionante come prima storia, poi il taglio SPIDR (percorsi, dati, regole, interfacce), criteri DATO/QUANDO/ALLORA osservabili dall'esterno e al massimo 5 criteri per storia.
- **`lib/slicing.mjs`** contiene le regole deterministiche: respinge titoli come "Crea il modello…" o che nominano strati tecnici, e criteri che verificano lo stato interno.
- **`agents/reviewer.md`** è un secondo agente, con contesto pulito, che respinge le fette orizzontali, non dimostrabili o troppo grandi.
- Le storie respinte tornano allo Slicer con il feedback, per al massimo `maxSliceRounds` giri. Quelle ancora respinte finiscono nella Decision Inbox.

### 2. Verifica che la specifica sia soddisfatta

| Livello | Dove |
|---|---|
| I test di accettazione sono scritti **prima** da un agente diverso, e devono essere **rossi** | `stepSpec` in `orchestrator.mjs` |
| L'agente Spec può scrivere solo sotto `tests/` | `hooks/guard-acceptance.mjs` |
| L'Implementer non può toccare `tests/acceptance/` (hook, più controllo su git con ripristino) | hook + `stepImplementing` |
| L'Implementer non può terminare con i test rossi | `hooks/stop-gate.mjs` |
| Gate deterministici: test della storia e suite completa | `stepVerifying` |
| Verifier indipendente in sola lettura: una prova per ogni criterio, ricerca di test aggirati | `agents/verifier.md` |
| Merge su `main` solo se è tutto verde; altrimenti rework con feedback, fino a `maxAttempts` | `rework()` |

### 3. Interventi umani solo quando contano

- **`policy/escalation.md`** è condivisa da tutti gli agenti. Dice quando chiedere (scelte irreversibili, sicurezza, costi, ambiguità di prodotto, conflitti) e quando decidere da soli e scrivere un ADR.
- Le decisioni arrivano nella **Decision Inbox** della dashboard con opzioni e raccomandazione. La tua risposta, più una nota facoltativa, viene passata all'agente e la storia riparte.
- Mentre una storia è bloccata, la factory continua con le altre che non ne dipendono.
- Anche le storie che non convergono dopo `maxAttempts` tentativi finiscono nella Inbox.
- Ogni decisione chiesta da un agente ha sempre un'opzione per scartare la storia, e ogni opzione dice cosa succede dopo: ritentare, scartare, oppure considerare la storia già fatta.
- Se i test di accettazione passano già prima dell'implementazione, la factory chiede se la storia è già fatta. Se rispondi di sì, la verifica e fa il merge del solo test, come regressione.
- Se scarti una storia da cui altre dipendono, la factory chiede cosa fare: recuperarla, far procedere le dipendenti senza di lei, oppure scartarle a catena. Se nessuna storia può partire e non ci sono decisioni aperte, la factory si ferma e scrive cosa aspetta ogni storia.

## Struttura

```
factory/
  orchestrator.mjs        macchina a stati: slice / run / status / reopen / discard
  factory.config.json     progetto, comandi dei test, limiti
  agents/*.md             prompt di sistema dei 5 ruoli
  policy/escalation.md    quando disturbare l'umano
  hooks/                  guardia sui test, gate sullo Stop, eventi per la dashboard
  lib/                    stato su file, git/worktree, launcher degli agenti, regole di slicing
  dashboard/              server senza dipendenze + UI (kanban, inbox, dettaglio, attività)
  test/                   smoke test end-to-end con finto Claude
  scripts/new-project.mjs npm run new: inizializza un progetto
  templates/<stack>/      scheletri funzionanti per i nuovi progetti
  projects/               configurazioni dei tuoi progetti (ignorata da git)
example-project/          modello: API todo in Node con l'epica in backlog/todo.md (resta pulito)
work/                     copia di lavoro su cui gira la factory (ignorata da git)
```

Lo stato vive in `<project>/.factory/`: `stories/*.json`, `decisions/*.json`, `events.jsonl` e i worktree delle storie in corso.

## Un giro reale

Sull'epica di esempio, con agenti Claude veri, la factory ha prodotto:

- **6 storie verticali** dallo Slicer, con i due vincoli sul titolo (obbligatorio, massimo 200 caratteri) messi in storie separate;
- **18 criteri su 18** soddisfatti, ognuno con una prova del Verifier, e una suite finale di 29 test verdi;
- **2 ADR** scritti dall'Implementer per decisioni piccole, senza disturbare l'umano;
- nessun rework e nessuna decisione richiesta, in 16 minuti, per circa 7,7 $ di agenti (1,1–1,4 $ a storia).

Un limite emerso: per una storia l'Implementer ha aggiunto un comportamento non richiesto (un filtro simmetrico) e il Verifier non l'ha segnalato. Il controllo dello scope nel prompt del Verifier va reso più severo, se ti serve rigore su questo punto.

## Note e limiti

- **Permessi.** Gli agenti girano con `--permission-mode acceptEdits` e una allowlist di comandi per ruolo (`ROLES` in `lib/agent.mjs`). Se il tuo progetto usa altri comandi, ad esempio `pytest` o `docker`, aggiungili in `extraTools` nella sua configurazione.
- **Una storia alla volta.** È voluto: prima rendi affidabile il Verifier, poi parallelizza. I worktree separati sono già pronti per farlo.
- **Test di accettazione via HTTP.** Per una UI web, sostituisci `acceptanceTest` con Playwright e dai al Verifier un browser, ad esempio con un MCP server.
- **Costi.** Ogni evento `agent` registra il costo, e la dashboard mostra il totale.
