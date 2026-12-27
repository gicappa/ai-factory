# Progetto di esempio per la AI Factory

- Node.js ≥ 20, nessuna dipendenza esterna. Moduli ES (`.mjs`).
- `src/app.mjs` esporta `createApp()`: è il punto d'ingresso dell'app HTTP.
- Test con `node:test` e `node:assert/strict`. `npm test` esegue tutto.
- I test di accettazione stanno in `tests/acceptance/<ID-storia>.test.mjs`, usano
  `startApp()` da `tests/helpers/app.mjs` e parlano con l'app solo via HTTP (`fetch`).
- Le risposte sono JSON.
