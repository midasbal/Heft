// Runs the in-browser checks off the main thread. It downloads the export itself (the same files
// the page loads), reports progress, then runs each check and posts its result as it finishes.
import { CHECKS, type CheckResult, type Files, type Sha, checkExportFiles } from './checks'
import type { Manifest } from '../generated/heft-export'

/** `dataBase` is an absolute URL to the data folder: a worker resolves relative URLs against its own script. */
export type ToWorker = { type: 'run'; dataBase: string }
export type FromWorker =
  | { type: 'download'; name: string; bytes: number; done: number; total: number }
  | { type: 'start'; id: string; title: string; how: string }
  | { type: 'result'; result: CheckResult; ms: number }
  | { type: 'done'; ms: number; hashing: boolean }
  | { type: 'error'; message: string }

const post = (m: FromWorker) => (self as unknown as { postMessage: (m: FromWorker) => void }).postMessage(m)
const tick = () => new Promise<void>((r) => setTimeout(r, 0)) // let the page paint between checks

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
const sha: Sha | null =
  typeof crypto !== 'undefined' && crypto.subtle
    ? async (data) => hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : (data as BufferSource)))
    : null

async function run(dataBase: string) {
  const t0 = performance.now()
  const url = (p: string) => `${dataBase}${p}`
  const fetchBytes = async (name: string): Promise<Uint8Array> => {
    const res = await fetch(url(name))
    if (!res.ok) throw new Error(`Could not load data/${name} (${res.status})`)
    return new Uint8Array(await res.arrayBuffer())
  }
  const decoder = new TextDecoder()
  const manifestBytes = await fetchBytes('manifest.json')
  const manifest = JSON.parse(decoder.decode(manifestBytes)) as Manifest
  const names = Object.keys(manifest.files).sort()
  const bytes: Record<string, Uint8Array> = { 'manifest.json': manifestBytes }
  let done = 0
  for (const name of names) {
    post({ type: 'download', name, bytes: 0, done, total: names.length })
    bytes[name] = await fetchBytes(name)
    done++
    post({ type: 'download', name, bytes: bytes[name].length, done, total: names.length })
  }
  const json = <T>(name: string): T => JSON.parse(decoder.decode(bytes[name])) as T
  const files: Files = {
    manifest,
    headlines: json('headlines.json'),
    series: { cmc100: json('series/cmc100.json'), cmc20: json('series/cmc20.json') },
    attribution: { cmc100: json('attribution/cmc100.json'), cmc20: json('attribution/cmc20.json') },
    events: json('supply_events.json'),
    provenance: json('provenance.json'),
    budget: json('budget.json'),
    conformance: json('conformance.json'),
    rebalances: json('rebalances.json'),
    replica: json('replica.json'),
    alignment: json('alignment.json'),
    ablation: json('ablation.json'),
    fingerprint: json('fingerprint.json'),
  }
  // 1. the files themselves
  post({ type: 'start', id: 'files', title: 'Export files', how: 'hashes each downloaded file and compares it with manifest.json' })
  await tick()
  let t = performance.now()
  post({ type: 'result', result: await checkExportFiles(manifest, bytes, sha), ms: performance.now() - t })
  for (const check of CHECKS) {
    post({ type: 'start', id: check.id, title: check.title, how: check.how })
    await tick()
    t = performance.now()
    const result = await check.run(files, sha)
    post({ type: 'result', result, ms: performance.now() - t })
  }
  post({ type: 'done', ms: performance.now() - t0, hashing: sha != null })
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  if (e.data.type === 'run') run(e.data.dataBase).catch((err: Error) => post({ type: 'error', message: err.message }))
}
