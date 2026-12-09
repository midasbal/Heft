// The Research page's figures and its stack drawing, built from the committed export (web/public/data). Everything the
// page shows passes through here: the landing page's facts (so the two pages agree) plus the research-only ones below,
// and the isometric stack is drawn from the same numbers. tests/research.test.ts recomputes each one independently.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { VB } from './chrome.mjs'
import { buildLandingData } from './landing-data.mjs'

const MINUS = '−'
const signed = (v, nd = 2) => (v >= 0 ? '+' : MINUS) + Math.abs(v).toFixed(nd)
const commas = (n) => Number(n).toLocaleString('en-US')
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The six topics, bottom of the stack first. `figure` is the short line on the slab's right side. */
export const TOPICS = [
  { id: 'rules', no: '01', short: 'Rules', title: 'Rules on paper vs rules in practice', figure: (f) => `${f['rules.pass']} of ${f['rules.total']} rules pass` },
  { id: 'supply', no: '02', short: 'Supply', title: 'Circulating supply moves the index', figure: (f) => `${f['supply.events']} supply events` },
  { id: 'residual', no: '03', short: 'Residual', title: 'What does not reconcile, stated openly', figure: (f) => `${f['resid.points']} pts residual` },
  { id: 'replica', no: '04', short: 'Replica', title: 'Rebuilding without the published weights', figure: (f) => `${f['replica.final']} from published` },
  { id: 'checks', no: '05', short: 'Checks', title: 'Every input traceable, every check rerunnable', figure: (f) => `${f['checks.count']} checks, ${f['export.files']} files` },
  { id: 'unseen', no: '06', short: 'New data', title: 'Tested on data it had not seen', figure: (f) => `${f['unseen.pass']} of ${f['unseen.total']} pass` },
]

export function buildResearchData(dataDir) {
  const read = (p) => JSON.parse(readFileSync(join(dataDir, p), 'utf8'))
  const landing = buildLandingData(dataDir)
  const facts = { ...landing.facts }
  const man = read('manifest.json')
  const head = read('headlines.json')
  const conf = read('conformance.json')
  const sup = read('supply_events.json')
  const rounding = read('rounding.json')
  const rep = read('replica.json')
  const abl = read('ablation.json')
  const row = (id) => conf.rows.find((r) => r.id === id)

  // 01 rules
  facts['rules.total'] = String(conf.rows.length)
  facts['rules.pass'] = String(conf.pass_count)
  facts['rules.partial'] = String(conf.partial_count)
  facts['rules.mismatch'] = String(conf.mismatch_count)
  facts['rules.select100'] = row('selection_cmc100').value_text
  facts['rules.select20'] = row('selection_cmc20').value_text
  facts['rules.first'] = row('rebalance_on_first').value_text
  facts['rules.stable'] = row('stablecoins_excluded').value_text

  // 02 supply
  facts['supply.events'] = String(sup.events.length)
  facts['supply.threshold'] = String(sup.threshold_bp)
  const tail = head.supply_tailwind.find((x) => x.index_code === 'cmc100')
  facts['supply.year'] = tail.annualised_pct.toFixed(1)

  // 03 residual
  const full = head.decompositions.find((d) => d.index_code === 'cmc100' && d.window === 'full')
  const rec = head.reconciliation.find((r) => r.index_code === 'cmc100')
  facts['resid.points'] = signed(full.residual_points)
  facts['resid.level'] = signed(rec.final_level_error_pct) + '%'
  facts['resid.daily'] = rec.mean_abs_daily_error_pp.toFixed(3)
  const guaranteed = (c) => rounding.indices.find((i) => i.index_code === c).measures[0].guaranteed_unexplained
  facts['round.cmc100'] = (guaranteed('cmc100') * 100).toFixed(1) + '%'
  facts['round.cmc20'] = (guaranteed('cmc20') * 100).toFixed(1) + '%'

  // 04 replica and ablation
  const pure = (c) => rep.variants.find((v) => v.index_code === c && v.variant === 'pure')
  facts['replica.final'] = signed(pure('cmc100').stats.final_level_error_pct) + '%'
  facts['replica.final20'] = signed(pure('cmc20').stats.final_level_error_pct) + '%'
  const ov = abl.indices.find((i) => i.index_code === 'cmc100').monthly.overall
  facts['abl.months'] = String(ov.months)
  facts['abl.farther'] = String(ov.frozen_farther_months)
  facts['abl.frozen'] = ov.median_frozen_miss_pct.toFixed(3) + '%'
  facts['abl.live'] = ov.median_live_miss_pct.toFixed(3) + '%'

  // 05 checks and traceability
  facts['export.files'] = String(Object.keys(man.files).length)
  facts['export.days'] = commas(man.days)

  const topics = TOPICS.map((t) => ({ ...t, figureText: t.figure(facts) }))
  return { facts, blocks: { stack: stack(topics), stack_list: stackList(topics) }, topics }
}

const round1 = (n) => Math.round(n * 10) / 10

/** The isometric stack: six slabs, bottom first, a small block on top with the wordmark. Each slab is a real link. */
function stack(topics) {
  const h = 44 // slab height
  const gap = 10 // air between a slab and the one below
  const widths = [206, 194, 182, 170, 158, 146] // half-widths of the top faces, bottom first
  const top = { w: 64, h: 40 }
  const cx = 250
  const rhombus = (y, w) => `${cx},${y} ${cx + w},${round1(y + w / 2)} ${cx},${round1(y + w)} ${cx - w},${round1(y + w / 2)}`
  const left = (y, w, hh) => `${cx - w},${round1(y + w / 2)} ${cx},${round1(y + w)} ${cx},${round1(y + w + hh)} ${cx - w},${round1(y + w / 2 + hh)}`
  const right = (y, w, hh) => `${cx},${round1(y + w)} ${cx + w},${round1(y + w / 2)} ${cx + w},${round1(y + w / 2 + hh)} ${cx},${round1(y + w + hh)}`
  const hull = (y, w, hh) => `${cx - w},${round1(y + w / 2)} ${cx},${y} ${cx + w},${round1(y + w / 2)} ${cx + w},${round1(y + w / 2 + hh)} ${cx},${round1(y + w + hh)} ${cx - w},${round1(y + w / 2 + hh)}`

  // y of the top vertex of each slab, from the top of the stack down: a slab rests (with a little air) on the one below
  const ys = []
  let y = 0
  ys[0] = y
  for (let i = 1; i < widths.length; i++) ys[i] = ys[i - 1] + widths[i - 1] / 2 - widths[i] / 2 - gap - h
  // ys[i] is relative to slab 0; slab 5 is the highest (smallest y)
  const yTopBlock = ys[5] + widths[5] / 2 - top.w / 2 - gap - top.h
  const minY = yTopBlock
  const maxY = ys[0] + widths[0] + h
  const pad = 22
  const W = 2 * widths[0] + 2 * pad
  const H = maxY - minY + 2 * pad + 8
  const dy = pad - minY // shift so everything is inside the viewBox

  const out = []
  out.push(`<svg class="stack" viewBox="0 0 ${W} ${round1(H)}" role="group" aria-label="The index, resting on six topics of evidence, the first at the bottom">`)
  // centre the drawing: cx is fixed at 250, the box is wider; shift with a group
  out.push(`<g transform="translate(${W / 2 - cx} ${round1(dy)})">`)
  topics.forEach((t, i) => {
    const w = widths[i]
    const yy = round1(ys[i])
    const label = `${t.no} ${t.title}: ${t.figureText}`
    out.push(`<a class="slab" href="#${t.id}" aria-label="${escapeHtml(label)}">`)
    out.push(`<polygon class="hit" points="${hull(yy, w, h)}"/>`)
    out.push('<g class="slab-g">')
    out.push(`<polygon class="face f-top" points="${rhombus(yy, w)}"/>`)
    out.push(`<polygon class="face f-left" points="${left(yy, w, h)}"/>`)
    out.push(`<polygon class="face f-right" points="${right(yy, w, h)}"/>`)
    out.push(`<g transform="matrix(1 0.5 0 1 ${cx - w} ${round1(yy + w / 2)})" class="t-left" aria-hidden="true"><text x="16" y="${round1(h * 0.64)}"><tspan class="s-no">${t.no}</tspan><tspan class="s-name" dx="10">${escapeHtml(t.short)}</tspan></text></g>`)
    out.push(`<g transform="matrix(1 -0.5 0 1 ${cx} ${round1(yy + w)})" class="t-right" aria-hidden="true"><text x="14" y="${round1(h * 0.64)}" class="s-fig">${escapeHtml(t.figureText)}</text></g>`)
    out.push('</g></a>')
  })
  // the small block on top: the index resting on its evidence
  const yb = round1(yTopBlock)
  out.push('<g class="topblock" aria-hidden="true">')
  out.push(`<polygon class="face b-top" points="${rhombus(yb, top.w)}"/>`)
  out.push(`<polygon class="face b-left" points="${left(yb, top.w, top.h)}"/>`)
  out.push(`<polygon class="face b-right" points="${right(yb, top.w, top.h)}"/>`)
  const lw = top.w - 18
  const lh = round1((lw * 755) / 2945)
  out.push(`<g transform="matrix(1 0.5 0 1 ${cx - top.w} ${round1(yb + top.w / 2)})"><svg class="logo" x="9" y="${round1((top.h - lh) / 2)}" width="${lw}" height="${lh}" viewBox="${VB}" focusable="false"><use href="#wm"/></svg></g>`)
  out.push('</g>')
  out.push('</g></svg>')
  return out.join('\n')
}

function stackList(topics) {
  return topics
    .map((t) => `<li><a href="#${t.id}"><span class="sl-no">${t.no}</span><span class="sl-t">${escapeHtml(t.title)}</span><span class="sl-f">${escapeHtml(t.figureText)}</span></a></li>`)
    .join('\n')
}

export function renderResearch(html, bundle) {
  return html
    .replace(/\{\{fact:([^}]+)\}\}/g, (_, k) => {
      if (!(k in bundle.facts)) throw new Error(`research: unknown fact ${k}`)
      return escapeHtml(bundle.facts[k])
    })
    .replace(/\{\{block:([^}]+)\}\}/g, (_, k) => {
      if (!(k in bundle.blocks)) throw new Error(`research: unknown block ${k}`)
      return bundle.blocks[k]
    })
}
