// Scripted examples for the same meeting as gemini-mock.js. No model or network call.
export function mockCopilot({ action, language, transcript }) {
  const samples = {
    reply: 'Let me check the team’s availability for Thursday and get back to you.',
    alternative: 'Would Thursday afternoon work for everyone?',
    catchup: 'The team is discussing the delivery timeline and a possible new date for the demo.',
    summary: '• The team reviewed quarterly results.\n• Moving the demo to Thursday is under discussion.\n• Onboarding still needs attention before launch.',
    actions: '• Confirm availability for Thursday’s demo.\n• Update the document once the date is agreed.',
    notes: '## Highlights\nThe team discussed quarterly results and the delivery timeline.\n\n## Open questions\n- Can the demo move to Thursday?\n\n## Follow-ups\n- Update the document after confirmation.',
    explain: `“${transcript}”\nIn this example, the team is coordinating the timing of a product demo.`,
    ask: 'The proposed date for the demo is next Thursday. No specific time was given.',
  };
  if (language === 'it') {
    return {
      reply: 'Controllo la disponibilità del team per giovedì e ti faccio sapere.',
      alternative: 'Giovedì pomeriggio andrebbe bene a tutti?',
      catchup: 'Il team sta discutendo le scadenze e una nuova data per la demo.',
      summary: '• Il team ha esaminato i risultati trimestrali.\n• Si valuta di spostare la demo a giovedì.\n• Resta da completare l’onboarding prima del lancio.',
      actions: '• Verificare la disponibilità per giovedì.\n• Aggiornare il documento dopo la conferma.',
      notes: '## Punti principali\nIl team ha discusso i risultati trimestrali e le scadenze.\n\n## Questioni aperte\n- Possiamo spostare la demo a giovedì?\n\n## Attività\n- Aggiornare il documento dopo la conferma.',
      explain: `“${transcript}”\nIn questo esempio il team sta concordando quando fare la demo del prodotto.`,
      ask: 'La data proposta per la demo è giovedì prossimo. Non è stato indicato un orario.',
    }[action];
  }
  return samples[action];
}
