// Section 07 on the REAL export: the panels are wired to the right series, the shared scale really is
// shared, and every sentence's figures and direction words follow from ablation.json and replica.json.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Ablation, IndexSeries, Manifest, Replica } from '../src/generated/heft-export'
import {
  CELLS,
  baseSubstitutes,
  dailyText,
  endedSeries,
  gapText,
  indexOf,
  interaction,
  latestYear,
  monthName,
  pairingNote,
  panels,
  rankingNote,
  referenceOf,
  runOf,
  sharedDomain,
  statsOf,
  supplyAgainstMembership,
} from '../src/lib/ablation'
import { CHECKS } from '../src/verify/checks'
import { CHECK_PHRASES } from '../src/verify/list'

const dir = resolve(__dirname, '../public/data')
const have = existsSync(resolve(dir, 'ablation.json'))
const read = <T>(p: string): T => JSON.parse(readFileSync(resolve(dir, p), 'utf8')) as T
const src = (p: string) => readFileSync(resolve(__dirname, '../src', p), 'utf8')

describe.skipIf(!have)('section 07, what it needs, against the real export', () => {
  const ab = have ? read<Ablation>('ablation.json') : ({} as Ablation)
  const rp = have ? read<Replica>('replica.json') : ({} as Replica)
  const series = (c: string) => read<IndexSeries>(`series/${c}.json`)

  it('the grid is supply by rebalancing, in that reading order, and is not sorted by either figure', () => {
    expect(CELLS.map((c) => `${c.id} ${c.supply} ${c.rebalancing}`)).toEqual([
      'baseline live monthly',
      'no_rebalancing live none',
      'freeze_supply frozen monthly',
      'buy_and_hold frozen none',
    ])
    for (const code of ['cmc100', 'cmc20']) {
      const ps = panels(ab, rp, series(code))
      expect(ps.map((p) => p.id)).toEqual(CELLS.map((c) => c.id))
      for (const p of ps) {
        const s = statsOf(indexOf(ab, code), p.id)
        expect(p.stats).toEqual(s)
        // the plotted line is the series the figures above it were computed from
        expect(p.gap.reduce((t, g) => t + Math.abs(g), 0) / p.gap.length).toBeCloseTo(s.mean_abs_level_gap_pct, 6)
        expect(p.gap[p.gap.length - 1]).toBeCloseTo(s.final_level_error_pct, 6)
        expect(p.gap[0]).toBeCloseTo(0, 6)
      }
      // the baseline line comes from replica.json
      const shipped = rp.variants.find((v) => v.index_code === code && v.variant === 'pure')!
      ps[0].gap.forEach((g, i) => expect(g).toBeCloseTo(shipped.gap_pct[i], 6))
    }
  })

  it('one linear scale covers all four panels', () => {
    const ps = panels(ab, rp, series('cmc100'))
    const [lo, hi] = sharedDomain(ps)
    expect(lo).toBeCloseTo(Math.min(...ps.flatMap((p) => p.gap)), 9)
    expect(hi).toBeCloseTo(Math.max(...ps.flatMap((p) => p.gap)), 9)
    expect(lo).toBeCloseTo(-5.45, 2)
    expect(hi).toBeCloseTo(1.46, 2)
    const chart = src('charts/AblationCharts.tsx')
    expect(chart).toContain("type: 'linear', domain")
    expect(chart).not.toMatch(/'(log|symlog|sqrt|pow)'/)
    expect(chart.match(/Plot\.lineY/g)).toHaveLength(1) // one line per panel: never overlaid
    const view = src('views/Ablation.tsx')
    expect(view.match(/<PanelGap [^>]*domain=\{domain\}/g)).toHaveLength(1)
  })

  it('the headline figures: 31 of 34 and 25 of 34, to the precision the page prints', () => {
    for (const [code, farther, frozen, live] of [['cmc100', 31, '0.16', '0.01'], ['cmc20', 25, '0.11', '0.05']] as const) {
      const m = indexOf(ab, code).monthly
      expect([m.overall.frozen_farther_months, m.overall.months]).toEqual([farther, 34])
      expect(m.overall.median_frozen_miss_pct.toFixed(2)).toBe(frozen)
      expect(m.overall.median_live_miss_pct.toFixed(2)).toBe(live)
      expect(`${monthName(m.first_month)} to ${monthName(m.last_month)}`).toBe('January 2024 to October 2026')
    }
  })

  it('what the headline says about CMC20 stays true of the data: weaker, and nearly gone in the latest year', () => {
    const [big, small] = ['cmc100', 'cmc20'].map((c) => indexOf(ab, c).monthly.overall)
    expect(small.median_frozen_miss_pct).toBeGreaterThan(small.median_live_miss_pct) // same direction
    expect(small.frozen_farther_months).toBeLessThan(big.frozen_farther_months)
    expect(small.median_frozen_miss_pct / small.median_live_miss_pct).toBeLessThan(big.median_frozen_miss_pct / big.median_live_miss_pct)
    const late = latestYear(indexOf(ab, 'cmc20'))
    expect(late.period).toBe('2026')
    expect(late.median_frozen_miss_pct / late.median_live_miss_pct).toBeLessThan(1.25) // 0.109 against 0.097
    // the page's by-year columns are the misses against published, not the move against the live replica
    expect(indexOf(ab, 'cmc100').monthly.by_year.map((q) => q.median_frozen_miss_pct.toFixed(2))).toEqual(['0.19', '0.18', '0.11'])
    expect(src('views/Ablation.tsx')).not.toContain('frozen_minus_live')
  })

  it('the interaction sentence: closer on level gap, worse on daily error, over this period', () => {
    const it100 = interaction(indexOf(ab, 'cmc100'))
    expect([it100.gapWord, it100.dailyWord]).toEqual(['closer than', 'worse than'])
    expect([gapText(it100.both.mean_abs_level_gap_pct), gapText(it100.alone.mean_abs_level_gap_pct)]).toEqual(['1.61%', '3.08%'])
    expect([dailyText(it100.both.mean_abs_daily_error_pp), dailyText(it100.alone.mean_abs_daily_error_pp)]).toEqual(['0.056 pp', '0.027 pp'])
    const it20 = interaction(indexOf(ab, 'cmc20'))
    expect([it20.gapWord, it20.dailyWord]).toEqual(['closer than', 'worse than'])
  })

  it('supply against membership: the two measures disagree', () => {
    const sm = supplyAgainstMembership(indexOf(ab, 'cmc100'))
    expect([sm.gapWord, sm.dailyWord]).toEqual(['worse than', 'better than'])
    expect([gapText(sm.frozen.mean_abs_level_gap_pct), gapText(sm.held.mean_abs_level_gap_pct)]).toEqual(['3.08%', '0.57%'])
    // 0.0364705 rounds to 0.036
    expect([dailyText(sm.frozen.mean_abs_daily_error_pp), dailyText(sm.held.mean_abs_daily_error_pp)]).toEqual(['0.027 pp', '0.036 pp'])
  })

  it('the words follow the numbers: swap the figures and the sentence turns over', () => {
    const edited = structuredClone(ab)
    const ix = indexOf(edited, 'cmc100')
    runOf(ix, 'buy_and_hold').stats.mean_abs_level_gap_pct = 9
    expect(interaction(ix).gapWord).toBe('further off than')
    runOf(ix, 'no_rebalancing').stats.mean_abs_daily_error_pp = 0.001
    expect(supplyAgainstMembership(ix).dailyWord).toBe('worse than')
  })

  it('ended series and the substitute are read from the export', () => {
    const e = endedSeries(ab, indexOf(ab, 'cmc100'))
    expect(e.names).toEqual(['FTM', 'MATIC'])
    expect([e.change, e.figures]).toEqual(['by about 0.01 point', '1.61% to 1.62%'])
    expect(e.diff).toBeLessThan(0.02)
    const small = endedSeries(ab, indexOf(ab, 'cmc20'))
    expect(small.names).toEqual(['MATIC'])
    expect([small.change, small.figures]).toEqual(['by less than 0.001 point', '1.268% either way'])
    expect(baseSubstitutes(ab, indexOf(ab, 'cmc100'))).toEqual({ unpriceable: ['1000SATS'], substitutes: ['RON'] })
    expect(baseSubstitutes(ab, indexOf(ab, 'cmc20')).substitutes).toEqual([])
  })

  it('footnotes: basket counts and the mixed pairing result', () => {
    const r = rankingNote(ab)
    expect(r.rows.map((x) => [x.code, x.differing, x.rebalances])).toEqual([['cmc100', 3, 35], ['cmc20', 1, 35]])
    expect(r.mostNames).toBe(1)
    expect([r.from.toFixed(3), r.to.toFixed(3)]).toEqual(['0.048', '0.049'])
    const p = pairingNote(ab, rp)
    expect([p.gapWord, p.dailyWord, p.observedWord]).toEqual(['worse', 'better', 'improves'])
    expect([p.later.mean_abs_level_gap_pct.toFixed(3), p.base.mean_abs_level_gap_pct.toFixed(3)]).toEqual(['0.147', '0.048'])
    expect([p.observedFrom.toFixed(3), p.observedTo.toFixed(3)]).toEqual(['0.179', '0.020'])
    // the k=+1 reference is replica.json's comparison, not a second computation
    const cmp = rp.comparison.find((c) => c.index_code === 'cmc100' && c.variant === 'pure')!
    expect(referenceOf(indexOf(ab, 'cmc100'), 'pairing_k1').stats.mean_abs_level_gap_pct).toBeCloseTo(cmp.stats.mean_abs_level_gap_pct, 9)
  })

  it('the page types in none of the figures the export carries', () => {
    const view = src('views/Ablation.tsx')
    // the one typed figure is the stablecoin share, which no export file holds; the page says it is unchecked
    expect(view.match(/\d+\.\d+/g)?.filter((n) => n !== '8.6' && n !== '0.001') ?? []).toEqual([])
    expect(view).not.toMatch(/\b(31|25) of 34\b/)
    expect(view).toContain('is not in this export, so no check recomputes it')
    expect(view.toLowerCase()).not.toContain('usually')
  })

  it('the stated limit, the pairing link target and the nav entry are there', () => {
    expect(src('views/Ablation.tsx')).toContain('They cannot prove those levels came from the stated ablation')
    expect(src('views/Ablation.tsx')).toContain('href="#pairing"')
    expect(src('views/Replica.tsx')).toContain('id="pairing"')
    const app = src('App.tsx')
    expect(app.indexOf("id: 'needs'")).toBeGreaterThan(app.indexOf("id: 'replica'"))
  })

  it('section 05 names exactly the checks the button runs, and states the real download size', () => {
    expect(CHECK_PHRASES.map((c) => c.id)).toEqual(['files', ...CHECKS.map((c) => c.id)])
    const manifest = read<Manifest>('manifest.json')
    const total = Object.values(manifest.files).reduce((s, f) => s + f!.bytes, 0)
    // not a fixed figure: unseen.json grows as results are recorded, and the page works the size out itself
    expect(total).toBeGreaterThan(17e6)
    expect(total).toBeLessThan(21e6)
    const view = src('views/Verify.tsx')
    expect(view).toContain('{CHECK_PHRASES.length} checks')
    expect(view).toContain('{megabytes} MB')
    expect(view).not.toMatch(/\d+ MB/)
  })
})
