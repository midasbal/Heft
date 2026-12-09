// The safety gate. Run it before every push; run it again against the live site after every deploy.
//
//   npm run gate                        builds web/ the way Vercel does (committed data), serves it, checks it
//   npm run gate:live https://host      checks a deployed site (no build, nothing local is touched)
//   node scripts/gate.mjs --pages=/     limit to some pages (comma separated), for example to measure only the explorer
//
// For every page it opens, at 1280 and 390 px, it requires zero console errors, zero page errors, zero failed
// requests and zero requests to another origin. On the explorer pages (/ and /app/) it also requires the in-browser
// verification to reach 12 of 12. On /design/ it requires zero requests under /data/ and a working switcher.
// It uses playwright-core, which is already a dev dependency. Set CHROMIUM_PATH to use a specific browser.
import { chromium } from 'playwright-core'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const webDir = resolve(here, '..')
const args = process.argv.slice(2)
const live = args.includes('--live')
const urlArg = args.find((a) => /^https?:\/\//.test(a)) ?? process.env.GATE_URL
const pagesArg = (args.find((a) => a.startsWith('--pages=')) ?? '').slice('--pages='.length)

/** `marker` is the content of <meta name="heft-page"> the page must carry (null: it must carry none). */
const ALL_PAGES = [
  { path: '/', kind: 'explorer', marker: null, file: 'index.html' },
  { path: '/app/', kind: 'explorer', marker: 'app', file: 'app/index.html' },
  { path: '/design/', kind: 'static', marker: 'design', file: 'design/index.html' },
]
const PAGES = pagesArg ? ALL_PAGES.filter((p) => pagesArg.split(',').includes(p.path)) : ALL_PAGES
const VIEWPORTS = [
  { name: '1280', width: 1280, height: 900, mobile: false },
  { name: '390', width: 390, height: 844, mobile: true },
]

const results = [] // { ok, label, note }
const record = (ok, label, note = '') => {
  results.push({ ok, label, note })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${note ? '  | ' + note : ''}`)
}
const info = (label, note) => console.log(`INFO  ${label}  | ${note}`)

function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH
  const root = join(homedir(), '.cache/ms-playwright')
  const names = new Set(['chrome-headless-shell', 'headless_shell', 'chrome'])
  const walk = (dir, depth) => {
    if (depth > 4 || !existsSync(dir)) return null
    for (const e of readdirSync(dir)) {
      const p = join(dir, e)
      let st
      try {
        st = statSync(p)
      } catch {
        continue
      }
      if (st.isFile() && names.has(e) && (st.mode & 0o111) !== 0) return p
    }
    for (const e of readdirSync(dir)) {
      const p = join(dir, e)
      try {
        if (statSync(p).isDirectory()) {
          const hit = walk(p, depth + 1)
          if (hit) return hit
        }
      } catch {
        /* unreadable entry: keep looking */
      }
    }
    return null
  }
  // headless shells first (smaller, what the earlier walkthroughs used), then any chrome
  const shells = existsSync(root) ? readdirSync(root).filter((d) => d.includes('headless_shell')) : []
  for (const d of shells) {
    const hit = walk(join(root, d), 0)
    if (hit) return hit
  }
  return walk(root, 0)
}

async function waitForServer(base, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(base + '/')
      if (r.ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`the preview server did not start at ${base}`)
}

const TEXTUAL = /(text\/|json|javascript|svg|xml)/

/** Watch one page: errors, failed and off-site requests, and bytes by phase. */
function watch(page, origin) {
  const w = { errors: [], failed: [], offsite: [], dataRequests: [], bytes: [], pending: [] }
  page.on('pageerror', (e) => w.errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => m.type() === 'error' && w.errors.push(`console: ${m.text()}`))
  page.on('requestfailed', (r) => w.failed.push(`${r.url()} (${r.failure()?.errorText ?? 'failed'})`))
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (u.protocol === 'data:' || u.protocol === 'blob:') return
    if (u.origin !== origin) w.offsite.push(r.url())
    if (u.pathname.startsWith('/data/')) w.dataRequests.push(u.pathname)
  })
  page.on('response', (r) => {
    const u = new URL(r.url())
    if (u.protocol === 'data:' || u.protocol === 'blob:') return
    if (r.status() >= 400) w.failed.push(`${r.url()} (HTTP ${r.status()})`)
    w.pending.push(
      r
        .body()
        .then((b) => {
          const type = r.headers()['content-type'] ?? ''
          const raw = b.length
          w.bytes.push({ url: u.pathname, type, raw, gz: TEXTUAL.test(type) ? gzipSync(b).length : raw })
        })
        .catch(() => {}), // a redirect has no body
    )
  })
  return w
}
const settleBytes = async (w) => {
  await Promise.all(w.pending)
  return w.bytes.slice()
}
const sum = (bytes, key) => bytes.reduce((s, b) => s + b[key], 0)
const kb = (n) => (n / 1024).toFixed(1) + ' KB'
function byKind(bytes) {
  const k = { html: 0, js: 0, css: 0, font: 0, json: 0, other: 0 }
  for (const b of bytes) {
    const key = /html/.test(b.type) ? 'html' : /javascript/.test(b.type) ? 'js' : /css/.test(b.type) ? 'css' : /font|woff/.test(b.type) || b.url.endsWith('.woff2') ? 'font' : /json/.test(b.type) ? 'json' : 'other'
    k[key] += b.gz
  }
  return Object.entries(k)
    .filter(([, v]) => v)
    .map(([n, v]) => `${n} ${kb(v)}`)
    .join(', ')
}

const scrollThrough = async (page) => {
  const h = await page.evaluate(() => document.body.scrollHeight)
  for (let y = 0; y < h; y += 600) {
    await page.evaluate((v) => scrollTo(0, v), y)
    await page.waitForTimeout(70)
  }
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => scrollTo(0, 0))
}

async function checkMarker(page, spec, label) {
  const marker = await page.evaluate(() => document.querySelector('meta[name="heft-page"]')?.getAttribute('content') ?? null)
  record(marker === spec.marker, `${label} page marker`, `expected ${spec.marker ?? 'none'}, found ${marker ?? 'none'}`)
}

/** What a reader gets from a deep link such as /#verify. Compared between / and /app/, not judged on its own. */
async function deepLink(browser, base, spec, vp) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, reducedMotion: 'reduce', hasTouch: vp.mobile, isMobile: vp.mobile })
  const page = await ctx.newPage()
  await page.goto(`${base}${spec.path}#verify`, { waitUntil: 'networkidle' })
  await page.waitForSelector('#verify', { timeout: 30000 })
  await page.waitForTimeout(1500)
  const top = await page.evaluate(() => Math.round(document.getElementById('verify').getBoundingClientRect().top))
  await ctx.close()
  return Math.abs(top) < 200
}

async function explorerPage(browser, base, origin, spec, vp, deep) {
  const label = `${spec.path} @${vp.name}`
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, reducedMotion: 'reduce', hasTouch: vp.mobile, isMobile: vp.mobile })
  const page = await ctx.newPage()
  const w = watch(page, origin)
  await page.goto(base + spec.path, { waitUntil: 'networkidle' })
  await page.waitForSelector('#rebuild', { timeout: 30000 })
  await page.waitForSelector('#rebuild svg', { timeout: 30000 }) // the hero chart needs the charting chunk: measure after it
  await page.waitForTimeout(800)
  const initial = await settleBytes(w)
  info(`${label} first load`, `${initial.length} requests, ${kb(sum(initial, 'raw'))} raw, ${kb(sum(initial, 'gz'))} compressed (${byKind(initial)}); /data/ requests: ${w.dataRequests.length}`)
  await checkMarker(page, spec, label)

  await scrollThrough(page)
  const total = await settleBytes(w)
  info(`${label} after scrolling the whole page`, `${total.length} requests, ${kb(sum(total, 'raw'))} raw, ${kb(sum(total, 'gz'))} compressed`)

  // every masthead link goes to its section
  const links = await page.locator('nav[aria-label="Sections"] a').evaluateAll((as) => as.map((a) => a.getAttribute('href')))
  const bad = []
  for (const h of links) {
    await page.locator(`nav[aria-label="Sections"] a[href="${h}"]`).click()
    await page.waitForTimeout(450)
    const top = await page.evaluate((sel) => Math.round(document.querySelector(sel).getBoundingClientRect().top), h)
    const hash = await page.evaluate(() => location.hash)
    if (Math.abs(top) > 150 || hash !== h) bad.push(`${h}: top ${top}, hash ${hash}`)
  }
  record(links.length === 8 && bad.length === 0, `${label} masthead links`, `${links.length} links${bad.length ? '; ' + bad.join('; ') : ''}`)

  // every in-page anchor has a target
  const hrefs = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute('href')))])
  const missing = []
  for (const h of hrefs) if (!(await page.evaluate((s) => !!document.querySelector(s), h))) missing.push(h)
  record(missing.length === 0, `${label} in-page anchors`, `${hrefs.length} distinct${missing.length ? '; missing ' + missing.join(', ') : ''}`)

  // the in-browser verification
  await page.locator('nav[aria-label="Sections"] a[href="#verify"]').click()
  await page.waitForTimeout(500)
  const t0 = Date.now()
  await page.locator('#verify .run-button').click()
  let verified = false
  let note = ''
  try {
    await page.waitForFunction(() => document.querySelector('#verify .run-button')?.textContent === 'Run them again', null, { timeout: 120000 })
    const states = await page.locator('#verify .vcheck').evaluateAll((l) => l.map((e) => e.className.match(/is-(\w+)/)?.[1]))
    const summary = (await page.locator('#verify .verify-summary').innerText()).replace(/\s+/g, ' ')
    verified = states.length === 12 && states.every((s) => s === 'pass') && /12 of 12/.test(summary)
    note = `${states.filter((s) => s === 'pass').length} of ${states.length} pass in ${((Date.now() - t0) / 1000).toFixed(1)} s`
  } catch (e) {
    note = `did not finish: ${String(e.message).split('\n')[0]}`
  }
  record(verified, `${label} in-browser verification is 12 of 12`, note)

  const after = await settleBytes(w)
  record(w.errors.length === 0, `${label} console and page errors`, w.errors.length ? w.errors.slice(0, 2).join(' || ') : 'none')
  record(w.failed.length === 0, `${label} failed requests`, w.failed.length ? w.failed.slice(0, 3).join(' || ') : `none of ${after.length}`)
  record(w.offsite.length === 0, `${label} requests to another origin`, w.offsite.length ? w.offsite.slice(0, 3).join(' || ') : 'none')
  await ctx.close()
  const scrolled = await deepLink(browser, base, spec, vp)
  deep.set(`${spec.path}@${vp.name}`, scrolled)
  info(`${label} deep link ${spec.path}#verify`, `scrolls to the section on first load: ${scrolled}`)
}

async function designPage(browser, base, origin, spec, vp) {
  const label = `${spec.path} @${vp.name}`
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, reducedMotion: 'reduce', hasTouch: vp.mobile, isMobile: vp.mobile })
  const page = await ctx.newPage()
  const w = watch(page, origin)
  await page.goto(base + spec.path, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(500)
  const bytes = await settleBytes(w)
  info(`${label} load`, `${bytes.length} requests, ${kb(sum(bytes, 'raw'))} raw, ${kb(sum(bytes, 'gz'))} compressed (${byKind(bytes)})`)
  await checkMarker(page, spec, label)
  record(w.dataRequests.length === 0, `${label} requests under /data/`, w.dataRequests.length ? w.dataRequests.join(', ') : 'none')
  const robots = await page.evaluate(() => document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? '')
  record(/noindex/.test(robots), `${label} noindex`, robots || 'no robots meta')
  const fonts = await page.evaluate(() => ['800 24px "Archivo"', '400 16px "Hanken Grotesk"', '400 16px "Schibsted Grotesk"', '400 16px "Martian Mono"'].map((f) => document.fonts.check(f)))
  record(fonts.every(Boolean), `${label} self-hosted fonts loaded`, fonts.join(','))
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  record(over <= 1, `${label} no sideways scroll`, `${over} px`)

  // the switcher: the query decides before paint, and the panel keeps the URL in step
  const p2 = await ctx.newPage()
  const w2 = watch(p2, origin)
  await p2.goto(`${base}${spec.path}?palette=d&logo=4&text=hanken&num=martian&pick`, { waitUntil: 'networkidle' })
  const state = await p2.evaluate(() => ({ p: document.documentElement.dataset.palette, l: document.documentElement.dataset.logo, t: document.documentElement.dataset.text, n: document.documentElement.dataset.num, panel: !!document.querySelector('#pick-panel') && getComputedStyle(document.querySelector('#pick-panel')).display !== 'none' }))
  record(state.p === 'd' && state.l === '4' && state.t === 'hanken' && state.n === 'martian' && state.panel, `${label} switcher reads the query`, JSON.stringify(state))
  await p2.locator('#pick-panel [data-set="palette"][data-value="b"]').click()
  await p2.locator('#pick-panel [data-set="logo"][data-value="1"]').click()
  const after = await p2.evaluate(() => ({ url: location.search, p: document.documentElement.dataset.palette, l: document.documentElement.dataset.logo }))
  record(after.p === 'b' && after.l === '1' && /palette=b/.test(after.url) && /logo=1/.test(after.url), `${label} switcher updates page and URL`, `${after.url}`)
  const dflt = await (async () => {
    const p3 = await ctx.newPage()
    await p3.goto(base + spec.path, { waitUntil: 'networkidle' })
    const s = await p3.evaluate(() => ({ p: document.documentElement.dataset.palette, l: document.documentElement.dataset.logo, panel: !!document.querySelector('#pick-panel') && getComputedStyle(document.querySelector('#pick-panel')).display !== 'none' }))
    await p3.close()
    return s
  })()
  record(dflt.p === 'c' && dflt.l === '3' && !dflt.panel, `${label} defaults are palette c, logo 3, no panel`, JSON.stringify(dflt))
  record(w2.dataRequests.length === 0, `${label} requests under /data/ with the switcher`, w2.dataRequests.length ? w2.dataRequests.join(', ') : 'none')

  record(w.errors.length === 0 && w2.errors.length === 0, `${label} console and page errors`, [...w.errors, ...w2.errors].slice(0, 2).join(' || ') || 'none')
  record(w.failed.length === 0 && w2.failed.length === 0, `${label} failed requests`, [...w.failed, ...w2.failed].slice(0, 3).join(' || ') || 'none')
  record(w.offsite.length === 0 && w2.offsite.length === 0, `${label} requests to another origin`, [...w.offsite, ...w2.offsite].slice(0, 3).join(' || ') || 'none')
  await ctx.close()
}

async function liveExtras(base, origin) {
  // /app and /design redirect to the slash form, and the data is served from the root
  for (const [from, to] of [['/app', '/app/'], ['/design', '/design/']]) {
    const r = await fetch(base + from, { redirect: 'manual' })
    const loc = r.headers.get('location') ?? ''
    const ok = r.status >= 300 && r.status < 400 && new URL(loc, base).pathname === to
    record(ok, `${from} redirects to ${to}`, `HTTP ${r.status}${loc ? ' to ' + loc : ''}`)
  }
  const m = await fetch(`${origin}/data/manifest.json`)
  record(m.ok, '/data/manifest.json is served from the root', `HTTP ${m.status}`)
}

async function main() {
  let base
  let server = null
  if (live) {
    if (!urlArg) {
      console.error('usage: npm run gate:live https://your-site.example')
      process.exit(2)
    }
    base = urlArg.replace(/\/+$/, '')
  } else {
    // Build as Vercel does: from the committed web/public/data. HEFT_EXPORT_DIR points at a folder that does not
    // exist so that `copy-data` keeps the committed export and never rewrites it from a local data/export.
    const env = { ...process.env, HEFT_EXPORT_DIR: join(tmpdir(), 'heft-gate-no-export') }
    console.log('building (npm run build) ...')
    const b = spawnSync('npm', ['run', 'build'], { cwd: webDir, env, stdio: 'inherit' })
    if (b.status !== 0) {
      record(false, 'npm run build', `exit ${b.status}`)
      process.exit(1)
    }
    record(true, 'npm run build')
    for (const p of PAGES) record(existsSync(join(webDir, 'dist', p.file)), `dist/${p.file} exists`, 'the preview server falls back to / for a missing page, so this is checked on disk')
    const port = Number(process.env.GATE_PORT ?? 4199)
    server = spawn(join(webDir, 'node_modules/.bin/vite'), ['preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: webDir, stdio: 'ignore' })
    base = `http://127.0.0.1:${port}`
    await waitForServer(base)
  }
  const origin = new URL(base).origin
  console.log(`checking ${base}`)

  const exe = findChromium()
  const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), args: ['--no-sandbox'] })
  const deep = new Map()
  try {
    for (const spec of PAGES) {
      for (const vp of VIEWPORTS) {
        if (spec.kind === 'explorer') await explorerPage(browser, base, origin, spec, vp, deep)
        else await designPage(browser, base, origin, spec, vp)
      }
    }
    // deep links: /app/ must behave exactly as / does
    for (const vp of VIEWPORTS) {
      const a = deep.get(`/@${vp.name}`)
      const b = deep.get(`/app/@${vp.name}`)
      if (a === undefined || b === undefined) continue
      record(a === b, `deep link #verify behaves the same on / and /app/ @${vp.name}`, `/ scrolls to the section: ${a}; /app/ scrolls to the section: ${b}`)
    }
    if (live) await liveExtras(base, origin)
  } finally {
    await browser.close()
    server?.kill()
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${failed.length === 0 ? 'GATE PASS' : 'GATE FAIL'}: ${results.length - failed.length} of ${results.length} checks passed`)
  for (const f of failed) console.log(`  failed: ${f.label}  | ${f.note}`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
