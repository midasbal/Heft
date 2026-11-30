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
  checkAblation,
  checkAlignment,
  checkFingerprint,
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
  ablation: json('ablation.json'),
  boundaries: json('boundaries.json'),
  rounding: json('rounding.json'),
  unseen: json('unseen.json'),
  fingerprint: json('fingerprint.json'),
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
    expect(results.length).toBe(12)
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

  it('shows the legacy overall, the one the unseen-data registration recorded, from its sections', async () => {
    // the registration's in_sample.fingerprint_overall, written out because web/ reads nothing outside itself; the
    // Python tests compare the published file with the registration file itself
    const registered = '1a9da5c6bbc2f9ad2e220700588415492f4f27f8989b3fdea4b2d137510f78e2'
    expect(files.fingerprint.legacy_format!.overall).toBe(registered)
    const row = (await checkFingerprint(files, sha)).comparisons.find((c) => c.label.startsWith('legacy overall'))!
    expect(row.match).toBe(true)
    expect(row.recomputed).toBe(registered.slice(0, 16))
  })

  it('the worked sample is found by asset id, so a rename cannot make it disappear', () => {
    const f = load() // a private copy; the new ticker is made up for this test
    for (const e of f.events.events) if (e.asset_id === 11419) e.symbol = 'RENAMED'
    const sample = checkEvents(f).comparisons.find((c) => c.label.startsWith('RENAMED supply event'))
    expect(sample?.match).toBe(true)
    expect(checkEvents(files).comparisons.some((c) => c.label.startsWith('GRAM supply event'))).toBe(true)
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

  it('ablation: the same monthly counts, misses and per-run figures as heft verify printed', () => {
    const r = checkAblation(files)
    expect(r.status, r.summary).toBe('pass')
    const lines = py['input ablation'].figures
    expect(num(/^([\d,]+) statistics/.exec(py['input ablation'].detail)![1])).toBe(Number(/^(\d+) figures/.exec(r.summary)![1]))
    for (const code of ['CMC100', 'CMC20']) {
      const m = /in (\d+) of (\d+) months; median miss ([\d.]+)% frozen vs ([\d.]+)% live/.exec(lines.find((l) => l.startsWith(`${code}, `))!)!
      const get = (what: string) => r.comparisons.find((c) => c.label === `${code} monthly, 2024-01 to 2026-10: ${what}`)!.recomputed
      expect(get('months with the frozen miss larger')).toBe(`${m[1]} of ${m[2]}`)
      expect(num(get('median miss, supply frozen').replace('%', ''))).toBeCloseTo(num(m[3]), 3)
      expect(num(get('median miss, supply live').replace('%', ''))).toBeCloseTo(num(m[4]), 3)
      for (const id of ['baseline', 'freeze_supply', 'no_rebalancing', 'buy_and_hold']) {
        const p = /mean level gap ([\d.]+)%, mean daily error ([\d.]+) pp/.exec(lines.find((l) => l.startsWith(`${code} ${id},`))!)!
        const row = (what: string) => num(r.comparisons.find((c) => c.label === `${code} ${id.replace(/_/g, ' ')}: ${what}`)!.recomputed.replace(/(%| pp)/, ''))
        expect(row('mean level gap')).toBeCloseTo(num(p[1]), 3)
        expect(row('mean daily error')).toBeCloseTo(num(p[2]), 4)
      }
    }
    expect(r.summary).toContain('cannot show the exported levels came from the stated ablation')
  })

  it('fingerprint: the same hashes and the same rows re-hashed as heft verify, and the same limit', async () => {
    const r = await checkFingerprint(files, sha)
    expect(r.status, r.summary).toBe('pass')
    const mine = py['value fingerprint']
    const overall = /^overall ([0-9a-f]{64})$/.exec(mine.figures[0])![1]
    expect(files.fingerprint.overall).toBe(overall)
    expect(r.comparisons.find((c) => c.label.startsWith('overall'))!.recomputed).toBe(overall.slice(0, 16))
    const rows = /([\d,]+) rows in 2 of 7 core tables/.exec(mine.detail)![1]
    expect(r.summary).toContain(`${rows} rows in 2 of 7 core tables`)
    for (const t of ['asset_price', 'index_constituent', 'index_update_time', 'intraday_constituent', 'listing_market_cap']) expect(r.summary).toContain(t)
    expect(r.summary).toContain('all of selection, other_tags and names')
    expect(r.comparisons.filter((c) => c.label.includes('re-hashed from the export')).map((c) => c.recomputed)).toEqual(['70 of 70', '10 of 10'])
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
  it('ablation: flattered statistics, altered levels, changed monthly figures and broken structure all fail', () => {
    const edits: [string, (f: Files) => void][] = [
      ['a daily error', (f) => (f.ablation.indices[0].runs[0].stats.mean_abs_daily_error_pp *= 0.5)],
      ['a mean level gap on a reference', (f) => (f.ablation.indices[1].references[0].stats.mean_abs_level_gap_pct = 0.01)],
      ['a level inside the shared first month', (f) => (f.ablation.indices[0].runs[1].level[10] *= 1.001)],
      ['a later level the statistics no longer follow', (f) => (f.ablation.indices[0].runs[0].level[600] *= 1.02)],
      ['a monthly miss', (f) => (f.ablation.indices[0].monthly.months[3].frozen_miss_pct += 0.05)],
      ['the monthly count', (f) => (f.ablation.indices[0].monthly.overall.frozen_farther_months += 1)],
      ['a by-year median', (f) => (f.ablation.indices[0].monthly.by_year[2].median_frozen_miss_pct = 0.2)],
      ['a dropped month', (f) => f.ablation.indices[1].monthly.months.pop()],
      ['a relabelled setting', (f) => (f.ablation.indices[0].runs[0].settings.supply = 'live')],
      ['an extra run', (f) => f.ablation.indices[0].runs.push({ ...f.ablation.indices[0].runs[0], id: 'equal_weight' })],
      ['a basket changed by freezing supply', (f) => (f.ablation.indices[0].runs[0].baskets[4].asset_ids[0] = 999999)],
      ['a hidden substitute', (f) => (f.ablation.indices[0].references[0].baskets![0].substitute_ids = [])],
      ['an ended-series day count', (f) => (f.ablation.indices[0].runs[2].ended_series[0].days_carried -= 1)],
      ['a basket difference removed', (f) => f.ablation.indices[0].rank_key_difference.differing.pop()],
    ]
    for (const [what, edit] of edits) {
      const f = fresh()
      edit(f)
      expect(checkAblation(f).status, what).toBe('fail')
    }
  })
  it('fingerprint: tampering with a hash, a partition, a level, the structure or the scope fails', async () => {
    const edits: [string, (f: Files) => void][] = [
      ['overall', (f) => (f.fingerprint.overall = '0'.repeat(64))],
      ['section hash', (f) => (f.fingerprint.sections.names!.sha256 = '0'.repeat(64))],
      ['an unchecked partition', (f) => (Object.values(f.fingerprint.sections.core!.tables.asset_price!.partitions)[0]!.sha256 = '0'.repeat(64))],
      ['a dropped table', (f) => delete f.fingerprint.sections.core!.tables.intraday_constituent],
      ['a row count', (f) => (Object.values(f.fingerprint.sections.core!.tables.listing_market_cap!.partitions)[0]!.rows = 1)],
      ['a published level', (f) => (f.series.cmc20.published_value[500]! += 0.01)],
      ['a 5-minute level', (f) => (f.conformance.intraday.windows[2].points[3].value += 0.01)],
      ['a scope asset', (f) => f.fingerprint.scope.asset_ids.pop()],
      ['an other-tags partition', (f) => (Object.values(f.fingerprint.sections.other_tags!.tables.listing_other_tags!.partitions)[0]!.sha256 = '0'.repeat(64))],
      ['a dropped other-tags section', (f) => delete f.fingerprint.sections.other_tags],
      ['the earlier algorithm name', (f) => (f.fingerprint.algorithm = 'heft-values-1')],
      ['the legacy overall', (f) => (f.fingerprint.legacy_format!.overall = '0'.repeat(64))],
      ['the legacy core', (f) => (f.fingerprint.legacy_format!.sections.core = '0'.repeat(64))],
      ['the legacy selection', (f) => (f.fingerprint.legacy_format!.sections.selection = '0'.repeat(64))],
      ['a missing legacy record', (f) => delete f.fingerprint.legacy_format],
    ]
    for (const [what, edit] of edits) {
      const f = fresh()
      edit(f)
      expect((await checkFingerprint(f, sha)).status, what).toBe('fail')
    }
    expect((await checkFingerprint(fresh(), null)).status).toBe('skip') // never a pass without hashing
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
