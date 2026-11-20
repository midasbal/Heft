// Period attribution on the REAL export: linked contributions add up to the published period
// return exactly, the numbers trace to the attribution file, and the two supply definitions are both
// reproduced. No mocks.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Headlines, IndexAttribution, IndexSeries } from '../src/generated/heft-export'
import { dayModel } from '../src/lib/day'
import { carinoFactor, counterfactual, datesBetween, periodModel, trail } from '../src/lib/period'

const dir = resolve(__dirname, '../public/data')
const have = existsSync(resolve(dir, 'headlines.json'))
const read = <T>(p: string): T => JSON.parse(readFileSync(resolve(dir, p), 'utf8')) as T

describe.skipIf(!have)('period attribution against the real export', () => {
  const headlines = have ? read<Headlines>('headlines.json') : ({} as Headlines)
  const load = (code: string) => ({
    attr: read<IndexAttribution>(`attribution/${code}.json`),
    series: read<IndexSeries>(`series/${code}.json`),
  })
  const RANGES: [string, string][] = [
    ['2024-05-30', '2024-05-30'],
    ['2024-03-14', '2024-03-22'],
    ['2025-06-02', '2025-08-29'],
    ['2024-01-02', '2026-11-19'],
  ]

  it('names + pooled tail + open residual add up to the published period return, exactly', () => {
    for (const code of ['cmc100', 'cmc20']) {
      const { attr, series } = load(code)
      const all = Object.keys(attr.days).sort()
      for (const [from, to] of RANGES) {
        const m = periodModel(attr, datesBetween(all, from, to))!
        expect(m.sumContribution + m.residual, `${code} ${from}`).toBeCloseTo(m.periodReturn, 12)
        // and that return is the published level ratio over the same span
        const i0 = series.dates.indexOf(from) - 1
        const i1 = series.dates.indexOf(to)
        const pub = series.published_value as number[]
        expect(m.periodReturn).toBeCloseTo(pub[i1] / pub[i0] - 1, 8)
        // price + supply + residual is the same total (to the export's rounding)
        expect(m.priceTotal + m.supplyTotal + m.residual).toBeCloseTo(m.periodReturn, 8)
      }
    }
  })

  it('a single day is the day view itself', () => {
    const { attr } = load('cmc100')
    const day = dayModel(attr, '2024-05-30')!
    const m = periodModel(attr, ['2024-05-30'])!
    for (const r of day.rows) {
      const p = m.rows.find((x) => x.assetId === r.assetId)!
      expect(p.contribution).toBeCloseTo(r.contribution, 12)
      expect(p.relative).toBeCloseTo(r.relative, 12)
      expect(p.supply).toBeCloseTo(r.supply ?? 0, 12)
    }
    expect(m.periodReturn).toBeCloseTo(day.publishedReturn!, 12)
  })

  it("each name's figure traces to the attribution file: its linked days sum to the row", () => {
    const { attr } = load('cmc100')
    const all = Object.keys(attr.days).sort()
    const dates = datesBetween(all, '2025-06-02', '2025-08-29')
    const m = periodModel(attr, dates)!
    for (const r of m.rows.slice(0, 30)) {
      const steps = trail(attr, dates, r.assetId)
      expect(steps.length).toBe(m.daysNamed.get(r.assetId))
      expect(steps.reduce((s, t) => s + t.linked, 0)).toBeCloseTo(r.contribution, 12)
      for (const t of steps) {
        const d = attr.days[t.date]
        const i = d.asset_id.indexOf(r.assetId)
        expect(t.contribution).toBe(d.contribution[i]) // the day's own exported number
        expect(t.weight).toBe(d.weight[i])
      }
    }
  })

  it('both supply definitions are reproduced, and the section-01 one equals headlines.json for every window', () => {
    for (const code of ['cmc100', 'cmc20']) {
      const { attr, series } = load(code)
      const all = Object.keys(attr.days).sort()
      for (const dec of headlines.decompositions.filter((d) => d.index_code === code)) {
        const from = all.find((d) => d > dec.start_date)!
        const cf = counterfactual(series, from, dec.end_date)!
        expect(cf.published).toBeCloseTo(dec.published_return_pct, 4)
        expect(cf.price).toBeCloseTo(dec.price_only_return_pct, 4)
        expect(cf.supply).toBeCloseTo(dec.supply_points, 4)
        expect(cf.residual).toBeCloseTo(dec.residual_points, 4)
        const m = periodModel(attr, datesBetween(all, from, dec.end_date))!
        expect(100 * m.periodReturn).toBeCloseTo(dec.published_return_pct, 4) // same total
      }
    }
    // the pair a reader can hit: 6.31 linked against 6.79 held-basket, CMC100, full history
    const { attr, series } = load('cmc100')
    const all = Object.keys(attr.days).sort()
    const m = periodModel(attr, all)!
    const cf = counterfactual(series, all[0], all[all.length - 1])!
    expect(100 * m.supplyTotal).toBeCloseTo(6.31, 2)
    expect(cf.supply).toBeCloseTo(6.79, 2)
    expect(100 * m.priceTotal).toBeCloseTo(16.71, 2)
    expect(cf.price).toBeCloseTo(16.21, 2)
  })

  it('the linking factor has the right limit', () => {
    expect(carinoFactor(0)).toBe(1)
    expect(carinoFactor(1e-14)).toBe(1)
    expect(carinoFactor(0.5)).toBeCloseTo(Math.log(1.5) / 0.5, 12)
    expect(carinoFactor(-0.3)).toBeCloseTo(Math.log(0.7) / -0.3, 12)
  })
})
