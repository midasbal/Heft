import type { Rounding } from '../generated/heft-export'
import { plain } from './format'

/** Selectors and wording for the rounding limits in section 03 and the single-day view. Its figures are fields
 *  of rounding.json, apart from the pooled names' part of the bound, which is worked out from two of them. Both
 *  verifiers recalculate what the export allows. */

export type RoundingIndex = Rounding['indices'][number]
export type Measures = RoundingIndex['exact_weights']

export const VERDICT_TEXT: Record<string, string> = { explains: 'explains it', partly: 'partly explains it', does_not: 'does not explain it' }
export const SET_TEXT: Record<string, string> = { all: 'All days', back_filled: 'Before launch (back-filled)', live: 'After launch (live)', without_outlier_days: 'Without 19 and 20 March 2024' }

export const roundingFor = (r: Rounding, code: string): RoundingIndex => {
  const ix = r.indices.find((x) => x.index_code === code)
  if (!ix) throw new Error(`rounding.json has no index ${code}`)
  return ix
}

export const measuresFor = (ix: RoundingIndex, name = 'all'): Measures => {
  const m = ix.measures.find((x) => x.name === name)
  if (!m) throw new Error(`rounding.json has no measures ${name} for ${ix.index_code}`)
  return m
}

/** The verdict rests on the larger of two shares. This is true when only the median one reaches the mark the
 *  verdict names, so the page can say so. */
export const restsOnMedian = (m: Measures): boolean => m.verdict === 'partly' && m.rms_share < 0.25 && m.robust_share >= 0.25

export const percent = (share: number, digits = 0): string => `${plain(100 * share, digits)}%`

/** The worst-case bound on one day, in bp, or null if the day has no residual. */
export function dayBound(r: Rounding, code: string, date: string): number | null {
  const ix = roundingFor(r, code)
  const at = ix.dates.indexOf(date)
  return at < 0 ? null : ix.bound_bp[at]!
}

/** What one day's open residual can owe to rounding, as a sentence. */
export function dayRoundingText(residualBp: number, boundBp: number): string {
  const limit = `${plain(boundBp, 1)} bp`
  return Math.abs(residualBp) <= boundBp
    ? `Rounding of the published levels and weights could by itself move that day’s figure by up to ${limit}, so this one is within its reach; that does not show rounding caused it.`
    : `Rounding of the published levels and weights could account for at most ${limit} of it, even with every error in the worst direction.`
}

/** The median share of the daily worst-case bound that comes from the names the export pools. */
export function pooledPart(r: Rounding, ix: RoundingIndex): number {
  const shares = ix.bound_bp.map((bound, i) => ((r.half_unit_weight_pp / 100) * ix.tail_sum_abs_growth[i]! * 1e4) / bound).sort((a, b) => a - b)
  const mid = shares.length >> 1
  return shares.length % 2 ? shares[mid]! : (shares[mid - 1]! + shares[mid]!) / 2
}

const ofEach = (r: Rounding) => ['cmc100', 'cmc20'].map((code) => roundingFor(r, code))
/** S as printed: two places, three when two would print nearly nothing. */
export const shareText = (s: number): string => plain(s, s < 0.01 ? 3 : 2)

/** The lead's first sentence: the result that does not depend on the verdict's marks. */
export function robustText(r: Rounding): string {
  const [a, b] = ofEach(r).map((ix) => percent(measuresFor(ix).guaranteed_unexplained, 1))
  return `Even with every rounding error in the worst direction, at least ${a} of CMC100’s and ${b} of CMC20’s summed absolute daily residual cannot be rounding.`
}

export function ratioText(r: Rounding): string {
  const [a, b] = ofEach(r).map((ix) => plain(measuresFor(ix).rms_residual_bp / measuresFor(ix).rms_typical_bp, 1))
  return `The residual’s root mean square is ${a} times that of typical rounding for CMC100 and ${b} times for CMC20.`
}

export const verdictLabels = (r: Rounding): string => {
  const [a, b] = ofEach(r).map((ix) => VERDICT_TEXT[measuresFor(ix).verdict])
  return `CMC100: rounding ${a}. CMC20: rounding ${b}.`
}

export const generousText = (r: Rounding): string =>
  `The rule was set in advance to favour rounding (S is the larger of two shares), so CMC100’s “partly” is a generous reading: by mean square its share is ${percent(measuresFor(roundingFor(r, 'cmc100')).rms_share, 1)}.`

/** Before and after each launch, as observed. S is the median share before launch for both indices, so the
 *  sentence goes on to say what the totals show. The words are held to the figures by a web test. */
export function launchText(r: Rounding): string {
  const [a, b] = ofEach(r).map((ix) => ({ before: measuresFor(ix, 'back_filled'), after: measuresFor(ix, 'live') }))
  return (
    `On S, rounding accounts for much of the residual before each index’s launch and very little after it: ${shareText(a!.before.share)} then ${shareText(a!.after.share)} for CMC100, ${shareText(b!.before.share)} then ${shareText(b!.after.share)} for CMC20. ` +
    `Both before-launch values are the median share, so they describe a typical day, not the total: by mean square the before-launch shares are ${percent(a!.before.rms_share, 1)} and ${percent(b!.before.rms_share, 1)}, ` +
    `and for CMC100 at least ${percent(a!.before.guaranteed_unexplained, 1)} of the summed residual cannot be rounding even before launch (${percent(a!.after.guaranteed_unexplained, 1)} after). This does not show why the two periods differ.`
  )
}
