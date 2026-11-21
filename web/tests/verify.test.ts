// In-browser verification against the REAL committed export, and against what the Python
// `heft verify` printed for the same export (tests/fixtures/python-verify.json, recorded by running
// verify.run_offline). No mocks: the checks are the exact functions the page's worker runs.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Manifest } from '../src/generated/heft-export'
import {
  CHECKS,
  type CheckResult,
  type Files,
  type Sha,
  checkAttribution,
  checkBudget,
  checkConformance,
  checkEvents,
  checkExportFiles,
  checkHeadlines,
  checkPeriod,
  checkProvenance,
  checkAlignment,
  checkReplica,
} from '../src/verify/checks'

const dir = resolve(__dirname, '../public/data')
const have = existsSync(resolve(dir, 'manifest.json'))
const decode = new TextDecoder()
const raw = (p: string) => new Uint8Array(readFileSync(resolve(dir, p)))
const json = <T>(p: string): T => JSON.parse(decode.decode(raw(p))) as T
const sha: Sha = async (d) => {
  const buf = await crypto.subtle.digest('SHA-256', typeof d === 'string' ? new TextEncoder().encode(d) : (d as BufferSource))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
const load = (): Files => ({
  manifest: json('manifest.json'),
  headlines: json('headlines.json'),
  series: { cmc100: json('series/cmc100.json'), cmc20: json('series/cmc20.json') },
  attribution: { cmc100: json('attribution/cmc100.json'), cmc20: json('attribution/cmc20.json') },
  events: json('supply_events.json'),
  provenance: json('provenance.json'),
  budget: json('budget.json'),
  conformance: json('conformance.json'),
  rebalances: json('rebalances.json'),
  replica: json('replica.json'),
  alignment: json('alignment.json'),
})
interface PyCheck { status: string; detail: string; figures: string[] }
const py: Record<string, PyCheck> = have
  ? (JSON.parse(readFileSync(resolve(__dirname, 'fixtures/python-verify.json'), 'utf8')) as { checks: Record<string, PyCheck> }).checks
  : {}
const num = (s: string): number => Number(s.replace(/,/g, '').replace('−', '-'))

describe.skipIf(!have)('in-browser checks on the real export', () => {
  const files = have ? load() : ({} as Files)
  const run = async (id: string): Promise<CheckResult> => (await CHECKS.find((c) => c.id === id)!.run(files, sha)) as CheckResult

  it('every check passes, as heft verify does on the same export', async () => {
    const bytes: Record<string, Uint8Array> = {}
    for (const name of Object.keys(files.manifest.files)) bytes[name] = raw(name)
    const results = [await checkExportFiles(files.manifest, bytes, sha), ...(await Promise.all(CHECKS.map((c) => run(c.id))))]
    for (const r of results) expect(r.status, `${r.title}: ${r.summary}`).toBe('pass')
    expect(results.length).toBe(10)
    expect(py['export files'].status).toBe('pass')
  })

  it('the file hashes: the same count and bytes the Python check reported', async () => {
    const bytes: Record<string, Uint8Array> = {}
    for (const name of Object.keys(files.manifest.files)) bytes[name] = raw(name)
    const r = await checkExportFiles(files.manifest, bytes, sha)
    expect(r.comparisons.length).toBe(Number(/^(\d+) files/.exec(py['export files'].detail)![1]))
    expect(r.comparisons.every((c) => c.match)).toBe(true)
  })

  it('attribution: the same constituent-days and index-days as heft verify', async () => {
    const r = checkAttribution(files)
    const m = /([\d,]+) constituent-days over ([\d,]+) index-days/.exec(py['attribution by hand'].detail)!
    expect(r.summary).toContain(`${m[1]} constituent-days over ${m[2]} index-days`)
    // GRAM's 30 May 2024 cut: weight x growth by hand equals the stored contribution
    const gram = r.comparisons.find((c) => c.label.includes('GRAM'))!
    expect(gram.match).toBe(true)
    expect(num(gram.recomputed.replace(' bp', ''))).toBeCloseTo(-29.08, 1)
  })

  it('events and provenance: the same counts as heft verify', async () => {
    const m = /^(\d+) events .*; ([\d,]+) provenance references resolve across (\d+) archived/.exec(py['supply events and provenance'].detail)!
    const ev = checkEvents(files)
    const pr = await checkProvenance(files, sha)
    expect(ev.summary).toContain(`${m[1]} events`)
    expect(pr.summary).toContain(`${m[2]} references resolve to ${m[3]} archived responses`)
  })

  it('headline numbers: recomputed figures equal the ones heft verify printed', () => {
    const r = checkHeadlines(files)
    const line = py['headline numbers'].figures.find((f) => f.startsWith('CMC100 full'))!
    const m = /published ([+-][\d.]+)% = price ([+-][\d.]+)% \+ supply ([+-][\d.]+) pts \+ open residual ([+-][\d.]+) pts/.exec(line)!
    const get = (label: string) => num(r.comparisons.find((c) => c.label === `CMC100 full: ${label}`)!.recomputed.replace(/[% pts]/g, ''))
    expect(get('published return')).toBeCloseTo(num(m[1]), 2)
    expect(get('price-only return')).toBeCloseTo(num(m[2]), 2)
    expect(get('supply')).toBeCloseTo(num(m[3]), 2)
    expect(get('open residual')).toBeCloseTo(num(m[4]), 2)
    const acc = py['headline numbers'].figures.find((f) => f.startsWith('CMC100 rebuilt'))!
    const a = /mean daily error ([\d.]+) pp over (\d+) days, correlation ([\d.]+)/.exec(acc)!
    expect(num(r.comparisons.find((c) => c.label === 'CMC100: mean daily error')!.recomputed.replace(' pp', ''))).toBeCloseTo(num(a[1]), 4)
    expect(num(r.comparisons.find((c) => c.label === 'CMC100: daily correlation')!.recomputed)).toBeCloseTo(num(a[3]), 4)
  })

  it('error budget: the same shares and regime accuracy as heft verify', () => {
    const r = checkBudget(files)
    const line = py['error budget'].figures.find((f) => f.startsWith('CMC100: supply growth'))!
    const share = /is ([\d.]+)% of the price-only/.exec(line)![1]
    const got = r.comparisons.find((c) => c.label === 'CMC100: supply share of the price-only drift')!
    expect(num(got.recomputed.replace('%', ''))).toBeCloseTo(num(share), 1)
    const reg = py['error budget'].figures.find((f) => f.startsWith('CMC20 mean daily error'))!
    const live = /vs ([\d.]+) pp live/.exec(reg)![1]
    expect(num(r.comparisons.find((c) => c.label === 'CMC20 live: mean daily error')!.recomputed.replace(' pp', ''))).toBeCloseTo(num(live), 4)
  })

  it('conformance and period attribution: the same tallies and the same exact sum', () => {
    const r = checkConformance(files)
    const t = /(\d+) pass, (\d+) partial, (\d+) mismatch/.exec(py['methodology conformance'].detail)!
    expect(r.summary).toContain(`${t[1]} pass, ${t[2]} partial, ${t[3]} mismatch`)
    expect(checkPeriod(files).status).toBe('pass')
    expect(py['period attribution'].status).toBe('pass')
  })

  it('alignment: the browser check passes and agrees with heft verify on the pairing', () => {
    const r = checkAlignment(files)
    expect(r.status, r.summary).toBe('pass')
    const m = /^(\d+) listings/.exec(py['listing alignment'].detail)!
    expect(r.summary).toContain(`${m[1]} listings`)
    expect(py['listing alignment'].status).toBe('pass')
    expect(r.summary).toContain('R+0 (dated R-1)')
  })

  it('replica: the same tracking figures as heft verify printed', () => {
    const r = checkReplica(files)
    expect(r.status).toBe('pass')
    const lines = py['first-principles replica'].figures
    for (const [tag, py_tag] of [['CMC100 pure', 'CMC100 pure'], ['CMC20 pure', 'CMC20 pure'], ['CMC20 observed', 'CMC20 observed']] as const) {
      const m = new RegExp(`^${py_tag}: final level ([+-][\\d.]+)%`).exec(lines.find((l) => l.startsWith(py_tag))!)!
      const got = r.comparisons.find((c) => c.label === `${tag}: final level error`)!
      expect(num(got.recomputed.replace('%', ''))).toBeCloseTo(num(m[1]), 2)
    }
  })
})

describe.skipIf(!have)('the checks fail when the export is tampered with (they are not rubber stamps)', () => {
  const fresh = (): Files => structuredClone(load())

  it('a changed headline number', () => {
    const f = fresh()
    f.headlines.decompositions[0].supply_points += 0.5
    expect(checkHeadlines(f).status).toBe('fail')
  })
  it('a changed contribution', () => {
    const f = fresh()
    const d = f.attribution.cmc100.days['2024-05-30']
    d.contribution[0] += 1e-4
    expect(checkAttribution(f).status).toBe('fail')
  })
  it('a changed event impact', () => {
    const f = fresh()
    f.events.events[0].modelled_bp *= 1.1
    expect(checkEvents(f).status).toBe('fail')
  })
  it('a dangling provenance reference', async () => {
    const f = fresh()
    const day = Object.keys(f.provenance.dates.cmc100)[5]
    f.provenance.dates.cmc100[day][0].push(99999999)
    expect((await checkProvenance(f, sha)).status).toBe('fail')
  })
  it('a changed budget share and a changed regime figure', () => {
    const f = fresh()
    f.budget.shares[0].supply_share -= 0.05
    expect(checkBudget(f).status).toBe('fail')
    const g = fresh()
    g.budget.regimes[1].live.mean_abs_daily_error_pp *= 0.5
    expect(checkBudget(g).status).toBe('fail')
  })
  it('a replica stat flattered, and a replica level the stats no longer follow', () => {
    const f = fresh()
    f.replica.variants[2].stats.final_level_error_pct = 0
    expect(checkReplica(f).status).toBe('fail')
    const g = fresh()
    g.replica.variants[1].level[400] *= 1.01
    expect(checkReplica(g).status).toBe('fail')
  })
  it('alignment: a listing whose stamps are swapped, a changed quote, a remapped rebalance', () => {
    const f = fresh()
    const d = f.alignment.dates[10]
    ;[d.quote_mcap_p1, d.quote_mcap_0] = [d.quote_mcap_0, d.quote_mcap_p1]
    expect(checkAlignment(f).status).toBe('fail')
    const g = fresh()
    ;(g.alignment.dates[3].quote_mcap_p1 as number[])[5] *= 1.05
    expect(checkAlignment(g).status).toBe('fail')
    const h = fresh()
    h.provenance.listing_for_rebalance['2025-05-01'] = '2025-04-29'
    expect(checkAlignment(h).status).toBe('fail')
    const i = fresh()
    i.conformance.rank_stamp_offset = 1
    expect(checkAlignment(i).status).toBe('fail')
  })
  it('the pairing comparison: a changed period table and a changed comparison replica fail', () => {
    const f = fresh()
    f.conformance.pairing_comparison.periods[0].mean_comparison += 0.5
    expect(checkConformance(f).status).toBe('fail')
    const g = fresh()
    g.replica.comparison[0].stats.mean_abs_level_gap_pct *= 0.5
    expect(checkReplica(g).status).toBe('fail')
  })
  it('a conformance row graded better than its number', () => {
    const f = fresh()
    f.conformance.rows.find((r) => r.id === 'selection_cmc20')!.result = 'pass'
    expect(checkConformance(f).status).toBe('fail')
  })
  it('a file whose bytes no longer match the manifest', async () => {
    const f = fresh()
    const bytes: Record<string, Uint8Array> = {}
    for (const name of Object.keys(f.manifest.files)) bytes[name] = raw(name)
    bytes['budget.json'] = bytes['budget.json'].slice(1)
    expect((await checkExportFiles(f.manifest as Manifest, bytes, sha)).status).toBe('fail')
  })
  it('without SubtleCrypto the file hashes are skipped, never passed', async () => {
    const f = fresh()
    expect((await checkExportFiles(f.manifest, {}, null)).status).toBe('skip')
  })
})
