export interface DocsPage {
  slug: string
  file: string
  group: number
  title: string
  lead: string
  url: string
  n: number
  html: string
  headings: { level: number; text: string; id: string }[]
  related: string[]
  markdown: string
  source: string
}
export interface DocsBundle {
  pages: DocsPage[]
  search: { t: string; g: string; u: string; h: { x: string; i: string }[] }[]
  facts: Record<string, string>
}
export const GROUPS: string[]
export const GITHUB: string
export const PAGES: { slug: string; file: string; group: number; title: string; lead: string }[]
export function urlOf(p: { slug: string }): string
export function sourceUrl(p: { file: string }): string
export function docsFacts(dataDir: string): Record<string, string>
export function fillFacts(md: string, facts: Record<string, string>): string
export function plainMarkdown(page: { title: string; lead: string }, filled: string): string
export function buildDocs(dataDir: string, docsDir: string): DocsBundle
export function renderDocsPage(page: DocsPage, bundle: DocsBundle): string
