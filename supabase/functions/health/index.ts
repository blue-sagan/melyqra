import 'jsr:@supabase/functions-js/edge-runtime.d.ts'

const VERSION = '2026.11.26'

Deno.serve((request: Request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 })
  return new Response(JSON.stringify({ ok: true, service: 'melyqra', version: VERSION }), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
})
