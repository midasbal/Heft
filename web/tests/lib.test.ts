// Pure-logic tests on the REAL export (copied to public/data by `npm run copy-data`).
// No mocks: skipped with a clear message if the export has not been copied.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Headlines, IndexSeries, SupplyEvents } from '../src/generated/heft-export'
import { RECURRING_MIN_EVENTS, splitEvents } from '../src/lib/events'
import { dateLong, dateShort, pct, plain, points, signed } from '../src/lib/format'
import { headlineFor } from '../src/lib/headline'
import { LAYERS, methodOf, nearestIndex, toTime } from '../src/lib/series'

const dir = resolve(__dirname, '../public/data')
const have = existsSync(resolve(dir, 'manifest.json'))
const read = <T>(p: string): T => JSON.parse(readFileSync(resolve(dir, p), 'utf8')) as T

describe('format', () => {
  it('uses a real minus sign and explicit plus', () => {
    expect(pct(22.97)).toBe('+22.97%')
    expect(pct(-34.86)).toBe('−34.86%')
    expect(points(-0.04)).toBe('−0.04')
    expect(plain(0.9999, 4)).toBe('0.9999')
  })
  it('never shows a negative zero', () => {
    expect(signed(-0.001, 2)).toBe('0.00')
    expect(pct(-0.0001, 2)).toBe('0.00%')
  })
  it('formats dates', () => {
    expect(dateShort('2024-05-30')).toBe('30 May 2024')
    expect(dateLong('2024-01-01')).toBe('1 January 2024')
  })
})

describe('nearestIndex', () => {
  const times = ['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-10'].map(toTime)
  it('finds the closest date', () => {
    expect(nearestIndex(times, toTime('2024-01-02') + 3_600_000)).toBe(1)
    expect(nearestIndex(times, toTime('2024-01-08'))).toBe(3)
    expect(nearestIndex(times, toTime('2023-12-01'))).toBe(0)
    expect(nearestIndex(times, toTime('2030-01-01'))).toBe(3)
  })
})

describe.skipIf(!have)('against the real export', () => {
  const headlines = have ? read<Headlines>('headlines.json') : ({} as Headlines)
  const events = have ? read<SupplyEvents>('supply_events.json') : ({} as SupplyEvents)

  it('headline decomposition closes: published = price + supply + residual', () => {
    for (const code of ['cmc100', 'cmc20']) {
      const h = headlineFor(headlines, code)
      for (const d of [h.full, h.last12]) {
        expect(d.price_only_return_pct + d.supply_points + d.residual_points).toBeCloseTo(
          d.published_return_pct,
          9,
        )
      }
    }
  })

  it('treats one asset as a recurring story and keeps it out of the notable markers', () => {
    const { notable, recurring } = splitEvents(events.events, 'cmc100')
    expect(recurring).toHaveLength(1)
    expect(recurring[0].symbol).toBe('DOGE')
    expect(recurring[0].count).toBeGreaterThanOrEqual(RECURRING_MIN_EVENTS)
    expect(notable.every((e) => e.symbol !== 'DOGE')).toBe(true)
    expect(notable.length).toBeGreaterThanOrEqual(15)
    expect(notable.length).toBeLessThanOrEqual(25)
    expect(notable.length + recurring[0].count).toBe(
      events.events.filter((e) => e.index_code === 'cmc100').length,
    )
  })

  it('keeps the GRAM case and the ETH pairs among the notable events', () => {
    const { notable } = splitEvents(events.events, 'cmc100')
    expect(notable.some((e) => e.symbol === 'GRAM' && e.as_of_date === '2024-05-30')).toBe(true)
    expect(notable.filter((e) => e.symbol === 'ETH').length).toBeGreaterThanOrEqual(4)
  })

  it('series arrays line up and the supply layer ends on the published value', () => {
    for (const code of ['cmc100', 'cmc20']) {
      const s = read<IndexSeries>(`series/${code}.json`)
      const n = s.dates.length
      expect(s.published_value).toHaveLength(n)
      for (const l of LAYERS) {
        const m = methodOf(s, l.id)
        expect(m.level).toHaveLength(n)
        expect(m.cumulative_level_residual).toHaveLength(n)
      }
      const h = headlineFor(headlines, code)
      const last = methodOf(s, 'supply').cumulative_level_residual.at(-1)! * 100
      expect(last).toBeCloseTo(h.rec.final_level_error_pct, 6)
      const price = methodOf(s, 'price').cumulative_level_residual.at(-1)! * 100
      expect(price).toBeCloseTo(h.rec.price_only_final_level_error_pct, 6)
    }
  })
})

describe('vendored contract types', () => {
  it('match their sha256 sidecar', async () => {
    const { createHash } = await import('node:crypto')
    const gen = resolve(__dirname, '../src/generated')
    const actual = createHash('sha256').update(readFileSync(resolve(gen, 'heft-export.d.ts'))).digest('hex')
    const declared = readFileSync(resolve(gen, 'heft-export.d.ts.sha256'), 'utf8').trim().split(/\s+/)[0]
    expect(actual).toBe(declared)
  })
})
