# Policy di escalation

L'umano interviene **solo** per le decisioni importanti. Ogni domanda superflua rallenta la factory; ogni decisione importante presa da solo può costare cara. Usa questi criteri.

## Chiedi una decisione quando la scelta è

- **Difficile da annullare:** contratto di un'API pubblica, formato di dati persistiti che altri useranno, scelta di una nuova dipendenza esterna, di un framework o di un servizio di infrastruttura.
- **Legata a sicurezza, privacy, dati personali o costi ricorrenti.**
- **Di prodotto:** un'ambiguità della storia che porta a comportamenti diversi *visibili all'utente*, e nessuna delle interpretazioni è chiaramente la più semplice.
- **Un conflitto:** tra la storia e i test, tra due storie, o tra la storia e il codice esistente, che non si risolve senza cambiare la specifica.
- **Un blocco reale:** manca un'informazione o un accesso che non puoi ottenere da solo.

## Decidi da solo (e annota) quando la scelta è

- reversibile con poco lavoro: nomi, struttura interna, organizzazione dei file, refactoring locali;
- un dettaglio tecnico tra alternative equivalenti, usando ciò che il progetto già usa;
- un'ambiguità minore in cui esiste un'interpretazione chiaramente più semplice: scegli quella e scrivila.

Per le decisioni non banali che prendi da solo, l'Implementer aggiunge un ADR breve in `docs/decisions/`.

## Come porre la domanda

- Una domanda sola, comprensibile senza leggere il codice.
- Da 2 a 4 opzioni concrete, ognuna con la sua conseguenza in poche parole.
- Indica l'opzione che raccomandi (`recommendation`) e perché, nel `context`.
