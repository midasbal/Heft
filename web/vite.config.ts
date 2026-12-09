import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { renderChrome } from './scripts/chrome.mjs'
import { buildLandingData, renderLanding } from './scripts/landing-data.mjs'
import { buildResearchData, renderResearch } from './scripts/research-data.mjs'
import { buildDocs, renderDocsPage } from './scripts/docs.mjs'

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))

/**
 * The landing page (web/index.html) is plain HTML. This plugin fills its {{fact:...}} and {{block:...}}
 * placeholders from the committed export and offers the same data to its scripts as `virtual:landing-data`, so every
 * figure on the page passes through one function that tests/landing.test.ts holds to the export.
 */
function landing(): Plugin {
  const id = 'virtual:landing-data'
  let bundle: ReturnType<typeof buildLandingData> | null = null
  let research: ReturnType<typeof buildResearchData> | null = null
  const get = () => (bundle ??= buildLandingData(here('./public/data')))
  const getResearch = () => (research ??= buildResearchData(here('./public/data')))
  return {
    name: 'heft-landing',
    resolveId: (source) => (source === id ? `\0${id}` : null),
    load: (source) => (source === `\0${id}` ? `export default ${JSON.stringify(get().island)}` : null),
    transformIndexHtml: {
      order: 'pre',
      handler: (html, ctx) => {
        if (ctx.path === '/research/index.html') return renderResearch(renderChrome(html, 'research', getResearch().facts), getResearch())
        if (ctx.path === '/404.html') return renderChrome(html, 'notfound', get().facts)
        const page = ctx.path === '/index.html' ? 'landing' : ctx.path === '/app/index.html' ? 'app' : null
        return page ? renderLanding(renderChrome(html, page, get().facts), get()) : html
      },
    },
  }
}


/**
 * The Docs section at /docs/: one static page per topic, generated at build time from web/docs/*.md and the export (see
 * scripts/docs.mjs). The pages have no file of their own: each is a virtual HTML entry that Vite builds like any other page,
 * so every page gets a real URL (dist/docs/<topic>/index.html) and nothing is routed in the browser. The page sources are
 * also emitted as /docs/<name>.md (for "Copy Markdown") together with a prebuilt search index at /docs/search.json.
 */
function docs(): Plugin {
  const root = here('./')
  let bundle: ReturnType<typeof buildDocs> | null = null
  const get = () => (bundle ??= buildDocs(here('./public/data'), here('./docs')))
  const entry = (url: string) => `${root.replace(/\/$/, '')}${url}index.html`
  const byEntry = (id: string) => get().pages.find((p) => entry(p.url) === id)
  return {
    name: 'heft-docs',
    enforce: 'pre',
    config: () => ({
      build: { rollupOptions: { input: Object.fromEntries(get().pages.map((p) => [`docs-${p.slug || 'index'}`, entry(p.url)])) } },
    }),
    resolveId: (id) => (byEntry(id) ? id : null),
    load: (id) => {
      const p = byEntry(id)
      return p ? renderDocsPage(p, get()) : null
    },
    generateBundle() {
      for (const p of get().pages) this.emitFile({ type: 'asset', fileName: `docs/${p.file}.md`, source: p.markdown })
      this.emitFile({ type: 'asset', fileName: 'docs/search.json', source: JSON.stringify(get().search) })
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = (req.url ?? '').split('?')[0]
        if (!url.startsWith('/docs/')) return next()
        if (url === '/docs/search.json') {
          res.setHeader('content-type', 'application/json')
          return res.end(JSON.stringify(get().search))
        }
        const md = get().pages.find((p) => url === `/docs/${p.file}.md`)
        if (md) {
          res.setHeader('content-type', 'text/markdown; charset=utf-8')
          return res.end(md.markdown)
        }
        const page = get().pages.find((p) => p.url === url || p.url === `${url}/`)
        if (!page) return next()
        res.setHeader('content-type', 'text/html')
        res.end(await server.transformIndexHtml(page.url, renderDocsPage(page, get())))
      })
    },
  }
}

// base is '/' (a site root): / is the landing page, /app/ the explorer and /research/ the research page, which fetches /data/..., something a
// relative base cannot do from a sub-folder.
export default defineConfig({
  plugins: [react(), landing(), docs()],
  base: '/',
  build: {
    rollupOptions: {
      input: {
        main: here('./index.html'),
        app: here('./app/index.html'),
        research: here('./research/index.html'),
        notfound: here('./404.html'),
      },
    },
  },
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 60_000 },
})
