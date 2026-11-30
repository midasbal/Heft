// The selection boundaries: what the page shows, and what stops the result being rewritten. Every tampered
// export is built at test time from the real committed one: a deliberate edit to a copy in memory, with the
// manifest re-sealed so that the file hashes cannot be what catches it. The same edits are made in
// tests/test_boundaries.py for `heft verify` (the first one there also rebuilds the whole summary).
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Boundaries, Conformance } from '../src/generated/heft-export'
import { EARLIER_CLAIM, REASON_TEXT, boundarySet, observedText, outsideGroups } from '../src/lib/boundaries'
import { CHECKS, FILE_PLACES, type CheckResult, type Sha, runAllChecks } from '../src/verify/checks'

const dir = resolve(__dirname, '../public/data')
const have = existsSync(resolve(dir, 'boundaries.json'))
const sha: Sha = async (d) => {
  const buf = await crypto.subtle.digest('SHA-256', typeof d === 'string' ? new TextEncoder().encode(d) : (d as BufferSource))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
const raw = (name: string) => new Uint8Array(readFileSync(resolve(dir, name)))
const read = <T>(name: string): T => JSON.parse(new TextDecoder().decode(raw(name))) as T

type Doc = any // eslint-disable-line @typescript-eslint/no-explicit-any
type Edit = (doc: Doc) => void

async function tampered(edit: Edit): Promise<Record<string, CheckResult>> {
  const bytes = Object.fromEntries(['manifest.json', ...Object.keys(FILE_PLACES)].map((n) => [n, raw(n)]))
  const doc = read<Doc>('boundaries.json')
  edit(doc)
  bytes['boundaries.json'] = new TextEncoder().encode(JSON.stringify(doc))
  const manifest = read<Doc>('manifest.json')
  manifest.files['boundaries.json'] = { sha256: await sha(bytes['boundaries.json']!), bytes: bytes['boundaries.json']!.length }
  bytes['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest))
  const results = await runAllChecks(bytes, sha)
  expect(results.map((r) => r.id)).toEqual(['files', ...CHECKS.map((c) => c.id)])
  expect(results.find((r) => r.id === 'files')!.status).toBe('pass') // re-sealed: not what catches it
  return Object.fromEntries(results.map((r) => [r.id, r]))
}

const of = (doc: Doc, code: string, rule = 'replica', variant = 'pure') => doc.sets.find((s: Doc) => s.index_code === code && s.rule === rule && s.variant === variant)

const TAMPERS: [string, Edit, string][] = [
  ['every outside miss dropped', (d) => (of(d, 'cmc100').misses = of(d, 'cmc100').misses.filter((m: Doc) => m.inside)), "miss counts differ from replica.json's overlap"],
  ['a verdict', (d) => (of(d, 'cmc100').summary.verdict = 'supported'), 'the verdict is supported'],
  ['a wider band', (d) => (of(d, 'cmc20').summary.bands[0].band = 12), 'shares within the bands'],
  ['the histogram', (d) => (of(d, 'cmc100').summary.histogram[0].count = 46), 'distance histogram'],
  [
    'a miss pulled inside',
    (d) => Object.assign(of(d, 'cmc100').misses.find((m: Doc) => !m.inside), { distance: 1, inside: true }),
    'the distance or the inside flag does not recompute',
  ],
  ['a reason', (d) => (of(d, 'cmc20').misses.find((m: Doc) => m.reason === 'unexplained').reason = 'no_market_cap'), 'does not follow from the files'],
  [
    'LEO relabelled as unexplained',
    (d) => (of(d, 'cmc20').misses.find((m: Doc) => m.symbol === 'LEO' && m.reason === 'observed_exclusion').reason = 'unexplained'),
    'reason unexplained does not follow',
  ],
  [
    'ETC given the observed-exclusion label',
    (d) => (of(d, 'cmc20').misses.find((m: Doc) => m.symbol === 'ETC' && m.reason === 'unexplained').reason = 'observed_exclusion'),
    'reason observed_exclusion does not follow',
  ],
  ['a cutoff', (d) => (of(d, 'cmc20').dates[4].cutoff_position += 3), 'the cutoff, eligible or published count does not hold'],
  [
    'a listing market cap, ratio kept consistent',
    (d) => {
      const m = of(d, 'cmc100').misses.find((x: Doc) => !x.inside && x.listing_rank <= 100)
      m.market_cap *= 0.8
      m.cap_ratio *= 0.8
    },
    'market cap differs from alignment.json',
  ],
  [
    'a day-later flag',
    (d) => {
      const m = of(d, 'cmc100', 'audit').misses[0]
      m.also_a_miss_a_day_later = !m.also_a_miss_a_day_later
    },
    'day-later flag differs',
  ],
  ['a miss the matrix lists', (d) => of(d, 'cmc100', 'audit').misses.pop(), "misses differ from conformance.json's lists"],
  ['a whole set', (d) => d.sets.splice(1, 1), 'boundary sets'],
]

describe.skipIf(!have)('selection boundaries on the real export', () => {
  it.each(TAMPERS)('rejects a rewritten result: %s', async (_name, edit, said) => {
    const r = (await tampered(edit))['conformance']!
    expect(r.status).toBe('fail')
    expect(r.problems.join(' | ')).toContain(said)
  }, 60_000)

  it("shows the measured wording in place of the matrix row's earlier sentence, from the same file", () => {
    const c = read<Conformance>('conformance.json')
    const b = read<Boundaries>('boundaries.json')
    const row = c.rows.find((r) => r.id === 'selection_cmc100')!
    expect(row.observed.endsWith(EARLIER_CLAIM)).toBe(true) // the exported file is unchanged
    expect(observedText(row, b)).toBe('exactly 100 on 18 of 35 dates, never fewer than 98 (2024-03-01); most misses of this row’s rule are near the cutoff, not all: 34 of 38 are within 10 places of it (the replica measured below uses a different rule and has its own count, 37 of 46)')
    for (const other of c.rows.filter((r) => r.id !== 'selection_cmc100')) expect(observedText(other, b)).toBe(other.observed)
  })

  it('keeps "unexplained" for the names with no known pattern, and says what the other label does not show', () => {
    const b = read<Boundaries>('boundaries.json')
    const named = (code: string, reason: string) => outsideGroups(boundarySet(b, code)).filter((g) => g.reasons.join() === reason).map((g) => g.symbol).sort()
    expect(named('cmc20', 'observed_exclusion')).toEqual(['LEO', 'XMR'])
    expect(named('cmc20', 'unexplained')).toEqual(['ETC', 'HBAR'])
    expect(named('cmc100', 'unexplained')).toEqual(['BOME', 'BTT', 'FLOKI', 'WTHETA'])
    expect(REASON_TEXT.observed_exclusion).toContain('section 06')
    expect(REASON_TEXT.observed_exclusion).toContain('does not state why')
  })

  it('lists every miss outside the band, grouped by name', () => {
    const b = read<Boundaries>('boundaries.json')
    for (const [code, outside] of [['cmc100', 9], ['cmc20', 41]] as const) {
      expect(outsideGroups(boundarySet(b, code)).reduce((n, g) => n + g.misses.length, 0)).toBe(outside)
    }
  })
})
