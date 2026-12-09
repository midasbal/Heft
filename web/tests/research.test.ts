// Holds the Research page to the export and to the explorer. Every figure on it passes through scripts/research-data.mjs;
// this test recomputes each research-only figure independently from web/public/data, and checks the page's structure:
// six topics in order, each linking into real explorer sections, the three outside works cited by exact title and nothing more.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { renderChrome } from '../scripts/chrome.mjs'
import { buildResearchData, renderResearch, TOPICS } from '../scripts/research-data.mjs'

const root = new URL('..', import.meta.url)
const text = (p: string) => readFileSync(new URL(p, root), 'utf8')
const json = (p: string) => JSON.parse(text(`public/data/${p}`))
const bundle = buildResearchData(new URL('public/data', root).pathname)
const f = bundle.facts
const MINUS = '−'
const signed = (v: number, nd = 2) => (v >= 0 ? '+' : MINUS) + Math.abs(v).toFixed(nd)
const html = renderResearch(renderChrome(text('research/index.html'), 'research', f), bundle)

describe('research figures equal the export', () => {
  it('01 rules: the counts and the numbers behind the grades', () => {
    const c = json('conformance.json')
    const n = (r: string) => c.rows.filter((x: { result: string }) => x.result === r).length
    expect(f['rules.total']).toBe(String(c.rows.length))
    expect(f['rules.pass']).toBe(String(n('pass')))
    expect(f['rules.partial']).toBe(String(n('partial')))
    expect(f['rules.mismatch']).toBe(String(n('mismatch')))
    const text_ = (id: string) => c.rows.find((x: { id: string }) => x.id === id).value_text
    expect(f['rules.select100']).toBe(text_('selection_cmc100'))
    expect(f['rules.select20']).toBe(text_('selection_cmc20'))
    expect(f['rules.first']).toBe(text_('rebalance_on_first'))
    expect(f['rules.stable']).toBe(text_('stablecoins_excluded'))
  })
  it('02 supply: the events and the split of the return', () => {
    const s = json('supply_events.json')
    expect(f['supply.events']).toBe(String(s.events.length))
    expect(f['supply.threshold']).toBe(String(s.threshold_bp))
    const h = json('headlines.json')
    const d = h.decompositions.find((x: { index_code: string; window: string }) => x.index_code === 'cmc100' && x.window === 'full')
    expect(f['cmc100.return']).toBe(signed(d.published_return_pct) + '%')
    expect(f['cmc100.price_only']).toBe(signed(d.price_only_return_pct) + '%')
    expect(f['cmc100.supply']).toBe(signed(d.supply_points))
  })
  it('03 residual: the open residual, the level error and the rounding bound', () => {
    const h = json('headlines.json')
    const d = h.decompositions.find((x: { index_code: string; window: string }) => x.index_code === 'cmc100' && x.window === 'full')
    const r = h.reconciliation.find((x: { index_code: string }) => x.index_code === 'cmc100')
    expect(f['resid.points']).toBe(signed(d.residual_points))
    expect(f['resid.level']).toBe(signed(r.final_level_error_pct) + '%')
    expect(f['resid.daily']).toBe(r.mean_abs_daily_error_pp.toFixed(3))
    const ro = json('rounding.json')
    for (const c of ['cmc100', 'cmc20']) {
      const m = ro.indices.find((i: { index_code: string }) => i.index_code === c).measures.find((x: { name: string }) => x.name === 'all')
      expect(f[`round.${c}`]).toBe((m.guaranteed_unexplained * 100).toFixed(1) + '%')
    }
  })
  it('04 replica and ablation', () => {
    const rep = json('replica.json')
    const pure = (c: string) => rep.variants.find((v: { index_code: string; variant: string }) => v.index_code === c && v.variant === 'pure')
    expect(f['replica.final']).toBe(signed(pure('cmc100').stats.final_level_error_pct) + '%')
    expect(f['replica.final20']).toBe(signed(pure('cmc20').stats.final_level_error_pct) + '%')
    const o = json('ablation.json').indices.find((i: { index_code: string }) => i.index_code === 'cmc100').monthly.overall
    expect(f['abl.months']).toBe(String(o.months))
    expect(f['abl.farther']).toBe(String(o.frozen_farther_months))
    expect(f['abl.frozen']).toBe(o.median_frozen_miss_pct.toFixed(3) + '%')
    expect(f['abl.live']).toBe(o.median_live_miss_pct.toFixed(3) + '%')
  })
  it('05 checks and 06 the unseen test', () => {
    const man = json('manifest.json')
    expect(f['export.files']).toBe(String(Object.keys(man.files).length))
    expect(f['export.days']).toBe(Number(man.days).toLocaleString('en-US'))
    expect(f['checks.count']).toBe('12')
    const r = json('unseen.json').results[0]
    const tests = JSON.parse(r.text).tests as { result: string }[]
    const n = (s: string) => tests.filter((t) => t.result === s).length
    expect([f['unseen.pass'], f['unseen.cannot'], f['unseen.pending'], f['unseen.total']]).toEqual([String(n('pass')), String(n('cannot reject yet')), String(n('pending')), String(tests.length)])
    expect(`${f['unseen.pass']} pass, ${f['unseen.cannot']} cannot reject yet, ${f['unseen.pending']} pending, as of ${f['unseen.scored']}`).toBe('5 pass, 2 cannot reject yet, 8 pending, as of 3 Dec 2026')
  })
})

describe('the page', () => {
  it('has no unfilled placeholder and six topics in order', () => {
    expect(html).not.toMatch(/\{\{/)
    const ids = [...html.matchAll(/<section class="topic" id="([a-z]+)"/g)].map((m) => m[1])
    expect(ids).toEqual(['rules', 'supply', 'residual', 'replica', 'checks', 'unseen'])
    expect(ids).toEqual(TOPICS.map((t: { id: string }) => t.id))
    for (const t of TOPICS) expect(html).toContain(`>${t.title}</span></p>`)
  })
  it('every figure on a slab is the same text as its list item and its accessible name', () => {
    for (const t of bundle.topics) {
      expect(bundle.blocks.stack).toContain(`>${t.figureText}</text>`)
      expect(bundle.blocks.stack_list).toContain(`<span class="sl-f">${t.figureText}</span>`)
      expect(bundle.blocks.stack).toContain(`aria-label="${t.no} ${t.title}: ${t.figureText}"`)
    }
    expect((bundle.blocks.stack.match(/<a class="slab"/g) ?? []).length).toBe(6)
    expect(bundle.blocks.stack).toContain('<use href="#wm"/>')
    expect(bundle.blocks.stack).not.toMatch(/gradient/i)
  })
  it('each topic links to explorer sections that exist', () => {
    const app = ['rebuild', 'day', 'budget', 'conformance', 'verify', 'replica', 'needs', 'unseen']
    const inner = ['boundaries']
    const targets = [...html.matchAll(/href="\/app\/#([a-z-]+)"/g)].map((m) => m[1])
    expect(targets.length).toBeGreaterThanOrEqual(10)
    for (const t of targets) expect([...app, ...inner]).toContain(t)
    expect(text('src/components/Boundaries.tsx')).toContain('id="boundaries"')
    for (const id of app) expect(text('src/App.tsx')).toContain(`id: '${id}'`)
  })
  it('cites the three outside works by exact title, with no links to them', () => {
    const plain = html.replace(/&ldquo;/g, '“').replace(/&rdquo;/g, '”').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ')
    expect(plain).toContain('International Organization of Securities Commissions (IOSCO), “Principles for Financial Benchmarks: Final Report”, July 2013.')
    expect(plain).toContain('Nosek, Ebersole, DeHaven and Mellor, “The preregistration revolution”, Proceedings of the National Academy of Sciences, 2018.')
    expect(plain).toContain('Monya Baker, “1,500 scientists lift the lid on reproducibility”, Nature, 2016.')
    const refs = [...html.matchAll(/<aside class="ref"[\s\S]*?<\/aside>/g)].map((m) => m[0])
    expect(refs.length).toBe(3)
    for (const r of refs) expect(r).not.toMatch(/<a /)
  })
  it('the header links to Research on every page, and the footer too', () => {
    for (const page of ['landing', 'app', 'research'] as const) {
      const out = renderChrome('{{shared:header}}{{shared:footer}}', page, f)
      expect((out.match(/href="\/research\/"/g) ?? []).length).toBe(3)
    }
    expect(renderChrome('{{shared:header}}', 'research', f)).toContain('href="/research/" aria-current="page"')
  })
  it('has no gradient and no em or en dash anywhere in its files', () => {
    const files = ['research/index.html', 'src/research/research.css', 'src/research/main.ts', 'scripts/research-data.mjs', 'scripts/research-data.d.mts', 'src/components/More.tsx', 'src/components/SectionIndex.tsx', 'src/lib/openMore.ts', 'src/lib/hashScroll.ts', 'src/app-skin.css']
    for (const file of files) expect(text(file), file).not.toMatch(/[\u2013\u2014]/)
    for (const file of ['src/research/research.css', 'src/app-skin.css']) expect(text(file), file).not.toMatch(/gradient\s*\(/i)
    expect(readdirSync(new URL('src/research', root)).sort()).toEqual(['main.ts', 'research.css'])
    expect(html).not.toMatch(/gradient/i)
  })
})
