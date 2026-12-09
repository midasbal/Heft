// Section 08, the unseen-data view: what it renders in each state, and what stops it being rewritten.
//
// The filled-in states are rendered from ONE REAL IN-SAMPLE DRY RUN (October 2026), tests/fixtures/
// unseen-dry-run.json, which keeps its dry-run marker. It is not a result of the registered test.
//
// DISCLOSED SYNTHETIC EDITS. That dry run has no fail and nothing unscorable, so one test edits a copy of it to
// show those two states. And no eligible rebalance exists yet, so some verifier tests relabel its rows as a
// scoring of 1 December 2026 (`asIfReal`), in memory only. Nothing here is a result. The verifier tampers are
// made in tests/test_unseen_export.py too.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { UnseenView } from '../src/components/UnseenView'
import type { UnseenData } from '../src/generated/heft-export'
import { type HashState, REGISTRATION_COMMIT_URL, dailyErrorCaveat, isDryRun, measuredText, scheduleText, standingText, thresholdText } from '../src/lib/unseen'
import { CHECKS, FILE_PLACES, type CheckResult, type Sha, runAllChecks, unseenOutcomes } from '../src/verify/checks'
import { UNSEEN_REGISTRATION_SHA256 as EXPECTED } from '../src/verify/constants'

type Doc = any // eslint-disable-line @typescript-eslint/no-explicit-any
type Edit = (doc: Doc) => void

const dir = resolve(__dirname, '../public/data')
const have = existsSync(resolve(dir, 'unseen.json'))
const sha256 = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex')
const sha: Sha = async (d) => sha256(d)
const raw = (name: string) => new Uint8Array(readFileSync(resolve(dir, name)))
const committed = (): Doc => JSON.parse(new TextDecoder().decode(raw('unseen.json')))
const fixture = (): Doc => JSON.parse(readFileSync(resolve(__dirname, 'fixtures/unseen-dry-run.json'), 'utf8'))
const dryRun = (): Doc => JSON.parse(fixture().results[0].text)

const match: HashState = { state: 'match', hex: EXPECTED }
const render = (data: UnseenData, hash: HashState = match) => renderToStaticMarkup(createElement(UnseenView, { data, hash, expected: EXPECTED }))
const textOf = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ')
const count = (html: string, needle: string) => html.split(needle).length - 1

/** The committed view with any recorded outcome taken out again (synthetic once results exist). */
const allPending = (): Doc => {
  const d = committed()
  d.results = []
  for (const c of d.checks) Object.assign(c, { status: 'pending', outcomes: [] })
  return d
}

describe.skipIf(!have)('section 08, pending', () => {
  it('shows the registration, the hash result and all fifteen checks as pending, with their dates', () => {
    const html = render(allPending())
    const text = textOf(html)
    expect(count(html, 'u-badge u-pending')).toBe(15)
    expect(text).toContain('15 registered checks for rebalances from 1 December 2026.')
    expect(text).toContain('No result has been recorded yet. All 15 checks are pending.')
    expect(text).toContain('Written 28 November 2026, 13:23 UTC.')
    expect(text).toContain('The date in this file proves nothing by itself.')
    expect(text).toContain('only if it is committed and publicly pushed before 2026-12-01T00:00:00Z')
    expect(text).toContain(EXPECTED)
    expect(text).toContain('Your browser hashed the registration text')
    expect(text).toContain('At the rebalance: 7 checks')
    expect(text).toContain('Over the month: 8 checks')
    expect(count(text, 'Can be scored from 3 Dec 2026.')).toBe(7)
    expect(count(text, 'Can be scored from 2 Jan 2027.')).toBe(8)
    expect(text).toContain('The 8 month checks need the whole first month, so they can be scored from 2 Jan 2027. Until a result is recorded they show as pending: that is the schedule.')
    expect(text).not.toContain('DRY RUN')
  })

  it('states thresholds as the registration fixes them', () => {
    const by = Object.fromEntries((allPending() as UnseenData).checks.map((c) => [c.id, thresholdText(c)]))
    expect(by['selection_matched.cmc100']).toBe('Must be at least 98 of 100 names.')
    expect(by['selection_matched.cmc20']).toBe('Must be at least 18 of 20 names.')
    expect(by['alignment_median_gap']).toBe('Must be at most 0.02139%.')
    expect(by['alignment_separation']).toBe('Must be at least 75.461 times.')
    expect(by['alignment_closest_is_d_plus_1']).toBe('Must be true.')
    expect(by['replica_mean_gap.cmc20']).toBe('Must be at most 0.14595%.')
    expect(by['reconstruction_daily_error.cmc100']).toBe('Must be at most 0.06178 pp.')
    expect(by['frozen_misses_more.cmc20']).toContain('held on 25 of 34 in history (rate 0.722)')
    expect(by['frozen_misses_more.cmc20']).toContain('at least 3 scored months')
    expect(by['frozen_misses_more.cmc20']).toContain('which is not a pass. A pass means only that the claim was not rejected.')
  })

  it('quotes the registration’s own caveat beside each of the four daily-error checks, and nowhere else', () => {
    const d = allPending() as UnseenData
    const own = (JSON.parse(d.registration.text).disclosures as string[]).filter((x) => x.includes('A pass on those is weak evidence'))
    expect(own).toHaveLength(1)
    expect(dailyErrorCaveat(d)).toBe(own[0])
    for (const data of [d, fixture() as UnseenData]) {
      const items = render(data).split('data-check="').slice(1)
      const quoted = items.filter((li) => li.includes('u-caveat')).map((li) => li.slice(0, li.indexOf('"')))
      expect(quoted).toEqual(['replica_daily_error.cmc100', 'replica_daily_error.cmc20', 'reconstruction_daily_error.cmc100', 'reconstruction_daily_error.cmc20'])
      for (const li of items.filter((x) => x.includes('u-caveat'))) {
        expect(textOf(li)).toContain(`The registration’s own text, fixed before any result: ${own[0]}`)
      }
    }
  })

  it('takes that quote from the registration text in the data, not from the page’s code', () => {
    // SYNTHETIC edit, to show where the words come from: a changed registration text changes the quote
    // (such a text no longer hashes to the registered fingerprint, which the page and the checks both report)
    const d = allPending()
    d.registration.text = d.registration.text.replace('A pass on those is weak evidence.', 'WORDS ONLY IN THIS TEST.')
    expect(textOf(render(d))).toContain('WORDS ONLY IN THIS TEST.')
    for (const file of ['components/UnseenView.tsx', 'lib/unseen.ts', 'views/Unseen.tsx']) {
      const src = readFileSync(resolve(__dirname, '../src', file), 'utf8')
      expect(src, file).not.toMatch(/weak evidence|LITTLE POWER|almost never fail/i)
    }
  })

  it('links the commit that added the registration, and claims no more for it than that', () => {
    const html = render(allPending() as UnseenData)
    expect(REGISTRATION_COMMIT_URL).toBe('https://github.com/midasbal/Heft/commit/e43750a4d83ccac58f15e12bc9908c919001df62')
    expect(html).toContain(`href="${REGISTRATION_COMMIT_URL}"`)
    const text = textOf(html)
    expect(text).toContain('The commit that added the registration: e43750a on GitHub .')
    // the registration's own condition stays quoted as written, and the note beside it says it was not met
    expect(text).toContain('It counts as a pre-registration only if it is committed and publicly pushed before 2026-12-01T00:00:00Z')
    expect(text).toContain('The repository was private until this project was submitted, so this condition was not met. The commit that added the registration is signed, but its date is the author’s own: it is not independent proof of when the test was written.')
    expect(text).toContain('This page cannot show when it was pushed.')
    expect(text).not.toMatch(/commit history can|verified|proves when/i)
  })

  it('never shows a failing value beside a threshold that reads as if it passed', () => {
    const c = (allPending() as UnseenData).checks.find((x) => x.id === 'replica_mean_gap.cmc20')!
    const bound = c.bound as number
    const say = (value: number) => measuredText(c, { result: value <= bound ? 'pass' : 'fail', value } as never)
    // just over the bound, under the README table's rounded 0.1460
    expect(say(0.14598)).toBe('Measured: 0.14598%.')
    // too close to tell apart at the places shown: both are given unrounded
    expect(say(bound + 1e-9)).toBe(`Measured: 0.14595% (unrounded ${bound + 1e-9}, against a registered ${bound}).`)
    expect(say(bound)).toBe('Measured: 0.14595%.') // equal passes, and reads as equal
  })

  it('uses no wording that predicts or hedges about how results will go', () => {
    const text = textOf(render(allPending())).toLowerCase()
    for (const word of ['expect', 'likely', 'unlikely', 'should pass', 'may fail', 'might', 'probably', 'hope', 'confident', 'predict']) expect(text, word).not.toContain(word)
  })

  it('renders whatever is committed: one pending badge per check with no outcome', () => {
    const d = committed() as UnseenData
    const html = render(d)
    expect(count(html, 'u-badge u-pending')).toBe(d.checks.filter((c) => !c.outcomes.length).length)
    expect(isDryRun(d)).toBe(false)
    expect(html).not.toContain('DRY RUN')
  })

  it('says so plainly if the browser cannot hash, or gets another fingerprint', () => {
    expect(textOf(render(allPending(), { state: 'unavailable' }))).toContain('This browser cannot hash here')
    expect(textOf(render(allPending(), { state: 'differs', hex: 'ab'.repeat(32) }))).toContain('which is NOT the fingerprint built into this page')
    expect(sha256(committed().registration.text)).toBe(EXPECTED)
  })
})

describe('section 08, filled in from a dry run, marked as one', () => {
  it('marks the dry run at the top and on every outcome', () => {
    const d = fixture() as UnseenData
    const html = render(d)
    const text = textOf(html)
    expect(isDryRun(d)).toBe(true)
    expect(text).toContain('DRY RUN, NOT A RESULT.')
    expect(count(text, '· dry run')).toBe(15)
    expect(text).toContain('Outcomes recorded: 11 pass, 4 cannot reject yet. No check is still waiting for a first result. (dry run)')
    expect(count(text, 'Cannot reject yet (not a pass) · dry run')).toBe(4)
    expect(count(html, 'u-badge u-pending')).toBe(0)
    expect(scheduleText(d, 'month')).toBeNull()
  })

  it('shows a fail, an unscorable and a second scoring (synthetic edits of the dry run, still marked)', () => {
    const d = fixture()
    const [a, b, c] = ['selection_matched.cmc100', 'alignment_median_gap', 'selection_matched.cmc20'].map((id) => d.checks.find((x: Doc) => x.id === id))
    Object.assign(a, { status: 'fail' })
    Object.assign(a.outcomes[0], { result: 'fail', value: 97 })
    Object.assign(b, { status: 'unscorable' })
    Object.assign(b.outcomes[0], { result: 'unscorable', value: null, reason: 'synthetic reason for this test' })
    c.outcomes.push({ ...c.outcomes[0], file: 'DRY-RUN-later.json', counts: false })
    const text = textOf(render(d))
    expect(text).toContain('✕ Fail · dry run Rebalance of 1 Oct 2026. Measured: 97 of 100 names.')
    expect(text).toContain('⊘ Not scorable · dry run Rebalance of 1 Oct 2026. Not scorable: synthetic reason for this test.')
    expect(text).toContain('A later scoring of the same rebalance: shown, but the first one counts.')
    expect(standingText(d)).toContain('1 fail, 1 unscorable'.replace('unscorable', 'not scorable'))
    expect(text).toContain('DRY RUN, NOT A RESULT.')
  })
})

async function tampered(edit: Edit): Promise<Record<string, CheckResult>> {
  const bytes = Object.fromEntries(['manifest.json', ...Object.keys(FILE_PLACES)].map((n) => [n, raw(n)]))
  const doc = committed()
  edit(doc)
  bytes['unseen.json'] = new TextEncoder().encode(JSON.stringify(doc))
  const manifest = JSON.parse(new TextDecoder().decode(bytes['manifest.json']))
  manifest.files['unseen.json'] = { sha256: await sha(bytes['unseen.json']!), bytes: bytes['unseen.json']!.length }
  bytes['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest))
  const results = await runAllChecks(bytes, sha)
  expect(results.map((r) => r.id)).toEqual(['files', ...CHECKS.map((c) => c.id)])
  expect(results.find((r) => r.id === 'files')!.status).toBe('pass') // re-sealed: not what catches it
  return Object.fromEntries(results.map((r) => [r.id, r]))
}

/** SYNTHETIC: the dry run's rows relabelled as a scoring of the first eligible rebalance. */
const asIfReal = (stage: 'rebalance' | 'month' = 'month', scoredAt?: string): Doc => {
  const r = dryRun()
  Object.assign(r, { in_sample_dry_run: false, rebalance: '2026-12-01', scored_at: scoredAt ?? (stage === 'rebalance' ? '2026-12-03T09:00:00Z' : '2027-01-02T09:00:00Z') })
  if (stage === 'rebalance') {
    const month = ['replica_mean_gap', 'replica_daily_error', 'reconstruction_daily_error', 'frozen_misses_more']
    r.tests = r.tests.map((row: Doc) => (month.includes(row.id.split('.')[0]) ? { id: row.id, kind: row.kind, result: 'pending', reason: 'the month is not complete' } : row))
  }
  return r
}
const nameOf = (r: Doc) => `${r.rebalance}-${r.scored_at.replaceAll('-', '').replaceAll(':', '')}.json`

/** Put records into a copy of the view consistently, so only the thing under test is wrong. */
const withRecords = (doc: Doc, ...records: Doc[]) => {
  const named: [string, Doc][] = records.map((r) => [nameOf(r), r])
  doc.results = named.map(([file, r]) => {
    const text = `${JSON.stringify(r)}\n`
    return { file, sha256: sha256(text), text, rebalance: r.rebalance, scored_at: r.scored_at, in_sample_dry_run: r.in_sample_dry_run, eligible_rebalances_without_a_result: r.eligible_rebalances_without_a_result }
  })
  for (const c of doc.checks) {
    c.outcomes = unseenOutcomes(c.id, named)
    c.status = c.outcomes.filter((o: Doc) => o.counts).at(-1)?.result ?? 'pending'
  }
}
const insertDryRun: Edit = (d) => Object.assign(d, { results: fixture().results, checks: fixture().checks })

const TAMPERS: [string, Edit, string][] = [
  ['a changed threshold', (d) => (d.checks[0].bound = 97), "a threshold or description is not the registration's"],
  ['a changed scorable-from date', (d) => (d.checks[0].scorable_from = '2026-12-01'), "scorable-from date is not the registration's"],
  [
    'the registration itself changed',
    (d) => {
      d.registration.text = d.registration.text.replace('"bound": 98,', '"bound": 90,')
      d.registration.sha256 = sha256(d.registration.text)
      d.checks[0].bound = 90
    },
    'does not hash to the registered fingerprint',
  ],
  [
    'a pending check flipped to pass',
    (d) => {
      withRecords(d) // nothing recorded, whatever the committed file holds by now
      d.checks[0].status = 'pass'
    },
    'shown as pass, which no recorded result gives',
  ],
  [
    'an outcome with no result file',
    (d) => {
      withRecords(d)
      d.checks[0].status = 'pass'
      d.checks[0].outcomes = [{ rebalance: '2026-12-01', scored_at: '2026-12-03T09:00:00Z', file: 'x.json', result: 'pass', counts: true, value: 99, reason: null, this_month: null, months_held: null, scored_months: null, probability: null }]
    },
    'outcomes shown are not the ones',
  ],
  ['a result before its date', (d) => withRecords(d, asIfReal('rebalance', '2026-12-02T23:00:00Z')), 'shows a result before its scorable-from date 2026-12-03'],
  ['a dry run', insertDryRun, 'is a dry run'],
  [
    'a dry run marked real outside',
    (d) => {
      insertDryRun(d)
      d.results[0].in_sample_dry_run = false
    },
    'is a dry run',
  ],
  [
    'a pass its value does not give',
    (d) => {
      const r = asIfReal()
      r.tests.find((t: Doc) => t.id === 'selection_matched.cmc100').value = 97
      withRecords(d, r)
    },
    'which its own figures do not give',
  ],
  [
    'a shown value changed',
    (d) => {
      withRecords(d, asIfReal())
      d.checks[0].outcomes[0].value -= 1
    },
    'outcomes shown are not the ones',
  ],
]
describe.skipIf(!have)('section 08, what the browser checks stop', () => {
  it.each(TAMPERS)('rejects a rewritten view: %s', async (_name, edit, said) => {
    const r = (await tampered(edit))['fingerprint']!
    expect(r.status).toBe('fail')
    expect(r.problems.join(' | ')).toContain(said)
  }, 60_000)

  it('states its limit: a made-up result file with matching figures passes here, and only a checkout can tell', async () => {
    const r = (await tampered((d) => withRecords(d, asIfReal())))['fingerprint']!
    expect(r.status).toBe('pass')
    expect(r.summary).toContain('whether a result file is missing from the export cannot be seen from here')
  }, 60_000)

  it('passes the committed view and shows the re-hash', async () => {
    const r = (await tampered(() => {}))['fingerprint']!
    expect(r.status, r.summary).toBe('pass')
    expect(r.comparisons.find((c) => c.label.startsWith('unseen-data registration'))!.match).toBe(true)
  }, 60_000)
})
