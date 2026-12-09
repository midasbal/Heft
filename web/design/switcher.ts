// The temporary design switcher. The inline script in index.html applies the query before first paint; this file
// only adds the ?pick panel: chips that change the page and keep the address in step, so a choice can be copied.
const KEYS = ['palette', 'logo', 'text', 'num'] as const
type Key = (typeof KEYS)[number]

const root = document.documentElement
const panel = document.getElementById('pick-panel')
const note = document.getElementById('pick-note')

function sync(): void {
  panel?.querySelectorAll<HTMLButtonElement>('button[data-set]').forEach((b) => {
    const key = b.dataset.set as Key
    b.setAttribute('aria-pressed', String(root.dataset[key] === b.dataset.value))
  })
}

function choose(key: Key, value: string): void {
  root.dataset[key] = value
  const url = new URL(location.href)
  url.searchParams.set(key, value)
  history.replaceState(null, '', url)
  sync()
}

if (panel) {
  panel.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-set]')
    if (b?.dataset.set && b.dataset.value) choose(b.dataset.set as Key, b.dataset.value)
  })
  const toggle = document.getElementById('pick-toggle')
  toggle?.addEventListener('click', () => {
    const collapsed = panel.classList.toggle('collapsed')
    toggle.setAttribute('aria-expanded', String(!collapsed))
    toggle.textContent = collapsed ? 'Show' : 'Hide'
  })
  document.getElementById('pick-copy')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href)
      if (note) note.textContent = 'Copied.'
    } catch {
      if (note) note.textContent = 'Copy the address bar: it already holds this choice.'
    }
  })
  sync()
}
