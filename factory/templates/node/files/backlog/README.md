# Backlog

Metti qui le epiche, una per file. La factory le affetta in storie verticali con:

    npm run slice -- --project {{name}} <percorso>/backlog/<epica>.md

## Come scrivere un'epica

Scrivila con il linguaggio del prodotto, non della tecnica. Non serve tagliarla in storie.

```markdown
# Epica: <nome>

Come <tipo di utente> voglio <obiettivo>, così che <beneficio>.

Cosa deve poter fare un utente:
- ...
- ...

Vincoli:
- regole di business, limiti, formati (es. "il titolo è obbligatorio, max 200 caratteri")
- cosa è esplicitamente fuori dallo scope
```

Più i vincoli sono concreti, meno decisioni ti verranno chieste.
