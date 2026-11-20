// Section 03 on the REAL export: every number the view shows is a field of budget.json, and
// budget.json agrees with the other exported files. No mocks.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Budget, Headlines, IndexSeries } from '../src/generated/heft-export'
import { monthEnd, regimeFor, sharePct, sharesFor } from '../src/lib/budget'

const dir = resolve(__dirname, '../public/data')
const have = existsSync(resolve(dir, 'budget.json'))
const read = <T>(p: string): T => JSON.parse(readFileSync(resolve(dir, p), 'utf8')) as T

describe.skipIf(!have)('error budget (section 03) against the real export', () => {
  const b = have ? read<Budget>('budget.json') : ({} as Budget)
  const headlines = have ? read<Headlines>('headlines.json') : ({} as Headlines)

  it('shares sum to one and the supply share is the headline figure', () => {
    for (const code of ['cmc100', 'cmc20']) {
      const s = sharesFor(b, code)
      expect(s.supply_share + s.unpriced_share + s.rounding_share + s.unexplained_share).toBeCloseTo(1, 9)
    }
    expect(sharePct(sharesFor(b, 'cmc100').supply_share)).toBe('100.5%')
    expect(sharePct(sharesFor(b, 'cmc20').supply_share)).toBe('115.4%')
    expect(sharePct(-0.0023)).toBe('−0.2%')
  })

  it('agrees with headlines.json: the price-only level error is the same number', () => {
    for (const code of ['cmc100', 'cmc20']) {
      const h = headlines.reconciliation.find((r) => r.index_code === code)!
      expect(sharesFor(b, code).baseline_level_error_pct).toBeCloseTo(h.price_only_final_level_error_pct, 6)
      expect(sharesFor(b, code).inputs.rows).toBe(h.days) // the same 1,053 daily returns
    }
  })

  it('regime accuracy: back-filled is tighter than live, with the ratio exported not computed', () => {
    for (const code of ['cmc100', 'cmc20']) {
      const r = regimeFor(b, code)
      expect(r.back_filled.mean_abs_daily_error_pp).toBeLessThan(r.live.mean_abs_daily_error_pp)
      expect(r.live_over_backfilled).toBeCloseTo(r.live.mean_abs_daily_error_pp / r.back_filled.mean_abs_daily_error_pp, 9)
      expect(r.back_filled.days + r.live.days).toBe(r.dates.length)
      expect(r.residual_lag1_autocorrelation).toBeLessThan(-0.4)
      expect(r.launch_date > r.back_filled.end_date).toBe(true)
    }
    expect(regimeFor(b, 'cmc20').back_filled.mean_abs_daily_error_pp).toBeCloseTo(0.0027, 4)
    expect(regimeFor(b, 'cmc20').live.mean_abs_daily_error_pp).toBeCloseTo(0.0563, 4)
  })

  it("the residual series equals the series file's residual", () => {
    for (const code of ['cmc100', 'cmc20']) {
      const s = read<IndexSeries>(`series/${code}.json`)
      const r = regimeFor(b, code)
      const res = s.methods.mcap_basis_published.residual
      r.dates.forEach((d, i) => {
        const j = s.dates.indexOf(d)
        expect(r.residual_bp[i]).toBeCloseTo(1e4 * (res[j] as number), 6)
      })
    }
  })

  it('the divisor sawtooth: drifts down inside a month, jumps up on the 1st, and the two cancel', () => {
    const d = b.divisor
    expect(d.mean_daily_change_bp_other_days).toBeLessThan(0)
    expect(d.mean_daily_change_bp_on_first).toBeGreaterThan(0)
    expect(d.sum_change_pct_on_first + d.sum_change_pct_other_days).toBeCloseTo(0, 1)
    expect(d.units_changed_share_on_first).toBeCloseTo(1, 6)
    expect(d.units_changed_share_other_days).toBeCloseTo(0, 6)
    expect(monthEnd(b).day).toBe(28)
    expect(monthEnd(b).bp).toBeLessThan(-5)
    // the 1st resets the relative series to zero
    d.month_start.forEach((first, i) => {
      if (first) expect(d.rel_to_month_start_bp[i]).toBeCloseTo(0, 9)
    })
  })
})
