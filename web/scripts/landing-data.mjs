// Builds the landing page's data from the committed export (web/public/data) and fills the {{fact:...}} and
// {{block:...}} placeholders in web/index.html. Every figure on the landing page passes through here, so the page
// cannot show a number the export does not hold; tests/landing.test.ts recomputes each one independently.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const MINUS = '−'
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const signed = (v, nd = 2) => (v >= 0 ? '+' : MINUS) + Math.abs(v).toFixed(nd)
const dshort = (iso) => {
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`
}
const commas = (n) => Number(n).toLocaleString('en-US')
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function buildLandingData(dataDir) {
  const read = (p) => JSON.parse(readFileSync(join(dataDir, p), 'utf8'))
  const man = read('manifest.json')
  const head = read('headlines.json')
  const fp = read('fingerprint.json')
  const s100 = read('series/cmc100.json')
  const s20 = read('series/cmc20.json')
  const a100 = read('attribution/cmc100.json')
  const a20 = read('attribution/cmc20.json')
  const unseen = read('unseen.json')
  const sources = {}
  for (const f of ['headlines.json', 'fingerprint.json', 'series/cmc100.json', 'series/cmc20.json', 'attribution/cmc100.json', 'attribution/cmc20.json', 'unseen.json']) sources[f] = man.files[f].sha256

  const date = man.date_range[1]
  const full = {}
  for (const d of head.decompositions) if (d.window === 'full') full[d.index_code] = d
  const rec = {}
  for (const r of head.reconciliation) rec[r.index_code] = r
  const series = { cmc100: s100, cmc20: s20 }
  const facts = { 'data.label': dshort(date), 'data.start': dshort(man.date_range[0]) }
  for (const c of ['cmc100', 'cmc20']) {
    const reb = series[c].methods.mcap_basis_published.level.at(-1)
    const pub = series[c].published_value.at(-1)
    facts[`${c}.published`] = full[c].end_value.toFixed(2)
    facts[`${c}.rebuilt`] = reb.toFixed(2)
    facts[`${c}.gap`] = signed(reb - pub)
    facts[`${c}.gap_pct`] = signed(rec[c].final_level_error_pct) + '%'
    facts[`${c}.return`] = signed(full[c].published_return_pct) + '%'
  }
  facts['data.days'] = commas(rec.cmc100.days)
  facts['cmc100.price_only'] = signed(full.cmc100.price_only_return_pct) + '%'
  facts['cmc100.supply'] = signed(full.cmc100.supply_points)
  facts['supply.bp'] = head.supply_tailwind.find((x) => x.index_code === 'cmc100').mean_daily_bp.toFixed(1)

  const lastDay = (a) => Object.keys(a.days).sort().at(-1)
  if (lastDay(a100) !== date || lastDay(a20) !== date) throw new Error('the attribution files do not end on the manifest date')
  const tileOf = (a, d, i) => {
    const id = String(d.asset_id[i])
    return { sym: a.assets[id].symbol, name: a.assets[id].name, weight: d.weight[i], label: d.weight[i].toFixed(2) + '%' }
  }
  const d20 = a20.days[date]
  const tiles = d20.asset_id.map((_, i) => tileOf(a20, d20, i)).sort((x, y) => y.weight - x.weight)
  const d100 = a100.days[date]
  const named = d100.asset_id.map((_, i) => tileOf(a100, d100, i)).sort((x, y) => y.weight - x.weight)
  const ring = { named, pooled: { n: d100.tail.n, weight: d100.tail.weight, label: d100.tail.weight.toFixed(2) + '%' }, total: named.length + d100.tail.n }
  facts['cmc20.n'] = String(tiles.length)
  facts['ring.named'] = String(named.length)
  facts['ring.pooled'] = String(d100.tail.n)
  facts['ring.pooled_weight'] = ring.pooled.label
  facts['ring.total'] = String(ring.total)

  const dayIso = '2024-05-30'
  const dd = a100.days[dayIso]
  const bars = dd.asset_id
    .map((id, i) => ({ sym: a100.assets[String(id)].symbol, name: a100.assets[String(id)].name, bp: dd.relative[i] * 1e4, weight: dd.weight[i] }))
    .sort((x, y) => Math.abs(y.bp) - Math.abs(x.bp))
    .slice(0, 12)
    .sort((x, y) => y.bp - x.bp)
    .map((b) => ({ sym: b.sym, name: b.name, bp: b.bp, label: signed(b.bp, 1), weightLabel: b.weight.toFixed(2) + '%' }))
  const gi = dd.asset_id.indexOf(11419)
  const day = { date: dayIso, label: dshort(dayIso), bars, publishedMove: signed(dd.published_return * 100) + '%', gramWeight: dd.weight[gi].toFixed(2) + '%', gramSupply: signed(dd.supply_change[gi] * 100) + '%' }
  facts['day.label'] = day.label
  facts['day.published_move'] = day.publishedMove
  facts['gram.weight'] = day.gramWeight
  facts['gram.supply'] = day.gramSupply

  facts['archive.responses'] = commas(man.row_counts.raw_response)
  facts['archive.index_days'] = commas(s100.dates.length)
  facts['archive.listings'] = commas(fp.scope.listing_dates.length)
  facts['archive.assets'] = commas(fp.scope.asset_ids.length)
  facts['archive.requested'] = commas(fp.scope.asset_ids.length + fp.scope.member_ids_without_price.length)
  facts['archive.price_rows'] = commas(man.row_counts.asset_price)

  const r0 = unseen.results[0]
  const result = JSON.parse(r0.text)
  const count = (s) => result.tests.filter((t) => t.result === s).length
  const u = { pass: count('pass'), cannot: count('cannot reject yet'), pending: count('pending'), total: result.tests.length, scored: dshort(r0.scored_at) }
  facts['unseen.pass'] = String(u.pass)
  facts['unseen.cannot'] = String(u.cannot)
  facts['unseen.pending'] = String(u.pending)
  facts['unseen.total'] = String(u.total)
  facts['unseen.scored'] = u.scored
  facts['unseen.id'] = result.registration

  // the order and wording of the checks the page names: read from the list the explorer's section 05 uses
  const listSrc = readFileSync(join(dataDir, '../../src/verify/list.ts'), 'utf8')
  const phrases = [...listSrc.matchAll(/\{ id: '([a-z]+)', phrase: '([^']+)' \}/g)].map((m) => ({ id: m[1], phrase: m[2] }))
  const mb = (Object.values(man.files).reduce((s, f) => s + f.bytes, 0) / 1e6).toFixed(1)
  const checks = { count: phrases.length, mb, phrases }
  facts['checks.count'] = String(phrases.length)
  facts['checks.mb'] = mb

  const li = (t) => `<li>${escapeHtml(t)}</li>`
  const blocks = {
    hero_list: tiles.map((t) => li(`${t.name} (${t.sym}): ${t.label} of CMC20`)).join('\n'),
    ring_list: [...named.map((t) => li(`${t.name} (${t.sym}): ${t.label} of CMC100`)), li(`${ring.pooled.n} more names, each below 0.05%, ${ring.pooled.label} together`)].join('\n'),
    bars_table: bars.map((b) => `<tr><th scope="row">${escapeHtml(b.name)} (${escapeHtml(b.sym)})</th><td>${b.weightLabel}</td><td>${b.label} bp</td></tr>`).join('\n'),
    check_items: phrases.map((p) => `<li class="chk" data-state="idle" data-id="${p.id}"><span class="chk-s">not run</span><span class="chk-t">${escapeHtml(p.phrase)}</span></li>`).join('\n'),
  }
  return { island: { date, dateLabel: facts['data.label'], tiles, ring, day, checks, unseen: u }, facts, blocks, sources }
}

export function renderLanding(html, bundle) {
  return html
    .replace(/\{\{fact:([^}]+)\}\}/g, (_, k) => {
      if (!(k in bundle.facts)) throw new Error(`landing: unknown fact ${k}`)
      return escapeHtml(bundle.facts[k])
    })
    .replace(/\{\{block:([^}]+)\}\}/g, (_, k) => {
      if (!(k in bundle.blocks)) throw new Error(`landing: unknown block ${k}`)
      return bundle.blocks[k]
    })
}
