import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

const page = (p: string) => fileURLToPath(new URL(p, import.meta.url))

// base is '/' (a site root): the explorer lives at /app/ and fetches /data/..., which a relative base cannot do from a
// sub-folder. / is still the explorer until the landing page replaces it.
export default defineConfig({
  plugins: [react()],
  base: '/',
  build: {
    rollupOptions: {
      input: {
        main: page('./index.html'),
        app: page('./app/index.html'),
        design: page('./design/index.html'),
      },
    },
  },
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 60_000 },
})
