import type { Replica, ReplicaVariant, ReplicaWindow, SelectionGap } from '../generated/heft-export'

/** Selectors and labels. Section 06's computed figures are fields of replica.json. Written out by hand, and so
 *  not read from it: the tag-audit counts in views/Replica.tsx and the FETCHED_NOT_HELD list below. */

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

/**
 * Of the names fetched for the replica, those it holds under NEITHER pairing. replica.json does not list every
 * basket, so this cannot be read from the export: tests/test_replica.py rebuilds every variant under both
 * pairings and fails if the list is no longer exactly right.
 */
export const FETCHED_NOT_HELD: readonly string[] = ['GMX']

export const fetchedNames = (r: Replica): { held: string[]; notHeld: string[] } => {
  const names = r.ingested_for_replica.map((n) => n.symbol ?? `asset ${n.asset_id}`)
  return {
    held: names.filter((n) => !FETCHED_NOT_HELD.includes(n)),
    notHeld: names.filter((n) => FETCHED_NOT_HELD.includes(n)),
  }
}
