// The "Run the 12 checks" buttons. The worker is the explorer's own (src/verify/worker.ts), created only when a
// button is pressed, so the landing page itself downloads none of the 18 MB export. Results are written into every
// check list on the page (the stats card and the "Verify" frame), in words as well as colour.
import type { FromWorker } from '../verify/worker'

export function initStats(): void {
  const lists = [...document.querySelectorAll<HTMLElement>('[data-checks]')]
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-run]')]
  const statuses = [...document.querySelectorAll<HTMLElement>('[data-run-status]')]
  if (buttons.length === 0) return
  let worker: Worker | null = null

  const say = (t: string) => statuses.forEach((s) => (s.textContent = t))
  const item = (id: string) => lists.map((l) => l.querySelector<HTMLElement>(`[data-id="${id}"]`)).filter((e): e is HTMLElement => !!e)
  const mark = (id: string, state: string, word: string, title?: string) => {
    for (const li of item(id)) {
      li.dataset.state = state
      const s = li.querySelector('.chk-s')
      if (s) s.textContent = word
      if (title) {
        const t = li.querySelector('.chk-t')
        if (t) t.textContent = title
      }
    }
  }

  const run = () => {
    worker?.terminate()
    lists.forEach((l) => l.querySelectorAll<HTMLElement>('.chk').forEach((li) => ((li.dataset.state = 'idle'), (li.querySelector('.chk-s')!.textContent = 'not run'))))
    buttons.forEach((b) => (b.disabled = true))
    say('Starting')
    let passed = 0
    let finished = 0
    const w = new Worker(new URL('../verify/worker.ts', import.meta.url), { type: 'module' })
    worker = w
    w.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data
      if (m.type === 'download') say(`Downloading file ${Math.min(m.done + 1, m.total)} of ${m.total}`)
      else if (m.type === 'start') mark(m.id, 'running', 'running')
      else if (m.type === 'result') {
        finished++
        if (m.result.status === 'pass') passed++
        mark(m.result.id, m.result.status, m.result.status, m.result.title)
        say(`${passed} of ${finished} passed so far`)
      } else if (m.type === 'done') {
        say(`${passed} of ${finished} passed. Your browser recomputed these in ${(m.ms / 1000).toFixed(1)} seconds.`)
        buttons.forEach((b) => ((b.disabled = false), (b.textContent = 'Run them again')))
        w.terminate()
      } else if (m.type === 'error') {
        say(`The checks could not run: ${m.message}`)
        buttons.forEach((b) => (b.disabled = false))
        w.terminate()
      }
    }
    w.onerror = (ev) => {
      say(`The checks could not run: ${ev.message || 'the worker failed to start'}`)
      buttons.forEach((b) => (b.disabled = false))
    }
    w.postMessage({ type: 'run', dataBase: new URL('/data/', location.href).href })
  }
  buttons.forEach((b) => b.addEventListener('click', run))
}
