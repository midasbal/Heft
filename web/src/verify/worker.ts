// Runs the in-browser checks off the main thread. It downloads the export itself (the same files
// the page loads), reports progress, then runs each check and posts its result as it finishes.
import { FILE_PLACES, type CheckResult, type Sha, runAllChecks } from './checks'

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
  // A file that cannot be fetched is left out: the checks that need it fail, and the others still run.
  const bytes: Record<string, Uint8Array> = {}
  const names = ['manifest.json', ...Object.keys(FILE_PLACES).sort()]
  let done = 0
  for (const name of names) {
    post({ type: 'download', name, bytes: 0, done, total: names.length })
    try {
      bytes[name] = await fetchBytes(name)
    } catch {
      // reported by the checks that need it
    }
    done++
    post({ type: 'download', name, bytes: bytes[name]?.length ?? 0, done, total: names.length })
  }
  await runAllChecks(bytes, sha, {
    start: async (id, title, how) => {
      post({ type: 'start', id, title, how })
      await tick() // let the page paint
    },
    result: (result, ms) => post({ type: 'result', result, ms }),
  })
  post({ type: 'done', ms: performance.now() - t0, hashing: sha != null })
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  if (e.data.type === 'run') run(e.data.dataBase).catch((err: Error) => post({ type: 'error', message: err.message }))
}
