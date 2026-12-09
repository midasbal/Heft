export interface ResearchBundle {
  facts: Record<string, string>
  blocks: Record<string, string>
  topics: { id: string; no: string; short: string; title: string; figureText: string }[]
}
export const TOPICS: { id: string; no: string; short: string; title: string }[]
export function buildResearchData(dataDir: string): ResearchBundle
export function renderResearch(html: string, bundle: { facts: Record<string, string>; blocks: Record<string, string> }): string
