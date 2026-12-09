// Renders the logo SVGs in docs/assets/logo/ to PNG with the headless browser the gate already uses. Wordmarks are 2000 px wide;
// the marks and the square logo are 512 and 1024 px. Transparent where the SVG is. Run from web/: node scripts/render-logos.mjs
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'assets', 'logo')

function findChromium() {
  const root = join(homedir(), '.cache', 'ms-playwright')
  if (!existsSync(root)) return undefined
  for (const d of readdirSync(root).filter((n) => n.startsWith('chromium')).sort().reverse()) {
    for (const rel of ['chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux/chrome', 'chrome-linux64/chrome']) {
      const p = join(root, d, rel)
      if (existsSync(p)) return p
    }
  }
  return undefined
}

const JOBS = [
  ['heft-wordmark-light', [2000]],
  ['heft-wordmark-dark', [2000]],
  ['heft-mark', [512, 1024]],
  ['heft-mark-dark', [512, 1024]],
  ['heft-logo-square', [512, 1024]],
]
const exe = findChromium()
const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), args: ['--no-sandbox'] })
for (const [name, widths] of JOBS) {
  const svg = readFileSync(join(dir, `${name}.svg`), 'utf8')
  const [, vw, vh] = svg.match(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/)
  for (const w of widths) {
    const h = Math.round((w * Number(vh)) / Number(vw))
    const page = await browser.newPage({ viewport: { width: w, height: h } })
    await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent"><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}" width="${w}" height="${h}" style="display:block"></body></html>`)
    const png = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } })
    const out = widths.length === 1 ? `${name}.png` : `${name}-${w}.png`
    writeFileSync(join(dir, out), png)
    console.log(`${out}  ${w}x${h}  ${png.length} bytes`)
    await page.close()
  }
}
await browser.close()
