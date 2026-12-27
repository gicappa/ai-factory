// Controlli deterministici sulle fette. Sono il primo filtro, prima del reviewer LLM:
// costano zero e intercettano i casi più comuni di taglio orizzontale.

const TECH = /\b(tabell[ae]|table|schema|database|db|endpoint|api|rest|model(lo)?|migration|migrazione|componente|component|backend|frontend|orm|dto|controller|repository|servizio|service|classe|class|css|redux|store|infrastruttura|pipeline|ci)\b/i;
const HORIZONTAL_TITLE = /^(crea(re)?|create|setup|set up|configura(re)?|scaffold|refactor|aggiungi (la |il |lo |l')?(tabella|colonna|endpoint|model|schema)|implementa(re)? (il |la |lo |l')?(model|tabella|endpoint|servizio|backend|frontend|db|database|schema))/i;

export function ruleCheck(story) {
  const problems = [];
  const t = story.title || '';
  if (HORIZONTAL_TITLE.test(t)) problems.push(`Titolo da fetta orizzontale ("${t}"): descrivi cosa può fare l'utente, non cosa costruisci.`);
  else if (TECH.test(t)) problems.push(`Il titolo nomina uno strato tecnico ("${t.match(TECH)[0]}"): una fetta verticale si descrive col linguaggio dell'utente.`);
  for (const f of ['as_a', 'i_want', 'so_that']) if (!story[f]?.trim()) problems.push(`Manca "${f}".`);
  const c = story.criteria || [];
  if (c.length < 1) problems.push('Nessun criterio di accettazione.');
  if (c.length > 5) problems.push(`${c.length} criteri: oltre 5 la fetta è troppo grande, tagliala ancora (per percorso, dato o regola).`);
  c.forEach((k, i) => {
    for (const f of ['given', 'when', 'then']) if (!k?.[f]?.trim()) problems.push(`Criterio ${i + 1}: manca "${f}".`);
    if (k?.then && TECH.test(k.then) && !/\b(vede|riceve|ottiene|risponde|mostra|sees|gets|receives|status|risposta|response)\b/i.test(k.then))
      problems.push(`Criterio ${i + 1}: il "then" verifica un dettaglio interno ("${k.then}"), non un comportamento osservabile.`);
  });
  return problems;
}

export function storyToText(s) {
  const lines = [
    `# ${s.id}: ${s.title}`,
    `Come ${s.as_a}, voglio ${s.i_want}, così che ${s.so_that}.`,
    '',
    '## Criteri di accettazione',
    ...s.criteria.map((c, i) => `${i + 1}. DATO ${c.given}\n   QUANDO ${c.when}\n   ALLORA ${c.then}`),
  ];
  if (s.notes?.length) lines.push('', '## Note e decisioni già prese', ...s.notes.map(n => `- ${n}`));
  return lines.join('\n');
}
