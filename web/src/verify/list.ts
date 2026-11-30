// What section 05's introduction says the button runs, one entry per check, in the order they run. It is a
// separate small module so the page need not load the checks themselves; a test holds it to the real list.
export const CHECK_PHRASES: { id: string; phrase: string }[] = [
  { id: 'files', phrase: 'the file hashes' },
  { id: 'headlines', phrase: 'the headline figures' },
  { id: 'attribution', phrase: 'every listed constituent’s contribution' },
  { id: 'events', phrase: 'the supply events' },
  { id: 'provenance', phrase: 'the provenance references' },
  { id: 'budget', phrase: 'the error budget' },
  { id: 'conformance', phrase: 'the rule checks' },
  { id: 'period', phrase: 'the period attribution' },
  { id: 'replica', phrase: 'the from-scratch rebuild' },
  { id: 'ablation', phrase: 'the input ablation' },
  { id: 'fingerprint', phrase: 'the value fingerprint' },
  { id: 'alignment', phrase: 'the listing alignment' },
]
