// Temporary: the palette (?palette=ink|midnight) and logo (?logo=1|4) are applied before first paint by the inline
// script in index.html. This adds the ?pick panel, whose chips change the page and keep the address in step.
const KEYS = ['palette', 'logo'] as const
type Key = (typeof KEYS)[number]

export function initSwitcher(): void {
  const root = document.documentElement
  const panel = document.getElementById('pick-panel')
  if (!panel) return
  const sync = () =>
    panel.querySelectorAll<HTMLButtonElement>('button[data-set]').forEach((b) => b.setAttribute('aria-pressed', String(root.dataset[b.dataset.set as Key] === b.dataset.value)))
  panel.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-set]')
    if (!b?.dataset.set || !b.dataset.value) return
    root.dataset[b.dataset.set as Key] = b.dataset.value
    const url = new URL(location.href)
    url.searchParams.set(b.dataset.set, b.dataset.value)
    history.replaceState(null, '', url)
    sync()
  })
  sync()
}
