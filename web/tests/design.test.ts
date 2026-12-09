// Holds the /design/ board to the export: every figure on the page is a tagged span, and each tag is recomputed
// here from web/public/data. A number that is not tagged, or that no longer matches the export, fails the test.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CHECK_PHRASES } from '../src/verify/list'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
const json = (p: string) => JSON.parse(read(`../public/data/${p}`))
const page = read('../design/index.html')
const css = read('../design/design.css')

const MINUS = '−'
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const signed = (v: number, nd = 2) => (v >= 0 ? '+' : MINUS) + Math.abs(v).toFixed(nd)
const dshort = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`
}
const unescape = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&rsquo;/g, '’').replace(/&#x27;/g, "'")

function expected(): Record<string, string> {
  const man = json('manifest.json')
  const head = json('headlines.json')
  const s100 = json('series/cmc100.json')
  const s20 = json('series/cmc20.json')
  const a20 = json('attribution/cmc20.json')
  const a100 = json('attribution/cmc100.json')
  const unseen = json('unseen.json')
  const full: Record<string, any> = {}
  for (const d of head.decompositions) if (d.window === 'full') full[d.index_code] = d
  const rec: Record<string, any> = {}
  for (const r of head.reconciliation) rec[r.index_code] = r
  const series: Record<string, any> = { cmc100: s100, cmc20: s20 }
  const e: Record<string, string> = { 'data.date': dshort(man.date_range[1]) }
  for (const c of ['cmc100', 'cmc20']) {
    const s = series[c]
    const reb = s.methods.mcap_basis_published.level.at(-1)
    const pub = s.published_value.at(-1)
    e[`${c}.published`] = full[c].end_value.toFixed(2)
    e[`${c}.rebuilt`] = reb.toFixed(2)
    e[`${c}.gap`] = signed(reb - pub)
    e[`${c}.gap_pct`] = signed(rec[c].final_level_error_pct) + '%'
  }
  e['cmc100.start'] = full.cmc100.start_value.toFixed(2)
  e['cmc100.return'] = signed(full.cmc100.published_return_pct) + '%'
  e['cmc100.price_only'] = signed(full.cmc100.price_only_return_pct) + '%'
  e['cmc100.supply'] = signed(full.cmc100.supply_points)
  const last100 = Object.keys(a100.days).sort().at(-1)!
  const d100 = a100.days[last100]
  e['cmc100.listed'] = String(d100.asset_id.length)
  e['cmc100.pooled'] = String(d100.tail.n)
  e['cmc100.pooled_weight'] = d100.tail.weight.toFixed(2) + '%'
  const d20 = a20.days[Object.keys(a20.days).sort().at(-1)!]
  for (const sym of ['BTC', 'ETH', 'BNB', 'XRP', 'SOL', 'TRX']) {
    const id = Object.keys(a20.assets).find((k) => a20.assets[k].symbol === sym)!
    e[`w.${sym}`] = d20.weight[d20.asset_id.indexOf(Number(id))].toFixed(2) + '%'
    e[`name.${sym}`] = a20.assets[id].name
  }
  const d0530 = a100.days['2024-05-30']
  const i = d0530.asset_id.indexOf(11419)
  e['gram.weight'] = d0530.weight[i].toFixed(2) + '%'
  e['gram.supply'] = signed(d0530.supply_change[i] * 100) + '%'
  const r0 = unseen.results[0]
  const t = JSON.parse(r0.text)
  const count = (s: string) => String(t.tests.filter((x: any) => x.result === s).length)
  e['unseen.pass'] = count('pass')
  e['unseen.cannot'] = count('cannot reject yet')
  e['unseen.pending'] = count('pending')
  e['unseen.total'] = String(t.tests.length)
  e['unseen.scored'] = dshort(r0.scored_at)
  e['unseen.id'] = t.registration
  e['checks.count'] = String(CHECK_PHRASES.length)
  return e
}

const tagged = [...page.matchAll(/<span class="(num|lbl)" data-fact="([^"]+)">([^<]*)<\/span>/g)].map((m) => ({ key: m[2], text: unescape(m[3]) }))

describe('the design board holds only figures from the export', () => {
  it('every number or label span carries a data-fact tag', () => {
    const spans = [...page.matchAll(/<span class="(?:num|lbl)"/g)].length
    expect(spans).toBe(tagged.length)
    expect(tagged.length).toBeGreaterThan(30)
  })

  it('each tagged figure equals the value recomputed from the export, and every expected key is used', () => {
    const want = expected()
    const used = new Set(tagged.map((t) => t.key))
    for (const t of tagged) {
      expect(want[t.key], `unknown tag ${t.key}`).toBeDefined()
      expect(t.text, `figure ${t.key}`).toBe(want[t.key])
    }
    expect([...used].sort()).toEqual(Object.keys(want).filter((k) => used.has(k)).sort())
    for (const k of ['cmc100.published', 'cmc20.published', 'cmc100.rebuilt', 'cmc20.rebuilt', 'unseen.pass', 'data.date', 'w.BTC']) expect(used.has(k), `${k} appears`).toBe(true)
  })

  it('the chart draws the published and rebuilt CMC100 series point for point', () => {
    const s = json('series/cmc100.json')
    const n = s.dates.length
    const check = (id: string, values: number[]) => {
      const d = new RegExp(`<path id="${id}" d="M([^"]+)"`).exec(page)![1]
      const pts = d.split(' ').map((p) => p.split(',').map(Number))
      expect(pts.length).toBe(n)
      pts.forEach(([x, y], i) => {
        expect(Math.abs(x - (i * 600) / (n - 1))).toBeLessThan(0.011)
        expect(Math.abs(270 - y - values[i])).toBeLessThan(0.011)
      })
    }
    check('p-pub', s.published_value)
    check('p-reb', s.methods.mcap_basis_published.level)
  })

  it('makes no data request, loads nothing from another site, and has no em or en dashes', () => {
    expect(page).not.toMatch(/["'(]\/?data\//)
    expect(page).not.toMatch(/(?:src|href)="https?:/)
    expect(css).not.toMatch(/url\(\s*['"]?https?:/)
    expect(page + css).not.toMatch(/[\u2013\u2014]/)
    expect(page).toMatch(/<meta name="robots" content="noindex/)
  })
})
