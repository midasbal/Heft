// The in-browser checks do not take their rules from the file they check, and one check's failure stops no
// other. Every tampered export is built at test time from the real committed one: a deliberate edit to a
// copy in memory, with the manifest re-sealed so that the file hashes cannot be what catches it. The same
// edits are made in tests/test_verifier_hardening.py for `heft verify`.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as constants from '../src/verify/constants'
import { CHECKS, FILE_PLACES, type CheckResult, type Sha, runAllChecks, runIsolated } from '../src/verify/checks'

const dir = resolve(__dirname, '../public/data')
const have = existsSync(resolve(dir, 'manifest.json'))
const sha: Sha = async (d) => {
  const buf = await crypto.subtle.digest('SHA-256', typeof d === 'string' ? new TextEncoder().encode(d) : (d as BufferSource))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
const raw = (name: string) => new Uint8Array(readFileSync(resolve(dir, name)))
const IDS = ['files', ...CHECKS.map((c) => c.id)]

type Doc = any // eslint-disable-line @typescript-eslint/no-explicit-any
type Edit = (doc: Doc) => void

async function tampered(file: string, edit: Edit): Promise<Record<string, CheckResult>> {
  const bytes = Object.fromEntries(['manifest.json', ...Object.keys(FILE_PLACES)].map((n) => [n, raw(n)]))
  const doc = JSON.parse(new TextDecoder().decode(bytes[file]))
  edit(doc)
  bytes[file] = new TextEncoder().encode(JSON.stringify(doc))
  const manifest = JSON.parse(new TextDecoder().decode(bytes['manifest.json']))
  manifest.files[file] = { sha256: await sha(bytes[file]!), bytes: bytes[file]!.length }
  bytes['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest))
  const results = await runAllChecks(bytes, sha)
  expect(results.map((r) => r.id)).toEqual(IDS) // every check reports, whatever happened
  expect(results.find((r) => r.id === 'files')!.status).toBe('pass') // re-sealed: not what catches it
  return Object.fromEntries(results.map((r) => [r.id, r]))
}
const said = (r: CheckResult) => r.problems.join(' | ')
const row = (doc: Doc, id: string) => doc.rows.find((r: Doc) => r.id === id)

const STORED_LIMITS: [string, string, Edit, string][] = [
  ['partial_at', 'conformance.json', (d) => (row(d, 'base_level').partial_at = 9), 'conformance'],
  ['higher_is_better', 'conformance.json', (d) => (row(d, 'base_level').higher_is_better = true), 'conformance'],
  ['an extra row', 'conformance.json', (d) => d.rows.push({ ...d.rows[0], id: 'invented' }), 'conformance'],
  ["a rule's stored numerator", 'conformance.json', (d) => (row(d, 'member_count').numerator = 1054), 'conformance'],
  ['a numerator where there is none', 'conformance.json', (d) => (row(d, 'base_level').numerator = 1), 'conformance'],
  ["the rule's basket size on a date", 'conformance.json', (d) => (d.selection[0].dates[2].n_rule = 99), 'conformance'],
  ["the comparison's exact-date count", 'conformance.json', (d) => (d.pairing_comparison.selection[0].exact_dates = 35), 'conformance'],
  ['a comparison recurring miss', 'conformance.json', (d) => (d.pairing_comparison.selection[1].recurring_misses[0].dates_missing = 1), 'conformance'],
  ['selection top_n', 'conformance.json', (d) => (d.selection[1].top_n = 19), 'conformance'],
  ['a dropped 5-minute window', 'conformance.json', (d) => d.intraday.windows.pop(), 'conformance'],
  ["a period's bound", 'conformance.json', (d) => (d.pairing_comparison.periods[0].first_date = '2023-01-01'), 'conformance'],
  ['event threshold, lowered', 'supply_events.json', (d) => (d.threshold_bp = 1), 'events'],
  ['weight threshold', 'attribution/cmc100.json', (d) => (d.weight_threshold_pct = 1), 'attribution'],
  ['histogram edges', 'replica.json', (d) => (d.variants[0].hist.edges_bp[1] = 1.5), 'replica'],
  ['published size', 'replica.json', (d) => (d.variants[0].windows[3].published_n = 999), 'replica'],
  ['launch date', 'budget.json', (d) => (d.regimes[0].launch_date = '2025-03-01'), 'budget'],
  ['a dropped profile day', 'budget.json', (d) => d.divisor.month_profile_bp.pop(), 'budget'],
  ['a dropped alignment offset', 'alignment.json', (d) => d.dates[5].stats.splice(1, 1), 'alignment'],
]

describe.skipIf(!have)('the in-browser checks hold the export to their own limits', () => {
  it('rejects a loosened pass mark with a matching verdict and counts', async () => {
    const got = await tampered('conformance.json', (d) => {
      const r = row(d, 'selection_cmc20')
      expect(r.result).toBe('partial')
      Object.assign(r, { pass_at: 0.9, result: 'pass' })
      d.pass_count += 1
      d.partial_count -= 1
    })
    expect(got.conformance!.status).toBe('fail')
    expect(said(got.conformance!)).toMatch(/stored grading limits differ/)
    expect(said(got.conformance!)).toMatch(/graded pass but the number grades partial/)
  }, 60_000)

  it('rejects a loosened tail size where it is stored and where it is used', async () => {
    const got = await tampered('attribution/cmc20.json', (d) => (d.days['2024-02-02'].tail.n += 1))
    expect(got.attribution!.status).toBe('fail')
    expect(said(got.attribution!)).toMatch(/the tail says/)
    expect(got.ablation!.status).toBe('fail')
    expect(said(got.ablation!)).toMatch(/tail size differs/)
  }, 60_000)

  it.each([['max_median_gap', 0.011], ['min_separation', 1]] as const)('rejects a loosened alignment limit: %s', async (field, value) => {
    const got = await tampered('alignment.json', (d) => (d[field] = value))
    expect(got.alignment!.status).toBe('fail')
    expect(said(got.alignment!)).toContain(`stored ${field}`)
  }, 60_000)

  it.each(STORED_LIMITS)('trusts no stored limit, boundary or sample: %s', async (_what, file, edit, check) => {
    expect((await tampered(file, edit))[check]!.status).toBe('fail')
  }, 60_000)

  it('fails a crashing check cleanly and still reports every other one', async () => {
    // this edit crashed the checks before, and the page stopped there
    const got = await tampered('ablation.json', (d) => (d.indices[0].index_code = 'cmc100x'))
    expect(got.ablation!.status).toBe('fail')
    expect(got.ablation!.summary).toMatch(/^check crashed: TypeError: /)
    for (const id of IDS.filter((x) => x !== 'ablation')) expect(got[id]!.status, id).toBe('pass')
  }, 60_000)

  it('fails the checks that need a missing file and runs the rest', async () => {
    const bytes = Object.fromEntries(['manifest.json', ...Object.keys(FILE_PLACES)].map((n) => [n, raw(n)]))
    delete bytes['budget.json']
    const results = await runAllChecks(bytes, sha)
    expect(results.map((r) => r.id)).toEqual(IDS)
    const by = Object.fromEntries(results.map((r) => [r.id, r]))
    expect(by.files!.status).toBe('fail')
    expect(by.budget!.summary).toMatch(/^check crashed: Error: data\/budget.json is missing/)
    expect(by.headlines!.status).toBe('pass')
  }, 60_000)
})

describe('a crash is a failure, never a pass or a skip', () => {
  it('turns anything thrown into a failed result with a short reason', async () => {
    for (const thrown of [new RangeError('deliberate\nand on two lines'), 'a bare string']) {
      const r = await runIsolated('x', 'X', () => {
        throw thrown
      })
      expect(r.status).toBe('fail')
      expect(r.summary).toMatch(/^check crashed: (RangeError: deliberate and on two lines|string: a bare string)$/)
    }
    expect((await runIsolated('x', 'X', async () => Promise.reject(new Error('late')))).status).toBe('fail')
  })
})

describe('the browser constants', () => {
  it('are the ones the Python verifier holds, value for value and with none missing', () => {
    const snapshot = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/verifier-constants.json'), 'utf8')) as Record<string, unknown>
    expect(JSON.parse(JSON.stringify(constants))).toEqual(snapshot)
  })
})
