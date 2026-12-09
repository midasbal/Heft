// The Docs pages: the shared header, a quick search (Ctrl K) over a prebuilt index, the "On this page" scroll spy, the phone
// menu for the sidebar, "Copy Markdown", and the quiet reveal. Nothing is fetched when a page loads: the search index and the
// page source are fetched, from this site, only when you open the search or press Copy Markdown.
import { initReveal } from '../landing/reveal'
import { run } from '../shared/loop'
import { initHeader } from '../shared/header'
import './docs.css'

initReveal()
initHeader()

// ---- On this page: the current heading is marked ----
const tocLinks = [...document.querySelectorAll<HTMLAnchorElement>('[data-toc]')]
const heads = tocLinks.map((a) => document.getElementById(a.dataset.toc!)).filter((e): e is HTMLElement => !!e)
let current = ''
const spy = () => {
  const line = innerHeight * 0.3
  let id = heads[0]?.id ?? ''
  for (const h of heads) if (h.getBoundingClientRect().top <= line) id = h.id
  if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4 && heads.length) id = heads[heads.length - 1].id
  if (id === current) return
  current = id
  for (const a of tocLinks) a.dataset.toc === id ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')
}
if (heads.length) {
  const tick = () => run(() => (spy(), false))
  addEventListener('scroll', tick, { passive: true })
  addEventListener('resize', tick)
  tick()
}

// ---- the sidebar as a menu on a phone ----
const side = document.getElementById('d-side')!
const bar = document.getElementById('d-menubar') as HTMLButtonElement
const setSide = (open: boolean) => {
  side.dataset.open = String(open)
  bar.setAttribute('aria-expanded', String(open))
}
bar.addEventListener('click', () => setSide(side.dataset.open !== 'true'))
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && side.dataset.open === 'true' && !document.getElementById('d-dialog')) {
    setSide(false)
    bar.focus()
  }
})
side.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('.d-nav a')) setSide(false)
})

// ---- Copy Markdown ----
const copy = document.getElementById('d-copy') as HTMLButtonElement
const status = document.getElementById('d-status')!
copy.addEventListener('click', async () => {
  try {
    const text = await (await fetch(document.body.dataset.docsMd!)).text()
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const t = document.createElement('textarea')
      t.value = text
      t.setAttribute('readonly', '')
      t.style.cssText = 'position:fixed;opacity:0'
      document.body.append(t)
      t.select()
      document.execCommand('copy')
      t.remove()
    }
    status.textContent = 'Copied'
  } catch {
    status.textContent = 'Could not copy'
  }
  setTimeout(() => (status.textContent = ''), 2400)
})

// ---- search: page titles and headings, from a prebuilt index ----
interface Entry { t: string; g: string; u: string; h: { x: string; i: string }[] }
interface Hit { title: string; sub: string; url: string; score: number }
let index: Entry[] | null = null
let dialog: HTMLElement | null = null
let opener: HTMLElement | null = null

const rank = (q: string): Hit[] => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const hits: Hit[] = []
  for (const e of index ?? []) {
    const t = e.t.toLowerCase()
    const tScore = words.every((w) => t.includes(w)) ? (t.startsWith(words[0]) ? 3 : 2) : 0
    if (tScore) hits.push({ title: e.t, sub: e.g, url: e.u, score: tScore })
    for (const h of e.h) {
      const x = h.x.toLowerCase()
      if (words.every((w) => x.includes(w) || t.includes(w)) && words.some((w) => x.includes(w))) hits.push({ title: h.x, sub: `${e.t} · ${e.g}`, url: `${e.u}#${h.i}`, score: 1 })
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 12)
}

async function openSearch() {
  if (dialog) return
  opener = document.activeElement as HTMLElement
  const d = document.createElement('div')
  d.id = 'd-dialog'
  d.className = 'sd'
  d.setAttribute('role', 'dialog')
  d.setAttribute('aria-modal', 'true')
  d.setAttribute('aria-label', 'Search the docs')
  d.innerHTML = '<div class="sd-box"><input id="sd-in" type="search" placeholder="Search page titles and headings" autocomplete="off" aria-controls="sd-list" aria-label="Search the docs" /><ul id="sd-list" class="sd-list" role="listbox" aria-label="Results"></ul><p class="sd-foot small">Up and down to choose, Enter to open, Esc to close</p></div>'
  document.body.append(d)
  dialog = d
  const input = d.querySelector<HTMLInputElement>('#sd-in')!
  const list = d.querySelector<HTMLUListElement>('#sd-list')!
  let hits: Hit[] = []
  let sel = 0
  const draw = () => {
    list.innerHTML = hits.length
      ? hits.map((h, i) => `<li role="option" id="sd-${i}" aria-selected="${i === sel}"><a href="${h.url}"><span class="sd-t"></span><span class="sd-s small"></span></a></li>`).join('')
      : `<li class="sd-none small">${input.value.trim() ? 'No page or heading matches.' : 'Type to search.'}</li>`
    list.querySelectorAll('li[role=option]').forEach((li, i) => {
      li.querySelector('.sd-t')!.textContent = hits[i].title
      li.querySelector('.sd-s')!.textContent = hits[i].sub
    })
    input.setAttribute('aria-activedescendant', hits.length ? `sd-${sel}` : '')
  }
  const update = () => {
    hits = input.value.trim() ? rank(input.value) : []
    sel = 0
    draw()
  }
  input.addEventListener('input', update)
  d.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (hits.length) sel = (sel + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length
      draw()
    } else if (e.key === 'Enter' && hits[sel]) {
      e.preventDefault()
      location.href = hits[sel].url
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeSearch()
    }
  })
  d.addEventListener('pointerdown', (e) => {
    if (e.target === d) closeSearch()
  })
  draw()
  input.focus()
  if (!index) {
    try {
      index = (await (await fetch(document.body.dataset.docsIndex!)).json()) as Entry[]
    } catch {
      index = []
    }
    update()
  }
}
function closeSearch() {
  dialog?.remove()
  dialog = null
  opener?.focus()
}
document.getElementById('d-search')!.addEventListener('click', () => void openSearch())
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    dialog ? closeSearch() : void openSearch()
  }
})
