import type { Budget, BudgetShares, RegimeSplit } from '../generated/heft-export'

/** Selectors only: every number shown in section 03 is a field of budget.json. */
export function sharesFor(b: Budget, code: string): BudgetShares {
  const s = b.shares.find((x) => x.index_code === code)
  if (!s) throw new Error(`budget.json has no shares for ${code}`)
  return s
}

export function regimeFor(b: Budget, code: string): RegimeSplit {
  const r = b.regimes.find((x) => x.index_code === code)
  if (!r) throw new Error(`budget.json has no regime split for ${code}`)
  return r
}

/** A share (fraction) as a percentage with one decimal. Display formatting only. */
export const sharePct = (share: number): string => `${(share * 100).toFixed(1).replace('-', '−')}%`

/** The last day of the exported average-month profile, in bp. */
export const monthEnd = (b: Budget): { day: number; bp: number } => {
  const last = b.divisor.month_profile_bp[b.divisor.month_profile_bp.length - 1]
  return { day: last[0], bp: last[1] }
}
