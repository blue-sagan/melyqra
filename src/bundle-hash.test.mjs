import test from 'node:test'
import assert from 'node:assert/strict'
import { astSha256, __melyqra_canon } from '../scripts/bundle-hash.mjs'

// What the bundler emits (minified) …
const built = 'async function __melyqra_main(__serve){var a=1;__serve(e=>new Response(JSON.stringify({a})));}'
// … and the exact text Supabase's runtime returned for it from
// __melyqra_main.toString() after deploy (captured from the live deploy-probe).
const reemitted = 'async function __melyqra_main(__serve) {\n  var a = 1;\n  __serve((e)=>new Response(JSON.stringify({\n      a\n    })));\n}'

test('AST hash is invariant under Supabase re-emission', () => {
  assert.notEqual(built, reemitted)
  assert.equal(astSha256(built), astSha256(reemitted))
})

test('AST hash ignores literal spelling but not literal value', () => {
  const f = (body) => `async function __melyqra_main(__serve){${body}}`
  assert.equal(astSha256(f('var a="x",b=1e3,c=/a+/g;')), astSha256(f("var a='x',b=1000,c=/a+/g;")))
  assert.notEqual(astSha256(f('var a="x";')), astSha256(f('var a="y";')))
  assert.notEqual(astSha256(f('var c=/a+/g;')), astSha256(f('var c=/a+/i;')))
  assert.notEqual(astSha256(f('var n=1n;')), astSha256(f('var n=2n;')))
})

test('AST hash detects any code change', () => {
  assert.notEqual(astSha256(built), astSha256(built.replace('var a=1', 'var a=2')))
  assert.notEqual(astSha256(built), astSha256(built.replace('e=>', 'async e=>')))
  assert.notEqual(astSha256(built), astSha256(built.replace('JSON.stringify', 'String')))
})

test('canonicaliser embedded in bundles is self-contained', () => {
  const src = __melyqra_canon.toString()
  assert.doesNotThrow(() => new Function(`${src}; return __melyqra_canon`))
  assert.doesNotMatch(src, /\b(import|require|acorn|createHash)\b/)
})
