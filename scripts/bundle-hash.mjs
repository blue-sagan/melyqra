// Canonical-AST hash shared by scripts/bundle-functions.mjs and its tests.
import { createHash } from 'node:crypto'
import * as acorn from 'acorn'

export const ACORN_VERSION = '8.19.0'
if (acorn.version !== ACORN_VERSION) throw new Error(`acorn ${ACORN_VERSION} required (have ${acorn.version})`)

// Embedded verbatim (via toString) in every deployed bundle — keep it
// dependency-free and deterministic.
export function __melyqra_canon(node) {
  if (Array.isArray(node)) return node.map(__melyqra_canon)
  if (typeof node === 'bigint') return `${node}n`
  if (!node || typeof node !== 'object') return node
  const out = {}
  for (const key of Object.keys(node).sort()) {
    if (key === 'start' || key === 'end' || key === 'raw' || key === 'loc' || key === 'range') continue
    if (key === 'value' && node.type === 'Literal' && node.regex) continue
    out[key] = __melyqra_canon(node[key])
  }
  return out
}

export function astSha256(mainSource) {
  const program = acorn.parse(mainSource, { ecmaVersion: 'latest', sourceType: 'script' })
  return createHash('sha256').update(JSON.stringify(__melyqra_canon(program.body[0])), 'utf8').digest('hex')
}
