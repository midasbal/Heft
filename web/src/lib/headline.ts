import type {
  Decomposition,
  Headlines,
  ReconciliationHeadline,
  SupplyTailwind,
} from '../../../contract/heft-export'

export interface HeadlineSet {
  full: Decomposition
  last12: Decomposition
  rec: ReconciliationHeadline
  tailwind: SupplyTailwind
}

/** Pick the headline records for one index. Throws if the export lacks one, never guesses. */
export function headlineFor(h: Headlines, indexCode: string): HeadlineSet {
  const dec = (window: string): Decomposition => {
    const d = h.decompositions.find((x) => x.index_code === indexCode && x.window === window)
    if (!d) throw new Error(`headlines.json has no ${window} decomposition for ${indexCode}`)
    return d
  }
  const rec = h.reconciliation.find((x) => x.index_code === indexCode)
  const tailwind = h.supply_tailwind.find((x) => x.index_code === indexCode)
  if (!rec || !tailwind) throw new Error(`headlines.json is incomplete for ${indexCode}`)
  return { full: dec('full'), last12: dec('last_12m'), rec, tailwind }
}

export const INDEX_LABEL: Record<string, string> = { cmc100: 'CMC100', cmc20: 'CMC20' }
