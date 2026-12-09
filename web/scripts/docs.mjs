// The Docs section at /docs/: one static HTML page per topic, built from the markdown files in web/docs/ at build time.
// A small converter (headings, paragraphs, lists, tables, code, callouts) keeps the build free of new dependencies. Every
// {{fact:...}} in the markdown is filled from the committed export, the visuals are drawn from it, and nothing is fetched
// when a page loads. tests/docs.test.ts holds every figure to the export and every internal link to a real page.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { VB, renderChrome } from './chrome.mjs'
import { buildLandingData } from './landing-data.mjs'
import { buildResearchData } from './research-data.mjs'
import { buildVisuals } from './docs-visuals.mjs'

export const GROUPS = ['User Docs', 'Developer Docs']
export const GITHUB = 'https://github.com/midasbal/Heft'
/** group 0 = User Docs, 1 = Developer Docs; the order here is the order in the sidebar and for previous and next. */
export const PAGES = [
  { slug: '', file: 'introduction', group: 0, title: 'Introduction', lead: 'Heft rebuilds CMC100 and CMC20 from CoinMarketCap’s own data, and shows the gap between its number and ours.' },
  { slug: 'tour', file: 'tour', group: 0, title: 'A tour of the site', lead: 'The eight sections of the explorer, in order, and what to look for in each.' },
  { slug: 'chart', file: 'chart', group: 0, title: 'Reading the index chart', lead: 'The published line, the rebuilt line, and the three layers between them.' },
  { slug: 'day', file: 'day', group: 0, title: 'A day’s move, price or supply', lead: 'What moved the index on a day or over a period, and how to trace each input.' },
  { slug: 'rules', file: 'rules', group: 0, title: 'The rules and how close they hold', lead: 'Each rule CoinMarketCap states about its indices, graded against its own data.' },
  { slug: 'residual', file: 'residual', group: 0, title: 'What does not reconcile', lead: 'The open residual, how much of the drift is supply, and what rounding can explain.' },
  { slug: 'replica', file: 'replica', group: 0, title: 'Rebuilding from scratch', lead: 'A replica that does not use the published weights, and the input ablation.' },
  { slug: 'browser', file: 'browser', group: 0, title: 'Check it in your browser', lead: 'Run the checks on the export in a web worker, and what they can and cannot show.' },
  { slug: 'unseen', file: 'unseen', group: 0, title: 'The test on unseen data', lead: 'What the frozen method must achieve on rebalances that did not exist when it was written down.' },
  { slug: 'glossary', file: 'glossary', group: 0, title: 'Glossary', lead: 'Short definitions of the words the explorer and these docs use.' },
  { slug: 'architecture', file: 'architecture', group: 1, title: 'Architecture', lead: 'From the CoinMarketCap API to the export, the site and heft verify.' },
  { slug: 'install', file: 'install', group: 1, title: 'Install and first run', lead: 'Install the package, run the checks that need no key, and start the explorer.' },
  { slug: 'commands', file: 'commands', group: 1, title: 'Commands and what each needs', lead: 'Which commands need nothing, which work keyless within 12 months, and which need a key.' },
  { slug: 'export', file: 'export', group: 1, title: 'The export', lead: 'The files, the manifest and the hashes the explorer and heft verify read.' },
  { slug: 'verify', file: 'verify', group: 1, title: 'heft verify, check by check', lead: 'What each of the checks recomputes, and what a SKIP means.' },
  { slug: 'reproduce', file: 'reproduce', group: 1, title: 'Reproduce from nothing', lead: 'heft refetch, heft compare and the value fingerprint.' },
  { slug: 'registration', file: 'registration', group: 1, title: 'The unseen-data registration and scoring', lead: 'The registration, how it is run and scored, and what its thresholds can catch.' },
  { slug: 'method', file: 'method', group: 1, title: 'Method details', lead: 'Pairing, selection, supply and tags.' },
  { slug: 'limits', file: 'limits', group: 1, title: 'Honest limits', lead: 'What Heft does not show, and what it cannot check.' },
]
export const urlOf = (p) => (p.slug ? `/docs/${p.slug}/` : '/docs/')
export const sourceUrl = (p) => `${GITHUB}/blob/main/web/docs/${p.file}.md`

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const MINUS = '−'
const signed = (v, nd = 2) => (v >= 0 ? '+' : MINUS) + Math.abs(v).toFixed(nd)
const slugify = (t) => t.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/** The research page's facts plus the few the docs need besides: all read from the export. */
export function docsFacts(dataDir) {
  const read = (p) => JSON.parse(readFileSync(join(dataDir, p), 'utf8'))
  const base = buildResearchData(dataDir).facts
  const head = read('headlines.json')
  const man = read('manifest.json')
  const fp = read('fingerprint.json')
  const bud = read('budget.json')
  const rounding = read('rounding.json')
  const full = head.decompositions.find((d) => d.index_code === 'cmc100' && d.window === 'full')
  const rec = (c) => head.reconciliation.find((r) => r.index_code === c)
  const f = { ...base }
  f['cmc100.price_level'] = full.price_only_end_level.toFixed(2)
  f['resid20.level'] = signed(rec('cmc20').final_level_error_pct) + '%'
  f['cmc100.price_gap'] = signed(rec('cmc100').price_only_final_level_error_pct) + '%'
  const shares = bud.shares.find((s) => s.index_code === 'cmc100')
  f['cmc100.exact_gap'] = signed(shares.level_error_exact_weights_pct, 3) + '%'
  for (const c of ['cmc100', 'cmc20']) {
    const m = rounding.indices.find((i) => i.index_code === c).measures.find((x) => x.name === 'all')
    f[`round.ratio${c.slice(3)}`] = (m.rms_residual_bp / m.rms_typical_bp).toFixed(1)
  }
  f['method.version'] = man.method_version
  f['listing.dates'] = String(fp.scope.listing_dates.length)
  f['assets.requested'] = f['archive.requested']
  f['assets.priced'] = f['archive.assets']
  return f
}

// ---- markdown ----------------------------------------------------------------------------------------------------------
function inline(s) {
  const codes = []
  let t = esc(s).replace(/`([^`]+)`/g, (_, c) => (codes.push(`<code>${c}</code>`), `\u0000${codes.length - 1}\u0000`))
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, a, u) => `<a href="${u}"${/^https?:/.test(u) ? ' rel="noopener"' : ''}>${a}</a>`)
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)])
}

/** Fill the {{fact:...}} placeholders. */
export function fillFacts(md, facts) {
  return md.replace(/\{\{fact:([^}]+)\}\}/g, (_, k) => {
    if (!(k in facts)) throw new Error(`docs: unknown fact ${k}`)
    return facts[k]
  })
}

function blocks(lines, ctx) {
  const out = []
  let i = 0
  const para = []
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`)
    para.length = 0
  }
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { flush(); i++; continue }
    let m
    if (line.startsWith('```')) {
      flush()
      const code = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) code.push(lines[i++])
      i++
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`)
    } else if ((m = line.match(/^:::(note|limit)\s*(.*)$/))) {
      flush()
      const inner = []
      i++
      while (i < lines.length && lines[i].trim() !== ':::') inner.push(lines[i++])
      i++
      const title = m[2] || (m[1] === 'limit' ? 'A limit' : 'Note')
      out.push(`<aside class="callout ${m[1]}" data-reveal><p class="callout-t">${inline(title)}</p>${blocks(inner, ctx)}</aside>`)
    } else if ((m = line.match(/^(#{2,3}) (.+)$/))) {
      flush()
      const level = m[1].length
      const text = m[2]
      const id = slugify(text)
      ctx.headings.push({ level, text: text.replace(/`/g, ''), id })
      out.push(`<h${level} id="${id}"><a class="anchor" href="#${id}" aria-label="Link to this section">#</a>${inline(text)}</h${level}>`)
      i++
    } else if (line.startsWith('|')) {
      flush()
      const rows = []
      while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++])
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
      const head = cells(rows[0])
      const body = rows.slice(2).map(cells)
      out.push(`<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th scope="col">${inline(h)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c, j) => (j === 0 ? `<th scope="row">${inline(c)}</th>` : `<td>${inline(c)}</td>`)).join('')}</tr>`).join('')}</tbody></table></div>`)
    } else if (/^(- |\d+\. )/.test(line)) {
      flush()
      const ordered = /^\d+\. /.test(line)
      const start = ordered ? Number(line.match(/^(\d+)\./)[1]) : 1
      const items = []
      while (i < lines.length && (ordered ? /^\d+\. /.test(lines[i]) : /^- /.test(lines[i]))) {
        let item = lines[i++].replace(/^(- |\d+\. )/, '')
        while (i < lines.length && /^ {2,}\S/.test(lines[i])) item += ' ' + lines[i++].trim()
        items.push(item)
      }
      out.push(ordered ? `<ol class="steps" style="counter-reset:step ${start - 1}">${items.map((t) => `<li>${inline(t)}</li>`).join('')}</ol>` : `<ul>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</ul>`)
    } else if ((m = line.match(/^\{\{visual:([a-z]+)\}\}$/))) {
      flush()
      if (!ctx.visuals[m[1]]) throw new Error(`docs: unknown visual ${m[1]}`)
      out.push(ctx.visuals[m[1]])
      i++
    } else if ((m = line.match(/^\{\{cards:([a-z,]+)\}\}$/))) {
      flush()
      const items = m[1].split(',').map((slug) => {
        const p = PAGES.find((x) => x.slug === slug || (slug === 'introduction' && x.slug === ''))
        if (!p) throw new Error(`docs: unknown page ${slug}`)
        return p
      })
      ctx.related.push(...items.map((p) => p.slug))
      out.push(`<p class="micro related">Related pages</p><div class="d-cards" data-reveal>${items.map((p) => `<a class="d-card" href="${urlOf(p)}"><span class="micro">${GROUPS[p.group]}</span><span class="d-card-t">${inline(p.title)}</span><span class="d-card-l">${inline(p.lead)}</span><span class="arr" aria-hidden="true">&rarr;</span></a>`).join('')}</div>`)
      i++
    } else {
      para.push(line.trim())
      i++
    }
  }
  flush()
  return out.join('\n')
}

/** What "Copy Markdown" puts on the clipboard: the page source with its figures filled in, and the drawn visuals left out. */
export function plainMarkdown(page, filled) {
  const body = filled
    .split('\n')
    .filter((l) => !/^\{\{(visual|cards):/.test(l))
    .map((l) => (l.startsWith(':::') ? (l.trim() === ':::' ? '' : `> **${l.replace(/^:::(note|limit)\s*/, '') || 'Note'}**`) : l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
  return `# ${page.title}\n\n${page.lead}\n\n${body.trim()}\n`
}

export function buildDocs(dataDir, docsDir) {
  const facts = docsFacts(dataDir)
  const visuals = buildVisuals(dataDir, facts)
  const pages = PAGES.map((p, n) => {
    const filled = fillFacts(readFileSync(join(docsDir, `${p.file}.md`), 'utf8'), facts)
    const ctx = { headings: [], visuals, related: [] }
    const html = blocks(filled.split('\n'), ctx)
    return { ...p, url: urlOf(p), n, html, headings: ctx.headings, related: ctx.related, markdown: plainMarkdown(p, filled), source: filled }
  })
  const search = pages.map((p) => ({ t: p.title, g: GROUPS[p.group], u: p.url, h: p.headings.map((h) => ({ x: h.text, i: h.id })) }))
  return { pages, search, facts }
}

// ---- the page --------------------------------------------------------------------------------------------------------
const logo = `<svg class="logo" viewBox="${VB}" role="img" aria-label="heft" focusable="false"><use href="#wm"/></svg>`
const mag = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.6 10.6 14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
const chev = '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><path d="M3 5.2 7 9l4-3.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'

export function renderDocsPage(page, bundle) {
  const { pages, facts } = bundle
  const prev = pages[page.n - 1]
  const next = pages[page.n + 1]
  const nav = GROUPS.map((g, gi) => `<p class="micro">${g}</p><ul>${pages.filter((p) => p.group === gi).map((p) => `<li><a href="${p.url}"${p.n === page.n ? ' aria-current="page"' : ''}>${inline(p.title)}</a></li>`).join('')}</ul>`).join('')
  const toc = page.headings.map((h) => `<li class="l${h.level}"><a href="#${h.id}" data-toc="${h.id}">${inline(h.text)}</a></li>`).join('')
  const pn = (p, dir) => (p ? `<a class="d-card pn-${dir}" href="${p.url}" rel="${dir}"><span class="micro">${dir === 'prev' ? 'Previous' : 'Next'}</span><span class="d-card-t">${inline(p.title)}</span><span class="d-card-l">${inline(p.lead)}</span><span class="arr" aria-hidden="true">${dir === 'prev' ? '&larr;' : '&rarr;'}</span></a>` : '<span></span>')
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta name="theme-color" content="#070A12" />
    <meta name="heft-page" content="docs" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <style>@media (prefers-reduced-motion: no-preference) { @view-transition { navigation: auto; } }</style>
    <title>${esc(page.title)} | Heft docs</title>
    <meta name="description" content="${esc(page.lead)}" />
    <link rel="preload" href="/src/shared/fonts/archivo.woff2" as="font" type="font/woff2" crossorigin />
    <script>document.documentElement.classList.add('js')</script>
  </head>
  <body data-docs-md="/docs/${page.file}.md" data-docs-index="/docs/search.json">
    {{shared:defs}}
    <a class="skip" href="#main">Skip to the page</a>
    {{shared:header}}
    <button type="button" class="d-menubar" id="d-menubar" aria-expanded="false" aria-controls="d-side"><span class="micro">Docs</span><span class="d-cur">${inline(page.title)}</span>${chev}</button>
    <div class="docs">
      <aside class="d-side" id="d-side" aria-label="Docs navigation">
        <a class="d-logo" href="/" aria-label="heft, home">${logo}</a>
        <button type="button" class="d-search" id="d-search" aria-haspopup="dialog">${mag}<span>Search docs</span><kbd>Ctrl K</kbd></button>
        <a class="btn primary round d-open" href="/app/">Open the app <span class="arr" aria-hidden="true">&rarr;</span></a>
        <nav class="d-nav" aria-label="Docs pages">${nav}</nav>
        <a class="d-gh" href="${GITHUB}" rel="noopener"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>GitHub</a>
      </aside>
      <main class="d-main" id="main">
        <article>
          <header class="d-head" data-reveal>
            <p class="micro">${GROUPS[page.group]}</p>
            <h1>${inline(page.title)}</h1>
            <p class="d-lead">${inline(page.lead)}</p>
            <div class="d-actions"><button type="button" class="d-btn" id="d-copy" data-label="Copy Markdown"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><rect x="4.5" y="4.5" width="7.5" height="7.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M9.5 4.5V3A1.5 1.5 0 0 0 8 1.5H3A1.5 1.5 0 0 0 1.5 3v5A1.5 1.5 0 0 0 3 9.5h1.5" fill="none" stroke="currentColor" stroke-width="1.3"/></svg><span>Copy Markdown</span></button><a class="d-btn" href="${sourceUrl(page)}" rel="noopener">Open<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M4 2h6v6M10 2 3 9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></a><span class="d-status small" id="d-status" role="status" aria-live="polite"></span></div>
          </header>
          <div class="d-body">
${page.html}
          </div>
          <nav class="d-pn" aria-label="Previous and next page">${pn(prev, 'prev')}${pn(next, 'next')}</nav>
        </article>
      </main>
      <aside class="d-toc" aria-label="On this page"><p class="micro">On this page</p><ul>${toc}</ul></aside>
    </div>
    {{shared:footer}}
    {{shared:totop}}
    <script type="module" src="/src/docs/main.ts"></script>
  </body>
</html>
`
  return renderChrome(html, 'docs', facts)
}
