import type { Conformance, ConformanceRow, IntradayWindow } from '../generated/heft-export'

/** Selectors and labels only: section 04's measured figures are fields of conformance.json. Dates and facts
 *  about CoinMarketCap's methodology in the page copy are written out by hand. */

export const RESULT_LABEL: Record<string, string> = { pass: 'Pass', partial: 'Partial', mismatch: 'Mismatch' }
export const RESULT_GLYPH: Record<string, string> = { pass: '✓', partial: '◐', mismatch: '✕' }
export const LABEL_TEXT: Record<string, string> = {
  documented: 'Documented rule, tested',
  observed: 'Observed, not a stated rule',
  inferred: 'Inferred',
}

export const rowById = (c: Conformance, id: string): ConformanceRow => {
  const r = c.rows.find((x) => x.id === id)
  if (!r) throw new Error(`conformance.json has no row ${id}`)
  return r
}

/** The two names the published CMC20 omits. Found by asset id: a ticker can be renamed; the text is only a label. */
export const CMC20_OMISSIONS = [
  { id: 3957, symbol: 'LEO' },
  { id: 328, symbol: 'XMR' },
] as const

/** Rule names that miss the CMC20 selection, with the dates they miss on (positions for a strip). */
export function missesById(c: Conformance, code: string, assets: readonly { id: number; symbol: string }[]) {
  const sel = c.selection.find((s) => s.index_code === code)
  if (!sel) throw new Error(`no selection evidence for ${code}`)
  return assets.map(({ id, symbol }) => ({
    symbol,
    dates: sel.dates.filter((d) => d.missed.some((m) => m.asset_id === id)).map((d) => d.date),
    total: sel.recurring_misses.find((m) => m.asset_id === id)?.dates_missing ?? 0,
  }))
}

export const selectionDates = (c: Conformance, code: string): string[] =>
  (c.selection.find((s) => s.index_code === code)?.dates ?? []).map((d) => d.date)

/** The times at which the published constituents change in a 5-minute window (same rule as the export). */
export const changeTimes = (w: IntradayWindow): string[] =>
  w.points
    .filter((p) => p.entered.length > 0 || p.exited.length > 0 || (p.units_changed_share ?? 0) > 0.5)
    .map((p) => p.time)

/** Minutes from 00:00 UTC for a HH:MM:SS row time, for plotting. */
export const minutesFromMidnight = (time: string): number => {
  const [h, m] = time.split(':').map(Number)
  return h >= 12 ? (h - 24) * 60 + m : h * 60 + m
}

/** The half-year table of how each pairing fits the published baskets (computed in the export). */
export const periodsFor = (c: Conformance, code: string) => c.pairing_comparison.periods.filter((p) => p.index_code === code)

export const comparisonSelection = (c: Conformance, code: string) => {
  const sel = c.pairing_comparison.selection.find((x) => x.index_code === code)
  if (!sel) throw new Error(`conformance.json has no comparison selection for ${code}`)
  return sel
}
