import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// `xfwd` passes on the address the browser used, which the API needs to build OAuth links.
const toApi = { target: process.env.API_PROXY_TARGET ?? 'http://localhost:3000', xfwd: true }

export default defineConfig({
  plugins: [
    // Must run before the React plugin so route files are transformed first.
    tanstackRouter({ target: 'react', autoCodeSplitting: true }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Libraries every page needs. They change far less often than Sprout, so browsers can keep them
            // when it is updated.
            { name: 'vendor', test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler|@tanstack|@radix-ui|@floating-ui|motion|motion-dom|motion-utils|framer-motion)[\\/]/, minShareCount: 4, priority: 1 },
            // Buttons, menus, icons and the like, which most pages share. Left alone they become dozens of
            // files of a few hundred bytes, each a request of its own.
            { name: 'ui', test: /[\\/]src[\\/](?:components[\\/](?:ui|shell|settings|page)|hooks|lib)[\\/]|[\\/]core-free-icons[\\/]/, minShareCount: 4 },
            // What every route says about itself, without the pages, which are marked with a query.
            { name: 'routes', test: /[\\/]src[\\/]routes[\\/][^?]*$/ },
          ],
        },
      },
    },
  },
  server: {
    // Bind to all interfaces so the dev server is reachable from outside its container.
    host: true,
    port: 5173,
    // Forward API calls to the backend, so the browser sees a single origin and cookies just work.
    proxy: {
      '/api': toApi,
      // OAuth discovery documents for apps that connect to the MCP server.
      '/.well-known': toApi,
    },
  },
})
