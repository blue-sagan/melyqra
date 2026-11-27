import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { withClerkAuth, jsonResponse } from '../_shared/context.mjs'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
const backendSecretKey = secretKeys.default
if (!supabaseUrl || !backendSecretKey) throw new Error('Missing backend configuration')

const db = createClient(supabaseUrl, backendSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return ''
  const text = String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return 'id,merchant_reference,amount,currency,status,phone,account_reference,created_at\n'
  const headers = Object.keys(rows[0])
  const lines = rows.map((row) => headers.map((header) => csvEscape(row[header])).join(','))
  return [headers.join(','), ...lines].join('\n') + '\n'
}

async function handle(request: Request, ctx: { context: { merchantId: string; clerkUserId: string; can: (permission: string) => boolean }; origin: string | null; allowedOrigins: string[] }) {
  const { context, origin, allowedOrigins } = ctx
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.pathname.replace(/^\/+|\/+$/g, '').split('/')[1] !== 'export') {
    return jsonResponse(405, { error: 'method_not_allowed' }, origin, allowedOrigins)
  }
  if (!context.can('reports:export')) return jsonResponse(403, { error: 'insufficient_permission' }, origin, allowedOrigins)

  const from = url.searchParams.get('from')
  const to = url.searchParams.get('to')
  if ((from && !ISO_DATE.test(from)) || (to && !ISO_DATE.test(to))) {
    return jsonResponse(422, { error: 'invalid_date_range' }, origin, allowedOrigins)
  }
  // Bounded export: at most 31 days and 5000 rows per request.
  if (from && to) {
    const spanDays = (Date.parse(`${to}T23:59:59Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000
    if (!Number.isFinite(spanDays) || spanDays < 0 || spanDays > 31) {
      return jsonResponse(422, { error: 'range_too_large' }, origin, allowedOrigins)
    }
  }

  let query = db
    .from('payments')
    .select('id, merchant_reference, amount, currency, status, phone, account_reference, created_at')
    .eq('merchant_id', context.merchantId)
    .order('created_at', { ascending: false })
    .limit(5000)
  if (from) query = query.gte('created_at', `${from}T00:00:00Z`)
  if (to) query = query.lte('created_at', `${to}T23:59:59Z`)

  const { data, error } = await query
  if (error) return jsonResponse(503, { error: 'export_unavailable' }, origin, allowedOrigins)

  const csv = toCsv(data ?? [])
  return new Response(csv, {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="melyqra-payments-${from ?? 'all'}-${to ?? 'all'}.csv"`,
      'cache-control': 'no-store',
    },
  })
}

const clerkRoute = withClerkAuth(handle, { requirePermission: 'reports:read' })
Deno.serve((request: Request) => clerkRoute(request, { db }))
