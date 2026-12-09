// The FAQ accordion: each question is a button with aria-expanded and aria-controls, each answer a labelled
// region. Enter and Space (native to a button) open and close; the arrow keys, Home and End move between questions.
export function initFaq(): void {
  const list = document.querySelector<HTMLElement>('[data-faq]')
  if (!list) return
  const buttons = [...list.querySelectorAll<HTMLButtonElement>('button[aria-controls]')]
  const toggle = (b: HTMLButtonElement) => {
    const open = b.getAttribute('aria-expanded') !== 'true'
    b.setAttribute('aria-expanded', String(open))
    document.getElementById(b.getAttribute('aria-controls')!)?.setAttribute('data-open', String(open))
  }
  buttons.forEach((b) => {
    b.addEventListener('click', () => toggle(b))
    b.addEventListener('keydown', (e) => {
      const i = buttons.indexOf(b)
      const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : -1
      if (to < 0) return
      e.preventDefault()
      buttons[(to + buttons.length) % buttons.length].focus()
    })
  })
}
