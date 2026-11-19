import { useEffect, useState, type ComponentType } from 'react'
import { type Core, loadCore } from './data'
import { dateShort } from './lib/format'
import { Hero } from './views/Hero'

/** Views slot in here; only the hero exists so far. */
const VIEWS: { id: string; label: string; component: ComponentType<{ core: Core }> }[] = [
  { id: 'rebuild', label: 'Rebuild the index', component: Hero },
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
  const [view] = useState(VIEWS[0].id)

  useEffect(() => {
    loadCore().then(setCore).catch((e: Error) => setError(e.message))
  }, [])

  const Active = VIEWS.find((v) => v.id === view)!.component

  return (
    <div className="page">
      <header className="masthead">
        <div className="wordmark">
          Heft<small>Rebuilding CoinMarketCap&rsquo;s indices from CoinMarketCap&rsquo;s own data</small>
        </div>
        <div className="masthead-tools">
          <button className="link-button" onClick={cycleTheme} aria-label="Change colour theme">
            Theme: {theme}
          </button>
        </div>
      </header>

      <main>
        {error && (
          <div className="state">
            <p className="lead">The data did not load.</p>
            <p className="small">{error}</p>
          </div>
        )}
        {!error && !core && <div className="state small">Loading&hellip;</div>}
        {core && <Active core={core} />}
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
