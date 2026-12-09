// The README's pictures: the banner, the logo files, and three charts, drawn as static SVG from the committed export
// (web/public/data) and written to docs/assets/. Run with `node scripts/readme-assets.mjs` from web/. tests/readme-assets.test.ts
// regenerates every file and compares it with what is committed, and recomputes the charts' figures from the export, so a
// picture in the README cannot say anything the export does not. Nothing here uses a gradient. The charts sit on their own dark
// card, so they read on GitHub's light and dark themes alike.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BEAM, VB, WORD } from './chrome.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const MINUS = '−'
const signed = (v, nd = 2) => (v >= 0 ? '+' : MINUS) + Math.abs(v).toFixed(nd)
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const C = { bg: '#070A12', card: '#0C1019', bone: '#E6EAF2', ink: '#0B0D14', blue: '#3861FB', tint: '#8CA8FB', muted: '#8F97A8', text2: '#B9C0CF', price: '#E4A249', supply: '#2DD8D3', residual: '#BE9DF7', green: '#16C784', rule: '#232A3A' }
const FONT = "Archivo, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"
const NS = 'xmlns="http://www.w3.org/2000/svg"'

// ---- the logo files, from the outlines the site uses -----------------------------------------------------------------------
const BEAM_POINTS = BEAM.match(/points="([^"]+)"/)[1]
const beam = (fill = C.blue) => `<polygon points="${BEAM_POINTS}" fill="${fill}"/>`
const word = (fill) => `<g transform="scale(1,-1)"><path d="${WORD}" fill="${fill}"/>${beam()}</g>`

function wordmark(letter, label) {
  return `<svg ${NS} viewBox="${VB}" role="img" aria-label="heft"><title>${label}</title>${word(letter)}</svg>\n`
}
// the mark is the "t" with its beam, as in the favicon; its box is 1000 units square around the glyph
const T_PATH = WORD.slice(WORD.lastIndexOf('M2345.8,-12'))
const markGroup = (letter) => `<g transform="scale(1,-1)"><path d="${T_PATH}" fill="${letter}"/>${beam()}</g>`
const MARK_VB = '2019.5 -862 1000 1000'
function mark(letter, label) {
  return `<svg ${NS} viewBox="${MARK_VB}" role="img" aria-label="heft mark"><title>${label}</title>${markGroup(letter)}</svg>\n`
}
function square() {
  const s = 0.7
  return `<svg ${NS} viewBox="0 0 1024 1024" role="img" aria-label="heft"><title>heft, square logo</title><rect width="1024" height="1024" fill="${C.bg}"/><g transform="translate(512 512) scale(${s} ${-s}) translate(-2519.5 -362)"><path d="${T_PATH}" fill="${C.bone}"/>${beam()}</g></svg>\n`
}

// ---- the banner ------------------------------------------------------------------------------------------------------------
function banner() {
  const W = 1280, H = 470
  const wmW = 480, wmH = (wmW * 755) / 2945
  const box = (x, label, sub) => `<g><rect x="${x}" y="362" width="236" height="64" rx="10" fill="${C.card}" stroke="${C.rule}"/><text x="${x + 118}" y="389" text-anchor="middle" font-size="17" font-weight="650" fill="${C.bone}">${label}</text><text x="${x + 118}" y="411" text-anchor="middle" font-size="12.5" fill="${C.muted}">${sub}</text></g>`
  const arrow = (x) => `<path d="M${x} 394h28m-8-7 8 7-8 7" fill="none" stroke="${C.blue}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
  const xs = [80, 80 + 236 + 48, 80 + 2 * (236 + 48), 80 + 3 * (236 + 48)]
  return `<svg ${NS} viewBox="0 0 ${W} ${H}" role="img" aria-label="heft: CoinMarketCap's CMC100 and CMC20, rebuilt from its own data. Archive, rebuild, attribute, verify." font-family="${FONT}"><title>heft</title>
<rect width="${W}" height="${H}" fill="${C.bg}"/>
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" fill="none" stroke="${C.rule}"/>
<g transform="translate(80 70) scale(${(wmW / 2945).toFixed(5)})"><g transform="translate(-60 740)">${word(C.bone)}</g></g>
<text x="80" y="${70 + wmH + 56}" font-size="30" font-weight="650" fill="${C.bone}">CoinMarketCap's CMC100 and CMC20, rebuilt from its own data.</text>
<text x="80" y="${70 + wmH + 96}" font-size="20" fill="${C.text2}">Price or supply, the open residual shown, and every check yours to rerun.</text>
<line x1="80" y1="334" x2="${W - 80}" y2="334" stroke="${C.rule}"/>
${box(xs[0], 'Archive', 'every response kept')}${arrow(xs[0] + 236 + 10)}${box(xs[1], 'Rebuild', 'from its own data')}${arrow(xs[1] + 236 + 10)}${box(xs[2], 'Attribute', 'price or supply')}${arrow(xs[2] + 236 + 10)}${box(xs[3], 'Verify', 'no key, no network')}
</svg>\n`
}

// ---- the charts ------------------------------------------------------------------------------------------------------------
const cardOpen = (W, H, label, title) => `<svg ${NS} viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" font-family="${FONT}"><title>${esc(title)}</title><rect width="${W}" height="${H}" rx="12" fill="${C.card}" stroke="${C.rule}"/>`
const txt = (x, y, s, o = {}) => `<text x="${x}" y="${y}" font-size="${o.size ?? 13}" fill="${o.fill ?? C.muted}"${o.anchor ? ` text-anchor="${o.anchor}"` : ''}${o.weight ? ` font-weight="${o.weight}"` : ''}>${esc(s)}</text>`

export function figures(dataDir) {
  const read = (p) => JSON.parse(readFileSync(join(dataDir, p), 'utf8'))
  const head = read('headlines.json')
  const s100 = read('series/cmc100.json')
  const rounding = read('rounding.json')
  const full = (c) => head.decompositions.find((d) => d.index_code === c && d.window === 'full')
  const r = rounding.indices.find((i) => i.index_code === 'cmc100')
  const at = new Map(s100.dates.map((d, i) => [d, i]))
  const resid = s100.methods.mcap_basis_published.residual
  const days = r.dates.map((d, i) => ({ date: d, res: Math.abs(resid[at.get(d)]) * 1e4, bound: r.bound_bp[i] }))
  return { head, s100, full, days, within: days.filter((x) => x.res <= x.bound).length }
}

function lineChart(F) {
  const { s100, full } = F
  const W = 880, H = 380, L = 56, R = 160, T = 62, B = 40
  const n = s100.dates.length
  const idx = []
  for (let i = 0; i < n; i += 7) idx.push(i)
  if (idx.at(-1) !== n - 1) idx.push(n - 1)
  const pub = s100.published_value
  const reb = s100.methods.mcap_basis_published.level
  const lo = 50, hi = 250
  const X = (i) => L + ((W - L - R) * i) / (n - 1)
  const Y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo))
  const poly = (v) => idx.map((i) => `${X(i).toFixed(1)},${Y(v[i]).toFixed(1)}`).join(' ')
  const grid = [50, 100, 150, 200, 250].map((v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" stroke="${C.rule}"/>${txt(L - 10, (Y(v) + 4).toFixed(1), v, { anchor: 'end', size: 12 })}`).join('')
  const years = s100.dates.map((d, i) => [d, i]).filter(([d]) => d.endsWith('-01-01')).map(([d, i]) => txt(X(i).toFixed(1), H - 14, d.slice(0, 4), { anchor: 'middle', size: 12 })).join('')
  const pf = pub.at(-1), rf = reb.at(-1)
  return `${cardOpen(W, H, `CMC100, the published level and our rebuild, 100 on ${s100.dates[0]}: ${pf.toFixed(2)} published and ${rf.toFixed(2)} rebuilt on ${s100.dates.at(-1)}`, 'CMC100, published and rebuilt')}
${txt(24, 32, 'CMC100: published and rebuilt', { size: 17, fill: C.bone, weight: 650 })}
${txt(24, 52, `100 on ${s100.dates[0]} to ${s100.dates.at(-1)}. The rebuild is price plus circulating supply on the published weights.`, { size: 12.5 })}
${grid}${years}
<polyline points="${poly(pub)}" fill="none" stroke="${C.blue}" stroke-width="3.4" stroke-linejoin="round"/>
<polyline points="${poly(reb)}" fill="none" stroke="${C.bone}" stroke-width="1.2" stroke-linejoin="round"/>
${txt(W - R + 10, (Y(pf) - 6).toFixed(1), `Published ${pf.toFixed(2)}`, { fill: C.tint, size: 13, weight: 650 })}
${txt(W - R + 10, (Y(rf) + 12).toFixed(1), `Rebuilt ${rf.toFixed(2)}`, { fill: C.bone, size: 13, weight: 650 })}
${txt(W - R + 10, (Y(pf) + 34).toFixed(1), `${signed(full('cmc100').published_return_pct)}%`, { fill: C.text2, size: 12 })}
</svg>\n`
}

function splitChart(F) {
  const { full } = F
  const W = 880, H = 300, L = 120, R = 40
  const rows = ['cmc100', 'cmc20'].map((c) => ({ c, d: full(c) }))
  const max = 30
  const X = (v) => L + ((W - L - R) * v) / max
  const bars = rows.map(({ c, d }, k) => {
    const y = 96 + k * 84
    const p = d.price_only_return_pct, s = d.supply_points, tot = d.published_return_pct
    return `${txt(24, y + 20, c.toUpperCase(), { fill: C.bone, size: 15, weight: 650 })}
<rect x="${X(0)}" y="${y}" width="${(X(p) - X(0)).toFixed(1)}" height="30" fill="${C.price}"/>
<rect x="${X(p).toFixed(1)}" y="${y}" width="${(X(p + s) - X(p)).toFixed(1)}" height="30" fill="${C.supply}"/>
<line x1="${X(tot).toFixed(1)}" x2="${X(tot).toFixed(1)}" y1="${y - 8}" y2="${y + 38}" stroke="${C.bone}" stroke-width="2"/>
${txt(L, y + 58, `published ${signed(tot)}% = price ${signed(p)}% + supply ${signed(s)} pts + open residual ${signed(d.residual_points)} pts`, { size: 12.5, fill: C.text2 })}`
  }).join('\n')
  const ticks = [0, 10, 20, 30].map((v) => `<line x1="${X(v)}" x2="${X(v)}" y1="76" y2="${H - 34}" stroke="${C.rule}"/>${txt(X(v), H - 16, `${v}%`, { anchor: 'middle', size: 12 })}`).join('')
  return `${cardOpen(W, H, `Price against supply: CMC100 published ${signed(full('cmc100').published_return_pct)}% = price ${signed(full('cmc100').price_only_return_pct)}% plus supply ${signed(full('cmc100').supply_points)} points; CMC20 published ${signed(full('cmc20').published_return_pct)}% = price ${signed(full('cmc20').price_only_return_pct)}% plus supply ${signed(full('cmc20').supply_points)} points`, 'Price against supply')}
${txt(24, 32, 'What moved the indices: price or circulating supply', { size: 17, fill: C.bone, weight: 650 })}
${txt(24, 52, 'Whole period, 1 January 2024 to 19 November 2026. The white mark is the published return.', { size: 12.5 })}
${ticks}
${bars}
<rect x="${W - 250}" y="14" width="10" height="10" fill="${C.price}"/>${txt(W - 234, 24, 'Price alone', { size: 12, fill: C.text2 })}<rect x="${W - 140}" y="14" width="10" height="10" fill="${C.supply}"/>${txt(W - 124, 24, 'Circulating supply', { size: 12, fill: C.text2 })}
</svg>\n`
}

function roundingChart(F) {
  const { days } = F
  const W = 880, H = 400, L = 56, R = 24, T = 62, B = 58
  const n = days.length
  const lo = Math.log10(0.01), hi = Math.log10(100)
  const X = (i) => L + ((W - L - R) * i) / (n - 1)
  const Y = (v) => T + (H - T - B) * (1 - (Math.log10(Math.max(v, 0.01)) - lo) / (hi - lo))
  const grid = [0.01, 0.1, 1, 10, 100].map((v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" stroke="${C.rule}"/>${txt(L - 10, (Y(v) + 4).toFixed(1), v, { anchor: 'end', size: 12 })}`).join('')
  const dots = days.map((d, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(d.res).toFixed(1)}" r="1.5" fill="${d.res <= d.bound ? C.residual : C.price}"/>`).join('')
  const bound = days.map((d, i) => `${X(i).toFixed(1)},${Y(d.bound).toFixed(1)}`).join(' ')
  const yr = days.map((d, i) => [d.date, i]).filter(([d]) => d.endsWith('-01-02') || d.endsWith('-01-01')).map(([d, i]) => txt(X(i).toFixed(1), H - 36, d.slice(0, 4), { anchor: 'middle', size: 12 })).join('')
  return `${cardOpen(W, H, `CMC100 daily residual against the worst-case rounding bound: ${F.within} of ${n} days are within the bound`, 'CMC100 daily residual against the rounding bound')}
${txt(24, 32, 'CMC100: the daily residual against the rounding bound', { size: 17, fill: C.bone, weight: 650 })}
${txt(24, 52, `Basis points, log scale. ${F.within} of ${n} days are within the worst-case rounding bound; ${n - F.within} are not.`, { size: 12.5 })}
${grid}${yr}
${dots}
<polyline points="${bound}" fill="none" stroke="${C.bone}" stroke-width="1.2" stroke-linejoin="round" opacity="0.9"/>
<circle cx="${L + 8}" cy="${H - 14}" r="4" fill="${C.residual}"/>${txt(L + 20, H - 10, 'Daily residual, within the bound', { size: 12, fill: C.text2 })}
<circle cx="${L + 250}" cy="${H - 14}" r="4" fill="${C.price}"/>${txt(L + 262, H - 10, 'Daily residual, above the bound', { size: 12, fill: C.text2 })}
<line x1="${L + 470}" x2="${L + 492}" y1="${H - 14}" y2="${H - 14}" stroke="${C.bone}" stroke-width="1.5"/>${txt(L + 500, H - 10, 'Worst-case rounding bound', { size: 12, fill: C.text2 })}
</svg>\n`
}

/** Every generated file, by its path under docs/assets/. */
export function buildAssets(dataDir) {
  const F = figures(dataDir)
  return {
    'banner.svg': banner(),
    'logo/heft-wordmark-light.svg': wordmark(C.bone, 'heft wordmark, for dark backgrounds'),
    'logo/heft-wordmark-dark.svg': wordmark(C.ink, 'heft wordmark, for light backgrounds'),
    'logo/heft-mark.svg': mark(C.bone, 'heft mark, for dark backgrounds'),
    'logo/heft-mark-dark.svg': mark(C.ink, 'heft mark, for light backgrounds'),
    'logo/heft-logo-square.svg': square(),
    'cmc100-published-vs-rebuilt.svg': lineChart(F),
    'price-vs-supply.svg': splitChart(F),
    'residual-vs-rounding.svg': roundingChart(F),
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = join(here, '..', '..', 'docs', 'assets')
  for (const [name, svg] of Object.entries(buildAssets(join(here, '..', 'public', 'data')))) {
    mkdirSync(dirname(join(out, name)), { recursive: true })
    writeFileSync(join(out, name), svg)
    console.log(`docs/assets/${name}  ${svg.length} bytes`)
  }
}
