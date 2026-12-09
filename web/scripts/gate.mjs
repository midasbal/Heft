// The safety gate. Run it before every push; run it again against the live site after every deploy.
//
//   npm run gate                        builds web/ the way Vercel does (committed data), serves it, checks it
//   npm run gate:live https://host      checks a deployed site (no build, nothing local is touched)
//   node scripts/gate.mjs --pages=/     limit to some pages (comma separated), for example to measure only the explorer
//
// For every page it opens, at 1280 and 390 px, it requires zero console errors, zero page errors, zero failed
// requests and zero requests to another origin. The explorer (/app/) must also reach 12 of 12 in the in-browser
// verification, scroll to a #hash on load, and receive every old /#section link. The landing page (/) must stay
// within its byte budget, request nothing under /data/ on load (series/cmc100.json only once the pinned section is
// near), have no sideways scroll, animate nothing under reduced motion, not scroll when a tile is dragged by touch,
// be keyboard reachable to its call to action, carry its metadata, and run the 12 checks from its own button.
// It uses playwright-core, which is already a dev dependency. Set CHROMIUM_PATH to use a specific browser.
import { chromium } from 'playwright-core'
import { spawn, spawnSync } from 'node:child_process'
import { PAGES as DOCS_PAGES, urlOf } from './docs.mjs'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const webDir = resolve(here, '..')
const args = process.argv.slice(2)
const live = args.includes('--live')
const urlArg = args.find((a) => /^https?:\/\//.test(a)) ?? process.env.GATE_URL
const quick = args.includes('--quick') // iterate fast: one width for the page checks, no entrance run, no motion duplicates
const noBuild = args.includes('--no-build') // reuse the existing dist
const pagesArg = (args.find((a) => a.startsWith('--pages=')) ?? '').slice('--pages='.length)

/** `marker` is the content of <meta name="heft-page"> the page must carry. */
const ALL_PAGES = [
  { path: '/', kind: 'landing', marker: 'landing', file: 'index.html' },
  { path: '/app/', kind: 'explorer', marker: 'app', file: 'app/index.html' },
  { path: '/research/', kind: 'research', marker: 'research', file: 'research/index.html' },
  { path: '/docs/', kind: 'docs', marker: 'docs', file: 'docs/index.html' },
  { path: '/404.html', kind: 'notfound', marker: 'notfound', file: '404.html' },
]
/** The landing's first load, compressed: the owner's aim is under 80 KB. */
const LANDING_BUDGET_KB = 80
const OLD_HASHES = ['rebuild', 'day', 'budget', 'conformance', 'verify', 'replica', 'needs', 'unseen']
const PAGES = pagesArg ? ALL_PAGES.filter((p) => pagesArg.split(',').includes(p.path)) : ALL_PAGES
const ALL_VIEWPORTS = [
  { name: '1280', width: 1280, height: 900, mobile: false },
  { name: '390', width: 390, height: 844, mobile: true },
]
const VIEWPORTS = quick ? ALL_VIEWPORTS.filter((v) => v.name === '1280') : ALL_VIEWPORTS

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
  // the page may grow as lazy sections load, so the height is read again at every step
  for (let y = 0; y < (await page.evaluate(() => document.body.scrollHeight)); y += 600) {
    await page.evaluate((v) => scrollTo(0, v), y)
    await page.waitForTimeout(70)
  }
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => scrollTo(0, 0))
}

/** Wait until the hero tiles exist (they are built after the headline has landed) and the intro swing has settled. */
async function heroLive(page, tries = 90) {
  await page.waitForFunction(() => document.getElementById('stage')?.classList.contains('live'), null, { timeout: 25000 })
  for (let i = 0; i < tries; i++) {
    if ((await page.evaluate(() => document.documentElement.dataset.loop)) === 'idle') return true
    await page.waitForTimeout(250)
  }
  return false
}
/** Wait until the staged startup has finished (hero, stats, FAQ, pinned section, ring). */
const initDone = (page) => page.waitForFunction(() => document.documentElement.dataset.init === 'done', null, { timeout: 30000 })

async function checkMarker(page, spec, label) {
  const marker = await page.evaluate(() => document.querySelector('meta[name="heft-page"]')?.getAttribute('content') ?? null)
  record(marker === spec.marker, `${label} page marker`, `expected ${spec.marker ?? 'none'}, found ${marker ?? 'none'}`)
}

/** A deep link such as /app/#verify: does the section end up at the top of the screen after the data has loaded? */
async function deepLink(browser, base, path, vp) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, reducedMotion: 'reduce', hasTouch: vp.mobile, isMobile: vp.mobile })
  const page = await ctx.newPage()
  await page.goto(`${base}${path}`, { waitUntil: 'networkidle' })
  const id = path.split('#')[1]
  await page.waitForSelector(`#${id}`, { timeout: 30000 })
  await page.waitForTimeout(3500)
  const out = await page.evaluate((i) => ({ top: Math.round(document.getElementById(i).getBoundingClientRect().top), url: location.pathname + location.hash }), id)
  await ctx.close()
  return { ok: Math.abs(out.top) < 200, top: out.top, url: out.url }
}

async function explorerPage(browser, base, origin, spec, vp) {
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

  // the header links the other pages only (App marked, Research, Docs); the sections are reached by the section index
  const ids = ['rebuild', 'day', 'budget', 'conformance', 'verify', 'replica', 'needs', 'unseen']
  const hdr = await page.evaluate(() => ({
    pill: [...document.querySelectorAll('.pill-nav a')].map((a) => a.getAttribute('href') + (a.getAttribute('aria-current') === 'page' ? '*' : '')),
    menu: [...document.querySelectorAll('#menu a')].map((a) => a.getAttribute('href')),
    spy: document.querySelectorAll('.site-header [data-spy]').length,
    cta: document.querySelector('.pill-cta')?.getAttribute('href'),
  }))
  record(JSON.stringify(hdr.pill) === JSON.stringify(['/app/*', '/research/', '/docs/']) && JSON.stringify(hdr.menu) === JSON.stringify(['/app/', '/research/', '/docs/']) && hdr.spy === 0 && hdr.cta === '#verify', `${label} the header has only App (current), Research and Docs, and the button; no section links in the pill or the menu`, JSON.stringify(hdr))

  // every in-page anchor has a target
  const hrefs = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute('href')))])
  const missing = []
  for (const h of hrefs) if (!(await page.evaluate((s) => !!document.querySelector(s), h))) missing.push(h)
  record(missing.length === 0, `${label} in-page anchors`, `${hrefs.length} distinct${missing.length ? '; missing ' + missing.join(', ') : ''}`)

  // the in-browser verification
  await page.evaluate(() => document.getElementById('verify').scrollIntoView())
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
  const d = await deepLink(browser, base, `${spec.path}#verify`, vp)
  record(d.ok, `${label} deep link /app/#verify scrolls to its section`, `section top ${d.top} px`)
}

async function oldHashes(browser, base, vp) {
  const list = vp.mobile ? ['verify', 'unseen', 'rebuild'] : OLD_HASHES
  const bad = []
  for (const id of list) {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile })
    const page = await ctx.newPage()
    await page.goto(`${base}/#${id}`, { waitUntil: 'load' })
    try {
      await page.waitForURL((u) => u.pathname === '/app/' && u.hash === `#${id}`, { timeout: 15000 })
      await page.waitForSelector(`#${id}`, { timeout: 30000 })
      await page.waitForTimeout(3500)
      const top = await page.evaluate((i) => Math.round(document.getElementById(i).getBoundingClientRect().top), id)
      if (Math.abs(top) >= 200) bad.push(`#${id}: section top ${top}`)
    } catch (e) {
      bad.push(`#${id}: ${String(e.message).split('\n')[0]}`)
    }
    await ctx.close()
  }
  record(bad.length === 0, `old links /#section go to /app/ and scroll to the section @${vp.name}`, bad.length ? bad.join('; ') : `${list.length} of ${list.length}`)
}

async function touchDrag(ctx, page, sx, sy, dx, dy, mid) {
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: sx, y: sy }] })
  const steps = 10
  for (let i = 1; i <= steps; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: sx + (dx * i) / steps, y: sy + (dy * i) / steps }] })
  await page.waitForTimeout(150)
  const seen = await mid()
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  return seen
}

async function landingPage(browser, base, origin, spec, vp) {
  const label = `${spec.path} @${vp.name}`
  const opts = { viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile }
  const ctx = await browser.newContext(opts)
  const page = await ctx.newPage()
  const w = watch(page, origin)
  const t0 = Date.now()
  await page.goto(base + spec.path, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(600)
  const first = await settleBytes(w)
  const kbc = sum(first, 'gz') / 1024
  info(`${label} first load`, `${first.length} requests, ${kb(sum(first, 'raw'))} raw, ${kb(sum(first, 'gz'))} compressed (${byKind(first)})`)
  record(kbc <= LANDING_BUDGET_KB, `${label} first load within ${LANDING_BUDGET_KB} KB compressed`, `${kbc.toFixed(1)} KB`)
  record(w.dataRequests.length === 0, `${label} no request under /data/ on load`, w.dataRequests.length ? w.dataRequests.join(', ') : 'none')
  await checkMarker(page, spec, label)

  // metadata
  const meta = await page.evaluate(() => {
    const m = (sel, attr = 'content') => document.querySelector(sel)?.getAttribute(attr) ?? ''
    return { title: document.title, description: m('meta[name="description"]'), ogTitle: m('meta[property="og:title"]'), ogImage: m('meta[property="og:image"]'), twitter: m('meta[name="twitter:card"]'), theme: m('meta[name="theme-color"]'), icon: m('link[rel="icon"]', 'href') }
  })
  const metaOk = meta.title && meta.description && meta.ogTitle && /^https:\/\/.+\/og\.png$/.test(meta.ogImage) && meta.twitter === 'summary_large_image' && meta.theme && meta.icon
  record(!!metaOk, `${label} title, description, og, twitter, theme-color and icon`, `${meta.ogImage} | ${meta.theme}`)
  const og = await fetch(`${origin}/og.png`)
  record(og.ok && (og.headers.get('content-type') ?? '').includes('image/png'), `${label} og image is served`, `HTTP ${og.status} ${og.headers.get('content-type')}`)
  const words = await page.evaluate(() => ({
    footer: document.querySelector('.site-footer')?.textContent ?? '',
    app: [...document.querySelectorAll('a[href="/app/"]')].length,
    gh: !!document.querySelector('a[href^="https://github.com/"]'),
    heading: document.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  }))
  record(/Independent project\. Not affiliated with CoinMarketCap\./.test(words.footer) && words.app >= 3 && words.gh, `${label} not-affiliated footer, GitHub link, links to /app/`, `${words.app} links to /app/`)
  info(`${label} headline`, words.heading)

  // the tiles appear after the headline has landed, the intro swing settles and the loop stops
  const settledOk = await heroLive(page)
  const settled = (Date.now() - t0) / 1000
  record(settledOk && settled < 16, `${label} the hero settles and the animation loop stops`, settledOk ? `idle after ${settled.toFixed(1)} s` : 'still running after 25 s')
  await initDone(page)

  // data stays off the network until the pinned section is near
  const pinTop = await page.evaluate(() => Math.round(document.querySelector('#how').getBoundingClientRect().top + scrollY))
  await page.evaluate((y) => window.scrollTo(0, y), Math.max(0, pinTop - vp.height * 3))
  await page.waitForTimeout(700)
  record(w.dataRequests.length === 0, `${label} still no /data/ request three screens above the pinned section`, w.dataRequests.length ? w.dataRequests.join(', ') : 'none')
  await scrollThrough(page)
  await page.waitForTimeout(800)
  const after = [...new Set(w.dataRequests)]
  record(after.length === 1 && after[0] === '/data/series/cmc100.json', `${label} the pinned section asks for series/cmc100.json and nothing else`, after.join(', ') || 'none')
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  record(over <= 0, `${label} no sideways scroll`, `${over} px`)

  // keyboard: the hero call to action and the closing one are both reachable
  await page.evaluate(() => { document.body.focus(); window.scrollTo(0, 0) })
  const seen = []
  for (let i = 0; i < 70; i++) {
    await page.keyboard.press('Tab')
    seen.push(await page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName}:${a.getAttribute('href') ?? ''}:${a.className}` : '' }))
    if (seen.at(-1).includes('btn primary enter')) break
  }
  record(seen.some((x) => x.includes('btn primary') && x.includes('/app/')) && seen.at(-1).includes('btn primary enter'), `${label} keyboard reaches the hero and the closing call to action`, `${seen.length} tab presses`)
  await page.evaluate(() => window.scrollTo(0, 0))


  // the check runner on the page
  await page.evaluate(() => document.querySelector('#stats').scrollIntoView())
  await page.locator('#stats [data-run]').click()
  let ran = false
  let note = ''
  try {
    await page.waitForFunction(() => /passed\. Your browser recomputed/.test(document.querySelector('#stats [data-run-status]')?.textContent ?? ''), null, { timeout: 120000 })
    const st = await page.locator('#stats .chk').evaluateAll((l) => l.map((e) => e.dataset.state))
    const status = (await page.locator('#stats [data-run-status]').innerText()).trim()
    ran = st.length === 12 && st.every((x) => x === 'pass') && /^12 of 12 passed/.test(status)
    note = status
  } catch (e) {
    note = String(e.message).split('\n')[0]
  }
  record(ran, `${label} the landing's own button runs the 12 checks, 12 of 12`, note)

  record(w.errors.length === 0, `${label} console and page errors`, w.errors.length ? w.errors.slice(0, 2).join(' || ') : 'none')
  record(w.failed.length === 0, `${label} failed requests`, w.failed.length ? w.failed.slice(0, 3).join(' || ') : 'none')
  record(w.offsite.length === 0, `${label} requests to another origin`, w.offsite.length ? w.offsite.slice(0, 3).join(' || ') : 'none')

  // touch: a drag that starts on a tile moves the tile and does not scroll the page; a drag elsewhere scrolls
  if (vp.mobile) {
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(300)
    const box = await page.locator('.tile').filter({ hasText: 'ETH' }).first().boundingBox()
    const before = await page.evaluate(() => [...document.querySelectorAll('.tile')].map((t) => t.style.transform).join('|'))
    const sy0 = await page.evaluate(() => scrollY)
    const mid = await touchDrag(ctx, page, box.x + box.width / 2, box.y + box.height / 2, 0, 90, async () => ({ scroll: await page.evaluate(() => scrollY), moved: await page.evaluate(() => [...document.querySelectorAll('.tile')].map((t) => t.style.transform).join('|')) }))
    record(mid.scroll === sy0 && mid.moved !== before, `${label} dragging a tile by touch moves it and does not scroll the page`, `scrollY ${sy0} to ${mid.scroll}, tile moved: ${mid.moved !== before}`)
    await page.waitForTimeout(500)
    const lead = await page.locator('.hero .lead').boundingBox()
    await touchDrag(ctx, page, lead.x + 40, lead.y + 20, 0, -220, async () => 0)
    await page.waitForTimeout(500)
    const sy1 = await page.evaluate(() => scrollY)
    record(sy1 > 40, `${label} a touch drag elsewhere still scrolls the page`, `scrollY ${sy1}`)
  }
  await ctx.close()

  // reduced motion: nothing animates
  const rctx = await browser.newContext({ ...opts, reducedMotion: 'reduce' })
  const rp = await rctx.newPage()
  await rp.goto(base + spec.path, { waitUntil: 'networkidle' })
  await rp.evaluate(() => document.fonts.ready)
  await initDone(rp)
  await rp.waitForTimeout(800)
  const t1 = await rp.evaluate(() => [...document.querySelectorAll('.tile')].map((t) => t.style.transform).join('|'))
  await rp.waitForTimeout(800)
  const r1 = await rp.evaluate((t1) => ({
    anims: document.getAnimations().length,
    loop: document.documentElement.dataset.loop,
    wordAnim: [...document.querySelectorAll('.display .w')].map((x) => getComputedStyle(x).animationName).filter((n) => n !== 'none').length,
    hiddenReveal: [...document.querySelectorAll('[data-reveal]')].filter((e) => getComputedStyle(e).opacity !== '1').length,
    still: [...document.querySelectorAll('.tile')].map((t) => t.style.transform).join('|') === t1,
    tiles: document.querySelectorAll('.tile').length,
    over: document.documentElement.scrollWidth - innerWidth,
  }), t1)
  await scrollThrough(rp)
  const r2 = await rp.evaluate(() => ({ anims: document.getAnimations().length, pinned: document.querySelector('#how').classList.contains('pin-on'), loop: document.documentElement.dataset.loop }))
  record(r1.anims === 0 && r2.anims === 0 && r1.loop === 'idle' && r1.wordAnim === 0 && r1.hiddenReveal === 0 && r1.still && r1.tiles >= 7 && !r2.pinned && r1.over <= 0, `${label} reduced motion: no animation, tiles still, nothing hidden, no pinning`, JSON.stringify({ ...r1, pinned: r2.pinned, anims2: r2.anims }))
  await rctx.close()

  // midnight only and one footer: the old switches do nothing
  const sctx = await browser.newContext(opts)
  const sp = await sctx.newPage()
  await sp.goto(`${base}/?palette=ink&logo=4&pick&footer=bone`, { waitUntil: 'networkidle' })
  const st = await sp.evaluate(() => ({ footer: document.documentElement.dataset.footer ?? null, palette: document.documentElement.dataset.palette ?? null, logo: document.documentElement.dataset.logo ?? null, panel: !!document.querySelector('#pick-panel'), bg: getComputedStyle(document.body).backgroundColor, slab: getComputedStyle(document.querySelector('.site-footer')).backgroundColor }))
  record(st.footer === null && st.palette === null && st.logo === null && !st.panel && st.bg === 'rgb(7, 10, 18)' && st.slab === 'rgb(56, 97, 251)', `${label} midnight and the blue footer only: ?palette= ?logo= ?pick= ?footer= do nothing`, JSON.stringify(st))
  await sctx.close()
}

/** Everything the round 3 brief adds: stage alignment, FAQ, footer, gradients, dead space, pinned entry. */
async function landingDetails(browser, base, origin, spec, vp) {
  const label = `${spec.path} @${vp.name}`
  const opts = { viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile }
  const ctx = await browser.newContext(opts)
  const page = await ctx.newPage()
  await page.goto(base + spec.path, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(500)

  // hero: the stage runs from the top of the headline to the bottom of the subline
  if (!vp.mobile) {
    await page.waitForFunction(() => document.querySelector('.hero .lead').classList.contains('in'))
    await page.waitForTimeout(1300) // let the reveal transition finish: it shifts the paragraph by 18 px while it runs
    const g = await page.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const a = r('#stage'), h = r('#hero-title'), l = r('.hero .lead'); return { top: Math.round(a.top - h.top), bottom: Math.round(a.bottom - l.bottom), w: Math.round(a.width) } })
    record(Math.abs(g.top) <= 6 && Math.abs(g.bottom) <= 12, `${label} hero stage aligns with the headline top and the subline bottom`, `top ${g.top} px, bottom ${g.bottom} px`)
  }
  // BTC at the centre, weights falling away symmetrically, tiles not overlapping (measured once the intro swing has settled)
  await heroLive(page)
  const tiles = await page.evaluate(() => { const host = document.getElementById('tiles').getBoundingClientRect(); return [...document.querySelectorAll('.tile')].map((t) => { const r = t.getBoundingClientRect(); return { sym: t.querySelector('.sym').textContent, cx: r.left + r.width / 2 - host.left, w: r.width, l: r.left, r: r.right, hostW: host.width } }) })
  const btc = tiles.find((t) => t.sym === 'BTC')
  const sizes = tiles.map((t) => t.w)
  const sorted = [...tiles].sort((a, b) => a.cx - b.cx)
  let overlap = 0
  for (let i = 1; i < sorted.length; i++) if (sorted[i].l < sorted[i - 1].r - 1) overlap++
  const centred = btc && Math.abs(btc.cx - btc.hostW / 2) < 3
  record(!!centred && btc.w === Math.max(...sizes) && overlap === 0, `${label} BTC is the centre and largest tile and no tiles overlap`, `${tiles.length} tiles, BTC at ${btc?.cx.toFixed(0)} of ${btc?.hostW.toFixed(0)}, overlaps ${overlap}`)

  // FAQ: keyboard and aria
  const faq = await page.evaluate(() => [...document.querySelectorAll('[data-faq] button')].map((b) => { const r = document.getElementById(b.getAttribute('aria-controls')); return { id: b.id, expanded: b.getAttribute('aria-expanded'), region: r?.getAttribute('role'), labelled: r?.getAttribute('aria-labelledby') } }))
  record(faq.length === 7 && faq.every((q) => q.expanded === 'false' && q.region === 'region' && q.labelled === q.id), `${label} FAQ has 7 questions, each a button with aria-expanded and aria-controls to a labelled region`, `${faq.length} items`)
  await page.locator('#faq-q5').scrollIntoViewIfNeeded()
  await page.locator('#faq-q5').focus()
  const closedLinkHidden = await page.evaluate(() => getComputedStyle(document.querySelector('#faq-a5 a')).visibility === 'hidden')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(800)
  const opened = await page.evaluate(() => ({ exp: document.getElementById('faq-q5').getAttribute('aria-expanded'), open: document.getElementById('faq-a5').dataset.open, vis: getComputedStyle(document.querySelector('#faq-a5 a')).visibility, h: Math.round(document.getElementById('faq-a5').getBoundingClientRect().height) }))
  await page.keyboard.press('Space')
  await page.waitForTimeout(800)
  const closed = await page.evaluate(() => ({ exp: document.getElementById('faq-q5').getAttribute('aria-expanded'), h: Math.round(document.getElementById('faq-a5').getBoundingClientRect().height) }))
  await page.keyboard.press('ArrowDown')
  const down = await page.evaluate(() => document.activeElement.id)
  await page.keyboard.press('End')
  const end = await page.evaluate(() => document.activeElement.id)
  await page.keyboard.press('Home')
  const home = await page.evaluate(() => document.activeElement.id)
  record(closedLinkHidden && opened.exp === 'true' && opened.open === 'true' && opened.vis === 'visible' && opened.h > 40 && closed.exp === 'false' && closed.h === 0 && down === 'faq-q6' && end === 'faq-q7' && home === 'faq-q1', `${label} FAQ opens with Enter, closes with Space, arrows and Home and End move; closed answers are not focusable`, JSON.stringify({ closedLinkHidden, opened, closed, down, end, home }))
  const noCard = await page.evaluate(() => ({ card: !!document.querySelector('.curious'), text: /still curious/i.test(document.body.textContent), issues: !!document.querySelector('a[href*="/issues"]') }))
  record(!noCard.card && !noCard.text && !noCard.issues, `${label} the "Still curious?" card and its link are gone from the FAQ`, JSON.stringify(noCard))
  const heroBtns = await page.evaluate(() => [...document.querySelectorAll('.hero .cta-row a')].map((a) => a.getAttribute('href') + ':' + a.textContent.trim()))
  record(heroBtns.length === 1 && heroBtns[0].startsWith('/app/'), `${label} the hero has only "Enter the app"`, heroBtns.join(' | '))

  // footer: links resolve, and both variants read at 4.5:1 or better
  const links = await page.evaluate(() => [...document.querySelectorAll('.site-footer a')].map((a) => a.getAttribute('href')))
  const readme = existsSync(join(webDir, '..', 'README.md')) ? readFileSync(join(webDir, '..', 'README.md'), 'utf8') : null
  const slug = (h) => h.toLowerCase().replace(/[`*_]/g, '').replace(/[^\w\s-]/g, '').trim().replace(/\s/g, '-')
  const slugs = readme ? new Set(readme.split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+\s*/, '')))) : null
  const badLinks = []
  for (const h of links) {
    if (h.startsWith('#')) { if (!(await page.evaluate((s) => !!document.querySelector(s), h))) badLinks.push(`${h}: no target`) }
    else if (h.startsWith('/')) { const r = await fetch(origin + h.split('#')[0]); if (!r.ok) badLinks.push(`${h}: HTTP ${r.status}`); if (h.includes('#')) { const id = h.split('#')[1]; if (h.startsWith('/app/') && !(await (async () => { const p2 = await ctx.newPage(); await p2.goto(origin + '/app/', { waitUntil: 'networkidle' }); await p2.waitForSelector('#unseen', { timeout: 30000 }); const ok = await p2.evaluate((i) => !!document.getElementById(i), id); await p2.close(); return ok })())) badLinks.push(`${h}: no such section in the app`) } }
    else if (h.startsWith('https://github.com/midasbal/Heft')) { const frag = h.split('#')[1]; if (frag && slugs && !slugs.has(frag)) badLinks.push(`${h}: no such README heading`) }
    else if (h !== 'https://coinmarketcap.com/') badLinks.push(`${h}: unexpected`)
  }
  record(links.length >= 12 && badLinks.length === 0, `${label} footer links resolve (in-page targets, app sections, README headings)`, `${links.length} links${badLinks.length ? '; ' + badLinks.join('; ') : ''}${slugs ? '' : ' (README not found, anchors unchecked)'}`)
  {
    const c = await page.evaluate(() => {
      const parse = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); const [r, g, b, a = 1] = m[1].split(',').map(Number); return { r, g, b, a } }
      const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
      const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const b = parse(getComputedStyle(e).backgroundColor); if (b.a > 0.9) return b } return { r: 7, g: 10, b: 18, a: 1 } }
      const low = []
      let worst = 99
      for (const el of document.querySelectorAll('.site-footer *')) {
        if (el.closest('svg')) continue
        if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue
        const L1 = lum(parse(getComputedStyle(el).color)), L2 = lum(bgOf(el))
        const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)
        worst = Math.min(worst, ratio)
        if (ratio < 4.5) low.push(`${el.tagName}.${el.className}: ${ratio.toFixed(2)}`)
      }
      return { worst: Number(worst.toFixed(2)), low, slab: getComputedStyle(document.querySelector('.site-footer')).backgroundColor, beam: getComputedStyle(document.querySelector('.foot-mark .logo')).getPropertyValue('--beam').trim() }
    })
    record(c.slab === 'rgb(56, 97, 251)' && c.low.length === 0, `${label} the footer is the CMC blue slab and every small text in it is at least 4.5:1`, `slab ${c.slab}, worst ${c.worst}:1, beam ${c.beam}${c.low.length ? '; low: ' + c.low.join(', ') : ''}`)
  }

  // no gradients: computed styles, rules, svg paint servers and the built stylesheet
  const grad = await page.evaluate(async () => {
    const bad = []
    for (const el of document.querySelectorAll('*')) {
      for (const ps of [null, '::before', '::after']) {
        const cs = getComputedStyle(el, ps)
        for (const prop of ['backgroundImage', 'borderImageSource', 'maskImage', 'webkitMaskImage', 'listStyleImage']) if (/gradient/i.test(cs[prop] || '')) bad.push(`${el.tagName}${ps ?? ''}.${prop}`)
      }
      if (/gradient$/i.test(el.localName)) bad.push(`svg ${el.localName}`)
    }
    for (const sh of document.styleSheets) { try { for (const r of sh.cssRules) if (/gradient\s*\(/i.test(r.cssText)) bad.push('rule: ' + r.cssText.slice(0, 40)) } catch { /* cross-origin sheet: none here */ } }
    for (const l of document.querySelectorAll('link[rel=stylesheet]')) { const t = await (await fetch(l.href)).text(); if (/gradient\s*\(/i.test(t)) bad.push('stylesheet text') }
    return bad
  })
  record(grad.length === 0, `${label} no gradient anywhere on the landing`, grad.length ? grad.slice(0, 4).join(', ') : 'none in computed styles, rules, svg or the built stylesheet')

  // pinned entry: step 1's visual is on screen at once and the intro is compact
  const track = await page.evaluate(() => Math.round(document.querySelector('.pin-track').getBoundingClientRect().top + scrollY))
  await page.evaluate((y) => window.scrollTo(0, y), Math.max(0, track - vp.height * 0.45))
  await page.waitForTimeout(900)
  const entry = await page.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const f0 = document.querySelector('[data-frame="0"]'); const t0 = document.querySelector('[data-step="0"] .step-text'); return { op: Number(getComputedStyle(f0).opacity), active: t0.dataset.active, gap: Math.round(r('[data-frame="0"]').top - r('.pin-rail').bottom), vh: innerHeight, frameTop: Math.round(r('[data-frame="0"]').top), headBottom: Math.round(r('.pin-head').bottom) } })
  record(entry.op >= 0.99 && entry.active === 'true' && entry.gap <= (vp.mobile ? 260 : 200), `${label} the pinned section shows step 1's visual immediately, with no dead band under the rail`, JSON.stringify(entry))

  // dead space: no gap taller than 300 px between content blocks (the pinned track counts as content)
  await scrollThrough(page)
  const gaps = await page.evaluate(() => {
    const tr = document.querySelector('.pin-track').getBoundingClientRect()
    const spans = [[tr.top + scrollY, tr.bottom + scrollY]]
    for (const el of document.querySelectorAll('main h1, main h2, main h3, main p, main li, main figure, main table, main .card, main .hero-art, main .ring-stage, main .acard, main button, main a, .site-header, .site-footer')) {
      if (el.closest('.pin-track') || el.closest('.sr-only') || el.classList.contains('sr-only')) continue
      const r = el.getBoundingClientRect()
      if (r.height < 2 || r.width < 2) continue
      spans.push([r.top + scrollY, r.bottom + scrollY])
    }
    spans.sort((a, b) => a[0] - b[0])
    let end = 0, worst = 0, at = 0
    for (const [a, b] of spans) { if (end && a - end > worst) { worst = a - end; at = end } end = Math.max(end, b) }
    return { worst: Math.round(worst), at: Math.round(at), height: document.body.scrollHeight }
  })
  record(gaps.worst <= 300, `${label} no empty screens: the largest gap between content blocks is at most 300 px`, `${gaps.worst} px at y ${gaps.at} of ${gaps.height}`)
  await ctx.close()

  // normal motion: the field answers the pointer and hovers breathe; reduced motion: neither
  if (!vp.mobile && !quick) {
    const mctx = await browser.newContext(opts)
    const mp = await mctx.newPage()
    await mp.goto(base + spec.path, { waitUntil: 'networkidle' })
    await heroLive(mp)
    await initDone(mp)
    const before = await mp.evaluate(() => document.getElementById('dots').toDataURL())
    const box = await mp.locator('#stage').boundingBox()
    await mp.mouse.move(box.x + 60, box.y + box.height - 50)
    await mp.mouse.move(box.x + 140, box.y + box.height - 70, { steps: 6 })
    await mp.waitForTimeout(400)
    const during = await mp.evaluate(() => document.getElementById('dots').toDataURL())
    await mp.mouse.move(5, 5)
    await mp.waitForTimeout(3500)
    const after = await mp.evaluate(() => ({ url: document.getElementById('dots').toDataURL(), loop: document.documentElement.dataset.loop }))
    record(before !== during && after.url === before && after.loop === 'idle', `${label} dots near the pointer brighten and ease back, and the loop rests`, `changed ${before !== during}, restored ${after.url === before}, loop ${after.loop}`)
    await mp.evaluate(() => document.querySelector('#stats').scrollIntoView())
    await mp.locator('.ledger tbody tr').first().hover()
    await mp.waitForTimeout(500)
    const anim = await mp.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity).length)
    record(anim > 0, `${label} hovering a ledger row breathes (a slow repeating animation)`, `${anim} running`)
    await mctx.close()

    const rctx = await browser.newContext({ ...opts, reducedMotion: 'reduce' })
    const rp = await rctx.newPage()
    await rp.goto(base + spec.path, { waitUntil: 'networkidle' })
    await initDone(rp)
    await rp.waitForTimeout(800)
    const r0 = await rp.evaluate(() => document.getElementById('dots').toDataURL())
    const rb = await rp.locator('#stage').boundingBox()
    await rp.mouse.move(rb.x + 80, rb.y + rb.height - 60)
    await rp.mouse.move(rb.x + 200, rb.y + rb.height - 90, { steps: 6 })
    await rp.waitForTimeout(600)
    const r1 = await rp.evaluate(() => ({ url: document.getElementById('dots').toDataURL(), loop: document.documentElement.dataset.loop, anims: document.getAnimations().length }))
    await rp.locator('.tile').first().hover()
    await rp.waitForTimeout(400)
    const a2 = await rp.evaluate(() => document.getAnimations().length)
    await rp.evaluate(() => document.querySelector('#stats').scrollIntoView())
    await rp.locator('.ledger tbody tr').first().hover()
    await rp.waitForTimeout(400)
    const a3 = await rp.evaluate(() => document.getAnimations().length)
    await rp.evaluate(() => document.querySelector('#faq').scrollIntoView())
    await rp.locator('.faq-item').first().hover()
    await rp.locator('#faq-q1').click()
    await rp.waitForTimeout(400)
    const a4 = await rp.evaluate(() => document.getAnimations().length)
    record(r0 === r1.url && r1.loop === 'idle' && r1.anims === 0 && a2 === 0 && a3 === 0 && a4 === 0, `${label} reduced motion: the dot field is static and no hover or accordion animates`, JSON.stringify({ fieldStatic: r0 === r1.url, loop: r1.loop, anims: [r1.anims, a2, a3, a4] }))
    await rctx.close()
  }
}


const settleScroll = async (page, max = 5000) => {
  let last = -1, same = 0
  for (let t = 0; t < max; t += 120) {
    const y = await page.evaluate(() => scrollY)
    same = y === last ? same + 1 : 0
    last = y
    if (same >= 3) return y
    await page.waitForTimeout(120)
  }
  return last
}

/** The header pill, the section links with their scroll spy, the phone menu, and anchors that cannot collide with the explorer. */
async function landingHeader(browser, base, spec, vp) {
  const label = `${spec.path} @${vp.name}`
  const opts = { viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile }
  const ctx = await browser.newContext(opts)
  const page = await ctx.newPage()
  // layout shift of the page's own content: shifts whose every source is inside the header (the pill resizing itself) are not counted
  await page.addInitScript(() => { window.__cls = 0; try { new PerformanceObserver((l) => l.getEntries().forEach((e) => { if (!e.hadRecentInput && (e.sources || []).some((x) => !(x.node && x.node.parentElement && x.node.closest && x.node.closest('.site-header')))) window.__cls += e.value })).observe({ type: 'layout-shift', buffered: true }) } catch { /* not supported */ } })
  await page.goto(base + spec.path, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  await initDone(page)
  const read = () => page.evaluate(() => {
    const h = document.getElementById('site-header')
    const p = h.querySelector('.pill')
    const links = [...h.querySelectorAll('.pill-nav a')]
    const vis = (a) => getComputedStyle(a).visibility === 'visible' && Number(getComputedStyle(a).opacity) > 0.95
    return { state: h.dataset.state, w: Math.round(p.getBoundingClientRect().width), shown: links.every(vis), hidden: links.every((a) => getComputedStyle(a).visibility === 'hidden'), navDisplay: getComputedStyle(h.querySelector('.pill-nav-wrap')).display, menuBtn: getComputedStyle(document.getElementById('menu-btn')).display, statsTop: Math.round(document.getElementById('stats').getBoundingClientRect().top + scrollY), cls: window.__cls }
  })

  // ids and anchors: nothing collides with the explorer's eight hashes
  const explorer = ['rebuild', 'day', 'budget', 'conformance', 'verify', 'replica', 'needs', 'unseen']
  const anchors = await page.evaluate(() => ({ ids: [...document.querySelectorAll('[id]')].map((e) => e.id), hrefs: [...new Set([...document.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute('href').slice(1)))] }))
  const clash = [...anchors.ids, ...anchors.hrefs].filter((x) => explorer.includes(x))
  const missing = anchors.hrefs.filter((h) => h && !anchors.ids.includes(h))
  record(clash.length === 0 && missing.length === 0, `${label} no landing id or anchor collides with an explorer hash, and every anchor has a target`, `${anchors.hrefs.length} anchors${clash.length ? '; clash ' + clash.join(',') : ''}${missing.length ? '; missing ' + missing.join(',') : ''}`)

  if (!vp.mobile) {
    const a0 = await read()
    record(a0.state === 'full' && a0.w >= 560 && a0.w <= 900 && a0.shown && a0.menuBtn === 'none', `${label} header pill at the top: fitted to its content (not a full-width bar), with the links`, `${a0.w} px wide, links shown ${a0.shown}`)
    // small scrolls do not toggle
    for (const y of [30, 90, 150, 120]) { await page.evaluate((v) => scrollTo(0, v), y); await page.waitForTimeout(60) }
    await page.waitForTimeout(500)
    const small = await read()
    record(small.state === 'full', `${label} small scrolls near the top do not toggle the pill`, small.state)
    // scroll down: compact; mid-page up: full again
    await page.evaluate(() => scrollTo(0, 0))
    await page.mouse.move(640, 500)
    for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, 70); await page.waitForTimeout(40) }
    await page.waitForTimeout(900)
    const down = await read()
    record(down.state === 'compact' && down.w <= 380 && down.hidden, `${label} scrolling down shrinks the pill to the logo and the button, and the links fold away`, `${down.state}, ${down.w} px, links hidden ${down.hidden}`)
    await page.mouse.wheel(0, -12)
    await page.waitForTimeout(400)
    const tiny = await read()
    await page.mouse.wheel(0, -90)
    await page.waitForTimeout(900)
    const up = await read()
    const y = await page.evaluate(() => scrollY)
    record(tiny.state === 'compact' && up.state === 'full' && up.w >= 560 && up.w <= 900 && up.shown && y > 300, `${label} a tiny scroll up keeps it compact; scrolling up mid-page expands it`, `tiny ${tiny.state}, then ${up.state} at y ${y}, ${up.w} px`)
    record(down.statsTop === a0.statsTop && up.statsTop === a0.statsTop && up.cls < 0.01, `${label} the pill's size change moves nothing on the page`, `section top ${a0.statsTop} / ${down.statsTop} / ${up.statsTop}, layout shift ${up.cls.toFixed(4)}`)

    // the links: smooth scroll to the section, heading clear of the header, scroll spy marks it
    const bad = []
    for (const id of ['stats', 'how', 'faq', 'enter']) {
      await page.evaluate(() => scrollTo(0, 0))
      await page.waitForTimeout(500)
      await page.locator(`.pill-nav a[data-spy="${id}"]`).click()
      await settleScroll(page)
      await page.waitForTimeout(300)
      const r = await page.evaluate((i) => { const s = document.getElementById(i); const h = s.querySelector('h2'); const hb = document.querySelector('.pill').getBoundingClientRect().bottom; return { top: Math.round(h.getBoundingClientRect().top), hb: Math.round(hb), vh: innerHeight, cur: [...document.querySelectorAll('.pill-nav a[aria-current="true"]')].map((a) => a.dataset.spy).join(',') } }, id)
      if (r.top < r.hb + 8 || r.top > r.vh * 0.6 || r.cur !== id) bad.push(`${id}: heading ${r.top}px (header ${r.hb}), spy "${r.cur}"`)
    }
    record(bad.length === 0, `${label} the four links scroll smoothly to their sections with the heading clear of the header, and the scroll spy marks the right one`, bad.length ? bad.join('; ') : '4 of 4')
    // scroll spy while scrolling by hand, and none in the hero
    await page.evaluate(() => scrollTo(0, 0))
    await page.waitForTimeout(500)
    const none = await page.evaluate(() => document.querySelectorAll('.pill-nav a[aria-current="true"]').length)
    const stats = await page.evaluate(() => Math.round(document.getElementById('stats').getBoundingClientRect().top + scrollY))
    await page.evaluate((y) => scrollTo(0, y + 250), stats)
    await page.waitForTimeout(600)
    const cur = await page.evaluate(() => [...document.querySelectorAll('.pill-nav a[aria-current="true"]')].map((a) => a.dataset.spy).join(','))
    record(none === 0 && cur === 'stats', `${label} scroll spy: nothing marked in the hero, "The numbers" marked inside that section`, `hero ${none}, numbers section "${cur}"`)
  } else {
    const m = await read()
    record(m.navDisplay === 'none' && m.menuBtn !== 'none' && m.w <= 430, `${label} phone: the compact pill with a menu button, the links are in the menu`, `${m.w} px wide, nav ${m.navDisplay}, menu button ${m.menuBtn}`)
    await page.evaluate(() => { document.body.focus(); scrollTo(0, 0) })
    let reached = false
    for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); if ((await page.evaluate(() => document.activeElement?.id)) === 'menu-btn') { reached = true; break } }
    await page.keyboard.press('Enter')
    await page.waitForTimeout(500)
    const open = await page.evaluate(() => ({ exp: document.getElementById('menu-btn').getAttribute('aria-expanded'), data: document.getElementById('menu').dataset.open, vis: getComputedStyle(document.querySelector('#menu a')).visibility, n: document.querySelectorAll('#menu a').length, ctl: document.getElementById('menu-btn').getAttribute('aria-controls') }))
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    const closed = await page.evaluate(() => ({ exp: document.getElementById('menu-btn').getAttribute('aria-expanded'), focus: document.activeElement?.id, vis: getComputedStyle(document.querySelector('#menu a')).visibility }))
    record(reached && open.exp === 'true' && open.data === 'true' && open.vis === 'visible' && open.n === 4 && open.ctl === 'menu' && closed.exp === 'false' && closed.focus === 'menu-btn' && closed.vis === 'hidden', `${label} phone menu by keyboard: Enter opens, Escape closes and returns focus, closed links are not focusable`, JSON.stringify({ reached, open, closed }))
    // choosing a link scrolls and closes the menu
    await page.keyboard.press('Enter')
    await page.waitForTimeout(400)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await settleScroll(page)
    const picked = await page.evaluate(() => ({ y: scrollY, open: document.getElementById('menu').dataset.open, hash: location.hash }))
    record(picked.y > 300 && picked.open === 'false' && /^#(stats|how|faq|enter)$/.test(picked.hash), `${label} phone menu: a link scrolls to its section and closes the menu`, JSON.stringify(picked))
  }
  await ctx.close()

  // reduced motion: the pill swaps state without animating
  if (!vp.mobile) {
    const rctx = await browser.newContext({ ...opts, reducedMotion: 'reduce' })
    const rp = await rctx.newPage()
    await rp.goto(base + spec.path, { waitUntil: 'networkidle' })
    await initDone(rp)
    await rp.mouse.move(640, 500)
    for (let i = 0; i < 12; i++) { await rp.mouse.wheel(0, 70); await rp.waitForTimeout(30) }
    await rp.waitForTimeout(150)
    const r = await rp.evaluate(() => { const p = document.querySelector('.pill'); return { state: document.getElementById('site-header').dataset.state, w: Math.round(p.getBoundingClientRect().width), dur: getComputedStyle(p).transitionDuration, anims: document.getAnimations().length } })
    record(r.state === 'compact' && r.w <= 420 && r.dur === '0s' && r.anims === 0, `${label} reduced motion: the pill swaps state at once, with no transition or animation`, JSON.stringify(r))
    await rctx.close()
  }
}

/** The back-to-top button. */
async function landingTop(browser, base, spec, vp) {
  const label = `${spec.path} @${vp.name}`
  const opts = { viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile }
  const ctx = await browser.newContext(opts)
  const page = await ctx.newPage()
  await page.goto(base + spec.path, { waitUntil: 'networkidle' })
  await initDone(page)
  const st = () => page.evaluate(() => { const b = document.getElementById('to-top'); const cs = getComputedStyle(b); const r = b.getBoundingClientRect(); return { show: b.dataset.show, vis: cs.visibility, op: Number(cs.opacity), label: b.getAttribute('aria-label'), right: Math.round(innerWidth - r.right), bottom: Math.round(innerHeight - r.bottom), w: Math.round(r.width) } })
  const s0 = await st()
  record(s0.show === 'false' && s0.vis === 'hidden' && s0.label === 'Back to top', `${label} back to top: hidden near the top, labelled "Back to top"`, JSON.stringify(s0))
  await page.evaluate(() => scrollTo(0, 1800))
  await page.waitForTimeout(900)
  const s1 = await st()
  record(s1.show === 'true' && s1.vis === 'visible' && s1.op > 0.99 && s1.right <= 40 && s1.bottom <= 40, `${label} back to top: fades in once past the hero, fixed at the bottom right`, JSON.stringify(s1))
  // it does not sit on the closing call to action
  await page.evaluate(() => document.querySelector('.enter').scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(700)
  const cover = await page.evaluate(() => { const a = document.getElementById('to-top').getBoundingClientRect(); const c = document.querySelector('.enter').getBoundingClientRect(); return !(a.right < c.left || a.left > c.right || a.bottom < c.top || a.top > c.bottom) })
  record(!cover, `${label} back to top does not cover the closing call to action`, cover ? 'overlaps' : 'clear')
  // hidden while the footer is in view, so it cannot cover the footer links
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await page.waitForTimeout(900)
  const s2 = await st()
  record(s2.show === 'false' && s2.vis === 'hidden', `${label} back to top is hidden while the footer is in view`, JSON.stringify(s2))
  // keyboard: focus, Enter, scrolls to the top and hands focus to the logo
  await page.evaluate(() => scrollTo(0, 1800))
  await page.waitForTimeout(900)
  await page.keyboard.press('Shift')
  await page.evaluate(() => document.getElementById('to-top').focus())
  const ring = await page.evaluate(() => getComputedStyle(document.getElementById('to-top')).boxShadow)
  await page.keyboard.press('Enter')
  await settleScroll(page, 6000)
  const s3 = await page.evaluate(() => ({ y: scrollY, focus: document.activeElement?.className ?? '' }))
  await page.waitForTimeout(900)
  const s4 = await st()
  record(s3.y === 0 && /brand/.test(s3.focus) && s4.show === 'false' && /56, 97, 251/.test(ring), `${label} back to top by keyboard: Enter scrolls smoothly to the top, focus moves to the logo, the button hides, and its focus ring is the blue halo`, `scrollY ${s3.y}, focus "${s3.focus}", then ${s4.show}`)
  await ctx.close()
  // reduced motion: instant
  const rctx = await browser.newContext({ ...opts, reducedMotion: 'reduce' })
  const rp = await rctx.newPage()
  await rp.goto(base + spec.path, { waitUntil: 'networkidle' })
  await initDone(rp)
  await rp.evaluate(() => scrollTo(0, 1800))
  await rp.waitForTimeout(400)
  await rp.locator('#to-top').click()
  await rp.waitForTimeout(150)
  const r = await rp.evaluate(() => ({ y: scrollY, anims: document.getAnimations().length }))
  record(r.y === 0 && r.anims === 0, `${label} reduced motion: back to top is instant and nothing animates`, JSON.stringify(r))
  await rctx.close()
}

/** The headline entrance: frame times for the first two seconds after first paint, at 1280 px with 4x CPU throttling. */
async function landingEntrance(browser, base, spec) {
  const label = `${spec.path} @1280 entrance`
  const attempts = []
  for (let n = 0; n < 3; n++) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const page = await ctx.newPage()
    const cdp = await ctx.newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
    await page.addInitScript(() => { window.__f = []; window.__cls = 0; window.__lt = []; try { new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__lt.push([e.startTime, e.duration]))).observe({ entryTypes: ['longtask'] }) } catch { /* not supported */ } try { new PerformanceObserver((l) => l.getEntries().forEach((e) => { if (!e.hadRecentInput) window.__cls += e.value })).observe({ type: 'layout-shift', buffered: true }) } catch { /* not supported */ } const tick = (t) => { window.__f.push(t); requestAnimationFrame(tick) }; requestAnimationFrame(tick) })
    await page.goto(base + spec.path, { waitUntil: 'load' })
    await page.waitForTimeout(3500)
    const m = await page.evaluate(() => {
      const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0
      const fr = window.__f.filter((t) => t >= fcp && t <= fcp + 2000)
      const d = fr.slice(1).map((t, i) => t - fr[i]).sort((a, b) => a - b)
      const lt = window.__lt.filter(([s]) => s >= fcp && s <= fcp + 2000).map(([, du]) => du)
      return { fcp: Math.round(fcp), frames: d.length, median: Number(d[Math.floor(d.length / 2)].toFixed(1)), p95: Number(d[Math.floor(d.length * 0.95)].toFixed(1)), max: Number(d[d.length - 1].toFixed(1)), over50: d.filter((x) => x > 50).length, longest: Math.round(Math.max(0, ...lt)), cls: Number(window.__cls.toFixed(4)), words: [...document.querySelectorAll('.display .w')].every((w) => getComputedStyle(w).opacity === '1') }
    })
    attempts.push(m)
    await ctx.close()
    if (m.max <= 100 && m.p95 <= 50 && m.median <= 20 && m.longest <= 120 && m.cls <= 0.02 && m.words) break
  }
  const best = attempts.at(-1)
  // A 67 to 100 ms frame occurs now and then in this throttled software-rendered browser even with no script at all (measured), so a hard
  // 50 ms limit per frame would fail on noise. The check is: median under 20 ms, 95th percentile under 50 ms, no frame over 100 ms, no long
  // task over 120 ms after first paint (the old build had tasks of 200 to 585 ms), no layout shift; best of up to three runs.
  const ok = best.max <= 100 && best.p95 <= 50 && best.median <= 20 && best.longest <= 120 && best.cls <= 0.02 && best.words
  record(ok, `${label}: first 2 s after first paint at 4x CPU throttle: median under 20 ms, p95 under 50 ms, no frame over 100 ms, no long task over 120 ms, no layout shift`, attempts.map((a, i) => `run ${i + 1}: median ${a.median}, p95 ${a.p95}, max ${a.max} ms, ${a.over50} frames over 50, longest task ${a.longest} ms, shift ${a.cls}, ${a.frames} frames`).join(' | '))
}


const CONTRAST_JS = `
  const parse = (s) => { const m = s.match(/rgba?\\(([^)]+)\\)/); const [r, g, b, a = 1] = m[1].split(',').map(Number); return { r, g, b, a } }
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
  const lum = ({ r, g, b }) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)
  return { parse, lin, lum, ratio }
`

/** The header pill: fitted to its content, inset evenly, concentric, nothing outside its box, the logo's beam inside the logo. */
async function headerFit(browser, base, path, vp) {
  const label = `${path} @${vp.name}`
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile })
  const page = await ctx.newPage()
  await page.goto(base + path, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(700)
  const measure = () => page.evaluate(() => {
    const r = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height } }
    const pill = document.querySelector('.pill')
    const P = r(pill)
    const cta = r(document.querySelector('.pill-cta'))
    const brand = r(document.querySelector('.brand'))
    const logo = r(document.querySelector('.brand .logo'))
    const wrap = document.querySelector('.pill-nav-wrap')
    const wrapShown = getComputedStyle(wrap).display !== 'none'
    const links = wrapShown ? [...document.querySelectorAll('.pill-nav a')].filter((a) => getComputedStyle(a).visibility === 'visible').map(r) : []
    const menu = getComputedStyle(document.getElementById('menu-btn')).display !== 'none' ? r(document.getElementById('menu-btn')) : null
    const px = (v) => parseFloat(v)
    const cs = getComputedStyle(pill)
    const cc = getComputedStyle(document.querySelector('.pill-cta'))
    // everything visible inside the pill stays inside its box
    const outside = []
    for (const e of pill.querySelectorAll('*')) {
      if (e.closest('svg') || e.closest('.pill-nav-wrap')) continue
      const b = e.getBoundingClientRect()
      if (b.width === 0 || b.height === 0) continue
      if (b.left < P.l - 0.5 || b.right > P.r + 0.5 || b.top < P.t - 0.5 || b.bottom > P.b + 0.5) outside.push(e.className || e.tagName)
    }
    for (const l of links) if (l.l < P.l - 0.5 || l.r > P.r + 0.5) outside.push('nav link')
    // the mark: its drawn bounds inside its viewBox
    const g = document.getElementById('wm').getBBox()
    const vb = document.querySelector('.brand .logo').viewBox.baseVal
    const mark = { insideX: g.x >= vb.x - 0.5 && g.x + g.width <= vb.x + vb.width + 0.5, insideY: -(g.y + g.height) >= vb.y - 0.5 && -g.y <= vb.y + vb.height + 0.5 }
    return {
      state: document.getElementById('site-header').dataset.state, W: Math.round(P.w), H: Math.round(P.h), pillRadius: px(cs.borderTopLeftRadius), ctaRadius: px(cc.borderTopLeftRadius), ctaH: Math.round(cta.h),
      insetR: Math.round((P.r - cta.r - 1) * 10) / 10, insetT: Math.round((cta.t - P.t - 1) * 10) / 10, insetB: Math.round((P.b - cta.b - 1) * 10) / 10,
      leftPad: Math.round(brand.l - P.l), gapBrandCta: Math.round(((menu ? menu.l : cta.l) - brand.r) * 10) / 10, firstGap: links[0] ? Math.round(links[0].l - brand.r) : null, lastGap: links.length ? Math.round(cta.l - links.at(-1).r) : null,
      logoMid: Math.round(((logo.t + logo.b) / 2 - (P.t + P.b) / 2) * 10) / 10, outside: [...new Set(outside)], mark, vw: innerWidth, pillRight: Math.round(P.r), pillLeft: Math.round(P.l), menuInside: menu ? menu.l >= P.l && menu.r <= P.r : true, nLinks: links.length,
    }
  })
  const concentric = (m) => m.pillRadius >= m.H / 2 - 0.5 && m.ctaRadius >= m.ctaH / 2 - 0.5 && Math.abs(m.insetR - m.insetT) <= 1 && Math.abs(m.insetT - m.insetB) <= 1 && m.ctaH <= m.H - 14
  const m0 = await measure()
  record(concentric(m0), `${label} header ${m0.state}: the button is a round pill inset evenly (right ${m0.insetR}, top ${m0.insetT}, bottom ${m0.insetB} px) and concentric with the pill`, `pill ${m0.W}x${m0.H}, radius ${m0.pillRadius}, button ${m0.ctaH} px tall, radius ${m0.ctaRadius}`)
  record(m0.outside.length === 0 && m0.menuInside && m0.mark.insideX && m0.mark.insideY && m0.pillLeft >= 0 && m0.pillRight <= m0.vw, `${label} header ${m0.state}: nothing overflows the pill or the screen, and the wordmark's beam stays inside the logo box`, `outside: ${m0.outside.join(',') || 'none'}; mark ${JSON.stringify(m0.mark)}; pill ${m0.pillLeft} to ${m0.pillRight} of ${m0.vw}`)
  record(Math.abs(m0.logoMid) <= 3, `${label} header ${m0.state}: the wordmark is centred with the button and the links`, `${m0.logoMid} px from the pill's centre line`)
  if (!vp.mobile) {
    record(m0.leftPad <= 20 && m0.firstGap !== null && m0.firstGap <= 36 && m0.lastGap <= 36 && m0.nLinks >= 3, `${label} header full: width fitted to its content, even modest gaps, no empty sides`, `${m0.W} px wide; left padding ${m0.leftPad}, logo to first link ${m0.firstGap}, last link to button ${m0.lastGap}`)
    await page.mouse.move(640, 500)
    for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, 70); await page.waitForTimeout(40) }
    await page.waitForTimeout(900)
    const m1 = await measure()
    record(m1.state === 'compact' && concentric(m1) && m1.outside.length === 0 && m1.gapBrandCta >= 8 && m1.gapBrandCta <= 30 && m1.W <= 330, `${label} header compact: no empty middle, the logo and the button one gap apart (${m1.gapBrandCta} px), concentric, nothing outside`, `${m1.W} px wide, button inset ${m1.insetR}/${m1.insetT}/${m1.insetB}`)
  } else {
    record(m0.gapBrandCta >= 8 && m0.gapBrandCta <= 30 && m0.W <= 366, `${label} header (phone): logo, menu button and button close together, fitted`, `${m0.W} px wide, logo to menu button ${m0.gapBrandCta} px`)
  }
  await ctx.close()
}


/** Every gradient a page could carry: computed styles (also ::before and ::after), svg paint servers, rules, and the built stylesheets. */
async function gradientsIn(page) {
  return page.evaluate(async () => {
    const bad = []
    for (const el of document.querySelectorAll('*')) {
      for (const ps of [null, '::before', '::after']) { const cs = getComputedStyle(el, ps); for (const prop of ['backgroundImage', 'borderImageSource', 'maskImage', 'webkitMaskImage', 'listStyleImage']) if (/gradient/i.test(cs[prop] || '')) bad.push(`${el.tagName}${ps ?? ''}.${prop}`) }
      if (/gradient$/i.test(el.localName)) bad.push(`svg ${el.localName}`)
    }
    for (const sh of document.styleSheets) { try { for (const r of sh.cssRules) if (/gradient\s*\(/i.test(r.cssText)) bad.push('rule') } catch { /* none */ } }
    for (const l of document.querySelectorAll('link[rel=stylesheet]')) { const t = await (await fetch(l.href)).text(); if (/gradient\s*\(/i.test(t)) bad.push('stylesheet text') }
    return bad
  })
}

/** The explorer at /app/: sections, chrome, dark only, fonts, colours, gradients, the phone table, reduced motion. */
async function appDetails(browser, base, origin, vp) {
  const label = `/app/ @${vp.name}`
  const opts = { viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile }
  const ctx = await browser.newContext(opts)
  const page = await ctx.newPage()
  const w = watch(page, origin)
  await page.goto(base + '/app/', { waitUntil: 'networkidle' })
  await page.waitForSelector('#unseen', { timeout: 30000 })
  await page.evaluate(() => document.fonts.ready)
  await scrollThrough(page)
  await page.waitForTimeout(800)
  const ids = ['rebuild', 'day', 'budget', 'conformance', 'verify', 'replica', 'needs', 'unseen']
  const info = await page.evaluate((ids) => ({
    order: [...document.querySelectorAll('.page main > section[id]')].map((e) => e.id),
    brand: document.querySelector('.brand')?.getAttribute('href'),
    links: [...document.querySelectorAll('.pill-nav a')].map((a) => a.getAttribute('href').slice(1)),
    menuLinks: [...document.querySelectorAll('#menu a')].map((a) => a.getAttribute('href').slice(1)),
    theme: !!document.querySelector('[aria-label="Change colour theme"]') || !!document.querySelector('[data-theme]'),
    scheme: getComputedStyle(document.documentElement).colorScheme,
    bg: getComputedStyle(document.body).backgroundColor,
    slab: getComputedStyle(document.querySelector('.site-footer')).backgroundColor,
    toTop: !!document.getElementById('to-top'),
    fonts: [...document.fonts].map((f) => f.family.replace(/"/g, '')).filter((v, i, a) => a.indexOf(v) === i),
    archivo: document.fonts.check('600 16px "Archivo"'),
    reveal: document.querySelectorAll('.page main > section.reveal.in').length,
    inner: innerWidth, sw: document.documentElement.scrollWidth,
  }), ids)
  record(JSON.stringify(info.order) === JSON.stringify(ids) && JSON.stringify(info.menuLinks) === JSON.stringify(['app/', 'research/', 'docs/']) && (vp.mobile || JSON.stringify(info.links) === JSON.stringify(['app/', 'research/', 'docs/'])), `${label} the eight sections keep their ids and order, and the header links to App, Research and Docs`, `sections ${info.order.join(',')}; header links ${info.menuLinks.length}`)
  record(info.brand === '/' && info.toTop && info.slab === 'rgb(56, 97, 251)', `${label} the shared chrome: the logo links home, the blue footer, the back-to-top button`, `brand ${info.brand}, slab ${info.slab}`)
  record(!info.theme && /dark/.test(info.scheme) && info.bg === 'rgb(7, 10, 18)', `${label} dark only: no theme toggle, midnight background`, `scheme ${info.scheme}, background ${info.bg}`)
  record(info.archivo && !info.fonts.some((f) => /inter/i.test(f)) && !w.bytes.some((b) => /inter-.*woff2/.test(b.url)), `${label} Archivo (shared with the landing) is the only family; Inter is gone`, `families ${info.fonts.join(', ')}`)
  record(info.inner <= vp.width + 1 && info.sw - info.inner <= 0, `${label} no sideways scroll (the layout viewport did not widen to fit anything)`, `innerWidth ${info.inner}, scrollWidth ${info.sw}`)
  record(info.reveal === 8, `${label} every section has eased in once scrolled to`, `${info.reveal} of 8`)

  // no gradients
  const grad = await gradientsIn(page)
  record(grad.length === 0, `${label} no gradient anywhere in the explorer`, grad.length ? grad.slice(0, 4).join(', ') : 'none in computed styles, rules, svg or the built stylesheet')

  // data colours: contrast on the background, and distinct from each other and from CMC blue, green and red
  const col = await page.evaluate((CJS) => {
    const { parse, lin, ratio } = new Function(CJS)()
    const cs = getComputedStyle(document.documentElement)
    const get = (n) => { const d = document.createElement('i'); d.style.color = `var(${n})`; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return parse(c) }
    const bg = parse(getComputedStyle(document.body).backgroundColor)
    const names = { published: '--c-published', rebuilt: '--c-rebuilt', price: '--c-price', supply: '--c-supply', residual: '--c-residual', green: '--green', red: '--red', 'blue tint': '--blue-tint', 'text 2': '--text-2', muted: '--muted' }
    const out = {}
    for (const [k, v] of Object.entries(names)) out[k] = { rgb: get(v), c: Number(ratio(get(v), bg).toFixed(2)) }
    // OKLab distance between every pair of the series and semantic colours
    const oklab = ({ r, g, b }) => { const [R, G, B] = [r, g, b].map(lin); const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B), m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B), s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B); return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s] }
    const set = ['published', 'rebuilt', 'price', 'supply', 'residual', 'green', 'red']
    let min = 999, pair = ''
    for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) { const a = oklab(out[set[i]].rgb), b = oklab(out[set[j]].rgb); const d = 100 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); if (d < min) { min = d; pair = `${set[i]}/${set[j]}` } }
    return { out, min: Number(min.toFixed(1)), pair }
  }, CONTRAST_JS)
  const textKeys = ['rebuilt', 'price', 'supply', 'residual', 'green', 'red', 'blue tint', 'text 2', 'muted']
  const lowText = textKeys.filter((k) => col.out[k].c < 4.5)
  record(lowText.length === 0 && col.out.published.c >= 3 && col.min >= 10, `${label} data colours: text colours 4.5:1 or better, CMC blue 3:1 for lines, every pair at least 10 apart (closest ${col.pair} at ${col.min})`, Object.entries(col.out).map(([k, v]) => `${k} ${v.c}`).join(', ') + (lowText.length ? `; low: ${lowText.join(',')}` : ''))
  const strokes = await page.evaluate((CJS) => {
    const { parse, lin, ratio } = new Function(CJS)()
    const bg = parse(getComputedStyle(document.body).backgroundColor)
    const low = []
    let n = 0
    for (const e of document.querySelectorAll('.page svg path, .page svg line, .page svg polyline, .page svg circle')) {
      const cs = getComputedStyle(e)
      if (!cs.stroke || cs.stroke === 'none' || /^url/.test(cs.stroke)) continue
      const c = parse(cs.stroke)
      if (c.a < 0.9 || parseFloat(cs.strokeWidth) < 1.2 || parseFloat(cs.strokeOpacity) < 0.9) continue // hairlines, grid and axes
      n++
      const r = ratio(c, bg)
      if (r < 1.05) continue // a knockout outline in the background colour, not a mark
      if (r < 3) low.push(`${e.getAttribute('class') ?? e.tagName} ${r.toFixed(2)}`)
    }
    return { n, low: [...new Set(low)] }
  }, CONTRAST_JS)
  record(strokes.low.length === 0, `${label} every chart line and mark that is not a hairline reaches 3:1 on the background`, `${strokes.n} lines and marks checked${strokes.low.length ? '; low: ' + strokes.low.join(', ') : ''}`)

  // the day table keeps every column on a phone, with a visible hint
  await page.evaluate(() => document.querySelector('.day-table-wrap')?.scrollIntoView())
  const tbl = await page.evaluate(() => { const t = document.querySelector('#day .day-table:not(.period-table)'); if (!t) return null; const ths = [...t.querySelectorAll('thead th')]; const hint = document.querySelector('#day .scroll-hint'); const wrap = t.closest('.day-table-wrap'); return { cols: ths.length, hidden: ths.filter((x) => getComputedStyle(x).display === 'none').length, hint: hint ? getComputedStyle(hint).display !== 'none' : false, scrolls: wrap.scrollWidth > wrap.clientWidth + 1, sortable: ths.filter((x) => x.querySelector('button')).length } })
  record(!!tbl && tbl.hidden === 0 && tbl.cols >= 6 && (vp.mobile ? tbl.hint || !tbl.scrolls : !tbl.hint), `${label} the day table: all ${tbl?.cols} columns present (${tbl?.sortable} sortable), none hidden, ${vp.mobile ? 'a visible hint where it scrolls sideways' : 'no hint needed'}`, JSON.stringify(tbl))

  record(w.errors.length === 0, `${label} console and page errors`, w.errors.length ? w.errors.slice(0, 2).join(' || ') : 'none')
  record(w.offsite.length === 0, `${label} requests to another origin`, w.offsite.length ? w.offsite.slice(0, 3).join(' || ') : 'none')
  await ctx.close()

  // reduced motion: sections are shown at once and nothing animates, on load, on scroll and on hover
  const rctx = await browser.newContext({ ...opts, reducedMotion: 'reduce' })
  const rp = await rctx.newPage()
  await rp.goto(base + '/app/', { waitUntil: 'networkidle' })
  await rp.waitForSelector('#unseen', { timeout: 30000 })
  await rp.waitForTimeout(600)
  await scrollThrough(rp)
  if (!vp.mobile) { await rp.locator('.index-switch button').first().hover(); await rp.locator('.pill-cta').hover() }
  await rp.waitForTimeout(400)
  const r = await rp.evaluate(() => ({ anims: document.getAnimations().length, hidden: [...document.querySelectorAll('.page main > section')].filter((e) => getComputedStyle(e).opacity !== '1').length, inner: innerWidth }))
  record(r.anims === 0 && r.hidden === 0 && r.inner <= vp.width + 1, `${label} reduced motion: nothing animates, every section is shown`, JSON.stringify(r))
  await rctx.close()
}

/** The header and the footer link to /research/ on every page. */
async function researchLinks(browser, base, path, vp) {
  const label = `${path} @${vp.name}`
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile })
  const page = await ctx.newPage()
  await page.goto(base + path, { waitUntil: 'domcontentloaded' })
  const r = await page.evaluate(() => ({
    header: [...document.querySelectorAll('.pill-nav a, #menu a')].filter((a) => a.getAttribute('href') === '/research/').length,
    footer: [...document.querySelectorAll('.foot-cols a')].filter((a) => a.getAttribute('href') === '/research/').length,
    text: [...document.querySelectorAll('.pill-nav a')].filter((a) => a.getAttribute('href') === '/research/').map((a) => a.textContent)[0] ?? null,
  }))
  record(r.header === 2 && r.footer === 1 && r.text === 'Research', `${label} the header (pill and menu) and the footer link to /research/`, JSON.stringify(r))
  await ctx.close()
}

/** The Research page: loads clean and offline-safe, the stack of six slabs, the sections, the references. */
async function researchPage(browser, base, origin, spec, vp) {
  const label = `${spec.path} @${vp.name}`
  const opts = { viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile }
  const ctx = await browser.newContext(opts)
  const page = await ctx.newPage()
  const w = watch(page, origin)
  await page.goto(base + spec.path, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  await scrollThrough(page)
  await page.waitForTimeout(500)
  const ids = ['rules', 'supply', 'residual', 'replica', 'checks', 'unseen']
  const info = await page.evaluate((ids) => {
    const sw = document.documentElement.scrollWidth
    const over = []
    for (const e of document.querySelectorAll('body *')) {
      if (e.closest('svg') || e.closest('.site-header') || e.closest('.site-footer') || getComputedStyle(e).position === 'fixed') continue
      const b = e.getBoundingClientRect()
      if (b.width > 0 && b.right > innerWidth + 1) over.push(`${e.tagName}.${String(e.className).slice(0, 24)}`)
    }
    const body = document.body.textContent
    return {
      marker: document.querySelector('meta[name="heft-page"]')?.content,
      order: [...document.querySelectorAll('main > section.topic')].map((s) => s.id),
      h2: [...document.querySelectorAll('main > section.topic h2')].length,
      sw, inner: innerWidth, over: [...new Set(over)].slice(0, 4),
      figs: [...document.querySelectorAll('.topic .figs')].map((f) => f.querySelectorAll('.fig').length),
      cols: [...document.querySelectorAll('.topic')].map((t) => [...t.querySelectorAll('.tcol h3')].map((h) => h.textContent).join('|')),
      links: [...document.querySelectorAll('.topic .topic-links a')].map((a) => a.getAttribute('href')),
      refs: ['International Organization of Securities Commissions (IOSCO)', '“Principles for Financial Benchmarks: Final Report”, July 2013', 'Nosek, Ebersole, DeHaven and Mellor', '“The preregistration revolution”, Proceedings of the National Academy of Sciences, 2018', 'Monya Baker', '“1,500 scientists lift the lid on reproducibility”, Nature, 2016'].map((t) => body.replace(/\s+/g, ' ').includes(t)),
      hrefs: [...document.querySelectorAll('.ref a')].length,
      slabs: [...document.querySelectorAll('a.slab')].map((a) => ({ href: a.getAttribute('href'), name: a.getAttribute('aria-label') })),
      stackShown: getComputedStyle(document.querySelector('.stack')).display !== 'none',
      listShown: getComputedStyle(document.querySelector('.stack-list')).display !== 'none',
      listLinks: [...document.querySelectorAll('.stack-list a')].map((a) => a.getAttribute('href')),
    }
  }, ids)
  record(info.marker === spec.marker && JSON.stringify(info.order) === JSON.stringify(ids) && info.h2 === 6, `${label} loads: six topic sections in order (${info.order.join(', ')})`, `marker ${info.marker}`)
  record(info.figs.every((n) => n === 4) && info.cols.every((c) => c === 'What Heft shows|Why it matters|What it is worth'), `${label} each topic says what Heft shows, why it matters and what it is worth, with four figures`, `figures per topic ${info.figs.join(',')}`)
  const wantLinks = { rules: ['conformance', 'boundaries'], supply: ['rebuild', 'day'], residual: ['budget'], replica: ['replica', 'needs'], checks: ['verify', 'day'], unseen: ['unseen'] }
  const flat = ids.flatMap((i) => wantLinks[i].map((x) => `/app/#${x}`))
  record(JSON.stringify(info.links) === JSON.stringify(flat), `${label} each topic links into the matching explorer sections`, info.links.join(' '))
  record(info.refs.every(Boolean) && info.hrefs === 0, `${label} the three outside works are cited by exact title and year, with no links`, JSON.stringify(info.refs))
  record(info.sw <= info.inner && info.over.length === 0, `${label} no sideways scroll and nothing wider than the screen`, `scrollWidth ${info.sw} of ${info.inner}; ${info.over.join(', ') || 'none'}`)
  record(w.dataRequests.length === 0, `${label} no /data/ request on load (its figures are bundled into the page at build time)`, w.dataRequests.length ? w.dataRequests.join(', ') : 'none')
  record(w.errors.length === 0, `${label} console and page errors`, w.errors.length ? w.errors.slice(0, 2).join(' || ') : 'none')
  record(w.offsite.length === 0, `${label} requests to another origin`, w.offsite.length ? w.offsite.slice(0, 3).join(' || ') : 'none')
  const grad = await gradientsIn(page)
  record(grad.length === 0, `${label} no gradient anywhere on the page`, grad.length ? grad.slice(0, 4).join(', ') : 'none')

  if (!vp.mobile) {
    record(info.stackShown && !info.listShown && info.slabs.length === 6 && info.slabs.every((s, i) => s.href === `#${ids[i]}` && /^0\d /.test(s.name)), `${label} the stack: six slabs, each a link with an accessible name (number, topic, figure)`, info.slabs.map((s) => s.name?.slice(0, 40)).join(' | '))
    // keyboard: all six slabs are reachable with Tab, in order; a focused slab lights up and lifts; Enter scrolls to its section
    await page.evaluate(() => scrollTo(0, 0))
    await page.waitForTimeout(300)
    const seen = []
    for (let i = 0; i < 30 && seen.length < 6; i++) {
      await page.keyboard.press('Tab')
      const h = await page.evaluate(() => (document.activeElement?.classList.contains('slab') ? document.activeElement.getAttribute('href') : null))
      if (h && !seen.includes(h)) seen.push(h)
    }
    record(JSON.stringify(seen) === JSON.stringify(ids.map((i) => `#${i}`)), `${label} the six slabs are reachable by keyboard, in order`, seen.join(' '))
    await page.locator('a.slab').nth(2).focus()
    await page.waitForTimeout(800)
    const lit = await page.evaluate(() => {
      const a = document.querySelectorAll('a.slab')[2]
      const top = getComputedStyle(a.querySelector('.f-top'))
      const edge = getComputedStyle(a.querySelector('.f-left'))
      const g = getComputedStyle(a.querySelector('.slab-g')).transform
      const other = getComputedStyle(document.querySelectorAll('a.slab')[4].querySelector('.slab-g')).transform
      return { fill: top.fill, stroke: edge.stroke, lift: g, otherLift: other, focused: document.activeElement === a }
    })
    const liftY = lit.lift === 'none' ? 0 : Number(lit.lift.match(/matrix\(([^)]+)\)/)?.[1].split(',')[5])
    record(lit.focused && /rgba?\(56, 97, 251/.test(lit.fill) && /rgb\(140, 168, 251\)|rgb\(56, 97, 251\)/.test(lit.stroke) && liftY < -4 && (lit.otherLift === 'none' || lit.otherLift.endsWith(', 0)')), `${label} a focused slab lights up (flat blue tint, blue edge) and lifts; the others stay`, JSON.stringify(lit))
    await page.keyboard.press('Enter')
    const y = await settleScroll(page)
    await page.waitForTimeout(300)
    const t = await page.evaluate(() => ({ top: Math.round(document.getElementById('residual').getBoundingClientRect().top), hash: location.hash }))
    record(t.top >= 40 && t.top <= 220 && t.hash === '#residual', `${label} Enter on a slab scrolls smoothly to its section, clear of the header`, `section top ${t.top}px, hash ${t.hash}, scrollY ${y}`)
    // hover lights it as well
    await page.evaluate(() => scrollTo(0, 0))
    await page.waitForTimeout(500)
    await page.locator('a.slab .f-left').nth(1).hover()
    await page.waitForTimeout(800)
    const hv = await page.evaluate(() => getComputedStyle(document.querySelectorAll('a.slab')[1].querySelector('.f-top')).fill)
    record(/rgba?\(56, 97, 251/.test(hv), `${label} hovering a slab lights it`, hv)
  } else {
    record(!info.stackShown && info.listShown && JSON.stringify(info.listLinks) === JSON.stringify(ids.map((i) => `#${i}`)), `${label} on a phone the stack becomes a clean numbered list of six links`, info.listLinks.join(' '))
    await page.evaluate(() => scrollTo(0, 0))
    await page.locator('.stack-list a').nth(3).click()
    await settleScroll(page)
    await page.waitForTimeout(300)
    const t = await page.evaluate(() => Math.round(document.getElementById('replica').getBoundingClientRect().top))
    record(t >= 40 && t <= 220, `${label} a numbered-list item scrolls to its section`, `section top ${t}px`)
  }
  await ctx.close()

  // reduced motion: nothing lifts, nothing animates, everything shown
  const rctx = await browser.newContext({ ...opts, reducedMotion: 'reduce' })
  const rp = await rctx.newPage()
  await rp.goto(base + spec.path, { waitUntil: 'networkidle' })
  await rp.waitForTimeout(500)
  if (!vp.mobile) { await rp.locator('a.slab').nth(2).focus(); await rp.waitForTimeout(400) }
  await scrollThrough(rp)
  const rr = await rp.evaluate(() => ({ anims: document.getAnimations().length, hidden: [...document.querySelectorAll('[data-reveal]')].filter((e) => getComputedStyle(e).opacity !== '1').length, lift: document.querySelector('.slab-g') ? getComputedStyle(document.querySelectorAll('.slab-g')[2]).transform : 'none', inner: innerWidth, sw: document.documentElement.scrollWidth }))
  record(rr.anims === 0 && rr.hidden === 0 && (rr.lift === 'none' || rr.lift.endsWith(', 0)')) && rr.sw <= rr.inner, `${label} reduced motion: no lift, nothing animates, everything shown`, JSON.stringify(rr))
  await rctx.close()
}

/** The app's section index and chapters: the right section marked, links that scroll, folded blocks that open, deep links into them. */
async function appChapters(browser, base, origin, vp) {
  const label = `/app/ @${vp.name}`
  const opts = { viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile }
  const ctx = await browser.newContext(opts)
  const page = await ctx.newPage()
  const w = watch(page, origin)
  await page.goto(base + '/app/', { waitUntil: 'networkidle' })
  await page.waitForSelector('#unseen', { timeout: 30000 })
  await page.evaluate(() => document.fonts.ready)
  await scrollThrough(page)
  const ids = ['rebuild', 'day', 'budget', 'conformance', 'verify', 'replica', 'needs', 'unseen']
  const wide = vp.width >= 1100
  const open = async () => { if (!wide) { if ((await page.getAttribute('.chapters-strip', 'aria-expanded')) !== 'true') await page.locator('.chapters-strip').click(); await page.waitForTimeout(350) } }
  const base0 = await page.evaluate(() => ({
    links: [...document.querySelectorAll('.chapters-list a')].map((a) => a.getAttribute('href').slice(1) + ':' + a.querySelector('.ch-no').textContent + ':' + a.querySelector('.ch-name').textContent),
    stripShown: getComputedStyle(document.querySelector('.chapters-strip')).display !== 'none',
    listShown: getComputedStyle(document.querySelector('.chapters-list')).display !== 'none',
    sw: document.documentElement.scrollWidth, inner: innerWidth,
  }))
  const want = ['rebuild:01:Rebuild', 'day:02:Day', 'budget:03:Accuracy', 'conformance:04:Rules', 'verify:05:Verify', 'replica:06:Replica', 'needs:07:Inputs', 'unseen:08:New data']
  record(JSON.stringify(base0.links) === JSON.stringify(want) && (wide ? base0.listShown && !base0.stripShown : base0.stripShown && !base0.listShown) && base0.sw <= base0.inner, `${label} the section index: eight numbered entries in order, ${wide ? 'a sticky list at the left' : 'a compact strip that opens the list'}`, `${base0.links.length} entries; strip ${base0.stripShown}, list ${base0.listShown}`)

  // every entry scrolls to its section (heading clear of the header and the strip), marks it, and shows progress
  const bad = []
  for (const id of ids) {
    await page.evaluate(() => scrollTo(0, 0))
    await page.waitForTimeout(250)
    await open()
    await page.locator(`.chapters-list a[href="#${id}"]`).click()
    await settleScroll(page)
    await page.waitForTimeout(450)
    const r = await page.evaluate((i) => ({ top: Math.round(document.getElementById(i).getBoundingClientRect().top), cur: [...document.querySelectorAll('.chapters-list a[aria-current="true"]')].map((a) => a.dataset.chapter).join(','), hash: location.hash, nowName: document.querySelector('[data-cur-name]').textContent, expanded: document.querySelector('.chapters-strip').getAttribute('aria-expanded'), open: document.querySelector('.chapters').dataset.open }), id)
    const min = wide ? 40 : 100
    if (r.top < min || r.top > 260 || r.cur !== id || r.hash !== `#${id}` || (!wide && r.open !== 'false')) bad.push(`${id}: top ${r.top}, marked "${r.cur}", hash ${r.hash}, list open ${r.open}`)
  }
  record(bad.length === 0, `${label} each index entry scrolls to its section clear of the header, marks it (aria-current), and ${wide ? '' : 'closes the list; '}the address follows`, bad.length ? bad.join('; ') : '8 of 8')

  // progress: deeper in the chapter, the progress value grows; the index follows the visitor
  await page.evaluate(() => { const s = document.getElementById('conformance'); scrollTo(0, s.getBoundingClientRect().top + scrollY + 200) })
  await page.waitForTimeout(600)
  const p1 = await page.evaluate(() => ({ p: parseFloat(document.querySelector('.chapters-list a[data-chapter="conformance"]').style.getPropertyValue('--p')), cur: document.querySelector('.chapters-list a[aria-current="true"]')?.dataset.chapter, top: Math.round(document.querySelector('.chapters').getBoundingClientRect().top), vis: document.querySelector('.chapters-strip').getBoundingClientRect().top }))
  await page.evaluate(() => scrollBy(0, 700))
  await page.waitForTimeout(600)
  const p2 = await page.evaluate(() => ({ p: parseFloat(document.querySelector('.chapters-list a[data-chapter="conformance"]').style.getPropertyValue('--p')), cur: document.querySelector('.chapters-list a[aria-current="true"]')?.dataset.chapter, top: Math.round(document.querySelector('.chapters').getBoundingClientRect().top) }))
  record(p1.cur === 'conformance' && p2.cur === 'conformance' && p2.p > p1.p && p1.p >= 0 && p2.p <= 1 && p1.top >= 0 && p1.top < 200 && p2.top >= 0 && p2.top < 200, `${label} the index stays in view as the visitor scrolls and its progress grows through a chapter`, `progress ${p1.p} then ${p2.p}; index at ${p1.top}px then ${p2.top}px`)

  if (!wide) {
    // keyboard: closed list is out of the tab order; opening focuses nothing by force; Escape closes and returns focus to the strip
    const closed = await page.evaluate(() => { document.querySelector('.chapters-strip').setAttribute('aria-expanded', 'false'); return [...document.querySelectorAll('.chapters-list a')].every((a) => a.offsetParent === null || getComputedStyle(a).display === 'none' || getComputedStyle(a.closest('.chapters-list')).display === 'none') })
    await page.locator('.chapters-strip').focus()
    await page.keyboard.press('Enter')
    await page.waitForTimeout(350)
    const o = await page.evaluate(() => ({ expanded: document.querySelector('.chapters-strip').getAttribute('aria-expanded'), shown: getComputedStyle(document.querySelector('.chapters-list')).display !== 'none' }))
    await page.keyboard.press('Tab')
    const inList = await page.evaluate(() => !!document.activeElement?.closest('.chapters-list'))
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    const c = await page.evaluate(() => ({ expanded: document.querySelector('.chapters-strip').getAttribute('aria-expanded'), focus: document.activeElement?.className }))
    record(o.expanded === 'true' && o.shown && inList && c.expanded === 'false' && /chapters-strip/.test(c.focus), `${label} the strip works by keyboard: Enter opens the list, Tab enters it, Escape closes it and returns focus`, JSON.stringify({ closed, o, inList, c }))
  }

  // folded blocks: closed at first, they open and close smoothly; nothing inside is lost
  const more = await page.evaluate(() => [...document.querySelectorAll('.more')].map((m) => ({ sec: m.closest('section').id, expanded: m.querySelector('.more-btn').getAttribute('aria-expanded'), h: Math.round(m.querySelector('.more-body').getBoundingClientRect().height), vis: getComputedStyle(m.querySelector('.more-inner')).visibility })))
  record(more.length === 5 && more.every((m) => m.expanded === 'false' && m.h === 0 && m.vis === 'hidden') && JSON.stringify(more.map((m) => m.sec)) === JSON.stringify(['budget', 'conformance', 'replica', 'needs', 'unseen']), `${label} five folded "Show more" blocks (${more.map((m) => m.sec).join(', ')}), closed at first`, JSON.stringify(more.map((m) => m.h)))
  const bad2 = []
  for (const sec of ['budget', 'conformance', 'replica', 'needs', 'unseen']) {
    await page.evaluate((s) => document.querySelector(`#${s} .more-btn`).scrollIntoView({ block: 'center' }), sec)
    await page.waitForTimeout(200)
    await page.locator(`#${sec} .more-btn`).click()
    await page.waitForTimeout(900)
    const a = await page.evaluate((s) => { const m = document.querySelector(`#${s} .more`); return { expanded: m.querySelector('.more-btn').getAttribute('aria-expanded'), h: Math.round(m.querySelector('.more-body').getBoundingClientRect().height), vis: getComputedStyle(m.querySelector('.more-inner')).visibility, text: m.querySelector('.more-btn').textContent, sw: document.documentElement.scrollWidth <= innerWidth } }, sec)
    await page.locator(`#${sec} .more-btn`).click()
    await page.waitForTimeout(900)
    const b = await page.evaluate((s) => { const m = document.querySelector(`#${s} .more`); return { expanded: m.querySelector('.more-btn').getAttribute('aria-expanded'), h: Math.round(m.querySelector('.more-body').getBoundingClientRect().height) } }, sec)
    if (a.expanded !== 'true' || a.h < 100 || a.vis !== 'visible' || a.text !== 'Show less' || !a.sw || b.expanded !== 'false' || b.h !== 0) bad2.push(`${sec}: ${JSON.stringify({ a, b })}`)
  }
  record(bad2.length === 0, `${label} each "Show more" opens (height grows, content visible) and closes again, with no sideways scroll`, bad2.length ? bad2.join('; ') : '5 of 5')

  // deep links into folded blocks: opened first, then landed on; also by a link and a typed address
  const ctx2 = await browser.newContext(opts)
  const bad3 = []
  for (const id of ['pairing', 'boundaries', 'rounding-pooled']) {
    const p2 = await ctx2.newPage()
    await p2.goto(`${base}/app/#${id}`, { waitUntil: 'networkidle' })
    await p2.waitForSelector('#unseen', { timeout: 30000 })
    await p2.waitForSelector(`#${id}`, { state: 'attached', timeout: 30000 })
    await p2.waitForTimeout(1800)
    await settleScroll(p2)
    const r = await p2.evaluate((i) => { const e = document.getElementById(i); const m = e.closest('.more'); const b = e.getBoundingClientRect(); return { top: Math.round(b.top), inView: b.top >= 0 && b.top < innerHeight, open: m?.dataset.open, vis: getComputedStyle(e).visibility } }, id)
    if (!r.inView || r.open !== 'true' || r.vis !== 'visible') bad3.push(`${id}: ${JSON.stringify(r)}`)
    await p2.close()
  }
  const p3 = await ctx2.newPage()
  await p3.goto(`${base}/app/`, { waitUntil: 'networkidle' })
  await p3.waitForSelector('#unseen', { timeout: 30000 })
  await scrollThrough(p3)
  await p3.evaluate(() => { location.hash = '#pairing' })
  await settleScroll(p3)
  await p3.waitForTimeout(500)
  const hc = await p3.evaluate(() => ({ open: document.getElementById('pairing').closest('.more').dataset.open, top: Math.round(document.getElementById('pairing').getBoundingClientRect().top) }))
  if (hc.open !== 'true') bad3.push(`typed #pairing: ${JSON.stringify(hc)}`)
  // a link (the one in the opening note of section 06 points at section 03; use an anchor placed in the page to a folded id)
  await p3.evaluate(() => { document.querySelector('#unseen .more-btn')?.click(); const a = document.createElement('a'); a.id = 'probe'; a.href = '#rounding-pooled'; a.textContent = 'probe'; document.querySelector('.footnote').append(a) })
  await p3.evaluate(() => document.querySelector('#budget .more[data-open="true"] .more-btn')?.click())
  await p3.waitForTimeout(800)
  await p3.locator('#probe').click()
  await settleScroll(p3)
  await p3.waitForTimeout(500)
  const lk = await p3.evaluate(() => { const e = document.getElementById('rounding-pooled'); return { open: e.closest('.more').dataset.open, top: Math.round(e.getBoundingClientRect().top) } })
  if (lk.open !== 'true' || lk.top < 0 || lk.top > 700) bad3.push(`link to #rounding-pooled: ${JSON.stringify(lk)}`)
  await ctx2.close()
  record(bad3.length === 0, `${label} deep links, typed addresses and links that point inside a folded block open it first and land on the target`, bad3.length ? bad3.join('; ') : '#pairing, #boundaries, #rounding-pooled by address; #pairing typed; #rounding-pooled by a link')
  record(w.errors.length === 0 && w.offsite.length === 0, `${label} chapters and folded blocks: no console errors, no off-site requests`, w.errors.slice(0, 2).join(' || ') || 'none')
  await ctx.close()

  // reduced motion: the index follows, blocks open at once, nothing animates
  const rctx = await browser.newContext({ ...opts, reducedMotion: 'reduce' })
  const rp = await rctx.newPage()
  await rp.goto(base + '/app/', { waitUntil: 'networkidle' })
  await rp.waitForSelector('#unseen', { timeout: 30000 })
  await scrollThrough(rp)
  await rp.evaluate(() => document.querySelector('#budget .more-btn').scrollIntoView({ block: 'center' }))
  await rp.locator('#budget .more-btn').click()
  await rp.waitForTimeout(150)
  const rr = await rp.evaluate(() => ({ anims: document.getAnimations().length, h: Math.round(document.querySelector('#budget .more-body').getBoundingClientRect().height), hidden: [...document.querySelectorAll('.page main > section')].filter((e) => getComputedStyle(e.firstElementChild).opacity !== '1').length }))
  record(rr.anims === 0 && rr.h > 100 && rr.hidden === 0, `${label} reduced motion: the index and "Show more" change at once, nothing animates, every chapter is shown`, JSON.stringify(rr))
  await rctx.close()
}

/** The Docs section: every page, the sidebar, previous and next, the search, "On this page", Copy Markdown, the phone menu, the visuals. */
async function docsChecks(browser, base, origin, vp) {
  const label = `/docs/ @${vp.name}`
  const opts = { viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile, permissions: ['clipboard-read', 'clipboard-write'] }
  const ctx = await browser.newContext(opts)
  const page = await ctx.newPage()
  const w = watch(page, origin)
  const urls = DOCS_PAGES.map((p) => urlOf(p))
  const bad = { load: [], cur: [], links: [], pn: [], over: [], vis: [], grad: [] }
  const VIS = { '': ['.stats .stat:nth-child(4)', '.splitbar .seg.supply'], tour: ['.sections li:nth-child(8)'], chart: ['svg.chart polyline', '.splitbar'], rules: ['.bar .seg.pass'], replica: ['.hbars .hb', '.squares .sq:nth-child(34)'], browser: ['.checks li:nth-child(12)'], unseen: ['.bar .seg.pend'], architecture: ['.pipeline li:nth-child(6)'], export: ['table.ftable'], verify: ['.checks li:nth-child(12)', 'table'] }
  for (const [i, p] of DOCS_PAGES.entries()) {
    const res = await page.goto(base + urls[i], { waitUntil: 'networkidle' })
    await page.evaluate(() => document.fonts.ready)
    const r = await page.evaluate(() => {
      const over = []
      for (const e of document.querySelectorAll('body *')) {
        if (e.closest('svg') || e.closest('.site-header') || e.closest('.site-footer') || e.closest('.table-wrap') || e.closest('pre') || getComputedStyle(e).position === 'fixed') continue
        const b = e.getBoundingClientRect()
        if (b.width > 0 && b.right > innerWidth + 1) over.push(`${e.tagName}.${String(e.className).slice(0, 20)}`)
      }
      const cur = [...document.querySelectorAll('.d-nav a[aria-current="page"]')]
      return {
        marker: document.querySelector('meta[name="heft-page"]')?.content, h1: document.querySelectorAll('h1').length, title: document.querySelector('h1')?.textContent,
        sw: document.documentElement.scrollWidth, inner: innerWidth, over: [...new Set(over)].slice(0, 3),
        cur: cur.map((a) => a.getAttribute('href')), side: [...document.querySelectorAll('.d-nav a')].map((a) => a.getAttribute('href')),
        groups: [...document.querySelectorAll('.d-nav .micro')].map((e) => e.textContent),
        prev: document.querySelector('a[rel="prev"]')?.getAttribute('href') ?? null, next: document.querySelector('a[rel="next"]')?.getAttribute('href') ?? null,
        toc: document.querySelectorAll('.d-toc a').length, copy: !!document.getElementById('d-copy'), open: document.querySelector('.d-actions a')?.getAttribute('href'),
      }
    })
    if (res?.status() !== 200 || r.marker !== 'docs' || r.h1 !== 1 || r.sw > r.inner || r.toc < 1 || !r.copy || !/^https:\/\/github\.com\/midasbal\/Heft\/blob\/main\/web\/docs\/\w+\.md$/.test(r.open)) bad.load.push(`${urls[i]}: ${res?.status()} ${JSON.stringify({ m: r.marker, h1: r.h1, sw: r.sw, toc: r.toc })}`)
    if (r.over.length) bad.over.push(`${urls[i]}: ${r.over.join(',')}`)
    if (JSON.stringify(r.cur) !== JSON.stringify([urls[i]])) bad.cur.push(`${urls[i]}: ${r.cur.join(',')}`)
    if (JSON.stringify(r.side) !== JSON.stringify(urls) || JSON.stringify(r.groups) !== JSON.stringify(['User Docs', 'Developer Docs'])) bad.links.push(`${urls[i]}: ${r.side.length} links, groups ${r.groups.join('|')}`)
    if (r.prev !== (urls[i - 1] ?? null) || r.next !== (urls[i + 1] ?? null)) bad.pn.push(`${urls[i]}: ${r.prev} / ${r.next}`)
    for (const sel of VIS[p.slug] ?? []) if (!(await page.$(sel))) bad.vis.push(`${urls[i]}: ${sel}`)
    const grad = await gradientsIn(page)
    if (grad.length) bad.grad.push(`${urls[i]}: ${grad.slice(0, 2).join(',')}`)
  }
  record(bad.load.length === 0 && bad.over.length === 0, `${label} all ${urls.length} pages load (200, one title, "On this page", Copy Markdown and an Open link to the source), with no sideways scroll`, [...bad.load, ...bad.over].slice(0, 3).join('; ') || `${urls.length} of ${urls.length}`)
  record(bad.cur.length === 0 && bad.links.length === 0, `${label} the sidebar on every page: both groups, all ${urls.length} links to real pages, and the current page marked`, [...bad.cur, ...bad.links].slice(0, 3).join('; ') || `${urls.length} of ${urls.length}`)
  record(bad.pn.length === 0, `${label} previous and next on every page point at the neighbours, and every one resolves (each was loaded above)`, bad.pn.slice(0, 3).join('; ') || 'chain of 19')
  record(bad.vis.length === 0, `${label} the visuals are on their pages (stat cards, price-versus-supply bar, layers chart, pipeline, files table, bars, checks list)`, bad.vis.slice(0, 3).join('; ') || 'all present')
  record(bad.grad.length === 0, `${label} no gradient on any docs page`, bad.grad.slice(0, 2).join('; ') || 'none')
  record(w.errors.length === 0, `${label} console and page errors across the docs`, w.errors.slice(0, 2).join(' || ') || 'none')
  record(w.offsite.length === 0 && w.dataRequests.length === 0, `${label} no off-site request and no /data/ request while loading any docs page`, [...w.offsite, ...w.dataRequests].slice(0, 3).join(' || ') || 'none')
  for (const u of urls) { /* the pages exist on disk too */ }

  // the phone menu and the sidebar's own parts
  await page.goto(base + '/docs/', { waitUntil: 'networkidle' })
  const side = await page.evaluate(() => ({ logo: !!document.querySelector('.d-logo .logo'), search: document.querySelector('.d-search kbd')?.textContent, open: document.querySelector('.d-open')?.getAttribute('href'), gh: document.querySelector('.d-gh')?.getAttribute('href'), ghLast: document.querySelector('.d-side').lastElementChild === document.querySelector('.d-gh'), barShown: getComputedStyle(document.getElementById('d-menubar')).display !== 'none', sideShown: getComputedStyle(document.getElementById('d-side')).display !== 'none', tocShown: getComputedStyle(document.querySelector('.d-toc')).display !== 'none' }))
  if (!vp.mobile) {
    record(side.logo && side.search === 'Ctrl K' && side.open === '/app/' && side.gh === 'https://github.com/midasbal/Heft' && side.ghLast && !side.barShown && side.sideShown && side.tocShown, `${label} the sticky sidebar: wordmark, search with a Ctrl K hint, "Open the app", the groups, GitHub at the bottom; the right rail is shown`, JSON.stringify(side))
    await page.evaluate(() => scrollTo(0, 1200))
    await page.waitForTimeout(300)
    const top = await page.evaluate(() => [Math.round(document.querySelector('.d-side').getBoundingClientRect().top), Math.round(document.querySelector('.d-toc').getBoundingClientRect().top)])
    record(top[0] >= 0 && top[0] < 140 && top[1] >= 0 && top[1] < 140, `${label} the sidebar and "On this page" stay in view while scrolling`, `sidebar at ${top[0]}px, rail at ${top[1]}px`)
  } else {
    record(side.barShown && !side.sideShown && !side.tocShown, `${label} on a phone the sidebar is a menu (a bar under the header), and the right rail is hidden`, JSON.stringify({ bar: side.barShown, side: side.sideShown, toc: side.tocShown }))
    await page.locator('#d-menubar').click()
    await page.waitForTimeout(350)
    const m = await page.evaluate(() => ({ open: document.getElementById('d-side').dataset.open, shown: getComputedStyle(document.getElementById('d-side')).display !== 'none', links: document.querySelectorAll('.d-nav a').length, exp: document.getElementById('d-menubar').getAttribute('aria-expanded'), inView: document.querySelector('.d-gh').getBoundingClientRect().bottom <= innerHeight + 2 || getComputedStyle(document.getElementById('d-side')).overflowY === 'auto' }))
    await page.keyboard.press('Escape')
    await page.waitForTimeout(250)
    const c = await page.evaluate(() => ({ open: document.getElementById('d-side').dataset.open, focus: document.activeElement?.id }))
    record(m.open === 'true' && m.shown && m.links === 19 && m.exp === 'true' && m.inView && c.open === 'false' && c.focus === 'd-menubar', `${label} the menu opens with all 19 links, Escape closes it and returns focus`, JSON.stringify({ m, c }))
    await page.locator('#d-menubar').click()
    await page.locator('.d-nav a[href="/docs/glossary/"]').click()
    await page.waitForURL('**/docs/glossary/')
    record(true, `${label} a menu link opens its page`, page.url())
    await page.goto(base + '/docs/', { waitUntil: 'networkidle' })
  }

  // search: nothing fetched until it opens; finds a page by title and by heading, and opens it
  const idxReqs = []
  page.on('request', (r) => r.url().endsWith('/docs/search.json') && idxReqs.push(r.url()))
  const openSearch = async () => { if (vp.mobile) await page.locator('#d-menubar').click().then(() => page.locator('#d-search').click()); else await page.keyboard.press('Control+k'); await page.waitForSelector('#d-dialog input') }
  const before = idxReqs.length
  await openSearch()
  await page.waitForTimeout(500)
  const opened = await page.evaluate(() => ({ role: document.getElementById('d-dialog').getAttribute('role'), focus: document.activeElement?.id }))
  await page.keyboard.type('glossary')
  await page.waitForTimeout(400)
  const t1 = await page.evaluate(() => document.querySelector('#sd-list li[role=option] .sd-t')?.textContent)
  await page.keyboard.press('Enter')
  await page.waitForURL('**/docs/glossary/')
  await page.goto(base + '/docs/', { waitUntil: 'networkidle' })
  await openSearch()
  await page.keyboard.type('two ways in')
  await page.waitForTimeout(500)
  const t2 = await page.evaluate(() => document.querySelector('#sd-list li[role=option] .sd-t')?.textContent)
  await page.keyboard.press('Enter')
  await page.waitForURL('**/docs/#two-ways-in')
  const hit = await page.evaluate(() => !!document.getElementById('two-ways-in'))
  await page.goto(base + '/docs/chart/', { waitUntil: 'networkidle' })
  await openSearch()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)
  const closed = await page.evaluate(() => ({ gone: !document.getElementById('d-dialog'), focus: document.activeElement?.id }))
  record(idxReqs.length - before >= 1 && opened.role === 'dialog' && opened.focus === 'sd-in' && t1 === 'Glossary' && t2 === 'Two ways in' && hit && closed.gone, `${label} search: ${vp.mobile ? 'opens from the menu' : 'Ctrl K opens it'}, finds a page by title (Glossary) and by heading (Two ways in), opens each, Escape closes; the index is fetched only when it opens`, JSON.stringify({ t1, t2, hit, closed, fetched: idxReqs.length }))

  // On this page: the right heading is marked
  if (!vp.mobile) {
    await page.goto(base + '/docs/chart/', { waitUntil: 'networkidle' })
    const first = await page.evaluate(() => document.querySelector('.d-toc a[aria-current="true"]')?.dataset.toc)
    const ids = await page.evaluate(() => [...document.querySelectorAll('.d-toc a')].map((a) => a.dataset.toc))
    const seen = []
    for (const id of ids) {
      await page.evaluate((i) => { const e = document.getElementById(i); scrollTo(0, e.getBoundingClientRect().top + scrollY - innerHeight * 0.2) }, id)
      await page.waitForTimeout(450)
      seen.push(await page.evaluate(() => document.querySelector('.d-toc a[aria-current="true"]')?.dataset.toc))
    }
    record(first === ids[0] && JSON.stringify(seen) === JSON.stringify(ids), `${label} "On this page" marks the heading being read (${ids.length} of ${ids.length}), and the first at the top`, `first ${first}; seen ${seen.join(', ')}`)
  }

  // Copy Markdown and Open
  await page.goto(base + '/docs/chart/', { waitUntil: 'networkidle' })
  const srcText = await page.evaluate(async () => await (await fetch('/docs/chart.md')).text())
  await page.locator('#d-copy').click()
  await page.waitForTimeout(500)
  const clip = await page.evaluate(async () => ({ clip: await navigator.clipboard.readText(), status: document.getElementById('d-status').textContent }))
  record(clip.clip === srcText && srcText.startsWith('# Reading the index chart') && !/\{\{|:::/.test(srcText) && clip.status === 'Copied', `${label} Copy Markdown puts the page source (figures filled in) on the clipboard and says so`, `${srcText.length} characters, status "${clip.status}"`)

  // the shared chrome keeps working on the docs
  const chrome = await page.evaluate(() => ({ docsCur: document.querySelectorAll('.pill-nav a[aria-current="page"]').length, brand: document.querySelector('.brand')?.getAttribute('href'), toTop: !!document.getElementById('to-top'), footer: getComputedStyle(document.querySelector('.site-footer')).backgroundColor }))
  record(chrome.docsCur === 1 && chrome.brand === '/' && chrome.toTop && chrome.footer === 'rgb(56, 97, 251)', `${label} the shared chrome: the header marks Docs, the logo links home, the blue footer, back to top`, JSON.stringify(chrome))
  await ctx.close()

  // reduced motion
  const rctx = await browser.newContext({ ...opts, reducedMotion: 'reduce' })
  const rp = await rctx.newPage()
  await rp.goto(base + '/docs/architecture/', { waitUntil: 'networkidle' })
  await scrollThrough(rp)
  await rp.hover('.d-card').catch(() => {})
  const rr = await rp.evaluate(() => ({ anims: document.getAnimations().length, hidden: [...document.querySelectorAll('[data-reveal]')].filter((e) => getComputedStyle(e).opacity !== '1').length }))
  record(rr.anims === 0 && rr.hidden === 0, `${label} reduced motion: nothing animates and everything is shown`, JSON.stringify(rr))
  await rctx.close()
}

/** The header and the footer link to /docs/ on every page, and the pages are on disk. */
async function docsLinks(browser, base, path, vp) {
  const label = `${path} @${vp.name}`
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile })
  const page = await ctx.newPage()
  await page.goto(base + path, { waitUntil: 'domcontentloaded' })
  const r = await page.evaluate(() => ({
    header: [...document.querySelectorAll('.pill-nav a, #menu a')].filter((a) => a.getAttribute('href') === '/docs/').length,
    footer: [...document.querySelectorAll('.foot-cols a')].filter((a) => a.getAttribute('href') === '/docs/').length,
    text: [...document.querySelectorAll('.pill-nav a')].filter((a) => a.getAttribute('href') === '/docs/').map((a) => a.textContent)[0] ?? null,
  }))
  record(r.header === 2 && r.footer === 1 && r.text === 'Docs', `${label} the header (pill and menu) and the footer link to /docs/`, JSON.stringify(r))
  await ctx.close()
}

/** The 404 page: the shared chrome, the message and the links, and the usual cleanliness checks. */
async function notFoundPage(browser, base, origin, spec, vp) {
  const label = `${spec.path} @${vp.name}`
  const opts = { viewport: { width: vp.width, height: vp.height }, hasTouch: vp.mobile, isMobile: vp.mobile }
  const ctx = await browser.newContext(opts)
  const page = await ctx.newPage()
  const w = watch(page, origin)
  await page.goto(base + spec.path, { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  await scrollThrough(page)
  const r = await page.evaluate(() => {
    const over = []
    for (const e of document.querySelectorAll('body *')) {
      if (e.closest('svg') || e.closest('.site-header') || e.closest('.site-footer') || getComputedStyle(e).position === 'fixed') continue
      const b = e.getBoundingClientRect()
      if (b.width > 0 && b.right > innerWidth + 1) over.push(`${e.tagName}.${String(e.className).slice(0, 20)}`)
    }
    const dots = document.getElementById('nf-dots')
    return {
      marker: document.querySelector('meta[name="heft-page"]')?.content, robots: document.querySelector('meta[name="robots"]')?.content,
      h1: document.querySelector('h1')?.textContent, code: document.querySelector('.nf-code')?.textContent,
      cta: [document.querySelector('.nf .btn.primary')?.textContent.trim().replace(/\s+/g, ' '), document.querySelector('.nf .btn.primary')?.getAttribute('href')],
      links: [...document.querySelectorAll('.nf-links a')].map((a) => a.getAttribute('href')),
      font: getComputedStyle(document.body).fontFamily.split(',')[0], bg: getComputedStyle(document.body).backgroundColor, foot: getComputedStyle(document.querySelector('.site-footer')).backgroundColor,
      sw: document.documentElement.scrollWidth, inner: innerWidth, over: [...new Set(over)].slice(0, 3), canvas: !!dots && dots.width > 0,
      figures: /\d/.test(document.querySelector('h1').textContent + document.querySelector('.nf .lead').textContent),
    }
  })
  record(r.marker === spec.marker && r.robots === 'noindex' && r.h1 === 'This page does not reconcile.' && r.code === '404' && JSON.stringify(r.cta) === JSON.stringify(['Enter the app →', '/app/']) && JSON.stringify(r.links) === JSON.stringify(['/', '/app/', '/research/', '/docs/']) && !r.figures, `${label} the 404 page: "404", the headline, "Enter the app", links to Home, App, Research and Docs, noindex, no figures`, JSON.stringify({ h1: r.h1, cta: r.cta, links: r.links, robots: r.robots }))
  record(/Archivo/.test(r.font) && r.bg === 'rgb(7, 10, 18)' && r.foot === 'rgb(56, 97, 251)' && r.canvas, `${label} midnight, Archivo, the blue footer, and the dot-matrix patch is drawn`, JSON.stringify({ font: r.font, bg: r.bg, foot: r.foot, canvas: r.canvas }))
  record(r.sw <= r.inner && r.over.length === 0, `${label} no sideways scroll, nothing wider than the screen`, `scrollWidth ${r.sw} of ${r.inner}; ${r.over.join(', ') || 'none'}`)
  const grad = await gradientsIn(page)
  record(grad.length === 0, `${label} no gradient`, grad.length ? grad.slice(0, 3).join(', ') : 'none')
  record(w.errors.length === 0, `${label} console and page errors`, w.errors.slice(0, 2).join(' || ') || 'none')
  record(w.offsite.length === 0 && w.dataRequests.length === 0, `${label} no off-site request and no /data/ request`, [...w.offsite, ...w.dataRequests].slice(0, 3).join(' || ') || 'none')
  await ctx.close()
  const rctx = await browser.newContext({ ...opts, reducedMotion: 'reduce' })
  const rp = await rctx.newPage()
  await rp.goto(base + spec.path, { waitUntil: 'networkidle' })
  await rp.waitForTimeout(400)
  const rr = await rp.evaluate(() => ({ anims: document.getAnimations().length, hidden: [...document.querySelectorAll('[data-reveal]')].filter((e) => getComputedStyle(e).opacity !== '1').length }))
  record(rr.anims === 0 && rr.hidden === 0, `${label} reduced motion: nothing animates and everything is shown`, JSON.stringify(rr))
  await rctx.close()
}

async function liveExtras(base, origin) {
  // /app and /design redirect to the slash form, and the data is served from the root
  for (const [from, to] of [['/app', '/app/']]) {
    const r = await fetch(base + from, { redirect: 'manual' })
    const loc = r.headers.get('location') ?? ''
    const ok = r.status >= 300 && r.status < 400 && new URL(loc, base).pathname === to
    record(ok, `${from} redirects to ${to}`, `HTTP ${r.status}${loc ? ' to ' + loc : ''}`)
  }
  const m = await fetch(`${origin}/data/manifest.json`)
  record(m.ok, '/data/manifest.json is served from the root', `HTTP ${m.status}`)
  const f = await fetch(`${origin}/favicon.svg`)
  record(f.ok, '/favicon.svg is served', `HTTP ${f.status}`)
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
    if (!noBuild) {
      console.log('building (npm run build) ...')
      const b = spawnSync('npm', ['run', 'build'], { cwd: webDir, env, stdio: 'inherit' })
      if (b.status !== 0) {
        record(false, 'npm run build', `exit ${b.status}`)
        process.exit(1)
      }
      record(true, 'npm run build')
    }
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
  try {
    for (const spec of PAGES) {
      for (const vp of VIEWPORTS) {
        if (spec.kind === 'explorer') await explorerPage(browser, base, origin, spec, vp)
        else if (spec.kind === 'research') await researchPage(browser, base, origin, spec, vp)
        else if (spec.kind === 'notfound') await notFoundPage(browser, base, origin, spec, vp)
        else if (spec.kind === 'docs') continue // every docs page is checked by docsChecks below
        else {
          await landingPage(browser, base, origin, spec, vp)
          await landingDetails(browser, base, origin, spec, vp)
          await landingHeader(browser, base, spec, vp)
          await landingTop(browser, base, spec, vp)
          if (vp.name === '1280' && !quick) await landingEntrance(browser, base, spec)
        }
      }
    }
    for (const vp of VIEWPORTS) if (PAGES.some((p) => p.path === '/') && PAGES.some((p) => p.path === '/app/')) await oldHashes(browser, base, vp)
    for (const spec of PAGES) for (const vp of ALL_VIEWPORTS) await headerFit(browser, base, spec.path, vp)
    if (PAGES.some((p) => p.path === '/app/')) for (const vp of ALL_VIEWPORTS) await appDetails(browser, base, origin, vp)
    if (PAGES.some((p) => p.path === '/app/')) for (const vp of ALL_VIEWPORTS) await appChapters(browser, base, origin, vp)
    for (const spec of PAGES) for (const vp of ALL_VIEWPORTS) await researchLinks(browser, base, spec.path, vp)
    for (const spec of PAGES) for (const vp of ALL_VIEWPORTS) await docsLinks(browser, base, spec.path, vp)
    if (PAGES.some((p) => p.path === '/docs/')) {
      for (const p of DOCS_PAGES) record(existsSync(join(webDir, 'dist', 'docs', p.slug, 'index.html')), `dist/docs/${p.slug ? p.slug + '/' : ''}index.html exists`, 'a real page at its own address')
      for (const vp of ALL_VIEWPORTS) await docsChecks(browser, base, origin, vp)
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
