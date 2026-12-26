/// <reference types="vitest" />
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv, type Plugin, type PreviewServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'

import { routeRequest, STATIC_PAGES } from './server/router.js'

/** O Vite carrega as rotas no processo Node, sem enviá-las ao bundle do navegador. */
function mountRoutes(server: ViteDevServer | PreviewServer) {
  const keys = [
    'DUFFEL_ACCESS_TOKEN', 'SEATS_AERO_API_KEY', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY',
    'ENGINE_URL', 'ENGINE_API_KEY', 'ENGINE_USER_HMAC_KEY',
  ]
  const env = loadEnv(server.config.mode, server.config.envDir, keys)
  for (const key of keys) {
    if (env[key]) process.env[key] ??= env[key]
  }
  server.middlewares.use((req, res, next) => {
    routeRequest(req, res, (path, query) => {
      if (Object.hasOwn(STATIC_PAGES, path)) req.url = STATIC_PAGES[path] + query
      next()
    }).catch(next)
  })
}

const routes: Plugin = {
  name: 'celestia:routes',
  configureServer: mountRoutes,
  configurePreviewServer: mountRoutes,
}

const page = (file: string) => fileURLToPath(new URL(file, import.meta.url))

export default defineConfig({
  plugins: [react(), routes],
  server: {
    host: '127.0.0.1',
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        main: page('./index.html'),
        privacidade: page('./privacidade.html'),
      },
    },
  },
  test: {
    // Server code and pure logic run in node; component tests opt into the
    // browser DOM with a `// @vitest-environment jsdom` first-line comment.
    environment: 'node',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'server/**/*.test.ts', 'api/**/*.test.ts'],
  },
})
