// Development aid: screenshots of the built app for visual review (writes to web/shots/).
// Usage: npm run build && npx vite preview --port 4173 & npm run shot
// Needs a Chromium binary; set CHROMIUM_PATH or use the Playwright cache.
import { chromium } from 'playwright-core'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const url = process.env.APP_URL ?? 'http://localhost:4173/app/'
const out = new URL('../shots/', import.meta.url).pathname
mkdirSync(out, { recursive: true })

function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH
  const root = join(homedir(), '.cache/ms-playwright')
  for (const dir of existsSync(root) ? readdirSync(root) : []) {
    for (const rel of ['chrome-linux/headless_shell', 'chrome-linux/chrome']) {
      const p = join(root, dir, rel)
      if (existsSync(p)) return p
    }
  }
  throw new Error('No Chromium found; set CHROMIUM_PATH')
}

const browser = await chromium.launch({ executablePath: findChromium(), args: ['--no-sandbox'] })
const shoot = async (page, name, opts = {}) => {
  await page.waitForTimeout(opts.wait ?? 900)
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: opts.full ?? false })
  console.log('wrote', name)
}

for (const scheme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: scheme, deviceScaleFactor: 1 })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.error('PAGE ERROR', e.message))
  page.on('console', (m) => m.type() === 'error' && console.error('CONSOLE', m.text()))
  await page.goto(url)
  await page.waitForSelector('.chart svg')
  await shoot(page, `${scheme}-full`, { full: true })
  await ctx.close()
}

const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 })
const page = await ctx.newPage()
page.on('pageerror', (e) => console.error('PAGE ERROR', e.message))
await page.goto(url)
await page.waitForSelector('.chart svg')
await page.click('.layer-btn[data-layer="price"]')
await shoot(page, 'layer-price', { full: true, wait: 1200 })
await page.click('.layer-btn[data-layer="supply"]')
await page.waitForTimeout(900)
await page.locator('.chart').scrollIntoViewIfNeeded()
await page.evaluate(() => window.scrollBy(0, -380))
const chart = await page.locator('.chart').boundingBox()
await page.mouse.move(chart.x + chart.width * 0.62, chart.y + 200)
await shoot(page, 'hover', { wait: 400 })
console.log('readout:', (await page.locator('.readout').innerText()).replace(/\s+/g, ' '))
// click the GRAM marker (an impact dot in the lane)
const gram = page.locator('.lane [role="button"][aria-label*="GRAM"]')
if (await gram.count()) {
  await gram.first().click()
  await shoot(page, 'event-gram', { full: true, wait: 600 })
}
await page.click('.index-switch button:nth-child(2)')
await page.waitForTimeout(900)
await shoot(page, 'cmc20', { full: true })
await ctx.close()

const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
const mp = await mobile.newPage()
await mp.goto(url)
await mp.waitForSelector('.chart svg')
await shoot(mp, 'mobile', { full: true })
await browser.close()
