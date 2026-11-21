// Section 06 on the REAL export: the replica's tracking numbers recompute from its own levels and the
// published levels, the two CMC20 variants reproduce, and the caveat lists are what the section says.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { IndexSeries, Replica } from '../src/generated/heft-export'
import { binLabels, gapsFor, variantsFor, worstWindows } from '../src/lib/replica'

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

  it('the two CMC20 variants reproduce: +0.83% documented rule, +0.10% with LEO and XMR removed', () => {
    const [pure, observed] = ['pure', 'observed'].map((k) => variantsFor(rp, 'cmc20').find((v) => v.variant === k)!)
    expect(pure.stats.final_level_error_pct).toBeCloseTo(0.83, 2)
    expect(observed.stats.final_level_error_pct).toBeCloseTo(0.1, 2)
    expect(pure.exclusions).toEqual([])
    expect(observed.exclusions).toEqual(['LEO', 'XMR'])
    expect(variantsFor(rp, 'cmc100')).toHaveLength(1) // CMC100 has no observed exclusions
    expect(variantsFor(rp, 'cmc100')[0].stats.final_level_error_pct).toBeCloseTo(0.2, 2)
    expect(Math.abs(pure.stats.final_level_error_pct)).toBeLessThan(1)
  })

  it('the observed variant is always labelled as an observation, never as the method', () => {
    const observed = rp.variants.find((v) => v.variant === 'observed')!
    expect(observed.label.toLowerCase()).toContain('not a stated rule')
    expect(rp.observed_exclusions.map((o) => o.symbol).sort()).toEqual(['LEO', 'XMR'])
  })

  it('the selection-universe caveat: the named gaps, and the names fetched for the replica', () => {
    expect([...new Set(rp.gaps.map((g) => g.symbol))].sort()).toEqual(['1000SATS', 'EIGEN', 'WLFI'])
    expect(gapsFor(rp, 'cmc20')).toHaveLength(0)
    expect(rp.gaps.filter((g) => !g.in_published && g.symbol !== '1000SATS').map((g) => g.symbol).sort()).toEqual(['EIGEN', 'WLFI'])
    expect(rp.ingested_for_replica.map((n) => n.symbol).sort()).toEqual(['CVX', 'MERL'])
    expect(rp.not_modelled.cmc100_intraperiod_changes).toBe(12)
    expect(rp.not_modelled.cmc100_short_member_days).toBe(56)
    expect(rp.not_modelled.cmc100_fewest_members).toBe(93)
  })

  it('selectors: the worst windows are ranked by their effect on the gap; bins are labelled from the edges', () => {
    const pure = variantsFor(rp, 'cmc20').find((v) => v.variant === 'pure')!
    const w = worstWindows(pure, 3)
    expect(Math.abs(w[0].gap_increment_pct)).toBeGreaterThanOrEqual(Math.abs(w[1].gap_increment_pct))
    expect(binLabels([0, 1, 2])).toEqual(['0–1', '1–2', '2+'])
    expect(rp.published_weights_final_error_pct.cmc20).toBeCloseTo(0.48, 2)
  })
})
