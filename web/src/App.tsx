import { useEffect, useState, type ComponentType } from 'react'
import { type Core, type IndexCode, loadCore } from './data'
import { dateShort } from './lib/format'
import { scrollToHash } from './lib/hashScroll'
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

type Theme = 'auto' | 'light' | 'dark'

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    const t = document.documentElement.dataset.theme
    return t === 'light' || t === 'dark' ? t : 'auto'
  })
  const cycle = () => {
    const next: Theme = theme === 'auto' ? 'light' : theme === 'light' ? 'dark' : 'auto'
    setTheme(next)
    if (next === 'auto') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = next
    try {
      if (next === 'auto') localStorage.removeItem('heft-theme')
      else localStorage.setItem('heft-theme', next)
    } catch {
      /* storage unavailable: the choice just will not persist */
    }
  }
  return [theme, cycle]
}

export function App() {
  const [core, setCore] = useState<Core | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [theme, cycleTheme] = useTheme()
  const [code, setCode] = useState<IndexCode>('cmc100')
  const [request, setRequest] = useState<ViewProps['request']>(null)
  const openDay = (c: IndexCode, d: string) => {
    setCode(c)
    setRequest({ code: c, date: d, nonce: Date.now() })
    requestAnimationFrame(() => document.getElementById('day')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  useEffect(() => {
    loadCore().then(setCore).catch((e: Error) => setError(e.message))
  }, [])

  useEffect(() => {
    if (core) scrollToHash()
  }, [core])

  return (
    <div className="page">
      <header className="masthead">
        <div className="wordmark">
          Heft<small>Rebuilding CoinMarketCap&rsquo;s indices from CoinMarketCap&rsquo;s own data</small>
        </div>
        <nav className="masthead-tools" aria-label="Sections">
          {VIEWS.map((v, i) => (
            <a key={v.id} className="link-button" href={`#${v.id}`}>
              {String(i + 1).padStart(2, '0')} {v.label}
            </a>
          ))}
          <button className="link-button" onClick={cycleTheme} aria-label="Change colour theme">
            Theme: {theme}
          </button>
        </nav>
      </header>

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
        <footer className="footnote small">
          <span>Data provided by CoinMarketCap.</span>
          <span>
            Method {core.manifest.method_version} &middot; {dateShort(core.manifest.date_range[0])} to{' '}
            {dateShort(core.manifest.date_range[1])} &middot; generated {dateShort(core.manifest.generated_at)}
          </span>
        </footer>
      )}
    </div>
  )
}
