import type {
  Ablation,
  Boundaries,
  Budget,
  Conformance,
  Replica,
  Rounding,
  Headlines,
  IndexAttribution,
  IndexSeries,
  Manifest,
  Provenance,
  Rebalances,
  SupplyEvents,
  UnseenData,
} from './generated/heft-export'

export type IndexCode = 'cmc100' | 'cmc20'

export interface Core {
  manifest: Manifest
  headlines: Headlines
  events: SupplyEvents
  rebalances: Rebalances
}

const base = import.meta.env.BASE_URL

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${base}data/${path}`)
  if (!res.ok) {
    throw new Error(
      `Could not load data/${path} (${res.status}). Run \`heft export\`, then \`npm run copy-data\`.`,
    )
  }
  return (await res.json()) as T
}

export async function loadCore(): Promise<Core> {
  const [manifest, headlines, events, rebalances] = await Promise.all([
    get<Manifest>('manifest.json'),
    get<Headlines>('headlines.json'),
    get<SupplyEvents>('supply_events.json'),
    get<Rebalances>('rebalances.json'),
  ])
  if (manifest.schema_version !== 1) {
    throw new Error(`Unsupported export schema_version ${manifest.schema_version}`)
  }
  return { manifest, headlines, events, rebalances }
}

const seriesCache = new Map<IndexCode, Promise<IndexSeries>>()
export function loadSeries(code: IndexCode): Promise<IndexSeries> {
  let p = seriesCache.get(code)
  if (!p) {
    p = get<IndexSeries>(`series/${code}.json`)
    seriesCache.set(code, p)
  }
  return p
}

const attributionCache = new Map<IndexCode, Promise<IndexAttribution>>()
export function loadAttribution(code: IndexCode): Promise<IndexAttribution> {
  let p = attributionCache.get(code)
  if (!p) {
    p = get<IndexAttribution>(`attribution/${code}.json`)
    attributionCache.set(code, p)
  }
  return p
}

let provenance: Promise<Provenance> | null = null
export function loadProvenance(): Promise<Provenance> {
  provenance ??= get<Provenance>('provenance.json')
  return provenance
}

let budget: Promise<Budget> | null = null
export function loadBudget(): Promise<Budget> {
  budget ??= get<Budget>('budget.json')
  return budget
}

let conformance: Promise<Conformance> | null = null
export function loadConformance(): Promise<Conformance> {
  conformance ??= get<Conformance>('conformance.json')
  return conformance
}

let replica: Promise<Replica> | null = null
export function loadReplica(): Promise<Replica> {
  replica ??= get<Replica>('replica.json')
  return replica
}

let ablation: Promise<Ablation> | null = null
export function loadAblation(): Promise<Ablation> {
  ablation ??= get<Ablation>('ablation.json')
  return ablation
}

let boundaries: Promise<Boundaries> | null = null
export function loadBoundaries(): Promise<Boundaries> {
  boundaries ??= get<Boundaries>('boundaries.json')
  return boundaries
}

let rounding: Promise<Rounding> | null = null
export function loadRounding(): Promise<Rounding> {
  rounding ??= get<Rounding>('rounding.json')
  return rounding
}

let unseen: Promise<UnseenData> | null = null
export function loadUnseen(): Promise<UnseenData> {
  unseen ??= get<UnseenData>('unseen.json')
  return unseen
}
