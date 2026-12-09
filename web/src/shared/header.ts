// The header pill, the section links with their scroll spy, the phone menu and the back-to-top button.
// All of it is cheap and runs from one passive scroll listener; the reads happen in the shared frame loop so they never
// force a layout in the middle of something else.
import { reducedMotion, run } from './loop'

const COMPACT_AFTER = 160 // px from the top before the pill may shrink
const DOWN = 36 // px of continuous downward scrolling that shrinks it
const UP = 28 // px of continuous upward scrolling that expands it
const TOP_ZONE = 80 // px: always full near the top

export function initHeader(): void {
  const header = document.getElementById('site-header')
  const menuBtn = document.getElementById('menu-btn') as HTMLButtonElement | null
  const menu = document.getElementById('menu')
  const toTop = document.getElementById('to-top') as HTMLButtonElement | null
  const brand = document.querySelector<HTMLElement>('.brand')
  if (!header) return
  const reduced = reducedMotion()

  // ---- state: full or compact, with hysteresis; scrolling up expands even mid-page ----
  let state: 'full' | 'compact' = 'full'
  let lastY = scrollY
  let acc = 0
  const setState = (next: 'full' | 'compact') => {
    if (next === state) return
    state = next
    header.dataset.state = next
  }
  const place = () => {
    const y = scrollY
    const dy = y - lastY
    lastY = y
    if (Math.sign(dy) !== Math.sign(acc)) acc = 0
    acc += dy
    if (y < TOP_ZONE) {
      acc = 0
      setState('full')
    } else if (state === 'full' && acc > DOWN && y > COMPACT_AFTER) setState('compact')
    else if (state === 'compact' && acc < -UP) setState('full')
  }
  if (scrollY > COMPACT_AFTER) setState('compact')

  // ---- scroll spy, back to top ----
  // the sections come from the header's own links (and are looked up each time: the app draws its sections after its data loads)
  const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-spy]')]
  const ids = [...new Set(links.map((a) => a.dataset.spy!))]
  const footer = document.querySelector<HTMLElement>('.site-footer')
  let active = ''
  const frame = () => {
    const line = innerHeight * 0.35
    let now = ''
    ids.forEach((id) => {
      const s = document.getElementById(id)
      if (!s) return
      const r = s.getBoundingClientRect()
      if (r.top <= line && r.bottom > line) now = id
    })
    if (now !== active) {
      active = now
      links.forEach((a) => (a.dataset.spy === now ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')))
    }
    if (toTop) {
      const hero = document.querySelector<HTMLElement>('.hero')
      const pastHero = hero ? hero.getBoundingClientRect().bottom < innerHeight * 0.25 : scrollY > innerHeight
      const footerIn = footer ? footer.getBoundingClientRect().top < innerHeight - 40 : false
      const menuOpen = menu?.dataset.open === 'true'
      toTop.dataset.show = String(pastHero && !footerIn && !menuOpen)
    }
  }
  const onScroll = () => {
    place()
    run(() => {
      frame()
      return false
    })
  }
  addEventListener('scroll', onScroll, { passive: true })
  addEventListener('resize', onScroll)
  run(() => {
    frame()
    return false
  })

  // ---- links: smooth scroll to the section; the heading is never under the header (scroll-margin in the CSS) ----
  const go = (id: string) => {
    const el = document.getElementById(id)
    if (!el) return false
    el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
    history.replaceState(null, '', `#${id}`)
    return true
  }
  document.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#"]')
    if (!a) return
    const id = a.getAttribute('href')!.slice(1)
    if (id && go(id)) {
      e.preventDefault()
      closeMenu(false)
    }
  })

  // ---- the phone menu ----
  function openMenu() {
    if (!menu || !menuBtn) return
    menu.dataset.open = 'true'
    menuBtn.setAttribute('aria-expanded', 'true')
  }
  function closeMenu(restoreFocus: boolean) {
    if (!menu || !menuBtn || menu.dataset.open !== 'true') return
    menu.dataset.open = 'false'
    menuBtn.setAttribute('aria-expanded', 'false')
    if (restoreFocus) menuBtn.focus()
  }
  menuBtn?.addEventListener('click', () => (menu?.dataset.open === 'true' ? closeMenu(true) : openMenu()))
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu?.dataset.open === 'true') {
      e.preventDefault()
      closeMenu(true)
    }
  })
  document.addEventListener('pointerdown', (e) => {
    if (menu?.dataset.open === 'true' && !(e.target as HTMLElement).closest('#menu, #menu-btn')) closeMenu(false)
  })
  // a menu that is open when focus leaves it should close, so a closed menu never keeps focusable links
  menu?.addEventListener('focusout', (e) => {
    const next = (e as FocusEvent).relatedTarget as HTMLElement | null
    if (next && !next.closest('#menu, #menu-btn')) closeMenu(false)
  })

  // ---- back to top ----
  toTop?.addEventListener('click', () => {
    scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
    brand?.focus({ preventScroll: true })
  })
}
