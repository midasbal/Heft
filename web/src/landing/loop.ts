// One shared requestAnimationFrame loop for the whole page. A task returns true while it still has work; when no
// task is left the loop stops, so a resting page costs nothing. It also stops while the tab is hidden.
type Task = (dt: number, now: number) => boolean

const tasks = new Set<Task>()
let raf = 0
let last = 0
const root = document.documentElement

function frame(now: number): void {
  raf = 0
  const dt = Math.min(0.05, (now - last) / 1000)
  last = now
  for (const t of [...tasks]) if (!t(dt, now)) tasks.delete(t)
  root.dataset.loop = tasks.size ? 'running' : 'idle'
  if (tasks.size) raf = requestAnimationFrame(frame)
}

export function run(task: Task): void {
  tasks.add(task)
  root.dataset.loop = 'running'
  if (!raf && !document.hidden) {
    last = performance.now()
    raf = requestAnimationFrame(frame)
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    cancelAnimationFrame(raf)
    raf = 0
  } else if (tasks.size && !raf) {
    last = performance.now()
    raf = requestAnimationFrame(frame)
  }
})
root.dataset.loop = 'idle'

export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches
