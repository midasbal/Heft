import { useEffect, useRef, useState } from 'react'
import { UnseenView } from '../components/UnseenView'
import { loadUnseen } from '../data'
import type { UnseenData } from '../generated/heft-export'
import type { HashState } from '../lib/unseen'
import { UNSEEN_REGISTRATION_SHA256 } from '../verify/constants'

async function hashed(text: string): Promise<HashState> {
  if (!globalThis.crypto?.subtle) return { state: 'unavailable' }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return { state: hex === UNSEEN_REGISTRATION_SHA256 ? 'match' : 'differs', hex }
}

export function Unseen() {
  const [data, setData] = useState<UnseenData | null>(null)
  const [hash, setHash] = useState<HashState>({ state: 'checking' })
  const [error, setError] = useState<string | null>(null)
  const [wanted, setWanted] = useState(false)
  const root = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const el = root.current
    if (!el || wanted) return
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setWanted(true), { rootMargin: '900px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [wanted])
  useEffect(() => {
    if (!wanted) return
    loadUnseen()
      .then(async (d) => {
        setData(d)
        setHash(await hashed(d.registration.text))
      })
      .catch((e: Error) => setError(e.message))
  }, [wanted])

  return (
    <section className="hero unseen" id="unseen" aria-labelledby="unseen-title" ref={root}>
      <div className="kicker micro">
        <span>08</span>
        <span id="unseen-title">On data it had not seen</span>
      </div>
      {error && <p className="small">{error}</p>}
      {!data ? (
        <div className="small" style={{ minHeight: 420 }}>
          {wanted ? 'Loading the registered checks…' : ' '}
        </div>
      ) : (
        <UnseenView data={data} hash={hash} expected={UNSEEN_REGISTRATION_SHA256} />
      )}
    </section>
  )
}
