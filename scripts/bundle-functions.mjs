#!/usr/bin/env node
// Builds self-contained, verifiable single-file bundles of the Supabase Edge
// Functions for deployment paths that accept only one source file (e.g. the
// Supabase Management API / dashboard editor), as an alternative to
// `supabase functions deploy`.
//
// Each bundle:
//   * inlines all local modules (deno bundle --minify); `npm:` stays external
//     and is resolved by the Supabase runtime;
//   * drops the types-only `jsr:@supabase/functions-js/edge-runtime.d.ts` import;
//   * wraps the code in `async function __melyqra_main(__serve){...}` and serves
//     `GET /<fn>/__build` -> { commit, astSha256 }. astSha256 is computed inside
//     the running function from `__melyqra_main.toString()`: the source is
//     parsed with acorn and the ESTree is canonicalised (positions, raw
//     spellings and parentheses dropped; every identifier, operator, string,
//     number and regex kept) before hashing. Supabase re-emits deployed JS
//     through its compiler (whitespace/parentheses change), so a text hash can
//     never match — but the AST is invariant under re-emission and changes on
//     any real code difference. A matching astSha256 proves the deployed
//     program is the one built here.
//
// Usage: node scripts/bundle-functions.mjs [outDir=/tmp/melyqra-bundles] [fn ...]

import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { ACORN_VERSION, __melyqra_canon, astSha256 } from './bundle-hash.mjs'

const root = new URL('..', import.meta.url).pathname
const functionsDir = join(root, 'supabase/functions')
const [outDir = '/tmp/melyqra-bundles', ...only] = process.argv.slice(2)
mkdirSync(outDir, { recursive: true })

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const dirty = execFileSync('git', ['status', '--porcelain', '--', 'supabase/functions'], { cwd: root, encoding: 'utf8' }).trim()
const label = dirty ? `${commit}-dirty` : commit

const names = readdirSync(functionsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_') && existsSync(join(functionsDir, entry.name, 'index.ts')))
  .map((entry) => entry.name)
  .filter((name) => only.length === 0 || only.includes(name))
  .sort()

const manifest = {}
for (const name of names) {
  const raw = join(outDir, `${name}.raw.js`)
  execFileSync('npx', ['--yes', 'deno@2.9.6', 'bundle', '--config', 'deno.check.json', '--minify',
    '--external', 'npm:*', '--external', 'jsr:*', '-o', raw, `${name}/index.ts`], { cwd: functionsDir, stdio: 'pipe' })
  let code = readFileSync(raw, 'utf8').trim()
  code = code.replace('import"jsr:@supabase/functions-js/edge-runtime.d.ts";', '')

  const imports = []
  code = code.replace(/import\{[^}]*\}from"npm:[^"]+";/g, (statement) => { imports.push(statement); return '' })
  if ((code.match(/Deno\.serve\(/g) ?? []).length !== 1) throw new Error(`${name}: expected exactly one Deno.serve call`)
  if (/(^|[^.\w])import[\s{("]/.test(code.replace(/import\.meta/g, ''))) throw new Error(`${name}: unexpected remaining import`)
  code = code.replace('Deno.serve(', '__serve(')

  const main = `async function __melyqra_main(__serve){${code}}`
  const expected = astSha256(main)
  const footer = [
    __melyqra_canon.toString(),
    'let __melyqra_hash;',
    'function __melyqra_build(){return __melyqra_hash??=crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(__melyqra_canon(__melyqra_acorn.parse(__melyqra_main.toString(),{ecmaVersion:"latest",sourceType:"script"}).body[0])))).then(b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,"0")).join(""))}',
    `__melyqra_main(h=>Deno.serve(async(r,i)=>new URL(r.url).pathname.endsWith("/__build")?new Response(JSON.stringify({fn:${JSON.stringify(name)},commit:${JSON.stringify(label)},astSha256:await __melyqra_build()}),{headers:{"content-type":"application/json","cache-control":"no-store"}}):h(r,i)));`,
  ].join('\n')
  imports.push(`import*as __melyqra_acorn from"npm:acorn@${ACORN_VERSION}";`)
  const bundle = `${imports.join('\n')}\n${main}\n${footer}\n`
  writeFileSync(join(outDir, `${name}.js`), bundle)
  manifest[name] = { astSha256: expected, bytes: Buffer.byteLength(bundle) }
}

writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ commit: label, functions: manifest }, null, 2) + '\n')
console.log(JSON.stringify({ commit: label, outDir, functions: manifest }, null, 2))
