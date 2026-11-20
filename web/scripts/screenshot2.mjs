// Screenshots of section 02 (a single day) and the provenance drill-down.
import { chromium } from 'playwright-core'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const url = process.env.APP_URL ?? 'http://localhost:4173/'
const out = new URL('../shots/', import.meta.url).pathname
mkdirSync(out, { recursive: true })
const root = join(homedir(), '.cache/ms-playwright')
let exe = process.env.CHROMIUM_PATH
for (const dir of exe ? [] : readdirSync(root)) for (const rel of ['chrome-linux/headless_shell', 'chrome-linux/chrome']) { const p = join(root, dir, rel); if (!exe && existsSync(p)) exe = p }
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] })
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, colorScheme: process.env.SCHEME ?? 'light' })
const page = await ctx.newPage()
page.on('pageerror', (e) => console.error('PAGE ERROR', e.message))
page.on('console', (m) => m.type() === 'error' && console.error('CONSOLE', m.text()))
const sec = async (name, sel = '#day') => {
  await page.waitForTimeout(900)
  await page.locator(sel).screenshot({ path: join(out, `${name}.png`) })
  console.log('wrote', name)
}
await page.goto(url)
await page.waitForSelector('.chart svg')
await page.locator('#day').scrollIntoViewIfNeeded()
await page.waitForSelector('.day-chart svg', { timeout: 15000 })
console.log('headline:', (await page.locator('.day-statement h2').innerText()).replace(/\s+/g, ' '))
await sec('day-default')
// choose the GRAM supply-event day from the list
await page.locator('.day-list button', { hasText: 'GRAM' }).first().click()
await page.waitForTimeout(500)
console.log('after GRAM click:', (await page.locator('.day-statement h2').innerText()).replace(/\s+/g, ' '))
await sec('day-gram')
// trace a constituent (click the GRAM row in the chart)
await page.locator('.dc-row', { hasText: 'GRAM' }).first().click()
await page.waitForTimeout(500)
await sec('day-trace')
await page.locator('.trace-table button.link-button').first().click()
await page.waitForTimeout(300)
await sec('day-trace-ref')
await page.getByText('Show the sources for this day').click()
await sec('day-sources')
// a day with the unpriced constituent
await page.locator('#day-input').fill('2024-03-20')
await page.waitForTimeout(600)
console.log('2024-03-20:', (await page.locator('.day-statement h2').innerText()).replace(/\s+/g, ' '), '| unpriced note:', (await page.locator('.unpriced-note').count()) ? (await page.locator('.unpriced-note').innerText()).slice(0, 90) : 'none')
await sec('day-unpriced')
await browser.close()
