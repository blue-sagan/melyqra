import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// Stamps dist/sw.js with a hash of the emitted bundle so each deploy gets its
// own cache and the previous one is cleaned up on activate.
function stampServiceWorker(): Plugin {
  let outDir = 'dist'
  return {
    name: 'melyqra-stamp-sw',
    apply: 'build',
    configResolved(config) { outDir = config.build.outDir },
    writeBundle(_options, bundle) {
      const file = join(outDir, 'sw.js')
      if (!existsSync(file)) return
      const version = createHash('sha256').update(Object.keys(bundle).sort().join('\n')).digest('hex').slice(0, 12)
      const source = readFileSync(file, 'utf8')
      if (!source.includes('__MELYQRA_SW_VERSION__')) throw new Error('sw.js is missing the version placeholder')
      writeFileSync(file, source.replaceAll('__MELYQRA_SW_VERSION__', version))
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), stampServiceWorker()],
  server: {
    // Allow the sandboxed preview proxy (…-<id>.e2b.app) to reach the dev
    // server. Production builds are unaffected.
    allowedHosts: ['.e2b.app'],
  },
})
