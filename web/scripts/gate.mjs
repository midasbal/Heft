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

/** `marker` is the content of <meta name="heft-page"> the page must carry. */
const ALL_PAGES = [
  { path: '/', kind: 'landing', marker: 'landing', file: 'index.html' },
  { path: '/app/', kind: 'explorer', marker: 'app', file: 'app/index.html' },
]
/** The landing's first load, compressed: the owner's budget is about 250 KB. */
const LANDING_BUDGET_KB = 260
const OLD_HASHES = ['rebuild', 'day', 'budget', 'conformance', 'verify', 'replica', 'needs', 'unseen']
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

  // the intro swing settles and the loop stops
  let settled = -1
  for (let i = 0; i < 40; i++) {
    if ((await page.evaluate(() => document.documentElement.dataset.loop)) === 'idle') {
      settled = (Date.now() - t0) / 1000
      break
    }
    await page.waitForTimeout(250)
  }
  record(settled >= 0 && settled < 10, `${label} the hero settles and the animation loop stops`, settled >= 0 ? `idle after ${settled.toFixed(1)} s` : 'still running after 10 s')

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
    const lead = await page.locator('.hero-copy .lead').boundingBox()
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
  await rp.waitForTimeout(1200)
  const t1 = await rp.evaluate(() => [...document.querySelectorAll('.tile')].map((t) => t.style.transform).join('|'))
  await rp.waitForTimeout(800)
  const r1 = await rp.evaluate((t1) => ({
    anims: document.getAnimations().length,
    loop: document.documentElement.dataset.loop,
    wordAnim: [...document.querySelectorAll('.display .w')].map((x) => getComputedStyle(x).animationName).filter((n) => n !== 'none').length,
    hiddenReveal: [...document.querySelectorAll('[data-reveal]')].filter((e) => getComputedStyle(e).opacity !== '1').length,
    still: [...document.querySelectorAll('.tile')].map((t) => t.style.transform).join('|') === t1,
    tiles: document.querySelectorAll('.tile').length,
  }), t1)
  await scrollThrough(rp)
  const r2 = await rp.evaluate(() => ({ anims: document.getAnimations().length, pinned: document.querySelector('#how').classList.contains('pin-on'), loop: document.documentElement.dataset.loop }))
  record(r1.anims === 0 && r2.anims === 0 && r1.loop === 'idle' && r1.wordAnim === 0 && r1.hiddenReveal === 0 && r1.still && r1.tiles >= 7 && !r2.pinned, `${label} reduced motion: no animation, tiles still, nothing hidden, no pinning`, JSON.stringify({ ...r1, pinned: r2.pinned, anims2: r2.anims }))
  await rctx.close()

  // the temporary switcher
  const sctx = await browser.newContext(opts)
  const sp = await sctx.newPage()
  await sp.goto(`${base}/?palette=midnight&logo=4&pick`, { waitUntil: 'networkidle' })
  const st = await sp.evaluate(() => ({ p: document.documentElement.dataset.palette, l: document.documentElement.dataset.logo, panel: getComputedStyle(document.querySelector('#pick-panel')).display !== 'none', bg: getComputedStyle(document.body).backgroundColor }))
  await sp.locator('#pick-panel [data-set="palette"][data-value="ink"]').click()
  const st2 = await sp.evaluate(() => ({ p: document.documentElement.dataset.palette, q: location.search, bg: getComputedStyle(document.body).backgroundColor }))
  const dp = await sctx.newPage()
  await dp.goto(base + '/', { waitUntil: 'networkidle' })
  const d0 = await dp.evaluate(() => ({ p: document.documentElement.dataset.palette, l: document.documentElement.dataset.logo, panel: getComputedStyle(document.querySelector('#pick-panel')).display !== 'none' }))
  record(st.p === 'midnight' && st.l === '4' && st.panel && st2.p === 'ink' && /palette=ink/.test(st2.q) && st.bg !== st2.bg && d0.p === 'ink' && d0.l === '1' && !d0.panel, `${label} ?palette= and ?logo= switch, default is ink with logo 1`, JSON.stringify({ st, st2: st2.q, d0 }))
  await sctx.close()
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
  try {
    for (const spec of PAGES) {
      for (const vp of VIEWPORTS) {
        if (spec.kind === 'explorer') await explorerPage(browser, base, origin, spec, vp)
        else await landingPage(browser, base, origin, spec, vp)
      }
    }
    for (const vp of VIEWPORTS) if (PAGES.some((p) => p.path === '/') && PAGES.some((p) => p.path === '/app/')) await oldHashes(browser, base, vp)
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
