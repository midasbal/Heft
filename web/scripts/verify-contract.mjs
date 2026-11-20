// Checks the vendored export types (src/generated/heft-export.d.ts).
//
//  1. Always: the file must match its sha256 sidecar, so it cannot be hand-edited or
//     regenerated without the checksum (works with web/ as the only context, e.g. on Vercel).
//  2. When the full repo is present: the file must be byte-identical to the canonical
//     contract/heft-export.d.ts, so a stale copy fails the build.
//
// The canonical file is produced by `heft contract` in the repo root, which also rewrites this
// vendored copy and its sidecar; `heft contract --check` fails on any divergence.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const types = resolve(here, '../src/generated/heft-export.d.ts')
const sidecar = resolve(here, '../src/generated/heft-export.d.ts.sha256')
const canonical = resolve(here, '../../contract/heft-export.d.ts')

const fail = (msg) => {
  console.error(`verify-contract: ${msg}`)
  process.exit(1)
}

if (!existsSync(types) || !existsSync(sidecar)) fail('src/generated/heft-export.d.ts or its .sha256 is missing; run `heft contract` in the repo root')

const bytes = readFileSync(types)
const actual = createHash('sha256').update(bytes).digest('hex')
const declared = readFileSync(sidecar, 'utf8').trim().split(/\s+/)[0]
if (actual !== declared) fail(`checksum mismatch (file ${actual.slice(0, 12)}, sidecar ${declared.slice(0, 12)}); regenerate with \`heft contract\``)

if (existsSync(canonical)) {
  if (!bytes.equals(readFileSync(canonical))) fail('vendored types differ from contract/heft-export.d.ts; run `heft contract`')
  console.log('verify-contract: vendored types match the canonical contract')
} else {
  console.log('verify-contract: standalone build (no canonical contract here); checksum verified')
}
