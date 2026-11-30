// The rounding limits: what the page says, and what stops the result being rewritten. Every tampered export is
// built at test time from the real committed one: a deliberate edit to a copy in memory, with the manifest
// re-sealed so that the file hashes cannot be what catches it. The same edits are made in
// tests/test_rounding.py for `heft verify`.
//
// Not stopped, and stated in the README and on the page: the two sums for the names the export pools can only
// be constrained, so inflating them (with everything derived from them recalculated) passes.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Rounding } from '../src/generated/heft-export'
import { dayBound, dayRoundingText, generousText, launchText, measuresFor, pooledPart, ratioText, restsOnMedian, robustText, roundingFor, verdictLabels } from '../src/lib/rounding'
import { CHECKS, FILE_PLACES, type CheckResult, type Sha, runAllChecks } from '../src/verify/checks'

const dir = resolve(__dirname, '../public/data')
const have = existsSync(resolve(dir, 'rounding.json'))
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
  const doc = read<Doc>('rounding.json')
  edit(doc)
  bytes['rounding.json'] = new TextEncoder().encode(JSON.stringify(doc))
  const manifest = read<Doc>('manifest.json')
  manifest.files['rounding.json'] = { sha256: await sha(bytes['rounding.json']!), bytes: bytes['rounding.json']!.length }
  bytes['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest))
  const results = await runAllChecks(bytes, sha)
  expect(results.map((r) => r.id)).toEqual(['files', ...CHECKS.map((c) => c.id)])
  expect(results.find((r) => r.id === 'files')!.status).toBe('pass') // re-sealed: not what catches it
  return Object.fromEntries(results.map((r) => [r.id, r]))
}

const of = (doc: Doc, code: string) => doc.indices.find((i: Doc) => i.index_code === code)
const setMeasure = (code: string, key: string, value: unknown): Edit => (d) => (of(d, code).measures[0][key] = value)

const TAMPERS: [string, Edit, string][] = [
  ['a verdict', setMeasure('cmc20', 'verdict', 'explains'), 'verdict does not recompute'],
  ['a share', setMeasure('cmc100', 'share', 0.9), 'share does not recompute'],
  ['a count within the bound', setMeasure('cmc20', 'within', 1050), 'within does not recompute'],
  ['the guaranteed unexplained part', setMeasure('cmc100', 'guaranteed_unexplained', 0.01), 'guaranteed_unexplained does not recompute'],
  ["a day's bound widened", (d) => (of(d, 'cmc20').bound_bp[600] *= 3), 'the worst-case bound does not recompute'],
  ["a day's typical spread", (d) => (of(d, 'cmc100').typical_bp[10] = 9), 'the typical spread does not recompute'],
  ['an outside day dropped', (d) => of(d, 'cmc20').outside.pop(), 'the days outside the bound do not recompute'],
  ['a pooled sum too small', (d) => Object.assign(of(d, 'cmc100'), { tail_sum_abs_growth: of(d, 'cmc100').tail_sum_abs_growth.map((v: number, i: number) => (i === 300 ? 1e-9 : v)), tail_sum_sq_growth: of(d, 'cmc100').tail_sum_sq_growth.map((v: number, i: number) => (i === 300 ? 1e-19 : v)) }), "the pooled names' sums cannot be right"],
  ['pooled squares too large', (d) => (of(d, 'cmc100').tail_sum_sq_growth[300] = 2 * of(d, 'cmc100').tail_sum_abs_growth[300] ** 2), "the pooled names' sums cannot be right"],
  ['a sum where nothing is pooled', (d) => (of(d, 'cmc20').tail_sum_abs_growth[600] = 5), "the pooled names' sums cannot be right"],
  ['the half unit', (d) => (d.half_unit_level = 0.5), "the half units are not the verifier's"],
  ['the precision count', (d) => (d.precision.weight_values = 1), 'the published precision does not hold'],
  ['the launch date', (d) => (of(d, 'cmc20').launch_date = '2024-01-02'), "the launch date is not the verifier's"],
  ['a set of days dropped', (d) => of(d, 'cmc100').measures.splice(2, 1), 'the sets of days measured'],
  ['the computed-weights verdict', (d) => (of(d, 'cmc100').exact_weights.verdict = 'explains'), 'computed weights'],
]

describe.skipIf(!have)('rounding limits on the real export', () => {
  it.each(TAMPERS)('rejects a rewritten result: %s', async (_name, edit, said) => {
    const r = (await tampered(edit))['budget']!
    expect(r.status).toBe('fail')
    expect(r.problems.join(' | ')).toContain(said)
  }, 60_000)

  it('says which verdict is close to the line, and how much of the bound the pooled names carry', () => {
    const r = read<Rounding>('rounding.json')
    expect(restsOnMedian(measuresFor(roundingFor(r, 'cmc100')))).toBe(true)
    expect(restsOnMedian(measuresFor(roundingFor(r, 'cmc20')))).toBe(false)
    expect(pooledPart(r, roundingFor(r, 'cmc100'))).toBeGreaterThan(0.3)
    expect(pooledPart(r, roundingFor(r, 'cmc100'))).toBeLessThan(0.36)
  })

  it('leads with what cannot be rounding and the RMS ratios, then gives the verdicts as labels', () => {
    const r = read<Rounding>('rounding.json')
    expect(robustText(r)).toBe('Even with every rounding error in the worst direction, at least 46.1% of CMC100’s and 80.8% of CMC20’s summed absolute daily residual cannot be rounding.')
    expect(ratioText(r)).toBe('The residual’s root mean square is 12.6 times that of typical rounding for CMC100 and 20.5 times for CMC20.')
    expect(verdictLabels(r)).toBe('CMC100: rounding partly explains it. CMC20: rounding does not explain it.')
    expect(generousText(r)).toBe('The rule was set in advance to favour rounding (S is the larger of two shares), so CMC100’s “partly” is a generous reading: by mean square its share is 0.6%.')
  })

  it('states the launch split with the figures, and what its words rest on still holds', () => {
    const r = read<Rounding>('rounding.json')
    expect(launchText(r)).toBe(
      'On S, rounding accounts for much of the residual before each index’s launch and very little after it: 0.59 then 0.07 for CMC100, 0.88 then 0.002 for CMC20. Both before-launch values are the median share, so they describe a typical day, not the total: by mean square the before-launch shares are 0.6% and 23.9%, and for CMC100 at least 47.2% of the summed residual cannot be rounding even before launch (45.9% after). This does not show why the two periods differ.',
    )
    for (const code of ['cmc100', 'cmc20']) {
      const before = measuresFor(roundingFor(r, code), 'back_filled')
      const after = measuresFor(roundingFor(r, code), 'live')
      expect(before.share).toBe(before.robust_share) // "both before-launch values are the median share"
      expect(before.share).toBeGreaterThan(0.5) // "much of"
      expect(after.share).toBeLessThan(0.1) // "very little"
    }
  })

  it('puts the pooled-sums sentence beside the lead, linked to the paragraph that explains it', () => {
    const view = readFileSync(resolve(__dirname, '../src/components/RoundingLimits.tsx'), 'utf8')
    expect(view).toContain('that only a rebuild from the archive confirms (<a href="#rounding-pooled">why</a>)')
    expect(view).toContain('id="rounding-pooled"')
    expect(view.indexOf('href="#rounding-pooled"')).toBeLessThan(view.indexOf('<table'.concat(' className="figures')))
  })

  it("words a single day by whether rounding could reach it, and never says rounding caused it", () => {
    const r = read<Rounding>('rounding.json')
    expect(dayBound(r, 'cmc100', '2024-05-30')!).toBeCloseTo(1.98, 2)
    expect(dayRoundingText(0.27, 1.98)).toBe('Rounding of the published levels and weights could by itself move that day’s figure by up to 2.0 bp, so this one is within its reach; that does not show rounding caused it.')
    expect(dayRoundingText(-57.04, 4.48)).toBe('Rounding of the published levels and weights could account for at most 4.5 bp of it, even with every error in the worst direction.')
    expect(dayBound(r, 'cmc100', '2024-01-01')).toBeNull() // the base day has no return
  })
})
