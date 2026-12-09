// Holds the README's pictures to the export. Every file in docs/assets is regenerated from web/public/data and must equal what
// is committed; the charts' figures are recomputed here independently; the logos use the site's outlines; every relative link
// and image in the README points at something that exists, and every in-page link at a heading the README has.
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BEAM, WORD } from '../scripts/chrome.mjs'
import { buildAssets, figures } from '../scripts/readme-assets.mjs'

const root = new URL('..', import.meta.url)
const repo = new URL('../..', import.meta.url)
const dataDir = new URL('public/data', root).pathname
const json = (p: string) => JSON.parse(readFileSync(new URL(`public/data/${p}`, root), 'utf8'))
const asset = (p: string) => readFileSync(new URL(`docs/assets/${p}`, repo), 'utf8')
const assets = buildAssets(dataDir)
const MINUS = '−'
const signed = (v: number, nd = 2) => (v >= 0 ? '+' : MINUS) + Math.abs(v).toFixed(nd)

describe('the generated files equal the committed ones', () => {
  it('every SVG in docs/assets is what the generator draws from the export now', () => {
    expect(Object.keys(assets).sort()).toEqual([
      'banner.svg', 'cmc100-published-vs-rebuilt.svg', 'logo/heft-logo-square.svg', 'logo/heft-mark-dark.svg', 'logo/heft-mark.svg',
      'logo/heft-wordmark-dark.svg', 'logo/heft-wordmark-light.svg', 'price-vs-supply.svg', 'residual-vs-rounding.svg',
    ])
    for (const [name, svg] of Object.entries(assets)) expect(asset(name), name).toBe(svg)
  })
})

describe('the charts say what the export says', () => {
  it('published against rebuilt', () => {
    const s = json('series/cmc100.json')
    const svg = asset('cmc100-published-vs-rebuilt.svg')
    expect(svg).toContain(`Published ${s.published_value.at(-1).toFixed(2)}`)
    expect(svg).toContain(`Rebuilt ${s.methods.mcap_basis_published.level.at(-1).toFixed(2)}`)
    expect(svg).toContain(`${s.published_value.at(-1).toFixed(2)} published and ${s.methods.mcap_basis_published.level.at(-1).toFixed(2)} rebuilt`)
  })
  it('price against supply, both indices', () => {
    const svg = asset('price-vs-supply.svg')
    for (const c of ['cmc100', 'cmc20']) {
      const d = json('headlines.json').decompositions.find((x: { index_code: string; window: string }) => x.index_code === c && x.window === 'full')
      expect(svg).toContain(`published ${signed(d.published_return_pct)}% = price ${signed(d.price_only_return_pct)}% + supply ${signed(d.supply_points)} pts + open residual ${signed(d.residual_points)} pts`)
    }
  })
  it('the residual against the rounding bound: the count of days within it', () => {
    const r = json('rounding.json').indices.find((i: { index_code: string }) => i.index_code === 'cmc100')
    const s = json('series/cmc100.json')
    const at = new Map(s.dates.map((d: string, i: number) => [d, i]))
    const within = r.dates.filter((d: string, i: number) => Math.abs(s.methods.mcap_basis_published.residual[at.get(d) as number]) * 1e4 <= r.bound_bp[i]).length
    expect(within).toBe(842)
    expect(figures(dataDir).within).toBe(within)
    expect(asset('residual-vs-rounding.svg')).toContain(`${within} of ${r.dates.length} days are within the worst-case rounding bound`)
    expect((asset('residual-vs-rounding.svg').match(/<circle cx="[\d.]+" cy="[\d.]+" r="1.5"/g) ?? []).length).toBe(r.dates.length)
  })
})

describe('the logos and the banner', () => {
  it('use the site\'s outlines and the beam in CMC blue, and no gradient', () => {
    for (const f of ['logo/heft-wordmark-light.svg', 'logo/heft-wordmark-dark.svg']) {
      expect(asset(f)).toContain(WORD)
      expect(asset(f)).toContain(BEAM.match(/points="([^"]+)"/)![1])
    }
    expect(asset('logo/heft-wordmark-light.svg')).toContain('fill="#E6EAF2"')
    expect(asset('logo/heft-wordmark-dark.svg')).toContain('fill="#0B0D14"')
    expect(asset('logo/heft-logo-square.svg')).toContain('fill="#070A12"')
    for (const f of Object.keys(assets)) {
      if (f.startsWith('logo/') || f === 'banner.svg') expect(asset(f), f).toContain('#3861FB')
      expect(asset(f), f).not.toMatch(/gradient/i)
      expect(asset(f), f).not.toMatch(/[–—]/)
    }
  })
  it('have PNG renders at the stated sizes', () => {
    const size = (p: string) => {
      const b = readFileSync(new URL(`docs/assets/logo/${p}`, repo))
      expect(b.subarray(1, 4).toString()).toBe('PNG')
      return [b.readUInt32BE(16), b.readUInt32BE(20)]
    }
    expect(size('heft-wordmark-light.png')[0]).toBe(2000)
    expect(size('heft-wordmark-dark.png')[0]).toBe(2000)
    for (const n of ['heft-mark', 'heft-mark-dark', 'heft-logo-square']) {
      expect(size(`${n}-512.png`)).toEqual([512, 512])
      expect(size(`${n}-1024.png`)).toEqual([1024, 1024])
    }
  })
})

describe('the README', () => {
  const readme = readFileSync(new URL('README.md', repo), 'utf8')
  const slug = (h: string) => h.toLowerCase().replace(/[^\w\- ]/g, '').replace(/ /g, '-')
  it('links to files and images that exist, and to headings it has', () => {
    const noCode = readme.replace(/```[\s\S]*?```/g, '')
    const slugs = new Set([...noCode.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1].trim())))
    const targets = [...noCode.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).concat([...noCode.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]))
    expect(targets.length).toBeGreaterThan(40)
    const bad: string[] = []
    for (const t of targets) {
      if (/^https?:/.test(t) || t.startsWith('mailto:')) continue
      if (t.startsWith('#')) { if (!slugs.has(t.slice(1))) bad.push(t); continue }
      const path = t.split('#')[0]
      if (path.startsWith('../../actions/')) continue // the CI badge and its page: GitHub paths
      if (!existsSync(new URL(path, repo))) bad.push(t)
    }
    expect(bad).toEqual([])
  })
  it('keeps the headings the site and the tests point at, and the corrected wording', () => {
    for (const h of ['Check it: one command, no API key', 'Reproduce the dataset from nothing', 'Reproducible scope', 'The value fingerprint', 'Honest limits', 'Data and attribution']) expect(readme).toContain(`\n${h.startsWith('Reproducible') || h.startsWith('The value') ? '### ' : '## '}${h}\n`)
    expect(readme).toContain('after the registration was committed (commit e43750a), in what was then a private')
    expect(readme).not.toMatch(/registration was published/)
    expect(readme).not.toMatch(/pre-registered/i)
    expect(readme).toContain('Parts of the code were written with AI coding assistants and reviewed by the author.')
    expect(readme).not.toMatch(/[–—]/)
    expect(readme).not.toMatch(/license/i)
  })
})
