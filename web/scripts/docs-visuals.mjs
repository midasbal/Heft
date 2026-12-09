// The Docs pages' visuals, drawn from the export at build time in plain SVG and HTML (no chart library on the pages).
// Every figure comes from web/public/data through the same functions the other pages use.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildLandingData } from './landing-data.mjs'

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const MINUS = '−'
const signed = (v, nd = 2) => (v >= 0 ? '+' : MINUS) + Math.abs(v).toFixed(nd)
const commas = (n) => Number(n).toLocaleString('en-US')

export const SECTIONS = [
  ['rebuild', '01', 'Rebuild the index', 'published beside rebuilt, with layers'],
  ['day', '02', 'A day or a period', 'what moved the index, price or supply'],
  ['budget', '03', 'How close, and why', 'the residual and the rounding bound'],
  ['conformance', '04', 'Its own rules', 'each stated rule, graded'],
  ['verify', '05', 'Check it yourself', 'the checks, in your browser'],
  ['replica', '06', 'Rebuilt from scratch', 'without the published weights'],
  ['needs', '07', 'What it needs', 'one input switched off at a time'],
  ['unseen', '08', 'On new data', 'the registered test'],
]

export function buildVisuals(dataDir, facts) {
  const read = (p) => JSON.parse(readFileSync(join(dataDir, p), 'utf8'))
  const head = read('headlines.json')
  const conf = read('conformance.json')
  const man = read('manifest.json')
  const abl = read('ablation.json')
  const s100 = read('series/cmc100.json')
  const landing = buildLandingData(dataDir)
  const full = head.decompositions.find((d) => d.index_code === 'cmc100' && d.window === 'full')
  const V = {}

  // key figures as stat cards
  const card = (v, l, c = '') => `<div class="stat"><div class="stat-v${c ? ' ' + c : ''}">${esc(v)}</div><div class="stat-l">${esc(l)}</div></div>`
  V.stats = `<div class="stats" data-reveal>${card(facts['export.days'], 'days of both indices')}${card(facts['ring.total'], 'names in CMC100 on the last day')}${card(facts['checks.count'], 'checks you can run in your browser')}${card(facts['supply.events'], `supply events of ${facts['supply.threshold']} bp or more`)}</div>`

  // price versus supply, CMC100 since 1 January 2024
  const total = full.published_return_pct
  const pw = (full.price_only_return_pct / total) * 100
  const sw = (full.supply_points / total) * 100
  V.splitbar = `<figure class="viz splitbar" data-reveal><figcaption class="micro">CMC100, ${esc(facts['data.start'])} to ${esc(facts['data.label'])}: ${esc(facts['cmc100.return'])}</figcaption>
<div class="bar" role="img" aria-label="${esc(`Price ${facts['cmc100.price_only']}, supply ${facts['cmc100.supply']} points, open residual ${facts['resid.points']} points, together ${facts['cmc100.return']}`)}"><span class="seg price" style="width:${pw.toFixed(2)}%"></span><span class="seg supply" style="width:${sw.toFixed(2)}%"></span></div>
<ul class="legend"><li><i class="sw price"></i>Price alone <b>${esc(facts['cmc100.price_only'])}</b></li><li><i class="sw supply"></i>Circulating supply <b>${esc(facts['cmc100.supply'])} points</b></li><li><i class="sw residual"></i>Open residual <b>${esc(facts['resid.points'])} points</b></li></ul></figure>`

  // the chart's layers, drawn from the real series (weekly samples)
  const W = 720, H = 280, L = 44, R = 14, T = 14, B = 30
  const lines = [
    ['Published', s100.published_value, 'published', 2.6],
    ['Price only', s100.methods.price_basis_published.level, 'price', 1.6],
    ['+ Supply', s100.methods.mcap_basis_published.level, 'supply', 1.6],
    ['+ Exact weights', s100.methods.mcap_basis_exact.level, 'exact', 1.2],
  ]
  const n = s100.dates.length
  const idx = []
  for (let i = 0; i < n; i += 7) idx.push(i)
  if (idx.at(-1) !== n - 1) idx.push(n - 1)
  const all = lines.flatMap(([, v]) => idx.map((i) => v[i]))
  const lo = Math.floor(Math.min(...all) / 50) * 50, hi = Math.ceil(Math.max(...all) / 50) * 50
  const X = (i) => L + ((W - L - R) * i) / (n - 1)
  const Y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo))
  const ticks = []
  for (let v = lo; v <= hi; v += 50) ticks.push(v)
  const yearTicks = s100.dates.map((d, i) => [d, i]).filter(([d]) => d.endsWith('-01-01'))
  V.layers = `<figure class="viz" data-reveal><figcaption class="micro">CMC100 level, 100 on ${esc(facts['data.start'])}: the published line and the three layers</figcaption>
<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="CMC100 level over time: the published line and the price only, plus supply and plus exact weights layers">
${ticks.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/><text class="axis" x="${L - 8}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${v}</text>`).join('')}
${yearTicks.map(([d, i]) => `<text class="axis" x="${X(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${d.slice(0, 4)}</text>`).join('')}
${lines.slice().reverse().map(([, v, cls, w]) => `<polyline class="ln ${cls}" stroke-width="${w}" fill="none" points="${idx.map((i) => `${X(i).toFixed(1)},${Y(v[i]).toFixed(1)}`).join(' ')}"/>`).join('')}
</svg>
<ul class="legend">${lines.map(([name, v, cls]) => `<li><i class="sw ${cls}"></i>${esc(name)} <b>${v.at(-1).toFixed(2)}</b></li>`).join('')}</ul></figure>`

  // rules graded
  const pass = conf.pass_count, part = conf.partial_count, mis = conf.mismatch_count, tot = conf.rows.length
  V.rulebar = `<figure class="viz" data-reveal><figcaption class="micro">${tot} stated rules, graded</figcaption>
<div class="bar" role="img" aria-label="${pass} pass, ${part} partial, ${mis} mismatch"><span class="seg pass" style="width:${(pass / tot) * 100}%"></span><span class="seg price" style="width:${(part / tot) * 100}%"></span><span class="seg fail" style="width:${(mis / tot) * 100}%"></span></div>
<ul class="legend"><li><i class="sw pass"></i>Pass <b>${pass}</b></li><li><i class="sw price"></i>Partial <b>${part}</b></li><li><i class="sw fail"></i>Mismatch <b>${mis}</b></li></ul></figure>`

  // the ablation: frozen supply against live, and in how many months frozen is further off
  const ov = abl.indices.find((i) => i.index_code === 'cmc100').monthly.overall
  const mx = Math.max(ov.median_frozen_miss_pct, ov.median_live_miss_pct)
  const squares = Array.from({ length: ov.months }, (_, i) => `<i class="sq${i < ov.frozen_farther_months ? ' on' : ''}"></i>`).join('')
  V.ablation = `<figure class="viz" data-reveal><figcaption class="micro">CMC100, median miss of the monthly move against the published one</figcaption>
<div class="hbars"><div class="hb"><span>Supply frozen within each month</span><span class="track"><i class="fill price" style="width:${((ov.median_frozen_miss_pct / mx) * 100).toFixed(1)}%"></i></span><b>${esc(facts['abl.frozen'])}</b></div>
<div class="hb"><span>Supply live</span><span class="track"><i class="fill supply" style="width:${((ov.median_live_miss_pct / mx) * 100).toFixed(1)}%"></i></span><b>${esc(facts['abl.live'])}</b></div></div>
<p class="small" style="margin:14px 0 8px">Months in which frozen supply is further off: ${ov.frozen_farther_months} of ${ov.months}</p><div class="squares" role="img" aria-label="${ov.frozen_farther_months} of ${ov.months} months">${squares}</div></figure>`

  // the unseen-data test status
  const u = landing.island.unseen
  V.unseenbar = `<figure class="viz" data-reveal><figcaption class="micro">${u.total} registered checks, as of ${esc(u.scored)}</figcaption>
<div class="bar" role="img" aria-label="${u.pass} pass, ${u.cannot} cannot reject yet, ${u.pending} pending"><span class="seg pass" style="width:${(u.pass / u.total) * 100}%"></span><span class="seg price" style="width:${(u.cannot / u.total) * 100}%"></span><span class="seg pend" style="width:${(u.pending / u.total) * 100}%"></span></div>
<ul class="legend"><li><i class="sw pass"></i>Pass <b>${u.pass}</b></li><li><i class="sw price"></i>Cannot reject yet <b>${u.cannot}</b></li><li><i class="sw pend"></i>Pending <b>${u.pending}</b></li></ul></figure>`

  // the export's files and sizes, from the manifest
  const files = Object.entries(man.files).map(([name, f]) => ({ name, bytes: f.bytes, sha: f.sha256 })).sort((a, b) => b.bytes - a.bytes)
  const big = files[0].bytes
  const kb = (b) => (b >= 1e6 ? (b / 1e6).toFixed(2) + ' MB' : Math.round(b / 1e3) + ' KB')
  V.files = `<figure class="viz" data-reveal><figcaption class="micro">${files.length} files in the export, by size</figcaption>
<table class="ftable"><thead><tr><th scope="col">File</th><th scope="col" class="num">Size</th><th scope="col"><span class="sr-only">Relative size</span></th><th scope="col">sha256</th></tr></thead><tbody>
${files.map((f) => `<tr><th scope="row"><code>${esc(f.name)}</code></th><td class="num">${kb(f.bytes)}</td><td><span class="track"><i class="fill published" style="width:${Math.max(1.5, (f.bytes / big) * 100).toFixed(1)}%"></i></span></td><td><code>${f.sha.slice(0, 12)}</code></td></tr>`).join('\n')}
</tbody></table></figure>`

  // the checks the browser runs, in the order the explorer runs them
  V.checks = `<ol class="checks" data-reveal>${landing.island.checks.phrases.map((p) => `<li>${esc(p.phrase)}</li>`).join('')}</ol>`

  // the eight sections of the explorer
  V.sections = `<ol class="sections" data-reveal>${SECTIONS.map(([id, no, t, d]) => `<li><a href="/app/#${id}"><span class="no">${no}</span><span class="t">${esc(t)}</span><span class="d">${esc(d)}</span></a></li>`).join('')}</ol>`

  // the pipeline, from the README's "How it works"
  const nodes = [
    ['CoinMarketCap API', 'index history, daily quotes, ranked listings. A rate-limited async client backs off on 429 and 5xx; every response is archived.'],
    ['Raw archive', 'gzip bodies, content-addressed, with sha256 and a request-parameters hash. Local, never committed.'],
    ['Normalise', 'idempotent, reads only the archive, into SQLite: index_snapshot, index_constituent, asset_price, listing_snapshot.'],
    ['Engine', 'reconstruct, attribute, error budget, supply events, rebalances. Derived tables are rebuildable and stamped with a digest.'],
    ['Export', 'deterministic JSON, a manifest and a provenance map. TypeScript types are generated from the Pydantic schema.'],
    ['Site and heft verify', 'the explorer reads web/public/data. heft verify re-hashes the archive, rebuilds, and compares with the committed manifest.'],
  ]
  V.architecture = `<ol class="pipeline" data-reveal>${nodes.map(([t, d], i) => `<li><span class="no">${String(i + 1).padStart(2, '0')}</span><span class="t">${esc(t)}</span><span class="d">${esc(d)}</span></li>`).join('')}</ol>`
  return V
}
