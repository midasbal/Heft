import type { Replica, ReplicaVariant, ReplicaWindow, SelectionGap } from '../generated/heft-export'

/** Selectors and labels only: every figure in section 06 is a field of replica.json. */

export const variantsFor = (r: Replica, code: string): ReplicaVariant[] => {
  const vs = r.variants.filter((v) => v.index_code === code)
  if (vs.length === 0) throw new Error(`replica.json has no variants for ${code}`)
  return vs
}

export const VARIANT_NAME: Record<string, string> = {
  pure: 'The documented rule',
  observed: 'With LEO and XMR removed',
}

/** The observed variant is an observation; its tag says so wherever it appears. */
export const VARIANT_TAG: Record<string, string> = {
  pure: 'documented rule',
  observed: 'observed, not a stated rule',
}

export const gapsFor = (r: Replica, code: string): SelectionGap[] => r.gaps.filter((g) => g.index_code === code)

/** The windows that moved the gap most, largest first. */
export const worstWindows = (v: ReplicaVariant, n: number): ReplicaWindow[] =>
  [...v.windows].sort((a, b) => Math.abs(b.gap_increment_pct) - Math.abs(a.gap_increment_pct)).slice(0, n)

/** Histogram bin labels from the exported edges (bp), the last bin open-ended. */
export const binLabels = (edges: number[]): string[] =>
  edges.map((e, i) => (i === edges.length - 1 ? `${e}+` : `${e}–${edges[i + 1]}`))
