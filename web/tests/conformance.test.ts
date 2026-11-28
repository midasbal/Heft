// Section 04 on the REAL export: every number the view shows is a field of conformance.json, and the
// matrix agrees with the other exported files. No mocks.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Budget, Conformance, IndexSeries, Rebalances } from '../src/generated/heft-export'
import { changeTimes, CMC20_OMISSIONS, missesById, rowById } from '../src/lib/conformance'

const dir = resolve(__dirname, '../public/data')
const have = existsSync(resolve(dir, 'conformance.json'))
const read = <T>(p: string): T => JSON.parse(readFileSync(resolve(dir, p), 'utf8')) as T

describe.skipIf(!have)('methodology conformance (section 04) against the real export', () => {
  const c = have ? read<Conformance>('conformance.json') : ({} as Conformance)

  it('every row is graded by its own exported thresholds, and the counts add up', () => {
    for (const r of c.rows) {
      const want = r.higher_is_better
        ? r.value >= r.pass_at ? 'pass' : r.value >= r.partial_at ? 'partial' : 'mismatch'
        : r.value <= r.pass_at ? 'pass' : r.value <= r.partial_at ? 'partial' : 'mismatch'
      expect(r.result, r.id).toBe(want)
      if (r.numerator !== null && r.denominator !== null) expect(r.value).toBeCloseTo(r.numerator / r.denominator, 9)
    }
    expect(c.pass_count + c.partial_count + c.mismatch_count).toBe(c.rows.length)
    expect(c.rows.filter((r) => r.result === 'partial').length).toBe(c.partial_count)
  })

  it('the selection rows are the mean of the per-date matches, and the CMC20 exclusions are the named ones', () => {
    for (const [id, code, n] of [['selection_cmc100', 'cmc100', 100], ['selection_cmc20', 'cmc20', 20]] as const) {
      const s = c.selection.find((x) => x.index_code === code)!
      const mean = s.dates.reduce((a, d) => a + d.matched, 0) / s.dates.length
      expect(rowById(c, id).value).toBeCloseTo(mean / n, 9)
    }
    const [leo, xmr] = missesById(c, 'cmc20', CMC20_OMISSIONS)
    expect([leo.dates.length, xmr.dates.length]).toEqual([32, 14])
    expect([leo.total, xmr.total]).toEqual([32, 14])
    // the ids are the assets the labels name today, and a rename would not change what is found
    const sel = c.selection.find((x) => x.index_code === 'cmc20')!
    for (const o of CMC20_OMISSIONS) expect(sel.recurring_misses.find((m) => m.asset_id === o.id)!.symbol).toBe(o.symbol)
    const renamed = structuredClone(c)
    for (const s of renamed.selection) {
      for (const m of [...s.recurring_misses, ...s.dates.flatMap((d) => d.missed)]) m.symbol = `${m.symbol}_RENAMED`
    }
    expect(missesById(renamed, 'cmc20', CMC20_OMISSIONS)).toEqual([leo, xmr])
  })

  it('the selection figures at the reference instant, and the day-later comparison beside them', () => {
    expect(c.rank_stamp_offset).toBe(0)
    expect(rowById(c, 'selection_cmc100').numerator).toBeCloseTo(99.429, 3)
    expect(rowById(c, 'selection_cmc100').result).toBe('pass') // the lower bound 98.57 did not materialise
    expect(rowById(c, 'selection_cmc20').numerator).toBeCloseTo(18.629, 3)
    expect(rowById(c, 'selection_cmc20').result).toBe('partial')
    expect(c.pass_count).toBe(8)
    const pc = c.pairing_comparison
    expect(pc.comparison_offset).toBe(1)
    expect(pc.selection.find((x) => x.index_code === 'cmc100')!.mean_matched).toBeCloseTo(99.343, 3)
    expect(pc.selection.find((x) => x.index_code === 'cmc20')!.mean_matched).toBeCloseTo(18.743, 3)
    // the period table covers every rebalance once and says what the section says: early periods fit the
    // day-later snapshot marginally better, recent ones the reference instant
    expect(pc.periods.reduce((n, p) => n + p.n, 0)).toBe(70)
    const p100 = pc.periods.filter((p) => p.index_code === 'cmc100')
    expect(p100[0].mean_comparison).toBeGreaterThan(p100[0].mean_primary)
    expect(p100[p100.length - 1].mean_primary).toBeGreaterThan(p100[p100.length - 1].mean_comparison)
    expect(pc.periods.filter((p) => p.index_code === 'cmc20').every((p) => p.primary_better === 0)).toBe(true)
  })

  it('rebalance evidence agrees with rebalances.json and the series', () => {
    const reb = read<Rebalances>('rebalances.json')
    const s = read<IndexSeries>('series/cmc100.json')
    const r = c.rebalances.find((x) => x.index_code === 'cmc100')!
    const monthly = reb.events.filter((e) => e.index_code === 'cmc100' && e.effective_date.endsWith('-01'))
    expect(r.membership_change_dates).toEqual(monthly.map((e) => e.effective_date))
    expect(r.month_starts).toEqual(s.dates.slice(1).filter((d) => d.endsWith('-01')))
    expect(rowById(c, 'rebalance_on_first').denominator).toBe(68)
  })

  it('member counts: CMC100 below 100 on 56 days; the series n_members trails by one day', () => {
    const s = read<IndexSeries>('series/cmc100.json')
    const m = c.members.find((x) => x.index_code === 'cmc100')!
    expect(m.counts.filter((n) => n < 100).length).toBe(56)
    s.n_members.slice(1).forEach((n, i) => expect(n).toBe(m.counts[i]))
  })

  it('the 5-minute check: changes land only on the 00:00:00 row; controls show none', () => {
    for (const w of c.intraday.windows) {
      const t = changeTimes(w)
      if (w.kind === 'control') expect(t).toEqual([])
      else if (t.length) expect(t).toEqual(['00:00:00'])
    }
    expect(c.intraday.cost.responses_ok).toBe(10)
  })

  it('the supply row agrees with budget.json', () => {
    const b = read<Budget>('budget.json')
    const worst = Math.max(...b.shares.map((s) => Math.abs(s.level_error_exact_weights_pct)))
    expect(rowById(c, 'supply_passes_through').value).toBeCloseTo(worst, 9)
  })
})
