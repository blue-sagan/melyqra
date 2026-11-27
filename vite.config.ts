import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Allow the sandboxed preview proxy (…-<id>.e2b.app) to reach the dev
    // server. Production builds on Netlify are unaffected.
    allowedHosts: ['.e2b.app'],
  },
})
