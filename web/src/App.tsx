import { useEffect, useState, type ComponentType } from 'react'
import { type Core, type IndexCode, loadCore } from './data'
import { dateShort } from './lib/format'
import { scrollToHash } from './lib/hashScroll'
import { SectionIndex } from './components/SectionIndex'
import { installOpenMore } from './lib/openMore'
import { Ablation } from './views/Ablation'
import { Budget } from './views/Budget'
import { Conformance } from './views/Conformance'
import { Day } from './views/Day'
import { Replica } from './views/Replica'
import { Unseen } from './views/Unseen'
import { Verify } from './views/Verify'
import { Hero } from './views/Hero'

interface ViewProps {
  core: Core
  code: IndexCode
  onCode: (c: IndexCode) => void
  onOpenDay: (code: IndexCode, date: string) => void
  request: { code: IndexCode; date: string; nonce: number } | null
}

/** Views are numbered sections of one scrolling page; new views slot in here. */
const VIEWS: { id: string; label: string; component: ComponentType<ViewProps> }[] = [
  { id: 'rebuild', label: 'Rebuild the index', component: ({ core, code, onCode, onOpenDay }) => <Hero core={core} code={code} onCode={onCode} onOpenDay={onOpenDay} /> },
  { id: 'day', label: 'A day or a period', component: ({ core, code, onCode, request }) => <Day core={core} code={code} onCode={onCode} request={request} /> },
  { id: 'budget', label: 'How close', component: ({ core }) => <Budget core={core} /> },
  { id: 'conformance', label: 'Its own rules', component: () => <Conformance /> },
  { id: 'verify', label: 'Check it yourself', component: ({ core }) => <Verify manifest={core.manifest} /> },
  { id: 'replica', label: 'Rebuilt from scratch', component: ({ code, onCode }) => <Replica code={code} onCode={onCode} /> },
  { id: 'needs', label: 'What it needs', component: ({ code, onCode }) => <Ablation code={code} onCode={onCode} /> },
  { id: 'unseen', label: 'On new data', component: () => <Unseen /> },
]

export function App() {
  const [core, setCore] = useState<Core | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [code, setCode] = useState<IndexCode>('cmc100')
  const [request, setRequest] = useState<ViewProps['request']>(null)
  const openDay = (c: IndexCode, d: string) => {
    setCode(c)
    setRequest({ code: c, date: d, nonce: Date.now() })
    requestAnimationFrame(() => document.getElementById('day')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  useEffect(() => installOpenMore(), [])

  useEffect(() => {
    loadCore().then(setCore).catch((e: Error) => setError(e.message))
  }, [])

  useEffect(() => {
    if (core) scrollToHash()
  }, [core])

  // Sections ease in as they scroll into view (a quiet transform and opacity); under reduced motion, or without
  // IntersectionObserver, they are simply shown. The class is set here, not in the markup, so nothing is hidden before this runs.
  useEffect(() => {
    if (!core) return
    const main = document.querySelector('.page main')
    if (!main) return
    const all = () => [...main.querySelectorAll<HTMLElement>(':scope > section[id]')]
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) {
      all().forEach((e) => e.classList.add('in'))
      return
    }
    const io = new IntersectionObserver(
      (es) => es.forEach((e) => e.isIntersecting && (e.target.classList.add('in'), io.unobserve(e.target))),
      { threshold: 0.02, rootMargin: '0px 0px -6% 0px' },
    )
    const arm = (e: HTMLElement) => {
      if (e.classList.contains('reveal')) return
      e.classList.add('reveal')
      io.observe(e)
    }
    all().forEach(arm)
    // a view may swap its root element when its data arrives: arm whatever appears
    const mo = new MutationObserver(() => all().forEach(arm))
    mo.observe(main, { childList: true })
    return () => {
      io.disconnect()
      mo.disconnect()
    }
  }, [core])

  return (
    <div className="page">
      {core && <SectionIndex />}
      <main>
        {error && (
          <div className="state">
            <p className="lead">The data did not load.</p>
            <p className="small">{error}</p>
          </div>
        )}
        {!error && !core && <div className="state small">Loading&hellip;</div>}
        {core &&
          VIEWS.map(({ id, component: View }) => (
            <View key={id} core={core} code={code} onCode={setCode} onOpenDay={openDay} request={request} />
          ))}
      </main>

      {core && (
        <div className="footnote small">
          <span>Data provided by CoinMarketCap.</span>
          <span>
            Method {core.manifest.method_version} &middot; {dateShort(core.manifest.date_range[0])} to{' '}
            {dateShort(core.manifest.date_range[1])} &middot; generated {dateShort(core.manifest.generated_at)}
          </span>
        </div>
      )}
    </div>
  )
}
