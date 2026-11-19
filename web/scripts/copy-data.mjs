// Copies the engine's export (heft export -> data/export) into public/data for the app.
// Override the source with HEFT_EXPORT_DIR.
//
// The copy in public/data is COMMITTED so that hosted builds (Vercel builds from GitHub, where
// the engine's data/ directory does not exist) have their data. So:
//   * source present  -> refresh public/data from it;
//   * source missing, public/data already holds an export -> keep it and carry on;
//   * neither -> fail loudly.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = resolve(process.env.HEFT_EXPORT_DIR ?? resolve(here, '../../data/export'))
const dest = resolve(here, '../public/data')

if (existsSync(resolve(src, 'manifest.json'))) {
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  cpSync(src, dest, { recursive: true })
  console.log(`copied ${src} -> ${dest}`)
} else if (existsSync(resolve(dest, 'manifest.json'))) {
  console.log(`no engine export at ${src}; using the committed data in ${dest}`)
} else {
  console.error(`No export found at ${src} and none committed in ${dest}.\nRun \`heft export\` in the repo root first (or set HEFT_EXPORT_DIR).`)
  process.exit(1)
}
