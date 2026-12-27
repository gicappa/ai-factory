# {{name}}

Progetto sviluppato con la AI Factory: ogni storia arriva con i test di accettazione già scritti.

## Stack
- Node.js ≥ 20, moduli ES (`.mjs`). Nessuna dipendenza esterna finché non serve davvero:
  aggiungerne una è una decisione da chiedere (vedi la policy di escalation).
- `src/app.mjs` esporta `createApp()`: è il punto d'ingresso dell'app HTTP.
- `src/server.mjs` la avvia su `PORT` (default 3000). Le risposte sono JSON.

## Test
- `node:test` e `node:assert/strict`. `npm test` esegue tutta la suite.
- I test di accettazione stanno in `tests/acceptance/<ID-storia>.test.mjs`.
  Usano `startApp()` da `tests/helpers/app.mjs` e parlano con l'app **solo via HTTP** (`fetch`):
  niente import di moduli interni, niente mock del sistema sotto test.
- I test unitari, se servono, stanno accanto agli altri test fuori da `tests/acceptance/`.

## Decisioni
- Le decisioni tecniche non banali prese dagli agenti stanno in `docs/decisions/` (ADR brevi).

<!-- Aggiungi qui le convenzioni del tuo dominio: glossario, regole di business, formati. -->
