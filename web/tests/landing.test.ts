// Holds the landing page to the export. Every figure on it passes through scripts/landing-data.mjs; this test
// recomputes each one independently from web/public/data, checks the recorded source hashes against the files, and
// checks that the page's HTML cannot carry a number that did not come through that function.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { renderChrome } from '../scripts/chrome.mjs'
import { buildLandingData, renderLanding } from '../scripts/landing-data.mjs'
import { CHECK_PHRASES } from '../src/verify/list'

const root = new URL('..', import.meta.url)
const text = (p: string) => readFileSync(new URL(p, root), 'utf8')
const bytes = (p: string) => readFileSync(new URL(p, root))
const json = (p: string) => JSON.parse(text(`public/data/${p}`))
const bundle = buildLandingData(new URL('public/data', root).pathname)

const MINUS = '−'
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const signed = (v: number, nd = 2) => (v >= 0 ? '+' : MINUS) + Math.abs(v).toFixed(nd)
const dshort = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`
}

function expected(): Record<string, string> {
  const man = json('manifest.json')
  const head = json('headlines.json')
  const fp = json('fingerprint.json')
  const s100 = json('series/cmc100.json')
  const s20 = json('series/cmc20.json')
  const a100 = json('attribution/cmc100.json')
  const unseen = json('unseen.json')
  const full: Record<string, any> = {}
  for (const d of head.decompositions) if (d.window === 'full') full[d.index_code] = d
  const rec: Record<string, any> = {}
  for (const r of head.reconciliation) rec[r.index_code] = r
  const ser: Record<string, any> = { cmc100: s100, cmc20: s20 }
  const e: Record<string, string> = { 'data.label': dshort(man.date_range[1]), 'data.start': dshort(man.date_range[0]) }
  for (const c of ['cmc100', 'cmc20']) {
    const reb = ser[c].methods.mcap_basis_published.level.at(-1)
    const pub = ser[c].published_value.at(-1)
    e[`${c}.published`] = full[c].end_value.toFixed(2)
    e[`${c}.rebuilt`] = reb.toFixed(2)
    e[`${c}.gap`] = signed(reb - pub)
    e[`${c}.gap_pct`] = signed(rec[c].final_level_error_pct) + '%'
    e[`${c}.return`] = signed(full[c].published_return_pct) + '%'
  }
  e['data.days'] = rec.cmc100.days.toLocaleString('en-US')
  e['cmc100.price_only'] = signed(full.cmc100.price_only_return_pct) + '%'
  e['cmc100.supply'] = signed(full.cmc100.supply_points)
  e['supply.bp'] = head.supply_tailwind.find((x: any) => x.index_code === 'cmc100').mean_daily_bp.toFixed(1)
  const last = man.date_range[1]
  const d100 = a100.days[last]
  e['cmc20.n'] = String(json('attribution/cmc20.json').days[last].asset_id.length)
  e['ring.named'] = String(d100.asset_id.length)
  e['ring.pooled'] = String(d100.tail.n)
  e['ring.pooled_weight'] = d100.tail.weight.toFixed(2) + '%'
  e['ring.total'] = String(d100.asset_id.length + d100.tail.n)
  const dd = a100.days['2024-05-30']
  const gi = dd.asset_id.indexOf(11419)
  e['day.label'] = '30 May 2024'
  e['day.published_move'] = signed(dd.published_return * 100) + '%'
  e['gram.weight'] = dd.weight[gi].toFixed(2) + '%'
  e['gram.supply'] = signed(dd.supply_change[gi] * 100) + '%'
  e['archive.responses'] = man.row_counts.raw_response.toLocaleString('en-US')
  e['archive.index_days'] = s100.dates.length.toLocaleString('en-US')
  e['archive.listings'] = fp.scope.listing_dates.length.toLocaleString('en-US')
  e['archive.assets'] = fp.scope.asset_ids.length.toLocaleString('en-US')
  e['archive.requested'] = (fp.scope.asset_ids.length + fp.scope.member_ids_without_price.length).toLocaleString('en-US')
  e['archive.price_rows'] = man.row_counts.asset_price.toLocaleString('en-US')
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
  e['checks.mb'] = (Object.values(man.files as Record<string, { bytes: number }>).reduce((s, f) => s + f.bytes, 0) / 1e6).toFixed(1)
  return e
}

describe('the landing data equals the export', () => {
  it('every figure equals the value recomputed here, and no figure is extra or missing', () => {
    expect(bundle.facts).toEqual(expected())
  })

  it('the recorded source hashes are the manifest hashes and the hashes of the files on disk', () => {
    const man = json('manifest.json')
    expect(Object.keys(bundle.sources).length).toBeGreaterThan(5)
    for (const [file, sha] of Object.entries(bundle.sources)) {
      expect(sha, `${file} against the manifest`).toBe(man.files[file].sha256)
      expect(createHash('sha256').update(bytes(`public/data/${file}`)).digest('hex'), `${file} on disk`).toBe(sha)
    }
  })

  it('the tiles are all 20 CMC20 names, the ring is 52 named names plus the pooled 48, and the bars are the day', () => {
    const date = json('manifest.json').date_range[1]
    const a20 = json('attribution/cmc20.json')
    const a100 = json('attribution/cmc100.json')
    const d20 = a20.days[date]
    expect(bundle.island.tiles).toHaveLength(d20.asset_id.length)
    bundle.island.tiles.forEach((t, i) => {
      if (i > 0) expect(t.weight).toBeLessThanOrEqual(bundle.island.tiles[i - 1].weight)
      const k = d20.asset_id.findIndex((id: number) => a20.assets[String(id)].symbol === t.sym)
      expect(t.weight).toBe(d20.weight[k])
    })
    const d100 = a100.days[date]
    expect(bundle.island.ring.named).toHaveLength(d100.asset_id.length)
    expect(bundle.island.ring.pooled.n).toBe(d100.tail.n)
    expect(bundle.island.ring.total).toBe(100)
    const sumNamed = bundle.island.ring.named.reduce((s, t) => s + t.weight, 0)
    expect(Math.abs(sumNamed + bundle.island.ring.pooled.weight - 100)).toBeLessThan(0.1)
    const dd = a100.days['2024-05-30']
    expect(bundle.island.day.bars).toHaveLength(12)
    for (const b of bundle.island.day.bars) {
      const k = dd.asset_id.findIndex((id: number) => a100.assets[String(id)].symbol === b.sym)
      expect(b.bp).toBeCloseTo(dd.relative[k] * 1e4, 9)
    }
    expect(bundle.island.day.bars.some((b) => b.sym === 'GRAM')).toBe(true)
    expect(bundle.island.checks.phrases).toEqual(CHECK_PHRASES)
    expect(bundle.island.unseen).toMatchObject({ pass: 5, cannot: 2, pending: 8, total: 15 })
  })
})

describe('the landing page cannot show a figure that did not come from the export', () => {
  const source = text('index.html')
  const html = renderChrome(source, 'landing', bundle.facts)

  it('every placeholder resolves, and none is left over', () => {
    const out = renderLanding(html, bundle)
    expect(out).not.toMatch(/\{\{/)
    expect(source.match(/\{\{fact:[^}]+\}\}/g)!.length).toBeGreaterThan(30)
  })

  it('every number span holds only a placeholder', () => {
    const spans = [...html.matchAll(/<span class="num"[^>]*>([^<]*)<\/span>/g)]
    expect(spans.length).toBeGreaterThan(15)
    for (const m of spans) expect(m[1], 'number span').toMatch(/^\{\{fact:[^}]+\}\}$/)
  })

  it('the table cells of the ledger are placeholders too', () => {
    const cells = [...html.matchAll(/<td class="num(?: big)?">([^<]*)<\/td>/g)]
    expect(cells.length).toBe(6)
    for (const m of cells) expect(m[1]).toMatch(/\{\{fact:[^}]+\}\}/)
  })

  it('the page names no data file and loads nothing from another site', () => {
    expect(html).not.toMatch(/["'(]\/?data\//)
    const urls = [...html.matchAll(/https?:\/\/[^"'\s<)]+/g)].map((m) => new URL(m[0]).host)
    for (const h of urls) expect(['github.com', 'heft-plum.vercel.app', 'coinmarketcap.com']).toContain(h)
  })

  it('the landing scripts pull in neither React nor d3 nor Observable Plot', () => {
    for (const f of readdirSync(new URL('src/landing', root)).filter((n) => n.endsWith('.ts'))) {
      expect(text(`src/landing/${f}`), f).not.toMatch(/from ['"](react|react-dom|d3|@observablehq\/plot)/)
    }
  })

  it('uses no gradient: no CSS function, no canvas gradient, no SVG paint server', () => {
    const files = ['index.html', 'src/landing/landing.css', 'src/shared/chrome.css', 'src/app-skin.css', 'scripts/chrome.mjs']
    for (const f of readdirSync(new URL('src/landing', root)).filter((n) => n.endsWith('.ts'))) files.push(`src/landing/${f}`)
    for (const f of files) expect(text(f), f).not.toMatch(/gradient\s*\(|create\w*gradient|<\w*gradient/i)
  })

  it('every README link in the page points at a heading the README has', () => {
    const readme = text('../README.md')
    const slug = (h: string) => h.toLowerCase().replace(/[`*_]/g, '').replace(/[^\w\s-]/g, '').trim().replace(/\s/g, '-')
    const slugs = new Set(readme.split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+\s*/, ''))))
    const anchors = [...html.matchAll(/github\.com\/midasbal\/Heft#([a-z0-9-]+)/g)].map((m) => m[1])
    expect(anchors.length).toBeGreaterThanOrEqual(2)
    for (const a of anchors) expect(slugs.has(a), a).toBe(true)
  })

  it('every in-page link has a target and every FAQ button controls a labelled region', () => {
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))
    for (const m of html.matchAll(/href="#([^"]+)"/g)) expect(ids.has(m[1]), `#${m[1]}`).toBe(true)
    const buttons = [...html.matchAll(/<button type="button" id="(faq-q\d)" aria-expanded="false" aria-controls="(faq-a\d)"/g)]
    expect(buttons).toHaveLength(7)
    for (const [, q, a] of buttons) expect(html).toMatch(new RegExp(`id="${a}" role="region" aria-labelledby="${q}"`))
  })

  it('the header links use landing anchors only, none of the explorer hashes, each with a section; one footer; no hero button but Enter the app', () => {
    const explorer = ['rebuild', 'day', 'budget', 'conformance', 'verify', 'replica', 'needs', 'unseen']
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
    for (const e of explorer) expect(ids, e).not.toContain(e)
    const spy = [...html.matchAll(/data-spy="([a-z]+)"/g)].map((m) => m[1])
    expect(new Set(spy)).toEqual(new Set(['stats', 'how', 'faq', 'enter']))
    for (const id of spy) expect(ids).toContain(id)
    expect(html).not.toMatch(/data-footer|curious|Still curious/i)
    const heroCta = html.match(/<p class="cta-row">([\s\S]*?)<\/p>/)![1]
    expect(heroCta.match(/<a /g)).toHaveLength(1)
  })

  it('has no em or en dashes in anything this round wrote', () => {
    const files = ['index.html', 'app/index.html', 'vercel.json', 'vite.config.ts', 'scripts/gate.mjs', 'scripts/landing-data.mjs', 'scripts/landing-data.d.mts', 'scripts/chrome.mjs', 'src/lib/hashScroll.ts', 'src/landing/landing.css', 'src/shared/chrome.css', 'src/app-skin.css', 'tests/landing.test.ts']
    for (const f of readdirSync(new URL('src/landing', root)).filter((n) => n.endsWith('.ts'))) files.push(`src/landing/${f}`)
    for (const f of readdirSync(new URL('src/shared', root)).filter((n) => n.endsWith('.ts'))) files.push(`src/shared/${f}`)
    for (const f of files) expect(text(f), f).not.toMatch(/[\u2013\u2014]/)
  })
})
