import type { UnseenData } from '../generated/heft-export'
import { dateShort, integer, plain } from './format'
import { INDEX_LABEL } from './headline'

/** Selectors and wording for section 08. Its figures are fields of unseen.json, which holds the registration's
 *  text and the recorded result files. Nothing here measures or grades: the checks do that. */

export type UnseenCheck = UnseenData['checks'][number]
export type UnseenOutcome = UnseenCheck['outcomes'][number]
export type HashState = { state: 'checking' } | { state: 'unavailable' } | { state: 'match' | 'differs'; hex: string }

export const STATUS_LABEL: Record<string, string> = { pending: 'Pending', pass: 'Pass', fail: 'Fail', unscorable: 'Not scorable', cannot_reject_yet: 'Cannot reject yet' }
export const STATUS_GLYPH: Record<string, string> = { pending: '○', pass: '✓', fail: '✕', unscorable: '⊘', cannot_reject_yet: '◌' }

/** The commit that added the registration. A link for the reader: nothing here checks the commit. */
export const REGISTRATION_COMMIT = 'e43750a4d83ccac58f15e12bc9908c919001df62'
export const REGISTRATION_COMMIT_URL = `https://github.com/midasbal/Heft/commit/${REGISTRATION_COMMIT}`

export const isDailyErrorCheck = (c: UnseenCheck): boolean => c.id.split('.')[0]!.endsWith('_daily_error')

/** The registration's own caveat on the daily-error checks, read from the registration text the data carries
 *  (the text the browser hashes), never typed here. Null unless exactly one of its disclosures speaks of them. */
export function dailyErrorCaveat(data: UnseenData): string | null {
  try {
    const { disclosures } = JSON.parse(data.registration.text) as { disclosures?: string[] }
    const found = (disclosures ?? []).filter((d) => d.includes('daily-error bounds'))
    return found.length === 1 ? found[0]! : null
  } catch {
    return null
  }
}

/** A record that is not marked as a real result. The export cannot hold one and both verifiers reject it; the
 *  page marks it all the same, wherever its values appear. Only tests and screenshots feed it one. */
export const isDryRun = (data: UnseenData): boolean => data.results.some((r) => (r.in_sample_dry_run as unknown) !== false)

export const statusText = (check: UnseenCheck, o: UnseenOutcome): string =>
  o.result === 'pass' && check.kind === 'frequency' ? 'Pass (not rejected)' : o.result === 'cannot_reject_yet' ? 'Cannot reject yet (not a pass)' : STATUS_LABEL[o.result]!

const indexOf = (id: string): 'cmc100' | 'cmc20' | null => (id.endsWith('.cmc100') ? 'cmc100' : id.endsWith('.cmc20') ? 'cmc20' : null)

export const checkTitle = (c: UnseenCheck): string => {
  const code = indexOf(c.id)
  return code ? `${INDEX_LABEL[code]}: ${c.claim}` : c.claim
}

const NAME = (id: string): string => id.split('.')[0]!

/** A measured value or a bound, in the check's own unit. Both print to the same places: rounding a bound
 *  shorter than the value beside it could round it past a value that fails it. */
export function valueText(c: UnseenCheck, v: number | boolean): string {
  if (typeof v === 'boolean') return v ? 'yes' : 'no'
  const name = NAME(c.id)
  if (name === 'selection_matched') return `${integer(v)} of ${indexOf(c.id) === 'cmc20' ? 20 : 100} names`
  if (name === 'alignment_median_gap') return `${plain(100 * v, 5)}%`
  if (name === 'alignment_separation') return `${plain(v, 3)} times`
  if (name === 'replica_mean_gap') return `${plain(v, 5)}%`
  return `${plain(v, 5)} pp`
}

/** What the registration requires, in words, from the exported fields. */
export function thresholdText(c: UnseenCheck): string {
  if (c.kind === 'deterministic') return 'Must be true.'
  if (c.kind === 'level') return `Must be ${c.direction === 'at_least' ? 'at least' : 'at most'} ${valueText(c, c.bound as number)}.`
  return `A yes or no claim judged over all scored months: it held on ${c.held_in_history} of ${c.history_units} in history (rate ${plain(c.historical_rate!, 3)}). It fails if so few months hold that this would have probability under 5% at that rate, which needs at least ${c.months_needed_to_reject} scored months. Before then the result reads “cannot reject yet”, which is not a pass. A pass means only that the claim was not rejected.`
}

export function measuredText(c: UnseenCheck, o: UnseenOutcome): string {
  if (o.result === 'unscorable') return `Not scorable: ${o.reason}.`
  if (c.kind === 'frequency') return `This month the claim ${o.this_month}. It has held in ${o.months_held} of ${o.scored_months} scored months.`
  const shown = valueText(c, o.value as number | boolean)
  // a value and a bound that differ but print alike are both given unrounded, in the registration's units
  if (c.kind === 'level' && o.value !== c.bound && shown === valueText(c, c.bound as number)) return `Measured: ${shown} (unrounded ${String(o.value)}, against a registered ${String(c.bound)}).`
  return `Measured: ${shown}.`
}

export const STAGE_TITLE: Record<string, string> = { rebalance: 'At the rebalance', month: 'Over the month' }

export const stageChecks = (data: UnseenData, stage: string): UnseenCheck[] => data.checks.filter((c) => c.stage === stage)

/** One line on where things stand, from the outcomes that count. Every rebalance's outcomes are in the tally. */
export function standingText(data: UnseenData): string {
  const counting = data.checks.flatMap((c) => c.outcomes.filter((o) => o.counts))
  const pending = data.checks.filter((c) => c.status === 'pending').length
  if (!counting.length) return `No result has been recorded yet. All ${data.checks.length} checks are pending.`
  const tally = ['pass', 'fail', 'unscorable', 'cannot_reject_yet']
    .map((s) => [s, counting.filter((o) => o.result === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${STATUS_LABEL[s]!.toLowerCase()}`)
    .join(', ')
  return `Outcomes recorded: ${tally}. ${pending === 0 ? 'No check is still waiting for a first result.' : `${pending} of ${data.checks.length} checks have no result yet.`}`
}

/** The schedule note for a stage none of whose checks has a result. It states dates, not what to expect. */
export function scheduleText(data: UnseenData, stage: 'rebalance' | 'month'): string | null {
  const checks = stageChecks(data, stage)
  if (checks.some((c) => c.outcomes.length)) return null
  const from = dateShort(checks[0]!.scorable_from)
  return stage === 'month'
    ? `The ${checks.length} month checks need the whole first month, so they can be scored from ${from}. Until a result is recorded they show as pending: that is the schedule.`
    : `The ${checks.length} rebalance checks can be scored from ${from}. Until a result is recorded they show as pending.`
}

/** Eligible rebalances a result file lists as unscored, that still have no result file. */
export function skipped(data: UnseenData): string[] {
  const scored = new Set(data.results.map((r) => r.rebalance))
  return [...new Set(data.results.flatMap((r) => r.eligible_rebalances_without_a_result))].filter((r) => !scored.has(r)).sort()
}

export function hashText(h: HashState, expected: string): string {
  if (h.state === 'checking') return 'Your browser is hashing the registration text.'
  if (h.state === 'unavailable') return 'This browser cannot hash here (the page is not in a secure context), so the fingerprint is not confirmed on this visit.'
  return h.state === 'match'
    ? `Your browser hashed the registration text in this page’s data just now and got ${expected.slice(0, 16)}…, the fingerprint built into this page.`
    : `Your browser hashed the registration text in this page’s data and got ${h.hex.slice(0, 16)}…, which is NOT the fingerprint built into this page (${expected.slice(0, 16)}…).`
}
