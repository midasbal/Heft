import type * as PlotNS from '@observablehq/plot'
import { type DependencyList, type MutableRefObject, useEffect, useRef } from 'react'

type PlotModule = typeof PlotNS

/** Mount an Observable Plot figure into a div, rebuilding it when `deps` change. */
export function usePlot(
  build: (Plot: PlotModule) => Element | null,
  deps: DependencyList,
): MutableRefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    let cancelled = false
    void import('@observablehq/plot').then((Plot) => {
      if (cancelled || !ref.current) return
      const el = build(Plot)
      ref.current.replaceChildren(...(el ? [el] : []))
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return ref
}
