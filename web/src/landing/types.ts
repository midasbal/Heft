// The data the landing page shows. It is built at build time from web/public/data by scripts/landing-data.mjs,
// held to the export by tests/landing.test.ts, and reaches the page two ways: as static HTML (figures and lists)
// and as the virtual module `virtual:landing-data` (the islands that draw tiles, the ring and the bars).
export interface Tile {
  sym: string
  name: string
  weight: number
  label: string
}

export interface Bar {
  sym: string
  name: string
  bp: number
  label: string
  weightLabel: string
}

export interface LandingData {
  date: string
  dateLabel: string
  /** CMC20 on the data date, heaviest first: all 20 names have an individual weight. */
  tiles: Tile[]
  /** CMC100 on the data date: the names the export gives an individual weight, and the pooled tail. */
  ring: { named: Tile[]; pooled: { n: number; weight: number; label: string }; total: number }
  day: { date: string; label: string; bars: Bar[]; publishedMove: string; gramWeight: string; gramSupply: string }
  checks: { count: number; mb: string; phrases: { id: string; phrase: string }[] }
  unseen: { pass: number; cannot: number; pending: number; total: number; scored: string }
}

export interface LandingBundle {
  island: LandingData
  facts: Record<string, string>
  blocks: Record<string, string>
  /** sha256 of each export file read, as the manifest records it */
  sources: Record<string, string>
}
