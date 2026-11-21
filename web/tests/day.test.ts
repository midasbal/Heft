// Section 02 logic on the REAL export (public/data): no mocks, no synthetic data.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { IndexAttribution, IndexSeries, Provenance } from '../src/generated/heft-export'
import { dayModel, dispersion, movers, toBp, topDays } from '../src/lib/day'
import {
  daySources,
  indexResponseFor,
  previousDate,
  priceResponseFor,
} from '../src/lib/provenance'

const dir = resolve(__dirname, '../public/data')
const have = existsSync(resolve(dir, 'attribution/cmc100.json'))
const read = <T>(p: string): T => JSON.parse(readFileSync(resolve(dir, p), 'utf8')) as T
const CODES = ['cmc100', 'cmc20'] as const

describe.skipIf(!have)('day view against the real export', () => {
  const attr = Object.fromEntries(CODES.map((c) => [c, read<IndexAttribution>(`attribution/${c}.json`)]))
  const prov = have ? read<Provenance>('provenance.json') : ({} as Provenance)
  const series = Object.fromEntries(CODES.map((c) => [c, read<IndexSeries>(`series/${c}.json`)]))

  it("the model's per-day numbers are exactly the attribution export's", () => {
    for (const code of CODES) {
      const a = attr[code]
      for (const date of Object.keys(a.days)) {
        const raw = a.days[date]
        const m = dayModel(a, date)!
        expect(m.rows).toHaveLength(raw.asset_id.length)
        m.rows.forEach((r, i) => {
          expect(r.assetId).toBe(raw.asset_id[i])
          expect(r.weight).toBe(raw.weight[i])
          expect(r.contribution).toBe(raw.contribution[i])
          expect(r.relative).toBe(raw.relative[i])
          expect(r.priceReturn).toBe(raw.price_return[i])
          expect(r.supplyChange).toBe(raw.supply_change[i])
        })
        expect(m.tail).toBe(raw.tail)
        expect(m.unpriced).toBe(raw.unpriced)
        expect(m.publishedReturn).toBe(raw.published_return)
      }
    }
  })

  it('relative contributions sum to about zero, and exactly to r x (1 - sum of weights)', () => {
    for (const code of CODES) {
      const a = attr[code]
      for (const date of Object.keys(a.days)) {
        const m = dayModel(a, date)!
        const used = m.rows.reduce((s, r) => s + r.weight, 0) + m.tail.weight
        const rec = m.reconstructedReturn!
        // identity: sum w_i (g_i - r) = r x (1 - sum w_i) up to float rounding of the export
        expect(m.sumRelative).toBeCloseTo(rec * (1 - used / 100), 9)
        // and it is small: published weights sum to 100% within about 0.15 points
        expect(Math.abs(m.sumRelative)).toBeLessThanOrEqual(Math.abs(rec) * 0.002 + 1e-9)
      }
    }
  })

  it('raw contributions sum to the rebuilt return; price and supply parts add up', () => {
    for (const code of CODES) {
      const a = attr[code]
      for (const date of Object.keys(a.days)) {
        const m = dayModel(a, date)!
        expect(m.sumContribution).toBeCloseTo(m.reconstructedReturn!, 9)
        expect(m.priceTotal + m.supplyTotal).toBeCloseTo(m.sumContribution, 9)
        for (const r of m.rows) {
          if (r.price != null && r.supply != null) expect(r.price + r.supply).toBeCloseTo(r.relative, 12)
        }
      }
    }
  })

  it('lists unpriced constituents instead of giving them a number', () => {
    const a = attr.cmc100
    const m = dayModel(a, '2024-03-20')!
    expect(m.unpriced.map((u) => u.asset_id)).toEqual([28683])
    expect(m.rows.some((r) => r.assetId === 28683)).toBe(false)
    expect(dayModel(a, '2026-11-19')!.unpriced).toEqual([])
  })

  it('ranks by relative contribution so it is not just Bitcoin', () => {
    const a = attr.cmc100
    const days = dispersion(a)
    const leads = new Set(topDays(days, 30).map((d) => d.lead))
    expect(leads.size).toBeGreaterThan(1)
    const m = dayModel(a, '2024-05-30')!
    const { up, down } = movers(m.rows, 9)
    expect(down.at(-1)!.symbol).toBe('GRAM') // the supply cut is the biggest drag
    expect(up[0].relative).toBeGreaterThan(up.at(-1)!.relative)
    expect(toBp(down.at(-1)!.supply!)).toBeLessThan(-25) // and it is almost all supply
  })

  it('every provenance reference shown resolves to an entry in provenance.json', () => {
    for (const code of CODES) {
      const dates = series[code].dates
      for (const date of Object.keys(attr[code].days)) {
        const ids = prov.dates[code][date]
        expect(ids, `${code} ${date}`).toBeDefined()
        const src = daySources(prov, code, date)!
        expect(src.index).toHaveLength(ids[0].length)
        expect(src.prices).toHaveLength(ids[1].length)
        for (const r of [...src.index, ...src.prices]) {
          expect(prov.responses[String(r.id)]).toBe(r.ref)
          expect(r.ref.params_hash).toMatch(/^[0-9a-f]{64}$/)
          expect(r.ref.sha256).toMatch(/^[0-9a-f]{64}$/)
          expect(r.ref.http_status).toBe(200)
        }
        // the weight source and every shown constituent's two quotes resolve to a covering response
        const prev = previousDate(dates, date)!
        expect(indexResponseFor(src, prev), `index ${code} ${prev}`).not.toBeNull()
        for (const id of attr[code].days[date].asset_id.slice(0, 8)) {
          expect(priceResponseFor(src, id, prev), `${code} ${id} ${prev}`).not.toBeNull()
          expect(priceResponseFor(src, id, date), `${code} ${id} ${date}`).not.toBeNull()
        }
      }
    }
  })

  it('every listing and response reference is internally consistent', () => {
    for (const ref of Object.values(prov.responses)) {
      expect(JSON.parse(ref.params_json)).toBeTypeOf('object')
    }
    expect(Object.keys(prov.listings)).toHaveLength(70) // the listings dated R-1 and R
    expect(Object.keys(prov.listing_for_rebalance)).toHaveLength(35) // one per rebalance
  })
})
