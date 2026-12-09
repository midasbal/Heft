// Holds the Docs section to the export and to itself: every figure on a page is the export's, every number written in the
// markdown is also in the README, every internal link goes to a real page or section, and the chrome links to /docs/.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { renderChrome } from '../scripts/chrome.mjs'
import { GROUPS, PAGES, buildDocs, docsFacts, fillFacts, renderDocsPage } from '../scripts/docs.mjs'

const root = new URL('..', import.meta.url)
const text = (p: string) => readFileSync(new URL(p, root), 'utf8')
const json = (p: string) => JSON.parse(text(`public/data/${p}`))
const dataDir = new URL('public/data', root).pathname
const docsDir = new URL('docs', root).pathname
const bundle = buildDocs(dataDir, docsDir)
const f = bundle.facts
const MINUS = '−'
const signed = (v: number, nd = 2) => (v >= 0 ? '+' : MINUS) + Math.abs(v).toFixed(nd)
const readme = text('../README.md').replace(/\s+/g, ' ')
const APP = ['rebuild', 'day', 'budget', 'conformance', 'verify', 'replica', 'needs', 'unseen']

describe('the page list', () => {
  it('has the user and developer pages in order, each with a markdown file and a unique address', () => {
    expect(GROUPS).toEqual(['User Docs', 'Developer Docs'])
    expect(PAGES.filter((p) => p.group === 0).map((p) => p.title)).toEqual([
      'Introduction', 'A tour of the site', 'Reading the index chart', 'A day’s move, price or supply', 'The rules and how close they hold',
      'What does not reconcile', 'Rebuilding from scratch', 'Check it in your browser', 'The test on unseen data', 'Glossary',
    ])
    expect(PAGES.filter((p) => p.group === 1).map((p) => p.title)).toEqual([
      'Architecture', 'Install and first run', 'Commands and what each needs', 'The export', 'heft verify, check by check',
      'Reproduce from nothing', 'The unseen-data registration and scoring', 'Method details', 'Honest limits',
    ])
    expect(new Set(bundle.pages.map((p) => p.url)).size).toBe(19)
    expect(bundle.pages[0].url).toBe('/docs/')
    expect(readdirSync(docsDir).filter((n) => n.endsWith('.md')).sort()).toEqual(PAGES.map((p) => `${p.file}.md`).sort())
  })
})

describe('figures equal the export', () => {
  it('the docs-only facts', () => {
    const h = json('headlines.json')
    const full = h.decompositions.find((d: { index_code: string; window: string }) => d.index_code === 'cmc100' && d.window === 'full')
    const rec = (c: string) => h.reconciliation.find((r: { index_code: string }) => r.index_code === c)
    expect(f['cmc100.price_level']).toBe(full.price_only_end_level.toFixed(2))
    expect(f['cmc100.price_gap']).toBe(signed(rec('cmc100').price_only_final_level_error_pct) + '%')
    expect(f['resid20.level']).toBe(signed(rec('cmc20').final_level_error_pct) + '%')
    const s = json('budget.json').shares.find((x: { index_code: string }) => x.index_code === 'cmc100')
    expect(f['cmc100.exact_gap']).toBe(signed(s.level_error_exact_weights_pct, 3) + '%')
    for (const c of ['cmc100', 'cmc20']) {
      const m = json('rounding.json').indices.find((i: { index_code: string }) => i.index_code === c).measures.find((x: { name: string }) => x.name === 'all')
      expect(f[`round.ratio${c.slice(3)}`]).toBe((m.rms_residual_bp / m.rms_typical_bp).toFixed(1))
    }
    const fp = json('fingerprint.json')
    expect(f['listing.dates']).toBe(String(fp.scope.listing_dates.length))
    expect(f['method.version']).toBe(json('manifest.json').method_version)
    expect(f['assets.requested']).toBe(f['archive.requested'])
    expect(docsFacts(dataDir)).toEqual(f)
  })
  it('the visuals: stat cards, the price-versus-supply bar, the rule and unseen bars, the layers chart', () => {
    const intro = bundle.pages[0].html
    for (const v of [f['export.days'], f['ring.total'], f['checks.count'], f['supply.events']]) expect(intro).toContain(`<div class="stat-v">${v}</div>`)
    const h = json('headlines.json')
    const full = h.decompositions.find((d: { index_code: string; window: string }) => d.index_code === 'cmc100' && d.window === 'full')
    const total = full.published_return_pct
    expect(intro).toContain(`width:${((full.price_only_return_pct / total) * 100).toFixed(2)}%`)
    expect(intro).toContain(`width:${((full.supply_points / total) * 100).toFixed(2)}%`)
    const rules = bundle.pages.find((p) => p.slug === 'rules')!.html
    const c = json('conformance.json')
    expect(rules).toContain(`aria-label="${c.pass_count} pass, ${c.partial_count} partial, ${c.mismatch_count} mismatch"`)
    const un = bundle.pages.find((p) => p.slug === 'unseen')!.html
    expect(un).toContain(`aria-label="${f['unseen.pass']} pass, ${f['unseen.cannot']} cannot reject yet, ${f['unseen.pending']} pending"`)
    const ch = bundle.pages.find((p) => p.slug === 'chart')!.html
    const s = json('series/cmc100.json')
    expect(ch).toContain(`Published <b>${s.published_value.at(-1).toFixed(2)}</b>`)
    for (const [name, m] of [['Price only', 'price_basis_published'], ['+ Supply', 'mcap_basis_published'], ['+ Exact weights', 'mcap_basis_exact']] as const) expect(ch).toContain(`${name} <b>${s.methods[m].level.at(-1).toFixed(2)}</b>`)
  })
  it('the export page lists every manifest file with its size and hash prefix', () => {
    const man = json('manifest.json')
    const html = bundle.pages.find((p) => p.slug === 'export')!.html
    expect((html.match(/<tr><th scope="row"><code>/g) ?? []).length).toBe(Object.keys(man.files).length)
    for (const [name, file] of Object.entries(man.files) as [string, { bytes: number; sha256: string }][]) {
      expect(html).toContain(`<code>${name}</code>`)
      expect(html).toContain(`<code>${file.sha256.slice(0, 12)}</code>`)
      expect(html).toContain(file.bytes >= 1e6 ? `${(file.bytes / 1e6).toFixed(2)} MB` : `${Math.round(file.bytes / 1e3)} KB`)
    }
  })
  it('the checks list is the one the explorer runs, in order', () => {
    const list = text('src/verify/list.ts')
    const phrases = [...list.matchAll(/\{ id: '([a-z]+)', phrase: '([^']+)' \}/g)].map((m) => m[2])
    expect(phrases.length).toBe(Number(f['checks.count']))
    const html = bundle.pages.find((p) => p.slug === 'browser')!.html
    expect([...html.matchAll(/<li>([^<]+)<\/li>/g)].map((m) => m[1]).filter((t) => phrases.includes(t))).toEqual(phrases)
  })
})

describe('every number written in the markdown is in the README', () => {
  it('a number of three digits or a decimal, outside code, is either a filled figure or in the README', () => {
    const bad: string[] = []
    for (const p of PAGES) {
      let raw = text(`docs/${p.file}.md`)
      raw = raw.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '').replace(/\{\{[^}]*\}\}/g, '')
      for (const m of raw.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
        const tok = m[0].replace(/,$/, '')
        if (!/\./.test(tok) && tok.replace(/,/g, '').length < 3) continue
        if (!readme.includes(tok)) bad.push(`${p.file}: ${tok}`)
      }
    }
    expect(bad).toEqual([])
  })
})

describe('the pages', () => {
  const ids = (html: string) => new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))
  it('have no unfilled placeholder, one title, and a copy that begins with it', () => {
    for (const p of bundle.pages) {
      const html = renderDocsPage(p, bundle)
      expect(html, p.file).not.toMatch(/\{\{/)
      expect((html.match(/<h1>/g) ?? []).length).toBe(1)
      expect(p.markdown.startsWith(`# ${p.title}\n\n${p.lead}\n`)).toBe(true)
      expect(p.markdown).not.toMatch(/\{\{|:::/)
    }
  })
  it('link only to pages, sections and anchors that exist', () => {
    const urls = new Set(bundle.pages.map((p) => p.url))
    for (const p of bundle.pages) {
      const html = renderDocsPage(p, bundle)
      const own = ids(html)
      for (const m of html.matchAll(/href="([^"]+)"/g)) {
        const h = m[1]
        if (/^https?:/.test(h) || h.startsWith('/src/') || h === '/favicon.svg') continue
        if (h.startsWith('#')) expect(own.has(h.slice(1)), `${p.file} ${h}`).toBe(true)
        else if (h.startsWith('/app/#')) expect(APP, `${p.file} ${h}`).toContain(h.slice(6))
        else if (h.startsWith('/docs/')) expect(urls.has(h.split('#')[0]), `${p.file} ${h}`).toBe(true)
        else if (h.startsWith('/#')) expect(['how', 'faq', 'enter'], `${p.file} ${h}`).toContain(h.slice(2))
        else expect(['/', '/app/', '/research/'], `${p.file} ${h}`).toContain(h)
      }
    }
  })
  it('chain previous and next through all nineteen, and mark the current page in the sidebar', () => {
    bundle.pages.forEach((p, i) => {
      const html = renderDocsPage(p, bundle)
      expect(html.includes('rel="prev"')).toBe(i > 0)
      expect(html.includes('rel="next"')).toBe(i < bundle.pages.length - 1)
      if (i > 0) expect(html).toContain(`href="${bundle.pages[i - 1].url}" rel="prev"`)
      if (i < bundle.pages.length - 1) expect(html).toContain(`href="${bundle.pages[i + 1].url}" rel="next"`)
      expect((html.match(/aria-current="page"/g) ?? []).length).toBe(3) // the Docs link in the header pill and in its menu, and this page in the sidebar
      expect(html).toContain(`<a href="${p.url}" aria-current="page">`)
    })
  })
  it('index every page title and heading for the search', () => {
    expect(bundle.search.length).toBe(19)
    for (const [i, e] of bundle.search.entries()) {
      expect(e.t).toBe(bundle.pages[i].title)
      expect(e.h.map((h) => h.i)).toEqual(bundle.pages[i].headings.map((h) => h.id))
    }
  })
  it('the header and the footer link to /docs/ on every page', () => {
    for (const page of ['landing', 'app', 'research', 'docs'] as const) {
      const out = renderChrome('{{shared:header}}{{shared:footer}}', page, f)
      expect((out.match(/href="\/docs\/"/g) ?? []).length).toBe(page === 'docs' ? 3 : 3)
    }
  })
  it('have no gradient and no em or en dash in the docs files', () => {
    const files = ['scripts/docs.mjs', 'scripts/docs-visuals.mjs', 'scripts/docs.d.mts', 'src/docs/main.ts', 'src/docs/docs.css', 'tests/docs.test.ts', ...PAGES.map((p) => `docs/${p.file}.md`)]
    for (const file of files) expect(text(file), file).not.toMatch(/[\u2013\u2014]/)
    expect(text('src/docs/docs.css')).not.toMatch(/gradient\s*\(/i)
    for (const p of bundle.pages) expect(renderDocsPage(p, bundle)).not.toMatch(/gradient/i)
  })
  it('the sources exist', () => {
    for (const p of PAGES) expect(existsSync(new URL(`docs/${p.file}.md`, root))).toBe(true)
    expect(fillFacts('{{fact:method.version}}', f)).toBe('m3.1')
  })
})
