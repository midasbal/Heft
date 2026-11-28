// Section 06 on the REAL export: the replica's tracking numbers recompute from its own levels and the
// published levels, the two CMC20 variants reproduce, and the caveat lists are what the section says.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { IndexSeries, Replica } from '../src/generated/heft-export'
import { binLabels, fetchedNames, gapsFor, variantsFor, worstWindows } from '../src/lib/replica'

const dir = resolve(__dirname, '../public/data')
const have = existsSync(resolve(dir, 'replica.json'))
const read = <T>(p: string): T => JSON.parse(readFileSync(resolve(dir, p), 'utf8')) as T

describe.skipIf(!have)('first-principles replica (section 06) against the real export', () => {
  const rp = have ? read<Replica>('replica.json') : ({} as Replica)

  it('tracking numbers recompute from the exported levels and the published series', () => {
    for (const v of rp.variants) {
      const s = read<IndexSeries>(`series/${v.index_code}.json`)
      const pub = s.published_value as number[]
      const gap = v.level.map((l, i) => Math.log(l / pub[i]))
      expect(v.stats.final_level_error_pct).toBeCloseTo(100 * (Math.exp(gap[gap.length - 1]) - 1), 6)
      const err = v.level.slice(1).map((l, i) => Math.abs(l / v.level[i] - pub[i + 1] / pub[i]))
      expect(v.stats.mean_abs_daily_error_pp).toBeCloseTo(100 * (err.reduce((a, b) => a + b, 0) / err.length), 6)
      expect(v.hist.counts.reduce((a, b) => a + b, 0)).toBe(err.length)
      expect(v.level[0]).toBeCloseTo(100, 6)
      expect(v.dates).toEqual(s.dates)
    }
  })

  it('the two CMC20 variants reproduce at the reference instant: +0.63% documented rule, -0.15% with LEO and XMR removed', () => {
    const [pure, observed] = ['pure', 'observed'].map((k) => variantsFor(rp, 'cmc20').find((v) => v.variant === k)!)
    expect(pure.stats.final_level_error_pct).toBeCloseTo(0.63, 2)
    expect(observed.stats.final_level_error_pct).toBeCloseTo(-0.15, 2)
    expect(pure.exclusions).toEqual([])
    expect(observed.exclusions).toEqual(['LEO', 'XMR'])
    expect(variantsFor(rp, 'cmc100')).toHaveLength(1) // CMC100 has no observed exclusions
    expect(variantsFor(rp, 'cmc100')[0].stats.final_level_error_pct).toBeCloseTo(-0.07, 2)
    expect(variantsFor(rp, 'cmc100')[0].stats.mean_abs_level_gap_pct).toBeCloseTo(0.048, 3)
    expect(Math.abs(pure.stats.final_level_error_pct)).toBeLessThan(1)
  })

  it('the observed variant is always labelled as an observation, never as the method', () => {
    const observed = rp.variants.find((v) => v.variant === 'observed')!
    expect(observed.label.toLowerCase()).toContain('not a stated rule')
    expect(rp.observed_exclusions.map((o) => o.symbol).sort()).toEqual(['LEO', 'XMR'])
  })

  it('the selection-universe caveat: the named gaps, and the names fetched for the replica', () => {
    // at the reference instant the only name the replica cannot hold is 1000SATS, which the API never prices
    expect([...new Set(rp.gaps.map((g) => g.symbol))]).toEqual(['1000SATS'])
    expect(rp.gaps).toHaveLength(6)
    expect(gapsFor(rp, 'cmc20')).toHaveLength(0)
    expect(rp.ingested_for_replica.map((n) => n.symbol).sort()).toEqual(['AEVO', 'CVX', 'GMX', 'MERL', 'TRB', 'WTHETA'])
    // what section 06 says: five are held under one pairing or the other, GMX under neither
    expect(fetchedNames(rp).held.sort()).toEqual(['AEVO', 'CVX', 'MERL', 'TRB', 'WTHETA'])
    expect(fetchedNames(rp).notHeld).toEqual(['GMX'])
    const rows = Object.fromEntries(rp.ingested_for_replica.map((n) => [n.symbol, [n.rows, n.first_price_date]]))
    expect(rows.CVX).toEqual([1054, '2024-01-01']) // full history, as a clean fetch returns it
    expect(rows.MERL).toEqual([944, '2024-04-20'])
    const view = readFileSync(resolve(__dirname, '../src/views/Replica.tsx'), 'utf8')
    expect(view).not.toContain('The rule selects them')
    expect(view).toContain('under neither')
    expect(rp.not_modelled.cmc100_intraperiod_changes).toBe(12)
    expect(rp.not_modelled.cmc100_short_member_days).toBe(56)
    expect(rp.not_modelled.cmc100_fewest_members).toBe(93)
  })

  it('the pairing comparison: a day later is kept beside the reference instant, never as the headline', () => {
    expect(rp.rank_stamp_offset).toBe(0)
    const by = new Map(rp.comparison.map((c) => [`${c.index_code} ${c.variant}`, c]))
    expect([...by.keys()].sort()).toEqual(['cmc100 pure', 'cmc20 observed', 'cmc20 pure'])
    expect(by.get('cmc100 pure')!.rank_stamp_offset).toBe(1)
    expect(by.get('cmc100 pure')!.stats.final_level_error_pct).toBeCloseTo(0.2, 2)
    expect(by.get('cmc100 pure')!.stats.mean_abs_level_gap_pct).toBeCloseTo(0.147, 3)
    expect(by.get('cmc20 pure')!.stats.final_level_error_pct).toBeCloseTo(0.83, 2)
    expect(by.get('cmc20 observed')!.stats.final_level_error_pct).toBeCloseTo(0.1, 2)
    // the improvement the section reports for CMC100 (documented rule), and the disclosed exception for CMC20
    const own = (code: string, v: string) => rp.variants.find((x) => x.index_code === code && x.variant === v)!.stats.mean_abs_level_gap_pct
    expect(own('cmc100', 'pure')).toBeLessThan(by.get('cmc100 pure')!.stats.mean_abs_level_gap_pct)
    expect(own('cmc20', 'observed')).toBeGreaterThan(by.get('cmc20 observed')!.stats.mean_abs_level_gap_pct)
    // k=+1 skipped two more names (EIGEN, WLFI launched after 00:00 on their rebalance day)
    expect([...new Set(by.get('cmc100 pure')!.gaps.map((g) => g.symbol))].sort()).toEqual(['1000SATS', 'EIGEN', 'WLFI'])
  })

  it('selectors: the worst windows are ranked by their effect on the gap; bins are labelled from the edges', () => {
    const pure = variantsFor(rp, 'cmc20').find((v) => v.variant === 'pure')!
    const w = worstWindows(pure, 3)
    expect(Math.abs(w[0].gap_increment_pct)).toBeGreaterThanOrEqual(Math.abs(w[1].gap_increment_pct))
    expect(binLabels([0, 1, 2])).toEqual(['0–1', '1–2', '2+'])
    expect(rp.published_weights_final_error_pct.cmc20).toBeCloseTo(0.48, 2)
  })
})
