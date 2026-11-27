import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { withClerkAuth, jsonResponse, corsHeaders, routeSegments } from '../_shared/context.mjs'
import { toPaymentsCsv, validateExportRange } from '../_shared/csv-export.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const MAX_ROWS = 5000

// GET /reports-export/export?from=YYYY-MM-DD&to=YYYY-MM-DD
// Bounded (both dates required, <= 31 days, <= 5000 rows), phone numbers
// masked, cells hardened against spreadsheet formula injection.
async function handle(request: Request, ctx: { context: { merchantId: string; clerkUserId: string; can: (permission: string) => boolean }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  const parts = routeSegments(request, 'reports-export')
  if (request.method !== 'GET' || parts.length !== 1 || parts[0] !== 'export') {
    return jsonResponse(404, { error: 'not_found' }, origin, allowedOrigins)
  }
  if (!context.can('reports:export')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)

  const url = new URL(request.url)
  const range = validateExportRange(url.searchParams.get('from'), url.searchParams.get('to'))
  if (!range.ok) return jsonResponse(422, { error: range.error }, origin, allowedOrigins)

  const { data, error } = await db
    .from('payments')
    .select('id, created_at, status, amount, currency, merchant_reference, account_reference, phone, mpesa_receipt, settlement_id')
    .eq('merchant_id', context.merchantId)
    .gte('created_at', `${range.from}T00:00:00Z`)
    .lte('created_at', `${range.to}T23:59:59.999Z`)
    .order('created_at', { ascending: false })
    .limit(MAX_ROWS + 1)
  if (error) return jsonResponse(503, { error: 'export_unavailable' }, origin, allowedOrigins)

  const rows = data ?? []
  const truncated = rows.length > MAX_ROWS
  const headers = new Headers(corsHeaders(origin, allowedOrigins))
  headers.set('content-type', 'text/csv; charset=utf-8')
  headers.set('content-disposition', `attachment; filename="melyqra-payments-${range.from}-to-${range.to}.csv"`)
  headers.set('cache-control', 'no-store')
  headers.set('x-melyqra-truncated', truncated ? 'true' : 'false')
  headers.set('access-control-expose-headers', 'content-disposition, x-melyqra-truncated')
  return new Response(toPaymentsCsv(rows.slice(0, MAX_ROWS)), { status: 200, headers })
}

const clerkRoute = withClerkAuth(handle, { requirePermission: 'reports:export' })
Deno.serve((request: Request) => clerkRoute(request, { db }))
