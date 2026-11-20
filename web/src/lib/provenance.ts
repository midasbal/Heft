import type { Provenance, ResponseRef } from '../generated/heft-export'

export interface Ref {
  id: number
  ref: ResponseRef
}

export interface DaySources {
  index: Ref[]
  prices: Ref[]
}

const refOf = (prov: Provenance, id: number): Ref | null => {
  const ref = prov.responses[String(id)]
  return ref ? { id, ref } : null
}

/** The archived responses behind one index-day (index values for t-1 and t, prices for t-1 and t). */
export function daySources(prov: Provenance, code: string, date: string): DaySources | null {
  const entry = prov.dates[code]?.[date]
  if (!entry) return null
  const [indexIds, priceIds] = entry
  const resolve = (ids: number[]): Ref[] =>
    ids.map((i) => refOf(prov, i)).filter((r): r is Ref => r !== null)
  return { index: resolve(indexIds), prices: resolve(priceIds) }
}

interface Params {
  id?: string
  time_start?: string
  time_end?: string
}

const params = (ref: ResponseRef): Params => JSON.parse(ref.params_json) as Params
const day = (iso: string): string => iso.slice(0, 10)

/** Index history windows include their start day. */
export function indexResponseFor(sources: DaySources, date: string): Ref | null {
  return (
    sources.index.find((r) => {
      const p = params(r.ref)
      return p.time_start != null && p.time_end != null && day(p.time_start) <= date && date <= day(p.time_end)
    }) ?? null
  )
}

/**
 * The price response holding an asset's quote on a date. Daily quote windows EXCLUDE their
 * start day (see heft-notes/05), so the window is (time_start, time_end].
 */
export function priceResponseFor(sources: DaySources, assetId: number, date: string): Ref | null {
  return (
    sources.prices.find((r) => {
      const p = params(r.ref)
      if (p.id == null || p.time_start == null || p.time_end == null) return false
      return (
        p.id.split(',').includes(String(assetId)) && day(p.time_start) < date && date <= day(p.time_end)
      )
    }) ?? null
  )
}

export const indexFieldPath = (date: string, assetId: number, field: string): string =>
  `data[update_time = ${date}T00:00:00.000Z].constituents[id = ${assetId}].${field}`

export const indexValuePath = (date: string): string => `data[update_time = ${date}T00:00:00.000Z].value`

export const priceFieldPath = (assetId: number, date: string, field: string): string =>
  `data["${assetId}"].quotes[timestamp = ${date}T00:00:00.000Z].quote.USD.${field}`

export function previousDate(dates: string[], date: string): string | null {
  const i = dates.indexOf(date)
  return i > 0 ? dates[i - 1] : null
}

export const shortHash = (h: string): string => `${h.slice(0, 10)}…`
