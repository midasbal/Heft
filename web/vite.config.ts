import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { renderChrome } from './scripts/chrome.mjs'
import { buildLandingData, renderLanding } from './scripts/landing-data.mjs'
import { buildResearchData, renderResearch } from './scripts/research-data.mjs'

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
        const page = ctx.path === '/index.html' ? 'landing' : ctx.path === '/app/index.html' ? 'app' : null
        return page ? renderLanding(renderChrome(html, page, get().facts), get()) : html
      },
    },
  }
}

// base is '/' (a site root): / is the landing page, /app/ the explorer and /research/ the research page, which fetches /data/..., something a
// relative base cannot do from a sub-folder.
export default defineConfig({
  plugins: [react(), landing()],
  base: '/',
  build: {
    rollupOptions: {
      input: {
        main: here('./index.html'),
        app: here('./app/index.html'),
        research: here('./research/index.html'),
      },
    },
  },
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 60_000 },
})
