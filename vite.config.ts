import { execFileSync } from 'node:child_process'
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

// Release id attached to browser error reports (first-party error tracking).
function releaseId(): string {
  const fromCi = process.env.GITHUB_SHA ?? process.env.WORKERS_CI_COMMIT_SHA ?? process.env.CF_PAGES_COMMIT_SHA
  if (fromCi) return fromCi.slice(0, 12)
  try { return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim() } catch { return 'dev' }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), stampServiceWorker()],
  define: { __APP_RELEASE__: JSON.stringify(releaseId()) },
  server: {
    // Allow the sandboxed preview proxy (…-<id>.e2b.app) to reach the dev
    // server. Production builds are unaffected.
    allowedHosts: ['.e2b.app'],
  },
})
