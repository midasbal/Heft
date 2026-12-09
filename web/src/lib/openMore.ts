/** Open every folded "Show more" block that contains `el` (nested ones too), at once and without animation. */
export function openAround(el: Element | null): void {
  let block = el?.closest('.more[data-open="false"]') ?? null
  while (block) {
    block.dispatchEvent(new CustomEvent('heft:open'))
    block = block.closest('.more[data-open="false"]')
  }
}

/** Links to something inside a folded block open it first; so does a typed or followed address. Installed once. */
export function installOpenMore(): () => void {
  const target = (hash: string): Element | null => {
    const id = decodeURIComponent(hash.replace(/^#/, ''))
    return id ? document.getElementById(id) : null
  }
  const onClick = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#"]')
    if (a) openAround(target(a.getAttribute('href')!))
  }
  const onHash = () => openAround(target(location.hash))
  document.addEventListener('click', onClick, true)
  addEventListener('hashchange', onHash)
  return () => {
    document.removeEventListener('click', onClick, true)
    removeEventListener('hashchange', onHash)
  }
}
