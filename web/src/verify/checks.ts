// In-browser verification: TypeScript mirrors of the offline export checks in `heft verify`
// (src/heft/verify.py). Pure functions over the exported files, so the same code runs in the
// worker on the page and under vitest on the committed export. Nothing here calls the network.
//
// What this checks: that the published export is internally consistent. Many stored numbers are recalculated
// from other exported numbers; some are covered only by the file hashes. It cannot show that the data
// matches CoinMarketCap: a browser cannot call CMC's API (CORS), and the export is all it can see.

import type {
  Ablation,
  AblationReference,
  AblationRun,
  Alignment,
  Boundaries,
  Budget,
  Conformance,
  Fingerprint,
  Headlines,
  IndexAttribution,
  IndexSeries,
  Manifest,
  Provenance,
  Rebalances,
  Replica,
  Rounding,
  SupplyEvents,
  UnseenData,
} from '../generated/heft-export'
import { plain, signed } from '../lib/format'
import { datesBetween, periodModel } from '../lib/period'
import * as K from './constants'
import { jcs } from './jcs'

export interface Files {
  manifest: Manifest
  headlines: Headlines
  series: Record<string, IndexSeries>
  attribution: Record<string, IndexAttribution>
  events: SupplyEvents
  provenance: Provenance
  budget: Budget
  conformance: Conformance
  rebalances: Rebalances
  replica: Replica
  alignment: Alignment
  ablation: Ablation
  boundaries: Boundaries
  rounding: Rounding
  unseen: UnseenData
  fingerprint: Fingerprint
}

export type Sha = (data: string | Uint8Array) => Promise<string>

export interface Comparison {
  label: string
  recomputed: string
  stored: string
  match: boolean
}

export interface CheckResult {
  id: string
  title: string
  status: 'pass' | 'fail' | 'skip'
  summary: string
  comparisons: Comparison[]
  problems: string[]
}

export interface Check {
  id: string
  title: string
  /** one line on what is recomputed, shown while the check runs */
  how: string
  run: (f: Files, sha: Sha | null) => Promise<CheckResult> | CheckResult
}

const CODES = ['cmc100', 'cmc20'] as const
const EXCLUDED_IDS: Record<string, number> = { LEO: 3957, XMR: 328 }
const SAMPLE_ASSET_ID = 11419 // the worked sample: CoinMarketCap has called it TON and GRAM
const PRIMARY = 'mcap_basis_published'
const PRICE = 'price_basis_published'
const EXACT = 'mcap_basis_exact'

export const close = (a: number, b: number, abs = 1e-9, rel = 0): boolean =>
  Math.abs(a - b) <= abs + rel * Math.abs(b)

const mean = (xs: number[]): number => xs.reduce((s, v) => s + v, 0) / xs.length
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
/** numpy's default (linear) percentile */
const percentile = (xs: number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b)
  const pos = ((s.length - 1) * q) / 100
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return s[lo] + (s[hi] - s[lo]) * (pos - lo)
}
const corr = (a: number[], b: number[]): number => {
  const ma = mean(a)
  const mb = mean(b)
  let sab = 0
  let saa = 0
  let sbb = 0
  for (let i = 0; i < a.length; i++) {
    sab += (a[i] - ma) * (b[i] - mb)
    saa += (a[i] - ma) ** 2
    sbb += (b[i] - mb) ** 2
  }
  return sab / Math.sqrt(saa * sbb)
}
const nn = (v: number | null | undefined): number => {
  if (v == null) throw new Error('unexpected null in the export')
  return v
}

class Collector {
  comparisons: Comparison[] = []
  problems: string[] = []
  /** compare a recomputed number with the stored one; keeps `keep` examples for the page */
  num(label: string, recomputed: number, stored: number, show: (v: number) => string, abs: number, keep = false, rel = 0) {
    const match = close(recomputed, stored, abs, rel)
    if (!match) this.problems.push(`${label}: recomputed ${show(recomputed)} but stored ${show(stored)}`)
    if (keep || !match) this.comparisons.push({ label, recomputed: show(recomputed), stored: show(stored), match })
  }
  flag(ok: boolean, message: string) {
    if (!ok) this.problems.push(message)
  }
  /** parallel arrays must all have `want` entries: a dropped or repeated entry is a problem, not a surprise */
  lengths(what: string, want: number, arrays: Record<string, readonly unknown[]>): boolean {
    const bad = Object.entries(arrays).filter(([, v]) => v.length !== want).map(([n, v]) => `${n} has ${v.length}`)
    if (bad.length) this.problems.push(`${what}: expected ${want} entries, ${bad.join(', ')}`)
    return !bad.length
  }
  /** no key twice and, when the expected keys are known, exactly those */
  once(what: string, found: (string | number)[], want?: (string | number)[]): boolean {
    if (new Set(found).size !== found.length) {
      this.problems.push(`${what}: an entry is listed twice`)
      return false
    }
    if (want && [...found].sort().join('\n') !== [...want].sort().join('\n')) {
      this.problems.push(`${what}: not the expected set of entries`)
      return false
    }
    return true
  }
  result(id: string, title: string, summary: string): CheckResult {
    const bad = this.problems.length > 0
    return {
      id,
      title,
      status: bad ? 'fail' : 'pass',
      summary: bad ? `${this.problems.length} problems, first: ${this.problems[0]}` : summary,
      comparisons: this.comparisons,
      problems: this.problems.slice(0, 20),
    }
  }
}

/** names pooled in a day's tail: the members behind that day's weights, less those listed one by one */
const tailMembers = (s: IndexSeries, i: number, d: IndexAttribution['days'][string]): number =>
  nn(s.n_members[i]) - nn(d?.asset_id.length) - nn(d?.unpriced.length)

/** two values disagree: one is missing and not the other, or they are further apart than rounding */
const differs = (got: number | null | undefined, want: number | null | undefined, abs: number, rel = 0): boolean =>
  got == null || want == null ? (got == null) !== (want == null) : !close(got, want, abs, rel)
const ratio = (now: number | null | undefined, prev: number | null | undefined): number | null => (now == null || prev == null || prev === 0 ? null : now / prev - 1)

function knownCodes(c: Collector, what: string, found: string[]): boolean {
  const unknown = [...new Set(found.filter((x) => !(CODES as readonly string[]).includes(x)))].sort()
  if (unknown.length) c.problems.push(`${what}: unknown index code ${unknown.join(', ')}`)
  return !unknown.length
}

/** The series' own arithmetic: published returns, each rebuilt level chained from return plus residual, and
 *  the cumulative error from the two levels. */
function seriesIdentities(c: Collector, code: string, s: IndexSeries) {
  const bad = new Map<string, string>()
  const note = (what: string, day: string) => {
    if (!bad.has(what)) bad.set(what, day)
  }
  for (let i = 1; i < s.dates.length; i++) {
    const pr = s.published_return[i]
    const want = ratio(s.published_value[i], s.published_value[i - 1])
    if (differs(pr, want, K.TOL_RATIO * (1 + Math.abs(want ?? 0)))) note('published return', s.dates[i]!)
    for (const [method, m] of Object.entries(s.methods)) {
      const lv = m!.level[i]
      const before = m!.level[i - 1]
      const res = m!.residual[i]
      if (lv != null && before != null && pr != null && res != null && differs(lv / before - 1, pr + res, K.TOL_RATIO * (1 + Math.abs(pr)))) note(`${method} level chain`, s.dates[i]!)
      const pub = s.published_value[i]
      if (lv != null && pub != null && differs(m!.cumulative_level_residual[i], lv / pub - 1, K.TOL_RATIO)) note(`${method} cumulative error`, s.dates[i]!)
    }
  }
  for (const [what, day] of bad) c.problems.push(`${code} ${day}: the ${what} does not follow from the other series`)
}

type EventRow = SupplyEvents['events'][number]
const eventKey = (e: { index_code: string; as_of_date: string; asset_id: number }) => `${e.index_code}|${e.as_of_date}|${e.asset_id}`

/** The headline figures that are selections from, or summaries of, other exported files. */
function headlineSelections(c: Collector, f: Files) {
  const h = f.headlines
  const first = f.series.cmc100!.dates[0]!
  const last = f.series.cmc100!.dates.at(-1)!
  const wanted = CODES.flatMap((code) => K.headline_windows(first, last).map((w) => [code, ...w].join('|'))).sort()
  const have = h.decompositions.map((d) => [d.index_code, d.window, d.start_date, d.end_date].join('|')).sort()
  c.flag(JSON.stringify(have) === JSON.stringify(wanted), 'the decompositions are not the expected windows of both indices')
  for (const d of h.decompositions) {
    const s = f.series[d.index_code]!
    const v0 = s.published_value[s.dates.indexOf(d.start_date)]
    const v1 = s.published_value[s.dates.indexOf(d.end_date)]
    c.flag(!differs(d.start_value, v0, 0, 1e-9) && !differs(d.end_value, v1, 0, 1e-9), `${d.index_code} ${d.window}: start or end value differs from the series`)
    c.flag(!differs(d.price_only_end_level, d.start_value * (1 + d.price_only_return_pct / 100), K.TOL_HEADLINE), `${d.index_code} ${d.window}: price-only end level does not follow`)
  }
  for (const r of h.reconciliation) {
    const m = f.series[r.index_code]!.methods[PRIMARY]!
    const err = m.residual.slice(1).filter((v): v is number => v != null).map(Math.abs)
    const cum = m.cumulative_level_residual.slice(1).filter((v): v is number => v != null)
    const figures: [string, number, number][] = [
      ['days', r.days, err.length],
      ['median_abs_daily_error_pp', r.median_abs_daily_error_pp, 100 * median(err)],
      ['p95_abs_daily_error_pp', r.p95_abs_daily_error_pp, 100 * percentile(err, 95)],
      ['max_abs_daily_error_pp', r.max_abs_daily_error_pp, 100 * Math.max(...err)],
      ['cumulative_level_residual_min_pct', r.cumulative_level_residual_min_pct, 100 * Math.min(...cum)],
      ['cumulative_level_residual_max_pct', r.cumulative_level_residual_max_pct, 100 * Math.max(...cum)],
    ]
    for (const [name, got, want] of figures) c.flag(!differs(got, want, K.TOL_HEADLINE), `${r.index_code} ${name} does not recompute from the series`)
  }
  c.once('supply contribution', h.supply_tailwind.map((t) => t.index_code), [...CODES])
  for (const t of h.supply_tailwind) {
    const s = f.series[t.index_code]!
    // what supply adds each day: the rebuild with circulating supply less the rebuild on price alone
    const effect = s.methods[PRIMARY]!.residual.flatMap((a, i) => {
      const b = s.methods[PRICE]!.residual[i]
      return a != null && b != null ? [a - b] : []
    })
    const avg = mean(effect)
    const ok = !differs(t.mean_daily_bp, 1e4 * avg, K.TOL_HEADLINE) && !differs(t.annualised_pct, 100 * ((1 + avg) ** 365 - 1), K.TOL_HEADLINE)
    c.num(`${t.index_code.toUpperCase()}: supply contribution, mean a day`, 1e4 * avg, t.mean_daily_bp, (v) => `${plain(v, 4)} bp`, K.TOL_HEADLINE, true)
    c.flag(ok, `${t.index_code}: the supply contribution rate does not recompute from the series`)
  }

  const events = new Map(f.events.events.map((e) => [eventKey(e), e]))
  c.flag(h.featured_events.map(eventKey).join() === K.FEATURED_EVENTS.map((x) => x.join('|')).join(), 'the featured events are not the ones the verifier expects')
  const largest = f.events.events.map((e) => Math.abs(e.modelled_bp)).sort((a, b) => b - a).slice(0, K.TOP_EVENT_COUNT)
  const sizes = h.top_supply_events.map((t) => Math.abs(t.modelled_bp))
  c.flag(
    new Set(h.top_supply_events.map(eventKey)).size === h.top_supply_events.length && sizes.length === largest.length && sizes.every((v, i) => !differs(v, largest[i], 1e-9, 1e-9)),
    'the top supply events are not the largest ones listed, in order',
  )
  for (const ref of [...h.featured_events, ...h.top_supply_events]) {
    const e: EventRow | undefined = events.get(eventKey(ref))
    const same =
      !!e && ref.symbol === e.symbol && ref.reverses_within_14d === e.reverses_within_14d &&
      (['prior_weight_pct', 'supply_change_pct', 'modelled_bp', 'observed_gap_bp'] as const).every((k) => !differs(ref[k], e[k], 1e-9, 1e-9))
    c.flag(same, `headline event ${ref.index_code} ${ref.as_of_date} #${ref.asset_id}: not as listed`)
  }

  c.once('event summaries', h.event_summaries.map((x) => x.index_code), [...CODES])
  for (const x of h.event_summaries) {
    const mine = f.events.events.filter((e) => e.index_code === x.index_code)
    const per = new Map<number, { n: number; total: number; name: string }>()
    for (const e of mine) {
      const g = per.get(e.asset_id) ?? { n: 0, total: 0, name: '' }
      per.set(e.asset_id, { n: g.n + 1, total: g.total + Math.abs(e.modelled_bp), name: e.symbol ?? String(e.asset_id) })
    }
    const ranked = [...per.values()].sort((a, b) => b.n - a.n || b.total - a.total).slice(0, K.SUMMARY_ASSETS)
    c.flag(x.days === new Set(mine.map((e) => e.as_of_date)).size && x.reversing === mine.filter((e) => e.reverses_within_14d).length, `${x.index_code}: event days or reversals do not recompute from the events`)
    const rows = x.by_asset as (string | number)[][]
    c.flag(
      rows.length === ranked.length && ranked.every((g, i) => rows[i]?.length === 3 && rows[i]![0] === g.name && rows[i]![1] === g.n && !differs(Number(rows[i]![2]), g.total, K.TOL_HEADLINE)),
      `${x.index_code}: the most frequent names do not recompute from the events`,
    )
  }

  c.once('rebalance headlines', h.rebalance.map((x) => x.index_code), [...CODES])
  for (const r of h.rebalance) {
    const monthly = f.rebalances.events.filter((e) => e.index_code === r.index_code && e.kind === 'monthly')
    const effects = monthly.filter((e) => e.effect_bp != null)
    const bp = effects.map((e) => Math.abs(e.effect_bp as number))
    const turnover = monthly.map((e) => e.turnover_weight_pct).filter((v): v is number => v != null)
    const worst = effects.reduce((a, b) => (Math.abs(b.effect_bp as number) > Math.abs(a.effect_bp as number) ? b : a))
    c.flag(
      r.monthly_rebalances === monthly.length && r.max_effect_date === worst.effective_date &&
        !differs(r.mean_abs_effect_bp, mean(bp), K.TOL_HEADLINE) && !differs(r.median_abs_effect_bp, median(bp), K.TOL_HEADLINE) &&
        !differs(r.max_abs_effect_bp, Math.max(...bp), K.TOL_HEADLINE) && !differs(r.mean_turnover_weight_pct, mean(turnover), K.TOL_HEADLINE),
      `${r.index_code}: the rebalance summary does not recompute from rebalances.json`,
    )
  }
}

/** Each membership change against the member counts and the attribution file's lists. A day's members are
 *  listed under the NEXT day (the weights its return started from). */
function rebalanceFile(c: Collector, f: Files) {
  const threshold = K.ATTRIBUTION_WEIGHT_THRESHOLD_PCT
  const events = f.rebalances.events
  c.once('rebalance events', events.map((e) => `${e.index_code} ${e.effective_date}`))
  const byDay = new Map(events.map((e) => [`${e.index_code} ${e.effective_date}`, e]))
  const counts = new Map(f.conformance.members.map((m) => [m.index_code, new Map(m.dates.map((d, i) => [d, m.counts[i]]))]))
  const listed = (code: string, day: string | undefined): Map<number, number> | null => {
    const d = day ? f.attribution[code]!.days[day] : undefined
    if (!d) return null
    const out = new Map(d.asset_id.map((a, i) => [a, d.weight[i]!]))
    for (const u of d.unpriced) out.set(u.asset_id, u.weight_pct)
    return out
  }
  for (const e of events) {
    const tag = `${e.index_code} ${e.effective_date} rebalance`
    const s = f.series[e.index_code]!
    const i = s.dates.indexOf(e.effective_date)
    const monthly = e.effective_date.endsWith('-01')
    c.flag(e.kind === (monthly ? 'monthly' : 'intraperiod'), `${tag}: the kind does not follow from the date`)
    const m = counts.get(e.index_code)!
    c.flag(e.n_before === m.get(s.dates[i - 1]!) && e.n_after === m.get(e.effective_date), `${tag}: member counts differ from the daily counts`)
    const movedIds = [...e.entries, ...e.exits].map((x) => x.asset_id)
    c.flag(e.n_after - e.n_before === e.entries.length - e.exits.length && new Set(movedIds).size === movedIds.length, `${tag}: the names entering and leaving do not account for the member counts`)
    const before = listed(e.index_code, e.effective_date)
    const after = listed(e.index_code, s.dates[i + 1])
    for (const [side, movers, own, other] of [['entry', e.entries, after, before], ['exit', e.exits, before, after]] as const) {
      c.flag(movers.every((x, k) => k === 0 || movers[k - 1]!.weight_pct >= x.weight_pct), `${tag}: ${side} weights are not largest first`)
      for (const x of movers) {
        if (own?.has(x.asset_id)) c.flag(!differs(x.weight_pct, own.get(x.asset_id), 0, K.TOL_SAME_VALUE_REL), `${tag}: the ${side} weight of #${x.asset_id} differs from that day's list`)
        else if (own) c.flag(x.weight_pct < threshold, `${tag}: ${side} #${x.asset_id} is not listed, so its weight must be under ${threshold}%`)
        c.flag(!other?.has(x.asset_id), `${tag}: ${side} #${x.asset_id} is also a member on the other side of the change`)
      }
    }
    c.flag([e.effect_bp, e.turnover_weight_pct, e.max_abs_gap_bp].every((v) => (v != null) === monthly), `${tag}: effect and turnover belong to monthly rebalances only`)
    if (e.turnover_weight_pct != null) c.flag(!differs(e.turnover_weight_pct, e.exits.reduce((t, x) => t + x.weight_pct, 0), K.TOL_WEIGHT_SUM), `${tag}: turnover is not the sum of the weights leaving`)
  }
  // where both days' memberships are listed in full (nobody pooled), the change is exactly what is stated
  for (const code of CODES) {
    const dates = f.series[code]!.dates
    for (let i = 1; i < dates.length - 1; i++) {
      const a = f.attribution[code]!.days[dates[i]!]
      const b = f.attribution[code]!.days[dates[i + 1]!]
      if (!a || !b || a.tail.n || b.tail.n) continue
      const was = listed(code, dates[i])!
      const now = listed(code, dates[i + 1])!
      const ev = byDay.get(`${code} ${dates[i]}`)
      const set = (xs: number[]) => [...new Set(xs)].sort((x, y) => x - y).join()
      const ok =
        set([...now.keys()].filter((x) => !was.has(x))) === set((ev?.entries ?? []).map((x) => x.asset_id)) &&
        set([...was.keys()].filter((x) => !now.has(x))) === set((ev?.exits ?? []).map((x) => x.asset_id))
      if (!ok) c.problems.push(`${code} ${dates[i]}: the membership change differs from the rebalance listed`)
    }
  }
}

/** The raw inputs behind each constituent: consistent with each other, from one day to the next, with the
 *  components worked out from them, and with the series. */
function attributionInputs(c: Collector, code: string, a: IndexAttribution, s: IndexSeries) {
  const pos = new Map(s.dates.map((d, i) => [d, i]))
  const last = new Map<string, [string, number | null]>()
  for (const day of Object.keys(a.days).sort()) {
    const d = a.days[day]!
    const i = pos.get(day)!
    const recon = d.reconstructed_return
    c.flag(new Set(d.asset_id).size === d.asset_id.length && d.asset_id.every((x) => String(x) in a.assets), `${code} ${day}: an asset id is repeated or unknown`)
    const unpriced = s.unpriced_weight[i]
    c.flag(!differs(unpriced == null ? null : 100 * unpriced, d.unpriced.reduce((t, u) => t + u.weight_pct, 0), K.TOL_WEIGHT_SUM), `${code} ${day}: unpriced weights differ from the series`)
    d.asset_id.forEach((asset, k) => {
      const where = `${code} ${day} #${asset}`
      for (const [what, stored, now, prev] of [
        ['price return', d.price_return[k], d.price_now[k], d.price_prev[k]],
        ['supply change', d.supply_change[k], d.supply_now[k], d.supply_prev[k]],
      ] as const) {
        const want = ratio(now, prev)
        if (differs(stored, want, K.TOL_RATIO * (1 + Math.abs(want ?? 0)))) c.problems.push(`${where}: the ${what} does not follow from its two values`)
      }
      for (const [when, cap, price, supply] of [
        ['now', d.mcap_now[k], d.price_now[k], d.supply_now[k]],
        ['before', d.mcap_prev[k], d.price_prev[k], d.supply_prev[k]],
      ] as const) {
        if (cap != null && price != null && supply != null && differs(cap, price * supply, 0, K.TOL_MARKET_CAP_REL)) c.problems.push(`${where}: market cap is not price x supply ${when}`)
      }
      for (const [kind, prev, now] of [
        ['price', d.price_prev[k], d.price_now[k]],
        ['supply', d.supply_prev[k], d.supply_now[k]],
        ['market cap', d.mcap_prev[k], d.mcap_now[k]],
      ] as const) {
        const key = `${asset}|${kind}`
        const held = last.get(key)
        if (held && held[0] === s.dates[i - 1] && differs(prev, held[1], 0, K.TOL_SAME_VALUE_REL)) c.problems.push(`${where}: the ${kind} before differs from the day before's ${kind}`)
        last.set(key, [day, now ?? null])
      }
      const w = d.weight[k]! / 100
      const pr = d.price_return[k]
      const pc = d.price_component[k]
      if (differs(pc, pr == null ? null : w * pr, K.TOL_PRODUCT)) c.problems.push(`${where}: the price component is not weight x price return`)
      if (differs(d.supply_component[k], pc == null ? null : d.contribution[k]! - pc, K.TOL_PRODUCT)) c.problems.push(`${where}: the supply component is not contribution less price`)
      const growth = ratio(d.mcap_now[k], d.mcap_prev[k])
      if (growth != null && recon != null && differs(d.relative[k], w * (growth - recon), K.TOL_PRODUCT)) c.problems.push(`${where}: the relative contribution does not recompute`)
    })
  }
}

/** Each supply event against the series and the attribution inputs, with its 14-day reversal worked out again
 *  from the exported supplies. */
function eventRows(c: Collector, f: Files) {
  const ev = f.events
  c.flag(ev.reversal_days === K.SUPPLY_REVERSAL_DAYS, `the stored reversal window is ${ev.reversal_days} days, not ${K.SUPPLY_REVERSAL_DAYS}`)
  const threshold = K.SUPPLY_EVENT_THRESHOLD_BP
  const positions = new Map(CODES.map((code) => [code as string, new Map(f.series[code]!.dates.map((d, i) => [d, i]))]))
  const supply = new Map<string, number>() // `${asset}|${date}` -> circulating supply, wherever it is exported
  for (const code of CODES) {
    for (const [day, d] of Object.entries(f.attribution[code]!.days)) {
      const before = f.series[code]!.dates[positions.get(code)!.get(day)! - 1]
      d.asset_id.forEach((asset, k) => {
        for (const [date, value] of [[day, d.supply_now[k]], [before, d.supply_prev[k]]] as const) {
          if (value != null) supply.set(`${asset}|${date}`, value)
        }
      })
    }
  }
  const keys = new Set(ev.events.map(eventKey))
  c.once('supply events', ev.events.map(eventKey))
  const sameDay = new Map<string, number>()
  for (const e of ev.events) sameDay.set(`${e.index_code} ${e.as_of_date}`, (sameDay.get(`${e.index_code} ${e.as_of_date}`) ?? 0) + 1)
  for (const e of ev.events) {
    const tag = `event ${e.index_code} ${e.as_of_date} #${e.asset_id}`
    const s = f.series[e.index_code]!
    const i = positions.get(e.index_code)!.get(e.as_of_date)!
    for (const [what, stored, method] of [['observed gap', e.observed_gap_bp, PRICE], ['residual', e.residual_bp, PRIMARY]] as const) {
      const res = s.methods[method]!.residual[i]
      c.flag(!differs(stored, res == null ? null : -1e4 * res, K.TOL_HEADLINE), `${tag}: the ${what} does not follow from the series`)
    }
    c.flag(e.events_same_day === sameDay.get(`${e.index_code} ${e.as_of_date}`), `${tag}: the same-day count does not recompute`)
    const onDay = f.attribution[e.index_code]!.days[e.as_of_date]
    const k = onDay ? onDay.asset_id.indexOf(e.asset_id) : -1
    if (onDay && k >= 0) {
      const change = onDay.supply_change[k]
      c.flag(!differs(e.prior_weight_pct, onDay.weight[k], 0, 1e-9) && !differs(e.supply_change_pct, change == null ? null : 100 * change, 1e-7, 1e-9), `${tag}: weight or supply change differs from the attribution inputs`)
    } else c.flag(e.prior_weight_pct < K.ATTRIBUTION_WEIGHT_THRESHOLD_PCT, `${tag}: the name is not listed that day, so its weight must be under the threshold`)
    c.flag(e.reverses_within_14d === (e.reversal_date != null), `${tag}: the reversal flag and date disagree`)
    const base = supply.get(`${e.asset_id}|${s.dates[i - 1]}`)
    if (!base) continue
    const limit = K.SUPPLY_REVERSAL_TOLERANCE * Math.abs(e.supply_change_pct / 100)
    const window = s.dates.slice(i + 1, i + K.SUPPLY_REVERSAL_DAYS + 1)
    if (e.reversal_date != null) c.flag(window.includes(e.reversal_date), `${tag}: the reversal date is outside the window`)
    for (const day of window) {
      const now = supply.get(`${e.asset_id}|${day}`)
      const off = now == null || now <= 0 ? null : Math.abs(now / base - 1)
      if (day === e.reversal_date) {
        c.flag(off == null || off <= limit + K.TOL_REVERSAL, `${tag}: supply is not back on the stated reversal date`)
        break
      }
      if (off != null && off <= limit - K.TOL_REVERSAL) {
        c.problems.push(`${tag}: supply is already back on ${day}, so the stored reversal is wrong`)
        break
      }
    }
  }
  // no listed name-day over the threshold may be missing from the events
  for (const code of CODES) {
    for (const [day, d] of Object.entries(f.attribution[code]!.days)) {
      d.asset_id.forEach((asset, k) => {
        const change = d.supply_change[k]
        if (change == null || d.mcap_prev[k] == null) return
        if (Math.abs(((1e4 * d.weight[k]!) / 100) * change) >= threshold + 1e-6 && !keys.has(`${code}|${day}|${asset}`)) c.problems.push(`event ${code} ${day} #${asset}: over the threshold but not listed`)
      })
    }
  }
}

const pctText = (v: number) => signed(v, 4, '%')
const ptsText = (v: number) => signed(v, 4, ' pts')

// ---- 1. the export files against the manifest ------------------------------------------------

export async function checkExportFiles(
  manifest: Manifest,
  bytes: Record<string, Uint8Array>,
  sha: Sha | null,
): Promise<CheckResult> {
  const id = 'files'
  const title = 'Export files'
  if (!sha) {
    return { id, title, status: 'skip', summary: 'This browser context has no SubtleCrypto (it needs https or localhost), so the sha256 of each file cannot be recomputed.', comparisons: [], problems: [] }
  }
  const c = new Collector()
  let total = 0
  for (const [name, entry] of Object.entries(manifest.files).sort()) {
    const data = bytes[name]
    if (!data) {
      c.problems.push(`${name}: missing`)
      continue
    }
    total += data.length
    const got = await sha(data)
    c.flag(got === entry.sha256 && data.length === entry.bytes, `${name}: does not match the manifest sha256`)
    c.comparisons.push({ label: name, recomputed: `${got.slice(0, 16)}…`, stored: `${entry.sha256.slice(0, 16)}…`, match: got === entry.sha256 })
  }
  return c.result(id, title, `${Object.keys(manifest.files).length} files, ${(total / 1e6).toFixed(1)} MB: the sha256 of every file as it was downloaded just now equals the one in manifest.json`)
}

// ---- 2. headline numbers ---------------------------------------------------------------------

export function checkHeadlines(f: Files): CheckResult {
  const c = new Collector()
  for (const code of CODES) {
    const s = f.series[code]
    for (const [method, m] of Object.entries(s.methods)) c.lengths(`${code} ${method}`, s.dates.length, { level: m!.level, residual: m!.residual })
    c.lengths(code, s.dates.length, { published_value: s.published_value, published_return: s.published_return, unpriced_weight: s.unpriced_weight, n_members: s.n_members })
  }
  c.once('reconciliation', f.headlines.reconciliation.map((r) => r.index_code), [...CODES])
  const title = 'Headline numbers'
  for (const [what, listed] of [
    ['decompositions', f.headlines.decompositions], ['reconciliation', f.headlines.reconciliation], ['supply contribution', f.headlines.supply_tailwind],
    ['event summaries', f.headlines.event_summaries], ['rebalance headlines', f.headlines.rebalance],
  ] as const) knownCodes(c, what, listed.map((x) => x.index_code))
  if (c.problems.length) return c.result('headlines', title, '') // the rest assumes the structure is sound
  for (const code of CODES) seriesIdentities(c, code, f.series[code]!)
  for (const d of f.headlines.decompositions) {
    const s = f.series[d.index_code]
    const i0 = s.dates.indexOf(d.start_date)
    const i1 = s.dates.indexOf(d.end_date)
    const lvl = (m: string, i: number) => nn(s.methods[m].level[i])
    const published = 100 * (nn(s.published_value[i1]) / nn(s.published_value[i0]) - 1)
    const price = 100 * (lvl(PRICE, i1) / lvl(PRICE, i0) - 1)
    const plus = 100 * (lvl(PRIMARY, i1) / lvl(PRIMARY, i0) - 1)
    const keep = d.window === 'full'
    const tag = `${d.index_code.toUpperCase()} ${d.window.replace('_', ' ')}`
    c.num(`${tag}: published return`, published, d.published_return_pct, pctText, 1e-6, keep)
    c.num(`${tag}: price-only return`, price, d.price_only_return_pct, pctText, 1e-6, keep)
    c.num(`${tag}: supply`, plus - price, d.supply_points, ptsText, 1e-6, keep)
    c.num(`${tag}: open residual`, published - plus, d.residual_points, ptsText, 1e-6, keep)
  }
  for (const r of f.headlines.reconciliation) {
    const s = f.series[r.index_code]
    const m = s.methods[PRIMARY]
    // returns and residuals are paired day by day: a gap in one and not the other would shift every pair
    if (s.published_return.map((v) => v == null).join() !== m.residual.map((v) => v == null).join()) {
      c.problems.push(`${r.index_code}: published returns and residuals are missing on different days`)
      continue
    }
    const resid = m.residual.filter((v): v is number => v != null)
    const pub = s.published_return.filter((v): v is number => v != null)
    const rec = pub.map((p, i) => p + resid[i])
    const tag = r.index_code.toUpperCase()
    c.num(`${tag}: mean daily error`, 100 * mean(resid.map(Math.abs)), r.mean_abs_daily_error_pp, (v) => `${plain(v, 4)} pp`, 1e-6, true)
    c.num(`${tag}: daily correlation`, corr(rec, pub), r.correlation, (v) => plain(v, 5), 1e-6, true)
    c.num(`${tag}: final level error`, 100 * (m.cumulative_level_residual[m.cumulative_level_residual.length - 1] ?? 0), r.final_level_error_pct, pctText, 1e-6)
    c.num(`${tag}: price-only final level error`, 100 * (s.methods[PRICE].cumulative_level_residual.at(-1) ?? 0), r.price_only_final_level_error_pct, pctText, 1e-6)
  }
  headlineSelections(c, f)
  return c.result('headlines', title, `${f.headlines.decompositions.length} decompositions, the accuracy figures, the supply contribution rate, the event selections and summaries and the rebalance summaries recomputed from the exported series, events and rebalances. Each rebalance's own effect needs the archive`)
}

// ---- 3. attribution by hand ------------------------------------------------------------------

export function checkAttribution(f: Files): CheckResult {
  const c = new Collector()
  let rows = 0
  let days = 0
  for (const code of CODES) {
    const a = f.attribution[code]
    const s = f.series[code]
    const pos = new Map(s.dates.map((d, i) => [d, i]))
    const lv = s.methods[PRIMARY].level
    const threshold = K.ATTRIBUTION_WEIGHT_THRESHOLD_PCT
    c.flag(a.weight_threshold_pct === threshold, `${code}: the stored weight threshold is ${a.weight_threshold_pct}, not ${threshold}`)
    for (const [day, d] of Object.entries(a.days)) {
      days++
      const whole = c.lengths(`${code} ${day}`, d.asset_id.length, {
        weight: d.weight, contribution: d.contribution, relative: d.relative, price_component: d.price_component,
        supply_component: d.supply_component, mcap_now: d.mcap_now, mcap_prev: d.mcap_prev, price_now: d.price_now,
        price_prev: d.price_prev, price_return: d.price_return, supply_change: d.supply_change, supply_now: d.supply_now,
        supply_prev: d.supply_prev,
      })
      // arrays that do not line up cannot be walked: reported, and nothing is built on them
      if (!whole) return c.result('attribution', 'Attribution by hand', '')
      // the pooled tail is recomputed, never taken on trust: it is a bound in another check
      const pooled = tailMembers(s, pos.get(day) as number, d)
      c.flag(d.tail.n === pooled, `${code} ${day}: the tail says ${d.tail.n} names, the member count gives ${pooled}`)
      c.flag(d.weight.every((w) => w >= threshold) && d.tail.weight <= pooled * threshold + 1e-9, `${code} ${day}: weights do not respect the ${threshold}% display threshold`)
      const rec = d.reconstructed_return
      if (rec == null) {
        c.problems.push(`${code} ${day}: no reconstructed return`)
        continue
      }
      const sumC = d.contribution.reduce((x, y) => x + y, 0) + d.tail.contribution
      if (!close(sumC, rec, 1e-9)) c.problems.push(`${code} ${day}: contributions do not sum to the rebuilt return`)
      const i = pos.get(day) as number
      const lo = lv[i - 1]
      const hi = lv[i]
      if (lo == null || hi == null || !close(hi / lo - 1, rec, 1e-8)) c.problems.push(`${code} ${day}: rebuilt return differs from the series level`)
      const weightSum = d.weight.reduce((x, y) => x + y, 0) + d.tail.weight
      const sumR = d.relative.reduce((x, y) => x + y, 0) + d.tail.relative
      if (!close(sumR, rec * (1 - weightSum / 100), 1e-9)) c.problems.push(`${code} ${day}: relative contributions break their identity`)
      d.weight.forEach((w, k) => {
        rows++
        const m0 = d.mcap_prev[k]
        const m1 = d.mcap_now[k]
        if (m0 == null || m1 == null) {
          c.problems.push(`${code} ${day}: constituent ${d.asset_id[k]} lacks market caps`)
          return
        }
        const want = (w / 100) * (m1 / m0 - 1)
        if (!close(d.contribution[k], want, 1e-9, 1e-6)) c.problems.push(`${code} ${day} #${d.asset_id[k]}: contribution differs by hand`)
        const p = d.price_component[k]
        const sp = d.supply_component[k]
        if (p != null && sp != null && !close(p + sp, d.contribution[k], 1e-9)) c.problems.push(`${code} ${day} #${d.asset_id[k]}: price + supply != contribution`)
      })
    }
  }
  for (const code of CODES) attributionInputs(c, code, f.attribution[code]!, f.series[code]!)
  // worked examples shown beside their stored numbers: GRAM's supply cut (see the README), and for
  // each index its largest single contribution and one ordinary day
  const sample = (label: string, code: string, day: string, k: number) => {
    const d = f.attribution[code].days[day]
    if (!d || k < 0) return
    const want = (d.weight[k] / 100) * (nn(d.mcap_now[k]) / nn(d.mcap_prev[k]) - 1)
    const sym = f.attribution[code].assets[String(d.asset_id[k])]?.symbol ?? String(d.asset_id[k])
    c.num(`${label}: ${sym}, ${code.toUpperCase()}, ${day}`, 1e4 * want, 1e4 * d.contribution[k], (v) => signed(v, 2, ' bp'), 1e-5, true)
  }
  const gram = f.attribution.cmc100.days['2024-05-30']
  sample('weight × market-cap growth', 'cmc100', '2024-05-30', gram ? gram.asset_id.indexOf(SAMPLE_ASSET_ID) : -1)
  for (const code of CODES) {
    let best = { day: '', k: -1, v: 0 }
    for (const [day, d] of Object.entries(f.attribution[code].days)) {
      d.contribution.forEach((v, k) => {
        if (Math.abs(v) > Math.abs(best.v)) best = { day, k, v }
      })
    }
    sample('largest single contribution', code, best.day, best.k)
    const mid = Object.keys(f.attribution[code].days).sort()[500]
    sample('an ordinary day', code, mid, 0)
  }
  return c.result('attribution', 'Attribution by hand', `${rows.toLocaleString('en-GB')} constituent-days over ${days.toLocaleString('en-GB')} index-days recomputed from their raw market caps: contribution = weight × (market cap now ÷ before − 1); their prices and supplies agree with those caps, with their returns and from one day to the next`)
}

// ---- 4. supply events ------------------------------------------------------------------------

export function checkEvents(f: Files): CheckResult {
  const c = new Collector()
  let shown = 0
  const threshold = K.SUPPLY_EVENT_THRESHOLD_BP
  c.flag(f.events.threshold_bp === threshold, `the stored event threshold is ${f.events.threshold_bp} bp, not the verifier's ${threshold}`)
  for (const e of f.events.events) {
    const want = (1e4 * e.prior_weight_pct) / 100 * (e.supply_change_pct / 100)
    const ok = close(e.modelled_bp, want, 1e-6, 1e-8) && Math.abs(e.modelled_bp) >= threshold
    if (!ok) c.problems.push(`event ${e.index_code} ${e.as_of_date} ${e.symbol}: modelled impact is off`)
    // found by asset id, never by ticker: CoinMarketCap can rename an asset on every past date
    if (e.asset_id === SAMPLE_ASSET_ID && e.as_of_date === '2024-05-30' && shown++ === 0) {
      c.comparisons.push({ label: `${e.symbol ?? e.asset_id} supply event: weight × supply change`, recomputed: signed(want, 2, ' bp'), stored: signed(e.modelled_bp, 2, ' bp'), match: ok })
    }
  }
  if (f.events.events.every((e) => (CODES as readonly string[]).includes(e.index_code) && f.series[e.index_code]!.dates.indexOf(e.as_of_date) > 0)) eventRows(c, f)
  else c.problems.push("a supply event is dated outside its index's history")
  for (const s of f.headlines.event_summaries) {
    const n = f.events.events.filter((e) => e.index_code === s.index_code).length
    c.flag(n === s.events, `${s.index_code}: ${n} events listed, headline says ${s.events}`)
    c.comparisons.push({ label: `${s.index_code.toUpperCase()} events listed`, recomputed: String(n), stored: String(s.events), match: n === s.events })
  }
  return c.result('events', 'Supply events', `${f.events.events.length} events: each recomputed from its weight and supply change, the series and the exported supplies (14-day reversals included), and each event count matches the headline`)
}

// ---- 5. provenance references ----------------------------------------------------------------

export async function checkProvenance(f: Files, sha: Sha | null): Promise<CheckResult> {
  const c = new Collector()
  const prov = f.provenance
  let hashed = 0
  for (const [rid, ref] of Object.entries(prov.responses)) {
    if (sha) {
      hashed++
      c.flag((await sha(ref.params_json)) === ref.params_hash, `response ${rid}: params_hash is not the hash of params_json`)
    }
    c.flag(ref.http_status === 200 && ref.sha256.length === 64, `response ${rid}: status or sha256 malformed`)
  }
  c.once('provenance dates', Object.keys(prov.dates), [...CODES])
  let refs = 0
  for (const code of CODES) {
    for (const day of Object.keys(f.attribution[code].days)) {
      const entry = prov.dates[code]?.[day]
      if (!entry) {
        c.problems.push(`${code} ${day}: no provenance entry`)
        continue
      }
      for (const id of [...entry[0], ...entry[1]]) {
        refs++
        if (!(String(id) in prov.responses)) c.problems.push(`${code} ${day}: response ${id} is not in provenance.json`)
      }
    }
  }
  c.comparisons.push({ label: 'references that resolve', recomputed: refs.toLocaleString('en-GB'), stored: `${refs.toLocaleString('en-GB')} listed`, match: c.problems.length === 0 })
  return c.result('provenance', 'Provenance references', `${refs.toLocaleString('en-GB')} references resolve to ${Object.keys(prov.responses).length} archived responses${sha ? `; ${hashed} params hashes recomputed` : ''}. These are references only: the response bodies are not published, so they cannot be opened from here`)
}

// ---- 6. error budget -------------------------------------------------------------------------

// ---- rounding limits (checked as part of the error budget) ------------------------------------

type RoundingMeasuresFile = Rounding['indices'][number]['exact_weights']

const twoDecimals = (x: number): boolean => Math.abs(x - Number(x.toFixed(K.ROUNDING_DECIMALS))) <= 1e-9

function roundingMeasures(name: string, residual: number[], weightPart: number[], levelPart: number[], variance: number[]): Record<string, number | string | null> {
  const n = residual.length
  const bound = residual.map((_, i) => weightPart[i]! + levelPart[i]!)
  const size = residual.map(Math.abs)
  const meanSquare = mean(residual.map((x) => x * x))
  const typicalSquare = mean(variance)
  const medianSigma = median(variance.map(Math.sqrt))
  const medianSize = median(size)
  const rmsShare = Math.min(1, typicalSquare / meanSquare)
  const robustShare = Math.min(1, ((K.ROUNDING_NORMAL_MEDIAN * medianSigma) / medianSize) ** 2)
  const share = Math.max(rmsShare, robustShare)
  const within = size.filter((x, i) => x <= bound[i]!).length
  const verdict = share >= K.ROUNDING_EXPLAINS_SHARE && within / n >= K.ROUNDING_EXPLAINS_WITHIN ? 'explains' : share >= K.ROUNDING_PARTLY_SHARE ? 'partly' : 'does_not'
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
  return {
    name,
    days: n,
    within,
    outside: n - within,
    rms_residual_bp: 1e4 * Math.sqrt(meanSquare),
    rms_typical_bp: 1e4 * Math.sqrt(typicalSquare),
    rms_share: rmsShare,
    median_abs_residual_bp: 1e4 * medianSize,
    median_typical_bp: 1e4 * medianSigma,
    robust_share: robustShare,
    share,
    guaranteed_unexplained: sum(size.map((x, i) => Math.max(0, x - bound[i]!))) / sum(size),
    rms_left_bp: 1e4 * Math.sqrt(Math.max(0, meanSquare - typicalSquare)),
    bound_min_bp: 1e4 * Math.min(...bound),
    bound_median_bp: 1e4 * median(bound),
    bound_max_bp: 1e4 * Math.max(...bound),
    level_bound_median_bp: 1e4 * median(levelPart),
    weight_bound_median_bp: 1e4 * median(weightPart),
    lag1_residual: n > 2 ? corr(residual.slice(0, -1), residual.slice(1)) : null,
    verdict,
  }
}

function measuresDiffer(stored: RoundingMeasuresFile, own: Record<string, number | string | null>): string[] {
  const held = stored as unknown as Record<string, number | string | null>
  return Object.entries(own)
    .filter(([key, want]) => {
      const got = held[key]
      return typeof want === 'number' && typeof got === 'number' ? !close(got, want, K.TOL_ROUNDING) : got !== want
    })
    .map(([key]) => key)
}

/** The rounding bounds, rebuilt from the exported levels, listed constituents and residuals. The pooled names'
 *  two daily sums can only be constrained. */
function roundingProblems(c: Collector, f: Files) {
  const limits = f.rounding
  const halfW = K.ROUNDING_HALF_WEIGHT_PP / 100
  c.flag(
    [limits.method, limits.exact_method].join() === K.ROUNDING_METHODS.join() && limits.half_unit_level === K.ROUNDING_HALF_LEVEL && limits.half_unit_weight_pp === K.ROUNDING_HALF_WEIGHT_PP,
    "rounding: the method or the half units are not the verifier's",
  )
  const levels = CODES.flatMap((k) => f.series[k].published_value.filter((v): v is number => v != null))
  const weightRows = f.conformance.members.reduce((n, m) => n + m.counts.reduce((a, b) => a + b, 0), 0)
  c.flag(
    limits.precision.decimals === K.ROUNDING_DECIMALS && limits.precision.level_values === levels.length && limits.precision.weight_values === weightRows && levels.every(twoDecimals),
    'rounding: the published precision does not hold for the exported levels and counts',
  )
  if (!c.once('rounding indices', limits.indices.map((i) => i.index_code), [...CODES])) return
  for (const ix of limits.indices) {
    const code = ix.index_code
    const s = f.series[code]!
    const tag = `rounding ${code}`
    const [primary, exact] = K.ROUNDING_METHODS.map((m) => s.methods[m]!.residual)
    const at = primary!.map((v, i) => (v != null && i > 0 ? i : -1)).filter((i) => i >= 0)
    c.flag(ix.launch_date === K.LAUNCH_DATES[code], `${tag}: the launch date is not the verifier's`)
    if (ix.dates.join() !== at.map((i) => s.dates[i]).join()) {
      c.problems.push(`${tag}: the days are not the days with a residual`)
      continue
    }
    if (!c.lengths(tag, at.length, { bound_bp: ix.bound_bp, typical_bp: ix.typical_bp, tail_sum_abs_growth: ix.tail_sum_abs_growth, tail_sum_sq_growth: ix.tail_sum_sq_growth })) continue
    const weightPart: number[] = []
    const levelPart: number[] = []
    const weightVar: number[] = []
    const levelVar: number[] = []
    at.forEach((i, k) => {
      const when = s.dates[i]!
      const day = f.attribution[code]!.days[when]!
      c.flag(day.weight.every(twoDecimals), `${tag} ${when}: a listed weight has more than two decimals`)
      const growth = day.mcap_now.map((now, j) => nn(now) / nn(day.mcap_prev[j]) - 1)
      const pooled = day.tail.n
      const total = ix.tail_sum_abs_growth[k]!
      const squares = ix.tail_sum_sq_growth[k]!
      // the export lets a reader constrain the two pooled sums, not rebuild their values
      const possible =
        pooled === 0
          ? total === 0 && squares === 0
          : total >= 0 &&
            (total ** 2 / pooled) * (1 - 1e-8) - 1e-18 <= squares &&
            squares <= total ** 2 * (1 + 1e-8) + 1e-18 &&
            Math.abs(day.tail.contribution) <= (K.ATTRIBUTION_WEIGHT_THRESHOLD_PCT / 100) * total + 1e-12
      c.flag(possible, `${tag} ${when}: the pooled names' sums cannot be right`)
      const now = nn(s.published_value[i])
      const before = nn(s.published_value[i - 1])
      const published = now / before - 1
      const h = K.ROUNDING_HALF_LEVEL
      levelPart.push(Math.max((now + h) / (before - h) - 1 - published, published - ((now - h) / (before + h) - 1)))
      levelVar.push((h ** 2 / 3) * (1 / before ** 2 + now ** 2 / before ** 4))
      weightPart.push(halfW * (growth.reduce((a, g) => a + Math.abs(g), 0) + total))
      weightVar.push((halfW ** 2 / 3) * (growth.reduce((a, g) => a + g * g, 0) + squares))
    })
    const bound = at.map((_, k) => weightPart[k]! + levelPart[k]!)
    const variance = at.map((_, k) => weightVar[k]! + levelVar[k]!)
    for (const [what, stored, own] of [
      ['worst-case bound', ix.bound_bp, bound.map((v) => 1e4 * v)],
      ['typical spread', ix.typical_bp, variance.map((v) => 1e4 * Math.sqrt(v))],
    ] as const) {
      const off = ix.dates.filter((_, k) => Math.abs(stored[k]! - own[k]!) > K.TOL_ROUNDING)
      c.flag(!off.length, `${tag} ${off[0]}: the ${what} does not recompute (${off.length} days)`)
    }
    const residual = at.map((i) => nn(primary![i]))
    const launch = K.LAUNCH_DATES[code]!
    const subsets: [string, (d: string) => boolean][] = [
      ['all', () => true],
      ['back_filled', (d) => d < launch],
      ['live', (d) => d >= launch],
      ['without_outlier_days', (d) => !K.ROUNDING_OUTLIER_DAYS.includes(d)],
    ]
    const wanted = subsets.map(([name, keep]) => [name, ix.dates.map((d, k) => (keep(d) ? k : -1)).filter((k) => k >= 0)] as const).filter(([, ks]) => ks.length)
    if (ix.measures.map((m) => m.name).join() !== wanted.map(([name]) => name).join()) {
      c.problems.push(`${tag}: the sets of days measured are not the expected ones`)
      continue
    }
    wanted.forEach(([name, ks], j) => {
      const own = roundingMeasures(name, ks.map((k) => residual[k]!), ks.map((k) => weightPart[k]!), ks.map((k) => levelPart[k]!), ks.map((k) => variance[k]!))
      const wrong = measuresDiffer(ix.measures[j]!, own)
      c.flag(!wrong.length, `${tag} ${name}: ${wrong.join(', ')} does not recompute`)
      if (name === 'all') c.num(`${code.toUpperCase()}: days within the worst-case rounding bound`, own.within as number, ix.measures[j]!.within, (v) => plain(v, 0), 0, true)
    })
    const outside = ix.dates.map((d, k) => [d, 1e4 * residual[k]!, 1e4 * bound[k]!] as const).filter((_, k) => Math.abs(residual[k]!) > bound[k]!)
    c.flag(
      ix.outside.map((d) => d.date).join() === outside.map((o) => o[0]).join() && ix.outside.every((d, k) => close(d.residual_bp, outside[k]![1], K.TOL_ROUNDING) && close(d.bound_bp, outside[k]![2], K.TOL_ROUNDING)),
      `${tag}: the days outside the bound do not recompute`,
    )
    const both = at.map((i, k) => (exact![i] != null ? k : -1)).filter((k) => k >= 0)
    const second = roundingMeasures('all', both.map((k) => nn(exact![at[k]!])), both.map(() => 0), both.map((k) => levelPart[k]!), both.map((k) => levelVar[k]!))
    const wrong = measuresDiffer(ix.exact_weights, second)
    c.flag(!wrong.length, `${tag} computed weights: ${wrong.join(', ')} does not recompute`)
  }
}

export function checkBudget(f: Files): CheckResult {
  const c = new Collector()
  const b = f.budget
  let whole = c.once('budget shares', b.shares.map((x) => x.index_code), [...CODES])
  whole = c.once('budget regimes', b.regimes.map((x) => x.index_code), [...CODES]) && whole
  whole = c.once('reconciliation', f.headlines.reconciliation.map((r) => r.index_code), [...CODES]) && whole
  whole = c.lengths('divisor', b.divisor.dates.length, { divisor: b.divisor.divisor }) && whole
  if (!whole) return c.result('budget', 'Error budget', '')
  for (const sh of b.shares) {
    const s = f.series[sh.index_code]
    const n = s.dates.length - 1
    const lvl = (m: string, i: number) => nn(s.methods[m].level[i])
    const lPub = Math.log(nn(s.published_value[n]) / nn(s.published_value[0]))
    const lPrice = Math.log(lvl(PRICE, n) / lvl(PRICE, 0))
    const lPlus = Math.log(lvl(PRIMARY, n) / lvl(PRIMARY, 0))
    const lExact = Math.log(lvl(EXACT, n) / lvl(EXACT, 0))
    const total = lPub - lPrice
    const tag = sh.index_code.toUpperCase()
    const share = (v: number) => `${plain(100 * v, 2)}%`
    c.num(`${tag}: supply share of the price-only drift`, (lPlus - lPrice) / total, sh.supply_share, share, 1e-6, true)
    c.num(`${tag}: unpriced + rounding share`, (lExact - lPlus) / total, sh.unpriced_share + sh.rounding_share, share, 1e-6)
    c.num(`${tag}: unexplained share`, (lPub - lExact) / total, sh.unexplained_share, share, 1e-6)
    c.num(`${tag}: shares sum to`, 1, sh.supply_share + sh.unpriced_share + sh.rounding_share + sh.unexplained_share, (v) => plain(v, 6), 1e-9)
    const hl = f.headlines.reconciliation.find((r) => r.index_code === sh.index_code)
    if (hl) c.num(`${tag}: price-only level error equals headlines.json`, sh.baseline_level_error_pct, hl.price_only_final_level_error_pct, pctText, 1e-6)
    c.num(`${tag}: level error after every step`, 100 * (s.methods[EXACT].cumulative_level_residual.at(-1) ?? 0), sh.level_error_exact_weights_pct, (v) => signed(v, 4, '%'), 1e-6, true)
  }
  for (const rg of b.regimes) {
    const s = f.series[rg.index_code]
    const tag = rg.index_code.toUpperCase()
    const res = s.methods[PRIMARY].residual
    c.flag(rg.dates.length === s.dates.length - 1 && rg.dates.every((d, i) => d === s.dates[i + 1]), `${tag}: residual dates differ from the series`)
    c.flag(rg.residual_bp.every((v, i) => v != null && res[i + 1] != null && close(v, 1e4 * (res[i + 1] as number), 1e-6)), `${tag}: residual_bp differs from the series residual`)
    const arr = rg.residual_bp.map(nn)
    const launch = K.LAUNCH_DATES[rg.index_code]!
    c.flag(rg.launch_date === launch, `${rg.index_code}: the stored launch date is ${rg.launch_date}, not ${launch}`)
    const cut = rg.dates.findIndex((d) => d >= launch)
    for (const [label, seg, st] of [['back-filled', arr.slice(0, cut), rg.back_filled], ['live', arr.slice(cut), rg.live]] as const) {
      const a = seg.map((v) => Math.abs(v) / 100)
      c.num(`${tag} ${label}: mean daily error`, mean(a), st.mean_abs_daily_error_pp, (v) => `${plain(v, 4)} pp`, 1e-6, true)
      c.num(`${tag} ${label}: median`, median(a), st.median_abs_daily_error_pp, (v) => `${plain(v, 4)} pp`, 1e-6)
      c.num(`${tag} ${label}: 95th percentile`, percentile(a, 95), st.p95_abs_daily_error_pp, (v) => `${plain(v, 4)} pp`, 1e-6)
      c.flag(a.length === st.days, `${tag} ${label}: day count does not recompute`)
    }
    c.num(`${tag}: live ÷ back-filled`, rg.live.mean_abs_daily_error_pp / rg.back_filled.mean_abs_daily_error_pp, rg.live_over_backfilled, (v) => `${plain(v, 2)}×`, 1e-9)
    c.num(`${tag}: lag-1 residual autocorrelation`, corr(arr.slice(0, -1), arr.slice(1)), rg.residual_lag1_autocorrelation, (v) => plain(v, 3), 1e-6)
  }
  const d = b.divisor
  c.lengths('divisor', d.dates.length, { divisor: d.divisor, month_start: d.month_start, rel_to_month_start_bp: d.rel_to_month_start_bp })
  c.flag(
    JSON.stringify(d.month_profile_bp.map((p) => (p.length === 2 ? p[0] : null))) === JSON.stringify(K.DIVISOR_PROFILE_DAYS),
    'divisor: the month profile is not one entry for each of the expected days',
  )
  const dv = d.divisor.map((v) => (v == null ? NaN : v))
  const first = d.dates.map((x) => x.endsWith('-01'))
  c.flag(first.every((v, i) => v === d.month_start[i]), 'divisor: month_start flags do not match the dates')
  let anchor = dv[0]
  const rel = dv.map((v, i) => {
    if (first[i]) anchor = v
    return 1e4 * (v / anchor - 1)
  })
  c.flag(rel.every((r, i) => d.rel_to_month_start_bp[i] != null && close(r, d.rel_to_month_start_bp[i] as number, 1e-6)), 'divisor: rel_to_month_start_bp does not recompute')
  const step = dv.slice(1).map((v, i) => Math.log(v / dv[i]))
  const on = step.filter((_, i) => first[i + 1])
  const off = step.filter((_, i) => !first[i + 1])
  const bpText = (v: number) => signed(v, 3, ' bp')
  c.num('CMC20 divisor: mean daily change inside a month', 1e4 * mean(off), d.mean_daily_change_bp_other_days, bpText, 1e-6, true)
  c.num('CMC20 divisor: mean change on the 1st', 1e4 * mean(on), d.mean_daily_change_bp_on_first, bpText, 1e-6, true)
  c.num('CMC20 divisor: drift inside months, summed', 100 * off.reduce((x, y) => x + y, 0), d.sum_change_pct_other_days, pctText, 1e-6)
  c.num('CMC20 divisor: jumps on the 1st, summed', 100 * on.reduce((x, y) => x + y, 0), d.sum_change_pct_on_first, pctText, 1e-6)
  for (const [day, got] of d.month_profile_bp) {
    const xs = rel.filter((_, i) => Number(d.dates[i].slice(8, 10)) === day)
    c.flag(close(got, mean(xs), 1e-6), `divisor: month profile day ${day} does not recompute`)
  }
  roundingProblems(c, f)
  return c.result('budget', 'Error budget', 'supply share, accuracy by regime, the CMC20 divisor sawtooth and the rounding limits recomputed from the exported files')
}

// ---- 7. conformance --------------------------------------------------------------------------

// ---- selection boundaries (checked as part of the methodology conformance) --------------------

type BoundarySetFile = Boundaries['sets'][number]
type BoundaryDateFile = BoundarySetFile['dates'][number]
type BoundaryMissFile = BoundarySetFile['misses'][number]
type BandFile = BoundarySetFile['summary']['monthly_events']

const fromCut = (position: number, cutoff: number): number => (position <= cutoff ? cutoff - position + 1 : position - cutoff)

/** The distances of every name that could have been a miss of this direction at that rebalance. */
function boundaryPool(direction: string, d: BoundaryDateFile): number[] {
  const skipped = new Set(d.not_taken)
  const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i)
  const positions = direction === 'replica_only' ? range(1, d.cutoff_position).filter((e) => !skipped.has(e)) : [...d.not_taken, ...range(d.cutoff_position + 1, d.eligible)]
  return positions.map((e) => fromCut(e, d.cutoff_position))
}

interface OwnBand {
  band: number
  misses: number
  within: number
  share: number | null
  chance: number | null
}

function boundaryBand(width: number, misses: BoundaryMissFile[], dates: Map<string, BoundaryDateFile>): OwnBand {
  const within = misses.filter((m) => m.distance != null && m.distance <= width).length
  const chances = misses.map((m) => {
    const names = boundaryPool(m.direction, dates.get(m.date)!)
    return names.filter((x) => x <= width).length / names.length
  })
  const n = misses.length
  return { band: width, misses: n, within, share: n ? within / n : null, chance: n ? mean(chances) : null }
}

const bandMatches = (stored: BandFile, own: OwnBand): boolean =>
  stored.band === own.band && stored.misses === own.misses && stored.within === own.within && !differs(stored.share, own.share, K.TOL_RATIO) && !differs(stored.chance_share, own.chance, K.TOL_RATIO)

function boundarySummary(c: Collector, tag: string, code: string, s: BoundarySetFile, dates: Map<string, BoundaryDateFile>, monthly: Set<string>) {
  const got = s.summary
  const misses = s.misses
  const widths = K.BOUNDARY_BANDS[code]!
  const w = widths[0]!
  c.flag(got.bands.length === widths.length && widths.every((width, i) => bandMatches(got.bands[i]!, boundaryBand(width, misses, dates))), `${tag}: the shares within the bands do not recompute`)
  c.flag(
    Object.keys(got.by_direction).sort().join() === 'published_only,replica_only' && Object.entries(got.by_direction).every(([d, b]) => bandMatches(b!, boundaryBand(w, misses.filter((m) => m.direction === d), dates))),
    `${tag}: the shares by direction do not recompute`,
  )
  c.flag(bandMatches(got.monthly_events, boundaryBand(w, misses.filter((m) => monthly.has(m.date)), dates)), `${tag}: the figures for the dates with a membership change do not recompute`)
  const ranked = misses.filter((m) => m.distance != null)
  const distances = ranked.map((m) => m.distance!).sort((a, b) => a - b)
  const percentiles = ranked.map((m) => {
    const names = boundaryPool(m.direction, dates.get(m.date)!)
    return (names.filter((x) => x < m.distance!).length + 0.5 * names.filter((x) => x === m.distance).length) / names.length
  })
  for (const [what, stored, own] of [
    ['median distance', got.median_distance, distances.length ? median(distances) : null],
    ['median percentile', got.median_percentile, percentiles.length ? median(percentiles) : null],
  ] as const) {
    c.flag(!differs(stored, own, K.TOL_RATIO), `${tag}: the ${what} does not recompute`)
  }
  c.flag(got.unranked === misses.length - ranked.length && got.max_distance === (distances.at(-1) ?? null), `${tag}: the unranked count or the largest distance does not recompute`)
  const edges: [number, number | null][] = [[1, w], [w + 1, 2 * w], [2 * w + 1, 5 * w], [5 * w + 1, null]]
  const own = edges.map(([lo, hi]) => [hi == null ? `over ${lo - 1}` : `${lo} to ${hi}`, lo, hi, distances.filter((d) => d >= lo && (hi == null || d <= hi)).length])
  c.flag(JSON.stringify(got.histogram.map((b) => [b.label, b.low, b.high, b.count])) === JSON.stringify(own), `${tag}: the distance histogram does not recompute`)
  const assets = new Map<number, boolean[]>()
  for (const m of misses) assets.set(m.asset_id, [...(assets.get(m.asset_id) ?? []), m.distance != null && m.distance <= w])
  const top = [...assets.keys()].sort((a, b) => assets.get(b)!.length - assets.get(a)!.length || a - b)[0] ?? null
  const others = [...assets].filter(([a]) => a !== top).flatMap(([, flags]) => flags)
  c.flag(
    got.distinct_assets === assets.size &&
      got.distinct_assets_all_inside === [...assets.values()].filter((v) => v.every(Boolean)).length &&
      got.most_frequent_asset_id === top &&
      got.without_most_frequent_misses === others.length &&
      got.without_most_frequent_within === others.filter(Boolean).length,
    `${tag}: the figures by distinct asset do not recompute`,
  )
  const main = boundaryBand(w, misses, dates)
  const verdict = main.share == null || main.chance == null || main.share <= main.chance || main.share < K.BOUNDARY_PARTLY_SHARE ? 'not_supported' : main.share >= K.BOUNDARY_SUPPORTED_SHARE ? 'supported' : 'partly_supported'
  c.flag(got.verdict === verdict, `${tag}: the verdict is ${got.verdict} but the figures give ${verdict}`)
}

/** How far from the cutoff the selection misses sit, held to the other exported files and recomputed. */
function boundaryProblems(c: Collector, f: Files) {
  const bounds = f.boundaries
  const cf = f.conformance
  c.flag(bounds.rank_stamp_offset === K.RANK_STAMP_OFFSET && bounds.comparison_offset === K.COMPARISON_OFFSET, "boundaries: the pairing or its comparison pairing is not the verifier's")
  if (!c.once('boundary sets', bounds.sets.map((s) => `${s.index_code} ${s.rule} ${s.variant}`), K.BOUNDARY_SETS.map((x) => x.join(' ')))) return
  const changed = new Set(bounds.tag_changed_asset_ids)
  // the ranked listing behind each rebalance, as alignment.json holds it (the top 100 by rank)
  const listedCaps = new Map(f.alignment.dates.map((d) => [d.stamp_date, new Map(d.asset_id.map((a, i) => [a, d.listing_mcap[i]]))]))
  const seen = new Map<string, { rank: number | null; cap: number | null }>()
  for (const s of bounds.sets) {
    const code = s.index_code
    const size = K.INDEX_SIZE[code]!
    const tag = `boundaries ${code} ${s.rule} ${s.variant}`
    const days = f.series[code]!.dates
    const rebalances = [days[0], ...days.slice(1).filter((d) => d.endsWith('-01'))]
    if (s.dates.map((d) => d.date).join() !== rebalances.join()) {
      c.problems.push(`${tag}: the dates are not the index's rebalances`)
      continue
    }
    const dates = new Map(s.dates.map((d) => [d.date, d]))
    c.once(`${tag} misses`, s.misses.map((m) => `${m.date} ${m.asset_id} ${m.direction}`))
    if (s.misses.some((m) => !dates.has(m.date) || (m.direction !== 'published_only' && m.direction !== 'replica_only'))) {
      c.problems.push(`${tag}: a miss has an unknown date or direction`)
      continue
    }
    c.once(`${tag} positions`, s.misses.filter((m) => m.position != null).map((m) => `${m.date} ${m.position}`))
    const members = cf.members.find((m) => m.index_code === code)!
    const counts = new Map(members.dates.map((d, i) => [d, members.counts[i]]))
    const broken = s.dates.find(
      (d) =>
        d.n_published !== counts.get(d.date) ||
        d.not_taken.join() !== [...new Set(d.not_taken)].sort((a, b) => a - b).join() ||
        d.not_taken.some((p) => !(p >= 1 && p < d.cutoff_position)) ||
        d.cutoff_position !== size + d.not_taken.length ||
        !(d.cutoff_position <= d.eligible && d.eligible <= K.LISTING_ROWS),
    )
    if (broken) {
      c.problems.push(`${tag} ${broken.date}: the cutoff, eligible or published count does not hold`)
      continue
    }
    const idsOn = (day: string, direction: string) => new Set(s.misses.filter((m) => m.date === day && m.direction === direction).map((m) => m.asset_id))
    const unpriced = new Map<string, Set<number>>()
    if (s.rule === 'replica') {
      const variant = f.replica.variants.find((v) => v.index_code === code && v.variant === s.variant)!
      const windows = new Map(variant.windows.map((w) => [w.date, w]))
      for (const day of dates.keys()) {
        const w = windows.get(day)
        c.flag(!!w && idsOn(day, 'published_only').size === w.published_n - w.overlap && idsOn(day, 'replica_only').size === w.basket - w.overlap, `${tag} ${day}: the miss counts differ from replica.json's overlap`)
      }
      for (const g of f.replica.gaps) if (g.index_code === code) unpriced.set(g.date, (unpriced.get(g.date) ?? new Set()).add(g.asset_id))
      if (s.variant === 'pure') {
        const baseline = f.ablation.indices.find((i) => i.index_code === code)!.references.find((r) => r.id === 'baseline')!
        const books = new Map((baseline.baskets ?? []).map((b) => [b.date, b]))
        for (const [day, d] of dates) {
          const book = books.get(day)
          c.flag(
            !!book &&
              book.unpriceable.length === d.not_taken.length &&
              book.asset_ids.at(-1) === d.cutoff_asset_id &&
              [...idsOn(day, 'replica_only')].every((a) => book.asset_ids.includes(a)) &&
              ![...idsOn(day, 'published_only')].some((a) => book.asset_ids.includes(a)),
            `${tag} ${day}: differs from the baseline basket in ablation.json`,
          )
        }
      }
    } else {
      c.flag(!s.dates.some((d) => d.not_taken.length), `${tag}: the audit rule passes over no name`)
      const later = new Map(cf.pairing_comparison.selection.find((x) => x.index_code === code)!.dates.map((x) => [x.date, x]))
      for (const sd of cf.selection.find((x) => x.index_code === code)!.dates) {
        const mine = new Map(s.misses.filter((m) => m.date === sd.date).map((m) => [`${m.direction} ${m.asset_id}`, m]))
        const listed = new Map([...sd.missed.map((r) => [`replica_only ${r.asset_id}`, r] as const), ...sd.extra.map((r) => [`published_only ${r.asset_id}`, r] as const)])
        if (mine.size !== listed.size || [...listed].some(([k, r]) => !mine.has(k) || mine.get(k)!.listing_rank !== r.rank || mine.get(k)!.symbol !== r.symbol)) {
          c.problems.push(`${tag} ${sd.date}: the misses differ from conformance.json's lists`)
          continue
        }
        const after = later.get(sd.date)
        if (!after) continue
        const still = new Set([...after.missed.map((r) => `replica_only ${r.asset_id}`), ...after.extra.map((r) => `published_only ${r.asset_id}`)])
        c.flag([...mine].every(([k, m]) => m.also_a_miss_a_day_later === still.has(k)), `${tag} ${sd.date}: the day-later flag differs from the comparison`)
      }
    }

    for (const m of s.misses) {
      const d = dates.get(m.date)!
      const where = `${tag} ${m.date} asset ${m.asset_id}`
      const takenSide = m.direction === 'replica_only'
      if (m.position != null) {
        const above = m.position <= d.cutoff_position && !d.not_taken.includes(m.position)
        c.flag(
          m.position >= 1 && m.position <= d.eligible && m.listing_rank != null && m.position <= m.listing_rank && m.listing_rank <= K.LISTING_ROWS && above === takenSide,
          `${where}: the position does not fit its direction, rank or cutoff`,
        )
      } else if (takenSide) c.problems.push(`${where}: a name the rule takes has no position`)
      const own = m.position == null ? null : fromCut(m.position, d.cutoff_position)
      c.flag(m.distance === own && m.inside === (own != null && own <= K.BOUNDARY_BANDS[code]![0]!), `${where}: the distance or the inside flag does not recompute`)
      const share = m.market_cap == null || !d.cutoff_market_cap ? null : m.market_cap / d.cutoff_market_cap
      c.flag(!differs(m.cap_ratio, share, 0, K.TOL_MARKET_CAP_REL), `${where}: the market-cap ratio does not recompute`)
      const reason =
        m.position == null
          ? m.listing_rank == null ? 'listing_gap' : 'excluded_tag'
          : (!takenSide && unpriced.get(m.date)?.has(m.asset_id)) || (takenSide && !!unpriced.get(m.date)?.size && m.position > size)
            ? 'no_market_cap'
            : changed.has(m.asset_id)
              ? 'tag_change'
              : takenSide && d.n_published < size
                ? 'short_published_basket'
                : takenSide && K.OBSERVED_EXCLUDED_IDS[code]!.includes(m.asset_id) ? 'observed_exclusion' : 'unexplained'
      c.flag(m.reason === reason, `${where}: the reason ${m.reason} does not follow from the files`)
      c.flag(!(s.variant === 'observed' && takenSide && K.OBSERVED_EXCLUDED_IDS[code]!.includes(m.asset_id)), `${where}: the observed variant cannot take a name it removes`)
    }
    // one listing, one rank and one market cap for a name, whichever set it appears in
    const caps: [string, number, number | null, number | null][] = [
      ...s.dates.map((d): [string, number, number | null, number | null] => [d.date, d.cutoff_asset_id, d.cutoff_market_cap, null]),
      ...s.misses.map((m): [string, number, number | null, number | null] => [m.date, m.asset_id, m.market_cap, m.listing_rank]),
    ]
    for (const [day, asset, cap, rank] of caps) {
      const held = listedCaps.get(day)?.get(asset)
      c.flag(held == null || cap == null || close(cap, held, 0, K.TOL_MARKET_CAP_REL), `${tag} ${day} asset ${asset}: market cap differs from alignment.json`)
      const before = seen.get(`${day} ${asset}`) ?? { rank: null, cap: null }
      c.flag(
        !(rank != null && before.rank != null && rank !== before.rank) && !(cap != null && before.cap != null && !close(cap, before.cap, 0, K.TOL_SAME_VALUE_REL)),
        `${tag} ${day} asset ${asset}: rank or market cap differs between sets`,
      )
      seen.set(`${day} ${asset}`, { rank: rank ?? before.rank, cap: cap ?? before.cap })
    }
    const monthly = new Set(f.rebalances.events.filter((e) => e.index_code === code && e.kind === 'monthly').map((e) => e.effective_date))
    boundarySummary(c, tag, code, s, dates, monthly)
  }
}

export function checkConformance(f: Files): CheckResult {
  const c = new Collector()
  const cf = f.conformance
  const rows = new Map(cf.rows.map((r) => [r.id, r]))
  c.once('conformance rows', cf.rows.map((r) => r.id), Object.keys(K.RULES))
  const grades = new Map<string, string>() // worked out here, from the recomputed value and this verifier's own limits
  const texts = K.threshold_texts(1 + f.series.cmc100!.dates.slice(1).filter((d) => d.endsWith('-01')).length)
  const regrade = (id: string, value: number, numerator?: number, denominator?: number) => {
    const row = rows.get(id)
    if (!row) return c.problems.push(`${id}: row missing`)
    c.num(`${row.rule} (${row.value_text})`, value, row.value, (v) => plain(v, 4), 1e-9, true)
    // a stored count must be the recomputed one; a rule that has no counts must store none
    for (const [what, stored, own] of [['numerator', row.numerator, numerator ?? null], ['denominator', row.denominator, denominator ?? null]] as const) {
      c.flag(stored == null ? own == null : own != null && close(stored, own, 1e-9), `${id}: ${what} does not recompute`)
    }
    c.flag(row.threshold === texts[id], `${id}: the sentence describing the limits is not the one the limits give`)
    const [passAt, partialAt, higher] = K.RULES[id]!
    c.flag(row.pass_at === passAt && row.partial_at === partialAt && row.higher_is_better === higher, `${id}: the stored grading limits differ from the verifier's`)
    const want = higher ? (value >= passAt ? 'pass' : value >= partialAt ? 'partial' : 'mismatch') : value <= passAt ? 'pass' : value <= partialAt ? 'partial' : 'mismatch'
    grades.set(id, want)
    if (row.result !== want) c.problems.push(`${id}: graded ${row.result} but the number grades ${want}`)
  }
  const s = f.series
  regrade('base_level', Math.max(...CODES.map((k) => Math.abs((s[k].published_value[0] ?? 0) - 100))))

  for (const [what, listed] of [['rebalances', cf.rebalances], ['weights', cf.weights], ['members', cf.members], ['selection', cf.selection]] as const) {
    c.once(`conformance ${what}`, listed.map((x) => x.index_code), [...CODES])
  }
  const codesOk = [cf.rebalances, cf.weights, cf.members, cf.selection].every((listed) => listed.map((x) => x.index_code).sort().join() === [...CODES].sort().join())
  if (!codesOk) return c.result('conformance', 'Methodology conformance', '')
  knownCodes(c, 'rebalance events', f.rebalances.events.map((e) => e.index_code))
  if (f.rebalances.events.some((e) => !(CODES as readonly string[]).includes(e.index_code) || f.series[e.index_code]!.dates.indexOf(e.effective_date) < 1)) {
    c.problems.push("a rebalance event is dated outside its index's history")
    return c.result('conformance', 'Methodology conformance', '')
  }
  rebalanceFile(c, f)
  const reb = new Map(cf.rebalances.map((r) => [r.index_code, r]))
  let num = 0
  let den = 0
  for (const k of CODES) {
    const r = reb.get(k)!
    const starts = s[k].dates.slice(1).filter((d) => d.endsWith('-01'))
    c.flag(JSON.stringify(r.month_starts) === JSON.stringify(starts), `${k}: month starts differ from the series dates`)
    const events = f.rebalances.events.filter((e) => e.index_code === k)
    const J = JSON.stringify
    c.flag(J(r.membership_change_dates) === J(events.filter((e) => e.effective_date.endsWith('-01')).map((e) => e.effective_date)), `${k}: membership changes differ from rebalances.json`)
    c.flag(J(r.other_membership_change_dates) === J(events.filter((e) => !e.effective_date.endsWith('-01')).map((e) => e.effective_date)), `${k}: intraperiod membership changes differ from rebalances.json`)
    num += k === 'cmc100' ? r.membership_change_dates.length : r.units_change_dates.length
    den += r.month_starts.length
  }
  const twenty = reb.get('cmc20')!
  const onFirst = twenty.units_change_dates.length / twenty.month_starts.length
  const offFirst = twenty.other_units_change_dates.length > 0
  c.flag(
    close(onFirst, f.budget.divisor.units_changed_share_on_first, 1e-9) && offFirst === f.budget.divisor.units_changed_share_other_days > 0,
    'cmc20: units-change dates disagree with budget.json',
  )
  regrade('rebalance_on_first', num / den, num, den)

  const wc = new Map(cf.weights.map((w) => [w.index_code, w]))
  let worst = 0
  for (const k of CODES) {
    const w = wc.get(k)!
    if (JSON.stringify(w.dates) !== JSON.stringify(s[k].dates)) {
      c.problems.push(`${k}: weight dates differ from the series`)
      continue
    }
    c.lengths(`${k} weights`, w.dates.length, { max_abs_dev_pp: w.max_abs_dev_pp, max_weight_pct: w.max_weight_pct })
    worst = Math.max(worst, ...w.max_abs_dev_pp.filter((v): v is number => v != null))
    const attr = f.attribution[k]
    for (let i = 1; i < w.dates.length; i++) {
      const day = attr.days[w.dates[i]]
      if (!day || w.max_weight_pct[i - 1] == null) continue
      if (!close(Math.max(...day.weight), w.max_weight_pct[i - 1] as number, 1e-9)) {
        c.problems.push(`${k} ${w.dates[i]}: top weight differs from attribution`)
        break
      }
    }
  }
  regrade('weights_market_cap', worst)

  const mc = new Map(cf.members.map((m) => [m.index_code, m]))
  for (const k of CODES) {
    const m = mc.get(k)!
    if (!c.lengths(`${k} member counts`, m.dates.length, { counts: m.counts })) continue
    c.flag(JSON.stringify(m.dates) === JSON.stringify(s[k].dates), `${k}: member-count dates differ from the series`)
    // the series' n_members is the count behind the PREVIOUS day's weights
    c.flag(s[k].n_members.slice(1).every((n, i) => n == null || n === m.counts[i]), `${k}: member counts disagree with the series n_members`)
  }
  const sel = new Map(cf.selection.map((x) => [x.index_code, x]))
  let members = 0
  let checked = 0
  for (const k of CODES) {
    const x = sel.get(k)!
    c.flag(x.top_n === K.INDEX_SIZE[k], `${k}: the stored selection size is ${x.top_n}, not ${K.INDEX_SIZE[k]}`)
    const counts = new Map(mc.get(k)!.dates.map((d, i) => [d, mc.get(k)!.counts[i]]))
    for (const d of x.dates) {
      c.flag(d.n_rule === K.INDEX_SIZE[k], `${k} ${d.date}: the rule's basket is stored as ${d.n_rule} names`)
      if (d.matched !== d.n_rule - d.missed.length || d.matched !== d.n_published - d.extra.length) c.problems.push(`${k} ${d.date}: matched count does not follow from the missed/extra lists`)
      if (counts.get(d.date) !== d.n_published) c.problems.push(`${k} ${d.date}: published count differs from the member counts`)
      members += d.stablecoin_members.length
      checked += d.n_published
    }
    const matched = x.dates.map((d) => d.matched)
    c.flag(x.exact_dates === x.dates.filter((d) => d.matched === d.n_rule).length, `${k}: exact-date count does not recompute`)
    c.flag(close(x.mean_matched, mean(matched), 1e-9) && x.min_matched === Math.min(...matched), `${k}: selection summary does not recompute`)
    const tally = new Map<number, number>()
    x.dates.forEach((d) => d.missed.forEach((m) => tally.set(m.asset_id, (tally.get(m.asset_id) ?? 0) + 1)))
    c.flag(x.recurring_misses.length === tally.size && new Set(x.recurring_misses.map((m) => m.asset_id)).size === tally.size && x.recurring_misses.every((m) => tally.get(m.asset_id) === m.dates_missing), `${k}: recurring misses do not recompute`)
  }
  regrade('stablecoins_excluded', members / checked, members, checked)
  for (const k of CODES) {
    const x = sel.get(k)!
    regrade(`selection_${k}`, x.mean_matched / K.INDEX_SIZE[k]!, x.mean_matched, K.INDEX_SIZE[k]!)
  }
  const full = (k: string) => mc.get(k)!.counts.filter((n) => n === K.INDEX_SIZE[k]).length
  regrade('member_count', Math.min(...CODES.map((k) => full(k) / mc.get(k)!.counts.length)), full('cmc100'), mc.get('cmc100')!.counts.length)

  // the 5-minute windows measured are the expected ones, so none can be dropped to change a grade
  c.once(
    '5-minute windows',
    cf.intraday.windows.map((w) => `${w.index_code} ${w.date} ${w.kind}`),
    CODES.flatMap((k) => K.INTRADAY_WINDOWS.map(([day, kind]) => `${k} ${day} ${kind}`)),
  )
  for (const w of cf.intraday.windows) c.flag(w.points.map((p) => p.time).join() === K.INTRADAY_WINDOW_TIMES.join(), `${w.index_code} ${w.date}: the window does not hold the expected 5-minute stamps`)

  const pts = cf.intraday.windows.flatMap((w) => w.points)
  const gaps = new Set(pts.map((p) => p.gap_seconds).filter((g): g is number => g != null))
  const spacing = gaps.size === 1 ? [...gaps][0] : null
  const consistent = K.DOCUMENTED_REFRESH_SECONDS.filter((x) => x === spacing).length
  regrade('refresh_frequency', consistent / K.DOCUMENTED_REFRESH_SECONDS.length, consistent, K.DOCUMENTED_REFRESH_SECONDS.length)
  const changes = (w: Conformance['intraday']['windows'][number]) =>
    w.points.filter((p) => p.entered.length || p.exited.length || (p.units_changed_share ?? 0) > K.UNITS_CHANGED_SHARE).map((p) => p.time)
  const rebal = cf.intraday.windows.filter((w) => w.kind === 'rebalance')
  const ctl = cf.intraday.windows.filter((w) => w.kind === 'control')
  for (const w of cf.intraday.windows) {
    w.points.slice(1).forEach((b, i) => {
      if (w.points[i].n_members + b.entered.length - b.exited.length !== b.n_members) c.problems.push(`${w.index_code} ${w.date} ${b.time}: member count does not follow from the changes`)
    })
  }
  const good = [...rebal.filter((w) => changes(w).length).map((w) => changes(w).join() === '00:00:00'), ...ctl.map((w) => changes(w).length === 0)]
  regrade('rebalance_timing', good.filter(Boolean).length / good.length, good.filter(Boolean).length, good.length)
  const cont: boolean[] = []
  for (const w of rebal) {
    const steps = w.points.slice(1).map((b, i) => [b.time, Math.abs(b.value - w.points[i].value)] as const)
    const mid = steps.filter(([t]) => t === '00:00:00').map(([, v]) => v)
    const rest = steps.filter(([t]) => t !== '00:00:00').map(([, v]) => v)
    if (mid.length && rest.length) cont.push(mid[0] <= Math.max(...rest))
  }
  regrade('rebalance_continuity', cont.filter(Boolean).length / cont.length, cont.filter(Boolean).length, cont.length)
  regrade('supply_passes_through', Math.max(...f.budget.shares.map((x) => Math.abs(x.level_error_exact_weights_pct))))
  // counted from the grades worked out above, not from the ones the file stores
  const tally = { pass: 0, partial: 0, mismatch: 0 } as Record<string, number>
  grades.forEach((g) => (tally[g]! += 1))
  c.flag(tally.pass === cf.pass_count && tally.partial === cf.partial_count && tally.mismatch === cf.mismatch_count, 'result counts do not match the rows')
  pairingComparisonProblems(cf).forEach((p) => c.problems.push(p))
  boundaryProblems(c, f)
  const not = cf.rows.filter((r) => r.result !== 'pass').length
  return c.result('conformance', 'Methodology conformance', `${cf.rows.length} rules regraded from their evidence: ${cf.pass_count} pass, ${cf.partial_count} partial, ${cf.mismatch_count} mismatch${not ? ` (the ${not} short of a pass are shown in section 04, not hidden)` : ''}; selection boundaries recalculated`)
}


const periodOf = (day: string): string => `${day.slice(0, 4)} H${Number(day.slice(5, 7)) <= 6 ? 1 : 2}`

/** The comparison pairing's selection is internally consistent and its period table recomputes. */
function pairingComparisonProblems(cf: Conformance): string[] {
  const out: string[] = []
  const pc = cf.pairing_comparison
  if (cf.rank_stamp_offset !== K.RANK_STAMP_OFFSET || pc.comparison_offset !== K.COMPARISON_OFFSET) out.push("the pairing in force or the comparison pairing is not the verifier's")
  const codes = pc.selection.map((x) => x.index_code)
  if (new Set(codes).size !== codes.length || [...codes].sort().join() !== [...CODES].sort().join()) out.push('comparison selection: not exactly one entry per index')
  for (const x of pc.selection) if (x.top_n !== K.INDEX_SIZE[x.index_code]) out.push(`${x.index_code}: the comparison's selection size is ${x.top_n}`)
  // the periods are the calendar half-years of the rebalances: their bounds are not the file's to choose
  const halves = new Map<string, string[]>()
  for (const x of cf.selection) for (const d of x.dates) halves.set(`${x.index_code}|${periodOf(d.date)}`, [...(halves.get(`${x.index_code}|${periodOf(d.date)}`) ?? []), d.date])
  const expected = [...halves].map(([key, ds]) => `${key}|${[...ds].sort()[0]}|${[...ds].sort().at(-1)}|${ds.length}`).sort()
  const stored = pc.periods.map((p) => `${p.index_code}|${p.label}|${p.first_date}|${p.last_date}|${p.n}`).sort()
  if (JSON.stringify(stored) !== JSON.stringify(expected)) out.push("the period table's periods or their bounds are not the half-years of the rebalances")
  const primary = new Map(cf.selection.map((x) => [x.index_code, x]))
  const other = new Map(pc.selection.map((x) => [x.index_code, x]))
  for (const sel of pc.selection) {
    const base = primary.get(sel.index_code)!
    if (sel.dates.length !== base.dates.length || sel.dates.some((d, i) => d.date !== base.dates[i].date)) {
      out.push(`${sel.index_code}: the comparison selection covers different rebalances`)
      continue
    }
    if (sel.exact_dates !== sel.dates.filter((d) => d.matched === K.INDEX_SIZE[sel.index_code]).length) out.push(`${sel.index_code}: the comparison's exact-date count does not recompute`)
    const tally = new Map<number, number>()
    sel.dates.forEach((d) => d.missed.forEach((m) => tally.set(m.asset_id, (tally.get(m.asset_id) ?? 0) + 1)))
    if (!(sel.recurring_misses.length === tally.size && new Set(sel.recurring_misses.map((m) => m.asset_id)).size === tally.size && sel.recurring_misses.every((m) => tally.get(m.asset_id) === m.dates_missing))) out.push(`${sel.index_code}: the comparison's recurring misses do not recompute`)
    for (const d of sel.dates) {
      if (d.n_rule !== K.INDEX_SIZE[sel.index_code]) out.push(`${sel.index_code} ${d.date}: the comparison rule's basket is not the index size`)
      if (d.matched !== d.n_rule - d.missed.length || d.matched !== d.n_published - d.extra.length) out.push(`${sel.index_code} ${d.date}: comparison matched count does not follow from its lists`)
    }
    const matched = sel.dates.map((d) => d.matched)
    if (!close(sel.mean_matched, mean(matched), 1e-9) || sel.min_matched !== Math.min(...matched)) out.push(`${sel.index_code}: the comparison selection summary does not recompute`)
  }
  for (const per of pc.periods) {
    const a = primary.get(per.index_code)!
    const b = other.get(per.index_code)!
    const rows = a.dates.map((x, i) => [x, b.dates[i]] as const).filter(([x]) => periodOf(x.date) === per.label && x.date >= per.first_date && x.date <= per.last_date)
    const ok =
      rows.length === per.n &&
      close(per.mean_primary, mean(rows.map(([x]) => x.matched)), 1e-9) &&
      close(per.mean_comparison, mean(rows.map(([, y]) => y.matched)), 1e-9) &&
      per.primary_better === rows.filter(([x, y]) => x.matched > y.matched).length &&
      per.comparison_better === rows.filter(([x, y]) => y.matched > x.matched).length &&
      per.equal === rows.filter(([x, y]) => x.matched === y.matched).length
    if (!ok) out.push(`${per.index_code} ${per.label}: the period comparison does not recompute`)
  }
  if (pc.periods.reduce((n, p) => n + p.n, 0) !== cf.selection.reduce((n, x) => n + x.dates.length, 0)) out.push('the period table does not cover every rebalance exactly once')
  return out
}

// ---- 8. period attribution -------------------------------------------------------------------

export function checkPeriod(f: Files): CheckResult {
  const c = new Collector()
  for (const code of CODES) {
    const attr = f.attribution[code]
    const s = f.series[code]
    const all = Object.keys(attr.days).sort()
    for (const dec of f.headlines.decompositions.filter((d) => d.index_code === code)) {
      const dates = datesBetween(all, all.find((d) => d > dec.start_date) as string, dec.end_date)
      const m = periodModel(attr, dates)
      if (!m) {
        c.problems.push(`${code} ${dec.window}: not linkable`)
        continue
      }
      const ratio = nn(s.published_value[s.dates.indexOf(dec.end_date)]) / nn(s.published_value[s.dates.indexOf(dec.start_date)]) - 1
      const keep = dec.window === 'full'
      const tag = `${code.toUpperCase()} ${dec.window.replace('_', ' ')}`
      c.num(`${tag}: period return = published level ratio`, 100 * m.periodReturn, 100 * ratio, pctText, 1e-6, keep)
      c.num(`${tag}: names + tail + residual add up to it`, 100 * (m.sumContribution + m.residual), 100 * m.periodReturn, (v) => signed(v, 6, '%'), 1e-10, keep)
      c.flag(close(m.priceTotal + m.supplyTotal + m.residual, m.periodReturn, 1e-9), `${code} ${dec.window}: price + supply + residual do not add up`)
    }
  }
  return c.result('period', 'Period attribution', 'every headline window linked with Carino’s method: names, the pooled tail and the open residual add up to the published period return')
}

// ---- 9. first-principles replica ---------------------------------------------------------------

export function checkReplica(f: Files): CheckResult {
  const c = new Collector()
  const rp = f.replica
  c.once('replica variants', rp.variants.map((v) => `${v.index_code} ${v.variant}`))
  c.once('replica comparison', rp.comparison.map((v) => `${v.index_code} ${v.variant}`))
  c.once('replica gaps', rp.gaps.map((g) => `${g.index_code} ${g.date} ${g.asset_id}`))
  c.once('observed exclusions', rp.observed_exclusions.map((o) => o.symbol))
  c.flag(rp.rank_stamp_offset === K.RANK_STAMP_OFFSET && rp.comparison.every((x) => x.rank_stamp_offset === K.COMPARISON_OFFSET), "the replica's pairing or its comparison pairing is not the verifier's")
  const members = new Map(f.conformance.members.map((m) => [m.index_code, new Map(m.dates.map((d, i) => [d, m.counts[i]]))]))
  const wanted = ['cmc100 pure', 'cmc20 pure', 'cmc20 observed']
  for (const w of wanted) c.flag(rp.variants.some((v) => `${v.index_code} ${v.variant}` === w), `${w}: variant missing`)
  for (const v of rp.variants) {
    const tag = `${v.index_code.toUpperCase()} ${v.variant}`
    const s = f.series[v.index_code]
    const pub = s.published_value.map((x) => nn(x))
    c.flag(v.dates.length === s.dates.length && v.dates.every((d, i) => d === s.dates[i]), `${tag}: dates differ from the series`)
    c.flag(close(v.level[0], 100, 1e-6) && close(v.level[0], pub[0], 1e-6), `${tag}: the replica does not start at the published base level of 100`)
    c.lengths(tag, s.dates.length, { level: v.level, gap_pct: v.gap_pct, daily_error_bp: v.daily_error_bp })
    c.flag(JSON.stringify(v.hist.edges_bp) === JSON.stringify(K.REPLICA_HIST_EDGES_BP), `${tag}: the histogram's bin edges are not the verifier's`)
    c.lengths(`${tag} histogram`, K.REPLICA_HIST_EDGES_BP.length, { counts: v.hist.counts })
    for (const w of v.windows) {
      c.flag(w.basket === K.INDEX_SIZE[v.index_code] && w.published_n === members.get(v.index_code)?.get(w.date), `${tag} ${w.date}: basket or published size is not the expected one`)
    }
    const gap = v.level.map((l, i) => Math.log(l / pub[i]))
    const ret = v.level.slice(1).map((l, i) => l / v.level[i] - 1)
    const pret = pub.slice(1).map((p, i) => p / pub[i] - 1)
    const err = ret.map((r, i) => r - pret[i])
    const ab = err.map(Math.abs)
    let worst = 0
    gap.forEach((g, i) => {
      if (Math.abs(g) > Math.abs(gap[worst])) worst = i
    })
    const st = v.stats
    const p = (x: number) => `${plain(x, 4)}`
    c.num(`${tag}: final level error`, 100 * (Math.exp(gap[gap.length - 1]) - 1), st.final_level_error_pct, pctText, 1e-7, true)
    c.num(`${tag}: largest level gap`, 100 * (Math.exp(Math.abs(gap[worst])) - 1), st.max_abs_level_gap_pct, (x) => `${p(x)}%`, 1e-7, true)
    c.num(`${tag}: mean level gap`, 100 * mean(gap.map((g) => Math.abs(Math.exp(g) - 1))), st.mean_abs_level_gap_pct, (x) => `${p(x)}%`, 1e-7)
    c.num(`${tag}: mean daily error`, 100 * mean(ab), st.mean_abs_daily_error_pp, (x) => `${p(x)} pp`, 1e-7, true)
    c.num(`${tag}: median daily error`, 100 * median(ab), st.median_abs_daily_error_pp, (x) => `${p(x)} pp`, 1e-7)
    c.num(`${tag}: 95th percentile`, 100 * percentile(ab, 95), st.p95_abs_daily_error_pp, (x) => `${p(x)} pp`, 1e-7)
    c.num(`${tag}: 99th percentile`, 100 * percentile(ab, 99), st.p99_abs_daily_error_pp, (x) => `${p(x)} pp`, 1e-7)
    c.num(`${tag}: largest daily error`, 100 * Math.max(...ab), st.max_abs_daily_error_pp, (x) => `${p(x)} pp`, 1e-7)
    c.num(`${tag}: daily correlation`, corr(ret, pret), st.daily_correlation, (x) => plain(x, 5), 1e-7)
    c.flag(st.max_gap_date === v.dates[worst], `${tag}: largest-gap date differs`)
    const edges = [...K.REPLICA_HIST_EDGES_BP, Infinity]
    const counts = edges.slice(0, -1).map((lo, i) => ab.filter((a) => 1e4 * a >= lo && 1e4 * a < edges[i + 1]).length)
    c.flag(counts.every((n, i) => n === v.hist.counts[i]), `${tag}: error histogram does not recompute`)
    c.flag(v.gap_pct.every((a, i) => close(a, 100 * (Math.exp(gap[i]) - 1), 1e-7)), `${tag}: gap series does not recompute`)
    c.flag(v.daily_error_bp.slice(1).every((a, i) => a == null || close(a, 1e4 * err[i], 1e-6)), `${tag}: daily error series does not recompute`)
    const pos = new Map(v.dates.map((d, i) => [d, i]))
    const ends = [...v.windows.map((w) => pos.get(w.date) as number), v.dates.length - 1]
    let total = 0
    v.windows.forEach((w, k) => {
      const inc = 100 * (gap[ends[k + 1]] - gap[ends[k]])
      total += inc
      c.flag(close(w.gap_increment_pct, inc, 1e-7), `${tag} ${w.date}: window gap increment does not recompute`)
      c.flag(w.overlap <= Math.min(w.basket, w.published_n), `${tag} ${w.date}: overlap exceeds the basket`)
    })
    c.flag(close(total, 100 * (gap[gap.length - 1] - gap[ends[0]]), 1e-6), `${tag}: window increments do not add up to the level gap`)
  }
  for (const [code, ref] of Object.entries(rp.published_weights_final_error_pct)) {
    const hl = f.headlines.reconciliation.find((r) => r.index_code === code)
    if (hl) c.num(`${code.toUpperCase()}: published-weights reconstruction, for reference`, ref, hl.final_level_error_pct, pctText, 1e-6)
  }
  for (const rc of rp.comparison) {
    const tag = `${rc.index_code.toUpperCase()} ${rc.variant} (comparison k=${rc.rank_stamp_offset >= 0 ? '+' : ''}${rc.rank_stamp_offset})`
    const s = f.series[rc.index_code]
    const pub = s.published_value.map((x) => nn(x))
    if (rc.rank_stamp_offset === rp.rank_stamp_offset || rc.level.length !== pub.length) {
      c.problems.push(`${tag}: not a comparison against the pairing in force`)
      continue
    }
    const gap = rc.level.map((l, i) => Math.log(l / pub[i]))
    const err = rc.level.slice(1).map((l, i) => Math.abs(l / rc.level[i] - 1 - (pub[i + 1] / pub[i] - 1)))
    let worst = 0
    gap.forEach((g, i) => {
      if (Math.abs(g) > Math.abs(gap[worst])) worst = i
    })
    const st = rc.stats
    c.num(`${tag}: final level error`, 100 * (Math.exp(gap[gap.length - 1]) - 1), st.final_level_error_pct, pctText, 1e-7, true)
    c.num(`${tag}: mean level gap`, 100 * mean(gap.map((g) => Math.abs(Math.exp(g) - 1))), st.mean_abs_level_gap_pct, (x) => `${plain(x, 4)}%`, 1e-7, true)
    c.num(`${tag}: largest level gap`, 100 * (Math.exp(Math.abs(gap[worst])) - 1), st.max_abs_level_gap_pct, (x) => `${plain(x, 4)}%`, 1e-7)
    c.num(`${tag}: mean daily error`, 100 * mean(err), st.mean_abs_daily_error_pp, (x) => `${plain(x, 4)} pp`, 1e-7)
    c.num(`${tag}: 95th percentile`, 100 * percentile(err, 95), st.p95_abs_daily_error_pp, (x) => `${plain(x, 4)} pp`, 1e-7)
    c.flag(st.max_gap_date === s.dates[worst], `${tag}: largest-gap date differs`)
  }
  c.flag(
    rp.comparison.map((r) => `${r.index_code} ${r.variant}`).sort().join() === rp.variants.map((v) => `${v.index_code} ${v.variant}`).sort().join(),
    'the comparison does not cover the same variants as the replica',
  )
  const nm = rp.not_modelled
  const intraperiod = f.rebalances.events.filter((e) => e.index_code === 'cmc100' && !e.effective_date.endsWith('-01')).length
  const counts100 = f.conformance.members.find((m) => m.index_code === 'cmc100')!.counts
  c.flag(nm.cmc100_intraperiod_changes === intraperiod && nm.cmc100_short_member_days === counts100.filter((n) => n < 100).length && nm.cmc100_fewest_members === Math.min(...counts100), 'not-modelled counts differ from rebalances.json and conformance.json')
  const miss = new Map(f.conformance.selection.find((x) => x.index_code === 'cmc20')!.recurring_misses.map((m) => [m.asset_id, m.dates_missing]))
  // the printed name, tied to the asset id it stands for
  rp.observed_exclusions.forEach((o) => c.flag(miss.get(EXCLUDED_IDS[o.symbol]) === o.dates_missing, `${o.symbol}: observed-exclusion count differs from conformance.json`))
  c.flag(rp.observed_exclusions.map((o) => o.symbol).sort().join() === 'LEO,XMR', 'observed exclusions are not exactly LEO and XMR')
  rp.gaps.forEach((g) => c.flag(g.in_published === (g.published_weight_pct != null), `${g.index_code} ${g.date} ${g.symbol}: published flag and weight disagree`))
  return c.result('replica', 'First-principles replica', 'the replica’s tracking error, error histogram, gap series and window increments recomputed from its exported levels and the published levels. An index rebuilt from CMC’s own data: consistent with the published level, not independent of it')
}

// ---- 9. listing alignment ----------------------------------------------------------------------

const DAY_MS = 86_400_000
const shiftDay = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)

/** Every listing is the snapshot stamped D+1, and the recorded pairing is coherent (mirror of heft verify). */
export function checkAlignment(f: Files): CheckResult {
  const c = new Collector()
  const al = f.alignment
  for (const [what, stored, own] of [
    ['max_median_gap', al.max_median_gap, K.ALIGNMENT_MAX_MEDIAN_GAP],
    ['min_separation', al.min_separation, K.ALIGNMENT_MIN_SEPARATION],
    ['rank_stamp_offset', al.rank_stamp_offset, K.RANK_STAMP_OFFSET],
  ] as const) {
    c.flag(stored === own, `the stored ${what} is ${stored}, not the verifier's ${own}`)
  }
  c.once('alignment listing dates', al.dates.map((d) => d.listing_date))
  const known = new Map<string, number>() // `${asset}|${stamp}` -> market cap, from the attribution file's own inputs
  for (const code of ['cmc100', 'cmc20']) {
    const dates = f.series[code].dates
    const pos = new Map(dates.map((d, i) => [d, i]))
    for (const [day, d] of Object.entries(f.attribution[code].days)) {
      const before = dates[(pos.get(day) as number) - 1]
      d.asset_id.forEach((a, i) => {
        if (d.mcap_now[i] != null) known.set(`${a}|${day}`, d.mcap_now[i] as number)
        if (d.mcap_prev[i] != null) known.set(`${a}|${before}`, d.mcap_prev[i] as number)
      })
    }
  }
  const cols = { '-1': 'quote_mcap_m1', '0': 'quote_mcap_0', '1': 'quote_mcap_p1', '2': 'quote_mcap_p2' } as const
  let cross = 0
  let badCross = 0
  let worstSep = Infinity
  const medians: number[] = []
  al.dates.forEach((ad, idx) => {
    if (ad.stamp_date !== shiftDay(ad.listing_date, 1)) c.problems.push(`${ad.listing_date}: the stamp date is not D+1`)
    if (!c.lengths(`${ad.listing_date} evidence`, ad.asset_id.length, { listing_mcap: ad.listing_mcap, quote_mcap_m1: ad.quote_mcap_m1, quote_mcap_0: ad.quote_mcap_0, quote_mcap_p1: ad.quote_mcap_p1, quote_mcap_p2: ad.quote_mcap_p2 })) return
    // all four stamps are compared: leaving one out would loosen the separation the pairing is held to
    c.flag(ad.stats.map((x) => x.offset).join() === K.ALIGNMENT_OFFSETS.join(), `${ad.listing_date}: the offsets measured are not the verifier's four`)
    const got = new Map<number, { n: number; med: number }>()
    for (const st of ad.stats) {
      const q = ad[cols[String(st.offset) as keyof typeof cols]] as (number | null)[]
      const gaps = ad.listing_mcap.map((a, i) => (q[i] != null && (q[i] as number) > 0 ? Math.abs(a / (q[i] as number) - 1) : null)).filter((g): g is number => g != null)
      const med = gaps.length ? median(gaps) : 1
      const share = gaps.length ? gaps.filter((g) => g < K.ALIGNMENT_NEAR_GAP).length / gaps.length : 0
      if (st.n !== gaps.length || !close(st.median_abs_gap, med, 1e-12) || !close(st.share_within_0p1pct, share, 1e-12)) c.problems.push(`${ad.listing_date} offset ${st.offset}: the statistics do not recompute`)
      got.set(st.offset, { n: gaps.length, med })
      const stamp = shiftDay(ad.listing_date, st.offset)
      ad.asset_id.forEach((a, i) => {
        const v = q[i]
        const k = known.get(`${a}|${stamp}`)
        if (v != null && k != null) {
          cross++
          if (!close(v, k, 0, 1e-9)) badCross++
        }
      })
    }
    const one = got.get(1)!
    const usable = [...got.entries()].filter(([, v]) => v.n >= K.ALIGNMENT_MIN_NAMES_TO_COMPARE)
    const best = usable.length ? usable.reduce((a, b) => (b[1].med < a[1].med ? b : a))[0] : null
    if (one.n < K.ALIGNMENT_MIN_NAMES_PAIRED) c.problems.push(`${ad.listing_date}: only ${one.n} names at the paired stamp`)
    if (one.med > K.ALIGNMENT_MAX_MEDIAN_GAP) c.problems.push(`${ad.listing_date}: median gap at stamp D+1 is above ${plain(100 * K.ALIGNMENT_MAX_MEDIAN_GAP, 2)}%`)
    if (best !== 1) c.problems.push(`${ad.listing_date}: stamp D+1 is not the closest`)
    if (ad.best_offset !== best) c.problems.push(`${ad.listing_date}: the recorded best offset does not recompute`)
    const others = usable.filter(([o]) => o !== 1).map(([, v]) => v.med)
    if (others.length && one.med > 0) {
      const sep = Math.min(...others) / one.med
      worstSep = Math.min(worstSep, sep)
      if (sep < K.ALIGNMENT_MIN_SEPARATION) c.problems.push(`${ad.listing_date}: the next-best offset is only ${plain(sep, 1)}x worse`)
    }
    medians.push(one.med)
    if (idx === 0 || idx === al.dates.length - 1 || idx === Math.floor(al.dates.length / 2)) {
      const stored = ad.stats.find((x) => x.offset === 1)!.median_abs_gap
      c.comparisons.push({ label: `listing dated ${ad.listing_date}: median gap to the quote stamped ${ad.stamp_date}`, recomputed: `${plain(100 * one.med, 4)}%`, stored: `${plain(100 * stored, 4)}%`, match: close(one.med, stored, 1e-12) })
    }
  })
  if (badCross > 0) c.problems.push(`${badCross} quote market caps differ from the exported attribution inputs`)
  if (cross === 0) c.problems.push('no quote market cap could be cross-checked against the attribution export')
  const k = al.rank_stamp_offset
  c.flag(new Set([f.conformance.rank_stamp_offset, f.replica.rank_stamp_offset, f.provenance.rank_stamp_offset, k]).size === 1, 'the recorded quote-stamp offset differs between alignment, conformance, replica and provenance')
  const listingDates = new Set(al.dates.map((d) => d.listing_date))
  const rebalances = [...new Set(['cmc100', 'cmc20'].flatMap((code) => {
    const d = f.series[code].dates
    return [d[0], ...d.slice(1).filter((x) => x.endsWith('-01'))]
  }))].sort()
  c.flag(JSON.stringify(Object.keys(f.provenance.listing_for_rebalance).sort()) === JSON.stringify(rebalances), 'provenance maps a different set of rebalance dates than the index month starts')
  for (const [r, listing] of Object.entries(f.provenance.listing_for_rebalance)) {
    if (listing !== shiftDay(r, k - 1)) c.problems.push(`${r}: mapped to the listing dated ${listing}, not R${k - 1 >= 0 ? '+' : ''}${k - 1}`)
    if (!listingDates.has(listing) || !(listing in f.provenance.listings)) c.problems.push(`${r}: the listing dated ${listing} has no alignment evidence or archived reference`)
  }
  c.comparisons.push({ label: 'quote market caps agreeing with the attribution inputs', recomputed: cross.toLocaleString('en-GB'), stored: `${cross.toLocaleString('en-GB')} compared`, match: badCross === 0 })
  return c.result('alignment', 'Listing alignment', `${al.dates.length} listings, each the snapshot stamped D+1 (closest of four stamps on every date): median gap ${plain(100 * Math.min(...medians), 3)}% to ${plain(100 * Math.max(...medians), 3)}%, next best at least ${plain(worstSep, 0)}x worse; the basket for rebalance R comes from the listing with quote stamp R${k >= 0 ? '+' : ''}${k} (dated R${k - 1 >= 0 ? '+' : ''}${k - 1}), recorded in four files`)
}

// the runs the ablation file must hold and the settings each id stands for: supply, rebalancing,
// ranking column, ended series. Anything else in the file is a failure.
const ABLATION_RUNS: Record<string, string> = {
  freeze_supply: 'frozen monthly cmc_rank carried',
  no_rebalancing: 'live none cmc_rank carried',
  buy_and_hold: 'frozen none cmc_rank carried',
  buy_and_hold_ended_removed: 'frozen none cmc_rank removed',
  mcap_rank: 'live monthly market_cap carried',
}
const ABLATION_REFERENCES: Record<string, string> = {
  baseline: 'live monthly cmc_rank carried',
  pairing_k1: 'live monthly cmc_rank carried',
}
const SAME_UNTIL_FIRST_REBALANCE = [
  ['baseline', 'no_rebalancing'],
  ['freeze_supply', 'buy_and_hold'],
  ['buy_and_hold', 'buy_and_hold_ended_removed'],
] as const

type Entry = AblationReference | AblationRun
const sameSet = (a: number[], b: number[]) => a.length === b.length && new Set([...a, ...b]).size === new Set(a).size
const sortedKeys = (a: string[]) => JSON.stringify([...a].sort())

export function checkAblation(f: Files): CheckResult {
  const c = new Collector()
  const ab = f.ablation
  const rp = f.replica
  const named = new Set<number>()
  let recomputed = 0
  c.flag(ab.variant === 'pure' && ab.indices.map((i) => i.index_code).join() === CODES.join(), 'expected the documented rule for CMC100 then CMC20')
  if (ab.indices.some((i) => !(CODES as readonly string[]).includes(i.index_code))) return c.result('ablation', 'Input ablation', '')
  for (const ix of ab.indices) {
    const code = ix.index_code
    const tag = code.toUpperCase()
    const s = f.series[code]
    const dates = ix.dates
    if (dates.length !== s.dates.length || !dates.every((d, i) => d === s.dates[i]) || ix.start_date !== s.dates[0] || ix.end_date !== s.dates[s.dates.length - 1]) {
      c.problems.push(`${tag}: dates or date range differ from the series`)
      continue
    }
    c.flag(ab.start_date === ix.start_date && ab.end_date === ix.end_date, `${tag}: the file's date range differs`)
    const pos = new Map(dates.map((d, i) => [d, i]))
    const pub = s.published_value.map((x) => nn(x))
    const rebal = [dates[0], ...dates.slice(1).filter((d) => d.endsWith('-01'))]
    const refs = new Map(ix.references.map((r) => [r.id, r]))
    const runs = new Map(ix.runs.map((r) => [r.id, r]))
    if (
      sortedKeys([...refs.keys()]) !== sortedKeys(Object.keys(ABLATION_REFERENCES)) ||
      sortedKeys([...runs.keys()]) !== sortedKeys(Object.keys(ABLATION_RUNS)) ||
      refs.size !== ix.references.length ||
      runs.size !== ix.runs.length
    ) {
      c.problems.push(`${tag}: the set of runs is not the stated one`)
      continue
    }
    const shipped = rp.variants.find((v) => v.index_code === code && v.variant === 'pure')!
    const other = rp.comparison.find((v) => v.index_code === code && v.variant === 'pure')!
    const levels: Record<string, number[]> = { baseline: shipped.level, pairing_k1: other.level }
    for (const [id, ref] of refs) {
      const k = id === 'baseline' ? rp.rank_stamp_offset : other.rank_stamp_offset
      c.flag(
        ref.source_file === 'replica.json' && ref.source_collection === (id === 'baseline' ? 'variants' : 'comparison') && ref.source_variant === 'pure' && ref.settings.rank_stamp_offset === k,
        `${tag} ${id}: does not point at the matching replica.json series`,
      )
    }
    for (const [id, run] of runs) {
      levels[id] = run.level
      c.flag(run.level.length === dates.length && close(run.level[0], 100, 1e-6), `${tag} ${id}: wrong length or not based at 100`)
      c.flag(run.settings.rank_stamp_offset === rp.rank_stamp_offset, `${tag} ${id}: built under a different pairing from the replica`)
    }
    if (Object.values(levels).some((v) => v.length !== dates.length)) continue

    const entries: [Entry, Record<string, string>][] = [
      ...ix.references.map((e): [Entry, Record<string, string>] => [e, ABLATION_REFERENCES]),
      ...ix.runs.map((e): [Entry, Record<string, string>] => [e, ABLATION_RUNS]),
    ]
    for (const [e, table] of entries) {
      const st = e.settings
      c.flag(`${st.supply} ${st.rebalancing} ${st.rank_key} ${st.ended_series}` === table[e.id], `${tag} ${e.id}: settings are not the ones this id stands for`)
      c.flag(e.start_date === ix.start_date && e.end_date === ix.end_date, `${tag} ${e.id}: date range differs`)
      const lv = levels[e.id]
      const gap = lv.map((l, i) => 100 * (l / pub[i] - 1))
      const ab_ = gap.map(Math.abs)
      const daily = lv.slice(1).map((l, i) => Math.abs(l / lv[i] - pub[i + 1] / pub[i]))
      let worst = 0
      gap.forEach((g, i) => {
        if (Math.abs(g) > Math.abs(gap[worst])) worst = i
      })
      const show = e.id !== 'mcap_rank' && e.id !== 'pairing_k1'
      const label = `${tag} ${e.id.replace(/_/g, ' ')}`
      c.num(`${label}: mean level gap`, mean(ab_), e.stats.mean_abs_level_gap_pct, (x) => `${plain(x, 4)}%`, 1e-7, show)
      c.num(`${label}: mean daily error`, 100 * mean(daily), e.stats.mean_abs_daily_error_pp, (x) => `${plain(x, 4)} pp`, 1e-7, show)
      c.num(`${label}: 95th percentile gap`, percentile(ab_, 95), e.stats.p95_abs_level_gap_pct, (x) => `${plain(x, 4)}%`, 1e-7)
      c.num(`${label}: final level error`, gap[gap.length - 1], e.stats.final_level_error_pct, pctText, 1e-7)
      c.num(`${label}: largest signed gap`, gap[worst], e.stats.largest_gap_pct, pctText, 1e-7)
      c.flag(e.stats.largest_gap_date === dates[worst], `${tag} ${e.id}: largest-gap date differs`)
      recomputed += 5
    }

    const rebuilt: [string, Entry][] = [...runs, ['baseline', refs.get('baseline')!]]
    if (rebuilt.some(([, e]) => e.baskets == null) || refs.get('pairing_k1')!.baskets != null) {
      c.problems.push(`${tag}: baskets missing, or listed for a series that was not rebuilt`)
      continue
    }
    const books = new Map(rebuilt.map(([id, e]) => [id, e.baskets!]))
    const size = K.INDEX_SIZE[code]!
    for (const [id, baskets] of books) {
      const monthly = (ABLATION_RUNS[id] ?? ABLATION_REFERENCES[id]).split(' ')[1] === 'monthly'
      const want = monthly ? rebal : rebal.slice(0, 1)
      c.flag(baskets.map((b) => b.date).join() === want.join(), `${tag} ${id}: basket dates do not match its rebalancing setting`)
      for (const b of baskets) {
        const skipped = b.unpriceable.map((u) => u.asset_id)
        for (const a of [...b.asset_ids, ...skipped]) named.add(a)
        c.flag(b.asset_ids.length === size && new Set(b.asset_ids).size === size, `${tag} ${id} ${b.date}: basket is not ${size} distinct names`)
        const tail = skipped.length ? b.asset_ids.slice(size - skipped.length) : []
        c.flag(b.substitute_ids.join() === tail.join() && !skipped.some((a) => b.asset_ids.includes(a)), `${tag} ${id} ${b.date}: substitutes do not match the unpriceable names`)
      }
    }
    const base = books.get('baseline')!
    const J = JSON.stringify
    c.flag(J(books.get('freeze_supply')) === J(base), `${tag}: freezing supply changed the baskets (it must not)`)
    for (const id of ['no_rebalancing', 'buy_and_hold', 'buy_and_hold_ended_removed']) {
      c.flag(J(books.get(id)) === J(base.slice(0, 1)), `${tag} ${id}: its basket is not the baseline's base-date basket`)
    }
    // tie the baseline baskets to replica.json and the published members (listed under the next day)
    let tied = 0
    base.forEach((b, i) => {
      const w = shipped.windows[i]
      c.flag(!!w && b.date === w.date && b.asset_ids.length === w.basket, `${tag} ${b.date}: baseline basket differs in size from replica.json`)
      const next = dates[pos.get(b.date)! + 1]
      const day = next ? f.attribution[code].days[next] : undefined
      if (day && w) {
        const members = new Set([...day.asset_id, ...day.unpriced.map((u) => u.asset_id)])
        const hit = b.asset_ids.filter((a) => members.has(a)).length
        tied++
        const pooled = tailMembers(s, pos.get(b.date)! + 1, day)
        c.flag(day.tail.n === pooled, `${tag} ${b.date}: the stored tail size differs from the member count`)
        c.flag(hit <= w.overlap && w.overlap <= hit + pooled, `${tag} ${b.date}: baseline overlap with the published members differs`)
      }
      const gaps = rp.gaps.filter((g) => g.index_code === code && g.date === b.date).map((g) => g.asset_id)
      c.flag(sameSet(b.unpriceable.map((u) => u.asset_id), gaps), `${tag} ${b.date}: unpriceable names differ from replica.json`)
    })
    c.flag(tied === rebal.filter((d) => pos.get(d)! + 1 < dates.length).length, `${tag}: not every baseline basket could be tied to the members`)

    const first = pos.get(rebal[1])!
    const agree = (a: number[], b: number[], to: number) => a.slice(0, to + 1).every((v, i) => close(v, b[i], 2e-6))
    for (const [one, two] of SAME_UNTIL_FIRST_REBALANCE) {
      c.flag(agree(levels[one], levels[two], first), `${tag}: ${one} and ${two} differ before ${rebal[1]} ends`)
      c.flag(!agree(levels[one], levels[two], dates.length - 1), `${tag}: ${one} and ${two} are the same series throughout`)
    }

    const ranked = books.get('mcap_rank')!
    const diff = ranked.flatMap((m, i) => {
      const r = base[i]
      if (!r || sameSet(m.asset_ids, r.asset_ids)) return []
      const only = (a: number[], b: number[]) => a.filter((x) => !b.includes(x)).sort((x, y) => x - y)
      return [{ date: m.date, only_in_run: only(m.asset_ids, r.asset_ids), only_in_baseline: only(r.asset_ids, m.asset_ids) }]
    })
    const rk = ix.rank_key_difference
    const stored = rk.differing.map((d) => ({ date: d.date, only_in_run: d.only_in_run, only_in_baseline: d.only_in_baseline }))
    c.flag(rk.run_id === 'mcap_rank' && rk.rebalances === rebal.length && J(diff) === J(stored), `${tag}: ranking-column basket differences do not recompute`)
    c.flag(agree(levels.mcap_rank, levels.baseline, diff.length ? pos.get(diff[0].date)! : dates.length - 1), `${tag}: ranking by market cap diverges before its baskets do`)

    for (const [id, e] of rebuilt) {
      for (const note of e.ended_series ?? []) {
        named.add(note.asset_id)
        const last = pos.get(note.last_quote_date)
        let ok = last !== undefined && last < dates.length - 1
        if (ok && id === 'buy_and_hold_ended_removed') ok = note.removed_on === note.last_quote_date && note.days_carried === 0
        else if (ok) {
          const held = new Set<number>()
          const bk = books.get(id)!
          bk.forEach((b, j) => {
            if (!b.asset_ids.includes(note.asset_id)) return
            const stop = j + 1 < bk.length ? pos.get(bk[j + 1].date)! : dates.length - 1
            for (let t = Math.max(pos.get(b.date)!, last!) + 1; t <= stop; t++) held.add(t)
          })
          ok = note.removed_on == null && note.days_carried === held.size && held.size > 0
        }
        c.flag(ok, `${tag} ${id} ${note.symbol}: ended-series note does not follow`)
      }
      for (const g of e.quote_gaps ?? []) named.add(g.asset_id)
    }
    const ids = (id: string) => (runs.get(id)!.ended_series ?? []).map((n) => n.asset_id)
    c.flag(sameSet(ids('buy_and_hold'), ids('buy_and_hold_ended_removed')), `${tag}: the removed run does not remove the names buy-and-hold carries`)

    // the monthly comparison, month by month, against the published index
    const m = ix.monthly
    const firsts = dates.flatMap((d, i) => (d.endsWith('-01') ? [i] : []))
    const pairs = firsts.slice(0, -1).map((lo, i) => [lo, firsts[i + 1]] as const)
    if (m.months.map((x) => `${x.start_date} ${x.end_date}`).join() !== pairs.map(([lo, hi]) => `${dates[lo]} ${dates[hi]}`).join()) {
      c.problems.push(`${tag}: the months are not exactly the complete calendar months`)
      continue
    }
    const partial = firsts[firsts.length - 1] !== dates.length - 1 ? dates[dates.length - 1].slice(0, 7) : null
    c.flag(
      m.first_month === dates[firsts[0]].slice(0, 7) && m.last_month === dates[pairs[pairs.length - 1][0]].slice(0, 7) && m.excluded_partial_month === partial,
      `${tag}: the monthly date range is mislabelled`,
    )
    const rows = m.months.map((x, i) => {
      const [lo, hi] = pairs[i]
      const move = (v: number[]) => 100 * Math.log(v[hi] / v[lo])
      const pm = move(pub)
      const lm = move(levels.baseline)
      const fm = move(levels.freeze_supply)
      const row = { month: dates[lo].slice(0, 7), live: Math.abs(lm - pm), frozen: Math.abs(fm - pm), rel: fm - lm }
      const same =
        close(x.published_move_pct, pm, 1e-7) && close(x.live_miss_pct, row.live, 1e-7) && close(x.frozen_miss_pct, row.frozen, 1e-7) && close(x.frozen_minus_live_move_pct, row.rel, 1e-7)
      c.flag(same && x.month === row.month && x.frozen_farther === row.frozen > row.live, `${tag} ${x.month}: the monthly miss does not recompute`)
      recomputed += 4
      return row
    })
    const periods = ['all', ...[...new Set(rows.map((r) => r.month.slice(0, 4)))].sort()]
    c.flag([m.overall.period, ...m.by_year.map((q) => q.period)].join() === periods.join(), `${tag}: summaries do not cover the whole span and each year`)
    for (const q of [m.overall, ...m.by_year]) {
      const sel = rows.filter((r) => q.period === 'all' || r.month.startsWith(q.period))
      if (!sel.length) continue
      const name = `${tag} monthly, ${q.period === 'all' ? `${m.first_month} to ${m.last_month}` : q.period}`
      c.num(`${name}: months with the frozen miss larger`, sel.filter((r) => r.frozen > r.live).length, q.frozen_farther_months, (x) => `${x} of ${sel.length}`, 0, q.period === 'all')
      c.num(`${name}: median miss, supply frozen`, median(sel.map((r) => r.frozen)), q.median_frozen_miss_pct, (x) => `${plain(x, 4)}%`, 1e-7, q.period === 'all')
      c.num(`${name}: median miss, supply live`, median(sel.map((r) => r.live)), q.median_live_miss_pct, (x) => `${plain(x, 4)}%`, 1e-7, q.period === 'all')
      c.num(`${name}: median frozen minus live replica move`, median(sel.map((r) => r.rel)), q.median_frozen_minus_live_move_pct, (x) => `${plain(x, 4)}%`, 1e-7)
      c.flag(
        q.months === sel.length && q.frozen_behind_live_months === sel.filter((r) => r.rel < 0).length && q.first_month === sel[0].month && q.last_month === sel[sel.length - 1].month,
        `${tag} ${q.period}: monthly counts or range do not recompute`,
      )
      recomputed += 3
    }
  }
  c.flag([...named].every((a) => String(a) in ab.assets), 'an asset id in the file has no symbol')
  const o = ab.indices.map((i) => `${i.index_code.toUpperCase()} ${i.monthly.overall.frozen_farther_months} of ${i.monthly.overall.months}`).join(', ')
  return c.result(
    'ablation',
    'Input ablation',
    `${recomputed} figures recomputed from the exported levels; months where freezing supply misses the published move by more: ${o}. This shows the export is consistent with itself; it cannot show the exported levels came from the stated ablation, which needs the local archive`,
  )
}

// What the fingerprint must cover (stated here, not read from the file, so nothing can be dropped unnoticed):
// section -> table -> [columns, the manifest row count the table must equal]
const FINGERPRINT_TABLES: Record<string, Record<string, [string, string]>> = {
  core: {
    index_level: ['index_code as_of_date value', 'index_snapshot'],
    index_update_time: ['index_code as_of_date published_update_time', 'index_snapshot'],
    index_constituent: ['index_code as_of_date asset_id weight units price_usd', 'index_constituent'],
    asset_price: ['asset_id as_of_date price market_cap circulating_supply total_supply', 'asset_price'],
    listing_market_cap: ['as_of_date asset_id market_cap', 'listing_snapshot'],
    intraday_level: ['index_code update_time value n_members', 'intraday_snapshot'],
    intraday_constituent: ['index_code update_time asset_id weight units', 'intraday_constituent'],
  },
  selection: { listing_selection: ['as_of_date asset_id cmc_rank exclusion_tags', 'listing_snapshot'] },
  other_tags: { listing_other_tags: ['as_of_date asset_id other_tags', 'listing_snapshot'] },
  names: {
    constituent_names: ['asset_id index_code as_of_date symbol name', 'index_constituent'],
    listing_names: ['asset_id as_of_date symbol name', 'listing_snapshot'],
  },
}
const FINGERPRINT_FROM_EXPORT = ['index_level', 'intraday_level']
type Row = [string, string, ...number[]]

/** The fingerprint rows the export carries completely and unrounded, grouped into partitions. */
export function exportFingerprintRows(f: Files): Record<string, Record<string, Row[]>> {
  const out: Record<string, Record<string, Row[]>> = { index_level: {}, intraday_level: {} }
  const add = (table: string, part: string, row: Row) => (out[table][part] ??= []).push(row)
  for (const code of CODES) {
    const s = f.series[code]
    s.dates.forEach((day, i) => {
      const v = s.published_value[i]
      if (v != null) add('index_level', `${code}/${day.slice(0, 7)}`, [code, day, v])
    })
  }
  for (const w of f.conformance.intraday.windows) {
    for (const p of w.points) {
      // a window is centred on 00:00 of its date: an afternoon time belongs to the evening before
      const day = p.time >= '12:00:00' ? new Date(Date.parse(`${w.date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : w.date
      add('intraday_level', `${w.index_code}/${w.date}`, [w.index_code, `${day}T${p.time}.000Z`, p.value, p.n_members])
    }
  }
  for (const parts of Object.values(out)) for (const rows of Object.values(parts)) rows.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
  return out
}

// ---- the unseen-data test (checked as part of the value fingerprint) --------------------------

type Json = any // eslint-disable-line @typescript-eslint/no-explicit-any
type UnseenOutcomeFile = UnseenData['checks'][number]['outcomes'][number]

const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const nextFirst = (day: string): string => {
  const [y, m] = day.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
}
const monthCheck = (id: string): boolean => K.UNSEEN_MONTH_CHECKS.includes(id.split('.')[0]!)
export const unseenScorableFrom = (rebalance: string, id: string): string =>
  monthCheck(id) ? addDays(nextFirst(rebalance), K.UNSEEN_MONTH_LAG_DAYS) : addDays(rebalance, K.UNSEEN_REBALANCE_LAG_DAYS)

function choose(n: number, k: number): number {
  let out = 1
  for (let i = 1; i <= k; i++) out = (out * (n - k + i)) / i
  return out
}

/** The status the registration gives a row's own value, or null if the row does not hang together. */
function unseenGrade(test: Json, row: Json): string | null {
  const value = row.value
  if (row.result === 'not scorable') return value === undefined && row.reason ? 'unscorable' : null
  if (value === undefined || value === null) return null
  if (test.kind === 'deterministic') return value === true ? 'pass' : 'fail'
  if (test.kind === 'level') {
    if (typeof value !== 'number') return null
    return (test.direction === 'at_least' ? value >= test.bound : value <= test.bound) ? 'pass' : 'fail'
  }
  const { months_held: held, scored_months: months } = row
  if (!Number.isInteger(held) || !Number.isInteger(months) || !(held >= 0 && held <= months && months >= 1) || row.this_month !== (value ? 'held' : 'did not hold')) return null
  const p = test.p as number
  let tail = 0
  for (let i = 0; i <= held; i++) tail += choose(months, i) * p ** i * (1 - p) ** (months - i)
  if (!close(row.probability_of_this_few_or_fewer ?? -1, tail, 1e-12)) return null
  if ((1 - p) ** months >= K.UNSEEN_ALPHA) return 'cannot_reject_yet'
  return tail < K.UNSEEN_ALPHA ? 'fail' : 'pass'
}

const byScoring = (a: [string, Json], b: [string, Json]): number =>
  `${a[1].rebalance} ${a[1].scored_at} ${a[0]}`.localeCompare(`${b[1].rebalance} ${b[1].scored_at} ${b[0]}`)

/** What the result files hold for one check: every outcome, the first of each rebalance marked as counting. */
export function unseenOutcomes(id: string, records: [string, Json][]): UnseenOutcomeFile[] {
  const out: UnseenOutcomeFile[] = []
  const counted = new Set<string>()
  for (const [file, record] of [...records].sort(byScoring)) {
    for (const row of record.tests) {
      if (row.id !== id || row.result === 'pending') continue
      out.push({
        rebalance: record.rebalance, scored_at: record.scored_at, file, result: K.UNSEEN_STATUS[row.result]!, counts: !counted.has(record.rebalance),
        value: row.value ?? null, reason: row.reason ?? null, this_month: row.this_month ?? null, months_held: row.months_held ?? null,
        scored_months: row.scored_months ?? null, probability: row.probability_of_this_few_or_fewer ?? null,
      })
      counted.add(record.rebalance)
    }
  }
  return out
}

const OUTCOME_KEYS = ['rebalance', 'scored_at', 'file', 'result', 'counts', 'value', 'reason', 'this_month', 'months_held', 'scored_months', 'probability'] as const
const outcomeText = (xs: UnseenOutcomeFile[]): string => JSON.stringify(xs.map((o) => OUTCOME_KEYS.map((k) => o[k])))

/** The unseen-data view against the registration it names and the result files it carries. The browser cannot
 *  see prereg/results/, so a result file left out of the export, or one made up with matching figures, is for
 *  `heft verify` to catch. Returns the sentence to show. */
async function unseenProblems(c: Collector, f: Files, sha: Sha): Promise<string> {
  const view = f.unseen
  // before anything else, and whatever else is wrong: no dry run may be shown
  for (const entry of view.results) {
    const inner = JSON.parse(entry.text) as Json
    if ((entry.in_sample_dry_run as unknown) !== false || inner.in_sample_dry_run !== false) {
      c.problems.push(`unseen: ${entry.file} is a dry run, or is not marked as a real result`)
      return ''
    }
  }
  const held = view.registration
  const digest = await sha(held.text)
  c.comparisons.push({ label: 'unseen-data registration, re-hashed', recomputed: digest.slice(0, 16), stored: K.UNSEEN_REGISTRATION_SHA256.slice(0, 16), match: digest === K.UNSEEN_REGISTRATION_SHA256 })
  if (digest !== K.UNSEEN_REGISTRATION_SHA256 || held.sha256 !== digest) {
    c.problems.push('unseen: the registration text does not hash to the registered fingerprint')
    return ''
  }
  const reg = JSON.parse(held.text) as Json
  const model = reg.model
  c.flag(
    JSON.stringify([held.name, held.written_utc, held.condition, held.method_version, held.pairing_k, held.variant, held.method_description, held.change_policy, held.first_eligible_rebalance, held.in_sample_data, held.in_sample_fingerprint]) ===
      JSON.stringify([reg.registration, reg.written_utc, reg.valid_as_a_pre_registration_only_if, model.method_version, model.pairing_k, model.variant, model.description, model.change_policy, reg.first_eligible_rebalance, reg.in_sample.data, reg.in_sample.fingerprint_overall]),
    'unseen: what is shown about the registration is not what it says',
  )
  const tests = new Map<string, Json>(reg.tests.map((t: Json) => [t.id, t]))
  if (tests.size !== K.UNSEEN_CHECKS || view.checks.map((x) => x.id).join() !== reg.tests.map((t: Json) => t.id).join()) {
    c.problems.push('unseen: the checks are not the registered ones, in order')
    return ''
  }
  const first = reg.first_eligible_rebalance as string
  const stated: Record<string, string> = { rebalance: reg.scorable_from[`rebalance_stage_for_${first}`], month: reg.scorable_from[`month_stage_for_${first}`] }
  for (const x of view.checks) {
    const t = tests.get(x.id)!
    const stage = monthCheck(x.id) ? 'month' : 'rebalance'
    c.flag(
      JSON.stringify([x.kind, x.claim, x.metric, x.direction, x.history_units, x.bound, x.held_in_history, x.historical_rate, x.months_needed_to_reject]) ===
        JSON.stringify([t.kind, t.claim, t.metric, t.direction ?? null, t.history_units, t.bound ?? null, t.yes ?? null, t.p ?? null, t.months_needed_to_reject ?? null]),
      `unseen ${x.id}: a threshold or description is not the registration's`,
    )
    c.flag(x.stage === stage && x.scorable_from === unseenScorableFrom(first, x.id) && x.scorable_from === stated[stage], `unseen ${x.id}: the stage or scorable-from date is not the registration's`)
  }
  const records: [string, Json][] = []
  const before = c.problems.length
  c.once('unseen result files', view.results.map((r) => r.file))
  for (const entry of view.results) {
    const record = JSON.parse(entry.text) as Json
    const where = `unseen ${entry.file}`
    c.flag((await sha(entry.text)) === entry.sha256, `${where}: its text does not match its hash`)
    const stamp = String(record.scored_at).replaceAll('-', '').replaceAll(':', '')
    c.flag(
      record.registration === reg.registration && record.registration_sha256 === digest && entry.file === `${record.rebalance}-${stamp}.json` &&
        entry.rebalance === record.rebalance && entry.scored_at === record.scored_at && JSON.stringify(entry.eligible_rebalances_without_a_result) === JSON.stringify(record.eligible_rebalances_without_a_result),
      `${where}: not a result of this registration under its own name`,
    )
    c.flag(record.rebalance.endsWith('-01') && record.rebalance >= first, `${where}: ${record.rebalance} is not an eligible rebalance`)
    c.once(`${where} checks`, record.tests.map((r: Json) => r.id))
    for (const row of record.tests) {
      const t = tests.get(row.id)
      if (!t) {
        c.problems.push(`${where}: ${row.id} is not a registered check`)
        continue
      }
      if (row.result === 'pending') continue
      const earliest = unseenScorableFrom(record.rebalance, row.id)
      c.flag(String(record.scored_at).slice(0, 10) >= earliest, `${where}: ${row.id} shows a result before its scorable-from date ${earliest}`)
      const grade = unseenGrade(t, row)
      c.flag(grade != null && K.UNSEEN_STATUS[row.result] === grade, `${where}: ${row.id} says ${row.result}, which its own figures do not give`)
    }
    records.push([entry.file, record])
  }
  if (c.problems.length > before) return ''
  for (const x of view.checks) {
    const want = unseenOutcomes(x.id, records)
    c.flag(outcomeText(x.outcomes) === outcomeText(want), `unseen ${x.id}: the outcomes shown are not the ones the result files hold`)
    const counting = want.filter((o) => o.counts)
    c.flag(x.status === (counting.at(-1)?.result ?? 'pending'), `unseen ${x.id}: shown as ${x.status}, which no recorded result gives`)
  }
  return `; the unseen-data registration re-hashes to ${digest.slice(0, 16)}, with ${view.results.length} result files and ${view.checks.filter((x) => x.status === 'pending').length} of ${view.checks.length} checks pending (whether a result file is missing from the export cannot be seen from here)`
}

export async function checkFingerprint(f: Files, sha: Sha | null): Promise<CheckResult> {
  const c = new Collector()
  const title = 'Value fingerprint'
  if (!sha) return { id: 'fingerprint', title, status: 'skip', summary: 'this page is not in a secure context, so nothing can be hashed', comparisons: [], problems: [] }
  const fp = f.fingerprint
  const counts = f.manifest.row_counts as Record<string, number>
  c.flag(fp.algorithm === 'heft-values-2' && fp.number_format === 'RFC 8785', 'unknown algorithm or number format')
  c.flag(Object.keys(fp.sections).sort().join() === Object.keys(FINGERPRINT_TABLES).sort().join(), 'the sections are not core, selection, other_tags and names')
  const hashes: Record<string, string> = {}
  for (const [section, tables] of Object.entries(FINGERPRINT_TABLES)) {
    const got = fp.sections[section]
    if (!got || Object.keys(got.tables).sort().join() !== Object.keys(tables).sort().join()) {
      c.problems.push(`${section}: the tables are not the expected ones`)
      continue
    }
    for (const [table, [columns, countedAs]] of Object.entries(tables)) {
      const t = got.tables[table]!
      c.flag(t.columns.join(' ') === columns, `${table}: columns differ`)
      c.flag(t.rows === Object.values(t.partitions).reduce((s, p) => s + p!.rows, 0), `${table}: partition rows do not add up`)
      c.flag(t.rows === counts[countedAs], `${table}: ${t.rows} rows, the manifest counts ${counts[countedAs]}`)
    }
    const mine = await sha(jcs({ section, tables: got.tables }))
    hashes[section] = got.sha256
    c.comparisons.push({ label: `${section} section, from its partitions`, recomputed: mine.slice(0, 16), stored: got.sha256.slice(0, 16), match: mine === got.sha256 })
    c.flag(mine === got.sha256, `${section}: the section fingerprint does not follow from its partitions`)
  }
  const combined = await sha(jcs({ algorithm: fp.algorithm, scope: fp.scope, sections: hashes }))
  c.comparisons.push({ label: 'overall, from the scope and the sections', recomputed: combined.slice(0, 16), stored: fp.overall.slice(0, 16), match: combined === fp.overall })
  c.flag(combined === fp.overall, 'the overall fingerprint does not follow from the scope and the section fingerprints')
  // The earlier format of the same values, which the unseen-data registration recorded
  const old = fp.legacy_format
  if (!old) c.problems.push('the legacy-format record is missing')
  else {
    const shaped = old.algorithm === 'heft-values-1' && Object.keys(old.sections).sort().join() === 'core,names,selection'
    c.flag(shaped, 'the legacy format is not heft-values-1 with core, selection and names')
    if (shaped) for (const n of ['core', 'names']) c.flag(old.sections[n] === hashes[n], `legacy format: ${n} is not the same hash as the ${n} section`)
    const mine = await sha(jcs({ algorithm: old.algorithm, scope: fp.scope, sections: old.sections }))
    c.comparisons.push({ label: 'legacy overall (heft-values-1, as the unseen-data registration recorded it), from its sections', recomputed: mine.slice(0, 16), stored: old.overall.slice(0, 16), match: mine === old.overall })
    c.flag(mine === old.overall, 'the legacy overall does not follow from the scope and the legacy sections')
  }
  if (c.problems.length) return c.result('fingerprint', title, '') // the rest assumes the structure is sound

  const core = fp.sections.core!.tables
  const rebuilt = exportFingerprintRows(f)
  let rehashed = 0
  for (const table of FINGERPRINT_FROM_EXPORT) {
    const published = core[table]!.partitions
    const parts = rebuilt[table]
    c.flag(Object.keys(parts).sort().join() === Object.keys(published).sort().join(), `${table}: the export's partitions are not the fingerprint's`)
    let matched = 0
    for (const [part, rows] of Object.entries(parts)) {
      const want = published[part]
      if (!want) continue
      rehashed += rows.length
      const ok = rows.length === want.rows && (await sha(jcs(rows))) === want.sha256
      if (ok) matched++
      c.flag(ok, `${table} ${part}: the export's values do not hash to the published partition`)
    }
    const total = Object.keys(published).length
    c.comparisons.push({ label: `${table}: partitions re-hashed from the export`, recomputed: `${matched} of ${total}`, stored: `${total} partitions`, match: matched === total })
  }
  const scope = fp.scope
  const stamps = [...new Set(Object.values(rebuilt.intraday_level).flat().map((r) => r[1]))].sort()
  const named = new Set<number>(f.replica.ingested_for_replica.map((n) => n.asset_id))
  for (const code of CODES) for (const id of Object.keys(f.attribution[code].assets)) named.add(Number(id))
  for (const id of Object.keys(f.ablation.assets)) named.add(Number(id))
  const J = JSON.stringify
  const dates = scope.listing_dates
  const priced = new Set([...scope.asset_ids, ...scope.member_ids_without_price])
  const consistent: Record<string, boolean> = {
    'method version': scope.method_version === f.manifest.method_version,
    'date range': J(scope.date_range) === J(f.manifest.date_range),
    'listing dates':
      J(dates) === J(Object.keys(f.provenance.listings).sort()) &&
      J(dates) === J(Object.keys(core.listing_market_cap!.partitions).sort()) &&
      J(dates) === J(Object.keys(fp.sections.selection!.tables.listing_selection!.partitions).sort()) &&
      J(dates) === J(Object.keys(fp.sections.other_tags!.tables.listing_other_tags!.partitions).sort()),
    '5-minute timestamps': J(scope.intraday_timestamps) === J(stamps) && scope.intraday_interval === '5m',
    'asset ids': J(scope.asset_ids) === J(Object.keys(core.asset_price!.partitions).map(Number).sort((a, b) => a - b)) && [...named].every((a) => priced.has(a)),
  }
  for (const [what, ok] of Object.entries(consistent)) c.flag(ok, `scope: the ${what} disagree with the export`)
  const others = Object.keys(core).filter((t) => !FINGERPRINT_FROM_EXPORT.includes(t))
  const unseen = await unseenProblems(c, f, sha)
  return c.result(
    'fingerprint',
    title,
    `the sections combine into the overall fingerprint ${fp.overall.slice(0, 16)}; ${rehashed.toLocaleString('en-GB')} rows in ${FINGERPRINT_FROM_EXPORT.length} of ${Object.keys(core).length} core tables (daily and 5-minute index levels) re-hashed from the export. NOT re-hashed here: core ${others.sort().join(', ')}, all of selection, other_tags and names: the export holds those only in part or not at all, with quote inputs rounded. Only heft verify with the local archive recomputes the whole${unseen}`,
  )
}

export const CHECKS: Check[] = [
  { id: 'headlines', title: 'Headline numbers', how: 'rebuilds each decomposition and accuracy figure from the exported index levels', run: checkHeadlines },
  { id: 'attribution', title: 'Attribution by hand', how: 'recomputes every listed constituent’s contribution from its raw market caps', run: checkAttribution },
  { id: 'events', title: 'Supply events', how: 'recomputes each event’s impact as weight × supply change', run: checkEvents },
  { id: 'provenance', title: 'Provenance references', how: 'resolves every daily reference and re-hashes each request’s parameters', run: (f, sha) => checkProvenance(f, sha) },
  { id: 'budget', title: 'Error budget', how: 'recomputes the supply share, regime accuracy, the CMC20 divisor and the rounding limits', run: checkBudget },
  { id: 'conformance', title: 'Methodology conformance', how: 'regrades every rule from its exported evidence and recalculates the selection boundaries', run: checkConformance },
  { id: 'period', title: 'Period attribution', how: 'links each headline window and checks the parts add up', run: checkPeriod },
  { id: 'replica', title: 'First-principles replica', how: 'recomputes the replica’s tracking error against the published level', run: checkReplica },
  { id: 'ablation', title: 'Input ablation', how: 'recomputes each ablated rebuild’s figures and every month’s miss from the exported levels', run: checkAblation },
  { id: 'fingerprint', title: 'Value fingerprint', how: 'combines the section fingerprints, re-hashes the index levels the export holds in full and re-hashes the unseen-data registration', run: (f, sha) => checkFingerprint(f, sha) },
  { id: 'alignment', title: 'Listing alignment', how: 'checks every listing is the snapshot stamped D+1 and the pairing is one value everywhere', run: checkAlignment },
]

// ---- running checks so that none can stop another --------------------------------------------

/** A crash is a failure: never a pass and never a skip. */
export function crashed(id: string, title: string, error: unknown): CheckResult {
  const kind = error instanceof Error ? error.name : typeof error
  const message = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 200)
  const text = `check crashed: ${kind}: ${message}`
  return { id, title, status: 'fail', summary: text, comparisons: [], problems: [text] }
}

export async function runIsolated(id: string, title: string, check: () => CheckResult | Promise<CheckResult>): Promise<CheckResult> {
  try {
    return await check()
  } catch (error) {
    return crashed(id, title, error)
  }
}

/** The exported files, by the place each takes in `Files`. */
export const FILE_PLACES: Record<string, [keyof Files, string?]> = {
  'headlines.json': ['headlines'],
  'series/cmc100.json': ['series', 'cmc100'],
  'series/cmc20.json': ['series', 'cmc20'],
  'attribution/cmc100.json': ['attribution', 'cmc100'],
  'attribution/cmc20.json': ['attribution', 'cmc20'],
  'supply_events.json': ['events'],
  'provenance.json': ['provenance'],
  'budget.json': ['budget'],
  'conformance.json': ['conformance'],
  'rebalances.json': ['rebalances'],
  'replica.json': ['replica'],
  'alignment.json': ['alignment'],
  'ablation.json': ['ablation'],
  'boundaries.json': ['boundaries'],
  'rounding.json': ['rounding'],
  'unseen.json': ['unseen'],
  'fingerprint.json': ['fingerprint'],
}

/** `Files` read from the downloaded bytes, each parsed only when a check asks for it: a file that is missing
 *  or unreadable fails the checks that need it, and no other. */
export function filesFrom(bytes: Record<string, Uint8Array>): Files {
  const decoder = new TextDecoder()
  const lazy = (target: object, key: string, name: string) => {
    let held: { value: unknown } | null = null
    Object.defineProperty(target, key, {
      enumerable: true,
      get() {
        if (!held) {
          const data = bytes[name]
          if (!data) throw new Error(`data/${name} is missing`)
          held = { value: JSON.parse(decoder.decode(data)) }
        }
        return held.value
      },
    })
  }
  const out = { series: {}, attribution: {} } as unknown as Files
  lazy(out, 'manifest', 'manifest.json')
  for (const [name, [place, code]] of Object.entries(FILE_PLACES)) {
    if (code) lazy(out[place] as object, code, name)
    else lazy(out, place, name)
  }
  return out
}

/** Every check in page order, the file hashes first. `report` hears of each as it starts and finishes. */
export async function runAllChecks(
  bytes: Record<string, Uint8Array>,
  sha: Sha | null,
  report: { start?: (id: string, title: string, how: string) => void | Promise<void>; result?: (result: CheckResult, ms: number) => void } = {},
): Promise<CheckResult[]> {
  const files = filesFrom(bytes)
  const all: Check[] = [
    { id: 'files', title: 'Export files', how: 'hashes each downloaded file and compares it with manifest.json', run: () => checkExportFiles(files.manifest, bytes, sha) },
    ...CHECKS,
  ]
  const out: CheckResult[] = []
  for (const check of all) {
    await report.start?.(check.id, check.title, check.how)
    const t = performance.now()
    const result = await runIsolated(check.id, check.title, () => check.run(files, sha))
    out.push(result)
    report.result?.(result, performance.now() - t)
  }
  return out
}
