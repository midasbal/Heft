import { easeCubicInOut } from 'd3'
import { type RefObject, useEffect, useRef, useState } from 'react'

/** Track an element's width. */
export function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setWidth(Math.floor(el.getBoundingClientRect().width))
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return width
}

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Tween a numeric series toward `target` so a layer change reads as the line snapping. */
export function useTween(target: (number | null)[], ms = 560): (number | null)[] {
  const [value, setValue] = useState(target)
  const shown = useRef(target)
  useEffect(() => {
    const from = shown.current
    if (ms === 0 || prefersReducedMotion() || from.length !== target.length) {
      shown.current = target
      setValue(target)
      return
    }
    const start = performance.now()
    let raf = 0
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ms)
      const e = easeCubicInOut(t)
      const next = target.map((b, i) => {
        const a = from[i]
        return a == null || b == null ? b : a + (b - a) * e
      })
      shown.current = t < 1 ? next : target
      setValue(shown.current)
      if (t < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [target, ms])
  return value
}

/** Like useWidth, but for an element that mounts later (use as a callback ref's state). */
export function useElementWidth(el: HTMLElement | null): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!el) return
    const update = () => setWidth(Math.floor(el.getBoundingClientRect().width))
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return width
}
